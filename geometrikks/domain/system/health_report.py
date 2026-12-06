"""Builds the /health payload and the advisories in it, for the route and the agent heartbeat.

Timestamps are pre-rendered ISO 8601 strings (datetime.isoformat), the
format this payload has always used on the wire.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

from litestar import Litestar

from geometrikks.config.settings import Settings
from geometrikks.domain.system.format_rejection_advisory import format_rejected_advisory
from geometrikks.domain.system.proxy_detection import proxy_advisories, proxy_findings
from geometrikks.domain.system.schemas import (
    CrowdSecHealth,
    DatabaseHealth,
    FormatRejectedSourceHealth,
    GeoIPHealth,
    HealthResponse,
    IngestionHealth,
    UnavailableSourceHealth,
)
from geometrikks.lib.advisories import (
    CITY_DATABASE_MISSING,
    INGESTION_STOPPED,
    INGESTION_WRITE_FAILURES_ID,
    ONGOING_FAILED_BATCHES,
    Advisory,
    error_log_timezone_advisory,
    legacy_env_advisory,
    outdated_extensions_advisory,
    scheduled_jobs_failing_advisory,
)
from geometrikks.lib.utils import geoip_info
from geometrikks.server import runtime
from geometrikks.server.scheduler_tracking import failing_job_names
from geometrikks.services.geoip.downloader import has_credentials
from geometrikks.services.ingestion import LogIngestionService

# This license window is independent of the configured refresh schedule.
MAXMIND_REFRESH_WINDOW_DAYS = 30
# Matches the 5-minute counters agents report in their heartbeats.
WRITE_FAILURE_WINDOW = timedelta(minutes=5)


def _stale_geoip_advisories(settings: Settings) -> list[Advisory]:
    editions = [
        ("City", settings.geoip.db_path, True, "geoip-database-stale"),
        (
            "ASN",
            settings.geoip.asn_db_path,
            settings.geoip.asn_enabled,
            "asn-database-stale",
        ),
    ]
    advisories: list[Advisory] = []
    credentials_available = has_credentials(settings.geoip)
    refresh_days = settings.geoip.refresh_days
    refresh_interval = f"{refresh_days} {'day' if refresh_days == 1 else 'days'}"
    long_cadence = refresh_days > MAXMIND_REFRESH_WINDOW_DAYS
    for edition, path, enabled, advisory_id in editions:
        if not enabled:
            continue
        info = geoip_info(path)
        if (
            not info.available
            or info.age_days is None
            or info.age_days <= MAXMIND_REFRESH_WINDOW_DAYS
        ):
            continue
        if long_cadence:
            if credentials_available:
                summary = (
                    f"The GeoLite2 {edition} database is {info.age_days} days old and "
                    "is outside MaxMind's 30-day refresh window."
                )
            else:
                summary = (
                    f"The GeoLite2 {edition} database is {info.age_days} days old and "
                    "cannot refresh automatically because no MaxMind credentials are "
                    "configured, which is outside MaxMind's 30-day refresh window."
                )

            if settings.scheduler.enabled:
                detail = (
                    "The app keeps using the stale database. The geoip-refresh job "
                    f"runs every {refresh_interval}, which exceeds MaxMind's 30-day "
                    "window."
                )
            else:
                detail = (
                    "The app keeps using the stale database and automatic refresh is "
                    f"disabled. To update manually, replace {path}, then restart the app "
                    "so the active reader loads it."
                )
                if not credentials_available:
                    detail += (
                        " MaxMind credentials are not required for manual replacement."
                    )

            automatic_steps: list[str] = []
            remedy_lines: list[str] = []
            if not credentials_available:
                automatic_steps.append("configure the credentials below")
                remedy_lines.extend([
                    "MAXMINDDB_USER_ID=<account-id>",
                    "MAXMINDDB_LICENSE_KEY=<license-key>",
                ])
            if not settings.scheduler.enabled:
                automatic_steps.append("set SCHEDULER_ENABLED=true")
                remedy_lines.append("SCHEDULER_ENABLED=true")
            automatic_steps.append("set GEOIP_REFRESH_DAYS to 30 or less")
            remedy_lines.append("GEOIP_REFRESH_DAYS=30")
            detail += (
                f" For automatic refresh, {', '.join(automatic_steps)}, then restart "
                "the app. After the restart, when database services are active, open "
                "Settings > Scheduler, find geoip-refresh, and select Run now. Check "
                "Last run and the app logs if it fails."
            )
            advisories.append(Advisory(
                id=advisory_id,
                severity="warning",
                summary=summary,
                detail=detail,
                remedy="\n".join(remedy_lines),
            ))
            continue
        if credentials_available:
            remedy = None
            if settings.scheduler.enabled:
                summary = (
                    f"The GeoLite2 {edition} database is {info.age_days} days old and "
                    "is outside MaxMind's 30-day refresh window."
                )
                detail = (
                    "The app keeps using the stale database. In Settings > Scheduler, "
                    "find geoip-refresh and select Run now. If it fails, check Last run "
                    "and the app logs for the error."
                )
            else:
                summary = (
                    f"The GeoLite2 {edition} database is {info.age_days} days old and "
                    "automatic refresh is disabled."
                )
                detail = (
                    "The app keeps using the stale database and automatic refresh is "
                    f"disabled. Download a current GeoLite2 {edition} database to {path} "
                    "and restart the app, or set SCHEDULER_ENABLED=true and restart to "
                    f"schedule automatic refresh every {refresh_interval}."
                )
            advisories.append(Advisory(
                id=advisory_id,
                severity="warning",
                summary=summary,
                detail=detail,
                remedy=remedy,
            ))
        else:
            if settings.scheduler.enabled:
                detail = (
                    "The app keeps using the stale database even though MaxMind requires "
                    "a fresh copy within 30 days. The geoip-refresh job checks for a "
                    f"replacement every {refresh_interval}, but it cannot download one "
                    "without credentials. Configure the credentials below and restart "
                    "the app so it loads them; inspect the job in Scheduler and the app "
                    "logs if a later refresh fails."
                )
            else:
                detail = (
                    "The app keeps using the stale database even though MaxMind requires "
                    "a fresh copy within 30 days. Automatic refresh is disabled. To "
                    f"update manually, replace {path}, then restart the app so the active "
                    "reader loads it; MaxMind credentials are not required for manual "
                    "replacement. For automatic refresh, configure the credentials "
                    "below, set SCHEDULER_ENABLED=true, restart the app, then find "
                    "geoip-refresh in Settings > Scheduler and select Run now or wait "
                    "for its next run."
                )
            advisories.append(Advisory(
                id=advisory_id,
                severity="warning",
                summary=(
                    f"The GeoLite2 {edition} database is {info.age_days} days old and "
                    "cannot refresh automatically because no MaxMind credentials are "
                    "configured, which is outside MaxMind's 30-day refresh window."
                ),
                detail=detail,
                remedy="MAXMINDDB_USER_ID and MAXMINDDB_LICENSE_KEY",
            ))
    return advisories


def _write_failures_advisory(service: LogIngestionService, now: datetime) -> Advisory:
    """Critical while writes keep failing: ONGOING_FAILED_BATCHES failed
    batches in the last WRITE_FAILURE_WINDOW and nothing written in it. A
    warning otherwise, so one bad record on a quiet server stays amber.

    /health is public, so the detail never quotes the error itself.
    """
    window_start = now - WRITE_FAILURE_WINDOW
    recent_failed_batches = sum(1 for failed_at in service.last_failed_batch_times if failed_at >= window_start)
    last_written_at = service.last_written_at
    writes_keep_failing = recent_failed_batches >= ONGOING_FAILED_BATCHES and (
        last_written_at is None or last_written_at < window_start
    )
    since_startup = f"{service.failed_batches} batches ({service.failed_records} records)"
    if writes_keep_failing:
        summary = (
            f"Every write in the last 5 minutes failed. {since_startup} could not "
            "be written to the database since startup."
        )
    else:
        summary = f"{since_startup} could not be written to the database since startup."
    ingestion_state = (
        "Ingestion continues processing new records."
        if service.is_running
        else "Ingestion is not running. Fix the problem, then restart the app."
    )
    return Advisory(
        id=INGESTION_WRITE_FAILURES_ID,
        severity="critical" if writes_keep_failing else "warning",
        summary=summary,
        detail=(
            "The app dropped the affected records and will not retry them. "
            f"{ingestion_state} Check the app log for ingestion_batch_failed, or "
            "the last error under this instance on Settings > Agents. "
            "Persistent failures usually mean a schema mismatch or a full disk."
        ),
    )


def collect_advisories(app: Litestar, settings: Settings) -> list[Advisory]:
    from geometrikks.server import timescale

    advisories: list[Advisory] = runtime.get_advisories(app).snapshot()
    service = runtime.get_ingestion_service(app)
    logparser_settings = getattr(settings, "logparser", None)
    if (
        getattr(logparser_settings, "enabled", True)
        and (
            not runtime.is_geoip_available(app, default=True)
            or getattr(service, "start_failure", None) == "geoip"
        )
    ):
        advisories.append(CITY_DATABASE_MISSING)
    if service is not None and getattr(service, "unexpected_stop", False):
        advisories.append(INGESTION_STOPPED)
    if service is not None and service.failed_batches > 0:
        advisories.append(_write_failures_advisory(service, datetime.now(UTC)))
    format_rejected = getattr(service, "format_rejected_sources", [])
    if format_rejected:
        advisories.append(format_rejected_advisory(format_rejected, settings))
    pollution = timescale.get_server_name_pollution()
    # No early return: the pollution gate must not swallow the ASN advisory.
    server_name_pollution_active = bool(
        pollution and pollution.polluted and not timescale.location_caggs_have_server()
    )
    if server_name_pollution_active and pollution and pollution.reason == "container-ids":
        advisories.append(Advisory(
            id="server-name-pollution",
            severity="warning",
            summary=(
                f"{pollution.container_id_count} of {pollution.distinct_label} "
                "server names look like Docker container IDs. The map's Server "
                "filter reads raw events until you consolidate them."
            ),
            detail=(
                "LOGPARSER_SERVER_NAME was unset in Docker, so every new "
                "container recorded its container ID as the server name. The "
                "location aggregates get their server column only after you "
                "consolidate that history and restart."
            ),
            remedy="litestar backfill-server NAME --consolidate",
        ))
    elif server_name_pollution_active and pollution:
        advisories.append(Advisory(
            id="server-count",
            severity="warning",
            summary=(
                f"There are {pollution.distinct_label} distinct server names, "
                f"above the {timescale.DISTINCT_SERVER_CEILING} ceiling. The "
                "map's Server filter reads raw events."
            ),
            detail=(
                "The location aggregates only carry servers below that "
                "ceiling, so map queries filtered by server fall back to raw "
                "scans. If every name is a real server, only query speed "
                "suffers. If they come from an unset LOGPARSER_SERVER_NAME, "
                "consolidate the history and restart to migrate."
            ),
            remedy="litestar backfill-server NAME --consolidate",
        ))
    if (
        settings.geoip.asn_enabled
        and runtime.is_geoip_available(app, default=True)
        and not runtime.is_asn_available(app, default=True)
    ):
        advisories.append(Advisory(
            id="asn-database-missing",
            severity="warning",
            summary=(
                "ASN enrichment is enabled but no GeoLite2 ASN database was "
                "loaded at startup; requests are ingested without ASN data."
            ),
            detail=(
                "The database uses the same MaxMind credentials as the City "
                "database (MAXMINDDB_USER_ID / MAXMINDDB_LICENSE_KEY) and "
                "downloads automatically at startup and on the weekly refresh. "
                "Readers open once at startup, so a database that arrived "
                "later, from the weekly refresh or another instance sharing "
                "the volume, is picked up only on restart. Check the app log "
                "for a download error, then restart the container."
            ),
            remedy="Set GEOIP_ASN_ENABLED=false to turn ASN enrichment off instead.",
        ))
    if settings.app.proxy_advisory:
        from geometrikks.domain.system import proxy_scan

        log_inputs = service.inputs if service is not None else []
        local = proxy_findings(
            log_inputs,
            default_server=service.server if service is not None else "",
        )
        covered = {finding.server for finding in local}
        if service is not None:
            covered |= {service.server_for(log_input) for log_input in log_inputs}
        findings = local + [
            finding for finding in proxy_scan.get_scan_findings() if finding.server not in covered
        ]
        advisories.extend(proxy_advisories(findings))
        scan_error = proxy_scan.get_scan_error()
        if scan_error is not None:
            advisories.append(Advisory(
                id="proxy-scan-failed",
                severity="warning",
                summary=(
                    "The CDN peer scan is failing; the proxy advisories above "
                    "may be stale."
                ),
                detail=(
                    "The previous proxy findings remain visible while scheduled "
                    f"scans retry. The latest scan failed with: {scan_error}. "
                    "Inspect the proxy-peer-scan job in Scheduler and the app "
                    "logs for the cause."
                ),
            ))
    advisories.extend(_stale_geoip_advisories(settings))
    scheduler = runtime.get_scheduler(app)
    if scheduler is not None:
        job_names = failing_job_names(scheduler.get_jobs(), runtime.get_scheduler_tracker(app))
        if job_names:
            advisories.append(scheduled_jobs_failing_advisory(job_names))
    legacy_env_names = settings.legacy_env_names_in_use()
    if legacy_env_names:
        advisories.append(legacy_env_advisory(legacy_env_names))
    error_logs_enabled = getattr(
        settings,
        "error_logs_enabled",
        getattr(logparser_settings, "error_logs_enabled", False),
    )
    if error_logs_enabled:
        tz_default = getattr(settings, "error_log_timezone_default", None) or (
            logparser_settings.error_log_timezone_default if logparser_settings is not None else None
        )
        tz_unset = getattr(settings, "error_log_timezone_unset", None) or (
            logparser_settings.error_log_timezone_unset if logparser_settings is not None else None
        )
        if tz_default is not None and tz_unset is not None:
            _error_log_zone, tz_warning = tz_default()
            if tz_warning is not None or tz_unset():
                advisories.append(error_log_timezone_advisory(tz_set=tz_warning is not None))
    backend = runtime.get_channels_backend(app)
    if (
        backend is not None
        and backend.state in {"degraded", "reconnecting"}
        and runtime.is_db_available(app, default=True)
    ):
        advisories.append(Advisory(
            id="live-feed-listener-down",
            severity="warning",
            summary=(
                "The live feed's database listener is disconnected; the map and "
                "live tail receive no events until it reconnects."
            ),
            detail=(
                "The app reconnects on its own with backoff. If this lasts more than "
                "a minute, check the database container and its connection limit."
            ),
        ))
    policy_failures = timescale.get_policy_failures()
    if policy_failures:
        listed = ", ".join(
            f"{failure.policy} on {failure.target}" for failure in policy_failures
        )
        noun = "policy" if len(policy_failures) == 1 else "policies"
        advisories.append(Advisory(
            id="timescale-policy-update-failed",
            severity="warning",
            summary=(
                f"{len(policy_failures)} TimescaleDB {noun} could not be updated to "
                f"match the current settings: {listed}; the previous intervals stay "
                "in force."
            ),
            detail=(
                "The app retries the updates at the next startup; check the app log "
                "for policy_update_failed before restarting."
            ),
        ))
    outdated_extensions = timescale.get_outdated_extensions()
    if outdated_extensions:
        advisories.append(outdated_extensions_advisory(outdated_extensions))
    # Registry and computed advisories share one severity order. Python's
    # stable sort preserves producer order within each severity.
    return sorted(advisories, key=lambda advisory: advisory.severity != "critical")


def build_ingestion_health(
    settings: Settings, ingestion_service: LogIngestionService | None, *, starting: bool = False
) -> IngestionHealth:
    """The local parser's health, independent of agents and database totals."""
    is_running = ingestion_service.is_running if ingestion_service else False
    # A tailer keeps waiting for an unavailable source through log rotation,
    # so running can stay true while some sources are unreadable.
    unavailable_sources = ingestion_service.unavailable_sources if ingestion_service else []
    missing_files = [source.label for source in unavailable_sources]
    format_rejected = getattr(ingestion_service, "format_rejected_sources", [])
    ingestion_status: Literal["running", "starting", "degraded", "disabled"]
    # Disabling parsing is an operator choice, not an outage.
    if not settings.logparser.enabled:
        ingestion_status = "disabled"
    elif is_running:
        ingestion_status = "running"
    elif starting:
        ingestion_status = "starting"
    else:
        ingestion_status = "degraded"
    last_record_at = ingestion_service.last_record_at if ingestion_service else None
    return IngestionHealth(
        running=is_running,
        parsed_lines=ingestion_service.parsed_lines if ingestion_service else 0,
        pending_records=ingestion_service.pending_records if ingestion_service else 0,
        missing_files=missing_files,
        unavailable_sources=[
            UnavailableSourceHealth(
                kind=source.kind, label=source.label, reason=source.reason
            )
            for source in unavailable_sources
        ],
        last_record_at=last_record_at.isoformat() if last_record_at else None,
        status=ingestion_status,
        publish_dropped=(
            ingestion_service.publish_dropped if ingestion_service else 0
        ),
        failed_batches=(
            ingestion_service.failed_batches if ingestion_service else 0
        ),
        failed_records=(
            ingestion_service.failed_records if ingestion_service else 0
        ),
        format_rejected_sources=[
            FormatRejectedSourceHealth(
                kind=source.kind,
                label=source.label,
                reason=source.rejection.reason,
                format=source.rejection.format,
                detected_format=source.rejection.detected,
            )
            for source in format_rejected
        ],
    )


def build_health_response(
    app: Litestar,
    settings: Settings,
    ingestion_service: LogIngestionService | None,
    *,
    db_reachable: bool,
) -> HealthResponse:
    """The /health payload, shared with the heartbeat writer."""
    def _iso(dt: datetime | None) -> str | None:
        return dt.isoformat() if dt else None

    ingestion_health = build_ingestion_health(
        settings, ingestion_service, starting=runtime.is_ingestion_starting(app)
    )
    services_active = runtime.is_db_available(app, default=True)

    poller = runtime.get_crowdsec_poller(app)

    return HealthResponse(
        # geoip does not flip status on its own: without a GeoLite2 database
        # file, ingestion refuses to start and ingestion.running reflects that.
        status="healthy"
        if (
            db_reachable
            and services_active
            and not ingestion_health.missing_files
            and ingestion_health.status != "degraded"
        )
        else "degraded",
        started_at=_iso(runtime.get_started_at(app)),
        ingestion=ingestion_health,
        database=DatabaseHealth(
            reachable=db_reachable,
            services_active=services_active,
        ),
        # build_date comes from the mmdb metadata (geoip_info), the actual
        # GeoLite2 build, not the file's mtime.
        geoip=GeoIPHealth(
            # default=True: don't report degraded while startup is still running.
            available=runtime.is_geoip_available(app, default=True),
            db_build_date=_iso(geoip_info(settings.geoip.db_path).build_date),
            asn_available=(
                settings.geoip.asn_enabled
                and runtime.is_asn_available(app, default=True)
            ),
            asn_db_build_date=_iso(geoip_info(settings.geoip.asn_db_path).build_date),
        ),
        # CrowdSec is an optional integration: a down LAPI never flips
        # `status`. lapi_reachable is the stream poller's cached verdict;
        # null when disabled, DB-degraded, or before the first poll.
        crowdsec=CrowdSecHealth(
            enabled=runtime.get_crowdsec_service(app) is not None,
            lapi_reachable=poller.lapi_reachable if poller is not None else None,
        ),
        timestamp=datetime.now(UTC).isoformat(),
        mode="agent" if settings.is_agent else "full",
        schema_wait=(
            (getattr(app.state, "schema_wait_result", None) or "waiting")
            if settings.is_agent
            else None
        ),
        advisories=collect_advisories(app, settings),
    )

"""APScheduler configuration for background tasks.

CAGG Refresh Strategy:
- TimescaleDB continuous aggregates are automatically refreshed by background workers
  via policies configured in timescale.py.

- The scheduler handles supplementary tasks:
  1. GeoLocation.last_hit refresh (updates regular table from hypertable data)
  2. A 6-hourly refresh of every CAGG, for rows the policies are too late for
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy.ext.asyncio import AsyncEngine

from geometrikks.server.logging import get_logger
from geometrikks.server.timescale import ALL_CAGGS, refresh_caggs_range

if TYPE_CHECKING:
    from litestar import Litestar
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from geometrikks.config.settings import Settings
    from geometrikks.domain.drop.refresh import FirstRunFlag
    from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller
    from geometrikks.services.release_check import ReleaseChecker

logger = get_logger(__name__)


# =============================================================================
# Refresh Functions - Can be called manually or scheduled
# =============================================================================


async def refresh_location_last_hits_job(
    session_factory: Callable[[], AsyncSession],
) -> None:
    """Update GeoLocation.last_hit from actual GeoEvent timestamps.

    Creates fresh session and AggregationService for this job run.

    Args:
        session_factory: SQLAlchemy async session factory.
    """
    from geometrikks.services.aggregation.service import AggregationService

    async with session_factory() as session:
        service = AggregationService(session=session)
        updated: int = await service.refresh_location_last_hits()
        await session.commit()

        if updated > 0:
            logger.info("Refreshed last_hit for %d locations", updated)


async def _session_engine(session_factory: Callable[[], AsyncSession]) -> AsyncEngine:
    """The engine behind a job's session factory, for CALLs that cannot run in a session."""
    session = session_factory()
    try:
        engine = session.bind
    finally:
        await session.close()
    if not isinstance(engine, AsyncEngine):
        raise RuntimeError("Session factory has no bound engine")
    return engine


async def refresh_all_caggs_job(
    session_factory: Callable[[], AsyncSession],
    raw_retention_days: int,
    now: datetime | None = None,
) -> None:
    """Refresh all continuous aggregates over the raw rows that are still kept.

    Picks up rows that arrived too late for the refresh policies, such as an
    agent catching up after days offline.

    Args:
        session_factory: SQLAlchemy async session factory; supplies the engine.
        raw_retention_days: Days of raw rows the retention policies keep.
        now: The current time; defaults to the clock.
    """
    now = now or datetime.now(UTC)
    failed = await refresh_caggs_range(
        await _session_engine(session_factory),
        # One day inside the retention window: the retention policy can drop
        # the oldest day while this runs.
        start=now - timedelta(days=raw_retention_days - 1),
        end=now,
        now=now,
    )
    if failed:
        raise RuntimeError(
            f"{len(failed)} of {len(ALL_CAGGS)} aggregates failed to refresh: "
            + ", ".join(failed)
        )
    logger.info("all_caggs_refresh_complete", count=len(ALL_CAGGS))


async def refresh_server_location_job(
    session_factory: Callable[[], AsyncSession],
    settings: Settings,
    app: Litestar | None = None,
) -> None:
    """Re-detect this process's location and refresh its server_locations rows.

    Homelab IPs change; agents run for weeks. A UI head tails nothing and
    records no events under its own server name, so it has nothing to write.
    A successful detection updates this process's map state and clears its
    undetected-location advisory. Database writes remain ingestion-only.
    """
    from geometrikks.lib.advisories import SERVER_LOCATION_UNDETECTED
    from geometrikks.server import runtime
    from geometrikks.services.geoip.self_location import resolve_self_location
    from geometrikks.services.geoip.server_locations import upsert_auto_server_locations

    self_location = await resolve_self_location(
        settings.map,
        settings.geoip,
        geoip_available=settings.geoip.db_path.exists(),
    )
    if app is not None and self_location is not None:
        app.state.self_location = self_location
        runtime.get_advisories(app).clear(SERVER_LOCATION_UNDETECTED.id)
    if settings.logparser.enabled:
        await upsert_auto_server_locations(
            session_factory, settings.access_server_names(), self_location
        )


async def proxy_scan_job(
    session_factory: Callable[[], AsyncSession], app: Litestar | None
) -> None:
    """Scan access_logs for CDN peer sources the head does not tail.

    The exclusion set is resolved at run time: inputs can appear after
    registration, and a LOGPARSER_ENABLED=false head has none at all.
    """
    from geometrikks.domain.system.proxy_scan import run_proxy_scan
    from geometrikks.server import runtime

    service = runtime.get_ingestion_service(app) if app is not None else None
    exclude = (
        {service.server_for(log_input) for log_input in service.inputs}
        if service is not None
        else set()
    )
    await run_proxy_scan(session_factory, exclude)


async def release_check_job(release_checker: ReleaseChecker) -> None:
    """Refresh the newest-release answer. run() logs its own failures."""
    await release_checker.run()


async def drop_refresh_job(
    session_factory: Callable[[], AsyncSession],
    settings: Settings,
    first_run: FirstRunFlag | None = None,
) -> None:
    """Refresh the DROP lists; raise when every feed that was attempted failed.

    The first run after startup skips feeds fetched within the refresh
    interval, so restart loops do not hit the host.
    """
    from geometrikks.domain.drop.refresh import refresh_drop_lists

    feed_outcomes = await refresh_drop_lists(
        session_factory,
        now=datetime.now(UTC),
        startup=first_run.consume() if first_run is not None else False,
        refresh_hours=settings.drop.refresh_hours,
    )
    attempted_outcomes = [feed_outcome for feed_outcome in feed_outcomes if feed_outcome.status != "skipped"]
    if attempted_outcomes and all(feed_outcome.status == "failed" for feed_outcome in attempted_outcomes):
        failures = "; ".join(f"{feed_outcome.feed}: {feed_outcome.reason}" for feed_outcome in attempted_outcomes)
        raise RuntimeError(f"DROP lists refresh failed: {failures}")


async def abuseipdb_blacklist_refresh_job(
    session_factory: Callable[[], AsyncSession],
    settings: Settings,
    first_run: FirstRunFlag | None = None,
) -> None:
    """Refresh the AbuseIPDB blacklist from the API or ABUSEIPDB_BLACKLIST_FILE; raise when that or the write failed.

    The first run after startup skips a list fetched within the refresh
    interval, so restart loops do not spend the daily calls.
    """
    from geometrikks.domain.abuseipdb.blacklist import (
        refresh_blacklist,
        refresh_blacklist_file,
    )
    from geometrikks.services.abuseipdb import get_abuseipdb_client

    if settings.abuseipdb.blacklist_file is not None:
        outcome = await refresh_blacklist_file(
            session_factory, settings.abuseipdb.blacklist_file, now=datetime.now(UTC)
        )
    else:
        client = get_abuseipdb_client(settings.abuseipdb)
        if client is None:
            return
        outcome = await refresh_blacklist(
            session_factory,
            client,
            now=datetime.now(UTC),
            startup=first_run.consume() if first_run is not None else False,
            refresh_hours=settings.abuseipdb.blacklist_refresh_hours,
        )
    if outcome.status == "failed":
        raise RuntimeError(f"AbuseIPDB blacklist refresh failed: {outcome.reason}")


async def agent_health_check_job(
    session_factory: async_sessionmaker[AsyncSession], app: Litestar
) -> None:
    """Evaluate the agent heartbeats and log what changed since the last run."""
    from geometrikks.config.settings import get_settings
    from geometrikks.domain.instances.evaluation import HeartbeatRow, evaluate_instances
    from geometrikks.domain.instances.repositories import database_now, fetch_heartbeats
    from geometrikks.domain.instances.services import head_identity
    from geometrikks.server import runtime

    head = head_identity(app, get_settings())
    async with session_factory() as session:
        heartbeat_rows = [HeartbeatRow.from_model(model) for model in await fetch_heartbeats(session)]
        checked_at = await database_now(session)
    runtime.get_instance_monitor(app).observe(evaluate_instances(heartbeat_rows, head, checked_at), head)


async def refresh_geoip_job(settings: Settings, app: Litestar | None) -> None:
    """Refresh the GeoIP databases, then reload the ingestion readers when
    a file on disk no longer matches what the readers have open.

    The staleness check (not a download-succeeded flag) also picks up files
    replaced out-of-band, e.g. by an external geoipupdate against a mounted
    mmdb. The manual /scheduler/jobs/geoip-refresh/run endpoint executes this
    same callable, so it doubles as the "pick up my replaced file now" path.

    With app=None the job degrades to refresh-only (hand-built scheduler test
    doubles that predate the app parameter).
    """
    from geometrikks.services.geoip import downloader

    # Module lookup, not a captured reference: tests monkeypatch this.
    # force: a run of this job (scheduled or the Settings Run button) means
    # "fetch a fresh copy now"; the staleness gate stays for startup only.
    result = await downloader.refresh_geoip_databases(settings.geoip, force=True)
    errors = result.errors

    if app is not None:
        from geometrikks.server import runtime

        runtime.check_geoip_files(app, settings.geoip)

        # Each service reloads on its own, so one failed reload never blocks the
        # other. Report a failed City replacement even if the open reader
        # can still serve lookups.
        access_failure: Exception | None = None
        service = runtime.get_ingestion_service(app)
        try:
            if service is not None and service.readers_stale():
                await service.reload_readers()
                if getattr(service, "city_replacement_failed", False) is True:
                    raise RuntimeError("City replacement failed. The previous database is still loaded.")
        except Exception as exc:
            access_failure = exc

        error_service = runtime.get_error_ingestion_service(app)
        if error_service is not None:
            try:
                if error_service.readers_stale():
                    await error_service.reload_readers()
            except Exception as exc:
                logger.exception(
                    "error_log_geoip_reload_failed", path=str(error_service.geoip_path), error=str(exc)
                )

        # When both services run, the access reader determines job status.
        # The error log service reports its own failures above.
        active = service if service is not None else error_service
        if access_failure is not None:
            if not errors:
                raise access_failure
            errors.append(str(access_failure))
        elif service is None and error_service is not None and error_service.reload_failed is True and error_service.city_loaded:
            errors.append("City replacement failed for error logs. The previous database is still loaded.")
        elif active is not None and active.asn_loaded is True and active.readers_stale():
            # After a successful City reload, only a retained ASN reader can still be stale.
            errors.append("ASN replacement failed. The previous database is still loaded.")

    if errors:
        raise RuntimeError("GeoIP refresh failed: " + "; ".join(errors))


async def create_scheduler(
    session_factory: Callable[[], AsyncSession],
    settings: Settings,
    crowdsec_poller: CrowdSecStreamPoller | None = None,
    mode: str = "full",
    *,
    app: Litestar | None = None,
) -> AsyncIOScheduler:
    """Create and configure the APScheduler instance.

    Scheduled Jobs (mode="full"):
    - Location last_hit refresh: every 10 minutes by default (SCHEDULER_LOCATION_REFRESH_INTERVAL_MINUTES)
    - Full CAGG refresh: Every 6 hours (rows that arrived too late for the refresh policies)
    - GeoIP refresh: weekly by default
    - Proxy peer scan: every 5 minutes, when APP_PROXY_ADVISORY is on
    - Agent health check: every minute, logs agent state changes
    - Release check: every 12 hours, when APP_UPDATE_CHECK is on
    - AbuseIPDB blacklist refresh, when ABUSEIPDB_BLACKLIST_ENABLED is on
    - CrowdSec decision-stream poll, when the integration is on

    An agent instance (mode="agent") only tails logs into a schema the
    primary instance owns, so it registers just the GeoIP refresh and the
    server-location refresh. The other jobs are either primary-only maintenance
    (CAGGs, location last_hit, proxy peer scan) or CrowdSec, which agents
    never wire up.

    Note: TimescaleDB continuous aggregate policies also run in the background
    for automatic incremental refreshes. The scheduled jobs here supplement those.

    Args:
        session_factory: SQLAlchemy async session factory for creating job sessions.
        settings: Application settings for job configuration.
        mode: "full" or "agent"; controls which jobs are registered.
        app: The composed app; the geoip-refresh job resolves the ingestion
            service through it at run time (it does not exist yet at
            registration). None degrades that job to refresh-only.

    Returns:
        Configured AsyncIOScheduler (not yet started).
    """
    from geometrikks.services.release_check import release_check_enabled

    scheduler = AsyncIOScheduler(timezone=UTC)

    if not settings.scheduler.enabled:
        logger.info("Scheduler disabled via settings")
        return scheduler

    if mode != "agent":
        # Location last_hit refresh (default: every 10 minutes)
        # This updates the regular geo_locations table with data from the geo_events hypertable
        scheduler.add_job(
            refresh_location_last_hits_job,
            IntervalTrigger(
                minutes=settings.scheduler.location_refresh_interval_minutes,
            ),
            id="location-refresh",
            name="Refresh GeoLocation.last_hit timestamps",
            args=[session_factory],
            replace_existing=True,
        )
        logger.info(
            "Scheduled location refresh every %d minute(s)",
            settings.scheduler.location_refresh_interval_minutes,
        )

        scheduler.add_job(
            refresh_all_caggs_job,
            IntervalTrigger(hours=6),
            id="cagg-full-refresh",
            name="Full refresh of all CAGGs",
            args=[session_factory, settings.analytics.raw_retention_days],
            replace_existing=True,
        )
        logger.info("Scheduled full CAGG refresh every 6 hours")

    # Each agent must reopen its own readers, even with a shared read-only mount.
    scheduler.add_job(
        refresh_geoip_job,
        IntervalTrigger(days=settings.geoip.refresh_days),
        id="geoip-refresh",
        name=f"Refresh GeoIP databases ({settings.geoip.definition.label})",
        args=[settings, app],
        replace_existing=True,
    )
    logger.info("Scheduled GeoIP refresh every %d day(s)", settings.geoip.refresh_days)

    # A composed UI head needs this job only when automatic detection can
    # refresh its process-local server location. Ingesting instances also persist the
    # result to server_locations.
    if settings.logparser.enabled or (
        app is not None and settings.map.auto_detect_server_location
    ):
        scheduler.add_job(
            refresh_server_location_job,
            IntervalTrigger(hours=settings.map.server_location_refresh_hours),
            id="server-location-refresh",
            name="Re-detect this server's location",
            args=[session_factory, settings, app],
            replace_existing=True,
        )
        logger.info(
            "Scheduled server location refresh every %d hour(s)", settings.map.server_location_refresh_hours
        )

    # Head-only: agents report their own parser findings on their own
    # /health; the scan exists to pull remote sources onto the head.
    if mode != "agent" and settings.app.proxy_advisory:
        scheduler.add_job(
            proxy_scan_job,
            IntervalTrigger(minutes=5),
            id="proxy-peer-scan",
            name="Scan access logs for CDN peer sources",
            args=[session_factory, app],
            replace_existing=True,
        )
        logger.info("Scheduled proxy peer scan every 5 minutes")

    # Head-only: agents write heartbeats, the head reads them. The app is
    # needed for the head's boot ID, so a scheduler built without one skips it.
    if mode != "agent" and app is not None:
        scheduler.add_job(
            agent_health_check_job,
            IntervalTrigger(minutes=1),
            id="agent-health-check",
            name="Check agent heartbeats",
            args=[session_factory, app],
            max_instances=1,
            replace_existing=True,
        )
        logger.info("Scheduled agent health check every minute")

    # The checker lives on app.state so a scheduler rebuilt after DB recovery
    # keeps the answer and the ETag instead of starting from nothing.
    if mode != "agent" and app is not None and release_check_enabled(settings):
        from geometrikks.server import runtime
        from geometrikks.services.release_check import ReleaseChecker

        release_checker = runtime.get_release_checker(app)
        if release_checker is None:
            release_checker = ReleaseChecker(settings.version)
            app.state.release_checker = release_checker
        scheduler.add_job(
            release_check_job,
            IntervalTrigger(hours=12),
            id="release-check",
            name="Check GitHub for a newer release",
            args=[release_checker],
            next_run_time=datetime.now(UTC) + timedelta(minutes=1),
            # the default 1 s grace would skip a first run delayed by a busy
            # loop until the next interval, 12 hours away
            misfire_grace_time=3600,
            max_instances=1,
            replace_existing=True,
        )
        logger.info("Scheduled release check every 12 hours")

    if mode != "agent" and settings.drop.enabled:
        from geometrikks.domain.drop.refresh import FirstRunFlag

        scheduler.add_job(
            drop_refresh_job,
            IntervalTrigger(hours=settings.drop.refresh_hours),
            id="drop-refresh",
            name="DROP lists refresh",
            args=[session_factory, settings, FirstRunFlag()],
            next_run_time=datetime.now(UTC) + timedelta(minutes=1),
            misfire_grace_time=3600,
            max_instances=1,
            replace_existing=True,
        )
        logger.info("Scheduled DROP lists refresh every %d hour(s)", settings.drop.refresh_hours)

    if mode != "agent" and settings.abuseipdb.blacklist_enabled:
        from geometrikks.domain.abuseipdb.blacklist_file import FILE_CHECK_MINUTES
        from geometrikks.domain.drop.refresh import FirstRunFlag

        if settings.abuseipdb.blacklist_file is not None:
            blacklist_trigger = IntervalTrigger(minutes=FILE_CHECK_MINUTES)
            blacklist_schedule = f"{FILE_CHECK_MINUTES} minute(s) from {settings.abuseipdb.blacklist_file}"
        else:
            blacklist_trigger = IntervalTrigger(hours=settings.abuseipdb.blacklist_refresh_hours)
            blacklist_schedule = f"{settings.abuseipdb.blacklist_refresh_hours} hour(s)"
        scheduler.add_job(
            abuseipdb_blacklist_refresh_job,
            blacklist_trigger,
            id="abuseipdb-blacklist-refresh",
            name="AbuseIPDB blacklist refresh",
            args=[session_factory, settings, FirstRunFlag()],
            next_run_time=datetime.now(UTC) + timedelta(minutes=1),
            misfire_grace_time=3600,
            max_instances=1,
            replace_existing=True,
        )
        logger.info("Scheduled AbuseIPDB blacklist refresh every %s", blacklist_schedule)

    # CrowdSec decision-stream poll: keeps the banned-IP set and feeds live
    # ban/unban updates to the /ws/crowdsec subscribers. Only registered when
    # the integration is on; agents never receive a poller (crowdsec_lifespan
    # no-ops for them). It runs at startup too, because /banned-ips asks the
    # LAPI for every decision until the first poll loads the set.
    if mode != "agent" and crowdsec_poller is not None:
        scheduler.add_job(
            crowdsec_poller.poll,
            IntervalTrigger(seconds=settings.crowdsec.stream_poll_interval),
            id="crowdsec-stream-poll",
            name="Poll CrowdSec decision stream",
            max_instances=1,
            replace_existing=True,
            next_run_time=datetime.now(UTC),
            misfire_grace_time=10,  # seconds
        )
        logger.info(
            "Scheduled CrowdSec decision-stream poll every %.0fs",
            settings.crowdsec.stream_poll_interval,
        )

    return scheduler

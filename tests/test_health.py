"""/health is liveness (always 200); /health/ready is readiness (503 without DB)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal, cast
from unittest.mock import MagicMock

import httpx2
import msgspec
import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from litestar import Litestar
from litestar.testing import TestClient

from geometrikks.config.settings import Settings
from geometrikks.domain.system import health_report, proxy_scan
from geometrikks.domain.system.controllers import health as health_module
from geometrikks.domain.system.controllers.health import health, health_ready
from geometrikks.domain.system.health_report import collect_advisories
from geometrikks.lib.advisories import Advisory
from geometrikks.lib.utils import GeoIPInfoView, geoip_info
from geometrikks.server import runtime, timescale
from geometrikks.server.scheduler_tracking import JobRunTracker
from geometrikks.server.timescale import (
    DISTINCT_SERVER_CEILING,
    ServerNamePollution,
)
from geometrikks.services.ingestion import LogIngestionService, LogInput
from geometrikks.services.ingestion.error_service import (
    ErrorLogIngestionService,
    ErrorLogInput,
)
from geometrikks.services.ingestion.lookups import GeoLookups
from geometrikks.services.ingestion.service import BatchError
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logsources import FileSource, LokiSource
from tests.support import ambient_settings_dependency
from tests.test_logparser_formats import gjson


@pytest.fixture(autouse=True)
def isolate_computed_advisories(monkeypatch: pytest.MonkeyPatch) -> None:
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    monkeypatch.setattr(timescale, "_policy_failures", [])
    monkeypatch.setattr(
        health_report,
        "geoip_info",
        lambda path, _expected_type=None, _provider=None: GeoIPInfoView(
            available=False,
            db_path=str(path),
            build_date=None,
            age_days=None,
        ),
    )


def make_app() -> Litestar:
    # No ingestion service in app.state -> degraded mode
    return Litestar(
        route_handlers=[health, health_ready],
        dependencies=ambient_settings_dependency(),
    )


def _get_health(app: Litestar | None = None) -> dict[str, Any]:
    with TestClient(app=app or make_app()) as client:
        return client.get("/health").json()


def test_health_returns_200_even_when_degraded(monkeypatch):
    async def db_down(app, timeout: float = 2.0) -> bool:
        return False
    monkeypatch.setattr(health_module, "_database_reachable", db_down)

    with TestClient(app=make_app()) as client:
        res = client.get("/health")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "degraded"
        assert body["ingestion"]["running"] is False
        assert body["database"]["reachable"] is False


def test_ready_503_when_db_unreachable(monkeypatch):
    async def db_down(app, timeout: float = 2.0) -> bool:
        return False
    monkeypatch.setattr(health_module, "_database_reachable", db_down)

    with TestClient(app=make_app()) as client:
        assert client.get("/health/ready").status_code == 503


def test_ready_200_when_db_reachable():
    with TestClient(app=make_app()) as client:
        res = client.get("/health/ready")
        assert res.status_code == 200
        assert res.json() == {"ready": True}


def test_ready_503_for_agent_with_schema_timeout(monkeypatch):
    """A schema-timeout agent never starts ingestion; a reachable DB alone
    must not report it ready. Staying 503 makes an orchestrator restart it,
    which re-runs the schema wait."""
    monkeypatch.setenv("APP_MODE", "agent")

    app = make_app()
    app.state.schema_wait_result = "timeout"
    with TestClient(app=app) as client:
        res = client.get("/health/ready")
    assert res.status_code == 503
    assert res.json() == {"ready": False}


def test_ready_200_for_agent_past_schema_gate(monkeypatch):
    monkeypatch.setenv("APP_MODE", "agent")

    for result in ("ready", "newer"):
        app = make_app()
        app.state.schema_wait_result = result
        with TestClient(app=app) as client:
            assert client.get("/health/ready").status_code == 200


def _running_service(file_missing: bool) -> LogIngestionService:
    """A real (never-started) service so Litestar DI type validation passes."""
    source = FileSource(Path("nginx_logs/access.log"))
    source._unavailable_reason = "missing" if file_missing else None
    service = LogIngestionService(
        inputs=[LogInput(source=source, parser=LogParser(source_label=str(source.path)))],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    return service


def test_health_degraded_when_tailed_file_missing():
    """Ingestion running but a tailed log file has disappeared -> degraded,
    and the missing paths are surfaced in the payload."""

    app = make_app()
    app.state.ingestion_service = _running_service(file_missing=True)
    body = _get_health(app)
    assert body["status"] == "degraded"
    assert body["ingestion"]["running"] is True
    assert body["ingestion"]["missingFiles"] == ["nginx_logs/access.log"]
    assert body["ingestion"]["unavailableSources"] == [
        {"kind": "file", "label": "nginx_logs/access.log", "reason": "missing"}
    ]


def test_health_exposes_uptime_and_activity_fields():
    """started_at, ingestion.last_record_at and geoip.db_modified_at are
    present and null-safe: no app state and no GeoIP file must not break the
    probe."""

    body = _get_health()
    # make_app has no started_at in state and no ingestion service
    assert body["database"]["servicesActive"] is True
    assert body["startedAt"] is None
    assert body["ingestion"]["lastRecordAt"] is None
    assert "dbBuildDate" in body["geoip"]


def test_health_started_at_from_app_state():
    app = make_app()
    app.state.started_at = datetime(2026, 7, 31, 8, 0, 0, tzinfo=UTC)
    body = _get_health(app)
    assert body["startedAt"] == "2026-07-31T08:00:00+00:00"


def test_health_no_missing_files_stays_healthy():
    app = make_app()
    app.state.ingestion_service = _running_service(file_missing=False)
    body = _get_health(app)
    assert body["status"] == "healthy"
    assert body["ingestion"]["missingFiles"] == []
    assert body["ingestion"]["unavailableSources"] == []
    assert body["mode"] == "full"
    assert body["ingestion"]["status"] == "running"
    assert body["ingestion"]["running"] is True
    assert body["schemaWait"] is None


def test_health_reads_each_source_status_once(monkeypatch):
    service = _running_service(file_missing=True)
    source = service.inputs[0].source
    calls = 0
    real_status = source.status

    def counting_status():
        nonlocal calls
        calls += 1
        return real_status()

    monkeypatch.setattr(source, "status", counting_status)
    app = make_app()
    app.state.ingestion_service = service
    _get_health(app)
    assert calls == 1


def test_health_crowdsec_disabled_by_default():
    body = _get_health()
    assert body["crowdsec"] == {"enabled": False, "lapiReachable": None}


def test_health_crowdsec_enabled_and_down():
    app = make_app()
    app.state.crowdsec_service = object()
    app.state.crowdsec_stream_poller = SimpleNamespace(lapi_reachable=False)
    body = _get_health(app)
    assert body["crowdsec"] == {"enabled": True, "lapiReachable": False}
    # CrowdSec being down must not degrade the app status by itself
    assert body["status"] == "degraded"  # degraded because no ingestion in make_app


def test_health_ingestion_status_degraded_when_service_not_running():
    """A constructed-but-not-running service reports ingestion.status
    "degraded", with the legacy `running` boolean staying False alongside
    it -- pins the side-by-side compatibility contract for the degraded leg."""

    app = make_app()
    service = _running_service(file_missing=False)
    service.is_running = False
    app.state.ingestion_service = service
    body = _get_health(app)
    assert body["ingestion"]["status"] == "degraded"
    assert body["ingestion"]["running"] is False


def test_health_ingestion_status_starting_before_startup_reaches_ingestion():
    app = make_app()
    app.state.ingestion_starting = True
    body = _get_health(app)
    assert body["ingestion"]["status"] == "starting"
    assert body["ingestion"]["running"] is False
    assert body["status"] == "healthy"


def test_health_logparser_disabled_is_not_degraded(monkeypatch):
    """LOGPARSER_ENABLED=false reports ingestion.status "disabled" and the
    overall status stays healthy -- disabled-by-config is not an outage."""
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")

    body = _get_health()
    assert body["ingestion"]["status"] == "disabled"
    assert body["ingestion"]["running"] is False
    assert body["status"] == "healthy"


def test_health_degraded_when_services_paused_even_with_ingestion_disabled(monkeypatch):
    """The incident case: a UI head (LOGPARSER_ENABLED=false) whose startup
    probe failed. The database answers now, but nothing DB-bound is running."""
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")

    app = make_app()
    app.state.db_available = False
    body = _get_health(app)
    assert body["status"] == "degraded"
    assert body["database"] == {"reachable": True, "servicesActive": False}


def test_health_includes_registry_advisories_critical_first():
    app = make_app()
    runtime.get_advisories(app).set(Advisory(id="w", severity="warning", summary="w"))
    runtime.get_advisories(app).set(Advisory(id="c", severity="critical", summary="c"))
    body = _get_health(app)
    assert [a["id"] for a in body["advisories"]] == ["c", "w"]


def test_health_agent_mode_reports_schema_wait(monkeypatch):
    """Agent mode surfaces mode == "agent" and the recorded schema_wait_result."""
    monkeypatch.setenv("APP_MODE", "agent")

    app = make_app()
    app.state.schema_wait_result = "ready"
    body = _get_health(app)
    assert body["mode"] == "agent"
    assert body["schemaWait"] == "ready"


def test_health_has_no_advisories_when_clean():
    body = _get_health()
    assert body["advisories"] == []


@pytest.mark.parametrize("mode", ["full", "agent"])
def test_health_lists_old_env_names_in_use(monkeypatch, mode):
    monkeypatch.setenv("APP_MODE", mode)
    monkeypatch.setenv("LOGPARSER_HOST_NAME", "edge-01")

    body = _get_health()

    legacy_advisory = next(
        advisory for advisory in body["advisories"] if advisory["id"] == "legacy-env-names"
    )
    assert legacy_advisory["severity"] == "warning"
    advisory_text = " ".join(
        part for part in (legacy_advisory["summary"], legacy_advisory["detail"], legacy_advisory["remedy"])
        if part
    )
    assert "LOGPARSER_HOST_NAME" in advisory_text
    assert "LOGPARSER_SERVER_NAME" in advisory_text


def _error_log_timezone_advisories(body: dict[str, Any]) -> list[dict[str, Any]]:
    return [advisory for advisory in body["advisories"] if advisory["id"] == "error-log-timezone-fallback"]


@pytest.mark.parametrize(
    ("tz_env", "summary_reason"),
    [
        (None, "TZ is not set"),
        ("Europe/" + "X" * 300, "TZ is not an IANA time zone name"),
    ],
)
def test_health_warns_when_error_logs_fall_back_to_utc(monkeypatch, tz_env, summary_reason):
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    if tz_env is None:
        monkeypatch.delenv("TZ", raising=False)
    else:
        monkeypatch.setenv("TZ", tz_env)

    with TestClient(app=make_app()) as client:
        response = client.get("/health")

    assert response.status_code == 200
    [advisory] = _error_log_timezone_advisories(response.json())
    assert advisory["severity"] == "warning"
    assert summary_reason in advisory["summary"]
    if tz_env is not None:
        assert tz_env not in response.text


def test_health_has_no_error_log_timezone_warning_when_a_zone_applies(monkeypatch):
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "Europe/Oslo")
    monkeypatch.setenv("TZ", "CET-1CEST")

    assert _error_log_timezone_advisories(_get_health()) == []


@pytest.mark.parametrize(
    ("log_format", "zone", "tz", "expects_warning"),
    [
        ("nginx", "", "", True),
        ("nginx", "Europe/Oslo", "", False),
        ("traefik-json", "", "CET-1CEST", False),
    ],
)
def test_health_loki_error_log_timezone_advisory_and_opacity(monkeypatch, log_format, zone, tz, expects_warning):
    monkeypatch.setenv("TZ", tz)
    monkeypatch.setenv("LOKI_URL", "http://loki:3100")
    monkeypatch.setenv("LOKI_ERROR_LOG_QUERIES", '{job="nginx"}')
    monkeypatch.setenv("LOKI_ERROR_LOG_FORMATS", log_format)
    monkeypatch.setenv("LOKI_ERROR_LOG_TIMEZONES", zone)

    loki_source = LokiSource(
        url="http://loki:3100",
        query='{job="secret-error-selector"}',
        label="loki-error:1",
    )
    loki_source._unavailable_reason = "rejected"
    error_service = ErrorLogIngestionService(
        [ErrorLogInput(source=loki_source, log_format="nginx", server="edge", display_name=loki_source.query)],
        cast("Any", None),
        "does-not-exist.mmdb",
    )
    error_service.is_running = True

    app = make_app()
    app.state.error_ingestion_service = error_service

    with TestClient(app=app) as client:
        response = client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert bool(_error_log_timezone_advisories(body)) is expects_warning
    assert body["ingestion"]["unavailableSources"] == []
    assert "secret-error-selector" not in response.text
    assert "loki-error:1" not in response.text


def test_health_reports_policy_update_failures(monkeypatch):
    monkeypatch.setattr(
        timescale,
        "_policy_failures",
        [
            timescale.PolicyFailure("retention", "geo_events", "boom"),
            timescale.PolicyFailure("compression", "access_logs", "boom"),
        ],
    )

    advisories = _get_health()["advisories"]

    [advisory] = [
        item for item in advisories if item["id"] == "timescale-policy-update-failed"
    ]
    assert advisory == {
        "id": "timescale-policy-update-failed",
        "severity": "warning",
        "summary": (
            "2 TimescaleDB policies could not be updated to match the current settings: "
            "retention on geo_events, compression on access_logs; the previous intervals "
            "stay in force."
        ),
        "detail": (
            "The app retries the updates at the next startup; check the app log for "
            "policy_update_failed before restarting."
        ),
        "remedy": None,
        "docsUrl": None,
    }


def test_health_reports_outdated_extensions():
    timescale._set_outdated_extensions([timescale.OutdatedExtension("timescaledb", "2.30.2", "2.32.1")])

    advisories = _get_health()["advisories"]

    [advisory] = [item for item in advisories if item["id"] == "timescaledb-extension-outdated"]
    assert advisory["severity"] == "warning"
    assert advisory["remedy"] == "ALTER EXTENSION timescaledb UPDATE;"
    assert advisory["docsUrl"] == (
        "https://geometrikks.dev/docs/get-started/upgrading/#database-image-updates"
    )


def test_health_reports_server_name_pollution_advisory(monkeypatch):
    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=40, container_id_count=38),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    body = _get_health()
    data = body["advisories"]
    assert len(data) == 1
    a = data[0]
    assert a["id"] == "server-name-pollution"
    assert a["severity"] == "warning"
    assert "38" in a["summary"] and "40" in a["summary"]
    assert a["remedy"] == "litestar backfill-server NAME --consolidate"


def test_health_reports_server_count_advisory_without_container_ids(monkeypatch):
    """Above the ceiling with no container IDs, the advisory must not claim
    the server names look like container IDs, and the count must read as the
    floor the capped probe actually proved."""

    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=DISTINCT_SERVER_CEILING + 1, container_id_count=0),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    body = _get_health()
    data = body["advisories"]
    assert len(data) == 1
    a = data[0]
    assert a["id"] == "server-count"
    assert "container ID" not in a["summary"]
    assert f"{DISTINCT_SERVER_CEILING}+" in a["summary"]
    assert "real server" in a["detail"]
    assert a["remedy"] == "litestar backfill-server NAME --consolidate"


def test_health_no_pollution_advisory_when_caggs_already_have_server(monkeypatch):
    """Polluted history is moot once the location CAGGs already carry the
    server dimension (fresh install / post-consolidation migration): the
    filter is not unaggregated and no migration is pending, so the advisory
    must not fire."""

    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=40, container_id_count=38),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)

    body = _get_health()
    assert body["advisories"] == []


def test_health_no_pollution_advisory_when_not_polluted(monkeypatch):
    """A cached, non-None ServerNamePollution that is not actually `polluted`
    (few container-ID-looking server names) must not raise the advisory,
    regardless of the CAGG capability flag."""

    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=3, container_id_count=0),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    body = _get_health()
    assert body["advisories"] == []


def test_health_publish_dropped_present():
    """publish_dropped surfaces the ingestion service's counter, defaulting
    to 0 when there is no service."""

    app = make_app()
    service = _running_service(file_missing=False)
    service.publish_dropped = 3
    app.state.ingestion_service = service
    body = _get_health(app)
    assert body["ingestion"]["publishDropped"] == 3

    body = _get_health()
    assert body["ingestion"]["publishDropped"] == 0


@pytest.mark.parametrize(
    ("running", "status"),
    [(True, "continues processing new records"), (False, "Ingestion is not running")],
)
def test_health_exposes_write_failures_and_advises(running, status):
    app = make_app()
    service = _running_service(file_missing=False)
    service.is_running = running
    service.failed_batches = 2
    service.failed_records = 37
    app.state.ingestion_service = service
    body = _get_health(app)

    assert body["ingestion"]["failedBatches"] == 2
    assert body["ingestion"]["failedRecords"] == 37
    [advisory] = [
        item for item in body["advisories"]
        if item["id"] == "ingestion-write-failures"
    ]
    assert "2 batches (37 records)" in advisory["summary"]
    assert "dropped the affected records and will not retry them" in advisory["detail"]
    assert status in advisory["detail"]
    assert "ingestion_batch_failed" in advisory["detail"]
    assert "schema mismatch" in advisory["detail"]
    assert "full disk" in advisory["detail"]
    assert ("restart the app" in advisory["detail"]) is not running


WRITE_FAILURES_AT = datetime(2026, 10, 30, 12, 0, tzinfo=UTC)
SECRET_ARGUMENT_ERROR = (
    "(sqlalchemy.dialects.postgresql.asyncpg.Error) <class 'asyncpg.exceptions.DataError'>: "
    "invalid input for query argument $4: '/login?token=s3cr3t' (expected str, got int)"
)


def _failing_service(
    *, failed_batches_ago: list[timedelta], written_ago: timedelta | None
) -> LogIngestionService:
    service = _running_service(file_missing=False)
    service.failed_batches = 3
    service.failed_records = 300
    service.last_batch_error = BatchError(message=SECRET_ARGUMENT_ERROR, at=WRITE_FAILURES_AT)
    service.last_failed_batch_times.extend(WRITE_FAILURES_AT - ago for ago in failed_batches_ago)
    if written_ago is not None:
        service.last_written_at = WRITE_FAILURES_AT - written_ago
    return service


def test_write_failures_are_critical_while_batches_keep_failing_and_nothing_lands() -> None:
    service = _failing_service(
        failed_batches_ago=[timedelta(minutes=2), timedelta(seconds=20)], written_ago=timedelta(minutes=6)
    )
    advisory = health_report._write_failures_advisory(service, WRITE_FAILURES_AT)
    assert advisory.severity == "critical"
    assert advisory.summary == (
        "Every write in the last 5 minutes failed. 3 batches (300 records) could "
        "not be written to the database since startup."
    )


def test_write_failures_are_critical_when_nothing_was_ever_written() -> None:
    service = _failing_service(failed_batches_ago=[timedelta(minutes=1), timedelta(seconds=20)], written_ago=None)
    assert health_report._write_failures_advisory(service, WRITE_FAILURES_AT).severity == "critical"


def test_one_failed_batch_on_a_quiet_server_is_a_warning() -> None:
    service = _failing_service(failed_batches_ago=[timedelta(minutes=40), timedelta(seconds=20)], written_ago=None)
    advisory = health_report._write_failures_advisory(service, WRITE_FAILURES_AT)
    assert advisory.severity == "warning"
    assert advisory.summary == "3 batches (300 records) could not be written to the database since startup."


def test_write_failures_stay_a_warning_while_some_writes_land() -> None:
    service = _failing_service(
        failed_batches_ago=[timedelta(minutes=2), timedelta(seconds=20)], written_ago=timedelta(minutes=1)
    )
    assert health_report._write_failures_advisory(service, WRITE_FAILURES_AT).severity == "warning"


def test_write_failures_older_than_five_minutes_are_a_warning() -> None:
    service = _failing_service(failed_batches_ago=[timedelta(minutes=7), timedelta(minutes=6)], written_ago=None)
    assert health_report._write_failures_advisory(service, WRITE_FAILURES_AT).severity == "warning"


def test_public_health_never_quotes_the_write_error():
    now = datetime.now(UTC)
    service = _running_service(file_missing=False)
    service.failed_batches = 2
    service.failed_records = 2
    service.last_batch_error = BatchError(message=SECRET_ARGUMENT_ERROR, at=now)
    service.last_failed_batch_times.extend([now - timedelta(seconds=40), now])
    app = make_app()
    app.state.ingestion_service = service
    with TestClient(app=app) as client:
        response = client.get("/health")

    assert "s3cr3t" not in response.text
    assert "query argument" not in response.text
    [advisory] = [item for item in response.json()["advisories"] if item["id"] == "ingestion-write-failures"]
    assert advisory["severity"] == "critical"
    assert "the last error under this instance on Settings > Agents" in advisory["detail"]


def _asn_advisories(
    monkeypatch: pytest.MonkeyPatch,
    *,
    loaded: bool = False,
    credentials: bool = False,
    scheduler_enabled: bool = True,
    mode: Literal["full", "agent"] = "full",
    logparser_enabled: bool = True,
) -> list:
    monkeypatch.setattr(health_report, "has_credentials", lambda _geoip_settings: credentials)
    settings = Settings()
    settings.scheduler.enabled = scheduler_enabled
    settings.app.mode = mode
    settings.logparser.enabled = logparser_enabled
    app = SimpleNamespace(state=SimpleNamespace(geoip_available=True, asn_available=loaded))
    return [a for a in collect_advisories(cast("Any", app), settings) if a.id == "asn-database-missing"]


def test_asn_advisory_absent_when_available(monkeypatch):
    assert _asn_advisories(monkeypatch, loaded=True) == []


@pytest.mark.parametrize(
    ("install", "expected", "unexpected"),
    [
        ({"credentials": True}, "Settings > Scheduler", "restart"),
        ({"credentials": True, "mode": "agent"}, "Restart this agent to try the download", "Settings > Scheduler"),
        ({"credentials": True, "scheduler_enabled": False}, "restart to try the download", "next refresh"),
        ({}, "Settings > Scheduler", "disabled"),
        ({"mode": "agent"}, "Restart this agent to load the file", "Settings > Scheduler"),
        ({"scheduler_enabled": False}, "restart to load the file", "Settings > Scheduler"),
    ],
    ids=["credentials", "credentials-agent", "credentials-no-scheduler", "head", "agent", "no-scheduler"],
)
def test_asn_advisory_names_a_step_that_works_on_this_install(monkeypatch, install, expected, unexpected):
    [advisory] = _asn_advisories(monkeypatch, **install)

    assert advisory.severity == "warning"
    assert expected in advisory.detail
    assert unexpected not in advisory.detail
    assert (advisory.remedy is None) is install.get("credentials", False)


def test_asn_advisory_absent_on_a_head_that_reads_no_logs(monkeypatch):
    assert _asn_advisories(monkeypatch, logparser_enabled=False) == []


def test_asn_advisory_covers_an_instance_that_reads_only_loki_error_logs(monkeypatch):
    monkeypatch.setenv("LOKI_URL", "http://loki:3100")
    monkeypatch.setenv("LOKI_ERROR_LOG_QUERIES", '{job="nginx", stream="stderr"}')
    assert len(_asn_advisories(monkeypatch, logparser_enabled=False)) == 1


def test_asn_advisory_does_not_ask_for_a_file_that_is_already_there(monkeypatch):
    monkeypatch.setenv("GEOIP_ASN_DB_PATH", "tests/GeoLite2-ASN-Test.mmdb")
    monkeypatch.setattr(health_report, "geoip_info", geoip_info)

    [advisory] = _asn_advisories(monkeypatch)

    assert "usable but not loaded" in advisory.detail
    assert "City database error" in advisory.detail
    assert advisory.remedy is None


@pytest.mark.parametrize("loaded", [True, False])
def test_running_ingestion_decides_asn_availability(loaded):
    """The flag only knows that a file opened, not that a reader has it."""
    app = make_app()
    service = _running_service(file_missing=False)
    asn_reader = MagicMock() if loaded else None
    service._lookups = GeoLookups.build(MagicMock(), asn_reader)
    app.state.ingestion_service = service
    app.state.asn_available = not loaded

    assert _get_health(app)["geoip"]["asnAvailable"] is loaded

    service.is_running = False
    assert _get_health(app)["geoip"]["asnAvailable"] is not loaded


def test_health_reports_asn_state():
    body = _get_health()
    assert isinstance(body["geoip"]["asnAvailable"], bool)
    assert "asnDbBuildDate" in body["geoip"]


def test_health_reports_a_failing_proxy_scan(monkeypatch):
    monkeypatch.setenv("APP_PROXY_ADVISORY", "true")
    monkeypatch.setattr(proxy_scan, "_last_error", "connect call failed ('10.0.0.5', 5432)")

    [a] = [x for x in _get_health()["advisories"] if x["id"] == "proxy-scan-failed"]
    detail = a["detail"]
    assert "10.0.0.5" not in detail
    assert "proxy_scan_failed" in detail


def test_proxy_advisory_setting_suppresses_scan_failure(monkeypatch):
    monkeypatch.setenv("APP_PROXY_ADVISORY", "false")

    monkeypatch.setattr(proxy_scan, "get_scan_error", lambda: "db down")
    monkeypatch.setattr(proxy_scan, "get_scan_findings", list)

    advisory_ids = {item["id"] for item in _get_health()["advisories"]}

    assert "proxy-scan-failed" not in advisory_ids


def _stale_view(age_days: int | None, *, available: bool | None = None):
    return GeoIPInfoView(
        available=age_days is not None if available is None else available,
        db_path="x",
        build_date=None,
        age_days=age_days,
    )


def _geoip_advisories(
    monkeypatch: pytest.MonkeyPatch,
    *,
    city_age_days: int | None,
    credentials: bool,
    asn_age_days: int | None = None,
    scheduler_enabled: bool = True,
    refresh_days: int = 7,
    city_available: bool | None = None,
):
    monkeypatch.setattr(
        health_report,
        "geoip_info",
        lambda path, _expected_type=None, _provider=None: _stale_view(
            asn_age_days if path == settings.geoip.asn_db_path else city_age_days,
            available=(
                None if path == settings.geoip.asn_db_path else city_available
            ),
        ),
    )
    monkeypatch.setattr(
        health_report,
        "has_credentials",
        lambda geoip_settings: credentials,
    )
    settings = Settings()
    settings.geoip.refresh_days = refresh_days
    settings.scheduler.enabled = scheduler_enabled
    settings.app.proxy_advisory = False
    app = SimpleNamespace(
        state=SimpleNamespace(geoip_available=True, asn_available=True)
    )
    return [
        advisory
        for advisory in collect_advisories(cast("Any", app), settings)
        if advisory.id.endswith("-database-stale")
    ]


def test_geoip_database_is_fresh_at_exact_refresh_window(monkeypatch):
    assert _geoip_advisories(
        monkeypatch,
        city_age_days=30,
        credentials=False,
    ) == []


_CREDENTIALS = "MAXMINDDB_USER_ID and MAXMINDDB_LICENSE_KEY"
_CONFIGURE = "MAXMINDDB_USER_ID=<account-id>\nMAXMINDDB_LICENSE_KEY=<license-key>\n"
_ENABLE = "SCHEDULER_ENABLED=true"
_CADENCE = "GEOIP_REFRESH_DAYS=30"


@pytest.mark.parametrize(
    ("days", "scheduler", "credentials", "remedy", "detail"),
    [
        (7, True, True, None, "Settings > Scheduler"),
        (7, True, False, _CREDENTIALS, "every 7 days"),
        (7, False, True, None, _ENABLE),
        (7, False, False, _CREDENTIALS, _ENABLE),
        (45, True, True, _CADENCE, "every 45 days"),
        (45, True, False, _CONFIGURE + _CADENCE, "every 45 days"),
        (45, False, True, f"{_ENABLE}\n{_CADENCE}", _ENABLE),
        (45, False, False, f"{_CONFIGURE}{_ENABLE}\n{_CADENCE}", _ENABLE),
    ],
)
def test_stale_geoip_advisory(monkeypatch, days, scheduler, credentials, remedy, detail):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=credentials,
        scheduler_enabled=scheduler,
        refresh_days=days,
    )

    assert advisory.id == "geoip-database-stale"
    assert advisory.severity == "warning"
    assert "31 days old" in advisory.summary
    assert ("no MaxMind credentials" in advisory.summary) == (not credentials)
    if credentials and not scheduler and days <= 30:
        assert "automatic refresh is disabled" in advisory.summary
    assert advisory.remedy == remedy
    assert advisory.detail is not None and detail in advisory.detail
    manual, _, automatic = advisory.detail.partition("For automatic refresh")
    if days <= 30 and (scheduler or credentials):
        if not scheduler or not credentials:
            assert "restart" in manual
        return

    setup, _, after_restart = automatic.partition("restart the app")
    if not credentials:
        assert "configure the credentials" in setup
        if not scheduler:
            assert "credentials are not required" in manual
    if not scheduler:
        assert "restart" in manual.partition("replace")[2]
        assert _ENABLE in setup
    if days > 30:
        assert "GEOIP_REFRESH_DAYS to 30 or less" in setup
        assert "database services are active" in after_restart.partition("Run now")[0]
    assert "Settings > Scheduler" in after_restart
    assert "Run now" in after_restart


def test_geoip_database_without_age_metadata_emits_no_stale_advisory(monkeypatch):
    assert _geoip_advisories(
        monkeypatch,
        city_age_days=None,
        credentials=False,
        city_available=True,
    ) == []


def test_stale_asn_database_gets_its_own_advisory(monkeypatch):
    advisories = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=True,
        asn_age_days=31,
    )

    assert sorted(advisory.id for advisory in advisories) == [
        "asn-database-stale",
        "geoip-database-stale",
    ]


def _listener_advisories(state: str | None, *, db_available: bool = True):
    settings = Settings()
    settings.app.proxy_advisory = False
    app_state = SimpleNamespace(
        geoip_available=True,
        asn_available=True,
        db_available=db_available,
    )
    if state is not None:
        app_state.channels_backend = SimpleNamespace(state=state)
    app = SimpleNamespace(state=app_state)
    return [
        advisory
        for advisory in collect_advisories(cast("Any", app), settings)
        if advisory.id == "live-feed-listener-down"
    ]


def test_listener_reconnecting_emits_advisory():
    [advisory] = _listener_advisories("reconnecting")

    assert advisory.severity == "warning"
    assert advisory.summary.count(".") == 1
    assert "reconnects on its own" in (advisory.detail or "")


def test_listener_degraded_with_database_active_emits_advisory():
    [advisory] = _listener_advisories("degraded")

    assert "receive no events" in advisory.summary


def test_listener_ok_or_absent_emits_no_advisory():
    assert _listener_advisories("ok") == []
    assert _listener_advisories(None) == []


def test_listener_advisory_is_suppressed_while_database_is_unavailable():
    assert _listener_advisories("degraded", db_available=False) == []


def test_health_lists_a_failed_daily_job_until_it_succeeds():
    async def noop() -> None:
        return None

    app = make_app()
    scheduler = AsyncIOScheduler(timezone=UTC)
    scheduler.add_job(noop, IntervalTrigger(days=1), id="geoip-refresh", name="Refresh GeoLite2 databases from MaxMind")
    tracker = JobRunTracker()
    app.state.scheduler = scheduler
    app.state.scheduler_tracker = tracker
    tracker._on_executed(
        cast("Any", SimpleNamespace(job_id="geoip-refresh", exception=RuntimeError("[Errno -3] internal.lan")))
    )

    with TestClient(app=app) as client:
        failing = client.get("/health").json()["advisories"]
        tracker._on_executed(cast("Any", SimpleNamespace(job_id="geoip-refresh", exception=None)))
        recovered = client.get("/health").json()["advisories"]

    assert [advisory["id"] for advisory in failing] == ["scheduled-jobs-failing"]
    assert "internal.lan" not in msgspec.json.encode(failing).decode()
    assert recovered == []


def _rejected_file_service(*, send_logs: bool = True) -> LogIngestionService:
    source = FileSource(Path("/var/log/access/access_geometrikks_json.log"))
    parser = LogParser(source_label=str(source.path), log_format="traefik-json", send_logs=send_logs)
    parser.reject_format([gjson()])
    service = LogIngestionService(
        inputs=[LogInput(source=source, parser=parser)],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    return service


def test_health_lists_rejected_sources_and_stays_healthy():
    app = make_app()
    app.state.ingestion_service = _rejected_file_service()
    body = _get_health(app)

    assert body["ingestion"]["formatRejectedSources"] == [
        {
            "kind": "file",
            "label": "/var/log/access/access_geometrikks_json.log",
            "reason": "no-match",
            "format": "traefik-json",
            "detectedFormat": "geometrikks-json",
        }
    ]
    assert body["status"] == "healthy"
    assert body["ingestion"]["status"] == "running"
    assert body["ingestion"]["missingFiles"] == []
    [advisory] = [item for item in body["advisories"] if item["id"] == "log-format-rejected"]
    assert advisory["severity"] == "warning"
    assert "/var/log/access/access_geometrikks_json.log" in advisory["summary"]


def test_loki_rejection_leaks_no_selector():
    query = '{job="zzqueryzz"}'
    source = LokiSource(
        url="http://loki:3100",
        query=query,
        label="loki:1",
        transport=httpx2.MockTransport(lambda request: httpx2.Response(500, request=request)),
    )
    parser = LogParser(source_label=f"loki:{query}", log_format="nginx")
    parser.reject_format([gjson()])
    service = LogIngestionService(
        inputs=[LogInput(source=source, parser=parser)],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True

    app = make_app()
    app.state.ingestion_service = service
    body = _get_health(app)

    assert body["ingestion"]["formatRejectedSources"][0]["label"] == "loki:1"
    [advisory] = [item for item in body["advisories"] if item["id"] == "log-format-rejected"]
    assert "LOKI_FORMATS" in advisory["remedy"]
    raw = msgspec.json.encode(body).decode()
    assert "loki:1" in raw
    assert "zzqueryzz" not in raw


def test_no_ingestion_service_means_no_entry_or_advisory():
    body = _get_health()

    assert body["ingestion"]["formatRejectedSources"] == []
    assert all(item["id"] != "log-format-rejected" for item in body["advisories"])


def test_no_match_under_send_logs_false_still_advises(monkeypatch):
    monkeypatch.setenv("LOGPARSER_SEND_LOGS", "false")

    app = make_app()
    app.state.ingestion_service = _rejected_file_service(send_logs=False)
    body = _get_health(app)

    [entry] = body["ingestion"]["formatRejectedSources"]
    assert entry["reason"] == "no-match"
    [advisory] = [item for item in body["advisories"] if item["id"] == "log-format-rejected"]
    assert advisory["severity"] == "warning"
    assert advisory["remedy"].endswith("restart GeoMetrikks.")

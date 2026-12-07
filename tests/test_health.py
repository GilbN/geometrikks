"""/health is liveness (always 200); /health/ready is readiness (503 without DB)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import msgspec
import pytest
from litestar import Litestar
from litestar.testing import TestClient

from geometrikks.domain.system import health_report
from geometrikks.domain.system.controllers import health as health_module
from geometrikks.domain.system.controllers.health import health, health_ready
from geometrikks.services.ingestion import LogIngestionService, LogInput
from geometrikks.services.ingestion.service import BatchError
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logsources import FileSource
from tests.support import ambient_settings_dependency


@pytest.fixture(autouse=True)
def isolate_computed_advisories(monkeypatch: pytest.MonkeyPatch) -> None:
    from geometrikks.lib.utils import GeoIPInfoView
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_policy_failures", [], raising=False)
    monkeypatch.setattr(
        health_report,
        "geoip_info",
        lambda path: GeoIPInfoView(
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


def test_ready_200_when_db_reachable(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    with TestClient(app=make_app()) as client:
        res = client.get("/health/ready")
        assert res.status_code == 200
        assert res.json() == {"ready": True}


def test_ready_503_for_agent_with_schema_timeout(monkeypatch):
    """A schema-timeout agent never starts ingestion; a reachable DB alone
    must not report it ready. Staying 503 makes an orchestrator restart it,
    which re-runs the schema wait."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_MODE", "agent")

    app = make_app()
    app.state.schema_wait_result = "timeout"
    with TestClient(app=app) as client:
        res = client.get("/health/ready")
    assert res.status_code == 503
    assert res.json() == {"ready": False}


def test_ready_200_for_agent_past_schema_gate(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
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


def test_health_degraded_when_tailed_file_missing(monkeypatch):
    """Ingestion running but a tailed log file has disappeared -> degraded,
    and the missing paths are surfaced in the payload."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    app.state.ingestion_service = _running_service(file_missing=True)
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["status"] == "degraded"
    assert body["ingestion"]["running"] is True
    assert body["ingestion"]["missingFiles"] == ["nginx_logs/access.log"]
    assert body["ingestion"]["unavailableSources"] == [
        {"kind": "file", "label": "nginx_logs/access.log", "reason": "missing"}
    ]


def test_health_exposes_uptime_and_activity_fields(monkeypatch):
    """started_at, ingestion.last_record_at and geoip.db_modified_at are
    present and null-safe: no app state and no GeoIP file must not break the
    probe."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    # make_app has no started_at in state and no ingestion service
    assert body["startedAt"] is None
    assert body["ingestion"]["lastRecordAt"] is None
    assert "dbBuildDate" in body["geoip"]


def test_health_started_at_from_app_state(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from datetime import datetime

    app = make_app()
    app.state.started_at = datetime(2026, 7, 31, 8, 0, 0, tzinfo=UTC)
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["startedAt"] == "2026-07-31T08:00:00+00:00"


def test_health_no_missing_files_stays_healthy(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    app.state.ingestion_service = _running_service(file_missing=False)
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["status"] == "healthy"
    assert body["ingestion"]["missingFiles"] == []
    assert body["ingestion"]["unavailableSources"] == []


def test_health_reads_each_source_status_once(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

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
    with TestClient(app=app) as client:
        client.get("/health")
    assert calls == 1


def test_health_crowdsec_disabled_by_default(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["crowdsec"] == {"enabled": False, "lapiReachable": None}


def test_health_crowdsec_enabled_and_down(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    app.state.crowdsec_service = object()
    app.state.crowdsec_stream_poller = SimpleNamespace(lapi_reachable=False)
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["crowdsec"] == {"enabled": True, "lapiReachable": False}
    # CrowdSec being down must not degrade the app status by itself
    assert body["status"] == "degraded"  # degraded because no ingestion in make_app


def test_health_full_mode_running_status(monkeypatch):
    """Full mode (default APP_MODE) with a running service reports mode
    "full" and ingestion.status "running", alongside the legacy boolean."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    app.state.ingestion_service = _running_service(file_missing=False)
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["mode"] == "full"
    assert body["ingestion"]["status"] == "running"
    assert body["ingestion"]["running"] is True
    assert body["schemaWait"] is None


def test_health_ingestion_status_degraded_when_service_not_running(monkeypatch):
    """A constructed-but-not-running service reports ingestion.status
    "degraded", with the legacy `running` boolean staying False alongside
    it -- pins the side-by-side compatibility contract for the degraded leg."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    service = _running_service(file_missing=False)
    service.is_running = False
    app.state.ingestion_service = service
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["ingestion"]["status"] == "degraded"
    assert body["ingestion"]["running"] is False


def test_health_ingestion_status_starting_before_startup_reaches_ingestion(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    app.state.ingestion_starting = True
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["ingestion"]["status"] == "starting"
    assert body["ingestion"]["running"] is False
    assert body["status"] == "healthy"


def test_health_logparser_disabled_is_not_degraded(monkeypatch):
    """LOGPARSER_ENABLED=false reports ingestion.status "disabled" and the
    overall status stays healthy -- disabled-by-config is not an outage."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["ingestion"]["status"] == "disabled"
    assert body["ingestion"]["running"] is False
    assert body["status"] == "healthy"


def test_health_degraded_when_services_paused_even_with_ingestion_disabled(monkeypatch):
    """The incident case: a UI head (LOGPARSER_ENABLED=false) whose startup
    probe failed. The database answers now, but nothing DB-bound is running."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")

    app = make_app()
    app.state.db_available = False
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["status"] == "degraded"
    assert body["database"] == {"reachable": True, "servicesActive": False}


def test_health_services_active_defaults_true_before_startup(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["database"]["servicesActive"] is True


def test_health_includes_registry_advisories_critical_first(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    from geometrikks.lib.advisories import Advisory
    from geometrikks.server import runtime, timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)

    app = make_app()
    runtime.get_advisories(app).set(Advisory(id="w", severity="warning", summary="w"))
    runtime.get_advisories(app).set(Advisory(id="c", severity="critical", summary="c"))
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert [a["id"] for a in body["advisories"]] == ["c", "w"]


def test_health_agent_mode_reports_schema_wait(monkeypatch):
    """Agent mode surfaces mode == "agent" and the recorded schema_wait_result."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_MODE", "agent")

    app = make_app()
    app.state.schema_wait_result = "ready"
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["mode"] == "agent"
    assert body["schemaWait"] == "ready"


def test_health_has_no_advisories_when_clean(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["advisories"] == []


@pytest.mark.parametrize("mode", ["full", "agent"])
def test_health_lists_old_env_names_in_use(monkeypatch, mode):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_MODE", mode)
    monkeypatch.setenv("LOGPARSER_HOST_NAME", "edge-01")

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()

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


@pytest.mark.parametrize("mode", ["full", "agent"])
@pytest.mark.parametrize(
    ("tz_env", "summary_reason"),
    [
        (None, "TZ is not set"),
        ("  ", "TZ is not set"),
        ("XYZ-2ABC", "TZ is not an IANA time zone name"),
        ("Europe/" + "X" * 300, "TZ is not an IANA time zone name"),
    ],
)
def test_health_warns_when_error_logs_fall_back_to_utc(monkeypatch, mode, tz_env, summary_reason):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_MODE", mode)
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
    if tz_env is not None and tz_env.strip():
        assert tz_env not in response.text


@pytest.mark.parametrize(
    "env",
    [
        {"LOGPARSER_ERROR_LOG_PATHS": "/logs/error.log", "TZ": "Europe/Oslo"},
        {"LOGPARSER_ERROR_LOG_PATHS": "/logs/error.log", "TZ": ":UTC"},
        {"LOGPARSER_ERROR_LOG_PATHS": "/logs/error.log", "LOGPARSER_ERROR_LOG_TIMEZONES": "Europe/Oslo"},
        {"LOGPARSER_ERROR_LOG_PATHS": "/logs/error.log", "TZ": "CET-1CEST", "LOGPARSER_ERROR_LOG_TIMEZONES": "UTC"},
        {"LOGPARSER_ERROR_LOG_PATHS": "/logs/caddy.log", "LOGPARSER_ERROR_LOG_FORMATS": "caddy-json"},
        {
            "LOGPARSER_ERROR_LOG_PATHS": "/logs/traefik.log",
            "LOGPARSER_ERROR_LOG_FORMATS": "traefik-json",
            "TZ": "CET-1CEST",
        },
        {},
    ],
)
def test_health_has_no_error_log_timezone_warning_when_a_zone_applies(monkeypatch, env):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.delenv("LOGPARSER_ERROR_LOG_PATHS", raising=False)
    monkeypatch.delenv("LOGPARSER_ERROR_LOG_FORMATS", raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()

    assert _error_log_timezone_advisories(body) == []


def test_health_warns_on_missing_tz_for_mixed_nginx_and_caddy_error_logs(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/logs/nginx.log","/logs/caddy.log"]')
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", '["nginx","caddy-json"]')

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()

    assert len(_error_log_timezone_advisories(body)) == 1


@pytest.mark.parametrize(
    ("env", "expects_warning"),
    [
        ({"LOKI_URL": "http://loki:3100", "LOKI_ERROR_LOG_QUERIES": '{job="nginx"}'}, True),
        (
            {
                "LOGPARSER_ERROR_LOG_PATHS": "/logs/error.log",
                "LOGPARSER_ERROR_LOG_TIMEZONES": "Europe/Oslo",
                "LOKI_URL": "http://loki:3100",
                "LOKI_ERROR_LOG_QUERIES": '{job="nginx"}',
            },
            True,
        ),
        (
            {
                "LOKI_URL": "http://loki:3100",
                "LOKI_ERROR_LOG_QUERIES": '{job="caddy"}',
                "LOKI_ERROR_LOG_FORMATS": "caddy-json",
            },
            False,
        ),
        (
            {
                "LOKI_URL": "http://loki:3100",
                "LOKI_ERROR_LOG_QUERIES": '{job="traefik"}',
                "LOKI_ERROR_LOG_FORMATS": "traefik-json",
                "TZ": "CET-1CEST",
            },
            False,
        ),
        (
            {
                "LOKI_URL": "http://loki:3100",
                "LOKI_ERROR_LOG_QUERIES": '{job="nginx"}',
                "LOKI_ERROR_LOG_TIMEZONES": "Europe/Oslo",
            },
            False,
        ),
    ],
)
def test_health_loki_error_log_timezone_advisory_and_opacity(monkeypatch, env, expects_warning):
    from typing import cast

    from geometrikks.services.ingestion.error_service import (
        ErrorLogIngestionService,
        ErrorLogInput,
    )
    from geometrikks.services.logsources import LokiSource

    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.delenv("TZ", raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)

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
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    monkeypatch.setattr(
        timescale,
        "_policy_failures",
        [
            timescale.PolicyFailure("retention", "geo_events", "boom"),
            timescale.PolicyFailure("compression", "access_logs", "boom"),
        ],
    )

    with TestClient(app=make_app()) as client:
        advisories = client.get("/health").json()["advisories"]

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


def test_health_reports_outdated_extensions(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    timescale._set_outdated_extensions([timescale.OutdatedExtension("timescaledb", "2.30.2", "2.32.1")])

    with TestClient(app=make_app()) as client:
        advisories = client.get("/health").json()["advisories"]

    [advisory] = [item for item in advisories if item["id"] == "timescaledb-extension-outdated"]
    assert advisory["severity"] == "warning"
    assert advisory["remedy"] == "ALTER EXTENSION timescaledb UPDATE;"
    assert advisory["docsUrl"] == (
        "https://geometrikks.dev/docs/get-started/upgrading/#database-image-updates"
    )


def test_health_has_no_extension_advisory_when_extensions_are_current(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)

    with TestClient(app=make_app()) as client:
        advisories = client.get("/health").json()["advisories"]

    assert "timescaledb-extension-outdated" not in {item["id"] for item in advisories}


def _assert_server_vocabulary(advisory: dict) -> None:
    text = " ".join(advisory[field] or "" for field in ("summary", "detail", "remedy")).lower()
    for retired_word in ("hostname", "home", "source filter"):
        assert retired_word not in text


def test_health_reports_server_name_pollution_advisory(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    from geometrikks.server.timescale import ServerNamePollution
    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=40, container_id_count=38),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    data = body["advisories"]
    assert len(data) == 1
    a = data[0]
    assert a["id"] == "server-name-pollution"
    assert a["severity"] == "warning"
    assert "38" in a["summary"] and "40" in a["summary"]
    assert a["remedy"] == "litestar backfill-server NAME --consolidate"
    _assert_server_vocabulary(a)


def test_health_reports_server_count_advisory_without_container_ids(monkeypatch):
    """Above the ceiling with no container IDs, the advisory must not claim
    the server names look like container IDs, and the count must read as the
    floor the capped probe actually proved."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    from geometrikks.server.timescale import (
        DISTINCT_SERVER_CEILING,
        ServerNamePollution,
    )
    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=DISTINCT_SERVER_CEILING + 1, container_id_count=0),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    data = body["advisories"]
    assert len(data) == 1
    a = data[0]
    assert a["id"] == "server-count"
    assert "container ID" not in a["summary"]
    assert f"{DISTINCT_SERVER_CEILING}+" in a["summary"]
    assert "real server" in a["detail"]
    assert a["remedy"] == "litestar backfill-server NAME --consolidate"
    _assert_server_vocabulary(a)


def test_server_location_undetected_advisory_names_the_server_settings():
    from geometrikks.lib.advisories import SERVER_LOCATION_UNDETECTED

    assert SERVER_LOCATION_UNDETECTED.id == "server-location-undetected"
    assert SERVER_LOCATION_UNDETECTED.remedy == "MAP_SERVER_LATITUDE and MAP_SERVER_LONGITUDE"
    _assert_server_vocabulary(msgspec.structs.asdict(SERVER_LOCATION_UNDETECTED))


def test_health_no_pollution_advisory_when_caggs_already_have_server(monkeypatch):
    """Polluted history is moot once the location CAGGs already carry the
    server dimension (fresh install / post-consolidation migration): the
    filter is not unaggregated and no migration is pending, so the advisory
    must not fire."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    from geometrikks.server.timescale import ServerNamePollution
    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=40, container_id_count=38),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["advisories"] == []


def test_health_no_pollution_advisory_when_not_polluted(monkeypatch):
    """A cached, non-None ServerNamePollution that is not actually `polluted`
    (few container-ID-looking server names) must not raise the advisory,
    regardless of the CAGG capability flag."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    from geometrikks.server import timescale
    from geometrikks.server.timescale import ServerNamePollution
    monkeypatch.setattr(
        timescale, "_server_name_pollution",
        ServerNamePollution(distinct_count=3, container_id_count=0),
    )
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["advisories"] == []


def test_health_publish_dropped_present(monkeypatch):
    """publish_dropped surfaces the ingestion service's counter, defaulting
    to 0 when there is no service."""
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    app = make_app()
    service = _running_service(file_missing=False)
    service.publish_dropped = 3
    app.state.ingestion_service = service
    with TestClient(app=app) as client:
        body = client.get("/health").json()
    assert body["ingestion"]["publishDropped"] == 3

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
    assert body["ingestion"]["publishDropped"] == 0


def test_health_exposes_write_failures_and_advises(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)

    app = make_app()
    service = _running_service(file_missing=False)
    service.failed_batches = 2
    service.failed_records = 37
    app.state.ingestion_service = service
    with TestClient(app=app) as client:
        body = client.get("/health").json()

    assert body["ingestion"]["failedBatches"] == 2
    assert body["ingestion"]["failedRecords"] == 37
    [advisory] = [
        item for item in body["advisories"]
        if item["id"] == "ingestion-write-failures"
    ]
    assert "2 batches (37 records)" in advisory["summary"]
    assert "dropped the affected records and will not retry them" in advisory["detail"]
    assert "continues processing new records" in advisory["detail"]
    assert "ingestion_batch_failed" in advisory["detail"]


def test_health_write_failure_advisory_reports_stopped_ingestion(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)

    app = make_app()
    service = _running_service(file_missing=False)
    service.is_running = False
    service.failed_batches = 2
    service.failed_records = 37
    app.state.ingestion_service = service
    with TestClient(app=app) as client:
        body = client.get("/health").json()

    assert body["ingestion"]["failedBatches"] == 2
    assert body["ingestion"]["failedRecords"] == 37
    [advisory] = [
        item for item in body["advisories"]
        if item["id"] == "ingestion-write-failures"
    ]
    assert "2 batches (37 records)" in advisory["summary"]
    assert "dropped the affected records and will not retry them" in advisory["detail"]
    assert "Ingestion is not running" in advisory["detail"]
    assert "ingestion_batch_failed" in advisory["detail"]
    assert "schema mismatch" in advisory["detail"]
    assert "full disk" in advisory["detail"]
    assert "restart the app" in advisory["detail"]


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


def test_public_health_never_quotes_the_write_error(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)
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


def _asn_advisories(app_state_asn: bool, asn_enabled: bool) -> list:
    from geometrikks.config.settings import Settings
    from geometrikks.domain.system.health_report import collect_advisories

    settings = Settings()
    settings.geoip.asn_enabled = asn_enabled
    app = SimpleNamespace(
        state=SimpleNamespace(geoip_available=True, asn_available=app_state_asn)
    )
    return [a for a in collect_advisories(cast("Any", app), settings) if a.id == "asn-database-missing"]


def test_asn_advisory_emitted_when_enabled_but_unavailable():
    advisories = _asn_advisories(app_state_asn=False, asn_enabled=True)
    assert len(advisories) == 1
    assert advisories[0].severity == "warning"
    assert "GEOIP_ASN_ENABLED=false" in (advisories[0].remedy or "")


def test_asn_advisory_absent_when_available():
    assert _asn_advisories(app_state_asn=True, asn_enabled=True) == []


def test_asn_advisory_absent_when_disabled():
    assert _asn_advisories(app_state_asn=False, asn_enabled=False) == []


def test_health_reports_asn_state(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)

    with TestClient(app=make_app()) as client:
        body = client.get("/health").json()
        assert isinstance(body["geoip"]["asnAvailable"], bool)
        assert "asnDbBuildDate" in body["geoip"]


def test_health_reports_a_failing_proxy_scan(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True
    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_PROXY_ADVISORY", "true")
    from geometrikks.domain.system import proxy_scan
    from geometrikks.server import timescale
    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    monkeypatch.setattr(proxy_scan, "_last_error", "db down")

    with TestClient(app=make_app()) as client:
        [a] = [x for x in client.get("/health").json()["advisories"] if x["id"] == "proxy-scan-failed"]
    detail = a["detail"]
    assert "db down" in detail
    assert "previous proxy findings remain visible" in detail
    assert "scheduled scans retry" in detail
    assert "proxy-peer-scan" in detail
    assert "Scheduler" in detail
    assert "app logs" in detail


def test_proxy_advisory_setting_suppresses_scan_failure(monkeypatch):
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setenv("APP_PROXY_ADVISORY", "false")
    from geometrikks.domain.system import proxy_scan
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    monkeypatch.setattr(proxy_scan, "get_scan_error", lambda: "db down")
    monkeypatch.setattr(proxy_scan, "get_scan_findings", list)

    with TestClient(app=make_app()) as client:
        advisory_ids = {
            item["id"] for item in client.get("/health").json()["advisories"]
        }

    assert "proxy-scan-failed" not in advisory_ids


def _stale_view(age_days: int | None, *, available: bool | None = None):
    from geometrikks.lib.utils import GeoIPInfoView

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
    asn_enabled: bool = False,
    asn_age_days: int | None = None,
    scheduler_enabled: bool = True,
    refresh_days: int = 7,
    city_available: bool | None = None,
):
    from geometrikks.config.settings import Settings
    from geometrikks.domain.system.health_report import collect_advisories
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    monkeypatch.setattr(
        health_report,
        "geoip_info",
        lambda path: _stale_view(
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
    settings.geoip.asn_enabled = asn_enabled
    settings.geoip.refresh_days = refresh_days
    settings.scheduler.enabled = scheduler_enabled
    settings.app.proxy_advisory = False
    app = SimpleNamespace(
        state=SimpleNamespace(geoip_available=True, asn_available=asn_enabled)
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


def test_geoip_database_is_stale_after_refresh_window_without_credentials(
    monkeypatch,
):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=False,
    )

    assert advisory.id == "geoip-database-stale"
    assert advisory.severity == "warning"
    assert "31 days old" in advisory.summary
    assert "no MaxMind credentials" in advisory.summary
    assert advisory.summary.count(".") == 1
    assert advisory.detail is not None and "30 days" in advisory.detail
    assert "every 7 days" in advisory.detail
    assert "geoip-refresh" in advisory.detail
    assert "restart" in advisory.detail
    assert advisory.remedy == "MAXMINDDB_USER_ID and MAXMINDDB_LICENSE_KEY"


def test_stale_geoip_database_with_credentials_reports_configured_cadence(
    monkeypatch,
):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=True,
        refresh_days=45,
    )

    assert "outside MaxMind's 30-day refresh window" in advisory.summary
    assert "not succeeding" not in advisory.summary
    assert advisory.summary.count(".") == 1
    assert advisory.detail is not None and "every 45 days" in advisory.detail
    assert "geoip-refresh" in advisory.detail
    assert "Settings > Scheduler" in advisory.detail
    assert "Run now" in advisory.detail
    assert "GEOIP_REFRESH_DAYS" in advisory.detail
    assert advisory.remedy == "GEOIP_REFRESH_DAYS=30"


def test_stale_geoip_database_with_credentials_when_scheduler_is_disabled(
    monkeypatch,
):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=45,
        credentials=True,
        scheduler_enabled=False,
        refresh_days=3,
    )

    assert "automatic refresh is disabled" in advisory.summary
    assert advisory.summary.count(".") == 1
    assert advisory.detail is not None and "restart" in advisory.detail
    assert "SCHEDULER_ENABLED=true" in advisory.detail
    assert "geoip-refresh job" not in advisory.detail


def test_stale_geoip_database_without_credentials_when_scheduler_is_disabled(
    monkeypatch,
):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=45,
        credentials=False,
        scheduler_enabled=False,
    )

    assert (
        advisory.detail is not None
        and "automatic refresh is disabled" in advisory.detail.lower()
    )
    manual_replace = advisory.detail.index("replace")
    manual_restart = advisory.detail.index("restart", manual_replace)
    assert manual_replace < manual_restart
    assert "credentials are not required" in advisory.detail.lower()
    automatic = advisory.detail.index("For automatic refresh")
    configure = advisory.detail.index("configure the credentials", automatic)
    enable = advisory.detail.index("SCHEDULER_ENABLED=true", configure)
    restart = advisory.detail.index("restart", enable)
    trigger = advisory.detail.index("Run now", restart)
    assert configure < enable < restart < trigger
    assert "Settings > Scheduler" in advisory.detail
    assert "next run" in advisory.detail
    assert "geoip-refresh job" not in advisory.detail
    assert advisory.remedy == "MAXMINDDB_USER_ID and MAXMINDDB_LICENSE_KEY"


@pytest.mark.parametrize(
    ("scheduler_enabled", "credentials"),
    [
        (True, True),
        (True, False),
        (False, True),
        (False, False),
    ],
)
def test_long_geoip_refresh_cadence_has_complete_automatic_recovery(
    monkeypatch,
    scheduler_enabled,
    credentials,
):
    [advisory] = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=credentials,
        scheduler_enabled=scheduler_enabled,
        refresh_days=45,
    )

    assert advisory.detail is not None
    automatic_start = advisory.detail.index("For automatic refresh")
    automatic = advisory.detail[automatic_start:]
    refresh_setting = automatic.index("GEOIP_REFRESH_DAYS to 30 or less")
    restart = automatic.index("restart")
    database_active = automatic.index("database services are active", restart)
    run_now = automatic.index("Run now", database_active)
    assert refresh_setting < restart < database_active < run_now
    assert "Settings > Scheduler" in automatic
    if not credentials:
        assert automatic.index("configure the credentials") < restart
    if not scheduler_enabled:
        assert automatic.index("SCHEDULER_ENABLED=true") < restart
        manual = advisory.detail[:automatic_start]
        assert manual.index("replace") < manual.index("restart")
    remedy = advisory.remedy or ""
    assert "GEOIP_REFRESH_DAYS=30" in remedy
    if not credentials:
        assert "MAXMINDDB_USER_ID" in remedy
        assert "MAXMINDDB_LICENSE_KEY" in remedy
    if not scheduler_enabled:
        assert "SCHEDULER_ENABLED=true" in remedy


def test_geoip_database_without_age_metadata_emits_no_stale_advisory(monkeypatch):
    assert _geoip_advisories(
        monkeypatch,
        city_age_days=None,
        credentials=False,
        city_available=True,
    ) == []


def test_stale_asn_database_gets_its_own_advisory_when_enabled(monkeypatch):
    advisories = _geoip_advisories(
        monkeypatch,
        city_age_days=31,
        credentials=True,
        asn_enabled=True,
        asn_age_days=31,
    )

    assert sorted(advisory.id for advisory in advisories) == [
        "asn-database-stale",
        "geoip-database-stale",
    ]


def test_stale_asn_database_is_ignored_when_disabled(monkeypatch):
    assert _geoip_advisories(
        monkeypatch,
        city_age_days=20,
        credentials=True,
        asn_enabled=False,
        asn_age_days=31,
    ) == []


def _listener_advisories(
    monkeypatch: pytest.MonkeyPatch,
    state: str | None,
    *,
    db_available: bool = True,
):
    from geometrikks.config.settings import Settings
    from geometrikks.domain.system.health_report import collect_advisories
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)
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


def test_listener_reconnecting_emits_advisory(monkeypatch):
    [advisory] = _listener_advisories(monkeypatch, "reconnecting")

    assert advisory.severity == "warning"
    assert advisory.summary.count(".") == 1
    assert "reconnects on its own" in (advisory.detail or "")


def test_listener_degraded_with_database_active_emits_advisory(monkeypatch):
    [advisory] = _listener_advisories(monkeypatch, "degraded")

    assert "receive no events" in advisory.summary


def test_listener_ok_or_absent_emits_no_advisory(monkeypatch):
    assert _listener_advisories(monkeypatch, "ok") == []
    assert _listener_advisories(monkeypatch, None) == []


def test_listener_advisory_is_suppressed_while_database_is_unavailable(monkeypatch):
    assert _listener_advisories(
        monkeypatch,
        "degraded",
        db_available=False,
    ) == []


def test_health_lists_a_failed_daily_job_until_it_succeeds(monkeypatch):
    from apscheduler.schedulers.asyncio import AsyncIOScheduler
    from apscheduler.triggers.interval import IntervalTrigger

    from geometrikks.server import timescale
    from geometrikks.server.scheduler_tracking import JobRunTracker

    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    async def noop() -> None:
        return None

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    monkeypatch.setattr(timescale, "_server_name_pollution", None)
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
    from tests.test_logparser_formats import gjson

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


def _health_body(monkeypatch, service: LogIngestionService | None) -> dict[str, Any]:
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_server_name_pollution", None)
    app = make_app()
    if service is not None:
        app.state.ingestion_service = service
    with TestClient(app=app) as client:
        return client.get("/health").json()


def test_health_lists_rejected_sources_and_stays_healthy(monkeypatch):
    body = _health_body(monkeypatch, _rejected_file_service())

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


def test_loki_rejection_leaks_no_selector(monkeypatch):
    import httpx2

    from geometrikks.services.logsources import LokiSource
    from tests.test_logparser_formats import gjson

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

    body = _health_body(monkeypatch, service)

    assert body["ingestion"]["formatRejectedSources"][0]["label"] == "loki:1"
    [advisory] = [item for item in body["advisories"] if item["id"] == "log-format-rejected"]
    assert "LOKI_FORMATS" in advisory["remedy"]
    raw = msgspec.json.encode(body).decode()
    assert "loki:1" in raw
    assert "zzqueryzz" not in raw


def test_no_ingestion_service_means_no_entry_or_advisory(monkeypatch):
    body = _health_body(monkeypatch, None)

    assert body["ingestion"]["formatRejectedSources"] == []
    assert all(item["id"] != "log-format-rejected" for item in body["advisories"])


def test_no_match_under_send_logs_false_still_advises(monkeypatch):
    monkeypatch.setenv("LOGPARSER_SEND_LOGS", "false")

    body = _health_body(monkeypatch, _rejected_file_service(send_logs=False))

    [entry] = body["ingestion"]["formatRejectedSources"]
    assert entry["reason"] == "no-match"
    [advisory] = [item for item in body["advisories"] if item["id"] == "log-format-rejected"]
    assert advisory["severity"] == "warning"
    assert advisory["remedy"].endswith("restart GeoMetrikks.")

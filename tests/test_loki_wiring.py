"""Loki inputs are built next to the file inputs at ingestion startup."""
from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import httpx2
import pytest
from litestar import Litestar
from litestar.testing import RequestFactory, TestClient

from geometrikks.config.settings import LogParserSettings, LokiSettings, Settings
from geometrikks.domain.system.controllers import health as health_module
from geometrikks.domain.system.controllers.health import health, health_ready
from geometrikks.domain.system.controllers.stats import stats
from geometrikks.domain.system.schemas import LokiSourceStats
from geometrikks.server.lifecycle import build_error_log_inputs, build_log_inputs
from geometrikks.services.ingestion import LogIngestionService, LogInput
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logsources import FileSource, LokiSource
from tests.support import ambient_settings_dependency

URL = "http://loki:3100"
QUERY = '{job="nginx"}'


def test_loki_inputs_follow_the_file_inputs() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None, log_paths=[Path("/var/log/access/a.log")], server_name=["head"]
        ),
        loki=LokiSettings(
            _env_file=None,
            url=URL,
            queries=['{job="nginx"}', '{job="traefik"}'],
            formats=["auto", "traefik-json"],
            server_names=["edge-01", "edge-02"],
            tenant_id="team-a",
            username="reader",
            password="s3cret",
            poll_interval=2.5,
            lookback=90,
        ),
    )

    inputs = build_log_inputs(settings)

    assert [log_input.source.kind for log_input in inputs] == ["file", "loki", "loki"]
    assert isinstance(inputs[0].source, FileSource)
    first, second = inputs[1].source, inputs[2].source
    assert isinstance(first, LokiSource) and isinstance(second, LokiSource)
    assert (first.label, second.label) == ("loki:1", "loki:2")
    assert (first.query, second.query) == ('{job="nginx"}', '{job="traefik"}')
    assert (first.server, second.server) == ("edge-01", "edge-02")
    assert (first.poll_interval, first.lookback) == (2.5, 90)
    assert first._auth == ("reader", "s3cret")
    assert first.tenant_id == "team-a"
    assert inputs[1].parser.source_label == 'loki:{job="nginx"}'
    assert inputs[1].parser.log_format_setting == "auto"
    assert inputs[2].parser.log_format_setting == "traefik-json"


def test_loki_only_builds_no_file_input(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")  # the suite's baseline pins it
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=LokiSettings(_env_file=None, url=URL, queries=['{job="nginx"}']),
    )
    inputs = build_log_inputs(settings)
    assert [log_input.source.kind for log_input in inputs] == ["loki"]
    assert inputs[0].source.server == "head"


def test_without_loki_only_file_inputs_are_built() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None),
        loki=LokiSettings(_env_file=None),
    )
    assert [log_input.source.kind for log_input in build_log_inputs(settings)] == ["file"]


def _service_with_loki(reason: str | None) -> LogIngestionService:
    """A real (never-started) service so Litestar DI type validation passes."""
    source = LokiSource(
        url=URL,
        query=QUERY,
        label="loki:1",
        server="edge-01",
        transport=httpx2.MockTransport(lambda request: httpx2.Response(500, request=request)),
    )
    source._unavailable_reason = reason
    parser = LogParser(source_label=f"loki:{QUERY}", log_format="nginx")
    parser.parsed_lines = 3
    service = LogIngestionService(
        inputs=[LogInput(source=source, parser=parser)],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    return service


async def _stats(ingestion_service: LogIngestionService | None):
    return await stats.fn(
        request=RequestFactory(app=Litestar()).get("/api/v1/stats"),
        settings=Settings(_env_file=None, logparser=LogParserSettings(_env_file=None)),
        ingestion_service=ingestion_service,
        error_ingestion_service=None,
    )


@pytest.mark.anyio
async def test_stats_lists_loki_sources() -> None:
    response = await _stats(_service_with_loki("rejected"))
    assert response.loki_sources == [
        LokiSourceStats(
            query=QUERY,
            label="loki:1",
            server="edge-01",
            available=False,
            reason="rejected",
            log_format="nginx",
            parsed_lines=3,
        )
    ]


@pytest.mark.anyio
async def test_stats_without_a_service_has_no_loki_sources() -> None:
    response = await _stats(None)
    assert response.loki_sources == []


def test_health_names_the_label_and_never_the_selector(monkeypatch: pytest.MonkeyPatch) -> None:
    async def db_up(app, timeout: float = 2.0) -> bool:
        return True

    monkeypatch.setattr(health_module, "_database_reachable", db_up)
    # Same app as tests/test_health.py::make_app.
    app = Litestar(
        route_handlers=[health, health_ready],
        dependencies=ambient_settings_dependency(),
    )
    app.state.ingestion_service = _service_with_loki("unreachable")

    with TestClient(app=app) as client:
        response = client.get("/health")

    body = response.json()
    assert body["status"] == "degraded"
    assert body["ingestion"]["unavailableSources"] == [
        {"kind": "loki", "label": "loki:1", "reason": "unreachable"}
    ]
    assert body["ingestion"]["missingFiles"] == ["loki:1"]
    assert "nginx" not in response.text


def test_build_error_log_inputs_wires_files_then_loki_with_opaque_labels() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            server_name=["head"],
            error_log_paths=[Path("/var/log/nginx/error.log")],
            error_log_timezones=["Europe/Oslo"],
            error_log_server_names=["edge-file"],
        ),
        loki=LokiSettings(
            _env_file=None,
            url=URL,
            error_log_queries=['{job="nginx-err"}', '{job="caddy-err"}'],
            error_log_formats=["nginx", "caddy-json"],
            error_log_timezones=["America/New_York", "UTC"],
            error_log_server_names=["edge-nginx", "edge-caddy"],
            tenant_id="team-a",
            username="reader",
            password="s3cret",
            poll_interval=3.5,
            lookback=120,
        ),
    )

    inputs = build_error_log_inputs(settings)

    assert [error_input.source.kind for error_input in inputs] == ["file", "loki", "loki"]
    assert isinstance(inputs[0].source, FileSource)
    first, second = inputs[1].source, inputs[2].source
    assert isinstance(first, LokiSource) and isinstance(second, LokiSource)
    assert (first.label, second.label) == ("loki-error:1", "loki-error:2")
    assert (first.query, second.query) == ('{job="nginx-err"}', '{job="caddy-err"}')
    assert (inputs[1].display_name, inputs[2].display_name) == ('{job="nginx-err"}', '{job="caddy-err"}')
    assert (inputs[1].server, inputs[2].server) == ("edge-nginx", "edge-caddy")
    assert (inputs[1].log_format, inputs[2].log_format) == ("nginx", "caddy-json")
    assert (inputs[1].zone.key, inputs[2].zone.key) == ("America/New_York", "UTC")
    assert (first.poll_interval, first.lookback) == (3.5, 120)
    assert first._auth == ("reader", "s3cret")
    assert first.tenant_id == "team-a"
    assert first._queries_env == "LOKI_ERROR_LOG_QUERIES"
    assert first._unavailable_log_level == "warning"


def test_error_loki_source_logs_rejection_at_warning_naming_error_env() -> None:
    from structlog.testing import capture_logs

    source = LokiSource(
        url=URL,
        query='{job="nginx-err"}',
        label="loki-error:1",
        queries_env="LOKI_ERROR_LOG_QUERIES",
        unavailable_log_level="warning",
    )
    with capture_logs() as logs:
        source._mark("rejected", "HTTP 400")
        source._mark("unreachable", "timeout")

    assert [log["log_level"] for log in logs] == ["warning", "warning"]
    assert "LOKI_ERROR_LOG_QUERIES" in logs[0]["hint"]
    assert logs[0]["label"] == "loki-error:1"
    assert logs[0]["query"] == '{job="nginx-err"}'

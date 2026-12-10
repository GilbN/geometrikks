"""`/stats` reports each configured error log source, whether or not its service runs."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from litestar import Litestar
from litestar.di import Provide
from litestar.testing import AsyncTestClient, RequestFactory

from geometrikks.config.settings import LogParserSettings, Settings
from geometrikks.domain.system.controllers.stats import stats
from geometrikks.domain.system.schemas import (
    ErrorSourceStatsView,
    IngestionStatsResponse,
)
from geometrikks.services.ingestion import LogIngestionService
from geometrikks.services.ingestion.error_service import (
    ErrorLogIngestionService,
    ErrorLogInput,
)
from geometrikks.services.logsources import FileSource

pytestmark = pytest.mark.anyio

FIRST = Path("/var/log/nginx/error.log")
SECOND = Path("/var/log/nginx/other-error.log")


def _settings(*paths: Path, logparser_enabled: bool = True) -> Settings:
    return Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None, enabled=logparser_enabled, error_log_paths=list(paths)
        ),
    )


def _service(*paths: Path) -> ErrorLogIngestionService:
    inputs = [
        ErrorLogInput(source=FileSource(path), zone=ZoneInfo("UTC"), log_format="nginx", server="edge")
        for path in paths
    ]
    return ErrorLogIngestionService(inputs, cast("Any", None), "does-not-exist.mmdb")


async def _stats_response(
    app: Litestar,
    settings: Settings,
    service: ErrorLogIngestionService | None,
    *,
    ingestion_service: LogIngestionService | None = None,
) -> IngestionStatsResponse:
    request = RequestFactory(app=app).get("/api/v1/stats")
    return await stats.fn(
        request=request,
        settings=settings,
        ingestion_service=ingestion_service,
        error_ingestion_service=service,
    )


async def _error_sources(
    app: Litestar, settings: Settings, service: ErrorLogIngestionService | None
) -> list[ErrorSourceStatsView]:
    return (await _stats_response(app, settings, service)).error_sources


async def test_stats_error_sources_from_service() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.inputs[0].lines_read = 4
    service.inputs[0].skipped = 2
    cast("FileSource", service.inputs[0].source).size_bytes = 2048
    service.ignored_lines = 5
    service.dropped_lines = 3
    cast("FileSource", service.inputs[1].source).size_bytes = 1024
    cast("FileSource", service.inputs[1].source)._unavailable_reason = "missing"

    response = await _stats_response(Litestar(), _settings(FIRST, SECOND), service)

    assert response.error_sources == [
        ErrorSourceStatsView(
            name=str(FIRST), available=True, reason=None, lines_read=4, skipped_lines=2, size_bytes=2048
        ),
        ErrorSourceStatsView(
            name=str(SECOND), available=False, reason="missing", lines_read=0, skipped_lines=0, size_bytes=None
        ),
    ]
    assert response.error_ignored_lines == 5
    assert response.error_dropped_lines == 3


async def test_stats_error_totals_with_running_access_ingestion() -> None:
    service = _service(FIRST)
    service.is_running = True
    service.inputs[0].lines_read = 10
    service.inputs[0].skipped = 3
    service.ignored_lines = 4
    service.dropped_lines = 2
    access_service = cast(
        "LogIngestionService",
        SimpleNamespace(
            parsed_lines=100,
            skipped_lines=1,
            pending_records=0,
            ignored_lines=7,
            total_processed=99,
            is_running=True,
            inputs=[],
        ),
    )

    response = await _stats_response(Litestar(), _settings(FIRST), service, ingestion_service=access_service)

    assert response.is_running is True
    assert response.total_skipped_lines == 1
    assert response.total_ignored_lines == 7
    assert response.error_sources == [
        ErrorSourceStatsView(name=str(FIRST), available=True, reason=None, lines_read=10, skipped_lines=3),
    ]
    assert response.error_ignored_lines == 4
    assert response.error_dropped_lines == 2


async def test_stats_error_sources_paused_db_down() -> None:
    app = Litestar()
    app.state.db_available = False

    response = await _stats_response(app, _settings(FIRST, SECOND), None)

    assert response.error_sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="paused", lines_read=0, skipped_lines=0),
        ErrorSourceStatsView(name=str(SECOND), available=False, reason="paused", lines_read=0, skipped_lines=0),
    ]
    assert response.error_ignored_lines == 0
    assert response.error_dropped_lines == 0


async def test_stats_error_sources_failed_after_start_failure() -> None:
    app = Litestar()
    app.state.error_ingestion_failed = True

    response = await _stats_response(app, _settings(FIRST), None)

    assert response.error_sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0, skipped_lines=0)
    ]
    assert response.error_ignored_lines == 0
    assert response.error_dropped_lines == 0


async def test_stats_error_sources_failed_after_unexpected_stop() -> None:
    service = _service(FIRST)
    service.unexpected_stop = True
    service.inputs[0].lines_read = 7
    service.inputs[0].skipped = 2
    service.ignored_lines = 1
    service.dropped_lines = 4

    response = await _stats_response(Litestar(), _settings(FIRST), service)

    assert response.error_sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=7, skipped_lines=2)
    ]
    assert response.error_ignored_lines == 1
    assert response.error_dropped_lines == 4


async def test_stats_error_sources_failed_after_reload_failure() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.reload_failed = True
    service.inputs[1].lines_read = 2
    service.inputs[1].skipped = 1
    service.ignored_lines = 3
    service.dropped_lines = 2

    response = await _stats_response(Litestar(), _settings(FIRST, SECOND), service)

    assert response.error_sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0, skipped_lines=0),
        ErrorSourceStatsView(name=str(SECOND), available=False, reason="failed", lines_read=2, skipped_lines=1),
    ]
    assert response.error_ignored_lines == 3
    assert response.error_dropped_lines == 2


async def test_stats_error_sources_clears_failure_after_a_good_reload() -> None:
    service = _service(FIRST)
    service.is_running = True
    service.reload_failed = True
    assert (await _error_sources(Litestar(), _settings(FIRST), service))[0].reason == "failed"

    service.reload_failed = False

    assert await _error_sources(Litestar(), _settings(FIRST), service) == [
        ErrorSourceStatsView(name=str(FIRST), available=True, reason=None, lines_read=0, skipped_lines=0)
    ]


async def test_stats_error_sources_paused_when_a_start_failed_while_the_db_is_down() -> None:
    app = Litestar()
    app.state.db_available = False
    app.state.error_ingestion_failed = True

    sources = await _error_sources(app, _settings(FIRST), None)

    assert sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="paused", lines_read=0, skipped_lines=0)
    ]


async def test_stats_error_sources_failed_for_an_attached_service_that_stopped() -> None:
    app = Litestar()
    app.state.db_available = False
    service = _service(FIRST)
    service.unexpected_stop = True

    sources = await _error_sources(app, _settings(FIRST), service)

    assert sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0, skipped_lines=0)
    ]


async def test_stats_error_sources_with_logparser_disabled() -> None:
    settings = _settings(FIRST, logparser_enabled=False)
    service = _service(FIRST)
    service.is_running = True
    service.inputs[0].lines_read = 3
    service.inputs[0].skipped = 1
    service.ignored_lines = 2
    service.dropped_lines = 4
    app = Litestar(
        route_handlers=[stats],
        dependencies={"settings": Provide(lambda: settings, sync_to_thread=False)},
    )
    app.state.error_ingestion_service = service

    async with AsyncTestClient(app=app) as client:
        response = await client.get("/stats")

    assert response.status_code == 200
    body = response.json()
    assert body["isRunning"] is False
    assert body["errorSources"] == [
        {
            "name": str(FIRST),
            "kind": "file",
            "available": True,
            "reason": None,
            "linesRead": 3,
            "skippedLines": 1,
            "sizeBytes": None,
        }
    ]
    assert body["errorIgnoredLines"] == 2
    assert body["errorDroppedLines"] == 4


async def test_stats_error_sources_empty_without_paths() -> None:
    service = _service(FIRST)
    service.ignored_lines = 9
    service.dropped_lines = 5
    response = await _stats_response(Litestar(), _settings(), service)

    assert response.error_sources == []
    assert response.error_ignored_lines == 0
    assert response.error_dropped_lines == 0


def _source_states(service: ErrorLogIngestionService) -> list[tuple[bool, str | None, int, int]]:
    return [
        (source.available, source.reason, source.lines_read, source.skipped_lines)
        for source in service.source_stats()
    ]


def test_source_stats_while_running() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.inputs[0].lines_read = 4
    service.inputs[0].skipped = 1
    cast("FileSource", service.inputs[1].source)._unavailable_reason = "missing"

    assert _source_states(service) == [(True, None, 4, 1), (False, "missing", 0, 0)]


def test_source_stats_paused_when_not_running() -> None:
    service = _service(FIRST)
    service.inputs[0].lines_read = 3
    service.inputs[0].skipped = 2

    assert _source_states(service) == [(False, "paused", 3, 2)]


def test_source_stats_failed_after_stopping_on_its_own() -> None:
    service = _service(FIRST, SECOND)
    service.unexpected_stop = True
    service.inputs[1].lines_read = 5
    service.inputs[1].skipped = 3

    assert _source_states(service) == [(False, "failed", 0, 0), (False, "failed", 5, 3)]


def test_source_stats_failed_after_a_reload_failure_while_running() -> None:
    service = _service(FIRST)
    service.is_running = True
    service.reload_failed = True

    assert _source_states(service) == [(False, "failed", 0, 0)]


async def test_stats_reports_loki_error_sources_running_and_paused() -> None:
    from geometrikks.config.settings import LokiSettings
    from geometrikks.services.logsources import LokiSource

    loki_query = '{job="caddy", container="caddy"} != "http.log.access"'
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, enabled=False),
        loki=LokiSettings(
            _env_file=None,
            url="http://loki:3100",
            error_log_queries=[loki_query],
            error_log_formats=["caddy-json"],
        ),
    )
    source = LokiSource(url="http://loki:3100", query=loki_query, label="loki-error:1", server="edge")
    source._unavailable_reason = "rejected"
    error_input = ErrorLogInput(
        source=source, log_format="caddy-json", server="edge", display_name=loki_query
    )
    error_input.lines_read = 6
    error_input.skipped = 2
    service = ErrorLogIngestionService([error_input], cast("Any", None), "does-not-exist.mmdb")
    service.is_running = True

    running = await _stats_response(Litestar(), settings, service)
    assert running.error_sources == [
        ErrorSourceStatsView(
            name=loki_query,
            kind="loki",
            available=False,
            reason="rejected",
            lines_read=6,
            skipped_lines=2,
            size_bytes=None,
        )
    ]

    paused_app = Litestar()
    paused_app.state.db_available = False
    paused = await _stats_response(paused_app, settings, None)
    assert paused.error_sources == [
        ErrorSourceStatsView(
            name=loki_query,
            kind="loki",
            available=False,
            reason="paused",
            lines_read=0,
            skipped_lines=0,
            size_bytes=None,
        )
    ]

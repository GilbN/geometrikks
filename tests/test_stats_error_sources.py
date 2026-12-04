"""`/stats` reports each configured error log source, whether or not its service runs."""
from __future__ import annotations

from pathlib import Path
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from litestar import Litestar
from litestar.di import Provide
from litestar.testing import AsyncTestClient, RequestFactory

from geometrikks.config.settings import LogParserSettings, Settings
from geometrikks.domain.system.controllers.stats import stats
from geometrikks.domain.system.schemas import ErrorSourceStatsView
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


async def _error_sources(
    app: Litestar, settings: Settings, service: ErrorLogIngestionService | None
) -> list[ErrorSourceStatsView]:
    request = RequestFactory(app=app).get("/api/v1/stats")
    response = await stats.fn(
        request=request,
        settings=settings,
        ingestion_service=None,
        error_ingestion_service=service,
    )
    return response.error_sources


async def test_stats_error_sources_from_service() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.inputs[0].lines_read = 4
    cast("FileSource", service.inputs[1].source)._unavailable_reason = "missing"

    sources = await _error_sources(Litestar(), _settings(FIRST, SECOND), service)

    assert sources == [
        ErrorSourceStatsView(name=str(FIRST), available=True, reason=None, lines_read=4),
        ErrorSourceStatsView(name=str(SECOND), available=False, reason="missing", lines_read=0),
    ]


async def test_stats_error_sources_paused_db_down() -> None:
    app = Litestar()
    app.state.db_available = False

    sources = await _error_sources(app, _settings(FIRST, SECOND), None)

    assert sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="paused", lines_read=0),
        ErrorSourceStatsView(name=str(SECOND), available=False, reason="paused", lines_read=0),
    ]


async def test_stats_error_sources_failed_after_start_failure() -> None:
    app = Litestar()
    app.state.error_ingestion_failed = True

    sources = await _error_sources(app, _settings(FIRST), None)

    assert sources == [ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0)]


async def test_stats_error_sources_failed_after_unexpected_stop() -> None:
    service = _service(FIRST)
    service.unexpected_stop = True
    service.inputs[0].lines_read = 7

    sources = await _error_sources(Litestar(), _settings(FIRST), service)

    assert sources == [ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=7)]


async def test_stats_error_sources_failed_after_reload_failure() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.reload_failed = True
    service.inputs[1].lines_read = 2

    sources = await _error_sources(Litestar(), _settings(FIRST, SECOND), service)

    assert sources == [
        ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0),
        ErrorSourceStatsView(name=str(SECOND), available=False, reason="failed", lines_read=2),
    ]


async def test_stats_error_sources_clears_failure_after_a_good_reload() -> None:
    service = _service(FIRST)
    service.is_running = True
    service.reload_failed = True
    assert (await _error_sources(Litestar(), _settings(FIRST), service))[0].reason == "failed"

    service.reload_failed = False

    assert await _error_sources(Litestar(), _settings(FIRST), service) == [
        ErrorSourceStatsView(name=str(FIRST), available=True, reason=None, lines_read=0)
    ]


async def test_stats_error_sources_paused_when_a_start_failed_while_the_db_is_down() -> None:
    app = Litestar()
    app.state.db_available = False
    app.state.error_ingestion_failed = True

    sources = await _error_sources(app, _settings(FIRST), None)

    assert sources == [ErrorSourceStatsView(name=str(FIRST), available=False, reason="paused", lines_read=0)]


async def test_stats_error_sources_failed_for_an_attached_service_that_stopped() -> None:
    app = Litestar()
    app.state.db_available = False
    service = _service(FIRST)
    service.unexpected_stop = True

    sources = await _error_sources(app, _settings(FIRST), service)

    assert sources == [ErrorSourceStatsView(name=str(FIRST), available=False, reason="failed", lines_read=0)]


async def test_stats_error_sources_with_logparser_disabled() -> None:
    settings = _settings(FIRST, logparser_enabled=False)
    service = _service(FIRST)
    service.is_running = True
    service.inputs[0].lines_read = 3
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
        {"name": str(FIRST), "available": True, "reason": None, "linesRead": 3}
    ]


async def test_stats_error_sources_empty_without_paths() -> None:
    sources = await _error_sources(Litestar(), _settings(), None)

    assert sources == []


def _source_states(service: ErrorLogIngestionService) -> list[tuple[bool, str | None, int]]:
    return [(source.available, source.reason, source.lines_read) for source in service.source_stats()]


def test_source_stats_while_running() -> None:
    service = _service(FIRST, SECOND)
    service.is_running = True
    service.inputs[0].lines_read = 4
    cast("FileSource", service.inputs[1].source)._unavailable_reason = "missing"

    assert _source_states(service) == [(True, None, 4), (False, "missing", 0)]


def test_source_stats_paused_when_not_running() -> None:
    service = _service(FIRST)
    service.inputs[0].lines_read = 3

    assert _source_states(service) == [(False, "paused", 3)]


def test_source_stats_failed_after_stopping_on_its_own() -> None:
    service = _service(FIRST, SECOND)
    service.unexpected_stop = True
    service.inputs[1].lines_read = 5

    assert _source_states(service) == [(False, "failed", 0), (False, "failed", 5)]


def test_source_stats_failed_after_a_reload_failure_while_running() -> None:
    service = _service(FIRST)
    service.is_running = True
    service.reload_failed = True

    assert _source_states(service) == [(False, "failed", 0)]

"""Error ingestion lifecycle: its own lifespan, DB recovery, the GeoIP refresh job and failure isolation."""
from __future__ import annotations

import asyncio
import os
import shutil
from collections.abc import MutableMapping
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest
from structlog.testing import capture_logs

from tests.support import enter_lifespan
from tests.test_file_source import wait_until
from tests.test_lifecycle_geoip import _patch_startup_collaborators
from tests.test_lifespan import _patch_recovery

pytestmark = pytest.mark.anyio

CITY_DB = Path("tests/GeoLite2-City-Test.mmdb")


def _patch_error_service(monkeypatch, lc) -> MagicMock:
    service = MagicMock()
    service.start = AsyncMock()
    service.stop = AsyncMock()
    monkeypatch.setattr(lc, "ErrorLogIngestionService", MagicMock(return_value=service))
    return service


def _error_events(logs: list[MutableMapping[str, Any]]) -> list[MutableMapping[str, Any]]:
    return [log for log in logs if log["event"].startswith("error_")]


async def test_lifespan_order():
    from geometrikks.server import lifecycle as lc

    assert lc.LIFESPAN.index(lc.error_ingestion_lifespan) == lc.LIFESPAN.index(lc.ingestion_lifespan) + 1


async def test_runs_with_logparser_disabled(monkeypatch, tmp_path):
    from geometrikks.server import lifecycle as lc
    from geometrikks.server import runtime

    error_log = tmp_path / "error.log"
    error_log.touch()
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", str(error_log))
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "Europe/Oslo")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            service = runtime.get_error_ingestion_service(cast("Any", app))
            assert service is not None
            assert service.is_running
            assert app.state.error_ingestion_failed is False

    ingestion.start.assert_not_awaited()
    assert not service.is_running
    assert runtime.get_error_ingestion_service(cast("Any", app)) is None
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": str(error_log), "format": "nginx", "zone": "Europe/Oslo"}]
    assert [log["event"] for log in logs].count("error_ingestion_stopped") == 1


async def test_disabled_when_no_paths(monkeypatch):
    from geometrikks.server import lifecycle as lc

    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    error_service_class = MagicMock()
    monkeypatch.setattr(lc, "ErrorLogIngestionService", error_service_class)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            assert not hasattr(app.state, "error_ingestion_service")

    error_service_class.assert_not_called()
    assert _error_events(logs) == []


async def test_invalid_tz_env_warns(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("TZ", "CET-1CEST")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    [warning] = [log for log in logs if log["event"] == "error_log_timezone_env_invalid"]
    assert warning["log_level"] == "warning"
    assert "CET-1CEST" in warning["detail"]
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": "/logs/error.log", "format": "nginx", "zone": "UTC"}]


async def test_unset_tz_env_warns_that_error_logs_read_as_utc(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    [warning] = [log for log in logs if log["event"] == "error_log_timezone_unset"]
    assert warning["log_level"] == "warning"
    assert "LOGPARSER_ERROR_LOG_TIMEZONES" in warning["detail"]
    assert "error_log_timezone_env_invalid" not in [log["event"] for log in logs]
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": "/logs/error.log", "format": "nginx", "zone": "UTC"}]


async def test_unset_tz_env_does_not_warn_when_every_source_has_a_zone(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "Europe/Oslo")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    assert "error_log_timezone_unset" not in [log["event"] for log in logs]


async def test_invalid_tz_env_does_not_warn_when_every_source_has_a_zone(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("TZ", "CET-1CEST")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "Europe/Oslo")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    assert "error_log_timezone_env_invalid" not in [log["event"] for log in logs]
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": "/logs/error.log", "format": "nginx", "zone": "Europe/Oslo"}]


async def test_valid_tz_env_does_not_warn(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("TZ", ":Europe/Oslo")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    assert "error_log_timezone_env_invalid" not in [log["event"] for log in logs]
    assert "error_log_timezone_unset" not in [log["event"] for log in logs]
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": "/logs/error.log", "format": "nginx", "zone": "Europe/Oslo"}]


async def test_db_degraded_boot_starts_no_error_service(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    _patch_startup_collaborators(monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True))
    error_service_class = MagicMock()
    monkeypatch.setattr(lc, "ErrorLogIngestionService", error_service_class)
    monkeypatch.setattr(lc, "_recover_database", AsyncMock())

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        assert not hasattr(app.state, "error_ingestion_service")

    error_service_class.assert_not_called()


async def test_start_failure_does_not_block_app(monkeypatch):
    from geometrikks.server import lifecycle as lc
    from geometrikks.services.ingestion.error_service import ErrorLogIngestionService

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    monkeypatch.setattr(ErrorLogIngestionService, "start", AsyncMock(side_effect=RuntimeError("boom")))

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            assert app.state.error_ingestion_failed is True
            assert not hasattr(app.state, "error_ingestion_service")
            assert app.state.ingestion_service is ingestion
            ingestion.start.assert_awaited_once()
            ingestion.stop.assert_not_awaited()

    [failure] = [log for log in logs if log["event"] == "error_ingestion_start_failed"]
    assert failure["log_level"] == "error"


async def test_shutdown_stop_failure_is_contained(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    error_service = _patch_error_service(monkeypatch, lc)
    error_service.stop.side_effect = RuntimeError("consumer died")

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    ingestion.stop.assert_awaited_once()
    assert "error_ingestion_stop_failed" in [log["event"] for log in logs]


async def test_stalled_error_stop_does_not_delay_the_access_stop(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    scheduler = cast("AsyncMock", lc.create_scheduler).return_value
    scheduler.running = True
    order: list[str] = []
    error_stop_entered = asyncio.Event()
    release_error_stop = asyncio.Event()
    access_stopped = asyncio.Event()

    async def stalled_error_stop(timeout=None):
        error_stop_entered.set()
        await release_error_stop.wait()
        order.append("error_ingestion")

    async def access_stop(timeout=None):
        order.append("ingestion")
        access_stopped.set()

    error_service = _patch_error_service(monkeypatch, lc)
    error_service.stop = AsyncMock(side_effect=stalled_error_stop)
    ingestion.stop = AsyncMock(side_effect=access_stop)
    scheduler.shutdown.side_effect = lambda wait=True: order.append("scheduler")

    app = SimpleNamespace(state=SimpleNamespace())

    async def run_app() -> None:
        async with enter_lifespan(app):
            pass

    app_task = asyncio.create_task(run_app())
    await asyncio.wait_for(access_stopped.wait(), timeout=5.0)
    await asyncio.wait_for(error_stop_entered.wait(), timeout=5.0)
    await asyncio.sleep(0.05)

    assert order == ["ingestion"]
    assert not app_task.done()

    release_error_stop.set()
    await asyncio.wait_for(app_task, timeout=5.0)

    assert order == ["ingestion", "error_ingestion", "scheduler"]
    assert not hasattr(app.state, "error_ingestion_service")


async def test_error_stop_failure_still_stops_access_and_scheduler(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    scheduler = cast("AsyncMock", lc.create_scheduler).return_value
    scheduler.running = True

    async def failing_error_stop(timeout=None):
        await asyncio.sleep(0)
        raise RuntimeError("consumer died")

    error_service = _patch_error_service(monkeypatch, lc)
    error_service.stop = AsyncMock(side_effect=failing_error_stop)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    ingestion.stop.assert_awaited_once()
    scheduler.shutdown.assert_called_once()
    assert [log["event"] for log in logs].count("error_ingestion_stop_failed") == 1


async def test_access_stop_failure_still_awaits_the_error_stop(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    finished: list[str] = []

    async def slow_error_stop(timeout=None):
        await asyncio.sleep(0.05)
        finished.append("error_ingestion")

    error_service = _patch_error_service(monkeypatch, lc)
    error_service.stop = AsyncMock(side_effect=slow_error_stop)
    ingestion.stop = AsyncMock(side_effect=RuntimeError("tail stuck"))

    app = SimpleNamespace(state=SimpleNamespace())
    with pytest.raises(RuntimeError, match="tail stuck"):
        async with enter_lifespan(app):
            pass

    assert finished == ["error_ingestion"]
    assert not hasattr(app.state, "error_ingestion_service")


async def test_error_stop_waits_for_the_access_stop_with_access_disabled(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    _patch_startup_collaborators(monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True))
    scheduler = cast("AsyncMock", lc.create_scheduler).return_value
    scheduler.running = True
    order: list[str] = []

    async def slow_error_stop(timeout=None):
        await asyncio.sleep(0.05)
        order.append("error_ingestion")

    error_service = _patch_error_service(monkeypatch, lc)
    error_service.stop = AsyncMock(side_effect=slow_error_stop)
    scheduler.shutdown.side_effect = lambda wait=True: order.append("scheduler")

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    assert order == ["error_ingestion", "scheduler"]


async def test_stop_error_ingestion_noop_without_service():
    from geometrikks.server import lifecycle as lc

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        await lc.stop_error_ingestion(cast("Any", app))

    assert logs == []
    assert not hasattr(app.state, "error_ingestion_service")


async def test_stop_disables_reloads_before_stopping():
    from geometrikks.server import lifecycle as lc

    calls: list[str] = []
    service = MagicMock()
    service.disable_reloads = MagicMock(side_effect=lambda: calls.append("disable_reloads"))
    service.stop = AsyncMock(side_effect=lambda timeout=None: calls.append("stop"))
    app = SimpleNamespace(state=SimpleNamespace(error_ingestion_service=service))

    await lc.stop_error_ingestion(cast("Any", app))

    assert calls == ["disable_reloads", "stop"]
    assert not hasattr(app.state, "error_ingestion_service")


async def test_recovery_starts_error_ingestion_with_access_disabled(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True)
    )
    error_service = _patch_error_service(monkeypatch, lc)
    clock = _patch_recovery(monkeypatch, lc, [True])

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        error_service.start.assert_not_awaited()
        await clock.tick(10.0)
        await asyncio.wait_for(app.state.db_recovery_task, timeout=10.0)
        assert app.state.db_available is True
        error_service.start.assert_awaited_once()
        assert app.state.error_ingestion_service is error_service
        assert app.state.error_ingestion_failed is False
        ingestion.start.assert_not_awaited()


async def test_recovery_without_error_paths_starts_nothing(monkeypatch):
    from geometrikks.server import lifecycle as lc

    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True)
    )
    error_service_class = MagicMock()
    monkeypatch.setattr(lc, "ErrorLogIngestionService", error_service_class)
    clock = _patch_recovery(monkeypatch, lc, [True])

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            await clock.tick(10.0)
            await asyncio.wait_for(app.state.db_recovery_task, timeout=10.0)
            assert app.state.db_available is True
            ingestion.start.assert_awaited_once()
            assert not hasattr(app.state, "error_ingestion_service")

    error_service_class.assert_not_called()
    assert _error_events(logs) == []


async def test_shutdown_stops_recovery_started_service(monkeypatch):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True)
    )
    order: list[str] = []
    error_service = _patch_error_service(monkeypatch, lc)
    error_service.disable_reloads = MagicMock(side_effect=lambda: order.append("error_disable_reloads"))
    error_service.stop = AsyncMock(side_effect=lambda timeout=None: order.append("error_ingestion"))
    ingestion.stop = AsyncMock(side_effect=lambda timeout=None: order.append("ingestion"))
    clock = _patch_recovery(monkeypatch, lc, [True])

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        await clock.tick(10.0)
        await asyncio.wait_for(app.state.db_recovery_task, timeout=10.0)
        error_service.start.assert_awaited_once()
        assert order == []

    assert sorted(order) == ["error_disable_reloads", "error_ingestion", "ingestion"]
    assert order.index("error_disable_reloads") < order.index("error_ingestion")
    assert not hasattr(app.state, "error_ingestion_service")


@pytest.mark.parametrize("cancel_before_shutdown", [False, True])
async def test_shutdown_during_error_start_unwinds_in_reverse_order(monkeypatch, cancel_before_shutdown):
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True)
    )
    scheduler = cast("AsyncMock", lc.create_scheduler).return_value
    scheduler.running = True
    order: list[str] = []
    entered = asyncio.Event()

    async def blocked(*args, **kwargs):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            order.append("cancelled")

    error_service = _patch_error_service(monkeypatch, lc)
    error_service.start.side_effect = blocked
    error_service.stop = AsyncMock(side_effect=lambda timeout=None: order.append("error_ingestion"))
    ingestion.stop = AsyncMock(side_effect=lambda timeout=None: order.append("ingestion"))
    scheduler.shutdown.side_effect = lambda wait=True: order.append("scheduler")
    clock = _patch_recovery(monkeypatch, lc, [True])

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        task = app.state.db_recovery_task
        await clock.tick(10.0)
        await asyncio.wait_for(entered.wait(), timeout=10.0)
        if cancel_before_shutdown:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    assert task.cancelled()
    assert order == ["cancelled", "error_ingestion", "ingestion", "scheduler"]
    error_service.stop.assert_awaited_once()
    assert not hasattr(app.state, "error_ingestion_service")


async def test_recovery_error_service_failure_keeps_access_ingestion(monkeypatch):
    from geometrikks.lib.advisories import DATABASE_RECOVERY_FAILED
    from geometrikks.server import lifecycle as lc
    from geometrikks.server import runtime

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    ingestion, _ = _patch_startup_collaborators(
        monkeypatch, lc, db_available=False, ensure=AsyncMock(return_value=True)
    )
    scheduler = cast("AsyncMock", lc.create_scheduler).return_value
    scheduler.running = True
    error_service = _patch_error_service(monkeypatch, lc)
    error_service.start.side_effect = RuntimeError("error service broke")
    clock = _patch_recovery(monkeypatch, lc, [True])

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            await clock.tick(10.0)
            await asyncio.wait_for(app.state.db_recovery_task, timeout=10.0)
            assert app.state.db_available is True
            assert app.state.ingestion_service is ingestion
            assert app.state.scheduler is scheduler
            ingestion.stop.assert_not_awaited()
            scheduler.shutdown.assert_not_called()
            assert app.state.error_ingestion_failed is True
            assert not hasattr(app.state, "error_ingestion_service")
            advisory_ids = [a.id for a in runtime.get_advisories(cast("Any", app)).snapshot()]
            assert DATABASE_RECOVERY_FAILED.id not in advisory_ids

    error_service.stop.assert_awaited_once()
    events = [log["event"] for log in logs]
    assert "db_recovery_failed" not in events
    assert "db_recovered" in events
    assert events.count("error_ingestion_start_failed") == 1


# ---------------------------------------------------------------------------
# refresh_geoip_job
# ---------------------------------------------------------------------------


@pytest.fixture
def refresh(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    from geometrikks.services.geoip import downloader
    from geometrikks.services.geoip.downloader import RefreshResult

    mock = AsyncMock(return_value=RefreshResult())
    monkeypatch.setattr(downloader, "refresh_geoip_databases", mock)
    return mock


def _fake_access_service(*, reload_error: Exception | None = None) -> MagicMock:
    service = MagicMock()
    service.readers_stale = MagicMock(return_value=True)
    service.reload_readers = AsyncMock(side_effect=reload_error)
    return service


async def _started_error_service(tmp_path: Path):
    from geometrikks.services.ingestion.error_service import (
        ErrorLogIngestionService,
        ErrorLogInput,
    )
    from geometrikks.services.logsources import FileSource

    error_log = tmp_path / "error.log"
    error_log.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    shutil.copy(CITY_DB, city_path)
    error_input = ErrorLogInput(
        source=FileSource(error_log, poll_interval=0.02),
        zone=ZoneInfo("UTC"),
        log_format="nginx",
        server="edge",
    )
    service = ErrorLogIngestionService([error_input], cast("Any", MagicMock()), city_path)
    await service.start()
    assert service._lookups is not None
    stat = os.stat(city_path)
    os.utime(city_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert service.readers_stale()
    return service


async def test_refresh_geoip_reloads_each_service_separately(refresh, monkeypatch, tmp_path):
    from geometrikks.config.settings import Settings
    from geometrikks.server.scheduler import refresh_geoip_job
    from geometrikks.services.ingestion import service as ingestion_service
    from geometrikks.services.ingestion.lookups import GeoLookups

    error_service = await _started_error_service(tmp_path)
    try:
        # The access reload fails: the error service still reloads and the job still raises.
        access_service = _fake_access_service(reload_error=RuntimeError("access reload broke"))
        app = SimpleNamespace(
            state=SimpleNamespace(ingestion_service=access_service, error_ingestion_service=error_service)
        )
        lookups_before = error_service._lookups
        with pytest.raises(RuntimeError, match="access reload broke"):
            await refresh_geoip_job(Settings(), cast("Any", app))
        access_service.reload_readers.assert_awaited_once()
        assert error_service._lookups is not lookups_before
        assert not error_service.readers_stale()
        assert error_service.reload_failed is False

        # The error reload fails: access still reloads, one event, and the job does not raise.
        stat = os.stat(error_service.geoip_path)
        os.utime(error_service.geoip_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
        access_service = _fake_access_service()
        app.state.ingestion_service = access_service
        original_build = GeoLookups.__dict__["build"]

        def broken_build(cls, reader, asn_reader) -> GeoLookups:
            raise RuntimeError("bad database")

        monkeypatch.setattr(GeoLookups, "build", classmethod(broken_build))
        lookups_before = error_service._lookups
        with capture_logs() as logs:
            await refresh_geoip_job(Settings(), cast("Any", app))
        access_service.reload_readers.assert_awaited_once()
        failures = [log for log in logs if log["event"] == "error_log_geoip_reload_failed"]
        assert len(failures) == 1
        assert failures[0]["log_level"] == "error"
        assert error_service.reload_failed is True
        assert error_service._lookups is lookups_before

        # A later successful reload clears the flag.
        monkeypatch.setattr(GeoLookups, "build", original_build)
        await refresh_geoip_job(Settings(), cast("Any", app))
        assert error_service.reload_failed is False
        assert error_service._lookups is not lookups_before

        # The City database does not open: the service logs it once and the job adds nothing.
        stat = os.stat(error_service.geoip_path)
        os.utime(error_service.geoip_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
        monkeypatch.setattr(ingestion_service, "create_reader", lambda *args, **kwargs: None)
        lookups_before = error_service._lookups
        with capture_logs() as logs:
            await refresh_geoip_job(Settings(), cast("Any", app))
        failures = [log for log in logs if log["event"] == "error_log_geoip_reload_failed"]
        assert len(failures) == 1
        assert error_service.reload_failed is True
        assert error_service._lookups is lookups_before
    finally:
        await error_service.stop(timeout=5.0)


async def test_refresh_geoip_skips_fresh_error_readers(refresh):
    from geometrikks.config.settings import Settings
    from geometrikks.server.scheduler import refresh_geoip_job

    error_service = MagicMock()
    error_service.readers_stale = MagicMock(return_value=False)
    error_service.reload_readers = AsyncMock()
    app = SimpleNamespace(state=SimpleNamespace(error_ingestion_service=error_service))

    await refresh_geoip_job(Settings(), cast("Any", app))

    error_service.reload_readers.assert_not_awaited()


async def test_missing_error_log_reads_missing_during_the_grace_and_recovers(monkeypatch, tmp_path):
    from geometrikks.config.settings import LogParserSettings, Settings
    from geometrikks.server.lifecycle import build_error_log_inputs, build_log_inputs
    from geometrikks.services.logsources import SourceStatus

    monkeypatch.setenv("DISABLE_WAIT", "false")
    access_log, error_log = tmp_path / "access.log", tmp_path / "error.log"
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None, log_paths=[access_log], error_log_paths=[error_log], server_name=["head"]
        ),
    )
    error_source = build_error_log_inputs(settings)[0].source
    access_source = build_log_inputs(settings)[0].source
    stop = asyncio.Event()
    error_ready = asyncio.ensure_future(error_source.wait_ready(stop))
    access_ready = asyncio.ensure_future(access_source.wait_ready(stop))
    try:
        await wait_until(lambda: not error_source.status().available, timeout=5.0)
        assert error_source.status() == SourceStatus(available=False, reason="missing")
        assert access_source.status() == SourceStatus(available=True)

        error_log.write_text("", encoding="utf-8")
        access_log.write_text("", encoding="utf-8")
        assert await asyncio.wait_for(error_ready, timeout=10.0) is True
        assert error_source.status() == SourceStatus(available=True)
        assert await asyncio.wait_for(access_ready, timeout=10.0) is True
    finally:
        stop.set()
        await asyncio.gather(error_ready, access_ready, return_exceptions=True)


async def test_readers_not_stale_with_asn_but_no_city_until_city_appears(tmp_path):
    from geometrikks.services.ingestion.error_service import (
        ErrorLogIngestionService,
        ErrorLogInput,
    )
    from geometrikks.services.logsources import FileSource

    error_log = tmp_path / "error.log"
    error_log.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    asn_path = tmp_path / "GeoLite2-ASN.mmdb"
    shutil.copy(Path("tests/GeoLite2-ASN-Test.mmdb"), asn_path)
    error_input = ErrorLogInput(
        source=FileSource(error_log, poll_interval=0.02),
        zone=ZoneInfo("UTC"),
        log_format="nginx",
        server="edge",
    )
    service = ErrorLogIngestionService(
        [error_input], cast("Any", MagicMock()), city_path, asn_db_path=asn_path
    )
    await service.start()
    try:
        assert service._lookups is None
        assert not service.readers_stale()

        shutil.copy(CITY_DB, city_path)
        assert service.readers_stale()
    finally:
        await service.stop()


@pytest.mark.parametrize("start_fails", [False, True], ids=["started", "failed"])
async def test_error_only_lifespan_wakes_heartbeat_writer_after_start_attempt(
    monkeypatch, tmp_path, start_fails: bool
) -> None:
    from geometrikks.domain.instances.heartbeat import HeartbeatWriter
    from geometrikks.server import lifecycle as lc
    from geometrikks.server import runtime

    error_log = tmp_path / "error.log"
    error_log.touch()
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", str(error_log))
    _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    service = _patch_error_service(monkeypatch, lc)
    if start_fails:
        service.start.side_effect = RuntimeError("boom")

    app = SimpleNamespace(state=SimpleNamespace())
    observed: list[tuple[bool, bool]] = []

    def record_wake(_self: HeartbeatWriter) -> None:
        observed.append(
            (
                runtime.get_error_ingestion_service(cast("Any", app)) is service,
                runtime.is_error_ingestion_failed(cast("Any", app)),
            )
        )

    monkeypatch.setattr(HeartbeatWriter, "beat_soon", record_wake)

    async with enter_lifespan(app):
        pass

    expected = (False, True) if start_fails else (True, False)
    assert observed == [expected]


async def test_disabled_error_lifespan_does_not_wake_heartbeat_writer(monkeypatch) -> None:
    from geometrikks.domain.instances.heartbeat import HeartbeatWriter
    from geometrikks.server import lifecycle as lc

    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.delenv("LOGPARSER_ERROR_LOG_PATHS", raising=False)
    _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    beat_soon = MagicMock()
    monkeypatch.setattr(HeartbeatWriter, "beat_soon", beat_soon)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass
    beat_soon.assert_not_called()


async def test_json_error_log_omits_zone_in_started_event_and_skips_tz_warning(monkeypatch) -> None:
    from geometrikks.server import lifecycle as lc

    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/caddy-error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", "caddy-json")
    _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    events = [log["event"] for log in logs]
    assert "error_log_timezone_unset" not in events
    assert "error_log_timezone_env_invalid" not in events
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [{"source": "/logs/caddy-error.log", "format": "caddy-json"}]


async def test_loki_error_log_starts_with_access_disabled_and_logs_query(monkeypatch) -> None:
    from geometrikks.server import lifecycle as lc

    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOKI_URL", "http://loki:3100")
    monkeypatch.setenv("LOKI_ERROR_LOG_QUERIES", '{job="nginx", stream="stderr"}')
    _patch_startup_collaborators(
        monkeypatch, lc, db_available=True, ensure=AsyncMock(return_value=True)
    )
    _patch_error_service(monkeypatch, lc)

    app = SimpleNamespace(state=SimpleNamespace())
    with capture_logs() as logs:
        async with enter_lifespan(app):
            pass

    [warning] = [log for log in logs if log["event"] == "error_log_timezone_unset"]
    assert "LOKI_ERROR_LOG_TIMEZONES" in warning["detail"]
    [started] = [log for log in logs if log["event"] == "error_ingestion_started"]
    assert started["sources"] == [
        {
            "source": "loki-error:1",
            "query": '{job="nginx", stream="stderr"}',
            "format": "nginx",
            "zone": "UTC",
        }
    ]

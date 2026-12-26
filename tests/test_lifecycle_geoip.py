"""Startup must attempt the GeoIP ensure and record availability in app state."""
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest

from geometrikks.config.settings import MapSettings, Settings
from geometrikks.server import lifecycle as lc
from geometrikks.server import runtime
from geometrikks.server.scheduler import (
    create_scheduler,
    refresh_geoip_job,
    refresh_server_location_job,
)
from tests.startup import patch_startup
from tests.support import enter_lifespan

pytestmark = pytest.mark.anyio


async def test_startup_records_geoip_availability(monkeypatch):
    ensure = AsyncMock(return_value=False)
    ingestion, resolve_self_location = patch_startup(monkeypatch, ensure=ensure)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    ensure.assert_awaited_once()
    resolve_self_location.assert_awaited_once()
    assert app.state.geoip_available is False
    assert app.state.self_location is None
    # ingestion is still constructed and start() is still invoked (the real
    # service early-returns without a GeoLite2 reader): geo-degraded, not dead
    ingestion.start.assert_awaited_once()


async def test_startup_sets_geoip_flag_even_without_database(monkeypatch):
    """GeoIP ensure does not need the DB; the flag must be accurate in DB-degraded mode."""

    ensure = AsyncMock(return_value=True)
    _, resolve_self_location = patch_startup(monkeypatch, db_available=False, ensure=ensure)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    ensure.assert_awaited_once()
    resolve_self_location.assert_awaited_once()
    assert app.state.geoip_available is True


async def test_startup_records_asn_availability(monkeypatch):
    ensure_asn = AsyncMock(return_value=True)
    patch_startup(monkeypatch, ensure_asn=ensure_asn)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    ensure_asn.assert_awaited_once()
    assert app.state.asn_available is True


async def test_asn_failure_does_not_flip_geoip_available(monkeypatch):
    ensure_asn = AsyncMock(return_value=False)
    patch_startup(monkeypatch, ensure_asn=ensure_asn)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    assert app.state.geoip_available is True
    assert app.state.asn_available is False


async def test_undetected_server_location_registers_advisory_when_detection_was_possible(
    monkeypatch,
):
    monkeypatch.setenv("MAP_AUTO_DETECT_SERVER_LOCATION", "true")
    patch_startup(monkeypatch)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        ids = [
            advisory.id
            for advisory in runtime.get_advisories(cast("Any", app)).snapshot()
        ]
        assert "server-location-undetected" in ids


async def test_no_server_location_advisory_when_geoip_is_missing(monkeypatch):
    """Geo-degraded mode has its own warning because detection never ran."""

    monkeypatch.setenv("MAP_AUTO_DETECT_SERVER_LOCATION", "true")
    patch_startup(monkeypatch, ensure=AsyncMock(return_value=False))

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        ids = [
            advisory.id
            for advisory in runtime.get_advisories(cast("Any", app)).snapshot()
        ]
        assert "server-location-undetected" not in ids


async def test_server_location_advisory_qualifies_the_scheduler_retry(monkeypatch):
    monkeypatch.setenv("MAP_AUTO_DETECT_SERVER_LOCATION", "true")
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    patch_startup(monkeypatch)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        advisories = runtime.get_advisories(cast("Any", app)).snapshot()
        advisory = next(a for a in advisories if a.id == "server-location-undetected")
        assert advisory.remedy == "MAP_SERVER_LATITUDE and MAP_SERVER_LONGITUDE"
        assert advisory.detail is not None
        assert (
            "When scheduling and background jobs are active, the "
            "server-location-refresh job retries detection."
            in advisory.detail
        )


async def test_scheduler_receives_the_app_for_reader_reloads(monkeypatch):
    """The geoip-refresh job resolves the ingestion service through the app
    at run time; the lifecycle must hand the app to create_scheduler."""

    patch_startup(monkeypatch)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    call = cast("AsyncMock", lc.create_scheduler).await_args
    assert call is not None
    assert call.kwargs["app"] is app


async def test_teardown_disables_reloads_before_stopping_ingestion(monkeypatch):
    """A geoip-refresh job mid-flight during shutdown must not restart the
    tail tasks after the lifecycle stopped them."""

    ingestion, _ = patch_startup(monkeypatch)
    order: list[str] = []
    ingestion.disable_reloads = MagicMock(side_effect=lambda: order.append("disable"))
    ingestion.stop = AsyncMock(side_effect=lambda timeout=None: order.append("stop"))

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    assert order == ["disable", "stop"]


async def test_geoip_refresh_job_covers_both_editions(monkeypatch):
    """The single geoip-refresh job must point at the wrapper that refreshes
    both editions and reloads the ingestion readers."""

    scheduler = await create_scheduler(MagicMock(), Settings())
    job = scheduler.get_job("geoip-refresh")
    assert job is not None
    assert job.func is refresh_geoip_job


async def test_scheduler_agent_mode_registers_only_geoip_refresh(monkeypatch):
    """Agent instances tail logs into a schema the primary owns: no CAGG or
    location-refresh maintenance jobs, no CrowdSec poll -- just GeoLite2 and
    the server-location refresh (on its own MAP_SERVER_LOCATION_REFRESH_HOURS cadence)."""

    scheduler = await create_scheduler(MagicMock(), Settings(), mode="agent")
    job_ids = {job.id for job in scheduler.get_jobs()}
    assert job_ids == {"geoip-refresh", "server-location-refresh"}


async def test_scheduler_skips_server_location_refresh_when_parser_disabled(monkeypatch):
    """A scheduler without an app cannot refresh app state or server locations."""

    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    scheduler = await create_scheduler(MagicMock(), Settings())
    job_ids = {job.id for job in scheduler.get_jobs()}
    assert "server-location-refresh" not in job_ids


async def test_scheduler_registers_server_location_refresh_for_a_ui_head(monkeypatch):
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    settings = Settings(map=MapSettings(auto_detect_server_location=True, _env_file=None))
    app = SimpleNamespace(state=SimpleNamespace())
    session_factory = MagicMock()

    scheduler = await create_scheduler(
        session_factory, settings, app=cast("Any", app)
    )
    job = scheduler.get_job("server-location-refresh")

    assert job is not None
    assert job.func is refresh_server_location_job
    assert job.args == (session_factory, settings, app)


async def test_scheduler_skips_server_location_refresh_for_a_ui_head_without_detection(
    monkeypatch,
):
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    settings = Settings(map=MapSettings(auto_detect_server_location=False, _env_file=None))
    app = SimpleNamespace(state=SimpleNamespace())

    scheduler = await create_scheduler(MagicMock(), settings, app=cast("Any", app))

    assert scheduler.get_job("server-location-refresh") is None


async def test_server_location_refresh_uses_its_own_cadence(monkeypatch):
    """The server-location refresh trigger comes from MAP_SERVER_LOCATION_REFRESH_HOURS;
    both env vars are set to prove GEOIP_REFRESH_DAYS cannot leak in."""

    monkeypatch.setenv("MAP_SERVER_LOCATION_REFRESH_HOURS", "6")
    monkeypatch.setenv("GEOIP_REFRESH_DAYS", "3")
    scheduler = await create_scheduler(MagicMock(), Settings())
    job = scheduler.get_job("server-location-refresh")
    assert job is not None
    assert job.trigger.interval == timedelta(hours=6)

"""The /api/v1/geo-locations/server-locations routes through the full app composition.

Same pattern as test_geo_locations_api_pg.py: create_app(settings=...) against
the scratch integration database, exercised through AsyncTestClient.
"""
from __future__ import annotations

from urllib.parse import quote

import pytest
from litestar.testing import AsyncTestClient

from geometrikks.config.settings import (
    LogParserSettings,
    MapSettings,
    Settings,
)
from geometrikks.server.core import create_app
from geometrikks.services.geoip.self_location import SelfLocation
from geometrikks.services.geoip.server_locations import upsert_auto_server_locations
from tests.integration.app_support import build_settings

pytestmark = pytest.mark.anyio


def _make_settings(migrated_database_url: str, **map_kwargs) -> Settings:
    # Ingestion would add this machine to server_locations at startup.
    settings = build_settings(migrated_database_url)
    return settings.model_copy(update={
        "logparser": LogParserSettings(enabled=False),
        "map": MapSettings.model_validate({**settings.map.model_dump(), **map_kwargs}),
    })


async def test_server_locations_endpoint_returns_merged_rows_and_default(
    migrated_database_url, pg_session_maker, clean_server_locations
):
    await upsert_auto_server_locations(
        pg_session_maker, ["nginx-01"], SelfLocation(latitude=60.39, longitude=5.32, source="external_ip")
    )
    # The override row comes from MAP_SERVER_LOCATIONS, reconciled into
    # server_locations by the app's own startup lifecycle, not seeded directly.
    # That reconcile always runs and would delete an override row missing from
    # this settings object.
    settings = _make_settings(migrated_database_url, server_locations={"nginx-02": (51.5, -0.12)})

    app = create_app(settings=settings)
    async with AsyncTestClient(app=app) as client:
        resp = await client.get("/api/v1/geo-locations/server-locations")

    assert resp.status_code == 200
    body = resp.json()
    server_locations = {location["server"]: location for location in body["locations"]}
    assert server_locations["nginx-01"]["source"] == "auto"
    assert server_locations["nginx-01"]["latitude"] == pytest.approx(60.39)
    assert server_locations["nginx-01"]["longitude"] == pytest.approx(5.32)
    assert server_locations["nginx-01"]["detectedAt"] is not None
    assert server_locations["nginx-02"]["source"] == "override"
    assert server_locations["nginx-02"]["latitude"] == pytest.approx(51.5)
    assert server_locations["nginx-02"]["detectedAt"] is None
    assert body["default"] == {"latitude": 59.91, "longitude": 10.75}


async def test_server_locations_endpoint_empty_with_no_rows(migrated_database_url, clean_server_locations):
    settings = _make_settings(migrated_database_url)
    app = create_app(settings=settings)
    async with AsyncTestClient(app=app) as client:
        resp = await client.get("/api/v1/geo-locations/server-locations")

    assert resp.status_code == 200
    body = resp.json()
    assert body["locations"] == []
    assert body["default"] == {"latitude": 59.91, "longitude": 10.75}


async def test_delete_server_location_api_outcomes(
    migrated_database_url, pg_session_maker, clean_server_locations
):
    await upsert_auto_server_locations(
        pg_session_maker, ["retired-01"], SelfLocation(latitude=60.39, longitude=5.32, source="external_ip")
    )
    settings = _make_settings(migrated_database_url, server_locations={"pinned-01": (51.5, -0.12)})

    app = create_app(settings=settings)
    async with AsyncTestClient(app=app) as client:
        gone = await client.delete("/api/v1/geo-locations/server-locations/retired-01")
        pinned = await client.delete("/api/v1/geo-locations/server-locations/pinned-01")
        missing = await client.delete("/api/v1/geo-locations/server-locations/never-seen")
        after = await client.get("/api/v1/geo-locations/server-locations")

    assert gone.status_code == 204
    assert pinned.status_code == 409
    assert "MAP_SERVER_LOCATIONS" in pinned.json()["detail"]
    assert missing.status_code == 404
    server_locations = {location["server"]: location for location in after.json()["locations"]}
    assert set(server_locations) == {"pinned-01"}
    # No geo events in the scratch database, so no server has a last day.
    assert server_locations["pinned-01"]["lastEventDay"] is None


@pytest.mark.parametrize("server", ["edge 01", "nas.lan"])
async def test_delete_server_location_round_trips_the_encoded_name(
    server, migrated_database_url, pg_session_maker, clean_server_locations
):
    await upsert_auto_server_locations(
        pg_session_maker,
        [server, "edge", "nas"],
        SelfLocation(latitude=60.39, longitude=5.32, source="external_ip"),
    )
    settings = _make_settings(migrated_database_url)

    app = create_app(settings=settings)
    async with AsyncTestClient(app=app) as client:
        deleted = await client.delete(f"/api/v1/geo-locations/server-locations/{quote(server, safe='')}")
        after = await client.get("/api/v1/geo-locations/server-locations")

    assert deleted.status_code == 204
    remaining = {location["server"] for location in after.json()["locations"]}
    assert remaining == {"edge", "nas"}

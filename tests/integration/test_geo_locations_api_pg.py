"""GeoLocation API through the full app composition on real TimescaleDB.

Exercises the production wiring end to end: create_app(settings=...) with the
SQLAlchemy + GeoAlchemy plugins, the GeoLocationService registered via
create_service_dependencies(), and the Advanced Alchemy limit_offset filter
dependencies, against the scratch integration database.
"""
from __future__ import annotations

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text

from geometrikks.server.core import create_app

pytestmark = pytest.mark.anyio


async def _seed_locations(session_maker, count: int) -> None:
    async with session_maker() as session:
        for i in range(count):
            await session.execute(
                text(
                    "INSERT INTO geo_locations "
                    "(geohash, latitude, longitude, geographic_point, country_code, "
                    " country_name, city, last_hit, created_at, updated_at) "
                    "VALUES (:geohash, :lat, :lon, "
                    " ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography, "
                    " 'NO', 'Norway', :city, now(), now(), now())"
                ),
                {"geohash": f"glpg{i}", "lat": 59.0 + i, "lon": 10.0 + i, "city": f"City {i}"},
            )
        await session.commit()


async def test_list_geo_locations_paginates_through_the_full_app(
    app_settings, pg_session_maker, clean_tables
):
    await _seed_locations(pg_session_maker, 5)

    app = create_app(settings=app_settings)
    async with AsyncTestClient(app=app) as client:
        page = await client.get(
            "/api/v1/geo-locations", params={"currentPage": 2, "pageSize": 2}
        )
        defaults = await client.get("/api/v1/geo-locations")

    assert page.status_code == 200
    body = page.json()
    assert body["total"] == 5
    assert body["limit"] == 2
    assert body["offset"] == 2
    assert len(body["items"]) == 2

    assert defaults.status_code == 200
    body = defaults.json()
    # Defaults must match the removed hand-written provider: page 1, size 10.
    assert body["limit"] == 10
    assert body["offset"] == 0
    assert body["total"] == 5
    assert len(body["items"]) == 5
    # Sanity-check one DTO row rather than the whole camelCase shape.
    assert {"id", "latitude", "longitude"} <= set(body["items"][0])

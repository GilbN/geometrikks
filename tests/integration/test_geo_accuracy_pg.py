"""Radius ranges for shared locations across raw events and complete buckets."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import text

from geometrikks.domain.geo.repositories import GeoLocationRepository
from geometrikks.domain.geo.schemas import GeoEventFilters
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.server.timescale import IP_LOCATION_CAGGS_NAMES, refresh_caggs_range
from tests.integration.test_geo_logs_pg import NOW, _seed_locations


@pytest.mark.anyio
@pytest.mark.parametrize("hours", [23, 72, 960])
async def test_radius_per_ip_across_bucket_edges(pg_engine, pg_session_maker, clean_tables, hours):
    end = NOW - timedelta(minutes=5)
    start = end - timedelta(hours=hours)
    async with pg_session_maker() as session:
        location = (await _seed_locations(session))["no"]
        await session.execute(text("""
            INSERT INTO geo_events (timestamp, location_id, ip_address, server, accuracy_radius_km)
            VALUES (:ts, :loc, :ip, 'oslo', :radius)
        """), [
            {"ts": ts, "loc": location, "ip": ip, "radius": radius}
            for ts, ip, radius in [
                (start, "192.0.2.10", 5),
                (start + timedelta(hours=36 if hours > 24 else 12), "192.0.2.10", 50),
                (end - timedelta(seconds=2), "192.0.2.10", None),
                (end, "192.0.2.10", 1000),
                (start, "192.0.2.20", 500),
                (start, "192.0.2.30", None),
            ]
        ])
        await session.commit()
    assert not await refresh_caggs_range(
        pg_engine, start=start - timedelta(days=1), end=NOW, caggs=IP_LOCATION_CAGGS_NAMES,
    )
    async with pg_session_maker() as session:
        logs, total = await GeoEventService(session=session).get_grouped_logs(
            start, end, GeoEventFilters(), limit=10, offset=0,
        )
        top = await GeoLocationRepository(session=session).get_location_top_ips(location, start, end)
        assert total == top.unique_ips == 3
        for rows in (logs, top.top_ips):
            assert [(r.ip_address, r.event_count, r.min_accuracy_radius_km, r.max_accuracy_radius_km) for r in rows] == [
                ("192.0.2.10", 3, 5, 50), ("192.0.2.20", 1, 500, 500), ("192.0.2.30", 1, None, None),
            ]

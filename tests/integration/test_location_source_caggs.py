"""Location CAGGs with server: shape, correctness, and the pollution gate."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from geometrikks.config.settings import get_settings
from geometrikks.server import timescale
from geometrikks.server.timescale import refresh_caggs_range, setup_timescaledb
from tests.integration.cagg_support import drop_view, view_columns
from tests.integration.geo_support import insert_events, insert_location

pytestmark = pytest.mark.anyio

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


async def _seed_geo_events(session_maker, servers: list[str], per_server: int = 5) -> None:
    """per_server events for each server, 2 days back (CAGG range, not raw-only)."""
    async with session_maker() as session:
        loc = await insert_location(
            session, geohash="u4xsx", latitude=59.9, longitude=10.7, country_code="NO", country_name="Norway", city="Oslo",
        )
        for server in servers:
            await insert_events(
                session, ts=NOW - timedelta(days=2), ip="203.0.113.7", server=server,
                location_id=loc, n=per_server, minute_step=-1,
            )
        await session.commit()


async def test_filtered_cagg_counts_match_raw(pg_engine, pg_session_maker, clean_tables):
    await _seed_geo_events(pg_session_maker, ["nginx-01", "traefik-01"], per_server=5)
    assert not await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=3), end=NOW,
        caggs=["location_hourly_stats"],
    )
    async with pg_engine.connect() as conn:
        filtered = (await conn.execute(text(
            "SELECT COALESCE(SUM(event_count), 0) FROM location_hourly_stats "
            "WHERE server = 'nginx-01'"
        ))).scalar_one()
        unfiltered = (await conn.execute(text(
            "SELECT COALESCE(SUM(event_count), 0) FROM location_hourly_stats"
        ))).scalar_one()
    assert filtered == 5
    assert unfiltered == 10


async def _old_location_view(conn, view: str, bucket: str) -> None:
    await drop_view(conn, view)
    await conn.execute(text(f"""
        CREATE MATERIALIZED VIEW {view} WITH (timescaledb.continuous) AS
        SELECT time_bucket('{bucket}', timestamp) AS bucket, location_id, COUNT(*) AS event_count
        FROM geo_events GROUP BY bucket, location_id WITH NO DATA
    """))


async def test_upgrade_replaces_old_shape(pg_engine, clean_tables):
    """Drop to the pre-server shape, rerun setup, assert the new shape."""
    async with pg_engine.begin() as conn:
        await _old_location_view(conn, "location_hourly_stats", "1 hour")
        await _old_location_view(conn, "location_daily_stats", "1 day")
    await setup_timescaledb(pg_engine, get_settings().analytics)
    assert "server" in await view_columns(pg_engine, "location_hourly_stats")
    assert timescale.location_caggs_have_server() is True


async def test_mixed_shape_upgrade_covers_both_caggs(pg_engine, clean_tables):
    """One CAGG upgraded, the other still pre-server (external drift):
    setup must migrate the laggard rather than declare the pair done and
    hand server-filtered queries a view without the column."""
    async with pg_engine.begin() as conn:
        await _old_location_view(conn, "location_daily_stats", "1 day")
    await setup_timescaledb(pg_engine, get_settings().analytics)
    assert "server" in await view_columns(pg_engine, "location_daily_stats")
    assert timescale.location_caggs_have_server() is True


async def test_pollution_gate_keeps_old_shape(pg_engine, pg_session_maker, clean_tables):
    """Container-ID server names present: setup must NOT migrate, and the flag
    plus cached pollution report must say so; consolidating then heals."""
    from geometrikks.server.timescale import CONTAINER_ID_THRESHOLD

    ids = [f"{i:012x}" for i in range(CONTAINER_ID_THRESHOLD)]
    await _seed_geo_events(pg_session_maker, ids, per_server=1)
    async with pg_engine.begin() as conn:
        await _old_location_view(conn, "location_hourly_stats", "1 hour")
        await _old_location_view(conn, "location_daily_stats", "1 day")

    await setup_timescaledb(pg_engine, get_settings().analytics)
    assert "server" not in await view_columns(pg_engine, "location_hourly_stats")
    assert timescale.location_caggs_have_server() is False
    pollution = timescale.get_server_name_pollution()
    assert pollution is not None
    assert pollution.polluted is True

    # Consolidate (the remedy) and rerun setup: migration happens.
    async with pg_engine.begin() as conn:
        await conn.execute(text("UPDATE geo_events SET server = 'geometrikks'"))
    await setup_timescaledb(pg_engine, get_settings().analytics)
    assert "server" in await view_columns(pg_engine, "location_hourly_stats")
    assert timescale.location_caggs_have_server() is True


async def test_repository_server_filter_reads_cagg(pg_engine, pg_session_maker, clean_tables):
    """7-day range + server filter goes through the CAGG and matches raw."""
    from geometrikks.domain.geo.repositories import GeoLocationRepository

    await _seed_geo_events(pg_session_maker, ["nginx-01", "traefik-01"], per_server=5)
    assert not await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=3), end=NOW,
        caggs=["location_hourly_stats"],
    )
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        rows = await repo.get_all_with_event_counts(
            from_timestamp=NOW - timedelta(days=7),
            to_timestamp=NOW + timedelta(hours=1),
            servers=["nginx-01"],
        )
    assert sum(r.event_count for r in rows) == 5

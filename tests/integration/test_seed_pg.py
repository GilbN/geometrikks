"""The seeder against the real schema, so it breaks in CI instead of rotting when a column changes."""
from __future__ import annotations

import dataclasses
from datetime import UTC, datetime, timedelta

import asyncpg
import pytest
from sqlalchemy import text

from tests.seed.config import SeedConfig
from tests.seed.seeder import asyncpg_dsn, run_seed
from tests.seed_support import FakeGeoSource

pytestmark = pytest.mark.anyio

SERVERS = ("seed-it-a", "seed-it-b")


async def test_seed_writes_linked_rows_and_refreshes(
    pg_engine, migrated_database_url, clean_tables, clean_server_locations
) -> None:
    config = SeedConfig(rows=3_000, days=3, visitors=150, batch_size=700, servers=SERVERS)

    stats = await run_seed(config, FakeGeoSource(), migrated_database_url)

    assert stats.failed_caggs == []
    assert stats.access_logs == 3_000
    async with pg_engine.connect() as conn:
        counts = (await conn.execute(text("""
            SELECT
                (SELECT count(*) FROM access_logs),
                (SELECT count(*) FROM geo_events),
                (SELECT count(*) FROM access_log_debug),
                (SELECT count(*) FROM access_log_debug d
                  WHERE d.access_log_id IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM access_logs a WHERE a.id = d.access_log_id)),
                (SELECT count(*) FROM geo_locations WHERE last_hit IS NULL),
                (SELECT count(*) FROM (
                    SELECT ip_address FROM geo_events GROUP BY 1 HAVING count(DISTINCT location_id) > 1
                ) moved),
                (SELECT sum(total_requests) FROM summary_daily_stats)
        """))).one()
        servers = (await conn.execute(text(
            "SELECT server FROM server_locations WHERE source = 'auto' ORDER BY server"
        ))).scalars().all()
        error_lines, orphan_lines, future_problems = (await conn.execute(text("""
            SELECT
                (SELECT count(*) FROM error_logs),
                (SELECT count(*) FROM error_logs e
                  WHERE NOT EXISTS (SELECT 1 FROM error_problems p WHERE p.key = e.problem_key)),
                (SELECT count(*) FROM error_problems WHERE first_seen > now())
        """))).one()

    access_logs, geo_events, debug_rows, dangling, unhit, moved, daily_total = counts
    assert (access_logs, geo_events, debug_rows) == (stats.access_logs, stats.geo_events, stats.debug_rows)
    assert geo_events == access_logs
    assert (dangling, unhit, moved) == (0, 0, 0)
    assert daily_total == access_logs
    assert list(servers) == list(SERVERS)
    assert error_lines == stats.error_lines > 0
    assert (orphan_lines, future_problems) == (0, 0)


async def test_seed_reset_empties_earlier_traffic_and_its_buckets(
    pg_engine, migrated_database_url, clean_tables, clean_server_locations
) -> None:
    first = SeedConfig(rows=800, days=4, visitors=60, servers=SERVERS)
    await run_seed(first, FakeGeoSource(), migrated_database_url)
    # Until the six-hourly full refresh stopped at the open bucket, it
    # materialized today's; a database can still hold one.
    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        for cagg in ("summary_daily_stats", "summary_hourly_stats", "server_daily_stats"):
            await conn.execute(f"CALL refresh_continuous_aggregate('{cagg}', NULL, NULL)")
    finally:
        await conn.close()

    # That refresh left the daily watermark at tomorrow, and a watermark never
    # moves back, so today's rows would stay out of the daily views. Seed
    # closed days only.
    end = datetime.now(UTC).replace(minute=0, second=0, microsecond=0) - timedelta(days=1)
    second = dataclasses.replace(first, rows=500, days=1, seed=7, end=end)
    stats = await run_seed(second, FakeGeoSource(), migrated_database_url, reset=True)

    assert stats.failed_caggs == []
    async with pg_engine.connect() as conn:
        access_logs, daily_total, hourly_total, server_events = (await conn.execute(text("""
            SELECT
                (SELECT count(*) FROM access_logs),
                (SELECT sum(total_requests) FROM summary_daily_stats),
                (SELECT sum(total_requests) FROM summary_hourly_stats),
                (SELECT sum(event_count) FROM server_daily_stats)
        """))).one()
        error_lines = (await conn.execute(text("SELECT count(*) FROM error_logs"))).scalar_one()
    assert access_logs == daily_total == hourly_total == server_events == stats.access_logs == 500
    assert error_lines == stats.error_lines

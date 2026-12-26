"""The scheduler's full refresh against real continuous aggregates."""
from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import text

from geometrikks.server.scheduler import refresh_all_caggs_job
from geometrikks.server.timescale import refresh_caggs_range

pytestmark = pytest.mark.anyio

TOTALS = text("""
    SELECT
        (SELECT count(*) FROM access_logs),
        (SELECT sum(total_requests) FROM summary_daily_stats),
        (SELECT sum(total_requests) FROM summary_hourly_stats)
""")


async def _insert(pg_engine, count: int, timestamp: datetime) -> None:
    async with pg_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent) "
                "SELECT :timestamp, '8.8.8.8', 'GET', '/', 200, 1 FROM generate_series(1, :count)"
            ),
            {"timestamp": timestamp, "count": count},
        )


async def test_rows_after_a_full_refresh_still_count(pg_engine, pg_session_maker, clean_tables) -> None:
    now = datetime.now(UTC)
    await _insert(pg_engine, 10, now - timedelta(days=2))
    await _insert(pg_engine, 10, now - timedelta(minutes=20))

    await refresh_all_caggs_job(pg_session_maker, raw_retention_days=180)
    await _insert(pg_engine, 5, datetime.now(UTC))

    async with pg_engine.connect() as conn:
        raw, daily, hourly = (await conn.execute(TOTALS)).one()
    assert raw == daily == hourly == 25


async def _drop_raw_older_than(pg_engine, days: int) -> None:
    async with pg_engine.begin() as conn:
        await conn.execute(
            text("SELECT drop_chunks('access_logs', older_than => make_interval(days => :days))"),
            {"days": days},
        )


async def _daily_requests(pg_engine) -> dict[date, int]:
    async with pg_engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT bucket, sum(total_requests) AS requests FROM summary_daily_stats GROUP BY bucket")
        )
        return {row.bucket.date(): int(row.requests) for row in rows}


@pytest.mark.parametrize("raw_retention_days", [180, 365], ids=["unchanged", "raised-after-the-drop"])
async def test_full_refresh_keeps_daily_history_whose_raw_rows_expired(
    pg_engine, pg_session_maker, clean_tables, raw_retention_days: int
) -> None:
    now = datetime.now(UTC)
    expired, late, recent = (now - timedelta(days=days) for days in (200, 20, 10))
    await _insert(pg_engine, 5, expired)
    await _insert(pg_engine, 5, recent)
    assert not await refresh_caggs_range(pg_engine, start=expired, end=now)
    await _drop_raw_older_than(pg_engine, 180)
    await _insert(pg_engine, 3, late)

    await refresh_all_caggs_job(pg_session_maker, raw_retention_days=raw_retention_days)

    assert await _daily_requests(pg_engine) == {expired.date(): 5, late.date(): 3, recent.date(): 5}


async def test_range_refresh_skips_days_without_raw_rows(pg_engine, clean_tables) -> None:
    """An import of one old and one recent file asks for a refresh of all days between them."""
    now = datetime.now(UTC)
    imported, expired, recent = (now - timedelta(days=days) for days in (300, 200, 10))
    await _insert(pg_engine, 5, expired)
    await _insert(pg_engine, 5, recent)
    assert not await refresh_caggs_range(pg_engine, start=expired, end=now)
    await _drop_raw_older_than(pg_engine, 180)
    await _insert(pg_engine, 2, imported)

    assert await refresh_caggs_range(pg_engine, start=imported, end=now) == []

    assert await _daily_requests(pg_engine) == {imported.date(): 2, expired.date(): 5, recent.date(): 5}

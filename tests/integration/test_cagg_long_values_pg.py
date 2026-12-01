"""URL and user-agent CAGGs refresh with values too long for a btree entry (#591)."""
from __future__ import annotations

import secrets
from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from sqlalchemy import text

from geometrikks.config.settings import get_settings
from geometrikks.server import timescale
from geometrikks.server.timescale import (
    UNBOUNDED_GROUP_COLUMNS,
    refresh_caggs_range,
    setup_timescaledb,
)
from tests.integration.test_top_caggs_pg import NOW, _insert_log

pytestmark = pytest.mark.anyio

SEED_HOUR = (NOW - timedelta(days=2)).replace(minute=0, second=0, microsecond=0)
# Random hex barely compresses, so the index entry stays past the 2704-byte cap.
LONG_VALUE = "/" + secrets.token_hex(3000)

# Past Postgres's 63-character identifier limit, as TimescaleDB's own names can be.
LEGACY_INDEX = "_materialized_hypertable_url_bucket_idx_from_before_the_fix_for_issue_591"
SHORT_VALUES = {"url": "/ok", "user_agent": "ua/1.0"}

GROUP_INDEX_SQL = """
    SELECT idx.relname AS index_name, att.attname AS first_column
    FROM timescaledb_information.continuous_aggregates ca
    JOIN pg_class mat ON mat.relname = ca.materialization_hypertable_name
    JOIN pg_namespace mat_ns ON mat_ns.oid = mat.relnamespace
        AND mat_ns.nspname = ca.materialization_hypertable_schema
    JOIN pg_index ind ON ind.indrelid = mat.oid
    JOIN pg_class idx ON idx.oid = ind.indexrelid
    JOIN pg_attribute att ON att.attrelid = mat.oid AND att.attnum = ind.indkey[0]
    WHERE ca.view_name = :view
"""


async def _materialization_table(conn, view: str) -> str:
    row = (await conn.execute(text("""
        SELECT materialization_hypertable_schema AS schema_name,
               materialization_hypertable_name AS table_name
        FROM timescaledb_information.continuous_aggregates WHERE view_name = :view
    """), {"view": view})).one()
    return f'"{row.schema_name}"."{row.table_name}"'


async def _first_columns(pg_engine, view: str) -> set[str]:
    async with pg_engine.connect() as conn:
        rows = await conn.execute(text(GROUP_INDEX_SQL), {"view": view})
        return {row.first_column for row in rows}


async def test_setup_leaves_no_index_on_unbounded_columns(pg_engine):
    for view, column in UNBOUNDED_GROUP_COLUMNS:
        assert column not in await _first_columns(pg_engine, view)
    for view in ("url_hourly_stats", "url_daily_stats"):
        assert "host" in await _first_columns(pg_engine, view), "the host filter keeps its index"


async def test_long_url_and_user_agent_refresh_with_their_neighbours(pg_engine, pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await _insert_log(session, ts=SEED_HOUR + timedelta(minutes=5), url=LONG_VALUE, user_agent=LONG_VALUE)
        await _insert_log(session, ts=SEED_HOUR + timedelta(minutes=6), url=SHORT_VALUES["url"], user_agent=SHORT_VALUES["user_agent"])
        await session.commit()

    views = [view for view, _ in UNBOUNDED_GROUP_COLUMNS]
    failed = await refresh_caggs_range(pg_engine, start=SEED_HOUR, end=NOW, caggs=views)

    assert failed == []
    async with pg_engine.connect() as conn:
        for view, column in UNBOUNDED_GROUP_COLUMNS:
            # The view itself would answer from raw rows through real-time
            # aggregation even when the refresh failed.
            table = await _materialization_table(conn, view)
            stored = (await conn.execute(text(f"SELECT {column} FROM {table}"))).scalars().all()
            assert sorted(stored, key=len) == [SHORT_VALUES[column], LONG_VALUE], view


async def test_setup_repairs_an_existing_install(pg_engine, pg_session_maker, clean_tables, monkeypatch):
    """An install from before the fix carries the index, and its refreshes fail until startup drops it."""
    # An older materialized bucket keeps startup's gap backfill out of it,
    # so only the refresh after startup can fill the new rows.
    older_hour = SEED_HOUR - timedelta(days=1)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=older_hour + timedelta(minutes=5), url="/older")
        await session.commit()
    assert await refresh_caggs_range(pg_engine, start=older_hour, end=SEED_HOUR, caggs=["url_hourly_stats"]) == []
    async with pg_engine.begin() as conn:
        table = await _materialization_table(conn, "url_hourly_stats")
        await conn.execute(text(f"CREATE INDEX {LEGACY_INDEX} ON {table} (url, bucket DESC)"))
    try:
        async with pg_session_maker() as session:
            await _insert_log(session, ts=SEED_HOUR + timedelta(minutes=5), url=LONG_VALUE)
            await _insert_log(session, ts=SEED_HOUR + timedelta(minutes=6), url=SHORT_VALUES["url"])
            await session.commit()
        assert await refresh_caggs_range(
            pg_engine, start=SEED_HOUR, end=NOW, caggs=["url_hourly_stats"]
        ) == ["url_hourly_stats"]

        logger = MagicMock()
        monkeypatch.setattr(timescale, "logger", logger)
        await setup_timescaledb(pg_engine, get_settings().analytics)

        assert "url" not in await _first_columns(pg_engine, "url_hourly_stats")
        async with pg_engine.connect() as conn:
            before = (await conn.execute(text(f"SELECT url FROM {table}"))).scalars().all()
        assert before == ["/older"]
        dropped = [call.kwargs for call in logger.info.call_args_list if call.args[:1] == ("cagg_group_index_dropped",)]
        assert dropped == [{"view": "url_hourly_stats", "index": LEGACY_INDEX[:63]}]
        assert await refresh_caggs_range(pg_engine, start=SEED_HOUR, end=NOW, caggs=["url_hourly_stats"]) == []
        async with pg_engine.connect() as conn:
            stored = (await conn.execute(text(f"SELECT url FROM {table}"))).scalars().all()
        assert sorted(stored, key=len) == [SHORT_VALUES["url"], "/older", LONG_VALUE]
    finally:
        async with pg_engine.begin() as conn:
            schema = table.split(".")[0]
            await conn.execute(text(f'DROP INDEX IF EXISTS {schema}."{LEGACY_INDEX[:63]}"'))

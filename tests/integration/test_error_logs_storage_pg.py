"""TimescaleDB policies and primary key for error_logs."""

from __future__ import annotations

import pytest
from sqlalchemy import text

pytestmark = pytest.mark.anyio


async def test_error_logs_is_hypertable(pg_engine):
    async with pg_engine.connect() as conn:
        is_hypertable = (await conn.execute(text(
            "SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'error_logs'"
        ))).scalar()
        pk_columns = (await conn.execute(text("""
            SELECT array_agg(a.attname ORDER BY k.position)
            FROM pg_constraint c
            CROSS JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, position)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
            WHERE c.conrelid = 'error_logs'::regclass AND c.conname = 'pk_error_logs' AND c.contype = 'p'
        """))).scalar()
    assert is_hypertable == 1
    assert pk_columns == ["id", "timestamp"]


async def test_error_logs_has_compression_and_retention(pg_engine):
    async with pg_engine.connect() as conn:
        procs = set((await conn.execute(text(
            "SELECT proc_name FROM timescaledb_information.jobs WHERE hypertable_name = 'error_logs'"
        ))).scalars().all())
    assert {"policy_compression", "policy_retention"} <= procs

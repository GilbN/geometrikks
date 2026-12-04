"""error_logs and error_problems against TimescaleDB: hypertable, policies, migration."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text

from tests.integration.conftest import clear_data_tables

pytestmark = pytest.mark.anyio

ERROR_TABLES = frozenset({"error_logs", "error_problems"})
# TimescaleDB adds <table>_<time_col>_idx when it converts a table to a hypertable.
TIMESCALE_TIME_INDEX = "error_logs_timestamp_idx"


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


async def test_error_problems_survives_retention_list(pg_engine):
    async with pg_engine.connect() as conn:
        retention_targets = set((await conn.execute(text(
            "SELECT hypertable_name FROM timescaledb_information.jobs "
            "WHERE proc_name = 'policy_retention'"
        ))).scalars().all())
        problems_table = (await conn.execute(text("SELECT to_regclass('error_problems')"))).scalar()
    assert problems_table == "error_problems"
    assert "error_problems" not in retention_targets


async def test_insert_error_log_with_null_client(pg_session_maker, clean_tables):
    from geometrikks.domain.error_logs.models import ErrorLog
    from geometrikks.domain.error_logs.repositories import ErrorLogRepository

    logged_at = datetime(2026, 12, 4, 10, 30, tzinfo=UTC)
    async with pg_session_maker() as session:
        repository = ErrorLogRepository(session=session, wrap_exceptions=False)
        created = await repository.add(ErrorLog(
            timestamp=logged_at,
            level="error",
            message="no live upstreams while connecting to upstream",
            problem_key="0" * 32,
            rules_version=1,
            client_ip=None,
            pid=1234,
            tid=5678,
            log_format="nginx",
            source_timezone="UTC",
            raw_line="2026/12/04 10:30:00 [error] 1234#5678: no live upstreams",
        ))
        await session.commit()
        created_id = created.id

    async with pg_session_maker() as session:
        repository = ErrorLogRepository(session=session, wrap_exceptions=False)
        stored = await repository.get_one(ErrorLog.id == created_id)

    assert stored.id is not None
    assert stored.client_ip is None
    assert stored.connection is None
    assert stored.timestamp == logged_at
    assert stored.problem_key == "0" * 32


async def test_error_problem_repository_reads_by_key(pg_session_maker, clean_tables):
    from geometrikks.domain.error_logs.models import ErrorProblem
    from geometrikks.domain.error_logs.repositories import ErrorProblemRepository

    key = "b" * 32
    async with pg_session_maker() as session:
        repository = ErrorProblemRepository(session=session, wrap_exceptions=False)
        await repository.add(ErrorProblem(
            key=key,
            log_format="nginx",
            level="error",
            signature="no live upstreams while connecting to upstream",
            rules_version=1,
            first_seen=datetime(2026, 12, 4, 10, 30, tzinfo=UTC),
        ))
        await session.commit()

    async with pg_session_maker() as session:
        repository = ErrorProblemRepository(session=session, wrap_exceptions=False)
        stored = await repository.get(key)

    assert stored.signature == "no live upstreams while connecting to upstream"


async def test_clean_tables_empties_error_tables(pg_engine):
    async with pg_engine.begin() as conn:
        await conn.execute(text("""
            INSERT INTO error_logs (timestamp, level, message, problem_key, rules_version,
                                    pid, tid, log_format, source_timezone, raw_line)
            VALUES (now(), 'error', 'boom', repeat('a', 32), 1, 1, 1, 'nginx', 'UTC', 'boom')
        """))
        await conn.execute(text("""
            INSERT INTO error_problems (key, log_format, level, signature, rules_version, first_seen)
            VALUES (repeat('a', 32), 'nginx', 'error', 'boom', 1, now())
        """))
    await clear_data_tables(pg_engine)
    async with pg_engine.connect() as conn:
        error_log_count = (await conn.execute(text("SELECT count(*) FROM error_logs"))).scalar()
        problem_count = (await conn.execute(text("SELECT count(*) FROM error_problems"))).scalar()
    assert error_log_count == 0
    assert problem_count == 0


def _only_error_tables(schema_object, name, type_, reflected, compare_to) -> bool:
    if type_ == "table":
        return name in ERROR_TABLES
    if type_ == "index" and name == TIMESCALE_TIME_INDEX:
        return False
    return schema_object.table.name in ERROR_TABLES


async def test_error_tables_match_migration(pg_engine):
    from geometrikks.domain.error_logs.models import ErrorLog

    async with pg_engine.connect() as connection:
        schema_diffs = await connection.run_sync(
            lambda sync_connection: compare_metadata(
                MigrationContext.configure(
                    sync_connection, opts={"compare_type": True, "include_object": _only_error_tables}
                ),
                ErrorLog.metadata,
            )
        )

    assert schema_diffs == []

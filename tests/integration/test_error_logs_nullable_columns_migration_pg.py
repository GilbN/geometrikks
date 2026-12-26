"""Migration a7c3e9f1b4d2 (nullable error_logs.pid/tid/source_timezone) on compressed TimescaleDB chunks."""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from advanced_alchemy.alembic.commands import AlembicCommands
from advanced_alchemy.config import AlembicAsyncConfig, SQLAlchemyAsyncConfig
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from geometrikks.config.settings import get_settings
from geometrikks.server.timescale import setup_timescaledb
from tests.integration.conftest import (
    IT_DBNAME,
    PG_HOST,
    PG_PASSWORD,
    PG_PORT,
    PG_USER,
    create_scratch_database,
    drop_scratch_database,
)

pytestmark = pytest.mark.anyio

MIGRATION_DBNAME = f"{IT_DBNAME}_error_nullable_mig"
MIGRATION_URL = f"postgresql+asyncpg://{PG_USER}:{PG_PASSWORD}@{PG_HOST}:{PG_PORT}/{MIGRATION_DBNAME}"
PREVIOUS_REVISION = "9f4b2e8c1a73"
TARGET_REVISION = "a7c3e9f1b4d2"


async def _nullable_flags(conn) -> dict[str, str]:
    rows = (
        await conn.execute(
            text(
                "SELECT column_name, is_nullable FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'error_logs' "
                "AND column_name IN ('pid', 'tid', 'source_timezone')"
            )
        )
    ).all()
    return {str(name): str(flag) for name, flag in rows}


async def test_error_logs_nullable_columns_migration_on_compressed_chunk() -> None:
    """Keep the chunk compressed on upgrade and backfill NULLs on downgrade."""
    await create_scratch_database(MIGRATION_DBNAME)
    engine = create_async_engine(MIGRATION_URL)
    try:
        config = SQLAlchemyAsyncConfig(
            connection_string=MIGRATION_URL,
            alembic_config=AlembicAsyncConfig(script_location="migrations"),
        )
        commands = AlembicCommands(sqlalchemy_config=config)

        await asyncio.to_thread(commands.upgrade, PREVIOUS_REVISION)
        await setup_timescaledb(engine, get_settings().analytics)

        old_ts = datetime.now(UTC) - timedelta(days=10)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO error_logs (timestamp, level, message, problem_key, rules_version, "
                    "pid, tid, log_format, source_timezone, raw_line) "
                    "VALUES (:ts, 'error', 'nginx failure', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', 1, "
                    "42, 42, 'nginx', 'Europe/Oslo', 'raw nginx line')"
                ),
                {"ts": old_ts},
            )
            chunk = (await conn.execute(text("SELECT show_chunks('error_logs') LIMIT 1"))).scalar_one()
            await conn.execute(text(f"SELECT compress_chunk('{chunk}')"))

        await asyncio.to_thread(commands.upgrade, TARGET_REVISION)

        async with engine.connect() as conn:
            flags = await _nullable_flags(conn)
            still_compressed = (
                await conn.execute(
                    text(
                        "SELECT is_compressed FROM timescaledb_information.chunks "
                        "WHERE hypertable_schema = current_schema() AND hypertable_name = 'error_logs'"
                    )
                )
            ).scalar_one()
        assert flags == {"pid": "YES", "tid": "YES", "source_timezone": "YES"}
        assert still_compressed is True

        # Insert and compress a post-upgrade JSON row with NULL pid, tid, and source_timezone before downgrade.
        json_ts = datetime.now(UTC) - timedelta(days=12)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO error_logs (timestamp, level, message, problem_key, rules_version, "
                    "pid, tid, log_format, source_timezone, raw_line) "
                    "VALUES (:ts, 'error', 'caddy failure', '11112222333344445555666677778888', 2, "
                    "NULL, NULL, 'caddy-json', NULL, '{\"level\":\"error\"}')"
                ),
                {"ts": json_ts},
            )
            post_chunk = (
                await conn.execute(
                    text(
                        "SELECT format('%I.%I', chunk_schema, chunk_name) "
                        "FROM timescaledb_information.chunks "
                        "WHERE hypertable_schema = current_schema() "
                        "AND hypertable_name = 'error_logs' AND NOT is_compressed "
                        "ORDER BY range_start LIMIT 1"
                    )
                )
            ).scalar_one()
            await conn.execute(text(f"SELECT compress_chunk('{post_chunk}')"))

        await asyncio.to_thread(commands.downgrade, PREVIOUS_REVISION)
        async with engine.connect() as conn:
            flags_after_down = await _nullable_flags(conn)
            backfilled = (
                await conn.execute(
                    text(
                        "SELECT pid, tid, source_timezone FROM error_logs "
                        "WHERE log_format = 'caddy-json'"
                    )
                )
            ).one()
        assert flags_after_down == {"pid": "NO", "tid": "NO", "source_timezone": "NO"}
        assert tuple(backfilled) == (0, 0, "UTC")

        await asyncio.to_thread(commands.upgrade, TARGET_REVISION)
        async with engine.connect() as conn:
            flags_after_reup = await _nullable_flags(conn)
        assert flags_after_reup == {"pid": "YES", "tid": "YES", "source_timezone": "YES"}
    finally:
        await engine.dispose()
        await drop_scratch_database(MIGRATION_DBNAME)

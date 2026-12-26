"""Migration 9f4b2e8c1a73 (access_logs.connection) against a compressed TimescaleDB chunk."""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from advanced_alchemy.alembic.commands import AlembicCommands
from advanced_alchemy.config import AlembicAsyncConfig, SQLAlchemyAsyncConfig
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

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

MIGRATION_DBNAME = f"{IT_DBNAME}_access_conn_mig"
MIGRATION_URL = f"postgresql+asyncpg://{PG_USER}:{PG_PASSWORD}@{PG_HOST}:{PG_PORT}/{MIGRATION_DBNAME}"
PREVIOUS_REVISION = "06e06fc1eceb"
TARGET_REVISION = "9f4b2e8c1a73"
INDEX_NAME = "ix_access_logs_server_connection_ts"


async def _connection_column(engine: AsyncEngine) -> tuple[str | None, str | None]:
    async with engine.connect() as conn:
        data_type = await conn.scalar(text(
            "SELECT data_type FROM information_schema.columns "
            "WHERE table_schema = current_schema() AND table_name = 'access_logs' AND column_name = 'connection'"
        ))
        indexdef = await conn.scalar(
            text(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() "
                "AND tablename = 'access_logs' AND indexname = :index_name"
            ),
            {"index_name": INDEX_NAME},
        )
    return data_type, indexdef


async def test_access_log_connection_migration_on_compressed_chunk() -> None:
    """Upgrade, downgrade, and re-upgrade with a compressed access_logs chunk."""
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
                    "INSERT INTO access_logs (timestamp, ip_address, method, url, host, status_code, bytes_sent, server) "
                    "VALUES (:ts, '192.0.2.10', 'GET', '/compressed', 'example.com', 200, 42, 'edge')"
                ),
                {"ts": old_ts},
            )
            chunk = (await conn.execute(text("SELECT show_chunks('access_logs') LIMIT 1"))).scalar_one()
            await conn.execute(text(f"SELECT compress_chunk('{chunk}')"))

        await asyncio.to_thread(commands.upgrade, TARGET_REVISION)

        data_type, indexdef = await _connection_column(engine)
        assert data_type == "bigint"
        assert indexdef is not None and "WHERE (connection IS NOT NULL)" in indexdef

        # Also compress a post-upgrade chunk carrying a populated connection value before downgrade.
        post_upgrade_ts = datetime.now(UTC) - timedelta(days=12)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO access_logs (timestamp, ip_address, method, url, host, status_code, bytes_sent, "
                    "server, log_format, connection) "
                    "VALUES (:ts, '192.0.2.11', 'GET', '/with-conn', 'example.com', 502, 42, 'edge', "
                    "'geometrikks-json', 8563)"
                ),
                {"ts": post_upgrade_ts},
            )
            post_chunk = (
                await conn.execute(
                    text(
                        "SELECT format('%I.%I', chunk_schema, chunk_name) "
                        "FROM timescaledb_information.chunks "
                        "WHERE hypertable_name = 'access_logs' AND NOT is_compressed "
                        "ORDER BY range_start LIMIT 1"
                    )
                )
            ).scalar_one()
            await conn.execute(text(f"SELECT compress_chunk('{post_chunk}')"))

        await asyncio.to_thread(commands.downgrade, PREVIOUS_REVISION)
        assert await _connection_column(engine) == (None, None)

        await asyncio.to_thread(commands.upgrade, TARGET_REVISION)
        assert await _connection_column(engine) == (data_type, indexdef)
    finally:
        await engine.dispose()
        await drop_scratch_database(MIGRATION_DBNAME)

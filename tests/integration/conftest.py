"""Fixtures for real-TimescaleDB integration tests.

Creates a scratch database on the compose `timescale_db` server, migrates
it to alembic head, runs setup_timescaledb, and drops it at session end.
`IT_DB_NAME` names the database and defaults to `geometrikks_it`. All tests in this package are marked `integration` and are
skipped automatically when the server is unreachable.
"""
from __future__ import annotations

import asyncio
import os
import re
import socket
from collections.abc import AsyncIterator, Iterator

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from geometrikks.config.settings import Settings
from geometrikks.server.core import create_app
from tests.integration.app_support import build_settings

PG_HOST = os.getenv("IT_DB_HOST", "localhost")
PG_PORT = int(os.getenv("IT_DB_PORT", "5432"))
PG_USER = os.getenv("IT_DB_USER", "geouser")
PG_PASSWORD = os.getenv("IT_DB_PASSWORD", "geopass")
IT_DBNAME = os.getenv("IT_DB_NAME", "geometrikks_it")
if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,47}", IT_DBNAME):
    # Interpolated unquoted into DROP/CREATE DATABASE. The cap leaves room for
    # the suffixes test_server_naming_upgrade_pg.py appends under Postgres's 63 byte limit.
    raise RuntimeError(
        f"IT_DB_NAME={IT_DBNAME!r} is not a plain identifier. Use 1 to 48 letters, digits "
        "or underscores, starting with a letter or underscore."
    )

ADMIN_URL = f"postgresql+asyncpg://{PG_USER}:{PG_PASSWORD}@{PG_HOST}:{PG_PORT}/postgres"
IT_URL = f"postgresql+asyncpg://{PG_USER}:{PG_PASSWORD}@{PG_HOST}:{PG_PORT}/{IT_DBNAME}"


async def admin_exec(sql: str) -> None:
    engine = create_async_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            await conn.execute(text(sql))
    finally:
        await engine.dispose()


async def create_scratch_database(
    name: str, *, owner: str | None = None, template: str | None = None
) -> None:
    """Create a database TimescaleDB's policy jobs never run in, dropping any stale one.

    A refresh policy runs the moment it is created, and setup_timescaledb
    creates one per continuous aggregate, in the session fixture and again
    in every test that rebuilds a view. Left running, those jobs
    materialize whatever rows the current test has seeded, and they race
    the next DROP MATERIALIZED VIEW ("tuple concurrently deleted").

    The launcher never starts a job scheduler in a template database, so
    the database is one from the start. Calling stop_background_workers()
    after CREATE EXTENSION instead races the scheduler that CREATE
    EXTENSION starts, and when the stop catches it mid-startup the call
    hangs for about 60 seconds.
    """
    await drop_scratch_database(name)
    owner_clause = f" OWNER {owner}" if owner else ""
    template_clause = f" TEMPLATE {template}" if template else ""
    await admin_exec(f"CREATE DATABASE {name}{owner_clause}{template_clause} IS_TEMPLATE true")


async def setup_compressed_hypertables(engine: AsyncEngine) -> None:
    """Older migrations lack columns that today's continuous aggregates need."""
    from geometrikks.config.settings import get_settings
    from geometrikks.server import timescale

    async with engine.begin() as conn:
        await timescale._enable_extensions(conn)
        await timescale._create_hypertables(conn)
        await timescale._add_compression_policies(conn, get_settings().analytics.compression_after_days)


async def drop_scratch_database(name: str) -> None:
    engine = create_async_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            exists = (await conn.execute(
                text("SELECT 1 FROM pg_database WHERE datname = :name"), {"name": name}
            )).scalar()
            if not exists:
                return
            # Postgres refuses to drop a template. Refusing connections first
            # keeps the launcher from starting a scheduler in the gap.
            await conn.execute(text(f"ALTER DATABASE {name} WITH ALLOW_CONNECTIONS false IS_TEMPLATE false"))
            await conn.execute(text(f"DROP DATABASE {name} WITH (FORCE)"))
    finally:
        await engine.dispose()


def _server_reachable() -> bool:
    try:
        with socket.create_connection((PG_HOST, PG_PORT), timeout=1):
            return True
    except OSError:
        return False


def pytest_collection_modifyitems(config, items):
    """Mark everything in this package `integration`; skip if no server."""
    integration_items = [
        item
        for item in items
        if "tests/integration" in str(item.fspath).replace(os.sep, "/")
    ]
    if not integration_items:
        return
    reachable = _server_reachable()
    skip = pytest.mark.skip(reason="TimescaleDB not reachable (docker compose up -d timescale_db)")
    for item in integration_items:
        item.add_marker(pytest.mark.integration)
        if not reachable:
            item.add_marker(skip)


@pytest.fixture(scope="session")
def it_database_url() -> Iterator[str]:
    """Create the scratch DB (dropping any stale one), yield its URL, drop it."""
    asyncio.run(create_scratch_database(IT_DBNAME))
    yield IT_URL
    asyncio.run(drop_scratch_database(IT_DBNAME))


@pytest.fixture(scope="session")
def it_asyncpg_dsn(it_database_url: str) -> str:
    """Plain postgresql:// DSN for the scratch DB, for asyncpg-based backends.

    Mirrors DatabaseSettings.asyncpg_dsn: AsyncPgChannelsBackend hands the DSN
    straight to asyncpg, which does not understand the +asyncpg driver suffix.
    """
    return it_database_url.replace("postgresql+asyncpg://", "postgresql://", 1)


@pytest.fixture(scope="session")
def migrated_database_url(it_database_url: str, request: pytest.FixtureRequest) -> Iterator[str]:
    """Scratch DB migrated to head with timescale objects set up."""
    from geometrikks.config.settings import get_settings
    from geometrikks.server.migrations import upgrade_to_head
    from geometrikks.server.timescale import setup_timescaledb

    request.addfinalizer(get_settings.cache_clear)
    # DB_NAME would leave Alembic pointed at the dev database.
    with pytest.MonkeyPatch.context() as env:
        env.setenv("DB_HOST", PG_HOST)
        env.setenv("DB_PORT", str(PG_PORT))
        env.setenv("DB_USER", PG_USER)
        env.setenv("DB_PASSWORD", PG_PASSWORD)
        env.setenv("DB_DATABASE", IT_DBNAME)
        get_settings.cache_clear()
        assert get_settings().database.database == IT_DBNAME

        upgrade_to_head()  # sync; runs alembic upgrade head against DB_* env

        async def _setup() -> None:
            engine = create_async_engine(it_database_url)
            try:
                await setup_timescaledb(engine, get_settings().analytics)
            finally:
                await engine.dispose()

        asyncio.run(_setup())
        yield it_database_url


@pytest.fixture()
async def pg_engine(migrated_database_url: str) -> AsyncIterator[AsyncEngine]:
    engine = create_async_engine(migrated_database_url)
    yield engine
    await engine.dispose()


@pytest.fixture()
def pg_session_maker(pg_engine: AsyncEngine):
    return async_sessionmaker(pg_engine, expire_on_commit=False)


async def clear_data_tables(engine: AsyncEngine) -> None:
    """Clear the data tables.

    DELETE clears the raw hypertables (access_logs, geo_events, error_logs)
    and TRUNCATE clears the continuous aggregates. A materialized bucket outlives
    the raw rows it came from and leaves the aggregate's watermark past it.
    Real-time aggregation only reads raw rows above the watermark, so without
    the TRUNCATE the next test's older rows would be invisible. TRUNCATE on a
    continuous aggregate resets the watermark.
    """
    async with engine.begin() as conn:
        await conn.execute(text("DELETE FROM geo_events"))
        await conn.execute(text("DELETE FROM access_logs"))
        await conn.execute(text("DELETE FROM error_logs"))
        caggs = (await conn.execute(text(
            "SELECT format('%I.%I', view_schema, view_name) "
            "FROM timescaledb_information.continuous_aggregates"
        ))).scalars().all()
        if caggs:
            await conn.execute(text("TRUNCATE " + ", ".join(caggs)))
        await conn.execute(
            text(
                "TRUNCATE access_log_debug, geo_locations, import_jobs, loki_imports, "
                "drop_networks, drop_asns, drop_list_state, error_problems "
                "RESTART IDENTITY CASCADE"
            )
        )


@pytest.fixture()
async def clean_tables(pg_engine: AsyncEngine):
    """Clear data tables before each test that requests this fixture."""
    await clear_data_tables(pg_engine)
    yield


@pytest.fixture()
async def clean_backfill_history(pg_engine: AsyncEngine, clean_tables):
    # App startup can read unfinished backfills before the next clean_tables.
    yield
    await clear_data_tables(pg_engine)


def _cleared(*tables: str):
    @pytest.fixture()
    async def clear(pg_engine: AsyncEngine) -> None:
        async with pg_engine.begin() as conn:
            for table in tables:
                await conn.execute(text(f"DELETE FROM {table}"))

    return clear


clean_server_locations = _cleared("server_locations")
clean_instance_heartbeats = _cleared("instance_heartbeats")
clean_auth_sessions = _cleared("auth_sessions")
clean_api_keys = _cleared("api_keys")
clean_muted_ips = _cleared("muted_ips")
clean_abuseipdb_reports = _cleared("abuseipdb_reports")
clean_abuseipdb_blacklist = _cleared("abuseipdb_blacklist", "abuseipdb_blacklist_status")


@pytest.fixture()
def app_settings(migrated_database_url: str) -> Settings:
    return build_settings(migrated_database_url)


@pytest.fixture()
async def client(app_settings: Settings) -> AsyncIterator[AsyncTestClient]:
    async with AsyncTestClient(app=create_app(settings=app_settings)) as test_client:
        yield test_client


@pytest.fixture()
def error_logs_client(clean_tables, clean_muted_ips, clean_instance_heartbeats, client):
    return client


@pytest.fixture()
def seed_error_lines(pg_session_maker):
    """Writes error lines and their problems the way ingestion does."""
    from geometrikks.services.ingestion.error_service import ErrorLogIngestionService
    from geometrikks.services.logparser.error_lines import ErrorLine

    async def write(*lines: ErrorLine) -> None:
        await ErrorLogIngestionService([], pg_session_maker, "does-not-exist.mmdb").flush_lines(list(lines))

    return write

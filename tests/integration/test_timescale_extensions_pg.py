"""The extension probe against a real catalog.

Each test gets its own database cloned from template0, so a template1 left
at old extension versions by an earlier image can't change the result.
"""
from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
import structlog
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from geometrikks.server import timescale
from geometrikks.server.timescale import OutdatedExtension
from tests.integration.conftest import (
    IT_DBNAME,
    IT_URL,
    create_scratch_database,
    drop_scratch_database,
)

pytestmark = pytest.mark.anyio

EXT_DBNAME = f"{IT_DBNAME}_ext"
EXT_URL = IT_URL.rsplit("/", 1)[0] + f"/{EXT_DBNAME}"


@pytest.fixture()
async def ext_engine() -> AsyncIterator[AsyncEngine]:
    await create_scratch_database(EXT_DBNAME, template="template0")
    engine = create_async_engine(EXT_URL)
    try:
        yield engine
    finally:
        await engine.dispose()
        await drop_scratch_database(EXT_DBNAME)


async def _older_toolkit_versions(engine: AsyncEngine) -> list[str]:
    async with engine.connect() as conn:
        rows = (await conn.execute(text("""
            SELECT v.version, a.default_version
            FROM pg_available_extension_versions v
            JOIN pg_available_extensions a ON a.name = v.name
            WHERE v.name = 'timescaledb_toolkit'
        """))).all()
    older = [version for version, default in rows if timescale._is_older(version, default)]
    return sorted(older, key=lambda version: timescale._parse_version(version) or (), reverse=True)


async def test_extensions_at_the_default_version_are_current(ext_engine: AsyncEngine) -> None:
    with structlog.testing.capture_logs() as logs:
        async with ext_engine.begin() as conn:
            await timescale._enable_extensions(conn)
            await timescale._record_outdated_extensions(conn)

    assert timescale.get_outdated_extensions() == []
    assert not [event for event in logs if event["event"] == "timescaledb_extension_probe_failed"]


async def test_an_older_toolkit_is_reported(ext_engine: AsyncEngine) -> None:
    # Some listed versions only exist as steps on an update path, so try the
    # newest older one that installs.
    installed = None
    for version in await _older_toolkit_versions(ext_engine):
        try:
            async with ext_engine.begin() as conn:
                await conn.execute(text(f"CREATE EXTENSION timescaledb_toolkit VERSION '{version}'"))
        except DBAPIError:
            continue
        installed = version
        break
    if installed is None:
        pytest.skip("no older timescaledb_toolkit version installs on this server")

    async with ext_engine.begin() as conn:
        await timescale._enable_extensions(conn)
        default = (await conn.execute(text(
            "SELECT default_version FROM pg_available_extensions WHERE name = 'timescaledb_toolkit'"
        ))).scalar_one()
        await timescale._record_outdated_extensions(conn)

    assert timescale.get_outdated_extensions() == [
        OutdatedExtension("timescaledb_toolkit", installed, default)
    ]

    async with ext_engine.begin() as conn:
        await conn.execute(text("ALTER EXTENSION timescaledb_toolkit UPDATE"))
        await timescale._record_outdated_extensions(conn)

    assert timescale.get_outdated_extensions() == []


async def test_a_failed_probe_rolls_back_to_its_savepoint(
    ext_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken_probe(conn):
        await conn.execute(text("SELECT extversion FROM no_such_catalog"))

    monkeypatch.setattr(timescale, "_find_outdated_extensions", broken_probe)

    async with ext_engine.begin() as conn:
        await timescale._record_outdated_extensions(conn)
        assert (await conn.execute(text("SELECT 1"))).scalar_one() == 1

    assert timescale.get_outdated_extensions() == []

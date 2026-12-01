"""The startup probe flags extensions older than the database server's default version."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
import structlog

from geometrikks.server import timescale
from geometrikks.server.timescale import OutdatedExtension

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize(
    ("installed", "available", "older"),
    [
        ("2.30.2", "2.32.1", True),
        ("1.26.0", "1.29.0", True),
        ("2.9.0", "2.10.0", True),
        ("2.32.1", "2.32.1", False),
        ("2.32.1", "2.30.2", False),
        ("2.32", "2.32.0", False),
        ("2.32", "2.32.1", True),
        ("2.32.0-dev", "2.32.1", True),
        ("2.33.0-dev", "2.32.1", False),
        ("2foo", "2.32.1", False),
        ("2.30.2", "", False),
        (None, "2.32.1", False),
        ("2.30.2", None, False),
    ],
)
def test_is_older(installed: str | None, available: str | None, older: bool) -> None:
    assert timescale._is_older(installed, available) is older


def _conn(rows: list[tuple[str, str | None, str | None]]) -> MagicMock:
    conn = MagicMock()
    conn.execute = AsyncMock(
        return_value=[
            SimpleNamespace(extname=name, extversion=installed, default_version=available)
            for name, installed, available in rows
        ]
    )
    savepoint = MagicMock()
    savepoint.__aenter__ = AsyncMock(return_value=None)
    savepoint.__aexit__ = AsyncMock(return_value=False)
    conn.begin_nested = MagicMock(return_value=savepoint)
    return conn


async def test_outdated_extensions_come_back_timescaledb_first() -> None:
    conn = _conn([
        ("timescaledb_toolkit", "1.26.0", "1.29.0"),
        ("timescaledb", "2.30.2", "2.32.1"),
    ])

    outdated = await timescale._find_outdated_extensions(cast("Any", conn))

    assert outdated == [
        OutdatedExtension("timescaledb", "2.30.2", "2.32.1"),
        OutdatedExtension("timescaledb_toolkit", "1.26.0", "1.29.0"),
    ]


async def test_a_row_without_a_default_version_does_not_hide_the_other() -> None:
    conn = _conn([
        ("timescaledb", "2.30.2", None),
        ("timescaledb_toolkit", "1.26.0", "1.29.0"),
    ])

    outdated = await timescale._find_outdated_extensions(cast("Any", conn))

    assert outdated == [OutdatedExtension("timescaledb_toolkit", "1.26.0", "1.29.0")]


async def test_current_extensions_are_not_reported() -> None:
    conn = _conn([
        ("timescaledb", "2.32.1", "2.32.1"),
        ("timescaledb_toolkit", "1.29.0", "1.29.0"),
    ])

    assert await timescale._find_outdated_extensions(cast("Any", conn)) == []


async def test_record_logs_outdated_extensions_and_skips_current_ones() -> None:
    conn = _conn([
        ("timescaledb", "2.30.2", "2.32.1"),
        ("timescaledb_toolkit", "1.29.0", "1.29.0"),
    ])

    with structlog.testing.capture_logs() as logs:
        await timescale._record_outdated_extensions(cast("Any", conn))

    assert timescale.get_outdated_extensions() == [
        OutdatedExtension("timescaledb", "2.30.2", "2.32.1")
    ]
    assert [event for event in logs if event["event"] == "timescaledb_extension_outdated"] == [
        {
            "event": "timescaledb_extension_outdated",
            "extension": "timescaledb",
            "installed": "2.30.2",
            "available": "2.32.1",
            "log_level": "warning",
        }
    ]


async def test_a_failed_probe_logs_and_leaves_the_list_empty() -> None:
    timescale._set_outdated_extensions([OutdatedExtension("timescaledb", "2.30.2", "2.32.1")])
    conn = _conn([])
    conn.execute = AsyncMock(side_effect=RuntimeError("permission denied for view"))

    with structlog.testing.capture_logs() as logs:
        await timescale._record_outdated_extensions(cast("Any", conn))

    assert timescale.get_outdated_extensions() == []
    assert [event for event in logs if event["event"] == "timescaledb_extension_probe_failed"] == [
        {
            "event": "timescaledb_extension_probe_failed",
            "error": "permission denied for view",
            "log_level": "warning",
        }
    ]

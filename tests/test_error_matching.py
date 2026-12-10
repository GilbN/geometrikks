"""How an error line and an access row are normalized before they are compared."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.dialects import postgresql

from geometrikks.domain.error_logs.matching import (
    LEVEL_RANK,
    _closest_access_statement,
    access_for_error_lines,
    ip_twins,
    match_host,
)
from geometrikks.domain.error_logs.models import ErrorLog

MATCH_HOST_CASES = [
    ("Example.com.:443", "example.com"),
    ("WWW.Example.COM", "www.example.com"),
    ("[2001:db8::1]:443", "2001:db8::1"),
    ("2001:db8::1", "2001:db8::1"),
    # Only ASCII letters fold: Python and PostgreSQL lowercase this one differently.
    ("\u0130.example:443", "\u0130.example"),
]


@pytest.mark.parametrize(("value", "expected"), MATCH_HOST_CASES)
def test_match_host_cases(value: str, expected: str) -> None:
    assert match_host(value) == expected


@pytest.mark.parametrize("value", ["CAF\u00c9.Example", "\u0130.Example:443", "Stra\u00dfe.EXAMPLE"])
def test_stored_host_matches_the_access_host(value: str) -> None:
    from geometrikks.services.logparser.error_lines import normalize_host

    assert match_host(normalize_host(value)) == match_host(value)


def test_match_host_keeps_none() -> None:
    assert match_host(None) is None


def test_ip_twins() -> None:
    assert set(ip_twins("192.0.2.1")) == {"192.0.2.1", "::ffff:192.0.2.1"}
    assert set(ip_twins("::ffff:192.0.2.1")) == {"192.0.2.1", "::ffff:192.0.2.1"}
    assert ip_twins("2001:db8::5") == ["2001:db8::5"]


def test_level_rank_puts_emerg_first() -> None:
    assert LEVEL_RANK["emerg"] == 0
    assert LEVEL_RANK["debug"] == 7
    assert sorted(LEVEL_RANK, key=LEVEL_RANK.__getitem__)[:3] == ["emerg", "alert", "crit"]


def error_line_at(timestamp: datetime, **overrides: Any) -> ErrorLog:
    fields: dict[str, Any] = {
        "id": 1,
        "timestamp": timestamp,
        "client_ip": "192.0.2.10",
        "method": "GET",
        "url": "/api/health",
        "host": "example.com",
        "server": "localhost",
    }
    return ErrorLog(**{**fields, **overrides})


def test_closest_access_statement_bounds_the_window_with_constants() -> None:
    earliest = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
    latest = earliest + timedelta(hours=1)
    statement = _closest_access_statement(
        [error_line_at(latest, connection=42), error_line_at(earliest, id=2, connection=None)]
    )

    compiled = statement.compile(dialect=postgresql.dialect())
    sql = str(compiled)
    assert sql.count("LEFT OUTER JOIN LATERAL") == 2
    assert sql.count("access_logs.timestamp >= %(window_start)s") == 2
    assert sql.count("access_logs.timestamp <= %(window_end)s") == 2
    assert compiled.params["window_start"] == earliest - timedelta(seconds=1)
    assert compiled.params["window_end"] == latest + timedelta(seconds=301)
    assert compiled.params["line_connections"] == [42, None]
    # The probable lateral must correlate to exact without putting exact in its own FROM list.
    probable_sql = sql.split(") AS exact ON true LEFT OUTER JOIN LATERAL (", 1)[1]
    assert "exact.id IS NULL" in probable_sql
    assert "FROM access_logs \nWHERE exact.id IS NULL" in probable_sql
    assert ", exact" not in probable_sql.split("WHERE", 1)[0]


class NoQuerySession:
    async def execute(self, *_: object) -> None:
        raise AssertionError("no line can match, so nothing should be queried")


@pytest.mark.anyio
async def test_lines_without_a_server_are_not_queried() -> None:
    lines = [error_line_at(datetime(2026, 12, 1, tzinfo=UTC), server=None)]
    assert await access_for_error_lines(NoQuerySession(), lines) == {}  # ty: ignore[invalid-argument-type]

"""The problem upsert stays under the driver's bind parameter limit."""
from __future__ import annotations

from sqlalchemy.dialects import postgresql

from geometrikks.services.ingestion import error_service
from geometrikks.services.ingestion.error_service import (
    BIND_PARAMETER_LIMIT,
    problem_rows_per_statement,
    problem_upsert_statement,
)
from tests.support import make_error_line


def bind_count(row_count: int) -> int:
    earliest = {}
    for index in range(row_count):
        error_line = make_error_line(signature=f"upstream timed out <n> #{index}")
        earliest[error_line.problem_key] = error_line
    statement = problem_upsert_statement(earliest, sorted(earliest))
    return len(statement.compile(dialect=postgresql.dialect()).params)


def test_rows_per_statement_fits_the_bind_limit() -> None:
    rows = problem_rows_per_statement()

    assert bind_count(rows) < BIND_PARAMETER_LIMIT
    assert rows >= 1000


def test_rows_per_statement_follows_the_budget(monkeypatch) -> None:
    per_row = bind_count(2) - bind_count(1)
    monkeypatch.setattr(error_service, "_BIND_PARAMETER_BUDGET", per_row * 2 + 1)

    assert problem_rows_per_statement() == 2



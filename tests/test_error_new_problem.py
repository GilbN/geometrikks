"""The one rule for when a problem counts as new."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy.dialects import postgresql

from geometrikks.domain.error_logs.models import ErrorProblem
from geometrikks.domain.error_logs.services import is_new
from geometrikks.lib.error_problems import NEW_PROBLEM_WINDOW

NOW = datetime(2026, 12, 4, 12, tzinfo=UTC)


def test_new_problem_window_is_a_day() -> None:
    assert timedelta(hours=24) == NEW_PROBLEM_WINDOW


def test_is_new_includes_the_window_start() -> None:
    assert is_new(NOW - NEW_PROBLEM_WINDOW, NOW) is True
    assert is_new(NOW - NEW_PROBLEM_WINDOW - timedelta(microseconds=1), NOW) is False


def test_is_new_on_a_column_compares_with_the_window_start() -> None:
    clause = is_new(ErrorProblem.first_seen, NOW)
    compiled = clause.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})
    assert str(compiled) == "error_problems.first_seen >= '2026-12-03 12:00:00+00:00'"

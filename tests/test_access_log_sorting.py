"""Timing NULLS LAST and id tiebreak behavior for access-log sorting."""
from __future__ import annotations

from typing import Literal

import pytest
from advanced_alchemy.filters import FilterTypes, LimitOffset, OrderBy
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.logs.sorting import access_log_sort_filters


def _sql(filters: list[FilterTypes]) -> str:
    stmt = select(AccessLog)
    for statement_filter in filters:
        stmt = statement_filter.append_to_statement(stmt, AccessLog)
    return str(stmt.compile(dialect=postgresql.dialect()))


@pytest.mark.parametrize("field_name", ["request_time", "upstream_response_time"])
@pytest.mark.parametrize("sort_order", ["desc", "asc"])
def test_timing_sorts_put_nulls_last_with_id_tiebreak(
    field_name: str,
    sort_order: Literal["asc", "desc"],
) -> None:
    rewritten = access_log_sort_filters([OrderBy(field_name, sort_order)])
    assert rewritten == [
        OrderBy(field_name, sort_order, nulls="last"),
        OrderBy("id", sort_order),
    ]
    direction = sort_order.upper()
    assert f"ORDER BY access_logs.{field_name} {direction} NULLS LAST, access_logs.id {direction}" in _sql(rewritten)


def test_non_timing_sort_keeps_original_order_by_and_adds_id_tiebreak() -> None:
    original = OrderBy("timestamp", "desc")
    rewritten = access_log_sort_filters([original])
    assert rewritten == [original, OrderBy("id", "desc")]
    assert rewritten[0] is original
    sql = _sql(rewritten)
    assert "ORDER BY access_logs.timestamp DESC, access_logs.id DESC" in sql
    assert "NULLS" not in sql


@pytest.mark.parametrize("sort_order", ["desc", "asc"])
def test_id_sort_does_not_duplicate_tiebreak(sort_order: Literal["asc", "desc"]) -> None:
    original = OrderBy("id", sort_order)
    rewritten = access_log_sort_filters([original])
    assert rewritten == [original]
    assert rewritten[0] is original
    direction = sort_order.upper()
    assert _sql(rewritten).endswith(f"ORDER BY access_logs.id {direction}")


def test_non_order_by_filters_pass_through_unchanged() -> None:
    limit_offset = LimitOffset(50, 0)
    rewritten = access_log_sort_filters([limit_offset])
    assert rewritten == [limit_offset]
    assert rewritten[0] is limit_offset


def test_column_element_order_by_gets_id_tiebreak() -> None:
    original = OrderBy(AccessLog.timestamp, "desc")
    rewritten = access_log_sort_filters([original])
    assert rewritten == [original, OrderBy("id", "desc")]
    assert rewritten[0] is original

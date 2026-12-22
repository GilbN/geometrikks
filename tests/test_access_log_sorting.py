"""Timing NULLS LAST and id tiebreak behavior for access-log sorting."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

import pytest
from advanced_alchemy.filters import FilterTypes, LimitOffset, OnBeforeAfter, OrderBy
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.logs.sorting import access_log_sort_filters, page_from_far_end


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


def _timestamp_page(offset: int, sort_order: Literal["asc", "desc"] = "desc") -> list[FilterTypes]:
    return access_log_sort_filters([LimitOffset(50, offset), OrderBy("timestamp", sort_order)])


@pytest.mark.parametrize(
    ("offset", "expected"),
    [
        pytest.param(149_975, LimitOffset(50, 49_975), id="saves-just-enough"),
        pytest.param(199_950, LimitOffset(50, 0), id="full-last-page"),
        pytest.param(199_990, LimitOffset(10, 0), id="partial-last-page"),
    ],
)
def test_deep_page_counts_its_offset_from_the_far_end(offset: int, expected: LimitOffset) -> None:
    window = OnBeforeAfter("timestamp", on_or_before=None, on_or_after=datetime(2026, 1, 1, tzinfo=UTC))
    assert page_from_far_end([window, *_timestamp_page(offset)], total=200_000) == [
        window,
        expected,
        OrderBy("timestamp", "asc"),
        OrderBy("id", "asc"),
    ]


def test_ascending_sort_reads_from_the_newest_end() -> None:
    assert page_from_far_end(_timestamp_page(199_950, "asc"), total=200_000) == [
        LimitOffset(50, 0),
        OrderBy("timestamp", "desc"),
        OrderBy("id", "desc"),
    ]


@pytest.mark.parametrize(
    ("offset", "total"),
    [
        pytest.param(0, 200_000, id="first-page"),
        pytest.param(100_000, 200_000, id="halfway"),
        pytest.param(149_974, 200_000, id="saves-too-little"),
        pytest.param(99_950, 100_000, id="last-page-of-a-short-list"),
        pytest.param(200_000, 200_000, id="past-the-end"),
    ],
)
def test_other_pages_keep_their_direction(offset: int, total: int) -> None:
    assert page_from_far_end(_timestamp_page(offset), total) is None


@pytest.mark.parametrize("field_name", ["request_time", "bytes_sent", "id"])
def test_other_sorts_keep_their_direction(field_name: str) -> None:
    filters = access_log_sort_filters([LimitOffset(50, 199_950), OrderBy(field_name, "desc")])
    assert page_from_far_end(filters, total=200_000) is None


def test_timestamp_sort_without_a_tiebreak_keeps_its_direction() -> None:
    assert page_from_far_end([LimitOffset(50, 199_950), OrderBy("timestamp", "desc")], total=200_000) is None


def test_unpaged_list_keeps_its_direction() -> None:
    assert page_from_far_end(access_log_sort_filters([OrderBy("timestamp", "desc")]), total=200_000) is None

from __future__ import annotations

from typing import Any

import pytest
from advanced_alchemy.filters import FilterGroup, NotInCollectionFilter, NullFilter
from sqlalchemy import or_

from geometrikks.domain.error_logs.filters import provide_error_log_filters
from geometrikks.lib.time_ranges import LogTimeWindow


def _filters(**kwargs: Any) -> list[Any]:
    window = provide_error_log_filters(LogTimeWindow([], None, None), None, **kwargs)
    return list(window.filters)


def test_problem_key_not_in_is_a_plain_not_in() -> None:
    key = "a" * 32
    filters = _filters(problem_key_not_in=[key])
    assert len(filters) == 1
    statement_filter = filters[0]
    assert isinstance(statement_filter, NotInCollectionFilter)
    assert statement_filter.field_name == "problem_key"
    assert list(statement_filter.values or []) == [key]


@pytest.mark.parametrize(
    ("kwargs", "field"),
    [
        ({"method_not_in": ["GET"]}, "method"),
        ({"http_version_not_in": ["HTTP/1.1"]}, "http_version"),
        ({"connection_not_in": [91402]}, "connection"),
        ({"country_code_not_in": ["NO"]}, "country_code"),
        ({"city_not_in": ["Oslo"]}, "city"),
    ],
)
def test_nullable_excludes_keep_lines_with_no_value(kwargs: dict[str, Any], field: str) -> None:
    filters = _filters(**kwargs)
    assert len(filters) == 1
    group = filters[0]
    assert isinstance(group, FilterGroup)
    assert group.logical_operator is or_
    assert len(group.filters) == 2
    not_in, null = group.filters
    assert isinstance(not_in, NotInCollectionFilter)
    assert not_in.field_name == field
    assert list(not_in.values or []) == next(iter(kwargs.values()))
    assert isinstance(null, NullFilter)
    assert null.field_name == field


def test_empty_new_exclude_lists_yield_no_filters() -> None:
    filters = _filters(
        problem_key_not_in=[],
        method_not_in=[],
        http_version_not_in=[],
        connection_not_in=[],
        country_code_not_in=[],
        city_not_in=[],
    )
    assert filters == []

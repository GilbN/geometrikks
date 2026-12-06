"""Sort helpers for the access-log list.

Postgres puts NULLs first on DESC, so sorts on the nullable timing columns pin
``nulls="last"`` to keep missing timings at the end in either direction. An
``id`` tiebreaker follows the requested sort so rows with tied values page in
one fixed order across OFFSET/LIMIT requests.
"""
from __future__ import annotations

from advanced_alchemy.filters import FilterTypes, OrderBy

TIMING_SORT_FIELDS: frozenset[str] = frozenset({"request_time", "upstream_response_time"})


def access_log_sort_filters(filters: list[FilterTypes]) -> list[FilterTypes]:
    """Put timing NULLs last and append an ``id`` tiebreak matching the sort direction."""
    rewritten: list[FilterTypes] = []
    last_order_by: OrderBy | None = None
    has_id_sort = False
    for statement_filter in filters:
        if isinstance(statement_filter, OrderBy):
            field_name = statement_filter.field_name
            if isinstance(field_name, str) and field_name in TIMING_SORT_FIELDS:
                statement_filter = OrderBy(
                    field_name=field_name,
                    sort_order=statement_filter.sort_order,
                    nulls="last",
                )
            elif isinstance(field_name, str) and field_name == "id":
                has_id_sort = True
            last_order_by = statement_filter
        rewritten.append(statement_filter)
    if last_order_by is not None and not has_id_sort:
        rewritten.append(OrderBy(field_name="id", sort_order=last_order_by.sort_order))
    return rewritten

"""Sort helpers for the access-log list.

Postgres puts NULLs first on DESC, so sorts on the nullable timing columns pin
``nulls="last"`` to keep missing timings at the end in either direction. An
``id`` tiebreaker follows the requested sort so rows with tied values page in
one fixed order across OFFSET/LIMIT requests.
"""
from __future__ import annotations

from advanced_alchemy.filters import FilterTypes, LimitOffset, OrderBy

TIMING_SORT_FIELDS: frozenset[str] = frozenset({"request_time", "upstream_response_time"})

# Some searches match only recent lines. From the oldest end, they scan every
# older chunk before the first match: 6 s instead of 0.05 s over 180 days.
# Skipping 100,000 rows takes about 0.1 s, so shorter lists aren't worth that risk.
MIN_SKIPPED_ROWS_SAVED = 100_000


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


def page_from_far_end(filters: list[FilterTypes], total: int) -> list[FilterTypes] | None:
    """The same page with the sort reversed and its offset counted from the other end.

    OFFSET reads every row it skips, and on compressed chunks it decompresses
    and sorts them first. The rows come back in reverse order.

    Args:
        filters: The list's filters, after ``access_log_sort_filters``.
        total: How many rows match the filters.

    Returns:
        The rewritten filters, or None if that saves skipping fewer than
        ``MIN_SKIPPED_ROWS_SAVED`` rows, the page is past the end, or the sort
        isn't ``timestamp`` with an ``id`` tiebreak.
    """
    page = next((candidate for candidate in filters if isinstance(candidate, LimitOffset)), None)
    if page is None or page.offset >= total:
        return None
    sort_fields = [candidate.field_name for candidate in filters if isinstance(candidate, OrderBy)]
    if sort_fields != ["timestamp", "id"]:
        return None
    rows_to_the_end = total - page.offset
    far_offset = max(rows_to_the_end - page.limit, 0)
    if page.offset - far_offset < MIN_SKIPPED_ROWS_SAVED:
        return None

    far_page = LimitOffset(limit=min(page.limit, rows_to_the_end), offset=far_offset)
    rewritten: list[FilterTypes] = []
    for statement_filter in filters:
        if isinstance(statement_filter, LimitOffset):
            statement_filter = far_page
        elif isinstance(statement_filter, OrderBy):
            statement_filter = OrderBy(
                field_name=statement_filter.field_name,
                sort_order="asc" if statement_filter.sort_order == "desc" else "desc",
            )
        rewritten.append(statement_filter)
    return rewritten

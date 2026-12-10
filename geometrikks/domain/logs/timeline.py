"""Bucket rules for the log timelines: which buckets a range gets, their counts, and the empty ones put back."""
from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from datetime import UTC, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from advanced_alchemy.filters import StatementFilter
from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Date,
    Select,
    cast,
    func,
    literal_column,
    select,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession, async_scoped_session
from sqlalchemy.orm import QueryableAttribute

from geometrikks.lib.time import ensure_utc, postgres_zone_name

TimelineGranularity = Literal["hourly", "daily"]

HOUR = timedelta(hours=1)
# A week that gains an hour to daylight saving is 169 hours and stays hourly.
HOURLY_UP_TO = timedelta(days=7) + HOUR
# Past this many buckets the gaps stay out, like a grid of hours over years would.
MAX_FILLED_BUCKETS = 5000


def timeline_granularity(start: datetime, end: datetime) -> TimelineGranularity:
    """Hours up to a week and an hour, days above, as the Analytics charts pick on Auto."""
    return "hourly" if end - start <= HOURLY_UP_TO else "daily"


def _hour_starts(start: datetime, end: datetime) -> Iterator[datetime]:
    at = ensure_utc(start).replace(minute=0, second=0, microsecond=0)
    while at <= end:
        yield at
        at += HOUR


def local_day_start(at: datetime, zone: ZoneInfo) -> datetime:
    """The UTC start of the local day holding ``at``, the one rule for both the grid and the counts."""
    return datetime.combine(at.astimezone(zone).date(), time(), zone).astimezone(UTC)


async def count_by_bucket(
    session: AsyncSession | async_scoped_session[AsyncSession],
    model: Any,
    counts: Mapping[str, ColumnElement[int]],
    filters: Sequence[StatementFilter],
    *,
    granularity: TimelineGranularity,
    tz: str,
    subtract_filters: Sequence[StatementFilter] | None = None,
    having_positive: str | None = None,
) -> dict[datetime, dict[str, int]]:
    """Each labelled count per bucket of ``model`` rows, under the same filters a list query takes.

    Rows group into UTC quarter hours, and the quarters into UTC hours or
    into local calendar dates in SQL, as every zone offset in use is a whole
    number of quarter hours. Dates map to their starts here. Days are not
    left to ``time_bucket`` with a timezone: it misplaces a repeated midnight
    (timescale/timescaledb#10885), and the grid's own day rule keeps counts
    and quiet days on the same starts.

    When ``subtract_filters`` is set, a negated quarter-hour leg runs in the
    same ``UNION ALL`` statement so both legs share one MVCC snapshot, and
    ``having_positive`` drops buckets whose net count is zero.
    """
    zone = ZoneInfo(tz)
    rows = await _bucket_rows(
        session,
        model,
        counts,
        filters,
        granularity=granularity,
        group_column=None,
        tz=tz,
        subtract_filters=subtract_filters,
        having_positive=having_positive,
    )
    sums_by_bucket: dict[datetime, dict[str, int]] = {}
    for row in rows:
        _add_bucket_row(sums_by_bucket, row, counts, granularity, zone)
    return sums_by_bucket


async def count_by_group_and_bucket(
    session: AsyncSession | async_scoped_session[AsyncSession],
    model: Any,
    group_column: ColumnElement[Any] | QueryableAttribute[Any],
    counts: Mapping[str, ColumnElement[int]],
    filters: Sequence[StatementFilter],
    *,
    granularity: TimelineGranularity,
    tz: str,
) -> dict[Any, dict[datetime, dict[str, int]]]:
    """``count_by_bucket`` split by ``group_column``, in one query, on the same buckets."""
    zone = ZoneInfo(tz)
    rows = await _bucket_rows(
        session, model, counts, filters, granularity=granularity, group_column=group_column, tz=tz
    )
    sums_by_group: dict[Any, dict[datetime, dict[str, int]]] = {}
    for row in rows:
        _add_bucket_row(sums_by_group.setdefault(row.group_value, {}), row, counts, granularity, zone)
    return sums_by_group


async def _bucket_rows(
    session: AsyncSession | async_scoped_session[AsyncSession],
    model: Any,
    counts: Mapping[str, ColumnElement[int]],
    filters: Sequence[StatementFilter],
    *,
    granularity: TimelineGranularity,
    group_column: ColumnElement[Any] | QueryableAttribute[Any] | None,
    tz: str,
    subtract_filters: Sequence[StatementFilter] | None = None,
    having_positive: str | None = None,
) -> Any:
    groups = [] if group_column is None else [group_column]
    quarter = func.time_bucket(literal_column("INTERVAL '15 minutes'"), model.timestamp)
    quarters: Select[Any] = select(
        *(group.label("group_value") for group in groups),
        quarter.label("quarter"),
        *(count.label(key) for key, count in counts.items()),
    ).group_by(*groups, quarter)
    for statement_filter in filters:
        quarters = statement_filter.append_to_statement(quarters, model)
    if subtract_filters is not None:
        negated: Select[Any] = select(
            *(group.label("group_value") for group in groups),
            quarter.label("quarter"),
            *((-count).label(key) for key, count in counts.items()),
        ).group_by(*groups, quarter)
        for statement_filter in subtract_filters:
            negated = statement_filter.append_to_statement(negated, model)
        rows = union_all(quarters, negated).subquery("quarters")
    else:
        rows = quarters.subquery("quarters")
    outer_groups = [rows.c.group_value] if groups else []
    # The local date is taken per quarter, not per row: timezone() on every raw row costs more
    # than the grouping it replaces.
    bucket = (
        func.time_bucket(literal_column("INTERVAL '1 hour'"), rows.c.quarter)
        if granularity == "hourly"
        else cast(func.timezone(postgres_zone_name(tz), rows.c.quarter), Date)
    )
    statement = select(
        *outer_groups,
        bucket.label("bucket"),
        *(cast(func.sum(rows.c[key]), BigInteger).label(key) for key in counts),
    ).group_by(*(literal_column(str(position)) for position in range(1, len(outer_groups) + 2)))
    if having_positive is not None:
        statement = statement.having(func.sum(rows.c[having_positive]) > 0)
    return await session.execute(statement)


def _add_bucket_row(
    sums_by_bucket: dict[datetime, dict[str, int]],
    row: Any,
    counts: Mapping[str, ColumnElement[int]],
    granularity: TimelineGranularity,
    zone: ZoneInfo,
) -> None:
    if granularity == "hourly":
        bucket = ensure_utc(row.bucket)
    else:
        bucket = datetime.combine(row.bucket, time(), zone).astimezone(UTC)
    sums = sums_by_bucket.setdefault(bucket, dict.fromkeys(counts, 0))
    for key in counts:
        sums[key] += int(getattr(row, key))


def _day_starts(start: datetime, end: datetime, zone: ZoneInfo) -> Iterator[datetime]:
    day = start.astimezone(zone).date()
    last = end.astimezone(zone).date()
    while day <= last:
        yield datetime.combine(day, time(), zone).astimezone(UTC)
        day += timedelta(days=1)


def bucket_grid(
    start: datetime,
    end: datetime,
    granularity: TimelineGranularity,
    tz: str,
    *,
    now: datetime,
    kept_since: datetime,
    first_with_lines: datetime | None,
) -> list[datetime]:
    """Every bucket start from the one holding ``start`` through the last one that has begun.

    Buckets that start after ``now`` have not happened, so they are left out.
    A range that starts before ``kept_since``, the oldest time retention
    keeps, starts there instead, or at the first bucket with lines when
    retention has not dropped that chunk yet, so expired time is not drawn as
    quiet hours.
    """
    last = min(ensure_utc(end), ensure_utc(now))
    if ensure_utc(start) < ensure_utc(kept_since):
        start = ensure_utc(kept_since)
        if first_with_lines is not None:
            start = min(start, ensure_utc(first_with_lines))
    starts = _hour_starts(start, last) if granularity == "hourly" else _day_starts(start, last, ZoneInfo(tz))
    grid: list[datetime] = []
    for bucket in starts:
        if len(grid) == MAX_FILLED_BUCKETS:
            return []
        grid.append(bucket)
    # A range that ends on a bucket start, as an Analytics zoom does, would draw that bucket for one
    # instant. Lines stamped at that instant still get it from fill_buckets.
    if len(grid) > 1 and grid[-1] == ensure_utc(end):
        grid.pop()
    return grid


def fill_buckets[T](
    counted: Mapping[datetime, T],
    grid: Iterable[datetime],
    empty: Callable[[datetime], T],
) -> list[T]:
    """The counted buckets with the grid's quiet ones from ``empty``, oldest first.

    A counted bucket off the grid, such as a local midnight that daylight
    saving skips, is kept rather than dropped.
    """
    starts = sorted({*grid, *counted})
    return [counted[bucket] if bucket in counted else empty(bucket) for bucket in starts]

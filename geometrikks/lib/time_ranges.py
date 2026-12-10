"""Shared relative windows and explicit analytics ranges."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from advanced_alchemy.filters import FilterTypes, OnBeforeAfter
from litestar.params import QueryParameter

from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.lib.parameters import (
    RANGE_END_DESCRIPTION,
    RANGE_START_DESCRIPTION,
    range_end_examples,
    range_start_examples,
)

MAX_WINDOW = timedelta(days=365)
WINDOW_DESCRIPTION = (
    "A rolling window ending now, such as `15m`, `24h` or `7d`, up to 365 days. "
    "Use positive whole minutes, hours or days. Cannot be combined with explicit time bounds."
)
Window = Annotated[str | None, QueryParameter(required=False, description=WINDOW_DESCRIPTION)]


@dataclass(frozen=True)
class TimeRange:
    """Inclusive start and exclusive end, both with a timezone."""

    start: datetime
    end: datetime


def relative_range(window: str, *, now: datetime | None = None) -> TimeRange:
    """Resolve a bounded rolling window using one reading of the clock."""
    if not re.fullmatch(r"[1-9][0-9]{0,5}[mhd]", window):
        raise DomainValidationError(
            "Use a positive whole number followed by m, h or d for window.", code="invalid_range",
        )
    seconds = int(window[:-1]) * {"m": 60, "h": 3600, "d": 86400}[window[-1]]
    if seconds > MAX_WINDOW.total_seconds():
        raise DomainValidationError("window cannot exceed 365 days.", code="invalid_range")
    end = now if now is not None else datetime.now(UTC)
    return TimeRange(end - timedelta(seconds=seconds), end)


def provide_time_range(
    start_date: Annotated[
        datetime | None,
        QueryParameter(
            name="startDate", required=False, examples=range_start_examples(),
            description=f"{RANGE_START_DESCRIPTION} Requires endDate; omit with window.",
        ),
    ] = None,
    end_date: Annotated[
        datetime | None,
        QueryParameter(
            name="endDate", required=False, examples=range_end_examples(),
            description=f"{RANGE_END_DESCRIPTION} Requires startDate; omit with window.",
        ),
    ] = None,
    window: Window = None,
) -> TimeRange:
    """Accept either a window or two ordered, timezone-aware bounds."""
    if window is not None:
        if start_date is not None or end_date is not None:
            raise DomainValidationError("Use window or startDate and endDate, not both.", code="invalid_range")
        return relative_range(window)
    if start_date is None or end_date is None:
        raise DomainValidationError("Supply window or both startDate and endDate.", code="invalid_range")
    if start_date.utcoffset() is None or end_date.utcoffset() is None or start_date >= end_date:
        raise DomainValidationError(
            "startDate must precede endDate and both must include a timezone.", code="invalid_range",
        )
    return TimeRange(start_date, end_date)


def reject_inverted_range(start: datetime, end: datetime) -> None:
    """Answer 400 with code invalid_range when the end comes before the start."""
    if end < start:
        raise DomainValidationError("fromTimestamp must not be after toTimestamp.", code="invalid_range")


def _utc_if_offset_free(value: datetime | None) -> datetime | None:
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


@dataclass(frozen=True)
class LogTimeWindow:
    """Statement filters on log lines with the resolved inclusive bounds they sit in."""

    filters: list[FilterTypes]
    start: datetime | None
    end: datetime | None


def provide_log_time_window(
    from_timestamp: Annotated[
        datetime | None,
        QueryParameter(
            name="fromTimestamp",
            description="Keep only lines logged at or after this time, as ISO 8601 with a timezone.",
            required=False,
            examples=range_start_examples(),
        ),
    ] = None,
    to_timestamp: Annotated[
        datetime | None,
        QueryParameter(
            name="toTimestamp",
            description="Keep only lines logged at or before this time, as ISO 8601 with a timezone.",
            required=False,
            examples=range_end_examples(),
        ),
    ] = None,
    window: Window = None,
) -> LogTimeWindow:
    """Optional inclusive [from, to] window on a log table's ``timestamp`` column.

    The built-in ``created_at`` / ``updated_at`` filter config targets those
    audit columns; log lines carry the event time on ``timestamp`` instead.
    A bound without an offset is UTC: the ``DateTimeUTC`` column rejects a
    naive value with a TypeError, which would answer 500. A bound with one
    keeps it, so the ``X-Range-*`` headers echo it as sent.
    """
    if window is not None:
        if from_timestamp is not None or to_timestamp is not None:
            raise DomainValidationError("Use window or explicit timestamp bounds, not both.", code="invalid_range")
        resolved = relative_range(window)
        from_timestamp, to_timestamp = resolved.start, resolved.end
    if from_timestamp is None and to_timestamp is None:
        return LogTimeWindow([], None, None)
    start = _utc_if_offset_free(from_timestamp)
    end = _utc_if_offset_free(to_timestamp)
    return LogTimeWindow([OnBeforeAfter(field_name="timestamp", on_or_after=start, on_or_before=end)], start, end)

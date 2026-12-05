"""Bucket rules of the access log timeline."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from geometrikks.domain.logs.timeline import (
    MAX_FILLED_BUCKETS,
    bucket_grid,
    fill_buckets,
    local_day_start,
    postgres_zone_name,
    timeline_granularity,
)

NOW = datetime(2026, 11, 30, 12, 20, tzinfo=UTC)
LONG_AGO = NOW - timedelta(days=180)


def grid(start: datetime, end: datetime, granularity="hourly", tz="UTC", **kwargs) -> list[datetime]:
    return bucket_grid(
        start,
        end,
        granularity,
        tz,
        now=kwargs.get("now", NOW),
        kept_since=kwargs.get("kept_since", LONG_AGO),
        first_with_lines=kwargs.get("first_with_lines"),
    )


def test_a_week_and_an_hour_stays_hourly() -> None:
    assert timeline_granularity(NOW - timedelta(days=7, hours=1), NOW) == "hourly"
    assert timeline_granularity(NOW - timedelta(days=7, hours=1, seconds=1), NOW) == "daily"


def test_hours_run_from_the_one_holding_the_start_through_the_end() -> None:
    hours = grid(datetime(2026, 11, 30, 8, 30, tzinfo=UTC), datetime(2026, 11, 30, 11, 0, 1, tzinfo=UTC))
    assert [at.hour for at in hours] == [8, 9, 10, 11]


def test_a_range_that_ends_on_the_hour_leaves_that_hour_out() -> None:
    hours = grid(datetime(2026, 11, 30, 8, 0, tzinfo=UTC), datetime(2026, 11, 30, 11, 0, tzinfo=UTC))
    assert [at.hour for at in hours] == [8, 9, 10]


def test_hours_that_have_not_begun_are_left_out() -> None:
    hours = grid(datetime(2026, 11, 30, 10, 0, tzinfo=UTC), datetime(2026, 11, 30, 23, 59, tzinfo=UTC))
    assert [at.hour for at in hours] == [10, 11, 12]


def test_days_start_at_local_midnight_across_a_dst_change() -> None:
    days = grid(
        datetime(2026, 10, 23, 12, tzinfo=UTC),
        datetime(2026, 10, 27, 12, tzinfo=UTC),
        "daily",
        "Europe/Oslo",
    )
    assert days == [
        datetime(2026, 10, 22, 22, tzinfo=UTC),
        datetime(2026, 10, 23, 22, tzinfo=UTC),
        datetime(2026, 10, 24, 22, tzinfo=UTC),
        datetime(2026, 10, 25, 23, tzinfo=UTC),
        datetime(2026, 10, 26, 23, tzinfo=UTC),
    ]


def test_a_range_past_retention_starts_at_the_cutoff() -> None:
    kept_since = NOW - timedelta(days=1)
    hours = grid(NOW - timedelta(days=2), NOW, kept_since=kept_since)
    assert hours[0] == kept_since.replace(minute=0)
    later = grid(NOW - timedelta(days=2), NOW, kept_since=kept_since, first_with_lines=NOW - timedelta(hours=3))
    assert later[0] == kept_since.replace(minute=0)


def test_lines_retention_has_not_dropped_yet_start_the_grid() -> None:
    first = datetime(2026, 11, 29, 3, tzinfo=UTC)
    hours = grid(NOW - timedelta(days=2), NOW, kept_since=NOW - timedelta(hours=5), first_with_lines=first)
    assert hours[0] == first


def test_too_many_buckets_leave_the_gaps_out() -> None:
    days = grid(NOW - timedelta(days=MAX_FILLED_BUCKETS + 10), NOW, "daily", kept_since=NOW - timedelta(days=99999))
    assert days == []


def test_fill_keeps_counted_buckets_off_the_grid() -> None:
    on, off = datetime(2026, 11, 30, 1, tzinfo=UTC), datetime(2026, 11, 30, 1, 30, tzinfo=UTC)
    filled = fill_buckets({off: "off", on: "on"}, [datetime(2026, 11, 30, 0, tzinfo=UTC), on], lambda at: at.hour)
    assert filled == [0, "on", "off"]


def test_a_repeated_midnight_keeps_one_day_start() -> None:
    # Havana fell back from 01:00 to 00:00 on 2024-11-03, so 00:15 came twice.
    havana = ZoneInfo("America/Havana")
    first = local_day_start(datetime(2024, 11, 3, 4, 15, tzinfo=UTC), havana)
    second = local_day_start(datetime(2024, 11, 3, 5, 15, tzinfo=UTC), havana)
    assert first == second == datetime(2024, 11, 3, 4, tzinfo=UTC)
    days = grid(datetime(2024, 11, 2, 12, tzinfo=UTC), datetime(2024, 11, 4, 12, tzinfo=UTC), "daily", "America/Havana",
                now=datetime(2024, 11, 5, tzinfo=UTC), kept_since=datetime(2024, 1, 1, tzinfo=UTC))
    assert first in days


@pytest.mark.parametrize(
    ("zone_name", "expected"),
    [
        ("CET", "Europe/Brussels"),
        ("MET", "Europe/Brussels"),
        ("EET", "Europe/Athens"),
        ("WET", "Europe/Lisbon"),
        ("Europe/Oslo", "Europe/Oslo"),
        ("UTC", "UTC"),
        ("EST", "EST"),
    ],
)
def test_postgres_zone_name_maps_abbreviation_names(zone_name: str, expected: str) -> None:
    assert postgres_zone_name(zone_name) == expected


@pytest.mark.parametrize("zone_name", ["CET", "MET", "EET", "WET"])
def test_postgres_zone_name_keeps_the_python_offset(zone_name: str) -> None:
    summer = datetime(2026, 7, 1, 22, 30, tzinfo=UTC)
    assert summer.astimezone(ZoneInfo(postgres_zone_name(zone_name))).utcoffset() == summer.astimezone(
        ZoneInfo(zone_name)
    ).utcoffset()

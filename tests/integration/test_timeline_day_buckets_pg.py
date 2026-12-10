"""Timeline buckets on real TimescaleDB: local days around daylight saving changes in awkward zones.

The reference fold is the one the timelines used before days were grouped in SQL: rows into
UTC quarter hours, each quarter into the local day its start falls in.
"""
from __future__ import annotations

from collections import Counter
from collections.abc import Iterator
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from advanced_alchemy.filters import OnBeforeAfter
from sqlalchemy import func

from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.logs.timeline import (
    _bucket_rows,
    count_by_bucket,
    count_by_group_and_bucket,
    local_day_start,
)
from tests.support import make_error_line

pytestmark = pytest.mark.anyio

# Havana's 2024 fall-back repeats midnight (timescale/timescaledb#10885). Its 2026 rule differs
# between tzdata releases, and the database and Python may not ship the same one.
CHANGE_YEARS = {
    "UTC": 2026,
    "Europe/Oslo": 2026,
    "America/New_York": 2026,
    "Asia/Kolkata": 2026,
    "Asia/Kathmandu": 2026,
    "Australia/Lord_Howe": 2026,
    "America/St_Johns": 2026,
    "America/Havana": 2024,
}
ZONES = tuple(CHANGE_YEARS)
QUARTER = timedelta(minutes=15)


def _offset_changes(zone: ZoneInfo, year: int) -> Iterator[datetime]:
    at = datetime(year, 1, 1, tzinfo=UTC)
    end = datetime(year + 1, 1, 1, tzinfo=UTC)
    while at < end:
        following = at + QUARTER
        if at.astimezone(zone).utcoffset() != following.astimezone(zone).utcoffset():
            yield following
        at = following


def _local_midnights(day: datetime, zone: ZoneInfo) -> Iterator[datetime]:
    local_date = day.astimezone(zone).date()
    for days in (-1, 0, 1):
        for fold in (0, 1):
            midnight = datetime.combine(local_date + timedelta(days=days), time(), zone).replace(fold=fold)
            yield midnight.astimezone(UTC)


def _line_times() -> list[datetime]:
    times: set[datetime] = set()
    for zone_name, year in CHANGE_YEARS.items():
        zone = ZoneInfo(zone_name)
        changes = list(_offset_changes(zone, year)) or [datetime(year, 3, 29, 1, tzinfo=UTC)]
        for change in changes:
            times.update(change + timedelta(minutes=7.5 * step) for step in range(-20, 21))
            for midnight in _local_midnights(change, zone):
                times.update(midnight + timedelta(seconds=delta) for delta in (-1, 0, 1, 899, 900))
    return sorted(times)


def _quarter_fold_day(at: datetime, zone: ZoneInfo) -> datetime:
    quarter = at - timedelta(minutes=at.minute % 15, seconds=at.second, microseconds=at.microsecond)
    return local_day_start(quarter, zone)


def _year_of(zone_name: str, seeded: list[tuple[datetime, str]]) -> tuple[OnBeforeAfter, list[tuple[datetime, str]]]:
    year = CHANGE_YEARS[zone_name]
    start, end = datetime(year, 1, 1, tzinfo=UTC), datetime(year + 1, 1, 1, tzinfo=UTC)
    in_year = OnBeforeAfter(field_name="timestamp", on_or_after=start, on_or_before=end - timedelta(microseconds=1))
    return in_year, [(at, key) for at, key in seeded if start <= at < end]


def _hour(at: datetime) -> datetime:
    return at.replace(minute=0, second=0, microsecond=0)


@pytest.fixture()
async def seeded(seed_error_lines, clean_tables) -> list[tuple[datetime, str]]:
    first = make_error_line()
    second = make_error_line(message="upstream timed out (110: Connection timed out)")
    placed = [
        (at, (first if index % 3 else second).problem_key) for index, at in enumerate(_line_times())
    ]
    await seed_error_lines(
        *(
            make_error_line(timestamp=at, message=first.message if key == first.problem_key else second.message)
            for at, key in placed
        )
    )
    return placed


@pytest.mark.parametrize("zone_name", ZONES)
async def test_daily_counts_match_the_quarter_fold(pg_session_maker, seeded, zone_name) -> None:
    zone = ZoneInfo(zone_name)
    in_year, lines = _year_of(zone_name, seeded)
    expected = Counter(_quarter_fold_day(at, zone) for at, _ in lines)

    async with pg_session_maker() as session:
        counted = await count_by_bucket(
            session, ErrorLog, {"lines": func.count()}, [in_year], granularity="daily", tz=zone_name
        )

    assert {bucket: sums["lines"] for bucket, sums in counted.items()} == dict(expected)


@pytest.mark.parametrize("zone_name", ZONES)
async def test_daily_group_counts_match_the_quarter_fold(pg_session_maker, seeded, zone_name) -> None:
    zone = ZoneInfo(zone_name)
    in_year, lines = _year_of(zone_name, seeded)
    expected: dict[str, Counter[datetime]] = {}
    for at, key in lines:
        expected.setdefault(key, Counter())[_quarter_fold_day(at, zone)] += 1

    async with pg_session_maker() as session:
        counted = await count_by_group_and_bucket(
            session,
            ErrorLog,
            ErrorLog.problem_key,
            {"lines": func.count()},
            [in_year],
            granularity="daily",
            tz=zone_name,
        )

    assert {
        key: {bucket: sums["lines"] for bucket, sums in by_bucket.items()} for key, by_bucket in counted.items()
    } == {key: dict(days) for key, days in expected.items()}


@pytest.mark.parametrize("zone_name", ["Asia/Kathmandu", "America/St_Johns"])
async def test_hourly_counts_stay_on_utc_hours(pg_session_maker, seeded, zone_name) -> None:
    expected = Counter(_hour(at) for at, _ in seeded)

    async with pg_session_maker() as session:
        counted = await count_by_bucket(
            session, ErrorLog, {"lines": func.count()}, [], granularity="hourly", tz=zone_name
        )

    assert {bucket: sums["lines"] for bucket, sums in counted.items()} == dict(expected)


async def test_daily_rows_come_back_one_per_local_day(pg_session_maker, seeded) -> None:
    zone = ZoneInfo("Europe/Oslo")
    local_days = {at.astimezone(zone).date() for at, _ in seeded}

    async with pg_session_maker() as session:
        rows = list(
            await _bucket_rows(
                session,
                ErrorLog,
                {"lines": func.count()},
                [],
                granularity="daily",
                group_column=None,
                tz="Europe/Oslo",
            )
        )

    assert len(rows) == len(local_days)


@pytest.mark.parametrize(
    ("zone_name", "utc_hour"),
    [("CET", 22), ("MET", 22), ("EET", 21), ("WET", 23)],
)
async def test_daily_buckets_follow_python_for_postgres_abbreviation_names(
    pg_session_maker, seed_error_lines, clean_tables, zone_name, utc_hour
) -> None:
    # Postgres reads CET, EET, MET and WET as fixed-offset abbreviations; Python has summer time.
    # Each line sits on July 1 at the fixed offset and July 2 at the summer one.
    await seed_error_lines(make_error_line(timestamp=datetime(2026, 7, 1, utc_hour, 30, tzinfo=UTC)))
    zone = ZoneInfo(zone_name)

    async with pg_session_maker() as session:
        counted = await count_by_bucket(
            session, ErrorLog, {"lines": func.count()}, [], granularity="daily", tz=zone_name
        )

    assert counted == {datetime.combine(datetime(2026, 7, 2).date(), time(), zone).astimezone(UTC): {"lines": 1}}

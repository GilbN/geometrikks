"""Chart granularity resolution: explicit override wins, fallback is the
existing get_stats_granularity routing, RAW is never returned."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from geometrikks.domain.analytics.controllers import _resolve_chart_granularity
from geometrikks.domain.analytics.repositories import StatsGranularity, use_local_days

NOW = datetime(2026, 7, 16, 12, 0, tzinfo=UTC)


def test_explicit_override_wins():
    start = NOW - timedelta(days=14)
    assert _resolve_chart_granularity(start, NOW, "daily") is StatsGranularity.DAILY
    assert _resolve_chart_granularity(start, NOW, "hourly") is StatsGranularity.HOURLY


def test_fallback_matches_get_stats_granularity():
    # > 30 days -> DAILY (unchanged default routing)
    assert _resolve_chart_granularity(NOW - timedelta(days=90), NOW, None) is StatsGranularity.DAILY
    # 24h..30d -> HOURLY (unchanged default routing)
    assert _resolve_chart_granularity(NOW - timedelta(days=14), NOW, None) is StatsGranularity.HOURLY


def test_raw_is_never_returned():
    # <= 24h falls back to RAW internally but must clamp to HOURLY for charts
    assert _resolve_chart_granularity(NOW - timedelta(hours=6), NOW, None) is StatsGranularity.HOURLY


def test_local_days_apply_to_short_daily_ranges_in_non_utc_zone():
    start = NOW - timedelta(days=7)
    assert use_local_days(StatsGranularity.DAILY, start, NOW, "Europe/Oslo") is True


def test_local_days_ignored_without_a_zone_or_for_utc():
    start = NOW - timedelta(days=7)
    assert use_local_days(StatsGranularity.DAILY, start, NOW, None) is False
    assert use_local_days(StatsGranularity.DAILY, start, NOW, "UTC") is False


def test_local_days_ignored_when_range_routes_to_daily_caggs():
    # > 30 days: hourly source data is not guaranteed to exist (retention),
    # so daily buckets stay UTC days.
    start = NOW - timedelta(days=90)
    assert use_local_days(StatsGranularity.DAILY, start, NOW, "Europe/Oslo") is False


def test_local_days_never_apply_to_hourly_buckets():
    start = NOW - timedelta(days=7)
    assert use_local_days(StatsGranularity.HOURLY, start, NOW, "Europe/Oslo") is False


def test_optional_percent_change_is_none_when_either_side_is_missing():
    from geometrikks.domain.analytics.controllers import _optional_percent_change

    assert _optional_percent_change(None, 0.5) is None
    assert _optional_percent_change(0.5, None) is None
    assert _optional_percent_change(0.5, 0.0) is None
    assert _optional_percent_change(0.6, 0.5) == pytest.approx(20.0)


@pytest.mark.parametrize(
    ("duration", "expected"),
    [
        (timedelta(hours=24), StatsGranularity.RAW),
        (timedelta(days=2), StatsGranularity.HOURLY),
        (timedelta(days=30), StatsGranularity.HOURLY),
        (timedelta(days=31), StatsGranularity.DAILY),
    ],
)
def test_stats_granularity_thresholds(duration: timedelta, expected: StatsGranularity):
    from geometrikks.domain.analytics.repositories import get_stats_granularity

    assert get_stats_granularity(NOW - duration, NOW) == expected

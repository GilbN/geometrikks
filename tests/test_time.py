"""Shared Postgres timezone mapping helper and SQL bind-parameter checks."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from geometrikks.domain.analytics.ip_profile import IpProfileRepository
from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    LiveStatsRepository,
    StatsGranularity,
    SummaryStatsRepository,
)
from geometrikks.domain.geo.repositories import StatsGranularity as GeoStatsGranularity
from geometrikks.domain.geo.schemas import GeoEventFilters
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.lib.time import postgres_zone_name


@pytest.mark.parametrize(
    ("zone_name", "expected"),
    [
        ("CET", "Europe/Brussels"),
        ("cet", "Europe/Brussels"),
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


class _ParamCaptureSession:
    """AsyncSession double that records SQL and bind dicts for executed statements."""

    bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    def __init__(self, *, totals_row: Any = None) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.info: dict[str, Any] = {}
        self._totals_row = totals_row

    async def execute(self, statement: Any, params: Any = None) -> Any:
        sql = str(statement)
        self.calls.append((sql, dict(params) if isinstance(params, dict) else {}))
        return SimpleNamespace(
            fetchall=list,
            one=lambda: self._totals_row,
            one_or_none=lambda: None,
            scalar_one=lambda: 0,
        )


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("path_name", "expected_sql"),
    [
        ("summary", "FROM summary_hourly_stats"),
        ("summary-geo", "FROM geo_summary_hourly_stats"),
        ("live", "FROM access_logs"),
        ("ip-profile", "FROM access_logs"),
    ],
)
async def test_analytics_daily_queries_bind_mapped_postgres_zone_name(
    path_name: str, expected_sql: str
) -> None:
    start = datetime(2026, 7, 1, 22, 0, tzinfo=UTC)
    end = start + timedelta(days=3)
    totals_row = SimpleNamespace(
        total_requests=1,
        status_2xx=1,
        status_3xx=0,
        status_4xx=0,
        status_5xx=0,
        total_bytes=100,
        timed_requests=1,
        avg_request_time=0.01,
        p95_request_time=0.01,
        first_seen=start,
        last_seen=start,
        distinct_paths=1,
        series=[],
        hosts=[],
        paths=[],
        user_agents=[],
    )
    session = _ParamCaptureSession(totals_row=totals_row)

    if path_name == "summary":
        await SummaryStatsRepository(session=session).get_time_series(  # ty: ignore[invalid-argument-type]
            start, end, granularity=StatsGranularity.DAILY, tz="CET"
        )
    elif path_name == "summary-geo":
        await SummaryStatsRepository(session=session).get_geo_time_series(  # ty: ignore[invalid-argument-type]
            start, end, granularity=StatsGranularity.DAILY, tz="CET"
        )
    elif path_name == "live":
        await LiveStatsRepository(session=session).get_time_series(  # ty: ignore[invalid-argument-type]
            start,
            end,
            bucket_interval="1 day",
            filters=AnalyticsFilters(ip_addresses=["10.0.0.1"]),
            tz="CET",
        )
    else:
        await IpProfileRepository(session=session).get_profile(  # ty: ignore[invalid-argument-type]
            "203.0.113.7", start, start + timedelta(days=10), tz="CET"
        )

    tz_calls = [(sql, params["tz"]) for sql, params in session.calls if "tz" in params]
    assert len(tz_calls) == 1
    assert expected_sql in tz_calls[0][0]
    assert tz_calls[0][1] == "Europe/Brussels"


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("filters", "expected_sql"),
    [
        pytest.param(GeoEventFilters(servers=["web1"]), "FROM geo_events ge", id="raw"),
        pytest.param(GeoEventFilters(country_codes=["NO"]), "FROM combined c", id="stitched-cagg"),
        pytest.param(GeoEventFilters(), "FROM geo_summary_hourly_stats", id="hourly-cagg"),
    ],
)
async def test_geo_daily_queries_bind_mapped_postgres_zone_name(
    filters: GeoEventFilters, expected_sql: str
) -> None:
    start = datetime(2026, 7, 1, 22, 0, tzinfo=UTC)
    end = start + timedelta(days=3)
    geo_session = _ParamCaptureSession()

    await GeoEventService(session=geo_session).get_time_series(  # ty: ignore[invalid-argument-type]
        start, end, GeoStatsGranularity.DAILY, filters, tz="CET"
    )

    sql, params = geo_session.calls[-1]
    assert expected_sql in sql
    assert params["tz"] == "Europe/Brussels"

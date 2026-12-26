"""SQL sources for the top analytics lists."""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, cast

import pytest

from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    SummaryStatsRepository,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.anyio

NOW = datetime(2026, 7, 16, 12, 0, tzinfo=UTC)
SHORT_START = NOW - timedelta(hours=6)     # RAW routing
WEEK_START = NOW - timedelta(days=7)       # HOURLY routing
LONG_START = NOW - timedelta(days=60)      # DAILY routing


class _Result:
    def fetchall(self):
        return []


class _RecordingSession:
    def __init__(self):
        self.statements: list[str] = []

    async def execute(self, stmt, params=None):
        self.statements.append(str(stmt))
        return _Result()


def _repo(session: _RecordingSession) -> SummaryStatsRepository:
    return SummaryStatsRepository(session=cast("AsyncSession", session))


@pytest.mark.parametrize(
    "method, start, filters, source",
    [
        ("get_top_urls", SHORT_START, None, "access_logs"),
        ("get_top_urls", WEEK_START, None, "url_hourly_stats"),
        ("get_top_urls", LONG_START, None, "url_daily_stats"),
        ("get_top_urls", WEEK_START, AnalyticsFilters(country_codes=["NO"]), "access_logs"),
        ("get_top_urls", WEEK_START, AnalyticsFilters(hosts=["a.example.com"]), "url_hourly_stats"),
        ("get_top_urls", LONG_START, AnalyticsFilters(hosts_exclude=["a.example.com"]), "url_daily_stats"),
        ("get_top_urls", WEEK_START, AnalyticsFilters(hosts=["a.example.com"], country_codes=["NO"]), "access_logs"),
        ("get_top_user_agents", WEEK_START, None, "user_agent_hourly_stats"),
        ("get_top_user_agents", WEEK_START, AnalyticsFilters(ip_exclude=["192.0.2.1"]), "access_logs"),
        ("get_top_countries", LONG_START, None, "log_ip_daily_stats"),
        ("get_top_cities", WEEK_START, None, "log_ip_hourly_stats"),
        ("get_top_asns", SHORT_START, None, "access_logs"),
        ("get_top_asns", WEEK_START, None, "asn_hourly_stats"),
        ("get_top_asns", LONG_START, None, "asn_daily_stats"),
        ("get_top_asns", WEEK_START, AnalyticsFilters(country_codes=["NO"]), "access_logs"),
    ],
)
async def test_top_stats_source(method, start, filters, source):
    session = _RecordingSession()
    await getattr(_repo(session), method)(start, NOW, filters=filters)
    sql = session.statements[-1]
    assert f"FROM {source}" in sql
    if source == "access_logs":
        assert "_stats" not in sql


@pytest.mark.parametrize(
    ("start", "filters", "source"),
    [
        (SHORT_START, AnalyticsFilters(), "FROM access_logs"),
        (WEEK_START, AnalyticsFilters(), "FROM log_ip_hourly_stats"),
        (LONG_START, AnalyticsFilters(), "FROM log_ip_daily_stats"),
        (WEEK_START, AnalyticsFilters(country_codes=["NO"]), "FROM log_ip_hourly_stats"),
        (WEEK_START, AnalyticsFilters(hosts=["a.example"]), "FROM access_logs"),
    ],
    ids=["raw", "hourly", "daily", "hourly-country", "week-host"],
)
async def test_top_ips_count_distinct_ips_in_the_same_statement(start, filters, source):
    session = _RecordingSession()
    await _repo(session).get_top_ips(start, NOW, filters=filters)
    [sql] = [statement for statement in session.statements if "GROUP BY ip_address" in statement]
    assert source in sql
    assert "COUNT(*) OVER ()" in sql
    assert not any("COUNT(DISTINCT" in statement for statement in session.statements)
    if source == "FROM access_logs":
        assert "log_ip_" not in sql
    if filters.hosts:
        assert "host = ANY(:filter_hosts)" in sql


@pytest.mark.parametrize("method", ["get_top_ips", "get_top_countries", "get_top_cities"])
@pytest.mark.parametrize("start", [WEEK_START, LONG_START], ids=["hourly", "daily"])
@pytest.mark.parametrize(
    "filters",
    [AnalyticsFilters(asns=[13335]), AnalyticsFilters(asns_exclude=[13335])],
    ids=["include", "exclude"],
)
async def test_per_ip_lists_read_raw_rows_for_an_asn_filter(method, start, filters):
    # log_ip_*_stats has no ASN column to filter on.
    session = _RecordingSession()
    await getattr(_repo(session), method)(start, NOW, filters=filters)
    sql = session.statements[-1]
    assert "log_ip_" not in sql
    assert "FROM access_logs" in sql
    assert "autonomous_system_number" in sql


async def test_stitched_sql_binds_bounds_as_params():
    """Regression: stitch bounds must be plain bind params, never a joined CTE.

    A bounds CTE joined into each leg turns the timestamp constraints into
    join predicates, which TimescaleDB cannot use for chunk exclusion - the
    raw legs then decompress and scan the entire hypertable (seconds instead
    of milliseconds on large databases).
    """
    session = _RecordingSession()
    await _repo(session).get_top_ips(WEEK_START, NOW)
    sql = session.statements[-1]
    assert "bounds" not in sql
    assert ":a_start" in sql and ":a_end" in sql


async def test_top_urls_raw_groups_and_orders_by_host_then_path():
    session = _RecordingSession()
    await _repo(session).get_top_urls(SHORT_START, NOW)
    sql = session.statements[-1]
    assert re.search(r"SELECT\s+host,\s+url,", sql)
    assert "GROUP BY host, url" in sql
    assert "ORDER BY hits DESC, host, url" in sql


async def test_top_urls_stitched_carries_host_through_every_arm():
    session = _RecordingSession()
    await _repo(session).get_top_urls(WEEK_START, NOW)
    sql = session.statements[-1]
    assert sql.count("SELECT s.host, s.url,") == 1
    assert sql.count("SELECT al.host, al.url,") == 2
    assert "GROUP BY host, url" in sql
    assert "ORDER BY hits DESC, host, url" in sql

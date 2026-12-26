"""GeoEventService summary/time-series routing: a server filter forces raw,
country/city/IP filters ride the stitched ip_location CAGGs."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from ipaddress import ip_network
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, cast

import pytest

from geometrikks.domain.geo.repositories import GeoLocationRepository, StatsGranularity
from geometrikks.domain.geo.schemas import GeoEventFilters
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.server import timescale

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.anyio

NOW = datetime(2026, 7, 16, 12, 0, tzinfo=UTC)
WEEK_START = NOW - timedelta(days=7)


class _Result:
    def fetchall(self):
        return []

    def one(self):
        return SimpleNamespace(
            total_events=0, unique_ips=0, unique_countries=0, unique_cities=0
        )


class _RecordingSession:
    # Minimal surface for advanced-alchemy repository construction.
    bind = SimpleNamespace(
        dialect=SimpleNamespace(name="postgresql", server_version_info=(18, 0))
    )
    info: dict = {}

    def __init__(self):
        self.statements: list[str] = []
        self.params: list[Any] = []

    async def execute(self, stmt, params=None):
        self.statements.append(str(stmt))
        self.params.append(params)
        return _Result()


def _service(session: _RecordingSession) -> GeoEventService:
    return GeoEventService(session=cast("AsyncSession", session))


async def test_country_filtered_summary_uses_ip_location_cagg():
    session = _RecordingSession()
    await _service(session).get_summary(
        WEEK_START, NOW, GeoEventFilters(country_codes=["NO"])
    )
    assert "parallel_setup_cost" in session.statements[0]
    assert "ip_location_hourly_stats" in session.statements[-1]


async def test_server_filtered_summary_stays_raw():
    session = _RecordingSession()
    await _service(session).get_summary(
        WEEK_START, NOW, GeoEventFilters(servers=["web1"])
    )
    assert "parallel_setup_cost" in session.statements[0]
    assert "ip_location_hourly_stats" not in session.statements[-1]
    assert "FROM geo_events" in session.statements[-1]


async def test_ip_filtered_time_series_uses_ip_location_cagg():
    session = _RecordingSession()
    await _service(session).get_time_series(
        WEEK_START, NOW, StatsGranularity.HOURLY, GeoEventFilters(ip_include=["1.1.1.1"])
    )
    assert "ip_location_hourly_stats" in session.statements[0]


async def test_unfiltered_summary_keeps_hll_cagg():
    session = _RecordingSession()
    await _service(session).get_summary(WEEK_START, NOW, GeoEventFilters())
    assert len(session.statements) == 1
    assert "geo_summary_hourly_stats" in session.statements[0]


async def test_unfiltered_short_range_time_series_goes_raw():
    session = _RecordingSession()
    await _service(session).get_time_series(
        NOW - timedelta(hours=6), NOW, StatsGranularity.HOURLY, GeoEventFilters()
    )
    assert "geo_summary_hourly_stats" not in session.statements[0]
    assert "FROM geo_events" in session.statements[0]


async def test_hourly_override_on_long_filtered_range_goes_raw():
    session = _RecordingSession()
    await _service(session).get_time_series(
        NOW - timedelta(days=90), NOW, StatsGranularity.HOURLY,
        GeoEventFilters(country_codes=["NO"]),
    )
    assert "ip_location_hourly_stats" not in session.statements[0]
    assert "FROM geo_events" in session.statements[0]


async def test_stitched_sql_binds_bounds_as_params():
    """Regression: stitch bounds must be plain bind params, never a joined CTE
    (a CTE join defeats TimescaleDB chunk exclusion on the raw legs)."""
    session = _RecordingSession()
    await _service(session).get_summary(
        WEEK_START, NOW, GeoEventFilters(country_codes=["NO"])
    )
    sql = session.statements[-1]
    assert "bounds" not in sql
    assert ":a_start" in sql and ":a_end" in sql


def _location_repo(session: _RecordingSession) -> GeoLocationRepository:
    return GeoLocationRepository(session=cast("AsyncSession", session))


async def test_server_filter_uses_cagg_when_capable(monkeypatch):
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, servers=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" in sql
    assert "ls.server = ANY(:filter_servers)" in sql


async def test_server_filter_forces_raw_without_capability(monkeypatch):
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, servers=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" not in sql
    assert "JOIN geo_events" in sql
    assert "ge.server = ANY(:filter_servers)" in sql


async def test_ip_filter_always_forces_raw(monkeypatch):
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, ip_addresses=["1.1.1.1"], servers=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" not in sql
    assert "JOIN geo_events" in sql


async def test_server_exclude_with_muted_networks_reads_raw_rows(monkeypatch) -> None:
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, muted_networks=[ip_network("203.0.113.9/32")], servers_exclude=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" not in sql
    assert "JOIN geo_events" in sql
    assert "NOT (ge.server = ANY(:filter_servers_excl))" in sql


async def test_server_exclude_alone_reads_the_location_cagg(monkeypatch) -> None:
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, servers_exclude=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" in sql
    assert "NOT (ls.server = ANY(:filter_servers_excl))" in sql


async def test_server_exclude_forces_raw_without_capability(monkeypatch) -> None:
    monkeypatch.setattr(timescale, "_location_caggs_have_server", False)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, servers_exclude=["nginx-01"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" not in sql
    assert "NOT (ge.server = ANY(:filter_servers_excl))" in sql


async def test_server_include_and_exclude_both_reach_the_sql(monkeypatch) -> None:
    monkeypatch.setattr(timescale, "_location_caggs_have_server", True)
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, servers=["nginx-01"], servers_exclude=["nginx-02"]
    )
    sql = session.statements[0]
    assert "ls.server = ANY(:filter_servers)" in sql
    assert "NOT (ls.server = ANY(:filter_servers_excl))" in sql


async def test_location_excludes_stay_on_the_cagg() -> None:
    session = _RecordingSession()
    await _location_repo(session).get_all_with_event_counts(
        WEEK_START, NOW, country_codes_exclude=["no"], cities_exclude=["Oslo"]
    )
    sql = session.statements[0]
    assert "location_hourly_stats" in sql
    assert "NOT (gl.country_code = ANY(:filter_countries_excl))" in sql
    assert "(gl.city IS NULL OR NOT (gl.city = ANY(:filter_cities_excl)))" in sql
    assert session.params[0]["filter_countries_excl"] == ["NO"]
    assert session.params[0]["filter_cities_excl"] == ["Oslo"]


@pytest.mark.parametrize("order_by", ["servers", "event_count; DROP TABLE geo_events"])
async def test_order_by_outside_allowlist_rejected(order_by: str):
    from geometrikks.domain.exceptions import DomainValidationError

    session = _RecordingSession()
    with pytest.raises(DomainValidationError):
        await _service(session).get_grouped_logs(
            NOW - timedelta(hours=23), NOW, GeoEventFilters(), limit=50, offset=0, order_by=order_by,
        )
    assert session.statements == []

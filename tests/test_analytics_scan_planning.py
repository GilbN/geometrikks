"""Wide analytics scans ask the planner for parallel workers first.

SQL-order tests over a capturing session. The repository has to issue the
planner settings in the scan's transaction, before the scan.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from ipaddress import ip_network
from types import SimpleNamespace
from typing import Any

import pytest
from advanced_alchemy.filters import CollectionFilter, OnBeforeAfter
from sqlalchemy import Select
from sqlalchemy.dialects import postgresql

from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    LiveStatsRepository,
    SummaryStatsRepository,
)
from geometrikks.domain.geo.repositories import GeoLocationRepository
from geometrikks.domain.logs.services import AccessLogService
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter

pytestmark = pytest.mark.anyio

NOW = datetime(2026, 8, 27, 12, tzinfo=UTC)
HOURS_AGO = NOW - timedelta(hours=6)
DAYS_AGO = NOW - timedelta(days=3)
EXCLUDE = AnalyticsFilters(ip_exclude=["10.0.0.1"])


class _EmptyResult:
    def __init__(
        self,
        *,
        scalar_value: Any = False,
        rows: list[Any] | None = None,
        one_row: Any = None,
    ) -> None:
        self._scalar_value = scalar_value
        self._rows = rows or []
        self._one_row = one_row or SimpleNamespace(
            hits=0,
            total_bytes=0,
            base_mat="_timescaledb_internal._mat_loc",
            sub_mat="_timescaledb_internal._mat_ip_loc",
            raw_first=None,
            base_min=None,
            sub_min=None,
        )

    def one_or_none(self) -> None:
        return None

    def one(self) -> Any:
        return self._one_row

    def scalar_one(self) -> Any:
        return self._scalar_value

    def fetchall(self) -> list[Any]:
        return list(self._rows)

    def __iter__(self) -> Any:
        return iter(self._rows)


class CaptureSession:
    """AsyncSession double that records SQL and answers with scripted or empty rows."""

    bind = SimpleNamespace(dialect=postgresql.dialect())

    def __init__(
        self,
        *,
        scalar_value: Any = False,
        responses: list[_EmptyResult] | None = None,
    ) -> None:
        self.sql: list[str] = []
        self.info: dict[str, Any] = {}
        self._scalar_value = scalar_value
        self._responses = list(responses) if responses else []

    async def execute(self, statement: Any, params: Any = None) -> Any:
        compiled = (
            str(statement.compile(dialect=self.bind.dialect))
            if isinstance(statement, Select)
            else str(statement)
        )
        self.sql.append(compiled)
        if self._responses:
            return self._responses.pop(0)
        return _EmptyResult(scalar_value=self._scalar_value)


ScanCall = Callable[[Any], Awaitable[object]]

WIDE_SCANS: dict[str, ScanCall] = {
    "raw time series": lambda s: LiveStatsRepository(session=s).get_time_series(
        HOURS_AGO, NOW, bucket_interval="1 hour", filters=EXCLUDE
    ),
    "raw top urls": lambda s: LiveStatsRepository(session=s).get_top_urls(HOURS_AGO, NOW, filters=EXCLUDE),
    "raw top user agents": lambda s: LiveStatsRepository(session=s).get_top_user_agents(
        HOURS_AGO, NOW, filters=EXCLUDE
    ),
    "raw top asns": lambda s: LiveStatsRepository(session=s).get_top_asns(HOURS_AGO, NOW, filters=EXCLUDE),
    "raw top ips": lambda s: LiveStatsRepository(session=s).get_top_ips(HOURS_AGO, NOW, filters=EXCLUDE),
    "raw top countries": lambda s: LiveStatsRepository(session=s).get_top_countries(
        HOURS_AGO, NOW, filters=EXCLUDE
    ),
    "raw top cities": lambda s: LiveStatsRepository(session=s).get_top_cities(HOURS_AGO, NOW, filters=EXCLUDE),
    "stitched top urls": lambda s: SummaryStatsRepository(session=s).get_top_urls(DAYS_AGO, NOW),
    "stitched top ips": lambda s: SummaryStatsRepository(session=s).get_top_ips(DAYS_AGO, NOW),
    "stitched top countries": lambda s: SummaryStatsRepository(session=s).get_top_countries(DAYS_AGO, NOW),
    "stitched top cities": lambda s: SummaryStatsRepository(session=s).get_top_cities(DAYS_AGO, NOW),
    "filtered request totals": lambda s: SummaryStatsRepository(session=s).get_request_totals(
        DAYS_AGO, NOW, filters=EXCLUDE
    ),
}


@pytest.mark.parametrize("scan", WIDE_SCANS.values(), ids=WIDE_SCANS.keys())
async def test_wide_scans_set_the_planner_up_before_scanning(scan: ScanCall) -> None:
    session = CaptureSession()

    await scan(session)

    # Bucketed scans issue a third statement in finally to restore defaults.
    assert len(session.sql) in (2, 3), session.sql
    assert "parallel_setup_cost" in session.sql[0]
    assert "access_logs" in session.sql[1]
    if len(session.sql) == 3:
        assert "set_config('enable_indexscan', NULL, true)" in session.sql[2]


SMALL_CAGG_READS: dict[str, ScanCall] = {
    "stitched top user agents": lambda s: SummaryStatsRepository(session=s).get_top_user_agents(DAYS_AGO, NOW),
    "stitched top asns": lambda s: SummaryStatsRepository(session=s).get_top_asns(DAYS_AGO, NOW),
    "unfiltered request totals": lambda s: SummaryStatsRepository(session=s).get_request_totals(DAYS_AGO, NOW),
}


@pytest.mark.parametrize("read", SMALL_CAGG_READS.values(), ids=SMALL_CAGG_READS.keys())
async def test_small_cagg_reads_keep_the_default_planner(read: ScanCall) -> None:
    session = CaptureSession()

    await read(session)

    assert not any("parallel_setup_cost" in sql for sql in session.sql), session.sql


async def test_default_scan_mode_resets_bucketed_overrides() -> None:
    from geometrikks.lib.scan_planning import (
        plan_for_wide_scan,
        reset_bucketed_scan_overrides,
    )

    session: Any = CaptureSession()
    await plan_for_wide_scan(session, mode="bucketed")
    await plan_for_wide_scan(session)
    await reset_bucketed_scan_overrides(session)

    assert "set_config('enable_indexscan', 'off', true)" in session.sql[0]
    assert "pg_size_bytes('512MB')" in session.sql[0]
    assert "set_config('enable_indexscan', NULL, true)" in session.sql[1]
    assert "set_config('hash_mem_multiplier', NULL, true)" in session.sql[1]
    assert "set_config('enable_indexscan', NULL, true)" in session.sql[2]
    assert "set_config('hash_mem_multiplier', NULL, true)" in session.sql[2]


async def test_daily_top_urls_runs_single_statement_pruning_with_candidate_cap() -> None:
    session: Any = CaptureSession()
    await SummaryStatsRepository(session=session).get_top_urls(
        NOW - timedelta(days=60), NOW, limit=25
    )

    assert len(session.sql) == 2, session.sql
    assert "parallel_setup_cost" in session.sql[0]
    assert "s.hits >= :min_bucket_hits" in session.sql[1]
    assert "LIMIT :max_candidates_plus_one" in session.sql[1]
    assert "ANY(ARRAY(SELECT url FROM surviving))" in session.sql[1]


async def test_daily_top_urls_multi_host_skips_pruning() -> None:
    session: Any = CaptureSession()
    await SummaryStatsRepository(session=session).get_top_urls(
        NOW - timedelta(days=60),
        NOW,
        limit=25,
        filters=AnalyticsFilters(hosts=["a.example.com", "b.example.com"]),
    )

    assert len(session.sql) == 2, session.sql
    assert "parallel_setup_cost" in session.sql[0]
    assert "s.hits >= :min_bucket_hits" not in session.sql[1]


SINGLE_MUTED = [ip_network("203.0.113.7/32"), ip_network("::ffff:203.0.113.7/128")]
SUBNET_MUTED = [ip_network("203.0.113.0/24")]


MAT_CAGG = "_timescaledb_internal._mat_cagg"


def _continuous_chunk_result(start: datetime, end: datetime) -> list[_EmptyResult]:
    return [
        _EmptyResult(
            rows=[SimpleNamespace(range_start=start, range_end=end, mat_table=MAT_CAGG)]
        ),
        _EmptyResult(scalar_value=start),
    ]


@pytest.mark.parametrize("covered", [True, False], ids=["covered", "expired"])
async def test_muted_single_host_top_asns_uses_cagg_subtraction_only_when_raw_covers_cagg(covered: bool) -> None:
    responses = (
        _continuous_chunk_result(DAYS_AGO, NOW)
        if covered
        else [
            _EmptyResult(rows=[SimpleNamespace(range_start=None, range_end=None, mat_table=MAT_CAGG)]),
            _EmptyResult(scalar_value=True),
        ]
    )
    session: Any = CaptureSession(responses=responses)
    await SummaryStatsRepository(session=session).get_top_asns(
        DAYS_AGO, NOW, filters=AnalyticsFilters(muted_networks=SINGLE_MUTED)
    )

    assert "timescaledb_information.chunks" in session.sql[0]
    if covered:
        assert f"SELECT MIN(bucket) FROM {MAT_CAGG}" in session.sql[1]
        assert "parallel_setup_cost" in session.sql[2]
        assert "asn_hourly_stats" in session.sql[3]
        assert "ANY(CAST(:muted_ips AS inet[]))" in session.sql[3]
    else:
        assert f"FROM {MAT_CAGG}" in session.sql[1]
        assert "parallel_setup_cost" in session.sql[2]
        assert "asn_hourly_stats" not in session.sql[3]
        assert "NOT (ip_address <<= ANY(CAST(:muted_networks AS cidr[])))" in session.sql[3]


@pytest.mark.parametrize("covered", [True, False], ids=["covered", "expired"])
async def test_muted_request_totals_uses_cagg_subtraction_only_when_raw_covers_cagg(covered: bool) -> None:
    responses = (
        _continuous_chunk_result(DAYS_AGO, NOW)
        if covered
        else [
            _EmptyResult(rows=[SimpleNamespace(range_start=None, range_end=None, mat_table=MAT_CAGG)]),
            _EmptyResult(scalar_value=True),
        ]
    )
    session: Any = CaptureSession(responses=responses)
    await SummaryStatsRepository(session=session).get_request_totals(
        DAYS_AGO, NOW, filters=AnalyticsFilters(muted_networks=SINGLE_MUTED)
    )

    assert "timescaledb_information.chunks" in session.sql[0]
    if covered:
        assert "summary_hourly_stats" in session.sql[-1]
        assert "ANY(CAST(:muted_ips AS inet[]))" in session.sql[-1]
    else:
        assert "summary_hourly_stats" not in session.sql[-1]
        assert "NOT (ip_address <<= ANY(CAST(:muted_networks AS cidr[])))" in session.sql[-1]


async def test_muted_top_urls_uses_cagg_subtraction_on_daily_and_raw_on_hourly() -> None:
    hourly_session: Any = CaptureSession()
    await SummaryStatsRepository(session=hourly_session).get_top_urls(
        DAYS_AGO, NOW, filters=AnalyticsFilters(muted_networks=SINGLE_MUTED)
    )
    assert not any("url_hourly_stats" in sql for sql in hourly_session.sql)
    assert "NOT (ip_address <<= ANY(CAST(:muted_networks AS cidr[])))" in hourly_session.sql[-1]

    sixty_days_ago = NOW - timedelta(days=60)
    daily_session: Any = CaptureSession(
        responses=[
            _EmptyResult(
                rows=[SimpleNamespace(range_start=sixty_days_ago, range_end=NOW, mat_table=MAT_CAGG)]
            )
        ]
    )
    await SummaryStatsRepository(session=daily_session).get_top_urls(
        sixty_days_ago, NOW, filters=AnalyticsFilters(muted_networks=SINGLE_MUTED)
    )
    assert "timescaledb_information.chunks" in daily_session.sql[0]
    assert "url_daily_stats" in daily_session.sql[-1]
    assert "ANY(CAST(:muted_ips AS inet[]))" in daily_session.sql[-1]


async def test_muted_subnet_falls_back_to_raw_without_checking_chunks() -> None:
    session: Any = CaptureSession()
    await SummaryStatsRepository(session=session).get_top_user_agents(
        DAYS_AGO, NOW, filters=AnalyticsFilters(muted_networks=SUBNET_MUTED)
    )

    assert not any("timescaledb_information.chunks" in sql for sql in session.sql)
    assert "NOT (ip_address <<= ANY(CAST(:muted_networks AS cidr[])))" in session.sql[-1]


async def test_geojson_muted_alone_uses_cagg_subtraction_and_with_server_uses_raw() -> None:
    cagg_session: Any = CaptureSession(
        responses=[
            _EmptyResult(
                one_row=SimpleNamespace(
                    base_mat="_timescaledb_internal._mat_loc",
                    sub_mat="_timescaledb_internal._mat_ip_loc",
                    raw_first=DAYS_AGO,
                )
            ),
            _EmptyResult(
                one_row=SimpleNamespace(base_min=DAYS_AGO, sub_min=DAYS_AGO)
            ),
        ]
    )
    await GeoLocationRepository(session=cagg_session).get_all_with_event_counts(
        from_timestamp=DAYS_AGO, to_timestamp=NOW, muted_networks=SINGLE_MUTED
    )
    assert "location_hourly_stats" in cagg_session.sql[-1]
    assert "ip_location_hourly_stats" in cagg_session.sql[-1]
    assert "ip.ip_address = ANY(CAST(:muted_ip AS inet[]))" in cagg_session.sql[-1]

    raw_session: Any = CaptureSession()
    await GeoLocationRepository(session=raw_session).get_all_with_event_counts(
        from_timestamp=DAYS_AGO, to_timestamp=NOW, servers=["web1"], muted_networks=SINGLE_MUTED
    )
    assert "JOIN geo_events ge" in raw_session.sql[-1]
    assert "ip_location_hourly_stats" not in raw_session.sql[-1]


async def test_timeline_splits_time_only_single_host_muted_in_one_union_all_statement() -> None:
    time_filter = OnBeforeAfter(field_name="timestamp", on_or_after=DAYS_AGO, on_or_before=NOW)

    split_session: Any = CaptureSession()
    await AccessLogService(session=split_session).count_by_bucket(
        [time_filter, MutedNetworksFilter(SINGLE_MUTED)], granularity="hourly", tz="UTC"
    )
    # plan_for_wide_scan + single UNION ALL scan + reset
    assert len(split_session.sql) == 3, split_session.sql
    assert "UNION ALL" in split_session.sql[1]
    assert "HAVING sum(quarters.total) >" in split_session.sql[1]

    extra_session: Any = CaptureSession()
    await AccessLogService(session=extra_session).count_by_bucket(
        [time_filter, CollectionFilter("method", ["GET"]), MutedNetworksFilter(SINGLE_MUTED)],
        granularity="hourly",
        tz="UTC",
    )
    assert len(extra_session.sql) == 3, extra_session.sql
    assert "UNION ALL" not in extra_session.sql[1]

    subnet_session: Any = CaptureSession()
    await AccessLogService(session=subnet_session).count_by_bucket(
        [time_filter, MutedNetworksFilter(SUBNET_MUTED)], granularity="hourly", tz="UTC"
    )
    assert len(subnet_session.sql) == 3, subnet_session.sql
    assert "UNION ALL" not in subnet_session.sql[1]

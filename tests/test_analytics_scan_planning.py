"""Wide analytics scans ask the planner for parallel workers first.

SQL-order tests over a capturing session. The repository has to issue the
planner settings in the scan's transaction, before the scan.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    LiveStatsRepository,
    SummaryStatsRepository,
)

pytestmark = pytest.mark.anyio

NOW = datetime(2026, 8, 27, 12, tzinfo=UTC)
HOURS_AGO = NOW - timedelta(hours=6)
DAYS_AGO = NOW - timedelta(days=3)
EXCLUDE = AnalyticsFilters(ip_exclude=["10.0.0.1"])


class CaptureSession:
    """AsyncSession double that records SQL and answers with no rows."""

    def __init__(self) -> None:
        self.sql: list[str] = []

    async def execute(self, statement: Any, params: Any = None) -> Any:
        self.sql.append(str(statement))
        return SimpleNamespace(
            one_or_none=lambda: None,
            one=lambda: SimpleNamespace(hits=0, total_bytes=0),
            fetchall=list,
        )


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


async def test_daily_top_urls_runs_candidate_pruning_and_falls_back_when_empty() -> None:
    session: Any = CaptureSession()
    await SummaryStatsRepository(session=session).get_top_urls(
        NOW - timedelta(days=60), NOW, limit=25
    )

    assert len(session.sql) == 3, session.sql
    assert "parallel_setup_cost" in session.sql[0]
    assert "s.hits >= :min_bucket_hits" in session.sql[1]
    assert "candidate_urls" not in session.sql[2]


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

"""refresh_caggs_range must bind timestamps as query args, never interpolate."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest

from geometrikks.server.timescale import refresh_caggs_range, whole_day_window

pytestmark = pytest.mark.anyio

START = datetime(2026, 1, 1, tzinfo=UTC)
END = datetime(2026, 2, 1, tzinfo=UTC)


def make_engine(recorder: list) -> MagicMock:
    """Engine whose raw asyncpg connection records execute(sql, *args) calls."""
    driver = MagicMock()

    async def record_execute(sql, *args):
        recorder.append((sql, args))

    driver.execute = record_execute

    raw = MagicMock()
    raw.driver_connection = driver

    conn = MagicMock()
    conn.get_raw_connection = AsyncMock(return_value=raw)
    conn.__aenter__ = AsyncMock(return_value=conn)
    conn.__aexit__ = AsyncMock(return_value=False)

    engine = MagicMock()
    engine.connect = MagicMock(return_value=conn)
    return engine


async def test_timestamps_are_bound_not_interpolated():
    calls: list = []
    engine = make_engine(calls)

    await refresh_caggs_range(engine, start=START, end=END, caggs=["summary_hourly_stats"])

    assert len(calls) == 1
    sql, args = calls[0]
    assert "$1" in sql and "$2" in sql, "expected asyncpg positional parameters"
    assert START.isoformat() not in sql, "timestamp interpolated into SQL"
    assert args == (START, END)
    assert "summary_hourly_stats" in sql  # identifier stays in SQL, from allowlist


async def test_unknown_cagg_rejected():
    engine = make_engine([])
    with pytest.raises(ValueError, match="Unknown CAGG"):
        await refresh_caggs_range(engine, start=START, end=END, caggs=["evil; DROP TABLE"])


async def test_defaults_to_all_caggs():
    from geometrikks.server.timescale import ALL_CAGGS
    calls: list = []
    engine = make_engine(calls)
    await refresh_caggs_range(engine, start=START, end=END)
    assert len(calls) == len(ALL_CAGGS)


def test_every_cagg_is_registered_everywhere():
    """A new CAGG must be added to all four registries, not just some.

    Missing CAGG_SOURCE_TABLES is the dangerous one: the CAGG is created WITH
    NO DATA, the refresh policy advances the watermark past its empty history,
    and backfill_cagg_gaps never repairs it — so queries silently return a
    fraction of the real counts instead of failing.
    """
    from geometrikks.server.timescale import (
        ALL_CAGGS,
        CAGG_REFRESH_CONFIG,
        CAGG_SOURCE_TABLES,
        HOURLY_CAGGS,
        UNBOUNDED_GROUP_COLUMNS,
    )

    assert set(CAGG_SOURCE_TABLES) == set(ALL_CAGGS)
    assert {c for c, _, _ in CAGG_REFRESH_CONFIG} == set(ALL_CAGGS)
    assert CAGG_SOURCE_TABLES["error_log_facets_daily_stats"] == "error_logs"
    assert "error_log_facets_daily_stats" not in HOURLY_CAGGS
    assert "error_log_facets_daily_stats" not in {view for view, _ in UNBOUNDED_GROUP_COLUMNS}
    assert CAGG_SOURCE_TABLES["error_log_client_facets_daily_stats"] == "error_logs"
    assert "error_log_client_facets_daily_stats" not in HOURLY_CAGGS
    assert "error_log_client_facets_daily_stats" not in {view for view, _ in UNBOUNDED_GROUP_COLUMNS}


async def test_scheduler_job_binds_timestamps(monkeypatch):
    from geometrikks.server import scheduler as sched

    calls: list = []

    async def fake_exec(session_factory, sql, *args):
        calls.append((sql, args))

    monkeypatch.setattr(sched, "_execute_call_outside_transaction", fake_exec)

    await sched.refresh_continuous_aggregate_job(cast("Any", None), "summary_hourly_stats", START, END)
    sql, args = calls[0]
    assert "$1" in sql and args == (START, END)


async def test_scheduler_job_rejects_unknown_cagg(monkeypatch):
    from geometrikks.server import scheduler as sched
    with pytest.raises(ValueError, match="Unknown CAGG"):
        await sched.refresh_continuous_aggregate_job(cast("Any", None), "not_a_cagg")


async def test_cagg_summary_returned_when_only_geo_events_exist():
    """analytics/repositories.py: zero access logs but nonzero geo events
    must still produce a SummaryStats (was: returned None)."""
    from types import SimpleNamespace

    from geometrikks.domain.analytics.repositories import (
        StatsGranularity,
        SummaryStatsRepository,
    )

    row = SimpleNamespace(
        total_log_records=0, total_bytes=0, status_2xx=0, status_3xx=0,
        status_4xx=0, status_5xx=0, timed_requests=0, avg_request_time=0.0, max_request_time=0.0,
        p50_request_time=0.0, p95_request_time=0.0, p99_request_time=0.0,
        total_geo_records=42, unique_ips=7, unique_countries=3, unique_cities=5,
        malformed_requests=0,
    )
    result = MagicMock()
    result.one_or_none.return_value = row
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)

    repo = SummaryStatsRepository(session=session)
    stats = await repo._get_summary_from_cagg(START, END, StatsGranularity.HOURLY)
    assert stats is not None
    assert stats.total_geo_records == 42
    assert stats.total_log_records == 0


async def test_refresh_caggs_range_force_flag_adds_force_argument() -> None:
    from datetime import datetime
    from unittest.mock import AsyncMock, MagicMock

    from geometrikks.server import timescale

    driver = MagicMock()
    driver.execute = AsyncMock()
    raw = MagicMock()
    raw.driver_connection = driver
    conn = MagicMock()
    conn.get_raw_connection = AsyncMock(return_value=raw)
    conn.__aenter__ = AsyncMock(return_value=conn)
    conn.__aexit__ = AsyncMock(return_value=False)
    engine = MagicMock()
    engine.connect = MagicMock(return_value=conn)

    start = datetime(2026, 1, 1, tzinfo=UTC)
    end = datetime(2026, 1, 2, tzinfo=UTC)
    failed = await timescale.refresh_caggs_range(
        engine, start=start, end=end, caggs=["summary_hourly_stats"], force=True
    )
    assert failed == []
    assert driver.execute.await_args is not None
    sql = driver.execute.await_args.args[0]
    assert "force => true" in sql
    assert "summary_hourly_stats" in sql

    driver.execute.reset_mock()
    await timescale.refresh_caggs_range(engine, start=start, end=end, caggs=["summary_hourly_stats"])
    assert driver.execute.await_args is not None
    assert "force" not in driver.execute.await_args.args[0]


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        pytest.param(
            datetime(2026, 1, 5, 12, 34, tzinfo=UTC),
            datetime(2026, 1, 5, 12, 40, tzinfo=UTC),
            (datetime(2026, 1, 5, tzinfo=UTC), datetime(2026, 1, 6, tzinfo=UTC)),
            id="inside-one-day",
        ),
        pytest.param(
            datetime(2026, 1, 5, tzinfo=UTC),
            datetime(2026, 1, 7, tzinfo=UTC),
            (datetime(2026, 1, 5, tzinfo=UTC), datetime(2026, 1, 7, tzinfo=UTC)),
            id="already-whole-days",
        ),
        pytest.param(
            datetime(2026, 1, 5, 1, 30, tzinfo=timezone(timedelta(hours=2))),
            datetime(2026, 1, 5, 1, 45, tzinfo=timezone(timedelta(hours=2))),
            (datetime(2026, 1, 4, tzinfo=UTC), datetime(2026, 1, 5, tzinfo=UTC)),
            id="offset-input-uses-utc-days",
        ),
    ],
)
def test_whole_day_window(start: datetime, end: datetime, expected: tuple[datetime, datetime]) -> None:
    assert whole_day_window(start, end) == expected


async def test_refresh_widens_the_window_to_whole_days() -> None:
    calls: list = []
    await refresh_caggs_range(
        make_engine(calls),
        start=datetime(2026, 1, 5, 12, 34, tzinfo=UTC),
        end=datetime(2026, 1, 5, 12, 40, tzinfo=UTC),
        caggs=["summary_daily_stats"],
    )
    assert calls[0][1] == (
        datetime(2026, 1, 5, tzinfo=UTC),
        datetime(2026, 1, 6, tzinfo=UTC),
    )


NOW = datetime(2026, 1, 7, 15, 20, tzinfo=UTC)


async def test_refresh_never_materializes_the_bucket_still_filling() -> None:
    """A materialized open bucket hides later rows from real-time queries."""
    calls: list = []
    await refresh_caggs_range(
        make_engine(calls),
        start=datetime(2026, 1, 5, 12, tzinfo=UTC),
        end=NOW,
        caggs=["summary_hourly_stats", "summary_daily_stats"],
        now=NOW,
    )
    assert [args for _, args in calls] == [
        (datetime(2026, 1, 5, tzinfo=UTC), datetime(2026, 1, 7, 15, tzinfo=UTC)),
        (datetime(2026, 1, 5, tzinfo=UTC), datetime(2026, 1, 7, tzinfo=UTC)),
    ]


async def test_refresh_skips_a_view_with_no_complete_bucket() -> None:
    """Rows inside today's open bucket are served by real-time aggregation."""
    calls: list = []
    failed = await refresh_caggs_range(
        make_engine(calls),
        start=datetime(2026, 1, 7, 9, tzinfo=UTC),
        end=NOW,
        caggs=["summary_daily_stats"],
        now=NOW,
    )
    assert calls == []
    assert failed == []

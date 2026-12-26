"""Startup adds the host dimension to URL aggregates."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import text
from structlog.testing import capture_logs

from geometrikks.config.settings import get_settings
from geometrikks.domain.analytics.repositories import SummaryStatsRepository
from geometrikks.server.timescale import (
    URL_CAGGS,
    _cagg_columns_need_upgrade,
    _url_caggs_need_upgrade,
    setup_timescaledb,
)
from tests.integration.cagg_support import drop_view, view_columns
from tests.integration.test_top_caggs_pg import B_END, B_START, NOW, _insert_log

pytestmark = pytest.mark.anyio

BUSY_HOUR = (NOW - timedelta(days=2)).replace(minute=0, second=0, microsecond=0)

# The shape PR #180 left behind: latency columns present, no host.
PRE_HOST_URL = """
    CREATE MATERIALIZED VIEW {name}
    WITH (timescaledb.continuous) AS
    SELECT
        time_bucket('{bucket}', timestamp) AS bucket,
        url,
        COUNT(*) AS hits,
        COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits,
        COUNT(request_time) AS timed_hits,
        COALESCE(SUM(bytes_sent), 0) AS total_bytes,
        SUM(request_time) AS total_request_time,
        COUNT(request_time) FILTER (WHERE status_code NOT IN (0, 101)) AS latency_hits,
        SUM(request_time) FILTER (WHERE status_code NOT IN (0, 101)) AS total_latency
    FROM access_logs
    WHERE url IS NOT NULL
    GROUP BY bucket, url
    WITH NO DATA
"""
# Two releases behind: neither host nor the latency columns.
PRE_LATENCY_URL = """
    CREATE MATERIALIZED VIEW {name}
    WITH (timescaledb.continuous) AS
    SELECT
        time_bucket('{bucket}', timestamp) AS bucket,
        url,
        COUNT(*) AS hits,
        COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits,
        COUNT(request_time) AS timed_hits,
        COALESCE(SUM(bytes_sent), 0) AS total_bytes,
        SUM(request_time) AS total_request_time
    FROM access_logs
    WHERE url IS NOT NULL
    GROUP BY bucket, url
    WITH NO DATA
"""
BUCKETS = {"url_hourly_stats": "1 hour", "url_daily_stats": "1 day"}


async def _install(pg_engine, shapes: dict[str, str]) -> None:
    async with pg_engine.begin() as conn:
        for view, shape in shapes.items():
            await drop_view(conn, view)
            await conn.execute(text(shape.format(name=view, bucket=BUCKETS[view])))


async def _seed(pg_session_maker) -> None:
    async with pg_session_maker() as session:
        for host, count in (("app-a.example.com", 3), ("app-b.example.com", 2)):
            for _ in range(count):
                await _insert_log(session, ts=BUSY_HOUR + timedelta(minutes=5), url="/graphql", host=host, rt=0.5)
        await _insert_log(session, ts=BUSY_HOUR + timedelta(minutes=5), url="/ws", host="app-a.example.com", status=101, rt=9000.0)
        await session.commit()


async def test_setup_rebuilds_pre_host_views_and_fills_them(pg_engine, pg_session_maker, clean_tables):
    await _seed(pg_session_maker)
    await _install(pg_engine, {v: PRE_HOST_URL for v in URL_CAGGS})
    assert "host" not in await view_columns(pg_engine, "url_hourly_stats")
    async with pg_engine.connect() as conn:
        assert await _url_caggs_need_upgrade(conn) is True

    with capture_logs() as logs:
        await setup_timescaledb(pg_engine, get_settings().analytics)

    warnings = [log for log in logs if log["log_level"] == "warning"]
    assert [log["views"] for log in warnings if log["event"] == "url_caggs_recreated"] == [URL_CAGGS]
    for view in URL_CAGGS:
        assert {"host", "latency_hits", "total_latency"} <= await view_columns(pg_engine, view)
    async with pg_engine.connect() as conn:
        rows = (await conn.execute(text("""
            SELECT host, hits, latency_hits FROM url_hourly_stats
            WHERE bucket = :b AND url = '/graphql' ORDER BY host
        """), {"b": BUSY_HOUR})).all()
        assert [(r.host, r.hits, r.latency_hits) for r in rows] == [
            ("app-a.example.com", 3, 3), ("app-b.example.com", 2, 2),
        ], "the refresh after the rebuild fills every column, host and latency alike"
        assert await _url_caggs_need_upgrade(conn) is False
        raw_days = get_settings().analytics.raw_retention_days
        assert await _cagg_columns_need_upgrade(conn, raw_retention_days=raw_days) == []
    async with pg_session_maker() as session:
        routed = await SummaryStatsRepository(session=session).get_top_urls(B_START, B_END)
    assert [(r.host, r.url, r.hits, r.timed_hits) for r in routed] == [
        ("app-a.example.com", "/graphql", 3, 3),
        ("app-b.example.com", "/graphql", 2, 2),
        ("app-a.example.com", "/ws", 1, 0),
    ]


async def test_two_releases_behind_is_one_rebuild_not_an_alter(pg_engine, pg_session_maker, clean_tables):
    """A view lacking both host and the latency columns is dropped once; the
    column upgrade must not try to ALTER a view that no longer exists."""
    await _seed(pg_session_maker)
    await _install(pg_engine, {v: PRE_LATENCY_URL for v in URL_CAGGS})

    with capture_logs() as logs:
        await setup_timescaledb(pg_engine, get_settings().analytics)

    assert [log["log_level"] for log in logs if log["event"] == "url_caggs_recreated"] == ["warning"]
    added = [log for log in logs if log["event"] == "cagg_column_added" and log["view"] in URL_CAGGS]
    assert added == [], "the URL pair is rebuilt, never ALTERed"
    for view in URL_CAGGS:
        assert {"host", "latency_hits", "total_latency"} <= await view_columns(pg_engine, view)


async def test_rerun_is_a_no_op(pg_engine, clean_tables):
    with capture_logs() as logs:
        await setup_timescaledb(pg_engine, get_settings().analytics)
    assert "url_caggs_recreated" not in [log["event"] for log in logs]
    async with pg_engine.connect() as conn:
        assert await _url_caggs_need_upgrade(conn) is False

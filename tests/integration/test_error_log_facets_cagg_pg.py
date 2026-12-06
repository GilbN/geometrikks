"""Daily error-log facets continuous aggregate on real TimescaleDB (issue #616)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from sqlalchemy import text

from geometrikks.config.settings import get_settings
from geometrikks.domain.error_logs.schemas import LEVEL_RANK, ErrorLogFacets
from geometrikks.domain.error_logs.services import (
    ErrorLogService,
    _facet_legs,
    _render_facet_query,
)
from geometrikks.server.timescale import backfill_cagg_gaps, refresh_caggs_range
from tests.support import make_error_line

pytestmark = pytest.mark.anyio

PLUS_TWO = timezone(timedelta(hours=2))


def _today_utc() -> datetime:
    """UTC midnight for the current test so runs crossing midnight stay aligned."""
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


async def _raw_facets_oracle(session: Any, start: datetime, end: datetime | None) -> ErrorLogFacets:
    """Direct DISTINCT queries against raw error_logs for stitched-read parity."""
    clauses = ["timestamp >= :start"]
    params: dict[str, datetime] = {"start": start}
    if end is not None:
        clauses.append("timestamp <= :end")
        params["end"] = end
    where = " AND ".join(clauses)

    async def distinct(column: str) -> list[str]:
        rows = await session.execute(
            text(f"SELECT DISTINCT {column} FROM error_logs WHERE {column} IS NOT NULL AND {where} ORDER BY {column}"),
            params,
        )
        return [str(value) for value in rows.scalars()]

    levels = await distinct("level")
    return ErrorLogFacets(
        levels=sorted(levels, key=lambda level: (LEVEL_RANK.get(level, len(LEVEL_RANK)), level)),
        hosts=await distinct("host"),
        servers=await distinct("server"),
        upstreams=await distinct("upstream"),
    )


def _walk_plan_nodes(node: dict[str, Any]) -> list[dict[str, Any]]:
    nodes = [node]
    for child in node.get("Plans", ()):
        nodes.extend(_walk_plan_nodes(child))
    return nodes


async def test_cagg_wiring_indexes_and_policies(pg_engine) -> None:
    async with pg_engine.connect() as conn:
        cagg = (
            await conn.execute(
                text("""
                    SELECT view_name, materialized_only,
                           materialization_hypertable_schema AS mat_schema,
                           materialization_hypertable_name AS mat_table
                    FROM timescaledb_information.continuous_aggregates
                    WHERE view_name = 'error_log_facets_daily_stats'
                """)
            )
        ).one()
        assert cagg.materialized_only is False

        indexes = (
            await conn.execute(
                text("""
                    SELECT idx.relname AS index_name, att.attname AS first_column
                    FROM pg_class mat
                    JOIN pg_namespace mat_ns ON mat_ns.oid = mat.relnamespace
                    JOIN pg_index ind ON ind.indrelid = mat.oid
                    JOIN pg_class idx ON idx.oid = ind.indexrelid
                    JOIN pg_attribute att ON att.attrelid = mat.oid AND att.attnum = ind.indkey[0]
                    WHERE mat_ns.nspname = :schema AND mat.relname = :table
                """),
                {"schema": cagg.mat_schema, "table": cagg.mat_table},
            )
        ).all()
        index_names = {row.index_name for row in indexes}
        first_columns = {row.first_column for row in indexes}
        assert "ix_error_log_facets_daily_stats_bucket" in index_names
        assert not (first_columns & {"level", "host", "server", "upstream"})

        jobs = {
            row.proc_name: row
            for row in (
                await conn.execute(
                    text("""
                        SELECT j.proc_name,
                               (j.config->>'start_offset')::interval AS start_offset,
                               (j.config->>'end_offset')::interval AS end_offset,
                               (j.config->>'drop_after')::interval AS drop_after
                        FROM timescaledb_information.jobs j
                        LEFT JOIN timescaledb_information.continuous_aggregates c
                               ON c.materialization_hypertable_schema = j.hypertable_schema
                              AND c.materialization_hypertable_name = j.hypertable_name
                        WHERE COALESCE(c.view_name, j.hypertable_name) = 'error_log_facets_daily_stats'
                    """)
                )
            ).all()
        }
        assert "policy_refresh_continuous_aggregate" in jobs
        assert jobs["policy_refresh_continuous_aggregate"].start_offset == timedelta(days=3)
        assert jobs["policy_refresh_continuous_aggregate"].end_offset == timedelta(hours=1)
        assert "policy_retention" in jobs
        assert jobs["policy_retention"].drop_after == timedelta(days=get_settings().analytics.raw_retention_days)


async def test_stitched_facets_match_raw_oracle_across_boundaries(
    pg_engine, pg_session_maker, clean_tables, seed_error_lines
) -> None:
    today = _today_utc()
    day_m5 = today - timedelta(days=5)
    day_m4 = today - timedelta(days=4)
    day_m3 = today - timedelta(days=3)
    day_m2 = today - timedelta(days=2)
    day_m1 = today - timedelta(days=1)

    await seed_error_lines(
        # Before head start on day -5: excluded when start is 12:00 UTC.
        make_error_line(
            timestamp=day_m5 + timedelta(hours=6),
            level="emerg",
            host="early.example",
            server="edge-early",
            upstream="http://127.0.0.1:9001",
        ),
        # Inside head partial day on day -5.
        make_error_line(
            timestamp=day_m5 + timedelta(hours=18),
            level="warn",
            host="head.example",
            server="edge-head",
            upstream="http://127.0.0.1:9002",
        ),
        # 23:00 UTC on day -5 (= 01:00 +02:00 on day -4): catches local-midnight snapping bugs.
        make_error_line(
            timestamp=day_m5 + timedelta(hours=23),
            level="notice",
            host="offset-head.example",
            server="edge-offset",
            upstream="http://127.0.0.1:9003",
        ),
        # Exact midnight boundary at start of day -4.
        make_error_line(
            timestamp=day_m4,
            level="alert",
            host="midnight-m4.example",
            server="edge-mid",
            upstream="http://127.0.0.1:9004",
        ),
        # Closed middle day -3 with NULL optional columns: level must still appear, no None in lists.
        make_error_line(
            timestamp=day_m3 + timedelta(hours=10),
            level="crit",
            host=None,
            server=None,
            upstream=None,
        ),
        # Closed middle day -2.
        make_error_line(
            timestamp=day_m2 + timedelta(hours=14),
            level="error",
            host="middle.example",
            server="edge-m2",
            upstream="http://127.0.0.1:9005",
        ),
        # Exact midnight boundary at start of day -1.
        make_error_line(
            timestamp=day_m1,
            level="info",
            host="midnight-m1.example",
            server="edge-m1",
            upstream="http://127.0.0.1:9006",
        ),
        # 1 microsecond after midnight on day -1: excluded when end is exact midnight day -1.
        make_error_line(
            timestamp=day_m1 + timedelta(microseconds=1),
            level="debug",
            host="after-midnight-m1.example",
            server="edge-m1-after",
            upstream="http://127.0.0.1:9007",
        ),
        # Tail on day -1 at 10:00 UTC and 23:00 UTC.
        make_error_line(
            timestamp=day_m1 + timedelta(hours=10),
            level="error",
            host="tail.example",
            server="edge-tail",
            upstream="http://127.0.0.1:9008",
        ),
        make_error_line(
            timestamp=day_m1 + timedelta(hours=23),
            level="warn",
            host="offset-tail.example",
            server="edge-tail-late",
            upstream="http://127.0.0.1:9009",
        ),
        # Unmaterialized live row today and future-stamped row tomorrow.
        make_error_line(
            timestamp=today + timedelta(minutes=15),
            level="error",
            host="today-live.example",
            server="edge-live",
            upstream="http://127.0.0.1:9010",
        ),
        make_error_line(
            timestamp=today + timedelta(days=1, hours=2),
            level="alert",
            host="future.example",
            server="edge-future",
            upstream="http://127.0.0.1:9011",
        ),
    )

    failed = await refresh_caggs_range(
        pg_engine,
        start=day_m5,
        end=today,
        caggs=["error_log_facets_daily_stats"],
    )
    assert failed == []

    windows: list[tuple[datetime, datetime | None]] = [
        # Misaligned multi-day window (head + materialized middle + tail).
        (day_m5 + timedelta(hours=12), day_m1 + timedelta(hours=10)),
        # Exact midnight bounds (CAGG + single-instant tail).
        (day_m4, day_m1),
        # Exact midnight end excluding +1us row.
        (day_m5 + timedelta(hours=12), day_m1),
        # Single instant at UTC midnight.
        (day_m1, day_m1),
        # Sub-day range (single raw leg).
        (day_m5 + timedelta(hours=12), day_m5 + timedelta(hours=20)),
        # 24h range crossing midnight with no complete UTC day.
        (day_m5 + timedelta(hours=12), day_m4 + timedelta(hours=12)),
        # Non-UTC +02:00 bounds crossing UTC midnight (23:00 UTC rows on both ends).
        ((day_m5 + timedelta(hours=22)).astimezone(PLUS_TWO), (day_m1 + timedelta(hours=22)).astimezone(PLUS_TWO)),
        # Open-ended from past mid-day (head + materialized + live today + future).
        (day_m5 + timedelta(hours=12), None),
        # Open-ended from exact midnight (CAGG only, covering materialized + live + future).
        (day_m4, None),
        # Open-ended from mid-day today (head raw + CAGG >= tomorrow for future row).
        (today + timedelta(minutes=10), None),
        # Empty historical range.
        (today - timedelta(days=30), today - timedelta(days=20)),
        # Inverted range returns empty lists without failing.
        (day_m2, day_m4),
    ]

    mismatches: list[tuple[datetime, datetime | None, ErrorLogFacets, ErrorLogFacets]] = []
    async with pg_session_maker() as session:
        service = ErrorLogService(session=session)
        for start, end in windows:
            actual = await service.get_facets(start, end)
            expected = await _raw_facets_oracle(session, start, end)
            if actual != expected:
                mismatches.append((start, end, actual, expected))
    assert mismatches == []


async def test_materialized_cagg_serves_closed_middle_day_without_raw_scan(
    pg_engine, pg_session_maker, clean_tables, seed_error_lines
) -> None:
    today = _today_utc()
    day_decoy = today - timedelta(days=8)
    day_head = today - timedelta(days=6)
    day_mid = today - timedelta(days=5)
    day_tail = today - timedelta(days=4)

    await seed_error_lines(
        make_error_line(timestamp=day_decoy + timedelta(hours=12), host="decoy.example", level="debug"),
        make_error_line(timestamp=day_head + timedelta(hours=18), host="head.example", level="warn"),
        make_error_line(
            timestamp=day_mid + timedelta(hours=12),
            host="mid-cagg.example",
            server="edge-mid",
            upstream="http://127.0.0.1:9100",
            level="crit",
        ),
        make_error_line(timestamp=day_tail + timedelta(hours=6), host="tail.example", level="error"),
    )

    failed = await refresh_caggs_range(
        pg_engine,
        start=day_decoy,
        end=today,
        caggs=["error_log_facets_daily_stats"],
    )
    assert failed == []

    start = day_head + timedelta(hours=12)
    end = day_tail + timedelta(hours=12)

    # Verify the query plan scans a materialization chunk and skips the closed middle day's raw chunk.
    async with pg_session_maker() as session:
        mat_chunks = set(
            (
                await session.execute(
                    text("""
                        SELECT ch.chunk_name
                        FROM timescaledb_information.continuous_aggregates ca
                        JOIN timescaledb_information.chunks ch
                          ON ch.hypertable_schema = ca.materialization_hypertable_schema
                         AND ch.hypertable_name = ca.materialization_hypertable_name
                        WHERE ca.view_name = 'error_log_facets_daily_stats'
                    """)
                )
            ).scalars()
        )
        mid_raw_chunk = (
            await session.execute(
                text("""
                    SELECT chunk_name
                    FROM timescaledb_information.chunks
                    WHERE hypertable_name = 'error_logs'
                      AND range_start <= :ts AND range_end > :ts
                """),
                {"ts": day_mid + timedelta(hours=12)},
            )
        ).scalar_one()

        sql, params = _render_facet_query(_facet_legs(start, end))
        plan_json = (await session.execute(text(f"EXPLAIN (ANALYZE, FORMAT JSON) {sql}"), params)).scalar_one()
        executed_relations = {
            node["Relation Name"]
            for node in _walk_plan_nodes(plan_json[0]["Plan"])
            if "Relation Name" in node and node.get("Actual Loops", 0) > 0
        }
        assert executed_relations & mat_chunks
        assert mid_raw_chunk not in executed_relations

    # Delete the raw row from the closed middle day (outside the 3-day refresh window).
    # Materialized CAGG rows survive until refreshed, proving the middle day is served from the CAGG.
    async with pg_session_maker() as session:
        await session.execute(
            text("DELETE FROM error_logs WHERE timestamp >= :lo AND timestamp < :hi"),
            {"lo": day_mid, "hi": day_mid + timedelta(days=1)},
        )
        await session.commit()

    async with pg_session_maker() as session:
        facets = await ErrorLogService(session=session).get_facets(start, end)
    assert "mid-cagg.example" in facets.hosts
    assert "edge-mid" in facets.servers
    assert "http://127.0.0.1:9100" in facets.upstreams
    assert "crit" in facets.levels
    assert "decoy.example" not in facets.hosts


async def test_backfill_cagg_gaps_recovers_error_log_facets_history(
    pg_engine, pg_session_maker, clean_tables, seed_error_lines
) -> None:
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    old_day = _today_utc() - timedelta(days=10)
    # Two days ago fits [now - 3d, now - 1h] at any UTC hour (see test_cagg_backfill.py).
    recent_ts = now - timedelta(days=2)

    await seed_error_lines(
        make_error_line(
            timestamp=old_day + timedelta(hours=12),
            level="alert",
            host="old-history.example",
            server="edge-old",
            upstream="http://127.0.0.1:9200",
        ),
        make_error_line(timestamp=recent_ts, level="error", host="recent.example"),
    )

    # Simulate a trailing policy refresh that advances the watermark past old_day without materializing it.
    async with pg_engine.connect() as conn:
        raw = await conn.get_raw_connection()
        assert raw.driver_connection is not None
        await raw.driver_connection.execute(
            "CALL refresh_continuous_aggregate('error_log_facets_daily_stats', $1::timestamptz, $2::timestamptz)",
            now - timedelta(days=3),
            now - timedelta(hours=1),
        )

    old_start = old_day - timedelta(days=1)
    old_end = old_day + timedelta(days=2)
    async with pg_session_maker() as session:
        before = await ErrorLogService(session=session).get_facets(old_start, old_end)
    assert "old-history.example" not in before.hosts, "precondition: watermark hole hides unmaterialized history"

    await backfill_cagg_gaps(pg_engine, raw_retention_days=180, hourly_retention_days=60)

    async with pg_session_maker() as session:
        after = await ErrorLogService(session=session).get_facets(old_start, old_end)
    assert after == ErrorLogFacets(
        levels=["alert"],
        hosts=["old-history.example"],
        servers=["edge-old"],
        upstreams=["http://127.0.0.1:9200"],
    )

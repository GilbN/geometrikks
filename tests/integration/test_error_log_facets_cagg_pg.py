"""Daily error-log facets continuous aggregate on real TimescaleDB (issue #616)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from sqlalchemy import text

from geometrikks.config.settings import get_settings
from geometrikks.domain.error_logs.repositories import _facet_legs, _render_facet_query
from geometrikks.domain.error_logs.schemas import LEVEL_RANK, ErrorLogFacets
from geometrikks.domain.error_logs.services import ErrorLogService
from geometrikks.domain.logs.schemas import AsnFacet, CountryFacet
from geometrikks.server.timescale import (
    backfill_cagg_gaps,
    refresh_caggs_range,
    setup_timescaledb,
)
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
    country_rows = (
        await session.execute(
            text(
                f"SELECT country_code, MAX(country_name) AS name FROM error_logs "
                f"WHERE country_code IS NOT NULL AND {where} "
                f"GROUP BY country_code ORDER BY COALESCE(NULLIF(MAX(country_name), ''), country_code), country_code"
            ),
            params,
        )
    ).all()
    asn_rows = (
        await session.execute(
            text(
                f"SELECT autonomous_system_number AS asn, "
                f"NULLIF(MAX(autonomous_system_organization), '') AS organization "
                f"FROM error_logs WHERE autonomous_system_number IS NOT NULL AND {where} "
                f"GROUP BY autonomous_system_number "
                f"ORDER BY NULLIF(MAX(autonomous_system_organization), '') NULLS LAST, autonomous_system_number"
            ),
            params,
        )
    ).all()
    return ErrorLogFacets(
        levels=sorted(levels, key=lambda level: (LEVEL_RANK.get(level, len(LEVEL_RANK)), level)),
        hosts=await distinct("host"),
        server_names=await distinct("server_name"),
        servers=await distinct("server"),
        upstreams=await distinct("upstream"),
        log_formats=await distinct("log_format"),
        contexts=await distinct("context"),
        countries=[CountryFacet(code=row.country_code, name=row.name or row.country_code) for row in country_rows],
        cities=await distinct("city"),
        asns=[AsnFacet(asn=int(row.asn), organization=row.organization) for row in asn_rows],
    )


def _walk_plan_nodes(node: dict[str, Any]) -> list[dict[str, Any]]:
    nodes = [node]
    for child in node.get("Plans", ()):
        nodes.extend(_walk_plan_nodes(child))
    return nodes


async def test_cagg_wiring_indexes_and_policies(pg_engine) -> None:
    expected_views = {
        "error_log_facets_daily_stats": (
            "ix_error_log_facets_daily_stats_bucket",
            {"level", "host", "server_name", "server", "upstream", "log_format", "context"},
        ),
        "error_log_client_facets_daily_stats": (
            "ix_error_log_client_facets_daily_stats_bucket",
            {"country_code", "city", "autonomous_system_number"},
        ),
    }
    async with pg_engine.connect() as conn:
        for view_name, (expected_index, forbidden_first_cols) in expected_views.items():
            cagg = (
                await conn.execute(
                    text("""
                        SELECT view_name, materialized_only,
                               materialization_hypertable_schema AS mat_schema,
                               materialization_hypertable_name AS mat_table
                        FROM timescaledb_information.continuous_aggregates
                        WHERE view_name = :view_name
                    """),
                    {"view_name": view_name},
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
            assert expected_index in index_names
            assert not (first_columns & forbidden_first_cols)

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
                            WHERE COALESCE(c.view_name, j.hypertable_name) = :view_name
                        """),
                        {"view_name": view_name},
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
            log_format="caddy-json",
            context="tls.obtain",
            country_code="NO",
            country_name="Norway",
            city="Oslo",
            autonomous_system_number=64496,
            autonomous_system_organization="Example Net",
        ),
        # 23:00 UTC on day -5 (= 01:00 +02:00 on day -4): catches local-midnight snapping bugs.
        make_error_line(
            timestamp=day_m5 + timedelta(hours=23),
            level="notice",
            host="offset-head.example",
            server="edge-offset",
            upstream="http://127.0.0.1:9003",
            log_format="traefik-json",
            context="router@docker",
            country_code="DE",
            country_name="",
            city=None,
            autonomous_system_number=64497,
            autonomous_system_organization=None,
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
        caggs=["error_log_facets_daily_stats", "error_log_client_facets_daily_stats"],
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
            log_format="caddy-json",
            context="http.log.error",
            country_code="SE",
            country_name="Sweden",
            city="Stockholm",
            autonomous_system_number=64498,
            autonomous_system_organization="Mid Net",
        ),
        make_error_line(timestamp=day_tail + timedelta(hours=6), host="tail.example", level="error"),
    )

    failed = await refresh_caggs_range(
        pg_engine,
        start=day_decoy,
        end=today,
        caggs=["error_log_facets_daily_stats", "error_log_client_facets_daily_stats"],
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
                        WHERE ca.view_name IN (
                            'error_log_facets_daily_stats',
                            'error_log_client_facets_daily_stats'
                        )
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
    assert "caddy-json" in facets.log_formats
    assert "http.log.error" in facets.contexts
    assert CountryFacet(code="SE", name="Sweden") in facets.countries
    assert "Stockholm" in facets.cities
    assert AsnFacet(asn=64498, organization="Mid Net") in facets.asns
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
            server_name="old-block.example",
            server="edge-old",
            upstream="http://127.0.0.1:9200",
            log_format="caddy-json",
            context="tls.handshake",
            country_code="NO",
            country_name="Norway",
            city="Oslo",
            autonomous_system_number=64496,
            autonomous_system_organization="Old Net",
        ),
        make_error_line(timestamp=recent_ts, level="error", host="recent.example"),
    )

    # Simulate a trailing policy refresh that advances the watermark past old_day without materializing it.
    async with pg_engine.connect() as conn:
        raw = await conn.get_raw_connection()
        assert raw.driver_connection is not None
        for view_name in ("error_log_facets_daily_stats", "error_log_client_facets_daily_stats"):
            await raw.driver_connection.execute(
                f"CALL refresh_continuous_aggregate('{view_name}', $1::timestamptz, $2::timestamptz)",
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
        server_names=["old-block.example"],
        servers=["edge-old"],
        upstreams=["http://127.0.0.1:9200"],
        log_formats=["caddy-json"],
        contexts=["tls.handshake"],
        countries=[CountryFacet(code="NO", name="Norway")],
        cities=["Oslo"],
        asns=[AsnFacet(asn=64496, organization="Old Net")],
    )


async def test_backfill_recovers_adjacent_missing_day_and_does_not_loop_on_clientless_lines(
    pg_engine, pg_session_maker, clean_tables, seed_error_lines
) -> None:
    day_m3 = _today_utc() - timedelta(days=3)
    day_m2 = _today_utc() - timedelta(days=2)
    day_m1 = _today_utc() - timedelta(days=1)

    await seed_error_lines(
        make_error_line(
            timestamp=day_m3 + timedelta(hours=12),
            host="adjacent.example",
            client_ip=None,
            country_code=None,
            country_name=None,
            city=None,
            autonomous_system_number=None,
            autonomous_system_organization=None,
        ),
        make_error_line(timestamp=day_m2 + timedelta(hours=12), host="newer.example", client_ip=None),
    )

    # Materialize only day -2 (adjacent to day -3) so the old `raw_min < cagg_min - 1d` check would miss day -3.
    failed = await refresh_caggs_range(
        pg_engine,
        start=day_m2,
        end=day_m1,
        caggs=["error_log_facets_daily_stats", "error_log_client_facets_daily_stats"],
    )
    assert failed == []

    await backfill_cagg_gaps(pg_engine, raw_retention_days=180, hourly_retention_days=60)

    async with pg_session_maker() as session:
        facets = await ErrorLogService(session=session).get_facets(day_m3, day_m1)
    assert "adjacent.example" in facets.hosts

    # Clientless days still materialize a NULL bucket row in error_log_client_facets_daily_stats,
    # so cagg_min matches day_m3 and a second startup does not loop.
    async with pg_engine.connect() as conn:
        mat = (
            await conn.execute(
                text("""
                    SELECT format('%I.%I', materialization_hypertable_schema, materialization_hypertable_name)
                    FROM timescaledb_information.continuous_aggregates
                    WHERE view_name = 'error_log_client_facets_daily_stats'
                """)
            )
        ).scalar_one()
        cagg_min = (await conn.execute(text(f"SELECT MIN(bucket) FROM {mat}"))).scalar_one()
    assert cagg_min == day_m3


async def test_upgrade_rebuilds_pre_log_format_error_log_facets_cagg(
    pg_engine, pg_session_maker, clean_tables, seed_error_lines
) -> None:
    day_m2 = _today_utc() - timedelta(days=2)
    await seed_error_lines(
        make_error_line(
            timestamp=day_m2 + timedelta(hours=12),
            host="upgraded.example",
            server_name="upgraded-block.example",
            log_format="caddy-json",
            context="tls.obtain",
        )
    )

    # Simulate an older dev database whose error_log_facets_daily_stats lacks log_format, context and server_name.
    async with pg_engine.begin() as conn:
        await conn.execute(text("DROP MATERIALIZED VIEW IF EXISTS error_log_facets_daily_stats CASCADE"))
        await conn.execute(text("""
            CREATE MATERIALIZED VIEW error_log_facets_daily_stats
            WITH (timescaledb.continuous, timescaledb.create_group_indexes = false) AS
            SELECT
                time_bucket('1 day', timestamp) AS bucket,
                level,
                host,
                server,
                upstream,
                COUNT(*) AS lines
            FROM error_logs
            GROUP BY bucket, level, host, server, upstream
            WITH NO DATA
        """))

    await setup_timescaledb(pg_engine, get_settings().analytics)

    async with pg_session_maker() as session:
        facets = await ErrorLogService(session=session).get_facets(day_m2, _today_utc())
    assert facets.hosts == ["upgraded.example"]
    assert facets.server_names == ["upgraded-block.example"]
    assert facets.log_formats == ["caddy-json"]
    assert facets.contexts == ["tls.obtain"]

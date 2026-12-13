"""Repository + CAGG-routing tests on real TimescaleDB."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from geometrikks.domain.analytics.repositories import (
    StatsGranularity,
    SummaryStatsRepository,
    get_stats_granularity,
)
from geometrikks.domain.geo.repositories import GeoLocationRepository
from geometrikks.server.timescale import refresh_caggs_range
from tests.seed_support import fake_place

pytestmark = pytest.mark.anyio

# Derived from the wall clock, not hard-coded, so a fixed date would not
# eventually age out of the 180-day raw retention window. Hour-aligned so
# seeds land deterministically in hourly CAGG buckets.
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)

LOCATION_COLUMNS = (
    "geohash", "latitude", "longitude", "country_code", "country_name",
    "state", "state_code", "city", "postal_code", "timezone",
)


async def seed(session_maker, *, days_back: int, per_day: int) -> None:
    """Insert locations + paired access logs/geo events spread over days_back days.

    Plain SQL INSERTs rather than ORM add():
    keeps the fixture independent of the ingestion code under test. geo_events
    and access_logs are id-only bases (no created_at/updated_at columns);
    geo_locations is an audit base and has both.
    """
    async with session_maker() as session:
        location_ids: list[int] = []
        # Oslo, Amsterdam and Frankfurt give the filter tests three countries.
        for place in (fake_place(0), fake_place(2), fake_place(3)):
            result = await session.execute(
                text(
                    "INSERT INTO geo_locations "
                    "(geohash, latitude, longitude, geographic_point, country_code, "
                    " country_name, state, state_code, city, postal_code, timezone, "
                    " last_hit, created_at, updated_at) "
                    "VALUES (:geohash, :latitude, :longitude, "
                    " ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography, "
                    " :country_code, :country_name, :state, :state_code, :city, "
                    " :postal_code, :timezone, now(), now(), now()) "
                    "RETURNING id"
                ),
                {column: getattr(place, column) for column in LOCATION_COLUMNS},
            )
            location_ids.append(result.scalar_one())

        for day in range(days_back):
            ts = NOW - timedelta(days=day, hours=1)
            for i in range(per_day):
                ip_address = f"10.0.{day}.{i}"
                await session.execute(
                    text(
                        "INSERT INTO access_logs (timestamp, ip_address, method, url, "
                        " status_code, bytes_sent, request_time) "
                        "VALUES (:timestamp, :ip_address, 'GET', '/x', :status_code, "
                        " :bytes_sent, :request_time)"
                    ),
                    {
                        "timestamp": ts,
                        "ip_address": ip_address,
                        "status_code": 200,
                        "bytes_sent": 1000,
                        "request_time": 0.01,
                    },
                )
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id) "
                        "VALUES (:timestamp, :ip_address, 'it-test', :location_id)"
                    ),
                    {
                        "timestamp": ts,
                        "ip_address": ip_address,
                        "location_id": location_ids[i % len(location_ids)],
                    },
                )
        await session.commit()


class TestGranularityRouting:
    """Pure routing thresholds (no DB) — belongs here for spec locality."""

    def test_raw_up_to_24h(self):
        assert get_stats_granularity(NOW - timedelta(hours=24), NOW) is StatsGranularity.RAW

    def test_hourly_between_24h_and_30d(self):
        assert get_stats_granularity(NOW - timedelta(days=2), NOW) is StatsGranularity.HOURLY
        assert get_stats_granularity(NOW - timedelta(days=30), NOW) is StatsGranularity.HOURLY

    def test_daily_beyond_30d(self):
        assert get_stats_granularity(NOW - timedelta(days=31), NOW) is StatsGranularity.DAILY


async def test_raw_summary_counts_are_exact(pg_session_maker, clean_tables):
    await seed(pg_session_maker, days_back=1, per_day=10)
    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        stats = await repo.get_summary(NOW - timedelta(hours=23), NOW)
    assert stats is not None
    assert stats.total_log_records == 10
    assert stats.total_geo_records == 10


async def test_cagg_summary_after_refresh(pg_engine, pg_session_maker, clean_tables):
    """>24h range routes to hourly CAGGs; after an explicit range refresh the
    counts must match what was seeded.

    The refresh window deliberately covers every timestamp this module seeds
    (all tests share NOW): TRUNCATE does not clear CAGG materialized data, so
    the refresh is also what wipes any stale buckets from earlier tests.
    """
    await seed(pg_session_maker, days_back=3, per_day=10)

    await refresh_caggs_range(
        pg_engine,
        start=NOW - timedelta(days=4),
        end=NOW + timedelta(hours=1),
    )

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        stats = await repo.get_summary(NOW - timedelta(days=3, hours=2), NOW)
    assert stats is not None
    assert stats.total_log_records == 30
    assert stats.total_geo_records == 30


@pytest.mark.parametrize("days", [1, 7, 31])
async def test_traffic_origins_ranks_countries_across_all_map_points(
    days, pg_engine, pg_session_maker, clean_tables,
):
    end = NOW.replace(hour=0)
    start = end - timedelta(days=days)
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        empty = await repo.get_traffic_origins(start, end)
        assert (empty.events, empty.countries, empty.points, empty.top_countries) == (0, 0, [], [])

        # Norway leads by total, but none of its ten locations rank in the top 16.
        await session.execute(text("""
            WITH locations AS (
                INSERT INTO geo_locations (
                    geohash, longitude, latitude, geographic_point, country_code, country_name, created_at, updated_at
                )
                SELECT 'geo' || i, i, 60, ST_SetSRID(ST_MakePoint(i, 60), 4326)::geography,
                       CASE WHEN i <= 16 THEN (ARRAY['DE','FR','GB','NL'])[1 + i % 4] ELSE 'NO' END,
                       CASE WHEN i <= 16 THEN 'Other' ELSE 'Norway' END, now(), now()
                FROM generate_series(1, 26) AS i
                RETURNING id, longitude
            )
            INSERT INTO geo_events (timestamp, ip_address, server, location_id)
            SELECT :ts, '192.0.2.1', 'it-test', id
            FROM locations CROSS JOIN generate_series(1, 2) AS n
            WHERE n = 1 OR longitude <= 16
        """), {"ts": end - timedelta(hours=2)})
        await session.commit()
    if days > 1:
        await refresh_caggs_range(pg_engine, start=end - timedelta(days=1), end=end)
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        origins = await repo.get_traffic_origins(start, end)
        full_map = await repo.get_all_with_event_counts(start, end)
    assert origins.events == sum(row.event_count for row in full_map) == 42
    assert origins.countries == 5
    assert origins.points == [(row.location.longitude, row.location.latitude) for row in full_map[:16]]
    assert [(code, count) for code, _, count in origins.top_countries] == [
        ("NO", 10), ("DE", 8), ("FR", 8), ("GB", 8),
    ]


async def test_geojson_event_counts_route_raw(pg_session_maker, clean_tables):
    await seed(pg_session_maker, days_back=1, per_day=9)  # 3 locations x 3 events
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        rows = await repo.get_all_with_event_counts(NOW - timedelta(hours=23), NOW)
    assert len(rows) == 3
    assert sum(r.event_count for r in rows) == 9


async def test_geojson_country_filter(pg_session_maker, clean_tables):
    await seed(pg_session_maker, days_back=1, per_day=9)
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        all_rows = await repo.get_all_with_event_counts(NOW - timedelta(hours=23), NOW)
        one_code = all_rows[0].location.country_code
        one_city = all_rows[0].location.city
        assert one_city is not None
        filtered = await repo.get_all_with_event_counts(
            NOW - timedelta(hours=23), NOW, country_codes=[one_code]
        )
        city_filtered = await repo.get_all_with_event_counts(
            NOW - timedelta(hours=23), NOW, cities=[one_city]
        )
    assert filtered and all(r.location.country_code == one_code for r in filtered)
    assert len(filtered) <= len(all_rows)
    assert city_filtered and all(r.location.city == one_city for r in city_filtered)


async def test_geojson_country_filter_cagg_path(pg_engine, pg_session_maker, clean_tables):
    """>24h range routes to the location CAGG; filters must apply there too."""
    await seed(pg_session_maker, days_back=3, per_day=9)
    await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1),
    )
    async with pg_session_maker() as session:
        repo = GeoLocationRepository(session=session)
        all_rows = await repo.get_all_with_event_counts(NOW - timedelta(days=3, hours=2), NOW)
        one_code = all_rows[0].location.country_code
        filtered = await repo.get_all_with_event_counts(
            NOW - timedelta(days=3, hours=2), NOW, country_codes=[one_code]
        )
    assert filtered and all(r.location.country_code == one_code for r in filtered)


async def test_scan_planning_bucketed_resets_overrides(pg_session_maker):
    """Verify Postgres actually restores enable_indexscan and hash_mem_multiplier."""
    from geometrikks.lib.scan_planning import (
        plan_for_wide_scan,
        reset_bucketed_scan_overrides,
    )

    async with pg_session_maker() as session:
        before_idx = (await session.execute(text("SELECT current_setting('enable_indexscan')"))).scalar_one()
        before_hmm = (await session.execute(text("SELECT current_setting('hash_mem_multiplier')"))).scalar_one()

        await plan_for_wide_scan(session, mode="bucketed")
        during_idx = (await session.execute(text("SELECT current_setting('enable_indexscan')"))).scalar_one()
        during_hmm = float(
            (await session.execute(text("SELECT current_setting('hash_mem_multiplier')"))).scalar_one()
        )
        assert during_idx == "off"
        assert during_hmm >= float(before_hmm)

        await reset_bucketed_scan_overrides(session)
        after_reset_idx = (await session.execute(text("SELECT current_setting('enable_indexscan')"))).scalar_one()
        after_reset_hmm = (
            await session.execute(text("SELECT current_setting('hash_mem_multiplier')"))
        ).scalar_one()
        assert after_reset_idx == before_idx
        assert after_reset_hmm == before_hmm

        await plan_for_wide_scan(session, mode="bucketed")
        await plan_for_wide_scan(session)
        after_default_idx = (
            await session.execute(text("SELECT current_setting('enable_indexscan')"))
        ).scalar_one()
        after_default_hmm = (
            await session.execute(text("SELECT current_setting('hash_mem_multiplier')"))
        ).scalar_one()
        assert after_default_idx == before_idx
        assert after_default_hmm == before_hmm

"""Daily chart buckets in the caller's timezone.

A "today" range in a non-UTC browser starts mid-UTC-day; UTC day buckets then
pull in the whole previous UTC day and render an extra bar. With ``tz`` the
daily buckets are local days assembled from hourly source data.

Uses Etc/GMT-2 (fixed UTC+2, POSIX sign is inverted) for the wall-clock tests
so expectations don't shift with DST, plus a fixed July date for the Postgres
abbreviation zones (CET, MET, EET, WET) that diverge from Python in summer.
"""
from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text

from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    LiveStatsRepository,
    StatsGranularity,
    SummaryStatsRepository,
)
from geometrikks.domain.geo.repositories import StatsGranularity as GeoStatsGranularity
from geometrikks.domain.geo.schemas import GeoEventFilters
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.server.timescale import refresh_caggs_range

pytestmark = pytest.mark.anyio

TZ = "Etc/GMT-2"

# Wall-clock derived, hour-aligned (see test_repositories_pg.py for why).
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)

# Base UTC day two days ago. Local (UTC+2) midnight of the *next* local day
# falls at BASE+22h; the window mimics "today" selected shortly after noon.
BASE = (NOW - timedelta(days=2)).replace(hour=0)
LOCAL_MIDNIGHT = BASE + timedelta(hours=22)
WINDOW_END = BASE + timedelta(days=1, hours=12)

# Event instants: e1 belongs to the earlier local day; e2/e3 to the local day
# starting at LOCAL_MIDNIGHT. In UTC days, e1+e2 share BASE and e3 is alone.
E1 = BASE + timedelta(hours=21)
E2 = BASE + timedelta(hours=23)
E3 = BASE + timedelta(days=1, hours=10)


async def _insert_log(session, *, ts, rt=0.01, ip="10.0.0.1"):
    # access_logs is an id-only base: no created_at/updated_at columns.
    await session.execute(text(
        "INSERT INTO access_logs (timestamp, ip_address, method, url, "
        "status_code, bytes_sent, request_time) "
        "VALUES (:ts, :ip, 'GET', '/x', 200, 100, :rt)"
    ), {"ts": ts, "ip": ip, "rt": rt})


async def _seed_access_logs(session_maker) -> None:
    async with session_maker() as session:
        await _insert_log(session, ts=E1)
        await _insert_log(session, ts=E2, rt=0.01)
        await _insert_log(session, ts=E3, rt=0.03)
        await session.commit()


async def _seed_geo_events(session_maker) -> None:
    async with session_maker() as session:
        result = await session.execute(
            text(
                "INSERT INTO geo_locations "
                "(geohash, latitude, longitude, geographic_point, country_code, "
                " country_name, city, last_hit, created_at, updated_at) "
                "VALUES ('gltz1', 59.91, 10.75, "
                " ST_SetSRID(ST_MakePoint(10.75, 59.91), 4326)::geography, "
                " 'NO', 'Norway', 'Oslo', now(), now(), now()) RETURNING id"
            )
        )
        loc = result.scalar_one()
        for ts, ip in ((E1, "1.1.1.1"), (E2, "1.1.1.1"), (E3, "2.2.2.2")):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id) "
                    "VALUES (:ts, :ip, 'web1', :loc)"
                ),
                {"ts": ts, "ip": ip, "loc": loc},
            )
        await session.commit()


async def _refresh(pg_engine) -> None:
    await refresh_caggs_range(
        pg_engine, start=BASE - timedelta(days=1), end=NOW + timedelta(hours=1)
    )


class TestSummaryTimeSeries:
    async def test_daily_buckets_are_local_days(self, pg_engine, pg_session_maker, clean_tables):
        await _seed_access_logs(pg_session_maker)
        await _refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await SummaryStatsRepository(session=session).get_time_series(
                LOCAL_MIDNIGHT, WINDOW_END, granularity=StatsGranularity.DAILY, tz=TZ
            )
        assert [(r.bucket, r.total_requests) for r in rows] == [(LOCAL_MIDNIGHT, 2)]
        row = rows[0]
        assert row.total_bytes == 200
        # Weighted mean of the two in-window hourly buckets (0.01 and 0.03).
        assert row.avg_request_time == pytest.approx(0.02, rel=0.01)
        assert row.p50_request_time is not None
        assert 0.005 < row.p50_request_time < 0.035

    async def test_daily_buckets_stay_utc_without_tz(self, pg_engine, pg_session_maker, clean_tables):
        """The pre-existing UTC behavior is unchanged when no tz is sent."""
        await _seed_access_logs(pg_session_maker)
        await _refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await SummaryStatsRepository(session=session).get_time_series(
                LOCAL_MIDNIGHT, WINDOW_END, granularity=StatsGranularity.DAILY
            )
        assert [(r.bucket, r.total_requests) for r in rows] == [
            (BASE, 2),
            (BASE + timedelta(days=1), 1),
        ]


class TestFilteredLiveTimeSeries:
    async def test_daily_buckets_are_local_days(self, pg_session_maker, clean_tables):
        await _seed_access_logs(pg_session_maker)
        async with pg_session_maker() as session:
            rows = await LiveStatsRepository(session=session).get_time_series(
                LOCAL_MIDNIGHT,
                WINDOW_END,
                bucket_interval="1 day",
                filters=AnalyticsFilters(ip_addresses=["10.0.0.1"]),
                tz=TZ,
            )
        assert [(r.bucket, r.total_requests) for r in rows] == [(LOCAL_MIDNIGHT, 2)]

    async def test_daily_buckets_follow_a_quarter_hour_offset(self, pg_session_maker, clean_tables):
        """Kathmandu (UTC+05:45) midnight falls at 18:15 UTC, mid-hour."""
        local_midnight = BASE + timedelta(hours=18, minutes=15)
        async with pg_session_maker() as session:
            await _insert_log(session, ts=local_midnight - timedelta(minutes=5))
            await _insert_log(session, ts=local_midnight + timedelta(minutes=5))
            await _insert_log(session, ts=local_midnight + timedelta(minutes=6))
            await session.commit()
        async with pg_session_maker() as session:
            rows = await LiveStatsRepository(session=session).get_time_series(
                BASE,
                BASE + timedelta(days=1),
                bucket_interval="1 day",
                filters=AnalyticsFilters(ip_addresses=["10.0.0.1"]),
                tz="Asia/Kathmandu",
            )
        assert [(r.bucket, r.total_requests) for r in rows] == [
            (local_midnight - timedelta(days=1), 1),
            (local_midnight, 2),
        ]


class TestAnalyticsGeoTimeSeries:
    async def test_daily_buckets_are_local_days(self, pg_engine, pg_session_maker, clean_tables):
        await _seed_geo_events(pg_session_maker)
        await _refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await SummaryStatsRepository(session=session).get_geo_time_series(
                LOCAL_MIDNIGHT, WINDOW_END, granularity=StatsGranularity.DAILY, tz=TZ
            )
        assert [(r["bucket"], r["total_events"], r["unique_ips"]) for r in rows] == [
            (LOCAL_MIDNIGHT, 2, 2)
        ]


class TestGeoTimeSeries:
    async def test_unfiltered_daily_buckets_are_local_days(self, pg_engine, pg_session_maker, clean_tables):
        await _seed_geo_events(pg_session_maker)
        await _refresh(pg_engine)
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                LOCAL_MIDNIGHT, WINDOW_END, GeoStatsGranularity.DAILY, GeoEventFilters(), tz=TZ
            )
        assert [
            (p.timestamp, p.total_events, p.unique_ips, p.unique_countries, p.unique_cities)
            for p in points
        ] == [(LOCAL_MIDNIGHT, 2, 2, 1, 1)]

    async def test_filtered_daily_buckets_are_local_days(self, pg_engine, pg_session_maker, clean_tables):
        """Country-filtered daily buckets ride the hourly stitched CAGGs."""
        await _seed_geo_events(pg_session_maker)
        await _refresh(pg_engine)
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                LOCAL_MIDNIGHT,
                WINDOW_END,
                GeoStatsGranularity.DAILY,
                GeoEventFilters(country_codes=["NO"]),
                tz=TZ,
            )
        assert [(p.timestamp, p.total_events, p.unique_ips) for p in points] == [
            (LOCAL_MIDNIGHT, 2, 2)
        ]


SUMMER_ABBREVIATION_ZONES = [
    ("CET", 22),
    ("MET", 22),
    ("EET", 21),
    ("WET", 23),
]
# Fixed summer date: wall-clock NOW is winter half the year, when fixed-offset
# Postgres abbreviations match Python's ZoneInfo offsets.
SUMMER_DATE = date(2026, 7, 1)
SUMMER_CAGGS = [
    "summary_hourly_stats",
    "geo_summary_hourly_stats",
    "ip_location_hourly_stats",
]


@pytest.mark.parametrize(("zone_name", "utc_hour"), SUMMER_ABBREVIATION_ZONES)
async def test_summer_dst_abbreviation_zones_match_python(
    pg_engine, pg_session_maker, clean_tables, zone_name: str, utc_hour: int
) -> None:
    """CET, MET, EET and WET follow summer DST across every daily bucket query."""
    zone = ZoneInfo(zone_name)
    expected_bucket = datetime.combine(date(2026, 7, 2), time(), zone).astimezone(UTC)
    # One row before summer midnight (previous local day) and one after (July 2).
    # Without mapping, the fixed-offset boundary sits an hour later, so hourly-CAGG
    # queries snap window_start back to the prior fixed-offset day and pull in
    # `before`, while raw/live/stitched queries shift `after` into the prior day.
    before = datetime(SUMMER_DATE.year, SUMMER_DATE.month, SUMMER_DATE.day, utc_hour - 1, 30, tzinfo=UTC)
    after = datetime(SUMMER_DATE.year, SUMMER_DATE.month, SUMMER_DATE.day, utc_hour, 30, tzinfo=UTC)
    # Window > 24h and <= 30d so GeoEventService routes to hourly CAGGs instead of raw.
    window_start = expected_bucket
    window_end = expected_bucket + timedelta(days=2)

    async with pg_session_maker() as session:
        await _insert_log(session, ts=before)
        await _insert_log(session, ts=after)
        result = await session.execute(
            text(
                "INSERT INTO geo_locations "
                "(geohash, latitude, longitude, geographic_point, country_code, "
                " country_name, city, last_hit, created_at, updated_at) "
                "VALUES ('gltz2', 59.91, 10.75, "
                " ST_SetSRID(ST_MakePoint(10.75, 59.91), 4326)::geography, "
                " 'NO', 'Norway', 'Oslo', now(), now(), now()) RETURNING id"
            )
        )
        loc = result.scalar_one()
        for ts in (before, after):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id) "
                    "VALUES (:ts, '1.1.1.1', 'web1', :loc)"
                ),
                {"ts": ts, "loc": loc},
            )
        await session.commit()

    failed = await refresh_caggs_range(
        pg_engine,
        start=before - timedelta(hours=2),
        end=window_end,
        caggs=SUMMER_CAGGS,
        now=window_end + timedelta(days=2),
    )
    assert failed == []

    async with pg_session_maker() as session:
        summary_rows = await SummaryStatsRepository(session=session).get_time_series(
            window_start, window_end, granularity=StatsGranularity.DAILY, tz=zone_name
        )
        summary_geo_rows = await SummaryStatsRepository(session=session).get_geo_time_series(
            window_start, window_end, granularity=StatsGranularity.DAILY, tz=zone_name
        )
        live_rows = await LiveStatsRepository(session=session).get_time_series(
            window_start,
            window_end,
            bucket_interval="1 day",
            filters=AnalyticsFilters(ip_addresses=["10.0.0.1"]),
            tz=zone_name,
        )
        geo_service = GeoEventService(session=session)
        geo_unfiltered = await geo_service.get_time_series(
            window_start, window_end, GeoStatsGranularity.DAILY, GeoEventFilters(), tz=zone_name
        )
        geo_stitched = await geo_service.get_time_series(
            window_start,
            window_end,
            GeoStatsGranularity.DAILY,
            GeoEventFilters(country_codes=["NO"]),
            tz=zone_name,
        )
        geo_raw = await geo_service.get_time_series(
            window_start,
            window_end,
            GeoStatsGranularity.DAILY,
            GeoEventFilters(servers=["web1"]),
            tz=zone_name,
        )

    assert [(r.bucket, r.total_requests) for r in summary_rows] == [(expected_bucket, 1)]
    assert [(r["bucket"], r["total_events"]) for r in summary_geo_rows] == [(expected_bucket, 1)]
    assert [(r.bucket, r.total_requests) for r in live_rows] == [(expected_bucket, 1)]
    assert [(p.timestamp, p.total_events) for p in geo_unfiltered] == [(expected_bucket, 1)]
    assert [(p.timestamp, p.total_events) for p in geo_stitched] == [(expected_bucket, 1)]
    assert [(p.timestamp, p.total_events) for p in geo_raw] == [(expected_bucket, 1)]

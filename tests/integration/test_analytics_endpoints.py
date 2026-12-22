"""Repo-level tests for the analytics top-lists (and later time-series) endpoints.

Tests go through the repositories rather than HTTP so they stay independent
of auth wiring.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import structlog
from litestar.testing import AsyncTestClient
from sqlalchemy import text

from geometrikks.domain.analytics.repositories import (
    AnalyticsFilters,
    LiveStatsRepository,
    SummaryStatsRepository,
    _stitch_params,
    get_stats_granularity,
)
from geometrikks.server.core import create_app

pytestmark = pytest.mark.anyio

# Wall-clock derived, hour-aligned (see test_repositories_pg.py for why).
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


# access_logs is an id-only base: no created_at/updated_at columns.
_INSERT_LOG_SQL = text(
    "INSERT INTO access_logs (timestamp, ip_address, method, url, "
    "status_code, bytes_sent, request_time, user_agent, country_code, country_name, city, "
    "autonomous_system_number, autonomous_system_organization, host) "
    "VALUES (:ts, :ip, 'GET', :url, :status, :bytes, :rt, :ua, :country, :country_name, :city, "
    ":asn, :asn_org, :host)"
)


def _log_params(
    *, ts, url, user_agent, status=200, bytes_sent=100, rt=0.01,
    ip="10.0.0.1", country=None, country_name=None, city=None, asn=None, asn_org=None, host=None
):
    return {
        "ts": ts, "url": url, "status": status, "bytes": bytes_sent, "rt": rt, "ua": user_agent,
        "ip": ip, "country": country, "country_name": country_name, "city": city, "asn": asn,
        "asn_org": asn_org, "host": host,
    }


async def _insert_log(session, **kwargs):
    await session.execute(_INSERT_LOG_SQL, _log_params(**kwargs))


async def _insert_logs(session, rows):
    await session.execute(_INSERT_LOG_SQL, [_log_params(**row) for row in rows])


async def test_top_urls_ordering_and_math(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(5):
            await _insert_log(session, ts=ts, url="/busy", user_agent="bot/1.0", bytes_sent=200)
        await _insert_log(session, ts=ts, url="/busy", user_agent="bot/1.0", status=500, bytes_sent=200)
        for _ in range(2):
            await _insert_log(session, ts=ts, url="/quiet", user_agent="curl/8.0")
        await session.commit()

    async with pg_session_maker() as session:
        rows = await LiveStatsRepository(session=session).get_top_urls(
            NOW - timedelta(hours=2), NOW, limit=10
        )

    assert [r.url for r in rows] == ["/busy", "/quiet"]
    busy = rows[0]
    assert busy.hits == 6
    assert busy.error_hits == 1
    assert busy.total_bytes == 6 * 200
    assert busy.avg_request_time is not None
    assert 0.005 < busy.avg_request_time < 0.02


async def test_top_user_agents_ordering(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(3):
            await _insert_log(session, ts=ts, url="/a", user_agent="bot/1.0")
        await _insert_log(session, ts=ts, url="/a", user_agent="curl/8.0")
        await session.commit()

    async with pg_session_maker() as session:
        rows = await LiveStatsRepository(session=session).get_top_user_agents(
            NOW - timedelta(hours=2), NOW, limit=10
        )

    assert [(r.user_agent, r.hits) for r in rows] == [("bot/1.0", 3), ("curl/8.0", 1)]


async def test_top_lists_respect_limit_and_window(pg_session_maker, clean_tables):
    inside = NOW - timedelta(hours=1)
    outside = NOW - timedelta(hours=30)
    async with pg_session_maker() as session:
        for i in range(3):
            await _insert_log(session, ts=inside, url=f"/u{i}", user_agent=f"ua{i}")
        await _insert_log(session, ts=outside, url="/old", user_agent="old-ua")
        await session.commit()

    async with pg_session_maker() as session:
        repo = LiveStatsRepository(session=session)
        urls = await repo.get_top_urls(NOW - timedelta(hours=2), NOW, limit=2)
        agents = await repo.get_top_user_agents(NOW - timedelta(hours=2), NOW, limit=10)

    assert len(urls) == 2
    assert all(r.url != "/old" for r in urls)
    assert all(r.user_agent != "old-ua" for r in agents)


async def test_time_series_methods_survive_sub_24h_ranges(pg_session_maker, clean_tables):
    """Regression: RAW granularity used to build nonexistent summary_raw_stats /
    geo_summary_raw_stats table names. Sub-24h ranges must clamp to hourly."""
    from geometrikks.domain.analytics.repositories import SummaryStatsRepository

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        series = await repo.get_time_series(NOW - timedelta(hours=2), NOW)
        geo_series = await repo.get_geo_time_series(NOW - timedelta(hours=2), NOW)

    assert isinstance(series, list)
    assert isinstance(geo_series, list)


async def test_get_time_series_granularity_override(pg_session_maker, clean_tables):
    """Explicit granularity overrides auto-routing: same data, different bucket
    counts (issue #14 - user-selectable chart granularity)."""
    from geometrikks.domain.analytics.repositories import (
        StatsGranularity,
        SummaryStatsRepository,
    )

    # Midnight of yesterday: guaranteed in the past regardless of wall-clock hour,
    # and both inserts stay within the same calendar day.
    base_day = (NOW - timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    ts1 = base_day + timedelta(hours=2)
    ts2 = base_day + timedelta(hours=4)

    async with pg_session_maker() as session:
        await _insert_log(session, ts=ts1, url="/a", user_agent="ua")
        await _insert_log(session, ts=ts2, url="/b", user_agent="ua")
        await session.commit()

    query_start = base_day
    query_end = base_day + timedelta(days=2)

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        daily_rows = await repo.get_time_series(query_start, query_end, granularity=StatsGranularity.DAILY)
        hourly_rows = await repo.get_time_series(query_start, query_end, granularity=StatsGranularity.HOURLY)

    assert len(daily_rows) == 1
    assert daily_rows[0].bucket == base_day
    assert daily_rows[0].total_requests == 2

    assert len(hourly_rows) == 2
    assert {r.bucket for r in hourly_rows} == {ts1, ts2}


async def test_time_series_total_bytes_is_int(pg_session_maker, clean_tables):
    """SUM(bigint) returns numeric/Decimal; the repo must coerce to int so
    JSON serialization emits a number, not a string (issue #14 bandwidth cap)."""
    from geometrikks.domain.analytics.repositories import SummaryStatsRepository

    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=ts, url="/big", user_agent="x", bytes_sent=5_000_000_000)
        await session.commit()

    async with pg_session_maker() as session:
        rows = await SummaryStatsRepository(session=session).get_time_series(
            NOW - timedelta(days=2), NOW  # > 24h so it hits the hourly CAGG path
        )
        summary = await SummaryStatsRepository(session=session).get_summary(
            NOW - timedelta(days=2), NOW
        )

    assert rows, "expected at least one bucket (real-time aggregation)"
    assert all(type(r.total_bytes) is int for r in rows)
    assert summary is not None
    assert type(summary.total_bytes) is int


async def test_cagg_summary_counts_are_ints(pg_session_maker, clean_tables):
    """Uncast CAGG sums come back as Decimal. The API then sends them as JSON
    strings, and subtracting a Decimal error rate from a float 0.0 raises."""
    async with pg_session_maker() as session:
        await _insert_log(session, ts=NOW - timedelta(hours=1), url="/x", user_agent="x", status=404)
        await session.commit()

    async with pg_session_maker() as session:
        summary = await SummaryStatsRepository(session=session).get_summary(NOW - timedelta(days=2), NOW)

    assert summary is not None
    counts = {
        "total_log_records": summary.total_log_records,
        "status_2xx": summary.status_2xx,
        "status_3xx": summary.status_3xx,
        "status_4xx": summary.status_4xx,
        "status_5xx": summary.status_5xx,
        "total_geo_records": summary.total_geo_records,
    }
    assert {name: type(value) for name, value in counts.items()} == {name: int for name in counts}
    assert type(summary.error_rate) is float
    assert summary.error_rate == 1.0


async def test_top_ips_ordering_and_math(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(3):
            await _insert_log(session, ts=ts, url="/a", user_agent="x",
                              ip="1.1.1.1", country="NO", city="Oslo", bytes_sent=100)
        await _insert_log(session, ts=ts, url="/a", user_agent="x",
                          ip="1.1.1.1", country="NO", city="Oslo", status=500)
        await _insert_log(session, ts=ts, url="/b", user_agent="x",
                          ip="2.2.2.2", country="SE", city="Umea")
        await session.commit()

    async with pg_session_maker() as session:
        rows = (await LiveStatsRepository(session=session).get_top_ips(
            NOW - timedelta(hours=2), NOW, limit=10
        )).rows

    assert [r.ip_address for r in rows] == ["1.1.1.1", "2.2.2.2"]
    top = rows[0]
    assert (top.hits, top.error_hits, top.country_code, top.city) == (4, 1, "NO", "Oslo")
    assert type(top.total_bytes) is int


async def test_top_countries_and_cities(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for ip in ("1.1.1.1", "1.1.1.2"):
            await _insert_log(session, ts=ts, url="/a", user_agent="x",
                              ip=ip, country="NO", country_name="Norway", city="Oslo")
        await _insert_log(session, ts=ts, url="/b", user_agent="x",
                          ip="2.2.2.2", country="SE", country_name="Sweden", city="Umea")
        await _insert_log(session, ts=ts, url="/c", user_agent="x", ip="3.3.3.3")  # no geo
        await session.commit()

    async with pg_session_maker() as session:
        repo = LiveStatsRepository(session=session)
        countries = await repo.get_top_countries(NOW - timedelta(hours=2), NOW, limit=10)
        cities = await repo.get_top_cities(NOW - timedelta(hours=2), NOW, limit=10)

    assert [(c.country_code, c.hits, c.unique_ips) for c in countries] == [
        ("NO", 2, 2), ("SE", 1, 1)
    ]
    assert countries[0].country_name == "Norway"
    assert [(c.city, c.hits) for c in cities] == [("Oslo", 2), ("Umea", 1)]


async def test_filtered_time_series_and_top_urls(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(3):
            await _insert_log(session, ts=ts, url="/no", user_agent="x",
                              ip="1.1.1.1", country="NO", city="Oslo")
        await _insert_log(session, ts=ts, url="/se", user_agent="x",
                          ip="2.2.2.2", country="SE", city="Umea")
        await session.commit()

    f_country = AnalyticsFilters(country_codes=["NO"])
    f_ip = AnalyticsFilters(ip_addresses=["2.2.2.2"])

    async with pg_session_maker() as session:
        repo = LiveStatsRepository(session=session)
        rows = await repo.get_time_series(
            NOW - timedelta(hours=2), NOW, bucket_interval="1 hour", filters=f_country
        )
        urls = await repo.get_top_urls(NOW - timedelta(hours=2), NOW, limit=10, filters=f_ip)

    assert sum(r.total_requests for r in rows) == 3
    assert [u.url for u in urls] == ["/se"]


async def test_top_ips_honors_ip_exclude(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(3):
            await _insert_log(session, ts=ts, url="/a", user_agent="bot/1.0", ip="10.0.0.1")
        await _insert_log(session, ts=ts, url="/a", user_agent="bot/1.0", ip="10.0.0.2")
        await session.commit()

    async with pg_session_maker() as session:
        rows = (await LiveStatsRepository(session=session).get_top_ips(
            NOW - timedelta(hours=2), NOW, limit=10,
            filters=AnalyticsFilters(ip_exclude=["10.0.0.1"]),
        )).rows

    assert [(str(r.ip_address), r.hits) for r in rows] == [("10.0.0.2", 1)]


async def test_time_series_totals_drop_by_excluded_ip(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(4):
            await _insert_log(session, ts=ts, url="/a", user_agent="bot/1.0", ip="10.0.0.1")
        await _insert_log(session, ts=ts, url="/a", user_agent="bot/1.0", ip="10.0.0.2")
        await session.commit()

    async with pg_session_maker() as session:
        repo = LiveStatsRepository(session=session)
        unfiltered = await repo.get_time_series(
            NOW - timedelta(hours=2), NOW, bucket_interval="1 hour",
            filters=AnalyticsFilters(),
        )
        filtered = await repo.get_time_series(
            NOW - timedelta(hours=2), NOW, bucket_interval="1 hour",
            filters=AnalyticsFilters(ip_exclude=["10.0.0.1"]),
        )

    assert sum(r.total_requests for r in unfiltered) == 5
    assert sum(r.total_requests for r in filtered) == 1


async def _insert_asn_log(session, *, ts, asn, asn_org, bytes_sent=100):
    await session.execute(text(
        "INSERT INTO access_logs (timestamp, ip_address, method, url, "
        "status_code, bytes_sent, request_time, autonomous_system_number, "
        "autonomous_system_organization) "
        "VALUES (:ts, '10.0.0.1', 'GET', '/', 200, :bytes, 0.01, :asn, :org)"
    ), {"ts": ts, "bytes": bytes_sent, "asn": asn, "org": asn_org})


async def test_top_asns_ordering_and_org(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(3):
            await _insert_asn_log(session, ts=ts, asn=24940, asn_org="Hetzner Online GmbH", bytes_sent=200)
        await _insert_asn_log(session, ts=ts, asn=2119, asn_org="Telenor Norge AS")
        # NULL-ASN rows must not appear in the grouping.
        await _insert_log(session, ts=ts, url="/x", user_agent="curl/8.0")
        await session.commit()

    async with pg_session_maker() as session:
        rows = await LiveStatsRepository(session=session).get_top_asns(
            NOW - timedelta(hours=2), NOW
        )

    assert [(r.asn, r.organization, r.hits, r.total_bytes) for r in rows] == [
        (24940, "Hetzner Online GmbH", 3, 600),
        (2119, "Telenor Norge AS", 1, 100),
    ]


async def test_apply_asn_mapping_fills_only_null_rows(pg_engine, pg_session_maker, clean_tables):
    from geometrikks.cli import _apply_asn_mapping

    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        # Two NULL-ASN rows for 10.0.0.1, one already-stamped row that must
        # not be overwritten, and one NULL row whose IP is not in the mapping.
        await _insert_log(session, ts=ts, url="/a", user_agent="x")
        await _insert_log(session, ts=ts, url="/b", user_agent="x")
        await _insert_asn_log(session, ts=ts, asn=999, asn_org="Stamped Org")
        await _insert_log(session, ts=ts, url="/c", user_agent="x", ip="10.9.9.9")
        await session.commit()

    updated = await _apply_asn_mapping(pg_engine, [
        {"ip": "10.0.0.1", "asn": 24940, "org": "Hetzner Online GmbH"},
    ])
    assert updated == 2

    async with pg_session_maker() as session:
        rows = (await session.execute(text(
            "SELECT host(ip_address), autonomous_system_number, autonomous_system_organization "
            "FROM access_logs ORDER BY url"
        ))).all()

    by_row = {(r[0], r[1], r[2]) for r in rows}
    assert ("10.0.0.1", 24940, "Hetzner Online GmbH") in by_row
    assert ("10.0.0.1", 999, "Stamped Org") in by_row
    assert ("10.9.9.9", None, None) in by_row

async def test_request_totals_count_unenriched_rows(pg_session_maker, clean_tables):
    """The /top-asns denominator must include NULL-ASN rows.

    Regression: the Traffic origin card divided by the ASN category sum, so
    an install whose history predates enrichment read as "100% hosting".
    """
    from geometrikks.domain.analytics.repositories import SummaryStatsRepository

    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        await _insert_asn_log(session, ts=ts, asn=24940, asn_org="Hetzner Online GmbH", bytes_sent=200)
        for _ in range(3):  # pre-feature history: no ASN data
            await _insert_log(session, ts=ts, url="/old", user_agent="x", bytes_sent=100)
        await session.commit()

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        asn_rows = await repo.get_top_asns(NOW - timedelta(hours=2), NOW)
        total_requests, total_bytes = await repo.get_request_totals(
            NOW - timedelta(hours=2), NOW
        )

    assert sum(r.hits for r in asn_rows) == 1, "ASN queries only see tagged rows"
    assert total_requests == 4, "totals must include the unenriched rows"
    assert total_bytes == 500


async def test_request_totals_match_asn_window_on_misaligned_ranges(
    pg_engine, pg_session_maker, clean_tables
):
    """Totals and ASN hits must cover the same window above 24h.

    Regression: the totals came from get_summary, whose CAGG read floors the
    start bucket and includes the whole end bucket, while get_top_asns is
    stitched to the exact range. On a 12:30 -> 12:30 window the totals
    carried traffic from outside it, which the UI showed as unenriched.
    """
    from geometrikks.domain.analytics.repositories import SummaryStatsRepository
    from geometrikks.server.timescale import refresh_caggs_range

    start = NOW - timedelta(hours=48) + timedelta(minutes=30)
    end = NOW - timedelta(minutes=30)
    async with pg_session_maker() as session:
        # Same hourly bucket as `start`, but before it: must not count.
        await _insert_asn_log(session, ts=start - timedelta(minutes=10), asn=1, asn_org="Outside")
        # Same hourly bucket as `end`, but after it: must not count.
        await _insert_asn_log(session, ts=end + timedelta(minutes=10), asn=1, asn_org="Outside")
        # Inside the window: one in the partial head bucket, one in a whole bucket.
        await _insert_asn_log(session, ts=start + timedelta(minutes=5), asn=2, asn_org="Inside")
        await _insert_asn_log(session, ts=NOW - timedelta(hours=24), asn=2, asn_org="Inside")
        await session.commit()
    await refresh_caggs_range(
        pg_engine,
        start=NOW - timedelta(hours=50),
        end=NOW + timedelta(hours=1),
        caggs=["summary_hourly_stats", "asn_hourly_stats"],
    )

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        asn_rows = await repo.get_top_asns(start, end)
        total_requests, _ = await repo.get_request_totals(start, end)

    assert sum(r.hits for r in asn_rows) == 2
    assert total_requests == 2, "totals must not include the bucket slop outside the window"


async def test_iter_null_asn_ips_pages_without_gaps_or_repeats(pg_engine, pg_session_maker, clean_tables):
    """Keyset pagination must cover every distinct NULL-ASN IP exactly once."""
    from geometrikks.cli import _iter_null_asn_ips

    ts = NOW - timedelta(hours=1)
    ips = [f"10.0.0.{i}" for i in range(1, 8)]
    async with pg_session_maker() as session:
        for ip in ips:
            for _ in range(2):  # duplicates must collapse
                await _insert_log(session, ts=ts, url="/a", user_agent="x", ip=ip)
        # A stamped row's IP must not appear: it needs no backfill.
        await _insert_asn_log(session, ts=ts, asn=24940, asn_org="Hetzner Online GmbH")
        await session.commit()

    pages = [page async for page in _iter_null_asn_ips(pg_engine, chunk_size=3)]

    assert len(pages) > 1, "chunk_size=3 over 7 IPs must paginate"
    seen = [ip for page in pages for ip in page]
    assert sorted(seen) == sorted(ips)
    assert len(seen) == len(set(seen))


async def test_summary_without_timed_rows_reports_none(pg_session_maker, clean_tables):
    from datetime import datetime, timedelta

    from geometrikks.domain.analytics.repositories import LiveStatsRepository

    now = datetime.now(UTC)
    async with pg_session_maker() as session:
        for _ in range(3):
            await session.execute(text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent, request_time) "
                "VALUES (:ts, '10.0.0.1', 'GET', '/x', 200, 100, NULL)"
            ), {"ts": now - timedelta(minutes=5)})
        await session.commit()
        stats = await LiveStatsRepository(session).get_summary(now - timedelta(hours=1), now)
    assert stats is not None
    assert stats.total_log_records == 3
    assert stats.timed_requests == 0
    assert stats.avg_request_time is None
    assert stats.max_request_time is None
    assert stats.p95_request_time is None


async def test_summary_mixed_rows_average_only_the_timed_ones(pg_session_maker, clean_tables):
    from datetime import datetime, timedelta

    from geometrikks.domain.analytics.repositories import LiveStatsRepository

    now = datetime.now(UTC)
    async with pg_session_maker() as session:
        for rt in (0.2, 0.4, None, None):
            await session.execute(text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent, request_time) "
                "VALUES (:ts, '10.0.0.1', 'GET', '/x', 200, 100, :rt)"
            ), {"ts": now - timedelta(minutes=5), "rt": rt})
        await session.commit()
        stats = await LiveStatsRepository(session).get_summary(now - timedelta(hours=1), now)
        urls = await LiveStatsRepository(session).get_top_urls(now - timedelta(hours=1), now)
    assert stats is not None
    assert stats.timed_requests == 2
    assert stats.avg_request_time == pytest.approx(0.3)
    assert urls[0].hits == 4
    assert urls[0].timed_hits == 2
    assert urls[0].avg_request_time == pytest.approx(0.3)


async def test_cagg_time_series_carries_timed_requests(pg_engine, pg_session_maker, clean_tables):
    from datetime import datetime, timedelta

    from geometrikks.domain.analytics.repositories import (
        StatsGranularity,
        SummaryStatsRepository,
    )
    from geometrikks.server.timescale import refresh_caggs_range

    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    ts = now - timedelta(hours=2)
    async with pg_session_maker() as session:
        for rt in (0.1, None):
            await session.execute(text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent, request_time) "
                "VALUES (:ts, '10.0.0.1', 'GET', '/x', 200, 100, :rt)"
            ), {"ts": ts, "rt": rt})
        await session.commit()
    await refresh_caggs_range(pg_engine, start=now - timedelta(days=1), end=now + timedelta(hours=1), caggs=["summary_hourly_stats"])
    async with pg_session_maker() as session:
        rows = await SummaryStatsRepository(session).get_time_series(
            now - timedelta(days=1), now, granularity=StatsGranularity.HOURLY
        )
    row = next(r for r in rows if r.bucket == ts)
    assert row.total_requests == 2
    assert row.timed_requests == 1
    assert row.avg_request_time == pytest.approx(0.1)


async def test_filtered_time_series_rolls_quarter_hours_into_the_hour(pg_session_maker, clean_tables):
    hour = NOW - timedelta(hours=2)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=hour + timedelta(minutes=5), url="/a", user_agent="ua", rt=0.01)
        await _insert_log(
            session, ts=hour + timedelta(minutes=40), url="/a", user_agent="ua", status=404, bytes_sent=300, rt=0.03
        )
        await _insert_log(session, ts=hour + timedelta(minutes=50), url="/ws", user_agent="ua", status=101, rt=5.0)
        await _insert_log(
            session, ts=hour + timedelta(minutes=20), url="/a", user_agent="ua", status=500, rt=9.0, ip="10.0.0.2"
        )
        await session.commit()
    async with pg_session_maker() as session:
        rows = await LiveStatsRepository(session=session).get_time_series(
            NOW - timedelta(hours=6),
            NOW,
            bucket_interval="1 hour",
            filters=AnalyticsFilters(ip_exclude=["10.0.0.2"]),
        )
    assert [r.bucket for r in rows] == [hour]
    row = rows[0]
    assert (row.total_requests, row.total_bytes) == (3, 500)
    assert (row.status_2xx, row.status_4xx, row.status_5xx) == (1, 1, 0)
    assert row.timed_requests == 2
    assert row.avg_request_time == pytest.approx(0.02)
    assert row.max_request_time == pytest.approx(0.03)
    assert row.p50_request_time is not None
    assert 0.009 < row.p50_request_time < 0.031


async def test_filtered_time_series_without_timed_rows_has_no_latency(pg_session_maker, clean_tables):
    hour = NOW - timedelta(hours=2)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=hour + timedelta(minutes=5), url="/a", user_agent="ua", rt=None)
        await _insert_log(session, ts=hour + timedelta(minutes=35), url="/ws", user_agent="ua", status=101, rt=5.0)
        await session.commit()
    async with pg_session_maker() as session:
        rows = await LiveStatsRepository(session=session).get_time_series(
            NOW - timedelta(hours=6),
            NOW,
            bucket_interval="1 hour",
            filters=AnalyticsFilters(ip_exclude=["10.0.0.2"]),
        )
    row = rows[0]
    assert (row.total_requests, row.timed_requests) == (2, 0)
    assert (row.avg_request_time, row.max_request_time) == (None, None)
    assert (row.p50_request_time, row.p95_request_time, row.p99_request_time) == (None, None, None)

async def _planner_settings(session) -> tuple[str, int]:
    row = (await session.execute(text(
        "SELECT current_setting('parallel_setup_cost'), pg_size_bytes(current_setting('work_mem'))"
    ))).one()
    return row[0], row[1]


async def test_raw_scan_zeroes_parallel_costs_for_its_transaction_only(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        before = await _planner_settings(session)
        await session.commit()
        await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=1), NOW)
        during = await _planner_settings(session)
        await session.commit()
        after = await _planner_settings(session)
    assert during[0] == "0"
    assert during[1] >= 64 * 1024 * 1024
    assert after == before


async def test_raw_scan_keeps_a_larger_work_mem(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await session.execute(text("SET LOCAL work_mem = '256MB'"))
        await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=1), NOW)
        _, work_mem = await _planner_settings(session)
    assert work_mem == 256 * 1024 * 1024


async def _workers_per_scan(session) -> int:
    return (await session.execute(text("SELECT current_setting('max_parallel_workers_per_gather')::int"))).scalar_one()


async def test_raw_scan_takes_a_quarter_of_the_worker_pool(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await session.execute(text("SET LOCAL max_parallel_workers_per_gather = 64"))
        pool = (await session.execute(text("SELECT current_setting('max_parallel_workers')::int"))).scalar_one()
        await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=1), NOW)
        workers = await _workers_per_scan(session)
    assert workers == max(1, pool // 4)


async def test_raw_scan_keeps_parallel_queries_off_when_disabled(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await session.execute(text("SET LOCAL max_parallel_workers_per_gather = 0"))
        await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=1), NOW)
        workers = await _workers_per_scan(session)
    assert workers == 0


async def test_raw_scan_replans_on_every_run(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=1), NOW)
        mode = (await session.execute(text("SELECT current_setting('plan_cache_mode')"))).scalar_one()
    assert mode == "force_custom_plan"


async def _seed_asn_traffic(session_maker) -> None:
    ts = NOW - timedelta(hours=1)
    async with session_maker() as session:
        for _ in range(3):
            await _insert_log(session, ts=ts, url="/cf", user_agent="x", ip="1.1.1.1",
                              country="NO", city="Oslo", asn=13335)
        await _insert_log(session, ts=ts, url="/g", user_agent="x", ip="8.8.8.8",
                          country="SE", city="Umea", asn=15169)
        # No ASN data, so an exclude keeps it and an include drops it.
        await _insert_log(session, ts=ts, url="/none", user_agent="x", ip="9.9.9.9",
                          country="DK", city="Aarhus")
        await session.commit()


@pytest.mark.parametrize("days", [7, 60], ids=["hourly", "daily"])
async def test_per_ip_lists_filter_by_asn_past_a_day(pg_session_maker, clean_tables, days):
    # Above 24h these lists read log_ip_*_stats, which has no ASN column.
    await _seed_asn_traffic(pg_session_maker)
    start = NOW - timedelta(days=days)
    include = AnalyticsFilters(asns=[13335])
    exclude = AnalyticsFilters(asns_exclude=[13335])
    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        ips_in = (await repo.get_top_ips(start, NOW, limit=10, filters=include)).rows
        ips_out = (await repo.get_top_ips(start, NOW, limit=10, filters=exclude)).rows
        countries = await repo.get_top_countries(start, NOW, limit=10, filters=exclude)
        cities = await repo.get_top_cities(start, NOW, limit=10, filters=include)

    assert [(r.ip_address, r.hits) for r in ips_in] == [("1.1.1.1", 3)]
    assert sorted(r.ip_address for r in ips_out) == ["8.8.8.8", "9.9.9.9"]
    assert sorted(c.country_code for c in countries) == ["DK", "SE"]
    assert [(c.city, c.hits) for c in cities] == [("Oslo", 3)]


async def test_filtered_time_series_and_top_lists_by_asn(pg_session_maker, clean_tables):
    await _seed_asn_traffic(pg_session_maker)
    start = NOW - timedelta(hours=2)
    async with pg_session_maker() as session:
        repo = LiveStatsRepository(session=session)
        series = await repo.get_time_series(
            start, NOW, bucket_interval="1 hour", filters=AnalyticsFilters(asns_exclude=[13335])
        )
        urls = await repo.get_top_urls(start, NOW, limit=10, filters=AnalyticsFilters(asns=[15169]))
        asns = await repo.get_top_asns(start, NOW, filters=AnalyticsFilters(asns_exclude=[15169]))

    assert sum(r.total_requests for r in series) == 2
    assert [u.url for u in urls] == ["/g"]
    assert [(r.asn, r.hits) for r in asns] == [(13335, 3)]


async def test_raw_top_ips_carry_each_ip_asn(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        for _ in range(2):
            await _insert_log(session, ts=ts, url="/a", user_agent="x", ip="1.1.1.1",
                              asn=13335, asn_org="Cloudflare, Inc.")
        await _insert_log(session, ts=ts, url="/a", user_agent="x", ip="9.9.9.9")
        await session.commit()

    async with pg_session_maker() as session:
        rows = (
            await LiveStatsRepository(session=session).get_top_ips(NOW - timedelta(hours=2), NOW, limit=10)
        ).rows

    assert [(r.ip_address, r.asn, r.as_organization) for r in rows] == [
        ("1.1.1.1", 13335, "Cloudflare, Inc."), ("9.9.9.9", None, None),
    ]


@pytest.mark.parametrize("days", [7, 60], ids=["hourly", "daily"])
async def test_aggregated_top_ips_take_each_ip_asn_from_geo_events(pg_session_maker, clean_tables, days):
    # log_ip_*_stats has no ASN column, so the ASN comes from ip_location_*_stats.
    # Only whole buckets count, so the events sit days back. The access log
    # carries no organization, which shows the geo rollup answered.
    from tests.integration.test_geo_logs_asn_pg import _insert_event, _one_location

    ts = NOW - timedelta(days=2)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=ts, url="/a", user_agent="x", ip="1.1.1.1", asn=13335)
        await _insert_log(session, ts=ts, url="/a", user_agent="x", ip="9.9.9.9")
        loc = await _one_location(session)
        await _insert_event(session, ts=ts, ip="1.1.1.1", location_id=loc, asn=13335, org="Cloudflare, Inc.")
        await _insert_event(session, ts=ts, ip="9.9.9.9", location_id=loc)
        await session.commit()

    async with pg_session_maker() as session:
        rows = (await SummaryStatsRepository(session=session).get_top_ips(
            NOW - timedelta(days=days), NOW, limit=10
        )).rows

    assert sorted((r.ip_address, r.asn, r.as_organization) for r in rows) == [
        ("1.1.1.1", 13335, "Cloudflare, Inc."), ("9.9.9.9", None, None),
    ]


async def test_aggregated_top_ips_fall_back_to_access_logs_for_ips_without_geo_events(
    pg_session_maker, clean_tables
):
    # The parser skips the geo event when GeoIP has no location, yet still
    # stamps the ASN on the access log.
    ts = NOW - timedelta(hours=1)
    async with pg_session_maker() as session:
        await _insert_log(session, ts=ts, url="/a", user_agent="x", ip="1.1.1.1",
                          asn=13335, asn_org="Cloudflare, Inc.")
        await session.commit()

    async with pg_session_maker() as session:
        rows = (await SummaryStatsRepository(session=session).get_top_ips(
            NOW - timedelta(days=7), NOW, limit=10
        )).rows

    assert [(r.ip_address, r.asn, r.as_organization) for r in rows] == [("1.1.1.1", 13335, "Cloudflare, Inc.")]


async def test_aggregated_top_ips_ignore_asns_seen_after_the_window(pg_session_maker, clean_tables):
    from tests.integration.test_geo_logs_asn_pg import _insert_event, _one_location

    end = NOW - timedelta(hours=2) + timedelta(minutes=30)
    async with pg_session_maker() as session:
        loc = await _one_location(session)
        await _insert_log(session, ts=end - timedelta(minutes=20), url="/a", user_agent="x",
                          ip="1.1.1.1", asn=100, asn_org="Before")
        await _insert_event(session, ts=end - timedelta(minutes=20), ip="1.1.1.1", location_id=loc,
                            asn=100, org="Before")
        # Same hourly bucket as `end`, but after it.
        await _insert_event(session, ts=end + timedelta(minutes=10), ip="1.1.1.1", location_id=loc,
                            asn=200, org="After")
        await session.commit()

    async with pg_session_maker() as session:
        rows = (await SummaryStatsRepository(session=session).get_top_ips(
            end - timedelta(days=7), end, limit=10
        )).rows

    assert [(r.ip_address, r.asn, r.as_organization) for r in rows] == [("1.1.1.1", 100, "Before")]


async def test_aggregated_top_ips_take_the_newest_bucket_with_an_asn(pg_engine, pg_session_maker, clean_tables):
    from geometrikks.server.timescale import refresh_caggs_range
    from tests.integration.test_geo_logs_asn_pg import _insert_event, _one_location

    async with pg_session_maker() as session:
        loc = await _one_location(session)
        await _insert_log(session, ts=NOW - timedelta(days=5), url="/a", user_agent="x", ip="2001:db8::1")
        await _insert_event(session, ts=NOW - timedelta(days=5), ip="2001:db8::1", location_id=loc,
                            asn=100, org="Older")
        await _insert_event(session, ts=NOW - timedelta(days=2), ip="2001:db8::1", location_id=loc,
                            asn=200, org="Newer")
        # A later bucket without ASN data must not hide the newer one.
        await _insert_event(session, ts=NOW - timedelta(hours=30), ip="2001:db8::1", location_id=loc)
        await session.commit()
    failed = await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=365), end=NOW, caggs=["ip_location_daily_stats"]
    )
    assert failed == []

    async with pg_session_maker() as session:
        rows = (await SummaryStatsRepository(session=session).get_top_ips(
            NOW - timedelta(days=60), NOW, limit=10
        )).rows

    assert [(r.ip_address, r.asn, r.as_organization) for r in rows] == [("2001:db8::1", 200, "Newer")]


# (host, ip, country, city, asn, user_agent, hits)
HOST_SEED = [
    ("a.example", "1.1.1.1", "NO", "Oslo", 64501, "ua-a", 3),
    ("a.example:8443", "2.2.2.2", "SE", "Stockholm", 64502, "ua-a8443", 2),
    ("b.example", "3.3.3.3", "DK", "Copenhagen", 64503, "ua-b", 4),
    (None, "4.4.4.4", "FI", "Helsinki", 64504, "ua-none", 5),
]


async def _seed_host_traffic(session_maker) -> None:
    ts = NOW - timedelta(hours=1)
    async with session_maker() as session:
        for host, ip, country, city, asn, user_agent, hits in HOST_SEED:
            for _ in range(hits):
                await _insert_log(
                    session, ts=ts, url="/", user_agent=user_agent, ip=ip, country=country, city=city,
                    asn=asn, host=host,
                )
        await session.commit()


@pytest.mark.parametrize("hours", [24, 7 * 24], ids=["24h", "7d"])
async def test_host_filter_on_repositories_at_24h_and_7d(pg_session_maker, clean_tables, hours):
    # Above 24h the per-IP lists would read log_ip_*_stats, which has no host column.
    await _seed_host_traffic(pg_session_maker)
    start = NOW - timedelta(hours=hours)
    filters = AnalyticsFilters(hosts=["a.example"])
    async with pg_session_maker() as session:
        summary = SummaryStatsRepository(session=session)
        series = await LiveStatsRepository(session=session).get_time_series(
            start, NOW, bucket_interval="1 hour", filters=filters
        )
        ips = (await summary.get_top_ips(start, NOW, limit=10, filters=filters)).rows
        countries = await summary.get_top_countries(start, NOW, limit=10, filters=filters)
        urls = await summary.get_top_urls(start, NOW, limit=10, filters=filters)

    assert sum(r.total_requests for r in series) == 3
    assert [(r.ip_address, r.hits) for r in ips] == [("1.1.1.1", 3)]
    assert [(r.country_code, r.hits) for r in countries] == [("NO", 3)]
    assert [(r.host, r.url, r.hits) for r in urls] == [("a.example", "/", 3)]


async def test_top_urls_groups_paths_across_two_hosts(pg_session_maker, clean_tables):
    ts = NOW - timedelta(hours=1)
    rows = [
        {"url": "/login", "host": host} for host in ("a.example", "a.example:8443") for _ in range(50)
    ]
    rows += [{"url": f"/p{i}", "host": "a.example"} for i in range(10) for _ in range(60)]
    rows += [{"url": "/login?next=a", "host": "a.example"} for _ in range(5)]
    rows += [{"url": "/login?next=b", "host": "a.example:8443"} for _ in range(5)]
    async with pg_session_maker() as session:
        await _insert_logs(session, [{**row, "ts": ts, "user_agent": "x"} for row in rows])
        await session.commit()

    start = NOW - timedelta(days=7)
    both = AnalyticsFilters(hosts=["a.example", "a.example:8443"])
    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        top = await repo.get_top_urls(start, NOW, limit=1, filters=both)
        everything = await repo.get_top_urls(start, NOW, limit=20, filters=both)
        one_host = await repo.get_top_urls(start, NOW, limit=20, filters=AnalyticsFilters(hosts=["a.example"]))
        repeated = await repo.get_top_urls(
            start, NOW, limit=20, filters=AnalyticsFilters(hosts=["a.example", "a.example"])
        )

    assert [(r.url, r.hits, r.host) for r in top] == [("/login", 100, None)]
    assert len(everything) == 13
    assert {r.host for r in everything} == {None}
    assert ("/p0", 60) in [(r.url, r.hits) for r in everything]
    assert [(r.url, r.hits) for r in everything if r.url.startswith("/login?")] == [
        ("/login?next=a", 5),
        ("/login?next=b", 5),
    ]
    assert {r.host for r in one_host} == {"a.example"}
    assert ("/login", 50) in [(r.url, r.hits) for r in one_host]
    assert [(r.host, r.url, r.hits) for r in repeated] == [(r.host, r.url, r.hits) for r in one_host]


# Two days back lands in whole hourly buckets the rollup leg of a 7 d window reads.
ROLLUP_TS = NOW - timedelta(days=2)


async def test_top_ips_reports_distinct_ips_after_filters(pg_engine, pg_session_maker, clean_tables):
    from geometrikks.server.timescale import refresh_caggs_range

    async with pg_session_maker() as session:
        for ts in (NOW - timedelta(hours=1), ROLLUP_TS):
            for i in range(7):
                await _insert_log(session, ts=ts, url="/", user_agent="x", ip=f"10.0.1.{i}", host="a.example")
            for i in range(3):
                await _insert_log(session, ts=ts, url="/", user_agent="x", ip=f"10.0.2.{i}", host="b.example")
        await session.commit()
    failed = await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=3), end=NOW, caggs=["log_ip_hourly_stats"]
    )
    assert failed == []

    day = NOW - timedelta(hours=24)
    week = NOW - timedelta(days=7)
    filters = AnalyticsFilters(hosts=["a.example"])
    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        filtered_day = await repo.get_top_ips(day, NOW, limit=2, filters=filters)
        filtered_week = await repo.get_top_ips(week, NOW, limit=2, filters=filters)
        unfiltered_day = await repo.get_top_ips(day, NOW, limit=2)
        unfiltered_week = await repo.get_top_ips(week, NOW, limit=2)
        # Whole hourly buckets from end to end, so the raw head and tail legs read nothing.
        rollup_only = await repo.get_top_ips(week, NOW - timedelta(days=1), limit=2)

    assert len(filtered_day.rows) == 2
    assert filtered_day.distinct_ips == 7
    assert filtered_week.distinct_ips == 7
    assert unfiltered_day.distinct_ips == 10
    assert unfiltered_week.distinct_ips == 10
    assert rollup_only.distinct_ips == 10


async def test_top_ips_reports_no_distinct_ips_for_an_empty_range(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        raw = await repo.get_top_ips(NOW - timedelta(hours=24), NOW)
        stitched = await repo.get_top_ips(NOW - timedelta(days=7), NOW)

    assert (raw.rows, raw.distinct_ips) == ([], 0)
    assert (stitched.rows, stitched.distinct_ips) == ([], 0)


async def test_top_countries_error_hits_raw_and_rollup(pg_engine, pg_session_maker, clean_tables):
    from geometrikks.server.timescale import refresh_caggs_range

    async with pg_session_maker() as session:
        for ts in (NOW - timedelta(hours=1), ROLLUP_TS):
            for status in (200, 404, 503):
                await _insert_log(session, ts=ts, url="/", user_agent="x", status=status, country="NO")
        await session.commit()
    failed = await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=3), end=NOW, caggs=["log_ip_hourly_stats"]
    )
    assert failed == []

    async with pg_session_maker() as session:
        repo = SummaryStatsRepository(session=session)
        raw = await repo.get_top_countries(NOW - timedelta(hours=24), NOW)
        rollup = await repo.get_top_countries(NOW - timedelta(days=7), NOW - timedelta(days=1))

    assert [(r.country_code, r.hits, r.error_hits) for r in raw] == [("NO", 3, 2)]
    assert [(r.country_code, r.hits, r.error_hits) for r in rollup] == [("NO", 3, 2)]


# (host, url, status, bytes_sent, request_time); 101 is left out of the latency figures.
URL_SEAM_ROWS = [
    ("a.example", "/a", 200, 100, 0.010),
    ("a.example", "/a", 404, 50, 0.020),
    ("a.example", "/shared", 503, 300, 0.500),
    ("a.example", "/shared", 101, 10, 30.0),
    ("b.example", "/shared", 200, 120, 0.030),
    ("b.example", "/b", 404, 70, 0.040),
    (None, "/shared", 200, 80, 0.050),
    (None, "/none", 101, 5, 60.0),
]

URL_SEAM_FILTERS = {
    "include": AnalyticsFilters(hosts=["a.example"]),
    "exclude": AnalyticsFilters(hosts_exclude=["a.example"]),
    "merged": AnalyticsFilters(hosts=["a.example", "b.example"]),
    "include_and_exclude": AnalyticsFilters(hosts=["a.example", "b.example"], hosts_exclude=["b.example"]),
}


def _url_figures(rows):
    return [(r.host, r.url, r.hits, r.timed_hits, r.error_hits, r.total_bytes) for r in rows]


@pytest.mark.parametrize(
    ("days", "cagg"), [(3, "url_hourly_stats"), (40, "url_daily_stats")], ids=["hourly", "daily"]
)
async def test_top_urls_host_only_filter_reads_the_rollup(pg_engine, pg_session_maker, clean_tables, days, cagg):
    from geometrikks.server.timescale import refresh_caggs_range

    # Off the hour at both ends, so the raw head and tail legs both read rows.
    start = NOW - timedelta(days=days) + timedelta(minutes=20)
    end = NOW - timedelta(minutes=40)
    head_ts = start + timedelta(minutes=10)
    middle_ts = NOW - timedelta(days=days / 2)
    tail_ts = end - timedelta(minutes=10)
    timestamps = [head_ts, middle_ts, middle_ts, tail_ts, start - timedelta(minutes=10), end + timedelta(minutes=5)]
    async with pg_session_maker() as session:
        await _insert_logs(session, [
            {
                "ts": ts, "url": url, "user_agent": "x", "host": host, "status": status,
                "bytes_sent": bytes_sent, "rt": request_time, "country": "NO" if host == "a.example" else "SE",
            }
            for ts in timestamps
            for host, url, status, bytes_sent, request_time in URL_SEAM_ROWS
        ])
        await session.commit()
    failed = await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=days + 1), end=NOW, caggs=[cagg])
    assert failed == []

    async with pg_session_maker() as session:
        live = LiveStatsRepository(session=session)
        expected = {
            name: await live.get_top_urls(start, end, limit=50, filters=filters)
            for name, filters in URL_SEAM_FILTERS.items()
        }
    assert {(r.host, r.url): r.hits for r in expected["include"]} == {("a.example", "/a"): 8, ("a.example", "/shared"): 8}
    assert {r.host for r in expected["exclude"]} == {"b.example", None}
    assert {r.host for r in expected["merged"]} == {None}
    assert {r.host for r in expected["include_and_exclude"]} == {None}

    bounds = _stitch_params(start, end, get_stats_granularity(start, end))
    async with pg_session_maker() as session:
        await session.execute(
            text("DELETE FROM access_logs WHERE timestamp >= :a_start AND timestamp < :a_end"),
            {"a_start": bounds["a_start"], "a_end": bounds["a_end"]},
        )
        await session.commit()

    async with pg_session_maker() as session:
        summary = SummaryStatsRepository(session=session)
        for name, filters in URL_SEAM_FILTERS.items():
            rows = await summary.get_top_urls(start, end, limit=50, filters=filters)
            assert _url_figures(rows) == _url_figures(expected[name]), name
            for row, expected_row in zip(rows, expected[name], strict=True):
                assert row.avg_request_time == pytest.approx(expected_row.avg_request_time, abs=1e-6), name
        raw_only = await summary.get_top_urls(
            start, end, limit=50, filters=AnalyticsFilters(hosts=["a.example"], country_codes=["NO"])
        )

    assert {(r.host, r.url): r.hits for r in raw_only} == {("a.example", "/a"): 4, ("a.example", "/shared"): 4}


@pytest.fixture()
def _reset_structlog_after_app():
    """Undo the StructlogPlugin's global configuration (see test_app_factory)."""
    from geometrikks.server.logging import ensure_default_configuration

    yield
    structlog.reset_defaults()
    ensure_default_configuration()


async def test_distinct_ips_over_http_count_across_the_rollup_seam(
    migrated_database_url, pg_engine, pg_session_maker, clean_tables, _reset_structlog_after_app
):
    from geometrikks.server.timescale import refresh_caggs_range
    from tests.integration.test_drop_snapshot_pg import build_settings

    # Off the hour at both ends: the rollup answers [a_start, a_end) and raw
    # rows answer the partial hours before and after it.
    start = NOW - timedelta(days=3) + timedelta(minutes=20)
    end = NOW - timedelta(minutes=40)
    a_start = NOW - timedelta(days=3) + timedelta(hours=1)
    a_end = NOW - timedelta(hours=1)
    seed = [
        ("1.0.0.1", start + timedelta(minutes=10)),
        ("1.0.0.1", NOW - timedelta(days=2)),
        ("1.0.0.1", NOW - timedelta(days=2)),
        ("2.0.0.2", end - timedelta(minutes=10)),
        ("3.0.0.3", NOW - timedelta(days=1)),
        ("9.9.9.9", start - timedelta(minutes=10)),
        ("9.9.9.9", end + timedelta(minutes=5)),
    ]
    async with pg_session_maker() as session:
        await _insert_logs(session, [{"ts": ts, "url": "/", "user_agent": "x", "ip": ip} for ip, ts in seed])
        await session.commit()
    failed = await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=4), end=NOW, caggs=["log_ip_hourly_stats"]
    )
    assert failed == []
    # With the raw rows behind the rollup gone, only the rollup can still count them.
    async with pg_session_maker() as session:
        await session.execute(
            text("DELETE FROM access_logs WHERE timestamp >= :a_start AND timestamp < :a_end"),
            {"a_start": a_start, "a_end": a_end},
        )
        await session.commit()

    params = {"startDate": start.isoformat(), "endDate": end.isoformat(), "limit": 1}
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        response = await client.get("/api/v1/analytics/top-ips", params=params)

    assert response.status_code == 200
    body = response.json()
    assert [(i["ipAddress"], i["hits"]) for i in body["items"]] == [("1.0.0.1", 3)]
    assert body["distinctIps"] == 3


@pytest.mark.parametrize("window", ["24h", "7d"])
async def test_host_in_over_http(
    migrated_database_url, pg_session_maker, clean_tables, _reset_structlog_after_app, window
):
    # Imported here: test_drop_snapshot_pg imports this module at load time.
    from tests.integration.test_drop_snapshot_pg import build_settings

    await _seed_host_traffic(pg_session_maker)
    params = {"hostIn": ["a.example", "a.example:8443"], "window": window}
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        responses = {
            name: await client.get(f"/api/v1/analytics/{name}", params=params)
            for name in ("time-series", "top-ips", "top-countries", "top-urls")
        }

    assert {name: r.status_code for name, r in responses.items()} == dict.fromkeys(responses, 200)
    assert sum(p["totalRequests"] for p in responses["time-series"].json()["data"]) == 5
    assert {i["ipAddress"]: i["hits"] for i in responses["top-ips"].json()["items"]} == {"1.1.1.1": 3, "2.2.2.2": 2}
    assert responses["top-ips"].json()["distinctIps"] == 2
    assert {i["countryCode"]: i["errorHits"] for i in responses["top-countries"].json()["items"]} == {"NO": 0, "SE": 0}
    assert {i["countryCode"]: i["hits"] for i in responses["top-countries"].json()["items"]} == {"NO": 3, "SE": 2}
    assert [(i["host"], i["url"], i["hits"]) for i in responses["top-urls"].json()["items"]] == [(None, "/", 5)]


ANALYTICS_ENDPOINTS = (
    "time-series", "top-ips", "top-countries", "top-cities", "top-urls", "top-user-agents", "top-asns",
)


def _summarize_analytics(bodies: dict[str, dict]) -> dict:
    asns_body = bodies["top-asns"]
    return {
        "time-series": sum(p["totalRequests"] for p in bodies["time-series"]["data"]),
        "top-ips": {i["ipAddress"]: i["hits"] for i in bodies["top-ips"]["items"]},
        "top-countries": {i["countryCode"]: i["hits"] for i in bodies["top-countries"]["items"]},
        "top-cities": {i["city"]: i["hits"] for i in bodies["top-cities"]["items"]},
        "top-user-agents": {i["userAgent"]: i["hits"] for i in bodies["top-user-agents"]["items"]},
        "top-asns": {i["asn"]: i["hits"] for i in asns_body["items"]},
        "asn-total-requests": asns_body["totalRequests"],
        "asn-category-hits": sum(c["hits"] for c in asns_body["categories"]),
    }


@pytest.mark.parametrize("window", ["24h", "7d"])
async def test_host_filters_reach_every_analytics_endpoint(
    migrated_database_url, pg_session_maker, clean_tables, _reset_structlog_after_app, window
):
    from tests.integration.test_drop_snapshot_pg import build_settings

    await _seed_host_traffic(pg_session_maker)
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        bodies = {}
        for host_param in ("hostIn", "hostNotIn"):
            params = {host_param: ["a.example"], "window": window}
            for endpoint in ANALYTICS_ENDPOINTS:
                response = await client.get(f"/api/v1/analytics/{endpoint}", params=params)
                assert response.status_code == 200, (host_param, endpoint, response.text)
                bodies[host_param, endpoint] = response.json()

    def summarize(host_param: str) -> dict:
        return _summarize_analytics({endpoint: bodies[host_param, endpoint] for endpoint in ANALYTICS_ENDPOINTS})

    assert summarize("hostIn") == {
        "time-series": 3,
        "top-ips": {"1.1.1.1": 3},
        "top-countries": {"NO": 3},
        "top-cities": {"Oslo": 3},
        "top-user-agents": {"ua-a": 3},
        "top-asns": {64501: 3},
        "asn-total-requests": 3,
        "asn-category-hits": 3,
    }
    assert [(i["host"], i["url"], i["hits"]) for i in bodies["hostIn", "top-urls"]["items"]] == [("a.example", "/", 3)]

    assert summarize("hostNotIn") == {
        "time-series": 11,
        "top-ips": {"2.2.2.2": 2, "3.3.3.3": 4, "4.4.4.4": 5},
        "top-countries": {"SE": 2, "DK": 4, "FI": 5},
        "top-cities": {"Stockholm": 2, "Copenhagen": 4, "Helsinki": 5},
        "top-user-agents": {"ua-a8443": 2, "ua-b": 4, "ua-none": 5},
        "top-asns": {64502: 2, 64503: 4, 64504: 5},
        "asn-total-requests": 11,
        "asn-category-hits": 11,
    }
    assert {i["host"]: i["hits"] for i in bodies["hostNotIn", "top-urls"]["items"]} == {
        "a.example:8443": 2, "b.example": 4, None: 5,
    }


# (ip, country, city, hits)
LOCATION_SEED = [
    ("192.0.2.1", "NO", "Oslo", 3),
    ("198.51.100.1", "SE", "Stockholm", 2),
    ("203.0.113.1", None, None, 1),
]
LOCATION_EXCLUDES = {
    "country": AnalyticsFilters(country_codes_exclude=["NO"]),
    "city": AnalyticsFilters(cities_exclude=["Oslo"]),
}


async def _seed_location_traffic(session_maker, ts: datetime) -> None:
    async with session_maker() as session:
        await _insert_logs(session, [
            {
                "ts": ts, "url": "/", "user_agent": "ua", "ip": ip, "country": country, "city": city,
                "asn": 64496, "asn_org": "Example",
            }
            for ip, country, city, hits in LOCATION_SEED
            for _ in range(hits)
        ])
        await session.commit()


async def _location_exclude_totals(session_maker, start: datetime, end: datetime, filters) -> dict[str, int]:
    async with session_maker() as session:
        summary = SummaryStatsRepository(session=session)
        series = await LiveStatsRepository(session=session).get_time_series(
            start, end, bucket_interval="1 hour", filters=filters
        )
        urls = await summary.get_top_urls(start, end, limit=10, filters=filters)
        agents = await summary.get_top_user_agents(start, end, limit=10, filters=filters)
        asns = await summary.get_top_asns(start, end, filters=filters)
    return {
        "time-series": sum(r.total_requests for r in series),
        "top-urls": sum(r.hits for r in urls),
        "top-user-agents": sum(r.hits for r in agents),
        "top-asns": sum(r.hits for r in asns),
    }


async def test_country_and_city_excludes_keep_rows_without_geo(pg_session_maker, clean_tables):
    await _seed_location_traffic(pg_session_maker, NOW - timedelta(minutes=30))
    start = NOW - timedelta(hours=2)

    for filters in LOCATION_EXCLUDES.values():
        totals = await _location_exclude_totals(pg_session_maker, start, NOW, filters)
        assert totals == {"time-series": 3, "top-urls": 3, "top-user-agents": 3, "top-asns": 3}, filters


async def test_excludes_read_raw_rows_on_a_long_range(pg_session_maker, clean_tables):
    await _seed_location_traffic(pg_session_maker, NOW - timedelta(days=2))

    totals = await _location_exclude_totals(
        pg_session_maker, NOW - timedelta(days=3), NOW, LOCATION_EXCLUDES["country"]
    )

    assert totals == {"time-series": 3, "top-urls": 3, "top-user-agents": 3, "top-asns": 3}


@pytest.mark.parametrize("window", ["24h", "7d"])
async def test_location_excludes_reach_every_analytics_endpoint(
    migrated_database_url, pg_engine, pg_session_maker, clean_tables, _reset_structlog_after_app, window
):
    from geometrikks.server.timescale import refresh_caggs_range
    from tests.integration.test_drop_snapshot_pg import build_settings

    await _seed_host_traffic(pg_session_maker)
    failed = await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=1), end=NOW)
    assert failed == []
    bodies = {}
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        for exclude_param, excluded in (("countryCodeNotIn", "NO"), ("cityNotIn", "Oslo")):
            params = {exclude_param: [excluded], "window": window}
            for endpoint in ANALYTICS_ENDPOINTS:
                response = await client.get(f"/api/v1/analytics/{endpoint}", params=params)
                assert response.status_code == 200, (exclude_param, endpoint, response.text)
                bodies[exclude_param, endpoint] = response.json()

    for exclude_param in ("countryCodeNotIn", "cityNotIn"):
        summary = _summarize_analytics({endpoint: bodies[exclude_param, endpoint] for endpoint in ANALYTICS_ENDPOINTS})
        assert summary == {
            "time-series": 11,
            "top-ips": {"2.2.2.2": 2, "3.3.3.3": 4, "4.4.4.4": 5},
            "top-countries": {"SE": 2, "DK": 4, "FI": 5},
            "top-cities": {"Stockholm": 2, "Copenhagen": 4, "Helsinki": 5},
            "top-user-agents": {"ua-a8443": 2, "ua-b": 4, "ua-none": 5},
            "top-asns": {64502: 2, 64503: 4, 64504: 5},
            "asn-total-requests": 11,
            "asn-category-hits": 11,
        }, exclude_param
        assert sum(i["hits"] for i in bodies[exclude_param, "top-urls"]["items"]) == 11, exclude_param


async def test_top_lists_match_between_raw_and_log_ip_paths_under_excludes(pg_engine, pg_session_maker, clean_tables):
    from geometrikks.server.timescale import refresh_caggs_range

    seeded_at = NOW - timedelta(days=1) + timedelta(minutes=30)
    await _seed_location_traffic(pg_session_maker, seeded_at)
    failed = await refresh_caggs_range(
        pg_engine, start=NOW - timedelta(days=3), end=NOW, caggs=["log_ip_hourly_stats", "log_ip_daily_stats"]
    )
    assert failed == []

    windows = {
        "raw": (seeded_at - timedelta(hours=6), seeded_at + timedelta(hours=6)),
        "aggregate": (NOW - timedelta(days=3), NOW),
    }
    for exclude_name, filters in LOCATION_EXCLUDES.items():
        for path, (start, end) in windows.items():
            async with pg_session_maker() as session:
                repo = SummaryStatsRepository(session=session)
                ips = (await repo.get_top_ips(start, end, limit=10, filters=filters)).rows
                countries = await repo.get_top_countries(start, end, limit=10, filters=filters)
                cities = await repo.get_top_cities(start, end, limit=10, filters=filters)

            context = (exclude_name, path)
            assert {r.ip_address: r.hits for r in ips} == {"198.51.100.1": 2, "203.0.113.1": 1}, context
            assert {r.country_code: r.hits for r in countries} == {"SE": 2}, context
            assert {r.city: r.hits for r in cities} == {"Stockholm": 2}, context


async def test_malformed_series_and_summaries_use_storage_time(
    migrated_database_url, pg_session_maker, clean_tables, _reset_structlog_after_app
):
    from tests.integration.test_drop_snapshot_pg import build_settings

    start = NOW - timedelta(hours=6, minutes=30)
    end = NOW - timedelta(minutes=30)
    previous = start - (end - start) - timedelta(seconds=1)
    async with pg_session_maker() as session:
        await session.execute(
            text("""
                INSERT INTO access_log_debug (created_at, log_timestamp, raw_line, is_malformed)
                VALUES (:stored, :logged, 'test', :malformed)
            """),
            [
                {"stored": previous, "logged": start, "malformed": True},
                {"stored": start - timedelta(microseconds=1), "logged": None, "malformed": True},
                {"stored": start, "logged": end, "malformed": True},
                {"stored": start, "logged": start, "malformed": False},
                {"stored": end - timedelta(microseconds=1), "logged": None, "malformed": True},
                {"stored": end, "logged": start, "malformed": True},
            ],
        )
        await session.commit()

    params = {"startDate": start.isoformat(), "endDate": end.isoformat()}
    settings = build_settings(migrated_database_url, drop_enabled=False)
    async with AsyncTestClient(app=create_app(settings=settings)) as client:
        path = "/api/v1/analytics/malformed-time-series"
        response = await client.get(path, params=params)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["granularity"] == "hourly"
        assert datetime.fromisoformat(body["keptSince"]) < start
        assert body["data"] == [
            {"timestamp": start.replace(minute=0).isoformat(), "malformedRequests": 1},
            {"timestamp": end.replace(minute=0).isoformat(), "malformedRequests": 1},
        ]
        assert (await client.get(path, params={**params, "tz": "Unknown/Zone"})).status_code == 400

        for endpoint in ("summary", "live-summary"):
            response = await client.get(
                f"/api/v1/analytics/{endpoint}", params={**params, "comparePrevious": "true"}
            )
            assert response.status_code == 200, response.text
            summary = response.json()
            assert summary["currentPeriod"]["malformedRequests"] == 2
            assert summary["currentPeriod"]["totalRequests"] == 0
            assert summary["previousPeriod"]["malformedRequests"] == 1
            assert summary["percentChanges"]["malformedRate"] == (100 if endpoint == "summary" else None)

        integration = await client.get("/api/v1/integration/summary", params={"window": "7d"})
        assert integration.status_code == 200, integration.text
        traffic = integration.json()["traffic"]["data"]
        assert traffic["totals"]["malformedRequests"] == 5
        assert traffic["latestEventAt"] is None


async def test_malformed_daily_buckets_follow_the_analytics_timezone_cutoff(pg_session_maker, clean_tables):
    from geometrikks.domain.analytics.repositories import StatsGranularity

    midnight = NOW.replace(hour=0) - timedelta(days=2)
    local_midnight = midnight - timedelta(hours=5, minutes=30)
    async with pg_session_maker() as session:
        await session.execute(
            text("""
                INSERT INTO access_log_debug (created_at, raw_line, is_malformed)
                VALUES (:stored, 'test', true)
            """),
            [{"stored": local_midnight - timedelta(seconds=1)}, {"stored": local_midnight}],
        )
        repo = SummaryStatsRepository(session)
        local = await repo.get_malformed_time_series(
            NOW - timedelta(days=30), NOW, granularity=StatsGranularity.DAILY, tz="Asia/Kolkata"
        )
        utc = await repo.get_malformed_time_series(
            NOW - timedelta(days=31), NOW, granularity=StatsGranularity.DAILY, tz="Asia/Kolkata"
        )
        assert local == [(local_midnight - timedelta(days=1), 1), (local_midnight, 1)]
        assert utc == [(midnight - timedelta(days=1), 2)]
        summary = await repo.get_summary(NOW - timedelta(days=31), NOW, include_percentiles=False)
        assert summary is not None and summary.malformed_requests == 2


async def test_flow_ranks_values_across_combinations_and_keeps_missing_rows(pg_session_maker, clean_tables):
    start = NOW - timedelta(hours=2)
    async with pg_session_maker() as session:
        for name in "abcdef":
            await _insert_log(session, ts=start, url="/", user_agent="seed", host=name, ip="192.0.2.1")
        for status, org in ((101, None), (200, "B"), (299, "A"), (500, None), (599, "C"), (600, None)):
            await _insert_log(
                session, ts=start, url="/", user_agent="seed", host="z", ip="192.0.2.2",
                status=status, country="NO", asn=64496, asn_org=org,
            )
        await _insert_log(session, ts=start, url="/", user_agent="seed", ip="192.0.2.3")
        await _insert_log(session, ts=NOW, url="/", user_agent="seed", ip="192.0.2.4")
        repo = LiveStatsRepository(session)
        rows = await repo.get_traffic_flow(start, NOW, filters=AnalyticsFilters(hosts_exclude=["a"]))
        assert sum(row["hits"] for row in rows) == 12
        assert {row["host"] for row in rows} == {"b", "c", "d", "e", "z", None}
        assert [(row["status"], row["hits"]) for row in rows if row["host"] is None] == [("2xx", 2)]
        assert [(row["status"], row["hits"], row["organization"]) for row in rows if row["asn"] == 64496] == [
            ("2xx", 2, "B"), ("5xx", 2, "C"), ("other", 2, None),
        ]

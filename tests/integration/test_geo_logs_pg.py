"""GeoEventService aggregate queries on real TimescaleDB (geo-logs page, issue #18).

Covers grouped (location, IP) rows, summary, time-series, top-N lists and
facets, on both the raw path (≤ 24h or filtered-by-server) and the
ip_location_daily_stats / geo_summary CAGG paths.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.geo.repositories import StatsGranularity, get_stats_granularity
from geometrikks.domain.geo.schemas import GeoEventFilters
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.server.timescale import refresh_caggs_range

pytestmark = pytest.mark.anyio

# Wall-clock derived, hour-aligned (see test_repositories_pg.py for why).
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)

# ≤ 24h window → RAW routing for the unfiltered path.
RAW_START = NOW - timedelta(hours=23)


async def _insert_location(
    session, *, geohash: str, latitude: float, longitude: float,
    country_code: str, country_name: str, city: str | None,
    state: str | None = None, state_code: str | None = None,
    postal_code: str | None = None, tz: str | None = None,
) -> int:
    result = await session.execute(
        text(
            "INSERT INTO geo_locations "
            "(geohash, latitude, longitude, geographic_point, country_code, "
            " country_name, state, state_code, city, postal_code, timezone, "
            " last_hit, created_at, updated_at) "
            "VALUES (:geohash, :latitude, :longitude, "
            " ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography, "
            " :country_code, :country_name, :state, :state_code, :city, "
            " :postal_code, :tz, now(), now(), now()) "
            "RETURNING id"
        ),
        {
            "geohash": geohash, "latitude": latitude, "longitude": longitude,
            "country_code": country_code, "country_name": country_name,
            "state": state, "state_code": state_code, "city": city,
            "postal_code": postal_code, "tz": tz,
        },
    )
    return result.scalar_one()


async def _insert_events(
    session, *, ts, ip: str, server: str, location_id: int, n: int = 1, asn: int | None = None
) -> None:
    for _ in range(n):
        await session.execute(
            text(
                "INSERT INTO geo_events (timestamp, ip_address, server, location_id, autonomous_system_number) "
                "VALUES (:ts, :ip, :server, :location_id, :asn)"
            ),
            {"ts": ts, "ip": ip, "server": server, "location_id": location_id, "asn": asn},
        )


async def _seed_locations(session) -> dict[str, int]:
    """Three locations; the US one has no city (NULL-city handling)."""
    loc_no = await _insert_location(
        session, geohash="glno1", latitude=59.91, longitude=10.75,
        country_code="NO", country_name="Norway", city="Oslo",
        state="Oslo", state_code="03", postal_code="0150", tz="Europe/Oslo",
    )
    loc_se = await _insert_location(
        session, geohash="glse1", latitude=63.83, longitude=20.26,
        country_code="SE", country_name="Sweden", city="Umea",
    )
    loc_us = await _insert_location(
        session, geohash="glus1", latitude=40.71, longitude=-74.01,
        country_code="US", country_name="United States", city=None,
    )
    return {"no": loc_no, "se": loc_se, "us": loc_us}


async def seed_raw(session_maker) -> dict[str, int]:
    """7 events in the last 24h: 4 distinct (location, IP) groups.

    Expected grouped rows (count desc, then location id / IP tiebreak):
      (no, 1.1.1.1) x3 web1 | (se, 1.1.1.1) x2 web1 | (no, 2.2.2.2) x1 web2 | (us, 3.3.3.3) x1 web2
    """
    t1 = NOW - timedelta(hours=3)
    t2 = NOW - timedelta(hours=2)
    async with session_maker() as session:
        locs = await _seed_locations(session)
        await _insert_events(session, ts=t1, ip="1.1.1.1", server="web1", location_id=locs["no"], n=3)
        await _insert_events(session, ts=t2, ip="1.1.1.1", server="web1", location_id=locs["se"], n=2)
        await _insert_events(session, ts=t2, ip="2.2.2.2", server="web2", location_id=locs["no"], n=1)
        await _insert_events(session, ts=t1, ip="3.3.3.3", server="web2", location_id=locs["us"], n=1)
        await session.commit()
    return locs


async def seed_multiday(session_maker) -> dict[str, int]:
    """Same shape spread over 3 days (forces HOURLY/DAILY routing on >24h ranges)."""
    async with session_maker() as session:
        locs = await _seed_locations(session)
        for day in range(3):
            ts = NOW - timedelta(days=day, hours=1)
            await _insert_events(session, ts=ts, ip="1.1.1.1", server="web1", location_id=locs["no"], n=2)
            await _insert_events(session, ts=ts, ip="2.2.2.2", server="web2", location_id=locs["se"], n=1)
        await session.commit()
    return locs


class TestGroupedLogs:
    async def test_counts_sort_and_tiebreak(self, pg_session_maker, clean_tables):
        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows, total = await GeoEventService(session=session).get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(), limit=50, offset=0
            )
        assert total == 4
        assert [(r.location_id, r.ip_address, r.event_count) for r in rows] == [
            (locs["no"], "1.1.1.1", 3),
            (locs["se"], "1.1.1.1", 2),
            (locs["no"], "2.2.2.2", 1),
            (locs["us"], "3.3.3.3", 1),
        ]
        top = rows[0]
        assert (top.city, top.country_code, top.country_name) == ("Oslo", "NO", "Norway")
        assert (top.state, top.state_code, top.postal_code) == ("Oslo", "03", "0150")
        assert top.latitude == 59.91 and top.longitude == 10.75
        assert top.servers == ["web1"]
        assert top.last_seen is not None and top.last_seen.tzinfo is not None

    async def test_pagination_is_stable(self, pg_session_maker, clean_tables):
        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            page1, total1 = await svc.get_grouped_logs(RAW_START, NOW, GeoEventFilters(), limit=2, offset=0)
            page2, total2 = await svc.get_grouped_logs(RAW_START, NOW, GeoEventFilters(), limit=2, offset=2)
        assert total1 == total2 == 4
        keys = [(r.location_id, r.ip_address) for r in page1 + page2]
        assert len(set(keys)) == 4  # no overlap between pages
        assert keys[:2] == [(locs["no"], "1.1.1.1"), (locs["se"], "1.1.1.1")]

    async def test_sort_order_asc(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows, _ = await GeoEventService(session=session).get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(), limit=50, offset=0, sort_order="asc"
            )
        assert [r.event_count for r in rows] == [1, 1, 2, 3]

    async def test_each_filter(self, pg_session_maker, clean_tables):
        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)

            by_country, total_country = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(country_codes=["no"]), limit=50, offset=0
            )
            by_city, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(cities=["Oslo"]), limit=50, offset=0
            )
            by_ip, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(ip_include=["1.1.1.1"]), limit=50, offset=0
            )
            by_ip_excl, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(ip_exclude=["1.1.1.1"]), limit=50, offset=0
            )
            by_server, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(servers=["web2"]), limit=50, offset=0
            )

        # lower-cased country input still matches (codes are stored upper-case)
        assert total_country == 2
        assert all(r.country_code == "NO" for r in by_country)
        assert [(r.location_id, r.ip_address) for r in by_city] == [
            (locs["no"], "1.1.1.1"), (locs["no"], "2.2.2.2")
        ]
        assert [(r.location_id, r.ip_address) for r in by_ip] == [
            (locs["no"], "1.1.1.1"), (locs["se"], "1.1.1.1")
        ]
        assert {r.ip_address for r in by_ip_excl} == {"2.2.2.2", "3.3.3.3"}
        assert {r.ip_address for r in by_server} == {"2.2.2.2", "3.3.3.3"}

    async def test_cagg_path_parity(self, pg_engine, pg_session_maker, clean_tables):
        """>24h unfiltered range keeps groups, counts and recording servers."""
        locs = await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        start = NOW - timedelta(days=3, hours=2)
        async with pg_session_maker() as session:
            rows, total = await GeoEventService(session=session).get_grouped_logs(
                start, NOW, GeoEventFilters(), limit=50, offset=0
            )
        assert total == 2
        assert [(r.location_id, r.ip_address, r.event_count) for r in rows] == [
            (locs["no"], "1.1.1.1", 6),
            (locs["se"], "2.2.2.2", 3),
        ]
        assert [r.servers for r in rows] == [["web1"], ["web2"]]

    async def test_order_by_city_sinks_nulls_both_directions(self, pg_session_maker, clean_tables):
        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            asc, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="city", sort_order="asc",
            )
            desc, _ = await svc.get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="city", sort_order="desc",
            )
        # NULL-city row (us) sinks on both directions.
        assert [r.city for r in asc] == ["Oslo", "Oslo", "Umea", None]
        assert [r.city for r in desc] == ["Umea", "Oslo", "Oslo", None]
        # Equal cities tie-break on (location_id, ip): Oslo rows keep IP order.
        assert [(r.location_id, r.ip_address) for r in asc[:2]] == [
            (locs["no"], "1.1.1.1"), (locs["no"], "2.2.2.2")
        ]

    async def test_order_by_ip_uses_inet_ordering(self, pg_session_maker, clean_tables):
        """9.x sorts before 100.x: INET order, not host() text order."""
        t = NOW - timedelta(hours=1)
        async with pg_session_maker() as session:
            locs = await _seed_locations(session)
            await _insert_events(session, ts=t, ip="9.9.9.9", server="web1", location_id=locs["no"])
            await _insert_events(session, ts=t, ip="100.1.1.1", server="web1", location_id=locs["no"])
            await _insert_events(session, ts=t, ip="20.1.1.1", server="web1", location_id=locs["no"])
            await session.commit()
        async with pg_session_maker() as session:
            rows, _ = await GeoEventService(session=session).get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="ip_address", sort_order="asc",
            )
        assert [r.ip_address for r in rows] == ["9.9.9.9", "20.1.1.1", "100.1.1.1"]

    async def test_order_by_last_seen(self, pg_session_maker, clean_tables):
        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows, _ = await GeoEventService(session=session).get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="last_seen", sort_order="asc",
            )
        # t1 groups first, then t2 groups; (location_id, ip) breaks the ties.
        assert [(r.location_id, r.ip_address) for r in rows] == [
            (locs["no"], "1.1.1.1"),
            (locs["us"], "3.3.3.3"),
            (locs["no"], "2.2.2.2"),
            (locs["se"], "1.1.1.1"),
        ]

    async def test_order_by_outside_allowlist_rejected(self, pg_session_maker, clean_tables):
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            for bad in ("servers", "event_count; DROP TABLE geo_events"):
                with pytest.raises(DomainValidationError):
                    await svc.get_grouped_logs(
                        RAW_START, NOW, GeoEventFilters(),
                        limit=50, offset=0, order_by=bad,
                    )

    async def test_order_by_on_cagg_path(self, pg_engine, pg_session_maker, clean_tables):
        """Sort columns behave identically on the stitched-CAGG path (> 24h)."""
        locs = await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        start = NOW - timedelta(days=3, hours=2)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            by_city, _ = await svc.get_grouped_logs(
                start, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="city", sort_order="asc",
            )
            by_ip, _ = await svc.get_grouped_logs(
                start, NOW, GeoEventFilters(),
                limit=50, offset=0, order_by="ip_address", sort_order="desc",
            )
        assert [(r.location_id, r.ip_address, r.event_count) for r in by_city] == [
            (locs["no"], "1.1.1.1", 6),  # Oslo
            (locs["se"], "2.2.2.2", 3),  # Umea
        ]
        assert [r.ip_address for r in by_ip] == ["2.2.2.2", "1.1.1.1"]

    async def test_server_filter_forces_raw_on_long_range(self, pg_engine, pg_session_maker, clean_tables):
        locs = await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        start = NOW - timedelta(days=3, hours=2)
        async with pg_session_maker() as session:
            rows, total = await GeoEventService(session=session).get_grouped_logs(
                start, NOW, GeoEventFilters(servers=["web1"]), limit=50, offset=0
            )
        assert total == 1
        assert (rows[0].location_id, rows[0].ip_address, rows[0].event_count) == (
            locs["no"], "1.1.1.1", 6
        )
        assert rows[0].servers == ["web1"]  # raw path keeps servers


class TestSummary:
    async def test_unfiltered_raw_exact(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                RAW_START, NOW, GeoEventFilters()
            )
        assert period.total_events == 7
        assert period.unique_ips == 3
        assert period.unique_countries == 3
        assert period.unique_cities == 2  # NULL city (US) not counted

    async def test_filtered_raw_exact(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                RAW_START, NOW, GeoEventFilters(country_codes=["NO"])
            )
        assert period.total_events == 4
        assert period.unique_ips == 2
        assert period.unique_countries == 1
        assert period.unique_cities == 1

    async def test_unfiltered_cagg_path(self, pg_engine, pg_session_maker, clean_tables):
        """>24h unfiltered range uses geo_summary CAGGs (HLL is exact at this
        cardinality)."""
        await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                NOW - timedelta(days=3, hours=2), NOW, GeoEventFilters()
            )
        assert period.total_events == 9
        assert period.unique_ips == 2

    async def test_filtered_long_range_uses_cagg_path(self, pg_engine, pg_session_maker, clean_tables):
        """Country/city/IP filters now ride the stitched ip_location CAGGs;
        results stay identical to the raw scan they replaced."""
        await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                NOW - timedelta(days=3, hours=2), NOW, GeoEventFilters(ip_exclude=["1.1.1.1"])
            )
        assert period.total_events == 3
        assert period.unique_ips == 1


class TestTimeSeries:
    async def test_filtered_raw_buckets(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                RAW_START, NOW, StatsGranularity.HOURLY,
                GeoEventFilters(country_codes=["NO"]),
            )
        assert [(p.total_events, p.unique_ips) for p in points] == [(3, 1), (1, 1)]
        assert points[0].timestamp < points[1].timestamp

    async def test_raw_buckets_count_countries_and_cities(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                RAW_START, NOW, StatsGranularity.HOURLY, GeoEventFilters()
            )
        # The US location has no city, so the first hour counts one city.
        assert [
            (p.total_events, p.unique_ips, p.unique_countries, p.unique_cities) for p in points
        ] == [(4, 2, 2, 1), (3, 2, 2, 2)]

    async def test_unfiltered_cagg_buckets(self, pg_engine, pg_session_maker, clean_tables):
        await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                NOW - timedelta(days=3, hours=2), NOW, StatsGranularity.HOURLY,
                GeoEventFilters(),
            )
        assert sum(p.total_events for p in points) == 9
        assert all((p.unique_ips, p.unique_countries, p.unique_cities) == (2, 2, 2) for p in points)


class TestTopN:
    async def test_top_ips_grouped_across_locations(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_ips(
                RAW_START, NOW, GeoEventFilters(), limit=10
            )
        assert [(r.ip_address, r.event_count) for r in rows] == [
            ("1.1.1.1", 5), ("2.2.2.2", 1), ("3.3.3.3", 1)
        ]
        assert rows[0].country_code in ("NO", "SE")

    async def test_top_ips_respects_limit_and_exclude(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            limited = await svc.get_top_ips(RAW_START, NOW, GeoEventFilters(), limit=1)
            excluded = await svc.get_top_ips(
                RAW_START, NOW, GeoEventFilters(ip_exclude=["1.1.1.1"]), limit=10
            )
        assert len(limited) == 1
        assert all(r.ip_address != "1.1.1.1" for r in excluded)

    async def test_top_ips_cagg_path(self, pg_engine, pg_session_maker, clean_tables):
        await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_ips(
                NOW - timedelta(days=3, hours=2), NOW, GeoEventFilters(), limit=10
            )
        assert [(r.ip_address, r.event_count) for r in rows] == [
            ("1.1.1.1", 6), ("2.2.2.2", 3)
        ]

    async def test_top_countries_and_cities(self, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            svc = GeoEventService(session=session)
            countries = await svc.get_top_countries(RAW_START, NOW, GeoEventFilters(), limit=10)
            cities = await svc.get_top_cities(RAW_START, NOW, GeoEventFilters(), limit=10)
        assert [(c.country_code, c.event_count, c.unique_ips) for c in countries] == [
            ("NO", 4, 2), ("SE", 2, 1), ("US", 1, 1)
        ]
        assert countries[0].country_name == "Norway"
        # NULL city (US) excluded
        assert [(c.city, c.event_count, c.unique_ips) for c in cities] == [
            ("Oslo", 4, 2), ("Umea", 2, 1)
        ]
        assert cities[0].country_code == "NO"

    async def test_top_countries_cagg_path_exact_uniques(self, pg_engine, pg_session_maker, clean_tables):
        await seed_multiday(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        async with pg_session_maker() as session:
            countries = await GeoEventService(session=session).get_top_countries(
                NOW - timedelta(days=3, hours=2), NOW, GeoEventFilters(), limit=10
            )
        assert [(c.country_code, c.event_count, c.unique_ips) for c in countries] == [
            ("NO", 6, 1), ("SE", 3, 1)
        ]


class TestGeojsonEventCountFilters:
    """New optional IP/server filters on GeoLocationRepository
    .get_all_with_event_counts (embedded geo-logs map)."""

    async def test_unchanged_without_new_params(self, pg_session_maker, clean_tables):
        """Map regression guard: omitting the new params keeps old behavior."""
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows = await GeoLocationRepository(session=session).get_all_with_event_counts(
                RAW_START, NOW
            )
        assert len(rows) == 3
        assert sum(r.event_count for r in rows) == 7

    async def test_ip_and_server_filters_shrink_results(self, pg_session_maker, clean_tables):
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        locs = await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            repo = GeoLocationRepository(session=session)
            by_ip = await repo.get_all_with_event_counts(
                RAW_START, NOW, ip_addresses=["1.1.1.1"]
            )
            by_ip_excl = await repo.get_all_with_event_counts(
                RAW_START, NOW, ip_addresses_exclude=["1.1.1.1"]
            )
            by_server = await repo.get_all_with_event_counts(
                RAW_START, NOW, servers=["web1"]
            )
        assert {r.location.id for r in by_ip} == {locs["no"], locs["se"]}
        assert sum(r.event_count for r in by_ip) == 5
        assert {r.location.id for r in by_ip_excl} == {locs["no"], locs["us"]}
        assert sum(r.event_count for r in by_ip_excl) == 2
        assert {r.location.id for r in by_server} == {locs["no"], locs["se"]}
        assert sum(r.event_count for r in by_server) == 5

    async def test_new_filters_force_raw_on_long_range(self, pg_engine, pg_session_maker, clean_tables):
        """The location CAGGs carry no IP/server dims: filtered long ranges
        must fall back to raw geo_events and still return correct counts."""
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        locs = await seed_multiday(pg_session_maker)
        start = NOW - timedelta(days=3, hours=2)
        async with pg_session_maker() as session:
            repo = GeoLocationRepository(session=session)
            by_server = await repo.get_all_with_event_counts(start, NOW, servers=["web2"])
            by_ip = await repo.get_all_with_event_counts(start, NOW, ip_addresses=["1.1.1.1"])
        assert {r.location.id for r in by_server} == {locs["se"]}
        assert sum(r.event_count for r in by_server) == 3
        assert {r.location.id for r in by_ip} == {locs["no"]}
        assert sum(r.event_count for r in by_ip) == 6


# Misaligned window: neither edge lands on an hour boundary, so the CAGG path
# must stitch partial head/tail buckets from raw geo_events.
B_START = NOW - timedelta(days=3) + timedelta(minutes=30)
B_END = NOW - timedelta(minutes=30)


async def seed_boundary(session_maker) -> dict[str, int]:
    """Events straddling both edges of a mid-bucket window.

    ``9.9.9.9`` and ``8.8.8.8`` sit outside [B_START, B_END) but inside the same
    hour buckets as the edges. They are exactly what bucket-flooring used to
    pull in. Each uses a unique IP and (for the tail) a unique country so a
    regression shows up in event counts, unique-IP counts and group lists alike.
    """
    async with session_maker() as session:
        locs = await _seed_locations(session)
        # Head: before the window, same hour bucket as B_START.
        await _insert_events(
            session, ts=B_START - timedelta(minutes=20), ip="9.9.9.9",
            server="web1", location_id=locs["no"], n=1,
        )
        # Inside the window.
        await _insert_events(
            session, ts=B_START + timedelta(minutes=10), ip="1.1.1.1",
            server="web1", location_id=locs["no"], n=1,
        )
        await _insert_events(
            session, ts=NOW - timedelta(days=2), ip="1.1.1.1",
            server="web1", location_id=locs["no"], n=3,
        )
        await _insert_events(
            session, ts=NOW - timedelta(days=1), ip="2.2.2.2",
            server="web2", location_id=locs["se"], n=2,
        )
        await _insert_events(
            session, ts=B_END - timedelta(minutes=10), ip="2.2.2.2",
            server="web2", location_id=locs["se"], n=1,
        )
        # Tail: after the window, same hour bucket as B_END.
        await _insert_events(
            session, ts=B_END + timedelta(minutes=10), ip="8.8.8.8",
            server="web2", location_id=locs["us"], n=1,
        )
        await session.commit()
    return locs


class TestMisalignedWindowParity:
    """A >24h window that starts/ends mid-bucket must match an exact raw scan.

    Regression cover for the geo-logs vs analytics mismatch: the CAGG path
    floored the start to a whole bucket, silently counting a partial extra
    bucket that the raw analytics scan excluded.
    """

    async def _refresh(self, pg_engine):
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )

    async def test_routes_to_hourly_cagg(self, pg_engine, pg_session_maker, clean_tables):
        """A 3-day range is HOURLY, so the per-IP read must use the hourly CAGG."""
        assert get_stats_granularity(B_START, B_END) == StatsGranularity.HOURLY

    async def test_grouped_logs_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        locs = await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            rows, total = await GeoEventService(session=session).get_grouped_logs(
                B_START, B_END, GeoEventFilters(), limit=50, offset=0
            )
        assert total == 2, "9.9.9.9 / 8.8.8.8 are outside the window"
        assert [(r.location_id, r.ip_address, r.event_count) for r in rows] == [
            (locs["no"], "1.1.1.1", 4),
            (locs["se"], "2.2.2.2", 3),
        ]

    async def test_top_countries_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_countries(
                B_START, B_END, GeoEventFilters(), limit=10
            )
        assert [(r.country_code, r.event_count, r.unique_ips) for r in rows] == [
            ("NO", 4, 1),
            ("SE", 3, 1),
        ], "US only has the out-of-window 8.8.8.8 event"

    async def test_top_ips_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_ips(
                B_START, B_END, GeoEventFilters(), limit=10
            )
        assert [(r.ip_address, r.event_count) for r in rows] == [
            ("1.1.1.1", 4),
            ("2.2.2.2", 3),
        ]

    async def test_top_cities_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_cities(
                B_START, B_END, GeoEventFilters(), limit=10
            )
        assert [(r.city, r.event_count, r.unique_ips) for r in rows] == [
            ("Oslo", 4, 1),
            ("Umea", 3, 1),
        ]

    async def test_matches_raw_scan_of_same_window(self, pg_engine, pg_session_maker, clean_tables):
        """Strongest form: CAGG-path totals equal a direct raw scan, the same
        way the analytics endpoints compute them from access_logs."""
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            expected = (await session.execute(
                text(
                    "SELECT COUNT(*) AS events, COUNT(DISTINCT ge.ip_address) AS uips "
                    "FROM geo_events ge JOIN geo_locations gl ON ge.location_id = gl.id "
                    "WHERE ge.timestamp >= :start AND ge.timestamp < :end "
                    "  AND gl.country_code = 'NO'"
                ),
                {"start": B_START, "end": B_END},
            )).one()
            rows = await GeoEventService(session=session).get_top_countries(
                B_START, B_END, GeoEventFilters(country_codes=["NO"]), limit=10
            )
        assert [(r.event_count, r.unique_ips) for r in rows] == [
            (expected.events, expected.uips)
        ]


class TestLocationTopIpsMisaligned:
    """get_location_top_ips / get_global_top_ips must route hourly and stitch:
    the old code read ip_location_daily_stats day-floored for every >24h
    range, over-counting the partial first day."""

    async def _refresh(self, pg_engine):
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )

    async def test_location_top_ips_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        locs = await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            result = await GeoLocationRepository(session=session).get_location_top_ips(
                locs["no"], B_START, B_END, limit=10
            )
        assert [(r.ip_address, r.event_count) for r in result.top_ips] == [
            ("1.1.1.1", 4),
        ], "9.9.9.9 (head edge, same day bucket) must not appear"
        assert result.unique_ips == 1

    async def test_global_top_ips_excludes_edge_events(self, pg_engine, pg_session_maker, clean_tables):
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        locs = await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            rows = await GeoLocationRepository(session=session).get_global_top_ips(
                B_START, B_END, limit=10
            )
        assert [(str(ip), count, loc.id) for ip, count, loc in rows] == [
            ("1.1.1.1", 4, locs["no"]),
            ("2.2.2.2", 3, locs["se"]),
        ], "9.9.9.9 / 8.8.8.8 edge events are outside the window"


class TestLocationTopIpsNetwork:
    """The top IPs of one location carry the network of each IP's newest event
    that has one, and the location's distinct IP count past the limit."""

    async def _seed(self, session_maker, *, base: datetime) -> int:
        async with session_maker() as session:
            locs = await _seed_locations(session)
            rows = [
                (base - timedelta(hours=10), "1.1.1.1", 64500, "Old Net"),
                (base - timedelta(hours=5), "1.1.1.1", 64501, "New Net"),
                # Newest, but without an ASN: the network comes from the row before it.
                (base - timedelta(hours=1), "1.1.1.1", None, None),
                (base - timedelta(hours=2), "2.2.2.2", None, None),
            ]
            for ts, ip, asn, org in rows:
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                        "autonomous_system_number, autonomous_system_organization) "
                        "VALUES (:ts, :ip, 'web1', :loc, :asn, :org)"
                    ),
                    {"ts": ts, "ip": ip, "loc": locs["no"], "asn": asn, "org": org},
                )
            await session.commit()
        return locs["no"]

    async def test_raw_range(self, pg_session_maker, clean_tables):
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        location_id = await self._seed(pg_session_maker, base=NOW)
        async with pg_session_maker() as session:
            result = await GeoLocationRepository(session=session).get_location_top_ips(
                location_id, NOW - timedelta(hours=12), NOW, limit=1
            )
        assert [(r.ip_address, r.event_count, r.asn, r.as_organization) for r in result.top_ips] == [
            ("1.1.1.1", 3, 64501, "New Net"),
        ]
        assert result.unique_ips == 2

    async def test_stitched_range(self, pg_engine, pg_session_maker, clean_tables):
        from geometrikks.domain.geo.repositories import GeoLocationRepository

        location_id = await self._seed(pg_session_maker, base=NOW - timedelta(days=1))
        await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1))
        async with pg_session_maker() as session:
            result = await GeoLocationRepository(session=session).get_location_top_ips(
                location_id, NOW - timedelta(days=3), NOW, limit=5
            )
        assert [(r.ip_address, r.event_count, r.asn, r.as_organization) for r in result.top_ips] == [
            ("1.1.1.1", 3, 64501, "New Net"),
            ("2.2.2.2", 1, None, None),
        ]
        assert result.unique_ips == 2
        async with pg_session_maker() as session:
            limited = await GeoLocationRepository(session=session).get_location_top_ips(
                location_id, NOW - timedelta(days=3), NOW, limit=1
            )
        assert [r.ip_address for r in limited.top_ips] == ["1.1.1.1"]
        assert limited.unique_ips == 2, "the count covers IPs past the limit"


class TestFacets:
    async def test_distinct_sorted_values(self, pg_engine, pg_session_maker, clean_tables):
        await seed_raw(pg_session_maker)
        # Servers come from server_daily_stats. Refresh the window so stale
        # materialized buckets from earlier tests are wiped.
        await refresh_caggs_range(
            pg_engine,
            start=NOW - timedelta(days=1),
            end=NOW + timedelta(hours=1),
            caggs=["server_daily_stats"],
        )
        async with pg_session_maker() as session:
            facets = await GeoEventService(session=session).get_facets()
        assert [(c.code, c.name) for c in facets.countries] == [
            ("NO", "Norway"), ("SE", "Sweden"), ("US", "United States")
        ]
        assert facets.cities == ["Oslo", "Umea"]
        assert facets.servers == ["web1", "web2"]


class TestFilteredSummaryAndSeriesCaggPath:
    """Country/city/IP filters on >24h ranges must use the stitched
    ip_location CAGG path and match the raw scan exactly; server still raw."""

    async def _refresh(self, pg_engine):
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )

    async def test_country_filtered_summary_matches_raw(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                B_START, B_END, GeoEventFilters(country_codes=["NO"])
            )
        assert (
            period.total_events, period.unique_ips,
            period.unique_countries, period.unique_cities,
        ) == (4, 1, 1, 1), "9.9.9.9 head-edge NO event must not be counted"

    async def test_ip_filtered_time_series_matches_raw(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        await self._refresh(pg_engine)
        async with pg_session_maker() as session:
            points = await GeoEventService(session=session).get_time_series(
                B_START, B_END, StatsGranularity.HOURLY,
                GeoEventFilters(ip_include=["1.1.1.1"]),
            )
        assert [
            (p.total_events, p.unique_ips, p.unique_countries, p.unique_cities) for p in points
        ] == [(1, 1, 1, 1), (3, 1, 1, 1)]
        assert points[0].timestamp < points[1].timestamp

    async def test_server_filter_still_raw_and_exact(self, pg_engine, pg_session_maker, clean_tables):
        await seed_boundary(pg_session_maker)
        async with pg_session_maker() as session:
            period = await GeoEventService(session=session).get_summary(
                B_START, B_END, GeoEventFilters(servers=["web1"])
            )
        assert period.total_events == 4  # raw path needs no CAGG refresh


class TestTieOrdering:
    """Equal-count geo top-IP rows must order deterministically on the
    stitched CAGG path (ip ASC tie-break)."""

    async def test_tied_geo_top_ips_deterministic(self, pg_engine, pg_session_maker, clean_tables):
        async with pg_session_maker() as session:
            locs = await _seed_locations(session)
            ts = NOW - timedelta(days=2)
            await _insert_events(session, ts=ts, ip="6.6.6.6", server="web1", location_id=locs["no"], n=2)
            await _insert_events(session, ts=ts, ip="5.5.5.5", server="web1", location_id=locs["no"], n=2)
            await session.commit()
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        start = NOW - timedelta(days=3, hours=2)
        async with pg_session_maker() as session:
            rows = await GeoEventService(session=session).get_top_ips(
                start, NOW, GeoEventFilters(), limit=10
            )
        assert [(r.ip_address, r.event_count) for r in rows] == [
            ("5.5.5.5", 2), ("6.6.6.6", 2)
        ]

    async def test_grouped_logs_empty_page_past_offset_returns_exact_total(
        self, pg_session_maker, clean_tables
    ):
        """Empty page beyond the last group still reports the exact group total."""
        await seed_raw(pg_session_maker)
        async with pg_session_maker() as session:
            rows, total = await GeoEventService(session=session).get_grouped_logs(
                RAW_START, NOW, GeoEventFilters(), limit=50, offset=100
            )
        assert rows == []
        assert total == 4


# The aggregate path reports a group's last hit as its bucket start, so only
# hour-aligned seeds compare equal across paths.
EXCL_T = NOW - timedelta(days=1, hours=2)
EXCL_RAW_START = EXCL_T - timedelta(hours=6)
EXCL_RAW_END = EXCL_T + timedelta(hours=6)
EXCL_LONG_START = NOW - timedelta(days=3)


async def seed_excludes(session_maker) -> dict[str, int]:
    """7 events: Oslo on AS64496, the rest on AS64497.

      (no, 192.0.2.1) x3 web1 at T | (no, 192.0.2.2) x1 web2 at T+1h
      (se, 198.51.100.1) x2 web2 at T | (us, 203.0.113.1) x1 web1 at T+1h
    """
    later = EXCL_T + timedelta(hours=1)
    async with session_maker() as session:
        locs = await _seed_locations(session)
        await _insert_events(
            session, ts=EXCL_T, ip="192.0.2.1", server="web1", location_id=locs["no"], n=3, asn=64496
        )
        await _insert_events(
            session, ts=later, ip="192.0.2.2", server="web2", location_id=locs["no"], n=1, asn=64496
        )
        await _insert_events(
            session, ts=EXCL_T, ip="198.51.100.1", server="web2", location_id=locs["se"], n=2, asn=64497
        )
        await _insert_events(
            session, ts=later, ip="203.0.113.1", server="web1", location_id=locs["us"], n=1, asn=64497
        )
        await session.commit()
    return locs


async def _all_aggregates(session_maker, start: datetime, end: datetime, filters: GeoEventFilters) -> dict:
    async with session_maker() as session:
        svc = GeoEventService(session=session)
        rows, total = await svc.get_grouped_logs(start, end, filters, limit=50, offset=0)
        return {
            "grouped": (rows, total),
            "summary": await svc.get_summary(start, end, filters),
            "time_series": await svc.get_time_series(start, end, StatsGranularity.HOURLY, filters),
            "top_ips": await svc.get_top_ips(start, end, filters, limit=10),
            "top_countries": await svc.get_top_countries(start, end, filters, limit=10),
            "top_cities": await svc.get_top_cities(start, end, filters, limit=10),
            "top_asns": await svc.get_top_asns(start, end, filters, limit=10),
        }


class TestExcludes:
    async def test_country_and_city_excludes_match_on_raw_and_cagg_paths(
        self, pg_engine, pg_session_maker, clean_tables
    ):
        locs = await seed_excludes(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        assert get_stats_granularity(EXCL_RAW_START, EXCL_RAW_END) == StatsGranularity.RAW
        assert get_stats_granularity(EXCL_LONG_START, NOW) == StatsGranularity.HOURLY

        for filters in (GeoEventFilters(country_codes_exclude=["NO"]), GeoEventFilters(cities_exclude=["Oslo"])):
            raw = await _all_aggregates(pg_session_maker, EXCL_RAW_START, EXCL_RAW_END, filters)
            cagg = await _all_aggregates(pg_session_maker, EXCL_LONG_START, NOW, filters)
            assert raw == cagg, filters

            rows, total = raw["grouped"]
            assert total == 2
            assert [(r.location_id, r.ip_address, r.event_count) for r in rows] == [
                (locs["se"], "198.51.100.1", 2),
                (locs["us"], "203.0.113.1", 1),
            ]
            summary = raw["summary"]
            assert (
                summary.total_events, summary.unique_ips, summary.unique_countries, summary.unique_cities
            ) == (3, 2, 2, 1)
            assert [
                (p.timestamp, p.total_events, p.unique_ips, p.unique_countries, p.unique_cities)
                for p in raw["time_series"]
            ] == [(EXCL_T, 2, 1, 1, 1), (EXCL_T + timedelta(hours=1), 1, 1, 1, 0)]
            assert [(r.ip_address, r.event_count) for r in raw["top_ips"]] == [
                ("198.51.100.1", 2), ("203.0.113.1", 1)
            ]
            assert [(c.country_code, c.event_count, c.unique_ips) for c in raw["top_countries"]] == [
                ("SE", 2, 1), ("US", 1, 1)
            ]
            assert [(c.city, c.event_count, c.unique_ips) for c in raw["top_cities"]] == [("Umea", 2, 1)]
            assert [(a.asn, a.event_count, a.unique_ips) for a in raw["top_asns"]] == [(64497, 3, 2)]
            assert cagg["top_asns"] != []

    async def test_city_exclude_keeps_locations_with_no_city(self, pg_session_maker, clean_tables):
        locs = await seed_excludes(pg_session_maker)
        async with pg_session_maker() as session:
            rows, _ = await GeoEventService(session=session).get_grouped_logs(
                EXCL_RAW_START, EXCL_RAW_END, GeoEventFilters(cities_exclude=["Oslo"]), limit=50, offset=0
            )
        us_rows = [r for r in rows if r.location_id == locs["us"]]
        assert [(r.ip_address, r.city, r.country_code) for r in us_rows] == [("203.0.113.1", None, "US")]

    async def test_top_cities_with_city_exclude_keeps_other_cities_and_no_null(
        self, pg_session_maker, clean_tables
    ):
        await seed_excludes(pg_session_maker)
        async with pg_session_maker() as session:
            cities = await GeoEventService(session=session).get_top_cities(
                EXCL_RAW_START, EXCL_RAW_END, GeoEventFilters(cities_exclude=["Oslo"]), limit=10
            )
        assert [c.city for c in cities] == ["Umea"]

    async def test_server_exclude_matches_the_other_server_on_a_long_range(
        self, pg_engine, pg_session_maker, clean_tables
    ):
        await seed_excludes(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        excluded = await _all_aggregates(
            pg_session_maker, EXCL_LONG_START, NOW, GeoEventFilters(servers_exclude=["web1"])
        )
        included = await _all_aggregates(
            pg_session_maker, EXCL_LONG_START, NOW, GeoEventFilters(servers=["web2"])
        )
        for name, result in excluded.items():
            assert result == included[name], name
        assert excluded["summary"].total_events == 3
        assert {r.ip_address for r in excluded["grouped"][0]} == {"192.0.2.2", "198.51.100.1"}

    async def test_excluding_every_country_returns_zeros(self, pg_engine, pg_session_maker, clean_tables):
        await seed_excludes(pg_session_maker)
        await refresh_caggs_range(
            pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)
        )
        filters = GeoEventFilters(country_codes_exclude=["NO", "SE", "US"])
        for start, end in ((EXCL_RAW_START, EXCL_RAW_END), (EXCL_LONG_START, NOW)):
            result = await _all_aggregates(pg_session_maker, start, end, filters)
            summary = result["summary"]
            assert (
                summary.total_events, summary.unique_ips, summary.unique_countries, summary.unique_cities
            ) == (0, 0, 0, 0)
            assert result["grouped"] == ([], 0)
            assert result["time_series"] == []
            for name in ("top_ips", "top_countries", "top_cities", "top_asns"):
                assert result[name] == [], name

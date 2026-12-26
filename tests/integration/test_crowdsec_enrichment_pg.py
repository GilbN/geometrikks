"""SecurityEnrichmentRepository bulk geo/request-count lookups on real TimescaleDB."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.security.repositories import SecurityEnrichmentRepository
from geometrikks.server.timescale import refresh_caggs_range
from tests.integration.geo_support import insert_events, insert_location

pytestmark = pytest.mark.anyio

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


def seed_access_log(session, *, ip: str, age: timedelta, **columns) -> None:
    session.add(AccessLog(
        timestamp=NOW - age, ip_address=ip, method="GET", url="/x",
        status_code=200, bytes_sent=1000, request_time=0.01, **columns,
    ))


async def test_enrich_counts_and_latest_geo(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        # 1.2.3.4: three requests in the last 24h, one older; latest geo wins
        seed_access_log(
            session, ip="1.2.3.4", age=timedelta(hours=1),
            country_code="NO", country_name="Norway", city="Oslo",
        )
        seed_access_log(
            session, ip="1.2.3.4", age=timedelta(hours=5),
            country_code="SE", country_name="Sweden", city="Stockholm",
        )
        seed_access_log(session, ip="1.2.3.4", age=timedelta(hours=10))
        seed_access_log(
            session, ip="1.2.3.4", age=timedelta(days=3),
            country_code="DK", country_name="Denmark", city="Copenhagen",
        )
        # 5.6.7.8: only old traffic; geo known, 24h count zero
        seed_access_log(
            session, ip="5.6.7.8", age=timedelta(days=2),
            country_code="DE", country_name="Germany", city="Berlin",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        result = await repo.enrich(["1.2.3.4", "5.6.7.8", "9.9.9.9"])

    assert set(result) == {"1.2.3.4", "5.6.7.8"}

    first = result["1.2.3.4"]
    assert first.request_count_24h == 3
    assert first.country_code == "NO"
    assert first.country_name == "Norway"
    assert first.city == "Oslo"

    second = result["5.6.7.8"]
    assert second.request_count_24h == 0
    assert second.country_code == "DE"
    assert second.city == "Berlin"


async def test_enrich_skips_non_ip_values(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        seed_access_log(
            session, ip="1.2.3.4", age=timedelta(hours=1),
            country_code="NO", country_name="Norway", city="Oslo",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        # Range/Country/AS decision values must be skipped, not crash INET binds
        result = await repo.enrich(["10.0.0.0/24", "US", "AS12345", "1.2.3.4"])

    assert set(result) == {"1.2.3.4"}


async def test_enrich_handles_ipv6(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        seed_access_log(
            session, ip="2001:db8::1", age=timedelta(hours=2),
            country_code="NL", country_name="Netherlands", city="Amsterdam",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        result = await repo.enrich(["2001:db8::1"])

    assert result["2001:db8::1"].request_count_24h == 1
    assert result["2001:db8::1"].country_code == "NL"


async def seed_geo_event(session, *, ip: str, age: timedelta, lat: float, lon: float,
                         city: str, country_code: str, server: str = "it-test") -> None:
    location = await insert_location(
        session, geohash=f"gh{abs(hash((ip, city))) % 10**10}", latitude=lat, longitude=lon,
        country_code=country_code, country_name=country_code, city=city,
    )
    await insert_events(session, ts=NOW - age, ip=ip, server=server, location_id=location)


async def test_locations_returns_latest_coordinates_per_ip(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await seed_geo_event(
            session, ip="1.2.3.4", age=timedelta(hours=2),
            lat=59.91, lon=10.79, city="Oslo", country_code="NO",
        )
        await seed_geo_event(
            session, ip="5.6.7.8", age=timedelta(days=2),
            lat=52.52, lon=13.40, city="Berlin", country_code="DE",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        result = await repo.locations(["1.2.3.4", "5.6.7.8", "9.9.9.9", "10.0.0.0/24"])

    by_ip = {loc.ip: loc for loc in result}
    assert set(by_ip) == {"1.2.3.4", "5.6.7.8"}
    assert by_ip["1.2.3.4"].latitude == 59.91
    assert by_ip["1.2.3.4"].longitude == 10.79
    assert by_ip["1.2.3.4"].city == "Oslo"
    assert by_ip["1.2.3.4"].country_code == "NO"
    assert by_ip["5.6.7.8"].city == "Berlin"


async def test_locations_respects_explicit_time_window(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await seed_geo_event(
            session, ip="1.2.3.4", age=timedelta(hours=2),
            lat=59.91, lon=10.79, city="Oslo", country_code="NO",
        )
        # before the window
        await seed_geo_event(
            session, ip="5.6.7.8", age=timedelta(days=2),
            lat=52.52, lon=13.40, city="Berlin", country_code="DE",
        )
        # after the window
        await seed_geo_event(
            session, ip="9.9.9.9", age=timedelta(minutes=10),
            lat=48.85, lon=2.35, city="Paris", country_code="FR",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        result = await repo.locations(
            ["1.2.3.4", "5.6.7.8", "9.9.9.9"],
            start=NOW - timedelta(hours=24),
            end=NOW - timedelta(hours=1),
        )

    assert [loc.ip for loc in result] == ["1.2.3.4"]


async def test_locations_over_30d_serve_from_daily_cagg(pg_session_maker, clean_tables):
    async with pg_session_maker() as session:
        await seed_geo_event(
            session, ip="1.2.3.4", age=timedelta(days=35),
            lat=59.91, lon=10.79, city="Oslo", country_code="NO",
        )
        # newer event elsewhere: latest location must win
        await seed_geo_event(
            session, ip="1.2.3.4", age=timedelta(days=5),
            lat=48.85, lon=2.35, city="Paris", country_code="FR",
        )
        await session.commit()

        repo = SecurityEnrichmentRepository(session=session)
        result = await repo.locations(
            ["1.2.3.4"],
            start=NOW - timedelta(days=40),
            end=NOW,
        )

    (loc,) = result
    assert loc.city == "Paris"


async def test_banned_map_filters_before_location_choice_and_excludes_end(
    pg_session_maker, clean_tables,
):
    async with pg_session_maker() as session:
        for ip, age, city, country, server in [
            ("192.0.2.1", timedelta(hours=2), "Oslo", "NO", "a.test"),
            ("192.0.2.1", timedelta(hours=1), "Paris", "FR", "b.test"),
            ("192.0.2.2", timedelta(0), "Oslo", "NO", "a.test"),
            ("192.0.2.3", timedelta(hours=3), "Bergen", "NO", "b.test"),
            ("192.0.2.4", timedelta(days=40, minutes=40), "Trondheim", "NO", "a.test"),
        ]:
            await seed_geo_event(session, ip=ip, age=age, lat=59, lon=10,
                                 city=city, country_code=country, server=server)
        await session.commit()
        repo = SecurityEnrichmentRepository(session)
        result = await repo.locations([f"192.0.2.{i}" for i in range(1, 5)],
            start=NOW - timedelta(days=40, minutes=30), end=NOW,
            servers=["a.test"], country_codes=["NO"], cities=["Oslo", "Trondheim"])
    assert [(row.ip, row.city, row.event_count) for row in result] == [("192.0.2.1", "Oslo", 1)]


@pytest.mark.parametrize(("days", "view"), [(5, "ip_location_hourly_stats"), (40, "ip_location_daily_stats")])
async def test_banned_map_combines_materialized_buckets_with_raw_edges(
    pg_engine, pg_session_maker, clean_tables, days, view,
):
    start = NOW - timedelta(days=days, minutes=30)
    end = NOW - timedelta(minutes=10)
    async with pg_session_maker() as session:
        for i, age in enumerate([
            timedelta(days=days, minutes=31), timedelta(days=days, minutes=29),
            timedelta(days=2), timedelta(minutes=11), timedelta(minutes=10),
        ], start=1):
            await seed_geo_event(session, ip=f"192.0.2.{i}", age=age, lat=59, lon=10,
                                 city=f"City{i}", country_code="NO", server="a.test")
        await session.commit()
    assert not await refresh_caggs_range(
        pg_engine, start=start - timedelta(days=1), end=NOW, caggs=[view], force=True,
    )
    async with pg_session_maker() as session:
        # Only the requested aggregate can still supply the middle row.
        await session.execute(text("DELETE FROM geo_events WHERE ip_address = '192.0.2.3'"))
        ips = [f"192.0.2.{i}" for i in range(1, 6)]
        result = await SecurityEnrichmentRepository(session).locations(ips, start=start, end=end)
    assert [(row.ip, row.event_count) for row in result] == [("192.0.2.2", 1), ("192.0.2.3", 1), ("192.0.2.4", 1)]


async def test_banned_map_server_filter_ignores_unfilled_aggregate_history(
    pg_engine, pg_session_maker, clean_tables,
):
    """Buckets older than the server backfill carry NULL server arrays;
    a source filter must still find the IP by reading raw events."""
    async with pg_session_maker() as session:
        await seed_geo_event(session, ip="192.0.2.1", age=timedelta(days=2),
                             lat=59, lon=10, city="Oslo", country_code="NO")
        await session.commit()
    assert not await refresh_caggs_range(pg_engine, start=NOW-timedelta(days=6), end=NOW,
        caggs=["ip_location_hourly_stats"], force=True)
    async with pg_engine.begin() as conn:
        table = (await conn.execute(text("""
            SELECT format('%I.%I', materialization_hypertable_schema, materialization_hypertable_name)
            FROM timescaledb_information.continuous_aggregates
            WHERE view_name = 'ip_location_hourly_stats'
        """))).scalar_one()
        await conn.execute(text(f"UPDATE {table} SET server_hits = NULL, servers = NULL"))
    async with pg_session_maker() as session:
        repo = SecurityEnrichmentRepository(session)
        start = NOW - timedelta(days=5)
        found = await repo.locations(["192.0.2.1"], start=start, end=NOW, servers=["it-test"])
        assert [r.ip for r in found] == ["192.0.2.1"]
        assert await repo.locations(["192.0.2.1"], start=start, end=NOW, servers=["other"]) == []
        assert len(await repo.locations(["192.0.2.1"], start=start, end=NOW)) == 1

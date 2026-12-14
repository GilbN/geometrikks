"""excludeMutedIps on Access Logs, Geo Logs and the Geo Logs map, against real TimescaleDB through asyncpg."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import structlog
from litestar.testing import AsyncTestClient
from sqlalchemy import text

from geometrikks.server.core import create_app
from geometrikks.server.logging import ensure_default_configuration
from geometrikks.server.timescale import refresh_caggs_range
from tests.integration.test_drop_snapshot_pg import build_settings
from tests.integration.test_geo_logs_pg import _insert_location

pytestmark = pytest.mark.anyio

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
SEED_HOUR = NOW - timedelta(days=2)
WEEK = {"fromTimestamp": (NOW - timedelta(days=7)).isoformat(), "toTimestamp": NOW.isoformat()}
RECENT = {
    "fromTimestamp": (NOW - timedelta(hours=6)).isoformat(),
    "toTimestamp": (NOW + timedelta(hours=1)).isoformat(),
}
MUTED = "203.0.113.7"
MAPPED = "::ffff:203.0.113.7"
FLAG = {"excludeMutedIps": "true"}

# (ip, location key, asn, hits)
TRAFFIC = [
    ("198.51.100.1", "no", 64500, 3),
    ("198.51.100.2", "se", 64501, 2),
    (MUTED, "no", 64500, 4),
    (MAPPED, "no", 64500, 1),
]
UNLISTED_ROWS = 5


@pytest.fixture()
def _reset_structlog_after_app():
    """Undo the StructlogPlugin's global configuration (see test_app_factory)."""
    yield
    structlog.reset_defaults()
    ensure_default_configuration()


@pytest.fixture()
async def client(migrated_database_url: str, _reset_structlog_after_app):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as test_client:
        yield test_client


async def _seed(pg_session_maker, pg_engine, moment: datetime) -> None:
    async with pg_session_maker() as session:
        locations = {
            "no": await _insert_location(
                session, geohash="mutno", latitude=59.91, longitude=10.75,
                country_code="NO", country_name="Norway", city="Oslo",
            ),
            "se": await _insert_location(
                session, geohash="mutse", latitude=63.83, longitude=20.26,
                country_code="SE", country_name="Sweden", city="Umea",
            ),
        }
        for index, (ip, location, asn, hits) in enumerate(TRAFFIC):
            for hit in range(hits):
                timestamp = moment + timedelta(minutes=index * 5 + hit)
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                        "autonomous_system_number, autonomous_system_organization) "
                        "VALUES (:ts, :ip, 'web1', :loc, :asn, 'Org')"
                    ),
                    {"ts": timestamp, "ip": ip, "loc": locations[location], "asn": asn},
                )
                await session.execute(
                    text(
                        "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent, "
                        "user_agent) VALUES (:ts, :ip, 'GET', '/a', 200, 100, 'ua/1.0')"
                    ),
                    {"ts": timestamp, "ip": ip},
                )
        await session.commit()
    failed = await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1))
    assert failed == []


@pytest.fixture(params=["aggregate", "raw"])
async def traffic(request, pg_engine, pg_session_maker, clean_tables, clean_muted_ips):
    """Seeded two days back (read through the aggregates) or three hours back (read raw); returns the window."""
    if request.param == "aggregate":
        await _seed(pg_session_maker, pg_engine, SEED_HOUR)
        return WEEK
    await _seed(pg_session_maker, pg_engine, NOW - timedelta(hours=3))
    return RECENT


async def mute(client: AsyncTestClient, network: str = MUTED + "/32") -> None:
    assert (await client.post("/api/v1/muted-ips/", json={"network": network})).status_code == 201


async def get(client: AsyncTestClient, path: str, window: dict, **extra) -> dict:
    response = await client.get(f"/api/v1{path}", params={**window, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def test_overview_excludes_muted_clients_but_keeps_unidentified_lines(client, traffic, pg_session_maker):
    await mute(client, "203.0.113.0/24")
    window = {"startDate": traffic["fromTimestamp"], "endDate": traffic["toTimestamp"]}
    start = datetime.fromisoformat(window["startDate"])
    async with pg_session_maker() as session:
        for ip in (MAPPED, None):
            await session.execute(
                text("INSERT INTO access_log_debug (created_at, ip_address, raw_line, is_malformed) "
                     "VALUES (:at, :ip, 'bad line', true)"),
                {"at": start + timedelta(hours=1), "ip": ip},
            )
        for ip in (MUTED, "198.51.100.1"):
            await session.execute(
                text("INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent) "
                     "VALUES (:at, :ip, 'GET', '/', 200, 20)"),
                {"at": start - timedelta(hours=1), "ip": ip},
            )
        await session.commit()

    summary = await get(client, "/analytics/summary", window, comparePrevious="true", **FLAG)
    current = summary["currentPeriod"]
    assert current["totalRequests"] == current["totalGeoEvents"] == UNLISTED_ROWS
    assert current["uniqueIps"] == 2
    assert current["malformedRequests"] == 1
    assert summary["previousPeriod"]["totalRequests"] == 1
    geo = await get(client, "/analytics/geo-time-series", window, **FLAG)
    assert sum(point["totalGeoEvents"] for point in geo["data"]) == UNLISTED_ROWS
    malformed = await get(client, "/analytics/malformed-time-series", window, **FLAG)
    assert sum(point["malformedRequests"] for point in malformed["data"]) == 1
    origins = await get(client, "/geo-locations/traffic-origins", traffic, **FLAG)
    assert origins["events"] == UNLISTED_ROWS
    assert [row["eventCount"] for row in origins["topCountries"]] == [3, 2]
    unfiltered = await get(client, "/analytics/summary", window)
    assert unfiltered["currentPeriod"]["totalRequests"] == 10
    assert unfiltered["currentPeriod"]["malformedRequests"] == 2


async def test_access_logs_drop_the_muted_ip_and_count_only_the_rest(client, traffic):
    await mute(client)
    body = await get(client, "/access-logs/", {}, **FLAG)
    assert body["total"] == UNLISTED_ROWS
    assert {item["ipAddress"] for item in body["items"]} == {"198.51.100.1", "198.51.100.2"}
    unfiltered = await get(client, "/access-logs/", {})
    assert unfiltered["total"] == 10


async def test_access_logs_include_wins(client, traffic):
    await mute(client)
    body = await get(client, "/access-logs/", {}, ipAddressIn=MUTED, **FLAG)
    assert body["total"] == 5
    assert {item["ipAddress"] for item in body["items"]} == {MUTED, MAPPED}


async def test_geo_logs_endpoints_drop_the_muted_ip(client, traffic):
    await mute(client)
    base = traffic

    summary = await get(client, "/geo-events/summary", base, **FLAG)
    assert summary["currentPeriod"]["totalEvents"] == UNLISTED_ROWS
    assert summary["currentPeriod"]["uniqueIps"] == 2
    logs = await get(client, "/geo-events/logs", base, **FLAG)
    assert {item["ipAddress"]: item["eventCount"] for item in logs["items"]} == {"198.51.100.1": 3, "198.51.100.2": 2}
    series = await get(client, "/geo-events/time-series", base, **FLAG)
    assert sum(point["totalEvents"] for point in series["data"]) == UNLISTED_ROWS
    ips = await get(client, "/geo-events/top-ips", base, **FLAG)
    assert {item["ipAddress"]: item["eventCount"] for item in ips["items"]} == {"198.51.100.1": 3, "198.51.100.2": 2}
    countries = await get(client, "/geo-events/top-countries", base, **FLAG)
    assert {item["countryCode"]: (item["eventCount"], item["uniqueIps"]) for item in countries["items"]} == {
        "NO": (3, 1),
        "SE": (2, 1),
    }
    cities = await get(client, "/geo-events/top-cities", base, **FLAG)
    assert {item["city"]: item["eventCount"] for item in cities["items"]} == {"Oslo": 3, "Umea": 2}
    asns = await get(client, "/geo-events/top-asns", base, **FLAG)
    assert {item["asn"]: item["eventCount"] for item in asns["items"]} == {64500: 3, 64501: 2}
    geojson = await get(client, "/geo-locations/geojson", base, **FLAG)
    assert {feature["properties"]["city"]: feature["properties"]["eventCount"] for feature in geojson["features"]} == {
        "Oslo": 3,
        "Umea": 2,
    }
    assert geojson["stats"]["events"] == UNLISTED_ROWS


async def test_the_flag_off_keeps_everything(client, traffic):
    await mute(client)
    ips = await get(client, "/geo-events/top-ips", traffic)
    assert {item["ipAddress"]: item["eventCount"] for item in ips["items"]} == {
        "198.51.100.1": 3, "198.51.100.2": 2, MUTED: 4, MAPPED: 1,
    }
    assert (await get(client, "/geo-locations/geojson", traffic))["stats"]["events"] == 10


async def test_geo_ip_include_wins(client, traffic):
    await mute(client)
    ips = await get(client, "/geo-events/top-ips", traffic, ipAddressIn=MUTED, **FLAG)
    assert {item["ipAddress"]: item["eventCount"] for item in ips["items"]} == {MUTED: 4, MAPPED: 1}


async def test_geojson_include_wins(client, traffic):
    await mute(client)
    geojson = await get(client, "/geo-locations/geojson", traffic, ipAddressIn=MUTED, **FLAG)
    assert [(feature["properties"]["city"], feature["properties"]["eventCount"]) for feature in geojson["features"]] == [
        ("Oslo", 5)
    ]


async def test_an_empty_list_matches_the_flag_off_answer(client, traffic):
    for path in ("/geo-events/summary", "/geo-events/time-series", "/geo-events/top-ips", "/geo-events/top-cities"):
        assert await get(client, path, traffic, **FLAG) == await get(client, path, traffic)


async def test_geojson_drops_fully_muted_location_and_matches_server_country_and_cidr_filters(
    client, pg_engine, pg_session_maker, clean_tables, clean_muted_ips
):
    async with pg_session_maker() as session:
        oslo = await _insert_location(
            session, geohash="mutno2", latitude=59.91, longitude=10.75,
            country_code="NO", country_name="Norway", city="Oslo",
        )
        umea = await _insert_location(
            session, geohash="mutse2", latitude=63.83, longitude=20.26,
            country_code="SE", country_name="Sweden", city="Umea",
        )
        cph = await _insert_location(
            session, geohash="mutdk", latitude=55.68, longitude=12.57,
            country_code="DK", country_name="Denmark", city="Copenhagen",
        )
        events = [
            ("198.51.100.1", "web1", oslo, 3),
            ("198.51.100.2", "web2", umea, 2),
            (MUTED, "web1", oslo, 4),
            (MUTED, "web1", cph, 5),
            (MAPPED, "web1", cph, 2),
        ]
        for index, (ip, server, loc_id, hits) in enumerate(events):
            for hit in range(hits):
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                        "autonomous_system_number, autonomous_system_organization) "
                        "VALUES (:ts, :ip, :server, :loc, 64500, 'Org')"
                    ),
                    {"ts": SEED_HOUR + timedelta(minutes=index * 10 + hit), "ip": ip, "server": server, "loc": loc_id},
                )
        await session.commit()
    assert await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)) == []

    await mute(client, MUTED + "/32")
    geojson = await get(client, "/geo-locations/geojson", WEEK, **FLAG)
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in geojson["features"]] == [
        ("Oslo", 3),
        ("Umea", 2),
    ]
    assert geojson["stats"]["events"] == 5

    # Country filter + muted stays on CAGG and exercises _location_subquery_sql on ip_location_*_stats
    by_country = await get(client, "/geo-locations/geojson", WEEK, countryCode="NO", **FLAG)
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in by_country["features"]] == [("Oslo", 3)]

    # Daily (> 30d) CAGG subtraction path
    window_40d = {"fromTimestamp": (NOW - timedelta(days=40)).isoformat(), "toTimestamp": NOW.isoformat()}
    daily = await get(client, "/geo-locations/geojson", window_40d, **FLAG)
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in daily["features"]] == [
        ("Oslo", 3),
        ("Umea", 2),
    ]

    # serverIn + muted routes to RAW and excludes web2's Umea rows
    with_server = await get(client, "/geo-locations/geojson", WEEK, serverIn="web1", **FLAG)
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in with_server["features"]] == [("Oslo", 3)]

    # CIDR subnet uses btree-indexable range bounds on ip_location_*_stats
    existing = (await client.get("/api/v1/muted-ips/")).json()
    for entry in existing:
        assert (await client.delete(f"/api/v1/muted-ips/{entry['id']}")).status_code == 204
    await mute(client, "203.0.113.0/24")
    cidr_geojson = await get(client, "/geo-locations/geojson", WEEK, **FLAG)
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in cidr_geojson["features"]] == [
        ("Oslo", 3),
        ("Umea", 2),
    ]


async def test_geojson_per_bucket_subtraction_does_not_over_subtract_when_ip_cagg_has_older_history(
    client, pg_engine, pg_session_maker, clean_tables, clean_muted_ips
):
    old_day = NOW - timedelta(days=20)
    recent_day = NOW - timedelta(days=3)
    window_40d = {"fromTimestamp": (NOW - timedelta(days=40)).isoformat(), "toTimestamp": NOW.isoformat()}
    async with pg_session_maker() as session:
        oslo = await _insert_location(
            session, geohash="mutno3", latitude=59.91, longitude=10.75,
            country_code="NO", country_name="Norway", city="Oslo",
        )
        # Old day: 10 muted hits; recent day: 3 unmuted + 2 muted hits
        for idx in range(10):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                    "autonomous_system_number, autonomous_system_organization) "
                    "VALUES (:ts, :ip, 'web1', :loc, 64500, 'Org')"
                ),
                {"ts": old_day + timedelta(minutes=idx), "ip": MUTED, "loc": oslo},
            )
        for idx, ip in enumerate(["198.51.100.1", "198.51.100.1", "198.51.100.1", MUTED, MUTED]):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                    "autonomous_system_number, autonomous_system_organization) "
                    "VALUES (:ts, :ip, 'web1', :loc, 64500, 'Org')"
                ),
                {"ts": recent_day + timedelta(minutes=idx), "ip": ip, "loc": oslo},
            )
        await session.commit()

    # Materialize both CAGGs across the full window, then drop only the old bucket from location_daily_stats
    # (simulating a location_daily_stats rebuild with shorter history than ip_location_daily_stats).
    assert await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=25), end=NOW + timedelta(hours=1)) == []
    async with pg_engine.begin() as conn:
        await conn.execute(
            text("SELECT drop_chunks('location_daily_stats', older_than => CAST(:cutoff AS timestamptz))"),
            {"cutoff": NOW - timedelta(days=10)},
        )

    await mute(client, MUTED + "/32")
    geojson = await get(client, "/geo-locations/geojson", window_40d, **FLAG)
    # Without per-bucket join, recent_day's 5 events minus (10 + 2) muted events would hide Oslo.
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in geojson["features"]] == [("Oslo", 3)]


async def test_geojson_falls_back_to_raw_when_location_cagg_has_older_bucket_in_same_chunk(
    client, pg_engine, pg_session_maker, clean_tables, clean_muted_ips
):
    # Two days inside the same 10-day materialization chunk:
    # earlier_day has ONLY muted events in Copenhagen; later_day has unmuted events in Oslo.
    # location_daily_stats is refreshed over both days while ip_location_daily_stats is
    # refreshed over only later_day, so both share the same physical chunk start yet
    # ip_location_daily_stats lacks earlier_day.
    earlier_day = NOW.replace(hour=12, minute=0, second=0, microsecond=0) - timedelta(days=5)
    later_day = earlier_day + timedelta(days=2)
    window_40d = {"fromTimestamp": (NOW - timedelta(days=40)).isoformat(), "toTimestamp": NOW.isoformat()}
    async with pg_session_maker() as session:
        oslo = await _insert_location(
            session, geohash="mutno4", latitude=59.91, longitude=10.75,
            country_code="NO", country_name="Norway", city="Oslo",
        )
        cph = await _insert_location(
            session, geohash="mutdk4", latitude=55.68, longitude=12.57,
            country_code="DK", country_name="Denmark", city="Copenhagen",
        )
        for idx in range(4):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                    "autonomous_system_number, autonomous_system_organization) "
                    "VALUES (:ts, :ip, 'web1', :loc, 64500, 'Org')"
                ),
                {"ts": earlier_day + timedelta(minutes=idx), "ip": MUTED, "loc": cph},
            )
        for idx in range(3):
            await session.execute(
                text(
                    "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                    "autonomous_system_number, autonomous_system_organization) "
                    "VALUES (:ts, '198.51.100.1', 'web1', :loc, 64500, 'Org')"
                ),
                {"ts": later_day + timedelta(minutes=idx), "loc": oslo},
            )
        await session.commit()

    # Refresh location_daily_stats over both days, but ip_location_daily_stats only from later_day.
    async with pg_engine.connect() as conn:
        autocommit = await conn.execution_options(isolation_level="AUTOCOMMIT")
        await autocommit.execute(
            text(
                "CALL refresh_continuous_aggregate('location_daily_stats', "
                "CAST(:start AS timestamptz), CAST(:end AS timestamptz))"
            ),
            {"start": earlier_day - timedelta(days=1), "end": NOW},
        )
        await autocommit.execute(
            text(
                "CALL refresh_continuous_aggregate('ip_location_daily_stats', "
                "CAST(:start AS timestamptz), CAST(:end AS timestamptz))"
            ),
            {"start": later_day - timedelta(hours=12), "end": NOW},
        )

    await mute(client, MUTED + "/32")
    geojson = await get(client, "/geo-locations/geojson", window_40d, **FLAG)
    # Must fall back to raw instead of leaking muted-only Copenhagen from earlier_day.
    assert [(f["properties"]["city"], f["properties"]["eventCount"]) for f in geojson["features"]] == [("Oslo", 3)]


async def test_access_logs_timeline_subtracts_muted_hosts_and_matches_cidr_fallback(
    client, pg_session_maker, clean_tables, clean_muted_ips
):
    mixed_hour = SEED_HOUR
    muted_only_hour = SEED_HOUR + timedelta(hours=1)
    async with pg_session_maker() as session:
        rows = [
            (mixed_hour, "198.51.100.1", 200, 3),
            (mixed_hour, MUTED, 404, 4),
            (mixed_hour, MAPPED, 500, 1),
            (muted_only_hour, MUTED, 200, 5),
        ]
        for index, (hour, ip, status, hits) in enumerate(rows):
            for hit in range(hits):
                await session.execute(
                    text(
                        "INSERT INTO access_logs (timestamp, ip_address, method, url, status_code, bytes_sent) "
                        "VALUES (:ts, :ip, 'GET', '/a', :status, 100)"
                    ),
                    {"ts": hour + timedelta(minutes=index * 5 + hit), "ip": ip, "status": status},
                )
        await session.commit()

    await mute(client, MUTED + "/32")
    single_host = await get(client, "/access-logs/timeline", WEEK, **FLAG)
    non_empty = [b for b in single_host["buckets"] if b["totalRequests"] > 0]
    assert len(non_empty) == 1
    assert non_empty[0]["totalRequests"] == 3
    assert non_empty[0]["status2xx"] == 3
    assert non_empty[0]["status4xx"] == 0
    assert non_empty[0]["status5xx"] == 0

    existing = (await client.get("/api/v1/muted-ips/")).json()
    for entry in existing:
        assert (await client.delete(f"/api/v1/muted-ips/{entry['id']}")).status_code == 204
    await mute(client, "203.0.113.0/24")
    cidr_timeline = await get(client, "/access-logs/timeline", WEEK, **FLAG)
    assert cidr_timeline["buckets"] == single_host["buckets"]


@pytest.mark.parametrize("path", ["aggregate", "raw"])
async def test_geojson_excludes_keep_nulls_and_respect_the_mute(
    path, client, pg_engine, pg_session_maker, clean_tables, clean_muted_ips
):
    moment, window = (SEED_HOUR, WEEK) if path == "aggregate" else (NOW - timedelta(hours=3), RECENT)
    async with pg_session_maker() as session:
        oslo = await _insert_location(
            session, geohash="exclno", latitude=59.91, longitude=10.75,
            country_code="NO", country_name="Norway", city="Oslo",
        )
        umea = await _insert_location(
            session, geohash="exclse", latitude=63.83, longitude=20.26,
            country_code="SE", country_name="Sweden", city="Umea",
        )
        no_city = await _insert_location(
            session, geohash="exclus", latitude=37.75, longitude=-97.82,
            country_code="US", country_name="United States", city=None,
        )
        events = [
            ("198.51.100.1", "web1", oslo, 3),
            (MUTED, "web1", oslo, 4),
            ("198.51.100.2", "web2", umea, 2),
            (MUTED, "web2", umea, 1),
            ("198.51.100.3", "web2", no_city, 2),
        ]
        for index, (ip, server, location_id, hits) in enumerate(events):
            for hit in range(hits):
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                        "autonomous_system_number, autonomous_system_organization) "
                        "VALUES (:ts, :ip, :server, :loc, 64496, 'Org')"
                    ),
                    {"ts": moment + timedelta(minutes=index * 5 + hit), "ip": ip, "server": server, "loc": location_id},
                )
        await session.commit()
    if path == "aggregate":
        assert await refresh_caggs_range(pg_engine, start=NOW - timedelta(days=4), end=NOW + timedelta(hours=1)) == []

    def counts(geojson: dict) -> dict:
        return {feature["properties"]["city"]: feature["properties"]["eventCount"] for feature in geojson["features"]}

    await mute(client)
    without_web1 = await get(client, "/geo-locations/geojson", window, serverNotIn="web1")
    assert counts(without_web1) == {"Umea": 3, None: 2}
    assert without_web1["stats"]["events"] == 5

    without_web1_muted = await get(client, "/geo-locations/geojson", window, serverNotIn="web1", **FLAG)
    assert counts(without_web1_muted) == {"Umea": 2, None: 2}
    assert without_web1_muted["stats"]["events"] == 4

    without_norway = await get(client, "/geo-locations/geojson", window, countryCodeNotIn="NO", **FLAG)
    assert counts(without_norway) == {"Umea": 2, None: 2}

    without_oslo = await get(client, "/geo-locations/geojson", window, cityNotIn="Oslo")
    assert counts(without_oslo) == {"Umea": 3, None: 2}

    without_oslo_muted = await get(client, "/geo-locations/geojson", window, cityNotIn="Oslo", **FLAG)
    assert counts(without_oslo_muted) == {"Umea": 2, None: 2}

    contradiction = await get(client, "/geo-locations/geojson", window, serverIn="web2", serverNotIn="web2")
    assert contradiction["features"] == []

    summary = await get(
        client, "/geo-events/summary", window, comparePrevious="true", countryCodeNotIn=["NO", "SE", "US"]
    )
    assert summary["currentPeriod"] == {"totalEvents": 0, "uniqueIps": 0, "uniqueCountries": 0, "uniqueCities": 0}
    assert summary["previousPeriod"] is None

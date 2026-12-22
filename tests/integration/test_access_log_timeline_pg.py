"""The access log timeline counts what the list counts, filter by filter, on real TimescaleDB."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from zoneinfo import ZoneInfo

import pytest
import structlog
from litestar.testing import AsyncTestClient
from sqlalchemy import text

from geometrikks.config.settings import AbuseIpdbSettings
from geometrikks.domain.abuseipdb.repositories import AbuseIpdbBlacklistRepository
from geometrikks.domain.logs import sorting
from geometrikks.server.core import create_app
from geometrikks.server.logging import ensure_default_configuration
from tests.integration.test_drop_snapshot_pg import build_settings

pytestmark = pytest.mark.anyio

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
# Starts and ends inside an hour, so whole-hour counting would show at both edges.
START = NOW - timedelta(hours=20, minutes=30)
END = NOW - timedelta(hours=2, minutes=30)
RANGE = {"fromTimestamp": START.isoformat(), "toTimestamp": END.isoformat()}
MUTED = "203.0.113.7"

# (minutes after START, ip, method, url, referrer, host, status, server, log format, country, city, asn)
LINES = [
    (-10, "198.51.100.1", "GET", "/before", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
    (0, "198.51.100.1", "GET", "/edge-start", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
    (5, "198.51.100.2", "POST", "/login", "https://ref.example/", "a.example", 401, "web2", "traefik", "SE", "Umea", 64501),
    (70, "198.51.100.3", "GET", "/Search?q=1", None, "b.example", 404, None, "nginx", "NO", "Bergen", None),
    (200, "198.51.100.4", "DELETE", "/api/x", None, None, 503, "web1", "caddy", None, None, 64502),
    (300, "2001:db8::5", "GET", "/feed.xml", None, "b.example", 301, "web2", "traefik", "DE", "Berlin", 64500),
    (420, MUTED, "GET", "/", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
    (421, "::ffff:203.0.113.7", "GET", "/", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
    (600, "198.51.100.6", "PUT", "/api/y", "https://search.example/?q=feed", "c.example", 500, "web1", "nginx", "US", None, 64503),
    (900, "198.51.100.7", "GET", "/x", None, "a.example", 101, "web2", "nginx", "NO", "Oslo", 64500),
    (1080, "198.51.100.8", "GET", "/edge-end", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
    (1090, "198.51.100.9", "GET", "/after", None, "a.example", 200, "web1", "nginx", "NO", "Oslo", 64500),
]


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


@pytest.fixture()
async def lines(pg_session_maker, clean_tables, clean_muted_ips) -> None:
    async with pg_session_maker() as session:
        for minutes, ip, method, url, referrer, host, status, server, log_format, country, city, asn in LINES:
            await session.execute(
                text(
                    "INSERT INTO access_logs (timestamp, ip_address, method, url, referrer, host, status_code, "
                    "bytes_sent, user_agent, server, log_format, country_code, city, autonomous_system_number) "
                    "VALUES (:ts, :ip, :method, :url, :referrer, :host, :status, 100, 'ua/1.0', :server, "
                    ":log_format, :country, :city, :asn)"
                ),
                {
                    "ts": START + timedelta(minutes=minutes), "ip": ip, "method": method, "url": url,
                    "referrer": referrer, "host": host, "status": status, "server": server,
                    "log_format": log_format, "country": country, "city": city, "asn": asn,
                },
            )
        await session.commit()


async def get(client: AsyncTestClient, path: str, params: dict) -> dict:
    response = await client.get(f"/api/v1/access-logs{path}", params=params)
    assert response.status_code == 200, response.text
    return response.json()


FILTERS = {
    "none": {},
    "search": {"searchString": "search"},
    "search case-sensitive": {"searchString": "Search", "searchIgnoreCase": "false"},
    "server": {"serverIn": "web2"},
    "server excluded": {"serverNotIn": "web1"},
    "method": {"methodIn": ["POST", "DELETE"]},
    "status": {"statusIn": [500, 503]},
    "log format": {"logFormatIn": "traefik"},
    "host": {"hostIn": "b.example"},
    "host excluded": {"hostNotIn": "a.example"},
    "country": {"countryCodeIn": "NO"},
    "city": {"cityIn": ["Oslo", "Umea"]},
    "ip": {"ipAddressIn": "198.51.100.0/30"},
    "ip excluded": {"ipAddressNotIn": "198.51.100.1"},
    "asn": {"asnIn": 64500},
    "asn excluded": {"asnNotIn": 64500},
    "muted": {"excludeMutedIps": "true"},
    "muted, ip include wins": {"excludeMutedIps": "true", "ipAddressIn": MUTED},
    "combined": {"methodIn": "GET", "countryCodeIn": "NO", "excludeMutedIps": "true", "searchString": "edge"},
}


@pytest.mark.parametrize("params", FILTERS.values(), ids=FILTERS.keys())
async def test_timeline_total_matches_the_list(client, lines, params) -> None:
    assert (await client.post("/api/v1/muted-ips/", json={"network": f"{MUTED}/32"})).status_code == 201
    listed = await get(client, "/", {**RANGE, **params, "pageSize": 500})
    timeline = await get(client, "/timeline", {**RANGE, **params})
    buckets = timeline["buckets"]
    assert sum(bucket["totalRequests"] for bucket in buckets) == listed["total"]
    by_class = {
        key: sum(1 for item in listed["items"] if int(key[6]) * 100 <= item["statusCode"] < int(key[6]) * 100 + 100)
        for key in ("status2xx", "status3xx", "status4xx", "status5xx")
    }
    assert {key: sum(bucket[key] for bucket in buckets) for key in by_class} == by_class


async def test_other_status_only_matches_the_flow_drill_down(client, lines) -> None:
    params = {**RANGE, "otherStatusOnly": "true"}
    listed = await get(client, "/", params)
    assert [row["statusCode"] for row in listed["items"]] == [101]
    timeline = await get(client, "/timeline", params)
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == 1
    assert (await get(client, "/", {**params, "statusNotIn": 101}))["total"] == 0


async def test_timeline_drops_excluded_statuses_and_countries(client, lines) -> None:
    unfiltered = await get(client, "/timeline", RANGE)
    unfiltered_total = sum(bucket["totalRequests"] for bucket in unfiltered["buckets"])
    without_101 = await get(client, "/timeline", {**RANGE, "statusNotIn": 101})
    assert sum(bucket["totalRequests"] for bucket in without_101["buckets"]) == unfiltered_total - 1

    without_norway = await get(client, "/timeline", {**RANGE, "countryCodeNotIn": "NO"})
    assert sum(bucket["totalRequests"] for bucket in without_norway["buckets"]) == 4
    no_country_hour = (START + timedelta(minutes=200)).replace(minute=0)
    by_hour = {datetime.fromisoformat(bucket["timestamp"]): bucket for bucket in without_norway["buckets"]}
    assert by_hour[no_country_hour]["totalRequests"] == 1
    assert by_hour[no_country_hour]["status5xx"] == 1


async def test_hourly_buckets_cover_the_range_with_the_quiet_hours(client, lines) -> None:
    timeline = await get(client, "/timeline", {**RANGE, "statusIn": 503, "tz": "Europe/Oslo"})
    assert timeline["granularity"] == "hourly"
    starts = [datetime.fromisoformat(bucket["timestamp"]) for bucket in timeline["buckets"]]
    first_hour = START.replace(minute=0)
    assert starts == [first_hour + timedelta(hours=index) for index in range(19)]
    assert [bucket["totalRequests"] for bucket in timeline["buckets"]].count(1) == 1
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == 1


async def test_the_end_is_inclusive_as_on_the_list(client, lines) -> None:
    edge = START + timedelta(minutes=1080)
    params = {"fromTimestamp": START.isoformat(), "toTimestamp": edge.isoformat()}
    listed = await get(client, "/", params)
    timeline = await get(client, "/timeline", params)
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == listed["total"] == 10


async def test_daily_override_keeps_the_partial_days_and_filters(client, lines) -> None:
    params = {**RANGE, "tz": "Europe/Oslo", "statusIn": 503, "granularity": "daily"}
    timeline = await get(client, "/timeline", params)
    assert timeline["granularity"] == "daily"
    zone = ZoneInfo("Europe/Oslo")
    starts = [datetime.fromisoformat(bucket["timestamp"]).astimezone(zone) for bucket in timeline["buckets"]]
    assert [at.date() for at in starts] == sorted({START.astimezone(zone).date(), END.astimezone(zone).date()})
    assert all(at.hour == at.minute == 0 for at in starts)
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == 1


async def test_a_long_range_gets_local_days(client, lines) -> None:
    params = {
        "fromTimestamp": (NOW - timedelta(days=10)).isoformat(),
        "toTimestamp": NOW.isoformat(),
        "tz": "America/New_York",
    }
    timeline = await get(client, "/timeline", params)
    listed = await get(client, "/", params)
    assert timeline["granularity"] == "daily"
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == listed["total"] == len(LINES)
    starts = [datetime.fromisoformat(bucket["timestamp"]) for bucket in timeline["buckets"]]
    # One bucket per local day the range touches, less the day it ends on when it ends at that midnight.
    zone = ZoneInfo("America/New_York")
    first_day, last = (NOW - timedelta(days=10)).astimezone(zone).date(), NOW.astimezone(zone)
    days = (last.date() - first_day).days + 1 - (1 if (last.hour, last.minute) == (0, 0) else 0)
    assert len(starts) == days
    for start in starts:
        local = start.astimezone(ZoneInfo("America/New_York"))
        assert (local.hour, local.minute) == (0, 0)


async def test_a_window_runs_to_now(client, lines) -> None:
    timeline = await get(client, "/timeline", {"window": "1d"})
    listed = await get(client, "/", {"window": "1d"})
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == listed["total"]


async def test_a_range_past_retention_starts_at_the_cutoff(client, lines) -> None:
    params = {"fromTimestamp": (NOW - timedelta(days=400)).isoformat(), "toTimestamp": NOW.isoformat()}
    timeline = await get(client, "/timeline", params)
    first = datetime.fromisoformat(timeline["buckets"][0]["timestamp"])
    # The default raw retention is 180 days.
    assert NOW - timedelta(days=182) < first < NOW - timedelta(days=178)
    assert sum(bucket["totalRequests"] for bucket in timeline["buckets"]) == len(LINES)
    nothing = await get(client, "/timeline", {**params, "statusIn": 418})
    assert len(nothing["buckets"]) == len(timeline["buckets"])
    assert all(bucket["totalRequests"] == 0 for bucket in nothing["buckets"])


async def test_it_needs_a_start(client) -> None:
    response = await client.get("/api/v1/access-logs/timeline", params={"toTimestamp": NOW.isoformat()})
    assert response.status_code == 400


async def test_an_unknown_zone_is_a_400(client) -> None:
    response = await client.get("/api/v1/access-logs/timeline", params={"window": "1d", "tz": "Mars/Base"})
    assert response.status_code == 400


async def test_list_reads_an_offset_free_from_timestamp_as_utc(client, lines) -> None:
    offset_free = await client.get(
        "/api/v1/access-logs", params={"fromTimestamp": START.replace(tzinfo=None).isoformat()}
    )
    with_z = await client.get(
        "/api/v1/access-logs", params={"fromTimestamp": START.isoformat().replace("+00:00", "Z")}
    )
    assert offset_free.status_code == 200, offset_free.text
    assert offset_free.json()["total"] == with_z.json()["total"] > 0


@pytest.mark.parametrize("enabled", [True, False])
async def test_listed_filters_before_paging_and_bucketing(
    migrated_database_url, pg_session_maker, clean_tables, clean_abuseipdb_blacklist, clean_muted_ips, enabled, monkeypatch
):
    settings = build_settings(migrated_database_url, drop_enabled=enabled).model_copy(
        update={"abuseipdb": AbuseIpdbSettings(api_key="test-key", blacklist_enabled=enabled, _env_file=None)}
    )
    now = datetime.now(UTC)
    async with pg_session_maker() as session:
        await session.execute(text(
            "INSERT INTO drop_networks(cidr, sbl_id) VALUES ('192.0.2.0/24','SBL1'), ('192.0.2.0/25','SBL2')"
        ))
        await session.execute(text("INSERT INTO drop_list_state(feed, fetched_at) VALUES ('v4', now())"))
        await AbuseIpdbBlacklistRepository(session=session).replace(
            ["192.0.2.1", "198.51.100.7"], generated_at=now, refreshed_at=now
        )
        await session.execute(text("""
            INSERT INTO access_logs(timestamp, ip_address, status_code, host, bytes_sent) VALUES
            (now() - interval '1 min', '203.0.113.4', 502, 'media.example', 1),
            (now() - interval '2 min', '192.0.2.1', 502, 'media.example', 1),
            (now() - interval '3 min', '::ffff:198.51.100.7', 502, 'media.example', 1),
            (now() - interval '4 min', '::ffff:192.0.2.9', 502, 'media.example', 1),
            (now() - interval '5 min', '192.0.2.1', 404, 'media.example', 1),
            (now() - interval '6 min', '192.0.2.1', 502, 'other.example', 1)
        """))
        await session.commit()

    path = "/api/v1/access-logs"
    params = {"window": "1h", "statusIn": 502, "hostIn": "media.example", "listed": "true"}
    async with AsyncTestClient(app=create_app(settings=settings)) as client:
        response = await client.get(path, params={**params, "pageSize": 1, "currentPage": 2})
        assert response.status_code == 200, response.text
        assert response.json()["total"] == (3 if enabled else 0)
        timeline = await client.get(f"{path}/timeline", params=params)
        assert timeline.status_code == 200, timeline.text
        assert sum(bucket["status5xx"] for bucket in timeline.json()["buckets"]) == (3 if enabled else 0)
        if enabled:
            assert ip_address(response.json()["items"][0]["ipAddress"]) == ip_address("::ffff:198.51.100.7")
            monkeypatch.setattr(sorting, "MIN_SKIPPED_ROWS_SAVED", 1)
            last = await client.get(path, params={**params, "pageSize": 1, "currentPage": 3})
            assert last.json()["total"] == 3
            assert ip_address(last.json()["items"][0]["ipAddress"]) == ip_address("::ffff:192.0.2.9")
            async with pg_session_maker() as session:
                await session.execute(text("UPDATE abuseipdb_blacklist_status SET generated_at=now()-interval '4 days'"))
                await session.commit()
            assert (await client.get(path, params=params)).json()["total"] == 2
            muted = await client.post("/api/v1/muted-ips/", json={"network": "192.0.2.1"})
            assert muted.status_code == 201
            assert (await client.get(path, params={**params, "excludeMutedIps": "true"})).json()["total"] == 1

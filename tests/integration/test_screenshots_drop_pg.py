"""The screenshot DROP import and documentation visitors against the real schema."""
from __future__ import annotations

import random
from datetime import UTC, datetime, timedelta

import asyncpg
import httpx2
import pytest

from geometrikks.domain.analytics.repositories import SummaryStatsRepository
from geometrikks.domain.drop.refresh import refresh_drop_lists
from geometrikks.domain.security.repositories import DropTrafficRepository
from tests.screenshots.doc_traffic import (
    DOC_DROP_NETWORKS,
    DOC_VISITORS,
    HOME_AS_NAME,
    HOME_ASN,
    HOME_VISITORS,
    doc_traffic,
    write_doc_traffic,
)
from tests.screenshots.drop import (
    FIXTURE_COPYRIGHT,
    documentation_only_drop_lists,
    drop_marker_intact,
    feed_bodies,
    import_fixture_lists,
)
from tests.screenshots.fixture_ips import PROBE_PATHS, load_ip_stats
from tests.screenshots.lapi import load_events
from tests.screenshots.muted import muted_request_ips, write_fixture_mutes
from tests.screenshots.run import _live_ip_problems
from tests.seed.config import SeedConfig
from tests.seed.seeder import asyncpg_dsn
from tests.seed.traffic import Batch
from tests.seed.writer import SeedWriter

pytestmark = pytest.mark.anyio

NOW = datetime(2026, 11, 11, 12, 0, tzinfo=UTC)


async def test_fixture_import_makes_the_startup_refresh_skip(
    pg_session_maker, migrated_database_url, clean_tables
) -> None:
    bodies = feed_bodies(DOC_DROP_NETWORKS, now=NOW)
    outcomes = await import_fixture_lists(pg_session_maker, bodies, now=NOW)
    assert [o.status for o in outcomes] == ["imported", "imported", "imported"]

    def refuse(request: httpx2.Request) -> httpx2.Response:
        raise AssertionError(f"network call to {request.url}")

    within_the_hour = await refresh_drop_lists(
        pg_session_maker,
        now=NOW + timedelta(minutes=30),
        startup=True,
        refresh_hours=8760,
        transport=httpx2.MockTransport(refuse),
    )
    assert [(o.status, o.reason) for o in within_the_hour] == [("skipped", "checked less than an hour ago")] * 3
    after_the_hour = await refresh_drop_lists(
        pg_session_maker,
        now=NOW + timedelta(hours=2),
        startup=True,
        refresh_hours=8760,
        transport=httpx2.MockTransport(refuse),
    )
    assert [(o.status, o.reason) for o in after_the_hour] == [("skipped", "fresh")] * 3

    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        assert await drop_marker_intact(conn)
        assert await documentation_only_drop_lists(conn) == []
        await conn.execute("INSERT INTO drop_networks (cidr, sbl_id) VALUES ('100.64.0.0/24', 'SBLX')")
        await conn.execute("INSERT INTO drop_asns (asn) VALUES (14061)")
        assert await documentation_only_drop_lists(conn) == ["100.64.0.0/24", "AS14061"]
        await conn.execute("INSERT INTO drop_networks (cidr, sbl_id) VALUES ('192.0.2.0/24', 'SBLY')")
        await conn.execute("INSERT INTO drop_asns (asn) VALUES (64497)")
        assert await documentation_only_drop_lists(conn) == ["100.64.0.0/24", "192.0.2.0/24", "AS14061", "AS64497"]
        await conn.execute("INSERT INTO drop_networks (cidr, sbl_id) VALUES ('185.220.101.7/32', 'SBLZ')")
        assert await documentation_only_drop_lists(conn, allowed=["185.220.101.7/32"]) == [
            "100.64.0.0/24",
            "192.0.2.0/24",
            "AS14061",
            "AS64497",
        ]
        assert "185.220.101.7/32" in await documentation_only_drop_lists(conn)

        await conn.execute("UPDATE drop_list_state SET last_error = 'HTTP 429' WHERE feed = 'v6'")
        assert not await drop_marker_intact(conn)
        await conn.execute("UPDATE drop_list_state SET last_error = NULL")
        await conn.execute(
            "UPDATE drop_list_state SET checked_at = fetched_at + interval '1 minute' WHERE feed = 'v4'"
        )
        assert not await drop_marker_intact(conn)
        await conn.execute("UPDATE drop_list_state SET checked_at = fetched_at")
        assert await drop_marker_intact(conn)
        await conn.execute("UPDATE drop_list_state SET copyright = 'Spamhaus' WHERE feed = 'asn'")
        assert not await drop_marker_intact(conn)
        await conn.execute("UPDATE drop_list_state SET copyright = $1", FIXTURE_COPYRIGHT)
        assert await drop_marker_intact(conn)

        def rate_limited(request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(429)

        failed = await refresh_drop_lists(
            pg_session_maker, now=NOW + timedelta(hours=3), transport=httpx2.MockTransport(rate_limited)
        )
        assert {o.status for o in failed} == {"failed"}
        copyrights = await conn.fetch("SELECT copyright FROM drop_list_state")
        assert {row["copyright"] for row in copyrights} == {FIXTURE_COPYRIGHT}
        assert not await drop_marker_intact(conn)
    finally:
        await conn.close()


async def test_doc_traffic_reaches_the_drop_and_top_network_cards_without_a_location(
    pg_session_maker, migrated_database_url, clean_tables
) -> None:
    now = datetime.now(UTC)
    config = SeedConfig(rows=4000, seed=7, servers=("edge", "homelab"))
    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        # The seed's newest rows and its refresh put the hourly watermark past
        # every documentation row, so only write_doc_traffic's own refresh
        # brings those rows into the aggregate leg.
        seed_row = doc_traffic(config, now=now, rng=random.Random(2)).access_logs[0]
        busy_network = [
            seed_row._replace(
                ip_address="100.64.0.1",
                timestamp=now - timedelta(minutes=90 + minute),
                autonomous_system_number=749,
                autonomous_system_organization="Busy Real Network",
            )
            for minute in range(0, 4500 * 2, 2)
        ]
        await SeedWriter(conn).write(Batch(access_logs=busy_network))
        assert await SeedWriter(conn).refresh_aggregates() == []
        written = await write_doc_traffic(conn, config, now=now, rng=random.Random(1))
        await import_fixture_lists(pg_session_maker, feed_bodies(DOC_DROP_NETWORKS, now=now), now=now)
        stats = {s.ip: s for s in await load_ip_stats(conn, since=now - timedelta(days=7))}
        events = await load_events(conn, DOC_VISITORS)
    finally:
        await conn.close()
    assert all(stats[ip].recent_requests > 0 and stats[ip].location_id is None for ip in DOC_VISITORS)
    assert all(stats[ip].country_code is None and stats[ip].asn == 64496 for ip in DOC_VISITORS)
    assert set(events) == set(DOC_VISITORS)
    assert all(0 < len(rows) <= 6 and all(row.url in PROBE_PATHS for row in rows) for rows in events.values())
    async with pg_session_maker() as session:
        hits = {h.cidr: h for h in await DropTrafficRepository(session).network_hits(now - timedelta(days=7), now)}
    assert set(hits) == set(DOC_DROP_NETWORKS) and hits["203.0.113.0/24"].ips == 3

    assert written.scanner_requests > 0 and written.home_requests == 6750
    assert [(n.asn, n.hits) for n in written.top_networks[:2]] == [(HOME_ASN, 6750), (749, 4500)]
    async with pg_session_maker() as session:
        top = await SummaryStatsRepository(session).get_top_asns(now - timedelta(days=7), now)
    assert (top[0].asn, top[0].organization, top[0].hits) == (HOME_ASN, HOME_AS_NAME, 6750)
    assert (top[1].asn, top[1].hits) == (749, 4500)
    assert all(stats[ip].location_id is None and stats[ip].asn == HOME_ASN and stats[ip].probe_hits == 0 for ip in HOME_VISITORS)


async def test_live_ip_check_counts_a_live_documentation_address_as_a_stranger(
    migrated_database_url, clean_tables
) -> None:
    now = datetime.now(UTC)
    live_since = now - timedelta(minutes=10)
    row = doc_traffic(SeedConfig(rows=4000, seed=7, servers=("edge",)), now=now, rng=random.Random(2)).access_logs[0]
    history = [row._replace(ip_address=ip, timestamp=now - timedelta(days=1)) for ip in ("100.64.0.1", HOME_VISITORS[0])]
    live = [row._replace(ip_address=ip, timestamp=now - timedelta(minutes=5)) for ip in ("100.64.0.1", HOME_VISITORS[0])]
    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        await SeedWriter(conn).write(Batch(access_logs=history + live[:1]))
        assert await _live_ip_problems(conn, live_since) == []
        await SeedWriter(conn).write(Batch(access_logs=live[1:]))
        assert await _live_ip_problems(conn, live_since) == [
            f"live requests came from 1 IPs the seed never wrote: {HOME_VISITORS[0]}"
        ]
    finally:
        await conn.close()


async def test_muted_fixture_check_finds_requests_inside_an_entry_in_either_form(
    migrated_database_url, clean_tables, clean_muted_ips
) -> None:
    now = datetime.now(UTC)
    row = doc_traffic(SeedConfig(rows=4000, seed=7, servers=("edge",)), now=now, rng=random.Random(2)).access_logs[0]
    outside = [row._replace(ip_address=ip, timestamp=now - timedelta(hours=1)) for ip in ("198.51.100.48", "192.0.2.11")]
    inside = [row._replace(ip_address=ip, timestamp=now - timedelta(hours=1)) for ip in ("198.51.100.33", "::ffff:192.0.2.10")]
    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        assert await write_fixture_mutes(conn, now=now) == 3
        await SeedWriter(conn).write(Batch(access_logs=outside))
        assert await muted_request_ips(conn) == []
        await SeedWriter(conn).write(Batch(access_logs=inside))
        assert await muted_request_ips(conn) == ["198.51.100.33", "::ffff:192.0.2.10"]
    finally:
        await conn.execute("DELETE FROM muted_ips")
        await conn.close()


async def test_live_ip_check_lets_a_few_quiet_seed_visitors_through_but_not_many(
    migrated_database_url, clean_tables
) -> None:
    now = datetime.now(UTC)
    live_since = now - timedelta(minutes=10)
    row = doc_traffic(SeedConfig(rows=4000, seed=7, servers=("edge",)), now=now, rng=random.Random(2)).access_logs[0]
    known = [f"100.64.1.{index}" for index in range(40)]
    history = [row._replace(ip_address=ip, timestamp=now - timedelta(days=1)) for ip in known]
    live = [row._replace(ip_address=ip, timestamp=now - timedelta(minutes=5)) for ip in known]
    quiet = [row._replace(ip_address=f"100.64.2.{index}", timestamp=now - timedelta(minutes=4)) for index in range(8)]
    conn = await asyncpg.connect(asyncpg_dsn(migrated_database_url))
    try:
        # A seed visitor whose activity never landed in the history can still turn up live once in a while.
        await SeedWriter(conn).write(Batch(access_logs=history + live + quiet[:2]))
        assert await _live_ip_problems(conn, live_since) == []
        await SeedWriter(conn).write(Batch(access_logs=quiet[2:]))
        problems = await _live_ip_problems(conn, live_since)
        assert len(problems) == 1 and problems[0].startswith("live requests came from 8 IPs the seed never wrote")
    finally:
        await conn.close()

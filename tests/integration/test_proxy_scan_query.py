"""The proxy-scan SQL against a real TimescaleDB access_logs table."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.system.proxy_scan import (
    _query_scan_rows,
    apply_scan_results,
    get_scan_findings,
    reset_scan_state,
)


async def _insert(session_maker, ts, ip, *, server, log_format="traefik-json", asn=None):
    async with session_maker() as session:
        session.add(AccessLog(
            timestamp=ts, ip_address=ip, method="GET", url="/", status_code=200,
            bytes_sent=0, server=server, log_format=log_format,
            autonomous_system_number=asn,
        ))
        await session.commit()


@pytest.mark.anyio
async def test_scan_query_counts_and_groups(pg_session_maker, clean_tables) -> None:
    # Read the clock here: the query compares against the database's now().
    now = datetime.now(UTC)
    recent = now - timedelta(minutes=5)
    for _ in range(3):
        await _insert(pg_session_maker, recent, "104.16.1.1", server="traefik-01", asn=13335)
    await _insert(pg_session_maker, recent, "104.16.1.2", server="traefik-01", asn=13335)
    await _insert(pg_session_maker, recent, "151.101.1.1", server="traefik-01", asn=54113)
    # iCloud Private Relay exit on Cloudflare's ASN, outside its edge list.
    await _insert(pg_session_maker, recent, "2a09:bac3:4da1:341::53:65", server="traefik-01", asn=13335)
    # Akamai has no edge list: its rows collapse to one per ASN.
    await _insert(pg_session_maker, recent, "23.32.0.1", server="traefik-01", asn=20940)
    await _insert(pg_session_maker, recent, "23.32.0.2", server="traefik-01", asn=20940)
    await _insert(pg_session_maker, recent, "8.8.8.8", server="traefik-01", asn=15169)
    await _insert(pg_session_maker, recent, "9.9.9.9", server="traefik-01", asn=None)
    # Outside the hour window: never counted.
    await _insert(pg_session_maker, now - timedelta(hours=2), "104.16.1.3",
                  server="traefik-01", asn=13335)
    # Excluded server: never returned.
    await _insert(pg_session_maker, recent, "104.16.1.4", server="web-01", asn=13335)
    # NULL server: never returned.
    await _insert(pg_session_maker, recent, "104.16.1.5", server=None, asn=13335)

    async with pg_session_maker() as session:
        scan_rows = await _query_scan_rows(session, {"web-01"})

    assert sorted(
        ((r.server, r.log_format, r.asn, r.ip, r.hits) for r in scan_rows),
        key=lambda row: (row[2] or 0, row[3] or ""),
    ) == [
        ("traefik-01", "traefik-json", None, None, 2),
        ("traefik-01", "traefik-json", 13335, "104.16.1.1", 3),
        ("traefik-01", "traefik-json", 13335, "104.16.1.2", 1),
        ("traefik-01", "traefik-json", 13335, "2a09:bac3:4da1:341::53:65", 1),
        ("traefik-01", "traefik-json", 20940, None, 2),
        ("traefik-01", "traefik-json", 54113, "151.101.1.1", 1),
    ]



@pytest.mark.anyio
async def test_scan_rows_feed_a_finding(pg_session_maker, clean_tables) -> None:
    recent = datetime.now(UTC) - timedelta(minutes=5)
    edge_ips = [f"104.16.{index // 250}.{index % 250 + 1}" for index in range(450)]
    relay_ips = ["2a09:bac3:4da1:341::53:65"] * 50
    async with pg_session_maker() as session:
        session.add_all(
            AccessLog(
                timestamp=recent, ip_address=ip, method="GET", url="/", status_code=200,
                bytes_sent=0, server="edge-01", log_format="nginx", autonomous_system_number=13335,
            )
            for ip in edge_ips + relay_ips
        )
        await session.commit()
    async with pg_session_maker() as session:
        scan_rows = await _query_scan_rows(session, set())
    reset_scan_state()
    try:
        apply_scan_results(scan_rows)
        [finding] = get_scan_findings()
        assert finding.server == "edge-01" and finding.provider == "Cloudflare"
        assert finding.lines == 500 and finding.share == 0.9
    finally:
        reset_scan_state()


@pytest.mark.anyio
async def test_scan_query_empty_exclusion_set(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, datetime.now(UTC) - timedelta(minutes=5), "104.16.1.1",
                  server="traefik-01", asn=13335)
    async with pg_session_maker() as session:
        scan_rows = await _query_scan_rows(session, set())
    assert [(r.server, r.asn, r.ip) for r in scan_rows] == [("traefik-01", 13335, "104.16.1.1")]

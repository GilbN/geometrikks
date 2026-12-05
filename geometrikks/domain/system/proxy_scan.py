"""Head-side CDN scan over access_logs for sources the head does not tail.

Same question as the parser's PeerWindow, answered from the database so
agent-tailed sources appear on the head's Status page. Private peers are
out of reach here: those lines are dropped before storage.

State is module-level like timescale._server_name_pollution: the scheduler job
writes it, /health reads it synchronously. A failed run keeps the last good
findings and records the error so /health can say the scan is broken rather
than silently dropping the cards.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

import structlog
from sqlalchemy import bindparam, text

from geometrikks.domain.analytics.cdn_asns import (
    CDN_ASNS,
    cdn_edge_ranges,
    cdn_provider,
)
from geometrikks.domain.system.proxy_detection import ProxyFinding
from geometrikks.services.logparser.peer_window import (
    PEER_MIN_LINES,
    PEER_SHARE_OFF,
    PEER_SHARE_ON,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.ext.asyncio import AsyncSession

logger = structlog.get_logger()

SCAN_WINDOW_MINUTES = 60


@dataclass(frozen=True)
class ScanRow:
    """Hits for one server and format, split by CDN ASN and, for providers
    with an edge list, by peer address. ``asn`` is None for non-CDN rows and
    ``ip`` is None unless the ASN's provider has an edge list."""

    server: str
    log_format: str | None
    asn: int | None
    ip: str | None
    hits: int


_findings: list[ProxyFinding] = []
_active: dict[str, bool] = {}
_last_error: str | None = None


def get_scan_findings() -> list[ProxyFinding]:
    """Findings from the last successful run; [] before it."""
    return list(_findings)


def get_scan_error() -> str | None:
    """Error text from the last run when it failed; None after a success."""
    return _last_error


def reset_scan_state() -> None:
    global _last_error
    _findings.clear()
    _active.clear()
    _last_error = None


def apply_scan_results(scan_rows: list[ScanRow]) -> None:
    """Fold one scan's rows into hysteresis state and rebuild the cache."""
    totals: dict[str, tuple[int, int]] = {}
    format_hits: dict[tuple[str, str | None], int] = {}
    provider_hits: dict[str, dict[str, int]] = {}
    for scan_row in scan_rows:
        provider_name = cdn_provider(scan_row.asn, scan_row.ip)
        rows, cdn = totals.get(scan_row.server, (0, 0))
        totals[scan_row.server] = (rows + scan_row.hits, cdn + (scan_row.hits if provider_name else 0))
        format_key = (scan_row.server, scan_row.log_format)
        format_hits[format_key] = format_hits.get(format_key, 0) + scan_row.hits
        if provider_name:
            hits_by_provider = provider_hits.setdefault(scan_row.server, {})
            hits_by_provider[provider_name] = hits_by_provider.get(provider_name, 0) + scan_row.hits

    formats: dict[str, tuple[int, str | None]] = {}
    for (server_name, log_format), hits in format_hits.items():
        if hits > formats.get(server_name, (0, None))[0]:
            formats[server_name] = (hits, log_format)

    findings: list[ProxyFinding] = []
    seen = set(totals)
    for server_name, (rows, cdn) in totals.items():
        share = cdn / rows if rows else 0.0
        active = _active.get(server_name, False)
        if not active and rows >= PEER_MIN_LINES and share >= PEER_SHARE_ON:
            _active[server_name] = active = True
            _log_transition("proxy_peer_detected", server_name, share, rows,
                            provider_hits, formats)
        elif active and share < PEER_SHARE_OFF:
            _active[server_name] = active = False
            _log_transition("proxy_peer_cleared", server_name, share, rows,
                            provider_hits, formats)
        if active:
            hits_by_provider = provider_hits.get(server_name, {})
            top = max(hits_by_provider, key=hits_by_provider.__getitem__) if hits_by_provider else None
            findings.append(ProxyFinding(
                server=server_name, path="", log_format=formats[server_name][1],
                kind="cdn", share=share, lines=rows, provider=top,
            ))

    vanished_servers = [
        server_name for server_name, is_active in _active.items()
        if is_active and server_name not in seen
    ]
    for server_name in vanished_servers:
        _active[server_name] = False
        _log_transition("proxy_peer_cleared", server_name, 0.0, 0, provider_hits, formats)

    _findings[:] = findings


def _log_transition(
    event: str,
    server_name: str,
    share: float,
    rows: int,
    provider_hits: dict[str, dict[str, int]],
    formats: dict[str, tuple[int, str | None]],
) -> None:
    hits_by_provider = provider_hits.get(server_name, {})
    logger.warning(
        event,
        server=server_name,
        kind="cdn",
        share=round(share, 3),
        lines=rows,
        provider=max(hits_by_provider, key=hits_by_provider.__getitem__) if hits_by_provider else None,
        log_format=formats.get(server_name, (0, None))[1],
        origin="db-scan",
    )


async def _query_scan_rows(session: AsyncSession, exclude_servers: set[str]) -> list[ScanRow]:
    # One statement, so a server's CDN hits and its total come from the same
    # snapshot; two queries let a batch committed in between push the share
    # past 1.0 or across a threshold.
    asns = list(CDN_ASNS)
    edge_ranges = cdn_edge_ranges()
    ranged_asns = [asn for asn, provider in CDN_ASNS.items() if provider in edge_ranges]
    exclude = sorted(exclude_servers)

    sql = (
        "SELECT server, log_format, "
        "CASE WHEN autonomous_system_number IN :asns THEN autonomous_system_number END AS asn, "
        "CASE WHEN autonomous_system_number IN :ranged_asns THEN host(ip_address) END AS ip, "
        "COUNT(*) AS hits "
        f"FROM access_logs WHERE timestamp > now() - interval '{SCAN_WINDOW_MINUTES} minutes' "
        "AND server IS NOT NULL"
    )
    params: dict[str, object] = {"asns": asns, "ranged_asns": ranged_asns}
    if exclude:
        sql += " AND server NOT IN :excluded"
        params["excluded"] = exclude
    sql += " GROUP BY 1, 2, 3, 4"

    stmt = text(sql).bindparams(
        bindparam("asns", expanding=True), bindparam("ranged_asns", expanding=True)
    )
    if exclude:
        stmt = stmt.bindparams(bindparam("excluded", expanding=True))
    result = await session.execute(stmt, params)
    return [
        ScanRow(row.server, row.log_format, row.asn, row.ip, row.hits)
        for row in result
    ]


async def run_proxy_scan(
    session_factory: Callable[[], AsyncSession], exclude_servers: set[str]
) -> None:
    global _last_error
    try:
        async with session_factory() as session:
            scan_rows = await _query_scan_rows(session, exclude_servers)
        apply_scan_results(scan_rows)
    except Exception as exc:
        logger.warning("proxy_scan_failed", error=str(exc))
        _last_error = str(exc)
        return
    had_error = _last_error is not None
    previous_error = _last_error
    _last_error = None
    if had_error:
        logger.info("proxy_scan_recovered", previous_error=previous_error)

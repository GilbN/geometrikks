"""Bans a batch of Spamhaus DROP networks through CrowdSec, one LAPI request each."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.domain.drop.snapshot import DropSnapshot
from geometrikks.domain.security.decisions import (
    active_banned_ranges,
    banned_ranges_if_reachable,
    canonical_cidr,
    decision_target,
)
from geometrikks.domain.security.repositories import DropTrafficRepository
from geometrikks.domain.security.schemas import (
    MAX_BULK_BAN_NETWORKS,
    BanNetworkResult,
    BanNetworksResponse,
)
from geometrikks.server.logging import get_logger
from geometrikks.services.crowdsec import (
    CrowdSecError,
    CrowdSecService,
    CrowdSecUnreachableError,
    DecisionScope,
)
from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller

BULK_BAN_UNREACHABLE_LIMIT = 3
BULK_BAN_TIME_LIMIT_SECONDS = 120
# The Security card counts these apart from failures by their "not attempted:" prefix.
BULK_BAN_NOT_ATTEMPTED_ERRORS = {
    "crowdsec_unreachable": "not attempted: CrowdSec unreachable",
    "time_limit": "not attempted: time limit",
}
_bulk_ban_clock: Callable[[], float] = time.monotonic

logger = get_logger(__name__)


@dataclass(frozen=True)
class _PendingNetworkBan:
    cidr: str
    scope: DecisionScope
    value: str
    reason: str


async def ban_drop_networks(
    service: CrowdSecService,
    *,
    networks: list[str] | None,
    all_unbanned_days: int | None,
    duration: str,
    actor: str,
    db_session: AsyncSession,
    drop_snapshot: DropSnapshot,
    drop_traffic_repo: DropTrafficRepository,
    poller: CrowdSecStreamPoller | None,
) -> BanNetworksResponse:
    """Ban DROP networks, reporting every network's outcome.

    Each ban takes the scope ``/ban`` gives the same value, so a
    single-address network becomes an Ip decision.

    Name the networks, or set allUnbannedDays to ban every DROP network
    with traffic in that window and no active ban. That form bans the
    busiest MAX_BULK_BAN_NETWORKS and leftOut counts the rest. A network
    that is not on the DROP list or whose ban fails gets an error result
    and the loop goes on. A named network that is already banned (a Range
    decision, or an Ip decision on a single-address network) is not banned
    again. It comes back ok with alreadyBanned set, so a retry is safe.

    The run stops after BULK_BAN_UNREACHABLE_LIMIT bans in a row find the
    LAPI unreachable, or after BULK_BAN_TIME_LIMIT_SECONDS. Every network
    left comes back with ok false and a "not attempted" error.
    """
    deadline = _bulk_ban_clock() + BULK_BAN_TIME_LIMIT_SECONDS
    mode = "networks" if networks is not None else "allUnbannedDays"
    ban_results: list[BanNetworkResult] = []
    left_out = 0
    completed = False
    stop_reason: str | None = None
    try:
        if networks is not None:
            requested_networks = networks
            # An unreachable LAPI is reported by the bans themselves.
            banned_ranges = await banned_ranges_if_reachable(service, drop_snapshot, poller) or {}
        else:
            requested_networks = []
            banned_ranges = {}
            if drop_snapshot.networks_loaded:
                end = datetime.now(UTC)
                start = end - timedelta(days=all_unbanned_days or 0)
                banned_ranges = await active_banned_ranges(service, drop_snapshot, poller)
                unbanned_networks = [
                    drop_network_hits.cidr
                    for drop_network_hits in await drop_traffic_repo.network_hits(start, end)
                    if drop_network_hits.cidr not in banned_ranges
                ]
                requested_networks = unbanned_networks[:MAX_BULK_BAN_NETWORKS]
                left_out = len(unbanned_networks) - len(requested_networks)

        sbl_ids_by_cidr = {network.cidr: network.sbl_id for network in drop_snapshot.networks}
        seen_networks: set[str] = set()
        planned_bans: list[BanNetworkResult | _PendingNetworkBan] = []
        for requested_network in requested_networks:
            cidr = canonical_cidr(requested_network)
            if cidr is None:
                planned_bans.append(BanNetworkResult(
                    network=requested_network, ok=False, error="Not a valid network", already_banned=False
                ))
                continue
            if cidr in seen_networks:
                continue
            seen_networks.add(cidr)
            sbl_id = sbl_ids_by_cidr.get(cidr)
            if sbl_id is None:
                planned_bans.append(BanNetworkResult(
                    network=cidr, ok=False, error="Not on the DROP list", already_banned=False
                ))
                continue
            if cidr in banned_ranges:
                planned_bans.append(BanNetworkResult(network=cidr, ok=True, error=None, already_banned=True))
                continue
            scope, value = decision_target(cidr)
            planned_bans.append(_PendingNetworkBan(
                cidr=cidr, scope=scope, value=value, reason=f"Spamhaus DROP {sbl_id}"
            ))

        # Ending the read transaction hands the pooled connection back
        # before the LAPI loop, which can run for minutes.
        await db_session.rollback()

        unreachable_in_a_row = 0
        for planned_ban in planned_bans:
            if isinstance(planned_ban, BanNetworkResult):
                ban_results.append(planned_ban)
                continue
            if stop_reason is None:
                if unreachable_in_a_row >= BULK_BAN_UNREACHABLE_LIMIT:
                    stop_reason = "crowdsec_unreachable"
                elif _bulk_ban_clock() >= deadline:
                    stop_reason = "time_limit"
            if stop_reason is not None:
                ban_results.append(BanNetworkResult(
                    network=planned_ban.cidr, ok=False,
                    error=BULK_BAN_NOT_ATTEMPTED_ERRORS[stop_reason], already_banned=False,
                ))
                continue
            try:
                await service.ban(
                    planned_ban.value, scope=planned_ban.scope, decision_type="ban", duration=duration,
                    reason=planned_ban.reason,
                )
            except CrowdSecError as exc:
                unreachable_in_a_row = unreachable_in_a_row + 1 if isinstance(exc, CrowdSecUnreachableError) else 0
                ban_results.append(BanNetworkResult(
                    network=planned_ban.cidr, ok=False, error=str(exc), already_banned=False
                ))
            else:
                unreachable_in_a_row = 0
                ban_results.append(BanNetworkResult(
                    network=planned_ban.cidr, ok=True, error=None, already_banned=False
                ))
        # /banned-ranges reads the new Range and Ip decisions from the poller.
        if poller is not None and any(
            ban_result.ok and not ban_result.already_banned for ban_result in ban_results
        ):
            await poller.poll()
        completed = True
    finally:
        already_banned_count = sum(1 for ban_result in ban_results if ban_result.already_banned)
        not_attempted_errors = set(BULK_BAN_NOT_ATTEMPTED_ERRORS.values())
        logger.info(
            "crowdsec_bulk_ban",
            actor=actor,
            mode=mode,
            duration=duration,
            completed=completed,
            stop_reason=stop_reason,
            requested=len(ban_results),
            ok=sum(1 for ban_result in ban_results if ban_result.ok) - already_banned_count,
            already_banned=already_banned_count,
            failed=sum(1 for ban_result in ban_results if not ban_result.ok),
            not_attempted=sum(1 for ban_result in ban_results if ban_result.error in not_attempted_errors),
            left_out=left_out,
        )
    return BanNetworksResponse(results=ban_results, left_out=left_out)

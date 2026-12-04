"""What CrowdSec has banned, and how a ban target and duration are spelled for the LAPI."""

from __future__ import annotations

import ipaddress
import re
from datetime import UTC, datetime, timedelta

from geometrikks.domain.drop.snapshot import DropSnapshot
from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.security.map_data import decision_winner
from geometrikks.domain.security.schemas import BannedRangeView
from geometrikks.lib.validation import canonical_ip, validate_ip_address
from geometrikks.server.logging import get_logger
from geometrikks.services.crowdsec import (
    CrowdSecError,
    CrowdSecService,
    Decision,
    DecisionScope,
)
from geometrikks.services.crowdsec.schemas import go_duration_seconds
from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller

# Ban durations may start with days. Older LAPIs parse decision durations
# with Go's time.ParseDuration, which has no "d" unit, so ban_duration
# folds days into hours.
BAN_DURATION_RE = re.compile(r"^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$")

logger = get_logger(__name__)


def ban_duration(value: str) -> str:
    match = BAN_DURATION_RE.fullmatch(value)
    if match is None or not any(match.groups()):
        raise DomainValidationError(
            f"Invalid ban duration: {value!r} (expected a duration like 4h, 30m, 7d, 1d12h)"
        )
    days, hours, minutes, seconds = (int(part or 0) for part in match.groups())
    if not (days or hours or minutes or seconds):
        raise DomainValidationError(f"Invalid ban duration: {value!r} (must be longer than zero)")
    hours += days * 24
    return "".join(
        f"{amount}{unit}"
        for amount, unit, given in (
            (hours, "h", match[1] or match[2]),
            (minutes, "m", match[3]),
            (seconds, "s", match[4]),
        )
        if given
    )


def decision_target(value: str) -> tuple[DecisionScope, str]:
    """Scope and canonical value for a ban or unban target.

    A CIDR becomes a Range on its network address; a single-address
    network (/32, /128) is an Ip decision.
    """
    if "/" not in value:
        return "Ip", validate_ip_address(value)
    try:
        network = ipaddress.ip_network(value, strict=False)
    except ValueError as exc:
        raise DomainValidationError(f"Invalid IP range: {value!r}") from exc
    if network.prefixlen == 0:
        raise DomainValidationError(f"Invalid IP range: {value!r} covers every address")
    if network.num_addresses == 1:
        return "Ip", str(network.network_address)
    return "Range", str(network)


def canonical_cidr(value: str) -> str | None:
    try:
        return str(ipaddress.ip_network(value, strict=False))
    except ValueError:
        return None


def _host_cidr(value: str) -> str | None:
    ip = canonical_ip(value)
    return None if ip is None else str(ipaddress.ip_network(ip))


def _hold_strongest(
    banned_ranges: dict[str, BannedRangeView], cidr: str, decision_type: str, expires_at: datetime | None
) -> None:
    """Keep the stronger of the held decision and this one; between two of a type the later expiry wins."""
    current = banned_ranges.get(cidr)
    if current is not None:
        winning_type = decision_winner(current.type, decision_type)
        if winning_type != decision_type:
            return
        if winning_type == current.type and (
            expires_at is None or (current.expires_at is not None and expires_at <= current.expires_at)
        ):
            return
    banned_ranges[cidr] = BannedRangeView(value=cidr, type=decision_type, expires_at=expires_at)


def banned_ranges_by_cidr(
    decisions: list[Decision], now: datetime, host_networks: frozenset[str] = frozenset()
) -> dict[str, BannedRangeView]:
    """Active Range decisions by canonical CIDR, keeping the strongest type on each.

    An Ip decision counts too when its address, as a /32 or /128, is one of
    ``host_networks``: ``decision_target`` bans those networks as Ip
    decisions. Between two decisions of the same type the later expiry wins.
    """
    banned_ranges: dict[str, BannedRangeView] = {}
    for decision in decisions:
        if decision.expired:
            continue
        if decision.scope == "Range":
            cidr = canonical_cidr(decision.value)
        elif decision.scope == "Ip":
            cidr = _host_cidr(decision.value)
            if cidr not in host_networks:
                continue
        else:
            continue
        if cidr is None:
            continue
        seconds_left = go_duration_seconds(decision.duration)
        expires_at = now + timedelta(seconds=seconds_left) if seconds_left > 0 else None
        _hold_strongest(banned_ranges, cidr, decision.type, expires_at)
    return banned_ranges


async def current_decisions(
    service: CrowdSecService,
    poller: CrowdSecStreamPoller | None,
    *,
    origins: str | None = None,
    scopes: str | None = None,
) -> list[Decision]:
    """Active decisions from the poller, or from the LAPI while the poller has none.

    ``origins`` and ``scopes`` are comma-separated, as the LAPI takes them.
    """
    tracked = (
        poller.decisions(
            scopes=set(scopes.split(",")) if scopes else None, origins=set(origins.split(",")) if origins else None
        )
        if poller is not None
        else None
    )
    return tracked if tracked is not None else await service.get_decisions(origins=origins, scopes=scopes)


async def active_banned_ranges(
    service: CrowdSecService, drop_snapshot: DropSnapshot, poller: CrowdSecStreamPoller | None
) -> dict[str, BannedRangeView]:
    """Range decisions, plus Ip decisions on the snapshot's single-address networks."""
    host_networks = drop_snapshot.host_networks
    # Asking the LAPI for Ip decisions means asking for every one, blocklists included.
    scopes = "Range,Ip" if host_networks else "Range"
    decisions = await current_decisions(service, poller, scopes=scopes)
    return banned_ranges_by_cidr(decisions, datetime.now(UTC), host_networks)


async def banned_ranges_if_reachable(
    service: CrowdSecService, drop_snapshot: DropSnapshot, poller: CrowdSecStreamPoller | None
) -> dict[str, BannedRangeView] | None:
    """Like ``active_banned_ranges``, but None when the LAPI cannot be asked."""
    try:
        return await active_banned_ranges(service, drop_snapshot, poller)
    except CrowdSecError as exc:
        logger.warning("crowdsec_range_decisions_unavailable", error=str(exc))
        return None

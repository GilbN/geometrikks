"""Decision stream poller: keeps the active decisions and fans LAPI ban/unban deltas out to live subscribers."""
from __future__ import annotations

import asyncio
import time
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from geometrikks.lib.validation import canonical_ip
from geometrikks.server.logging import get_logger
from geometrikks.services.crowdsec.exceptions import CrowdSecError
from geometrikks.services.crowdsec.schemas import (
    Decision,
    DecisionStreamDelta,
    go_duration,
    go_duration_seconds,
)
from geometrikks.services.crowdsec.service import CrowdSecService

logger = get_logger(__name__)

DecisionFrame = dict[str, Any]
IpKey = tuple[str, str]

RESYNC_SECONDS = 600.0
# CrowdSec refreshes these by deleting the old rows outright, which the
# stream never reports, and inserting the same values under new ids.
_REPLACED_ORIGINS = frozenset({"CAPI", "lists"})


@dataclass(frozen=True, slots=True)
class _Held:
    decision: Decision
    expires_at: datetime


def _ip_of(decision: Decision) -> str | None:
    # Same canonical spelling as /banned-ips, so a delta patches the
    # cached entry instead of adding a second one for an IPv6 alias.
    return canonical_ip(decision.value) if decision.scope == "Ip" else None


def _added_entry(ip: str, decision: Decision) -> DecisionFrame:
    return {
        "ip": ip, "type": decision.type, "origin": decision.origin,
        "scenario": decision.scenario, "duration": decision.duration,
    }


def _frame(before: Mapping[IpKey, Decision], after: Mapping[IpKey, Decision]) -> DecisionFrame:
    """The IP and type pairs that gained their first decision or lost their last one."""
    return {
        "type": "crowdsec_decisions",
        "added": [_added_entry(key[0], decision) for key, decision in after.items() if key not in before],
        "deleted": [
            {"ip": key[0], "type": key[1], "origin": decision.origin}
            for key, decision in before.items()
            if key not in after
        ],
    }


class _DecisionSet:
    """The active decisions, indexed by id and by IP.

    A worker thread builds the next set while requests read this one, so
    nothing changes a set once the poller holds it.
    """

    def __init__(
        self,
        by_id: Mapping[int, _Held] | None = None,
        ip_types: Mapping[str, dict[str, frozenset[int]]] | None = None,
    ) -> None:
        self.by_id: dict[int, _Held] = dict(by_id or {})
        # IP -> decision type -> ids of the Ip-scoped decisions held. The copy
        # shares its inner dicts with the old set, so replace them, never edit them.
        self.ip_types: dict[str, dict[str, frozenset[int]]] = dict(ip_types or {})

    def apply(self, delta: DecisionStreamDelta) -> tuple[_DecisionSet, DecisionFrame]:
        """Patch the decisions with one delta, deletions first."""
        keys = list(dict.fromkeys(
            (ip, decision.type)
            for decision in (*delta.deleted, *delta.new)
            if (ip := _ip_of(decision)) is not None
        ))
        patched = _DecisionSet(self.by_id, self.ip_types)
        for decision in delta.deleted:
            if decision.id is not None:
                patched._drop(decision.id)
        now = datetime.now(UTC)
        for decision in delta.new:
            patched._hold(decision, now)
        return patched, _frame(self._longest(keys), patched._longest(keys))

    @classmethod
    def of(cls, decisions: list[Decision]) -> _DecisionSet:
        built = cls()
        now = datetime.now(UTC)
        for decision in decisions:
            built._hold(decision, now)
        return built

    def changes_since(self, previous: _DecisionSet) -> DecisionFrame:
        return _frame(previous._longest(previous._ip_keys()), self._longest(self._ip_keys()))

    def _hold(self, decision: Decision, now: datetime) -> None:
        if decision.id is None:
            return
        self._drop(decision.id)
        expires_at = now + timedelta(seconds=go_duration_seconds(decision.duration))
        self.by_id[decision.id] = _Held(decision, expires_at)
        if (ip := _ip_of(decision)) is not None:
            types = self.ip_types.get(ip, {})
            ids = types.get(decision.type, frozenset())
            self.ip_types[ip] = {**types, decision.type: ids | {decision.id}}

    def _drop(self, decision_id: int) -> None:
        held = self.by_id.pop(decision_id, None)
        if held is None or (ip := _ip_of(held.decision)) is None:
            return
        types = dict(self.ip_types[ip])
        if ids := types[held.decision.type] - {decision_id}:
            types[held.decision.type] = ids
        else:
            del types[held.decision.type]
        if types:
            self.ip_types[ip] = types
        else:
            del self.ip_types[ip]

    def _longest(self, keys: Iterable[IpKey]) -> dict[IpKey, Decision]:
        """The longest-lived decision held on each IP and type that has one."""
        longest: dict[IpKey, Decision] = {}
        for ip, kind in keys:
            ids = self.ip_types.get(ip, {}).get(kind)
            if ids:
                longest[ip, kind] = max((self.by_id[i] for i in ids), key=lambda held: held.expires_at).decision
        return longest

    def _ip_keys(self) -> list[IpKey]:
        return [(ip, kind) for ip, types in self.ip_types.items() for kind in types]


class CrowdSecStreamPoller:
    """Polls ``GET /v1/decisions/stream``, keeps every active decision, and broadcasts deltas.

    The first poll passes ``startup=true`` and gets the full current decision
    state, potentially a whole CAPI blocklist. It seeds the decisions and is
    not broadcast: subscribers load the same state from ``/banned-ips``.
    Later polls return only what changed.

    The LAPI tracks the stream position per bouncer key, so another bouncer
    polling with the same key takes deltas this poller never sees. Every
    ``resync_seconds`` a poll asks for the full state again, replaces the
    decisions, and broadcasts the difference.
    """

    def __init__(self, service: CrowdSecService, *, resync_seconds: float = RESYNC_SECONDS) -> None:
        self._service = service
        self._resync_seconds = resync_seconds
        self._lock = asyncio.Lock()
        self._synced_at: float | None = None
        self._incomplete = False
        self._held = _DecisionSet()
        self._lapi_reachable: bool | None = None
        self._last_success: datetime | None = None
        self._subscribers: set[asyncio.Queue[DecisionFrame]] = set()

    def subscribe(self, maxsize: int = 100) -> asyncio.Queue[DecisionFrame]:
        """Register a live subscriber. Caller must unsubscribe()."""
        queue: asyncio.Queue[DecisionFrame] = asyncio.Queue(maxsize=maxsize)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[DecisionFrame]) -> None:
        self._subscribers.discard(queue)

    @property
    def lapi_reachable(self) -> bool | None:
        """Cached LAPI verdict from the last poll; None until the first poll.

        The single source of truth for reachability: /crowdsec/status and
        /health read this instead of probing the LAPI themselves.
        """
        return self._lapi_reachable

    @property
    def last_success(self) -> datetime | None:
        return self._last_success

    def _current(self) -> bool:
        """False until the first poll succeeds and while the last poll failed,
        when the decisions may have fallen behind the LAPI."""
        return self._synced_at is not None and self._lapi_reachable is True

    def ip_decision_types(self) -> Mapping[str, Collection[str]] | None:
        """The decision types on each IP under an Ip-scoped decision, or None when not current."""
        return self._held.ip_types if self._current() else None

    def decisions(
        self, *, scopes: Collection[str] | None = None, origins: Collection[str] | None = None
    ) -> list[Decision] | None:
        """Every active decision, with the time left as of now, or None when not current.

        ``scopes`` and ``origins`` keep the decisions whose scope or origin
        they name, spelled as the LAPI sends them (``Ip``, ``CAPI``).
        """
        if not self._current():
            return None
        now = datetime.now(UTC)
        active: list[Decision] = []
        for held in self._held.by_id.values():
            decision = held.decision
            if (scopes is not None and decision.scope not in scopes) or (
                origins is not None and decision.origin not in origins
            ):
                continue
            seconds_left = round((held.expires_at - now).total_seconds())
            if seconds_left <= 0:
                continue
            # Field by field because dataclasses.replace takes twice as long
            # over a CAPI blocklist, so a new Decision field must be added here.
            active.append(Decision(
                id=decision.id, origin=decision.origin, type=decision.type, scope=decision.scope,
                value=decision.value, duration=go_duration(seconds_left), scenario=decision.scenario,
                simulated=decision.simulated,
            ))
        return active

    def _broadcast(self, frame: DecisionFrame) -> None:
        for queue in self._subscribers:
            try:
                queue.put_nowait(frame)
            except asyncio.QueueFull:
                # A stalled browser must not backpressure the poller; it will
                # resync from /banned-ips on its next refetch.
                logger.debug("Dropping frame for slow subscriber")

    def _set_reachable(self, reachable: bool) -> None:
        """Record a poll outcome; broadcast a status frame on any transition.

        None -> X counts: a page that connected before the first poll must
        still learn the state.
        """
        changed = self._lapi_reachable != reachable
        self._lapi_reachable = reachable
        if reachable:
            self._last_success = datetime.now(UTC)
        if changed:
            self._broadcast({"type": "crowdsec_status", "lapi_reachable": reachable})

    async def poll(self) -> None:
        """One stream poll; scheduler-driven, and run after a ban or unban.

        Never raises: the LAPI being down must not kill the job, the next
        interval simply retries.
        """
        # Two overlapping polls would read the same stream position, and the
        # older answer could land last and undo the newer one.
        async with self._lock:
            await self._poll()

    async def _poll(self) -> None:
        # After a poll that failed or was cancelled, poll the full state. The LAPI
        # may have moved this key's stream position past a delta never applied.
        full = (
            self._synced_at is None
            or self._incomplete
            or time.monotonic() - self._synced_at >= self._resync_seconds
        )
        self._incomplete = True
        try:
            delta: DecisionStreamDelta = await self._service.get_decisions_stream(startup=full)
            if not full and any(decision.origin in _REPLACED_ORIGINS for decision in delta.new):
                full = True
                delta = await self._service.get_decisions_stream(startup=True)
        except CrowdSecError as exc:
            logger.warning("CrowdSec stream poll failed: %s", exc)
            self._set_reachable(False)
            return
        # Update the decisions before any frame goes out, since a subscriber
        # refetches /banned-ips when a frame arrives.
        frame = await self._replace(delta.new) if full else await self._apply(delta)
        self._incomplete = False
        if self._lapi_reachable is False:
            logger.success("crowdsec_stream_connected")  # ty: ignore[missing-attribute]
        self._set_reachable(True)
        if frame is None or (not frame["added"] and not frame["deleted"]):
            return
        logger.info(
            "CrowdSec decision stream: %d added, %d expired/removed",
            len(frame["added"]), len(frame["deleted"]),
        )
        self._broadcast(frame)

    async def _apply(self, delta: DecisionStreamDelta) -> DecisionFrame | None:
        if not delta.new and not delta.deleted:
            return None
        self._held, frame = await asyncio.to_thread(self._held.apply, delta)
        return frame

    async def _replace(self, decisions: list[Decision]) -> DecisionFrame | None:
        """Rebuild the decisions from the full state. Returns the difference as a frame, or None on the first load."""
        rebuilt = await asyncio.to_thread(_DecisionSet.of, decisions)
        first_load = self._synced_at is None
        frame = None if first_load else await asyncio.to_thread(rebuilt.changes_since, self._held)
        self._held = rebuilt
        self._synced_at = time.monotonic()
        held, ips = len(rebuilt.by_id), len(rebuilt.ip_types)
        if frame is None:
            logger.info("crowdsec_decisions_loaded", decisions=held, ips=ips)
            return None
        logger.debug(
            "crowdsec_decisions_resynced", decisions=held, ips=ips,
            added=len(frame["added"]), deleted=len(frame["deleted"]),
        )
        return frame

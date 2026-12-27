"""CrowdSec Local API client service.

Read path authenticates with the bouncer API key; the write path (ban/unban)
logs in as a machine (watcher) and holds the JWT for the client lifetime,
re-logging in once when it expires.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Literal

import httpx2
import msgspec

from geometrikks.config.settings import CrowdSecSettings, get_installed_version
from geometrikks.server.logging import get_logger
from geometrikks.services.crowdsec.exceptions import (
    CrowdSecAuthError,
    CrowdSecError,
    CrowdSecUnavailableError,
    CrowdSecUnreachableError,
    CrowdSecUnsupportedError,
)
from geometrikks.services.crowdsec.schemas import Alert, Decision, DecisionStreamDelta

logger = get_logger(__name__)

DecisionScope = Literal["Ip", "Range"]
DecisionType = Literal["ban", "captcha"]


def manual_reason(decision_type: DecisionType) -> str:
    """The reason a manual decision carries when the user gave none."""
    return f"manual {decision_type} from GeoMetrikks"


class _StreamBody(msgspec.Struct):
    # Both keys are JSON null when nothing changed.
    new: list[Decision] | None = None
    deleted: list[Decision] | None = None


# A blocklist makes these bodies tens of megabytes. Typed decoding takes under half
# of the time of resp.json() plus convert, and a worker thread would not help,
# because msgspec holds the GIL while it decodes.
_decisions_decoder = msgspec.json.Decoder(list[Decision] | None, strict=False)
_stream_decoder = msgspec.json.Decoder(_StreamBody | None, strict=False)


def _event_timestamp(value: str) -> str:
    """Convert Go's time.String format to RFC 3339 for browser date parsing."""
    match = re.fullmatch(r"(\d{4}-\d{2}-\d{2}) ([\d:.]+) ([+-]\d{4}) \S+", value)
    if match is None:
        return value
    date, time, offset = match.groups()
    try:
        return datetime.fromisoformat(f"{date}T{time}{offset}").isoformat()
    except ValueError:
        return value


def _meta_pairs(meta: list[dict[str, str]] | None) -> list[tuple[str, str]]:
    """``[{key, value}]`` as pairs. CrowdSec marshals both fields with
    omitempty, so an empty value arrives as ``{"key": ...}`` alone."""
    return [(pair["key"], pair.get("value", "")) for pair in meta or [] if pair.get("key")]


def _context_values(value: str) -> list[str]:
    """Context values arrive as a JSON array encoded inside a string."""
    if not value:
        return []
    try:
        decoded = msgspec.json.decode(value)
    except msgspec.DecodeError:
        return [value]
    if not isinstance(decoded, list):
        return [value]
    return [str(item) for item in decoded]


def _normalize_alert(raw: dict[str, Any]) -> dict[str, Any]:
    """Reshape a raw LAPI alert into what ``Alert`` decodes.

    The LAPI sends JSON null for ``decisions``, ``events`` and ``meta`` when
    they are empty, and both meta lists as ``[{key, value}]`` pairs.
    """
    events = []
    for event in raw.get("events") or []:
        meta = dict(_meta_pairs(event.get("meta")))
        # The event's own timestamp uses Go's default time format. The
        # parser also stores an RFC 3339 one in meta.
        timestamp = meta.get("timestamp") or _event_timestamp(event.get("timestamp", ""))
        events.append({"timestamp": timestamp, "meta": meta})
    return {
        **raw,
        "decisions": raw.get("decisions") or [],
        "events": events,
        "context": [
            {"key": key, "values": _context_values(value)}
            for key, value in _meta_pairs(raw.get("meta"))
        ],
    }


class CrowdSecService:
    """Async client for the CrowdSec Local API.

    Owns one ``httpx2.AsyncClient`` for the process lifetime; constructed at
    startup only when the integration is enabled and closed on shutdown.
    """

    def __init__(
        self,
        settings: CrowdSecSettings,
        *,
        transport: httpx2.AsyncBaseTransport | None = None,
    ) -> None:
        if settings.lapi_url is None or settings.bouncer_api_key is None:
            raise CrowdSecAuthError(
                "CrowdSec service requires CROWDSEC_LAPI_URL and CROWDSEC_BOUNCER_API_KEY"
            )
        self._settings = settings
        self._bouncer_headers = {"X-Api-Key": settings.bouncer_api_key.get_secret_value()}
        self._client = httpx2.AsyncClient(
            base_url=settings.lapi_url,
            # CrowdSec rejects machine logins unless the User-Agent has exactly one slash.
            headers={"User-Agent": f"geometrikks/{get_installed_version()}"},
            timeout=settings.request_timeout,
            verify=settings.verify_tls,
            transport=transport,
        )
        self._machine_token: str | None = None
        logger.info(
            "crowdsec_client_configured",
            url=settings.lapi_url,
            write_enabled=settings.write_enabled,
        )

    async def aclose(self) -> None:
        await self._client.aclose()
        logger.info("crowdsec_client_closed")

    async def get_decisions(
        self,
        *,
        ip: str | None = None,
        origins: str | None = None,
        scopes: str | None = None,
        type_: str | None = None,
    ) -> list[Decision]:
        """List active decisions. ``origins``/``scopes`` are comma-separated.

        Raises:
            CrowdSecAuthError: The LAPI rejected the bouncer API key.
            CrowdSecUnavailableError: The LAPI is unreachable or errored.
        """
        params = {
            key: value
            for key, value in {
                "ip": ip, "origins": origins, "scopes": scopes, "type": type_,
            }.items()
            if value is not None
        }
        try:
            resp = await self._client.get(
                "/v1/decisions", headers=self._bouncer_headers, params=params
            )
            resp.raise_for_status()
        except httpx2.HTTPStatusError as exc:
            if exc.response.status_code in (401, 403):
                raise CrowdSecAuthError("LAPI rejected the bouncer API key") from exc
            raise CrowdSecUnavailableError(
                f"LAPI error: HTTP {exc.response.status_code}"
            ) from exc
        except httpx2.TransportError as exc:
            raise CrowdSecUnreachableError(f"LAPI unreachable: {exc}") from exc
        except httpx2.HTTPError as exc:
            raise CrowdSecUnavailableError(f"LAPI unreachable: {exc}") from exc
        # The LAPI returns JSON null when no decisions match.
        return _decisions_decoder.decode(resp.content) or []

    async def get_decisions_for_ip(self, ip: str) -> list[Decision]:
        """Active decisions for a single IP (log-row / map popovers)."""
        return await self.get_decisions(ip=ip)

    async def get_decisions_stream(self, *, startup: bool) -> DecisionStreamDelta:
        """Poll the decision stream: decisions added/expired since last call.

        The LAPI tracks stream state per bouncer key; ``startup=True`` on the
        first call returns the full current state instead of a delta. Every
        decision comes on its own, not just the longest per target and type,
        in the four scopes the LAPI names. The stream has no way to ask for
        every scope.

        Raises:
            CrowdSecAuthError: The LAPI rejected the bouncer API key.
            CrowdSecUnavailableError: The LAPI is unreachable, errored or sent an unreadable answer.
        """
        params = {"dedup": "false", "scopes": "ip,range,country,as"}
        if startup:
            params["startup"] = "true"
        try:
            resp = await self._client.get(
                "/v1/decisions/stream", headers=self._bouncer_headers, params=params
            )
            resp.raise_for_status()
        except httpx2.HTTPStatusError as exc:
            if exc.response.status_code in (401, 403):
                raise CrowdSecAuthError("LAPI rejected the bouncer API key") from exc
            raise CrowdSecUnavailableError(
                f"LAPI error: HTTP {exc.response.status_code}"
            ) from exc
        except httpx2.TransportError as exc:
            raise CrowdSecUnreachableError(f"LAPI unreachable: {exc}") from exc
        except httpx2.HTTPError as exc:
            raise CrowdSecUnavailableError(f"LAPI unreachable: {exc}") from exc
        try:
            body = _stream_decoder.decode(resp.content) or _StreamBody()
        except msgspec.DecodeError as exc:
            raise CrowdSecUnavailableError(f"LAPI sent an unreadable answer: {exc}") from exc
        return DecisionStreamDelta(new=body.new or [], deleted=body.deleted or [])

    async def ping(self) -> bool:
        """Reachability probe for the status endpoint; never raises."""
        try:
            await self.get_decisions(ip="127.0.0.1")
            return True
        except CrowdSecError:
            return False

    # -- write path (machine JWT) --------------------------------------

    async def _login(self) -> str:
        password = self._settings.machine_password
        if not self._settings.write_enabled or password is None:
            raise CrowdSecAuthError(
                "Ban/unban requires CROWDSEC_MACHINE_ID and CROWDSEC_MACHINE_PASSWORD"
            )
        try:
            resp = await self._client.post(
                "/v1/watchers/login",
                json={
                    "machine_id": self._settings.machine_id,
                    "password": password.get_secret_value(),
                },
            )
            if resp.status_code in (401, 403):
                raise CrowdSecAuthError("LAPI rejected the machine credentials")
            resp.raise_for_status()
        except httpx2.TransportError as exc:
            raise CrowdSecUnreachableError(f"LAPI unreachable: {exc}") from exc
        except httpx2.HTTPError as exc:
            raise CrowdSecUnavailableError(f"LAPI unreachable: {exc}") from exc
        self._machine_token = resp.json()["token"]
        logger.info("Logged in to CrowdSec LAPI as machine %s", self._settings.machine_id)
        return self._machine_token

    async def _machine_request(
        self,
        method: str,
        url: str,
        *,
        missing_ok: bool = False,
        bad_request_ok: bool = False,
        **kwargs: Any,
    ) -> httpx2.Response:
        """Machine-authenticated request.

        ``missing_ok`` hands a 404 back to the caller; ``bad_request_ok``
        does the same for a 400.
        """
        token = self._machine_token or await self._login()
        try:
            resp = await self._client.request(
                method, url, headers={"Authorization": f"Bearer {token}"}, **kwargs
            )
            if resp.status_code == 401:  # token expired -> re-login once
                logger.info("CrowdSec machine token expired; re-authenticating")
                token = await self._login()
                resp = await self._client.request(
                    method, url, headers={"Authorization": f"Bearer {token}"}, **kwargs
                )
            if resp.status_code in (401, 403):
                raise CrowdSecAuthError("LAPI rejected the machine token")
            if missing_ok and resp.status_code == 404:
                return resp
            if bad_request_ok and resp.status_code == 400:
                return resp
            resp.raise_for_status()
            return resp
        except httpx2.HTTPStatusError as exc:
            raise CrowdSecUnavailableError(
                f"LAPI error: HTTP {exc.response.status_code}"
            ) from exc
        except httpx2.TransportError as exc:
            raise CrowdSecUnreachableError(f"LAPI unreachable: {exc}") from exc
        except httpx2.HTTPError as exc:
            raise CrowdSecUnavailableError(f"LAPI unreachable: {exc}") from exc

    async def ban(
        self,
        value: str,
        *,
        scope: DecisionScope = "Ip",
        decision_type: DecisionType = "ban",
        duration: str | None = None,
        reason: str | None = None,
    ) -> None:
        """Create a manual decision on an IP or range via an alert on POST /v1/alerts.

        ``value`` must already be canonical: an IP for ``Ip``, a network
        address in CIDR form for ``Range``.

        Raises:
            CrowdSecAuthError: Machine credentials missing or rejected.
            CrowdSecUnavailableError: The LAPI is unreachable or errored.
        """
        now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        reason = reason or manual_reason(decision_type)
        scenario = f"geometrikks/manual-{decision_type}"
        source_key = "ip" if scope == "Ip" else "range"
        alert = {
            "scenario": scenario,
            "scenario_hash": "",
            "scenario_version": "",
            "message": reason,
            "events_count": 1,
            "events": [],
            "capacity": 0,
            "leakspeed": "0",
            "remediation": True,
            "simulated": False,
            "start_at": now,
            "stop_at": now,
            "source": {"scope": scope, "value": value, source_key: value},
            "decisions": [
                {
                    "type": decision_type,
                    "scope": scope,
                    "value": value,
                    "duration": duration or self._settings.default_ban_duration,
                    "origin": "geometrikks",
                    "scenario": f"{scenario}: {reason}",
                    "simulated": False,
                }
            ],
        }
        await self._machine_request("POST", "/v1/alerts", json=[alert])

    async def get_alerts(
        self,
        *,
        limit: int = 50,
        ip: str | None = None,
        scope: str | None = None,
        value: str | None = None,
        scenario: str | None = None,
        since: str | None = None,
        until: str | None = None,
        has_active_decision: bool | None = None,
        kind: str | None = None,
        created_before: str | None = None,
    ) -> list[Alert]:
        """Recent alerts from the LAPI; requires machine credentials.

        ``since`` and ``until`` are Go duration strings (e.g. ``24h``)
        counted back from now: ``until=72h`` keeps alerts older than 72 hours.
        ``ip`` matches alerts holding a decision that covers the IP, never the
        alert's own source; ``scope`` and ``value`` match the source exactly.
        ``has_active_decision`` keeps only alerts with a decision still in force.
        ``kind`` is the alert origin (crowdsec, waf, bot-detection, ...).
        ``created_before`` is a Go duration counted back from the LAPI's own
        clock, filtering on ``created_at`` where ``since``/``until`` filter on
        ``started_at``.

        Raises:
            CrowdSecAuthError: Machine credentials missing or rejected.
            CrowdSecUnavailableError: The LAPI is unreachable or errored.
            CrowdSecUnsupportedError: ``kind`` was set and the LAPI predates the filter.
        """
        params = {
            key: value
            for key, value in {
                "limit": limit, "ip": ip, "scope": scope, "value": value,
                "scenario": scenario, "since": since, "until": until,
                "kind": kind, "created_before": created_before,
                # A blocklist pull is one alert embedding up to tens of
                # thousands of decisions.
                "include_capi": "false",
                "has_active_decision": (
                    None if has_active_decision is None else str(has_active_decision).lower()
                ),
            }.items()
            if value is not None
        }
        resp = await self._machine_request(
            "GET", "/v1/alerts", params=params, bad_request_ok=kind is not None
        )
        if resp.status_code == 400:
            # The LAPI rejects unknown filters with a 400; kind arrived in 1.7.
            raise CrowdSecUnsupportedError(
                "Filtering alerts by kind needs CrowdSec 1.7 or newer"
            )
        alerts = msgspec.convert(resp.json() or [], list[dict], strict=False)
        return msgspec.convert(
            [_normalize_alert(alert) for alert in alerts], list[Alert], strict=False
        )

    async def get_alert(self, alert_id: int) -> Alert | None:
        """One alert with its events and context; ``None`` when the LAPI has none.

        Raises:
            CrowdSecAuthError: Machine credentials missing or rejected.
            CrowdSecUnavailableError: The LAPI is unreachable or errored.
        """
        resp = await self._machine_request("GET", f"/v1/alerts/{alert_id}", missing_ok=True)
        if resp.status_code == 404:
            return None
        return msgspec.convert(_normalize_alert(resp.json()), Alert, strict=False)

    async def unban(self, value: str, *, scope: DecisionScope = "Ip") -> int:
        """Delete every active decision on an IP or range, from any origin;
        returns the number deleted.

        Raises:
            CrowdSecAuthError: Machine credentials missing or rejected.
            CrowdSecUnavailableError: The LAPI is unreachable or errored.
        """
        # An ip= or range= filter defaults to contains=true, which also
        # matches every wider Range decision covering the value.
        params = (
            {"scopes": "Ip", "ip": value} if scope == "Ip"
            else {"scopes": "Range", "value": value}
        )
        resp = await self._machine_request("DELETE", "/v1/decisions", params=params)
        # The LAPI types nbDeleted as a string ("2"); int() handles both.
        return int(resp.json().get("nbDeleted", 0))

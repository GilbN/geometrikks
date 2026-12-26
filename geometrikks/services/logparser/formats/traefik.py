"""Adapter for Traefik JSON access logs (accessLog.format: json).

Field reference verified against Traefik v2.11/v3.x source
(pkg/middlewares/accesslog/): Duration/OriginDuration are integer
nanoseconds; ClientHost is the raw X-Forwarded-For value (possibly a
comma-separated chain) when XFF is present, else the peer IP. Traefik
strips X-Forwarded-For from untrusted peers, so a chain only appears when
forwardedHeaders.trustedIPs (or insecure) let it through, and Traefik does
not append the peer itself: the rightmost entry is the address the trusted
proxy added, the leftmost is whatever the client sent. Header
fields (request_User-Agent, request_Referer) exist only when the user
keeps headers; every line also carries logrus level/msg/time keys.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, TypeGuard

import msgspec

from .base import (
    NormalizedLine,
    StoredColumn,
    classify_method,
    convert_dash_to_none,
    host_from_addr,
)


def _iso_timestamp(raw: object) -> datetime | None:
    if isinstance(raw, str) and raw:
        try:
            # fromisoformat handles 'Z' and long fractions on 3.11+
            ts = datetime.fromisoformat(raw)
        except ValueError:
            return None
        return ts if ts.tzinfo is not None else None
    return None


def _parse_timestamp(data: dict[str, Any]) -> datetime | None:
    for key in ("StartUTC", "StartLocal", "time"):
        ts = _iso_timestamp(data.get(key))
        if ts is not None:
            return ts
    return None


def _client_host(raw: object) -> str:
    return (_text(raw) or "").rsplit(",", 1)[-1].strip()


def _has_client_ip(value: object) -> bool:
    return bool(_client_host(value))


def _has_text(value: object) -> bool:
    return _text(value) is not None


def _has_timestamp(value: object) -> bool:
    return _iso_timestamp(value) is not None


def _is_int(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool)


def _text(raw: object) -> str | None:
    return convert_dash_to_none(raw) if isinstance(raw, str) else None


def _seconds(nanoseconds: object) -> float | None:
    if not isinstance(nanoseconds, (int, float)) or isinstance(nanoseconds, bool):
        return None
    try:
        return nanoseconds / 1e9
    except OverflowError:
        return None


def _has_seconds(value: object) -> bool:
    return _seconds(value) is not None


def _upstream_seconds(raw: object) -> float | None:
    seconds = _seconds(raw)
    return seconds if seconds is not None and seconds > 0 else None


def _has_upstream_seconds(value: object) -> bool:
    return _upstream_seconds(value) is not None


class TraefikJsonFormat:
    """Parses one Traefik JSON access-log object per line."""

    name = "traefik-json"
    stored_columns = (
        StoredColumn("IP address", (("ClientHost",), ("ClientAddr",)), _has_client_ip),
        StoredColumn("Time", (("StartUTC",), ("StartLocal",), ("time",)), _has_timestamp),
        StoredColumn("Remote user", (("ClientUsername",),), _has_text),
        StoredColumn("Method", (("RequestMethod",),), _has_text),
        StoredColumn("URL", (("RequestPath",),), _has_text),
        StoredColumn("HTTP version", (("RequestProtocol",),), _has_text),
        StoredColumn("Status", (("DownstreamStatus",),), _is_int),
        StoredColumn("Bytes sent", (("DownstreamContentSize",),), _is_int),
        StoredColumn("Referrer", (("request_Referer",),), _has_text),
        StoredColumn("User agent", (("request_User-Agent",),), _has_text),
        StoredColumn("Request time", (("Duration",),), _has_seconds),
        StoredColumn("Upstream response", (("OriginDuration",),), _has_upstream_seconds),
        StoredColumn("Host", (("RequestHost",), ("RequestAddr",)), _has_text),
    )

    def parse(self, line: str, *, geo_only: bool = False) -> NormalizedLine | None:
        """Parse one Traefik JSON access-log line into a NormalizedLine.

        Args:
            line: Raw log line (one JSON object).
            geo_only: Only require the client IP and the timestamp
                (send_logs=False mode).

        Returns:
            NormalizedLine on success; None for non-JSON lines, non-access-log
            objects (e.g. fields.defaultMode drop leftovers), or lines missing
            the client IP / timestamp.
        """
        stripped = line.strip()
        if not stripped.startswith("{"):
            return None
        try:
            # json.loads accepts lone surrogate escapes such as \ud800, and
            # Postgres then rejects the whole batch.
            data = msgspec.json.decode(stripped)
        except (msgspec.DecodeError, RecursionError):
            return None
        if not isinstance(data, dict):
            return None

        ip = _client_host(data.get("ClientHost"))
        if not ip:
            ip = host_from_addr(_text(data.get("ClientAddr")) or "")
        ts = _parse_timestamp(data)
        if not ip or ts is None:
            return None

        if geo_only:
            return NormalizedLine(ip_address=ip, timestamp=ts)

        status = data.get("DownstreamStatus")
        if not _is_int(status):
            # fields.defaultMode drop, or not an access-log object at all
            return None

        bytes_sent = data.get("DownstreamContentSize")

        return NormalizedLine(
            ip_address=ip,
            timestamp=ts,
            remote_user=_text(data.get("ClientUsername")),
            method=_text(data.get("RequestMethod")),
            path=_text(data.get("RequestPath")),
            http_version=_text(data.get("RequestProtocol")),
            status_code=status,
            bytes_sent=bytes_sent if _is_int(bytes_sent) else 0,
            referrer=_text(data.get("request_Referer")),
            user_agent=_text(data.get("request_User-Agent")),
            request_time=_seconds(data.get("Duration")),
            upstream_response_time=_upstream_seconds(data.get("OriginDuration")),
            host=_text(data.get("RequestHost")) or _text(data.get("RequestAddr")),
        )

    def detect_malformed(self, norm: NormalizedLine) -> tuple[bool, str | None]:
        """Traefik never logs raw probe garbage; only method validity applies."""
        return classify_method(norm.method)

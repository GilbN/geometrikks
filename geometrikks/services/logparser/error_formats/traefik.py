"""Adapter for Traefik JSON error logs (v3 zerolog and v2 logrus).

Traefik's operational log carries structural context (routerName, serviceName,
middlewareName, providerName, entryPointName) rather than per-request client
fields. Access-log objects are skipped by checking their PascalCase marker keys.
"""

from typing import Any
from zoneinfo import ZoneInfo

import msgspec

from geometrikks.services.logparser.error_lines import (
    ErrorFields,
    ParsedError,
    SkipReason,
    clean_str,
    combine_error_message,
    normalize_upstream,
    parse_iso_utc,
    strip_nul,
)
from geometrikks.services.logparser.formats.base import (
    ascii_lower,
    convert_dash_to_none,
)

_LEVEL_MAP: dict[str, str] = {
    "fatal": "emerg",
    "panic": "crit",
    "error": "error",
    "warn": "warn",
    "warning": "warn",
    "info": "info",
    "debug": "debug",
    "trace": "debug",
}


class TraefikErrorEntry(msgspec.Struct, kw_only=True):
    """One Traefik JSON log entry; unknown plugin fields are skipped without validation."""

    time: Any = None
    level: Any = None
    message: Any = None
    msg: Any = None
    error: Any = None
    targetURL: Any = None
    serviceName: Any = None
    routerName: Any = None
    middlewareName: Any = None
    providerName: Any = None
    entryPointName: Any = None

    # Access-log marker keys: presence alone identifies a Traefik access log object.
    DownstreamStatus: Any = msgspec.UNSET
    OriginStatus: Any = msgspec.UNSET
    RequestMethod: Any = msgspec.UNSET
    RequestPath: Any = msgspec.UNSET
    StartUTC: Any = msgspec.UNSET
    StartLocal: Any = msgspec.UNSET


_decoder = msgspec.json.Decoder(TraefikErrorEntry)


def _has_access_marker(entry: TraefikErrorEntry) -> bool:
    return (
        entry.DownstreamStatus is not msgspec.UNSET
        or entry.OriginStatus is not msgspec.UNSET
        or entry.RequestMethod is not msgspec.UNSET
        or entry.RequestPath is not msgspec.UNSET
        or entry.StartUTC is not msgspec.UNSET
        or entry.StartLocal is not msgspec.UNSET
    )


def _extract_upstream(entry: TraefikErrorEntry) -> str | None:
    for candidate in (entry.targetURL, entry.serviceName):
        cleaned = convert_dash_to_none(clean_str(candidate))
        if cleaned is not None:
            normalized = normalize_upstream(cleaned)
            if normalized is not None:
                return normalized
    return None


class TraefikJsonErrorFormat:
    """Parses one Traefik JSON operational/error-log object per line."""

    name = "traefik-json"
    uses_source_timezone = False
    access_line_marker: str | None = "RequestMethod"

    def wrong_shape_hint(self, formats_env: str) -> str:
        return (
            f"Lines are not JSON for traefik-json; check {formats_env} "
            "or enable JSON logging in the proxy."
        )

    def parse(self, line: str, zone: ZoneInfo) -> ParsedError | SkipReason:
        _ = zone
        raw_line = line.rstrip("\r\n")
        stripped = strip_nul(raw_line).strip()
        if not stripped.startswith("{"):
            return SkipReason.WRONG_SHAPE
        try:
            entry = _decoder.decode(stripped)
        except (msgspec.DecodeError, RecursionError):
            return SkipReason.INVALID

        if _has_access_marker(entry):
            return SkipReason.ACCESS_LINE

        timestamp = parse_iso_utc(entry.time)
        if timestamp is None:
            return SkipReason.INVALID

        level_raw = clean_str(entry.level)
        level = _LEVEL_MAP.get(ascii_lower(level_raw)) if level_raw is not None else None
        if level is None:
            return SkipReason.INVALID

        base_message = clean_str(entry.message) or clean_str(entry.msg)
        message = combine_error_message(base_message, entry.error)
        if message is None:
            return SkipReason.INVALID

        router_name = clean_str(entry.routerName)
        context = (
            router_name
            or clean_str(entry.middlewareName)
            or clean_str(entry.providerName)
            or clean_str(entry.entryPointName)
        )
        error_fields = ErrorFields(
            upstream=_extract_upstream(entry),
            server_name=router_name,
            context=context,
        )
        return ParsedError(
            timestamp=timestamp,
            level=level,
            message=message,
            fields=error_fields,
            raw_line=raw_line,
        )

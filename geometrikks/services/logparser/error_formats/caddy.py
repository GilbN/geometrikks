"""Adapter for Caddy v2 JSON error logs (zap encoder, one object per line).

Skips ``http.log.access`` and ``http.log.access.*`` loggers so access lines
are never stored as errors. Keeps ``http.handlers.*`` (such as
``http.handlers.reverse_proxy``) because Caddy logs mid-stream incomplete
response aborts only there and does not duplicate them to ``http.log.error``.
"""

import re
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import msgspec

from geometrikks.services.logparser.error_lines import (
    ErrorFields,
    ParsedError,
    SkipReason,
    clean_str,
    combine_error_message,
    normalize_client,
    normalize_host,
    normalize_upstream,
    strip_nul,
)
from geometrikks.services.logparser.formats.base import (
    ascii_lower,
    convert_dash_to_none,
    host_from_addr,
)
from geometrikks.services.logparser.formats.caddy import parse_caddy_timestamp

_LEVEL_MAP: dict[str, str] = {
    "fatal": "emerg",
    "panic": "crit",
    "dpanic": "crit",
    "error": "error",
    "warn": "warn",
    "warning": "warn",
    "info": "info",
    "debug": "debug",
}

_REVERSEPROXY_DIAL_TCP_UDP = re.compile(r"^dial (?:tcp|udp)[46]? (\S+?): ")
_REVERSEPROXY_DIAL_UNIX = re.compile(r"^dial unix (\S+?): ")


class CaddyErrorEntry(msgspec.Struct, kw_only=True):
    """One Caddy zap JSON entry; optional fields stay Any so mistyped plugin data never drops a line."""

    ts: Any = None
    level: Any = None
    logger: Any = None
    msg: Any = None
    error: Any = None
    err_trace: Any = None
    request: Any = None
    remote_ip: Any = None
    server_name: Any = None
    identifier: Any = None
    upstream: Any = None


_decoder = msgspec.json.Decoder(CaddyErrorEntry)


def _parse_caddy_timestamp_utc(raw: object) -> datetime | None:
    ts = parse_caddy_timestamp(raw)
    if ts is None:
        return None
    try:
        return ts.astimezone(UTC)
    except OverflowError:
        return None


def _extract_client_ip(value: object) -> str | None:
    cleaned = clean_str(value)
    if cleaned is None:
        return None
    non_dash = convert_dash_to_none(cleaned)
    if non_dash is None:
        return None
    return normalize_client(host_from_addr(non_dash))


def _extract_referer(headers: object) -> str | None:
    if not isinstance(headers, dict):
        return None
    values = headers.get("Referer")
    if not isinstance(values, list) or not values:
        return None
    return convert_dash_to_none(clean_str(values[0]))


def _extract_upstream(entry: CaddyErrorEntry, logger_name: str | None) -> str | None:
    raw_upstream = convert_dash_to_none(clean_str(entry.upstream))
    if raw_upstream is not None:
        normalized = normalize_upstream(raw_upstream)
        if normalized is not None:
            return normalized
    if logger_name != "http.log.error":
        return None
    err_trace = clean_str(entry.err_trace)
    # Caddy's errLogValues puts HandlerError text in msg and omits an "error" key.
    dial_text = clean_str(entry.error) or clean_str(entry.msg)
    if err_trace is not None and err_trace.startswith("reverseproxy.") and dial_text is not None:
        if match := _REVERSEPROXY_DIAL_TCP_UDP.match(dial_text):
            return normalize_upstream(match.group(1))
        if match := _REVERSEPROXY_DIAL_UNIX.match(dial_text):
            return normalize_upstream(f"unix:{match.group(1)}")
    return None


class CaddyJsonErrorFormat:
    """Parses one Caddy JSON error-log object per line."""

    name = "caddy-json"
    uses_source_timezone = False
    access_line_marker: str | None = "http.log.access"

    def wrong_shape_hint(self, formats_env: str) -> str:
        return (
            f"Lines are not JSON for caddy-json; check {formats_env} "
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

        logger_name = clean_str(entry.logger)
        if logger_name is not None and (
            logger_name == "http.log.access" or logger_name.startswith("http.log.access.")
        ):
            return SkipReason.ACCESS_LINE

        timestamp = _parse_caddy_timestamp_utc(entry.ts)
        if timestamp is None:
            return SkipReason.INVALID

        level_raw = clean_str(entry.level)
        level = _LEVEL_MAP.get(ascii_lower(level_raw)) if level_raw is not None else None
        if level is None:
            return SkipReason.INVALID

        message = combine_error_message(entry.msg, entry.error)
        if message is None:
            return SkipReason.INVALID

        error_fields = ErrorFields(
            upstream=_extract_upstream(entry, logger_name),
            context=logger_name,
        )
        req = entry.request
        if isinstance(req, dict):
            error_fields.client_ip = (
                _extract_client_ip(req.get("client_ip"))
                or _extract_client_ip(req.get("remote_ip"))
            )
            error_fields.method = convert_dash_to_none(clean_str(req.get("method")))
            error_fields.url = convert_dash_to_none(clean_str(req.get("uri")))
            error_fields.http_version = convert_dash_to_none(clean_str(req.get("proto")))
            raw_host = convert_dash_to_none(clean_str(req.get("host")))
            if raw_host is not None:
                error_fields.host = normalize_host(raw_host)
            error_fields.referrer = _extract_referer(req.get("headers"))
            tls = req.get("tls")
            if isinstance(tls, dict):
                error_fields.server_name = clean_str(tls.get("server_name"))
        else:
            error_fields.client_ip = _extract_client_ip(entry.remote_ip)
            server_name = clean_str(entry.server_name)
            error_fields.server_name = server_name
            identifier = clean_str(entry.identifier)
            error_fields.host = (
                (normalize_host(server_name) if server_name is not None else None)
                or (normalize_host(identifier) if identifier is not None else None)
            )

        return ParsedError(
            timestamp=timestamp,
            level=level,
            message=message,
            fields=error_fields,
            raw_line=raw_line,
        )

"""Format-agnostic normalized line shape and the adapter protocol.

Semantics are fixed here and identical for every format:
- ``path`` is the request target (nginx: the URI inside "$request";
  traefik: RequestPath). Persisted to the ``url`` column.
- ``referrer`` is the HTTP Referer header. Persisted to the ``referrer``
  column.
The historical nginx regex group names have these two crossed; adapters are
the single place where that gets corrected.
"""
from __future__ import annotations

import math
import string
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import NamedTuple, Protocol, runtime_checkable


@dataclass
class NormalizedLine:
    """One parsed access-log line, format quirks already resolved."""

    ip_address: str
    timestamp: datetime
    remote_user: str | None = None
    method: str | None = None
    path: str | None = None
    http_version: str | None = None
    status_code: int = 0
    bytes_sent: int = 0
    referrer: str | None = None
    user_agent: str | None = None
    request_time: float | None = None
    upstream_response_time: float | None = None
    host: str | None = None
    # Raw request-line text ("GET / HTTP/1.1" or probe garbage); nginx only,
    # consumed by malformed-request detection.
    request_raw: str | None = None
    # nginx's $connection serial number; only geometrikks-json emits it.
    connection: int | None = None


@runtime_checkable
class LogLineFormat(Protocol):
    """One access-log line format (nginx custom, traefik JSON, ...)."""

    name: str

    def parse(self, line: str, *, geo_only: bool = False) -> NormalizedLine | None:
        """Parse one raw line; None when the line does not match this format.

        geo_only relaxes requirements to ip + timestamp (send_logs=False mode).
        """
        ...

    def detect_malformed(self, norm: NormalizedLine) -> tuple[bool, str | None]:
        """(is_malformed, reason) for probe/garbage detection; format-specific."""
        ...


def has_text_value(value: object) -> bool:
    """Whether ``convert_dash_to_none`` keeps the value, or the first item of a
    header value list."""
    if isinstance(value, list) and value:
        value = value[0]
    return isinstance(value, str) and convert_dash_to_none(value) is not None


class StoredColumn(NamedTuple):
    """An access-log column and the JSON key paths that can fill it.

    ``paths`` follows the parser's fallback order, and ``accepts`` repeats the
    parser's own check on a value. The first path whose value passes is the
    one the parser read. Keep both in step with ``parse``.
    """

    label: str
    paths: tuple[tuple[str, ...], ...]
    accepts: Callable[[object], bool] = has_text_value


@runtime_checkable
class JsonLogLineFormat(LogLineFormat, Protocol):
    """A JSON format that can say which keys end up in access-log columns."""

    stored_columns: tuple[StoredColumn, ...]


# https://www.iana.org/assignments/http-methods/http-methods.xhtml
# Registry snapshot verified 2026-09-02.
VALID_HTTP_METHODS: frozenset[str] = frozenset(
    {
        "*",
        "ACL",
        "BASELINE-CONTROL",
        "BIND",
        "CHECKIN",
        "CHECKOUT",
        "CONNECT",
        "COPY",
        "DELETE",
        "GET",
        "HEAD",
        "LABEL",
        "LINK",
        "LOCK",
        "MERGE",
        "MKACTIVITY",
        "MKCALENDAR",
        "MKCOL",
        "MKREDIRECTREF",
        "MKWORKSPACE",
        "MOVE",
        "OPTIONS",
        "ORDERPATCH",
        "PATCH",
        "POST",
        "PRI",
        "PROPFIND",
        "PROPPATCH",
        "PUT",
        "QUERY",
        "REBIND",
        "REPORT",
        "SEARCH",
        "TRACE",
        "UNBIND",
        "UNCHECKOUT",
        "UNLINK",
        "UNLOCK",
        "UPDATE",
        "UPDATEREDIRECTREF",
        "VERSION-CONTROL",
    }
)


def convert_dash_to_none(value: str | None) -> str | None:
    """'-' and '' mean absent in access logs; normalize to None."""
    if value is None:
        return None
    stripped = value.strip()
    return stripped if stripped not in ("", "-") else None


def parse_seconds(raw: str | None) -> float | None:
    """A timing in seconds, or None when the line carries no measurement.

    '', '-' and unparseable text are absence. nan and inf parse as floats
    but are not measurements either.
    """
    if not raw or raw.strip() == "-":
        return None
    try:
        value = float(raw)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


# Python and PostgreSQL lowercase some non-ASCII letters differently (İ), so hosts fold only A-Z.
_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def ascii_lower(value: str) -> str:
    """The value with A-Z lowercased and every other character kept."""
    return value.translate(_ASCII_LOWER)


def host_from_addr(addr: str) -> str:
    """IP or hostname from an 'addr:port' / '[v6]:port' value; best effort."""
    if addr.startswith("["):
        end = addr.find("]")
        return addr[1:end] if end > 0 else addr
    if addr.count(":") == 1:
        return addr.rsplit(":", 1)[0]
    return addr


def classify_method(method: str | None) -> tuple[bool, str | None]:
    """(is_malformed, reason) from the HTTP method alone.

    Formats that log no raw request line use this as their whole probe
    check, and ``detect_probe`` ends with it.

    Args:
        method: Normalized HTTP method, None when absent.

    Returns:
        (is_malformed, reason) with reason None when the method is valid.
    """
    if method is None:
        return True, "No HTTP method in request"
    if method.upper() not in VALID_HTTP_METHODS:
        return True, f"Invalid HTTP method: {method}"
    return False, None


def detect_probe(
    request_raw: str | None, method: str | None, status_code: int
) -> tuple[bool, str | None]:
    """Classify probe garbage; shared by the nginx adapters.

    Status codes are not a signal. 408, 444 and 499 used to mark a line
    malformed, but a 444 is usually a block rule and a 499 is a client that
    gave up, both well-formed requests the server chose not to answer.

    ``request_raw`` arrives in two escapings. The regex format sees nginx's
    default escaping as literal text (``\\x16\\x03``); ``escape=json`` writes
    ``\\u0016\\u0003``, which the JSON decoder turns into raw bytes. Each
    probe therefore has an escaped-text and a raw-bytes branch.

    Args:
        request_raw: The raw request line, or None when the format did not log one.
        method: Normalized HTTP method, None when absent.
        status_code: Response status.

    Returns:
        (is_malformed, reason) with reason None when the request looks normal.
    """
    request = request_raw or ""

    # TLS handshake sent to HTTP port - starts with \x16\x03 (TLS record header)
    # Common patterns: \x16\x03\x01 (TLS 1.0), \x16\x03\x03 (TLS 1.2/1.3)
    # Check both escaped string representation and raw bytes
    if request:
        # Escaped form in log: \x16\x03 (nginx default escaping, regex format)
        if "\\x16\\x03" in request:
            return True, "TLS handshake sent to HTTP port (escaped)"
        # Raw bytes form: what the JSON decoder yields for escape=json's \u0016\u0003
        if "\x16\x03" in request:
            return True, "TLS handshake sent to HTTP port (raw)"
        # SSH probe
        if request.startswith("SSH-") or "\\x53\\x53\\x48" in request:
            return True, "SSH probe sent to HTTP port"
        # SMB probe - \xFFSMB or escaped \x00...\xFFSMB
        if (
            "\\xffsmb" in request.lower()
            or "\xffSMB" in request
            or "SMBr" in request
        ):
            return True, "SMB protocol probe (EternalBlue scanner)"
        if "NT LM" in request:
            return True, "SMB dialect negotiation probe"

    # TLS probe: No HTTP method and 400 status (client sent HTTP to HTTPS port)
    if method is None and status_code == 400:
        return True, "TLS probe: HTTP request sent to HTTPS port"
    return classify_method(method)

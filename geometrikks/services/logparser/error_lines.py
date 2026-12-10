"""Shared error log record types, field normalizers, protocols and finalizer."""
from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Protocol, runtime_checkable
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from geometrikks.server.logging import get_logger
from geometrikks.services.logparser.error_signature import error_signature, problem_key
from geometrikks.services.logparser.formats.base import ascii_lower

logger = get_logger(__name__)

RAW_LINE_MAX_BYTES = 2048
MESSAGE_MAX_BYTES = 2048

# error_logs varchar widths for the fields a line fills with free text.
ERROR_LOG_COLUMN_WIDTHS: dict[str, int] = {
    "method": 32,
    "http_version": 10,
    "host": 255,
    "server_name": 255,
    "upstream": 255,
    "context": 64,
}

_OPTIONAL_FIELD_NAMES = (
    "client_ip",
    "server_name",
    "method",
    "url",
    "http_version",
    "upstream",
    "host",
    "referrer",
    "context",
)

# Fields already reported at warning level; later clips of a field log at debug.
_clipped_fields_warned: set[str] = set()

_SPACE_OR_CONTROL = re.compile(r"[\s\x00-\x1f\x7f]")


class SkipReason(StrEnum):
    """Why an error log adapter skipped a raw line."""

    ACCESS_LINE = "access_line"
    WRONG_SHAPE = "wrong_shape"
    INVALID = "invalid"


@dataclass(slots=True)
class ErrorFields:
    """Request and proxy context fields attached to an error log line."""

    client_ip: str | None = None
    server_name: str | None = None
    method: str | None = None
    url: str | None = None
    http_version: str | None = None
    upstream: str | None = None
    host: str | None = None
    referrer: str | None = None
    context: str | None = None
    cut: bool = False


@dataclass(slots=True)
class ErrorLine:
    """One parsed error log record."""

    timestamp: datetime
    level: str
    pid: int | None
    tid: int | None
    connection: int | None
    message: str
    fields: ErrorFields
    raw_line: str
    signature: str = ""
    problem_key: str = ""
    log_format: str = "nginx"
    source_timezone: str | None = None
    server: str = ""
    sealed: bool = False
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    autonomous_system_number: int | None = None
    autonomous_system_organization: str | None = None


@dataclass(slots=True, kw_only=True)
class ParsedError:
    """Semantic parse output from one format adapter before finalization."""

    timestamp: datetime
    level: str
    message: str
    fields: ErrorFields
    raw_line: str
    pid: int | None = None
    tid: int | None = None
    connection: int | None = None


class ErrorLogFormat(Protocol):
    """One proxy error log format adapter."""

    name: str
    uses_source_timezone: bool
    access_line_marker: str | None

    def wrong_shape_hint(self, formats_env: str) -> str: ...

    def parse(self, line: str, zone: ZoneInfo) -> ParsedError | SkipReason: ...


@runtime_checkable
class MultilineErrorLogFormat(ErrorLogFormat, Protocol):
    """Error log format whose records can span multiple lines."""

    def looks_like_head(self, line: str) -> bool: ...

    def written_bytes(self, line: str) -> int: ...

    def classify_orphan(self, line: str) -> SkipReason: ...

    def continue_record(self, record: ErrorLine, line: str, record_bytes: int) -> int: ...


def strip_nul(text: str) -> str:
    """Remove NUL bytes, which PostgreSQL rejects in text columns."""
    return text.replace("\x00", "")


def clean_str(value: object) -> str | None:
    """Strip NUL bytes and outer whitespace from a string; None for non-strings or blanks."""
    if not isinstance(value, str):
        return None
    cleaned = strip_nul(value).strip()
    return cleaned or None


def combine_error_message(base: object, error: object) -> str | None:
    """Join a structured log's message and error strings without duplicating wrapped text."""
    left = clean_str(base)
    right = clean_str(error)
    if left and right:
        if left in right:
            return right
        if right in left:
            return left
        return f"{left}: {right}"
    return left or right


def parse_iso_utc(raw: object) -> datetime | None:
    """Parse an ISO 8601 or RFC 3339 timestamp with an explicit offset into UTC."""
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(UTC)
    except (ValueError, OverflowError):
        return None


def clip_utf8(text: str, max_bytes: int = RAW_LINE_MAX_BYTES) -> str:
    """Clip text to max_bytes of UTF-8 without splitting a character."""
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def finalize_error_line(
    parsed: ParsedError, *, log_format: str, source_timezone: str | None
) -> ErrorLine:
    """Sanitize NULs, bound message/raw_line sizes, sign the message, and clip varchar columns."""
    error_fields = parsed.fields
    for name in _OPTIONAL_FIELD_NAMES:
        value = getattr(error_fields, name)
        if value is not None:
            setattr(error_fields, name, strip_nul(value) or None)
    message = clip_utf8(strip_nul(parsed.message), MESSAGE_MAX_BYTES)
    raw_line = clip_utf8(strip_nul(parsed.raw_line), RAW_LINE_MAX_BYTES)
    signature = error_signature(message)
    error_line = ErrorLine(
        timestamp=parsed.timestamp,
        level=parsed.level,
        pid=parsed.pid,
        tid=parsed.tid,
        connection=parsed.connection,
        message=message,
        fields=error_fields,
        raw_line=raw_line,
        signature=signature,
        problem_key=problem_key(log_format, parsed.level, signature),
        log_format=log_format,
        source_timezone=source_timezone,
    )
    clip_columns(error_line)
    return error_line


def normalize_client(value: str) -> str | None:
    """An IP address without its IPv6 zone ID, or None for anything else."""
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return None
    return value.split("%", 1)[0]


def normalize_upstream(value: str) -> str | None:
    """The upstream's origin (scheme, host and port), or None when it does not parse."""
    if not value or _SPACE_OR_CONTROL.search(value):
        return None
    # urlsplit reads "nextcloud:8080" as scheme "nextcloud", so test for "://".
    if "://" not in value:
        return value
    scheme, _, rest = value.partition("://")
    if not scheme:
        return None
    if rest.startswith("unix:"):
        path_end = rest.find(":", len("unix:"))
        socket = rest if path_end == -1 else rest[:path_end]
        return f"{scheme}://{socket}" if socket != "unix:" else None
    try:
        parts = urlsplit(value)
        _ = parts.port
    except ValueError:
        return None
    if not parts.hostname:
        return None
    return f"{parts.scheme}://{parts.netloc}"


def normalize_host(value: str) -> str | None:
    """The host with A-Z lowercased and its port removed, or None when it is not a host."""
    if not value or _SPACE_OR_CONTROL.search(value):
        return None
    host = ascii_lower(value)
    if host.startswith("["):
        close = host.find("]")
        if close == -1:
            return None
        return host[1:close] or None
    if host.count(":") >= 2:
        return host
    return host.partition(":")[0] or None


def clip_columns(line: ErrorLine) -> None:
    """Clip fields to their varchar widths, so one long value never fails a flush."""
    error_fields = line.fields
    for name, width in ERROR_LOG_COLUMN_WIDTHS.items():
        value = getattr(error_fields, name)
        if value is not None and len(value) > width:
            setattr(error_fields, name, value[:width])
            log = logger.debug if name in _clipped_fields_warned else logger.warning
            _clipped_fields_warned.add(name)
            log(
                "log_field_clipped",
                field=name, length=len(value), width=width, ip_address=error_fields.client_ip,
            )

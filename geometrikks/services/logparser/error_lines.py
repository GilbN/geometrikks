"""nginx error log lines: head, trailing request fields and field values."""
from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from geometrikks.server.logging import get_logger
from geometrikks.services.logparser.error_signature import error_signature, problem_key
from geometrikks.services.logparser.formats.base import ascii_lower

logger = get_logger(__name__)

LINE_CAP_BYTES = 2047
RAW_LINE_MAX_BYTES = 2048

# error_logs varchar widths for the fields a line fills with free text.
ERROR_LOG_COLUMN_WIDTHS: dict[str, int] = {
    "method": 32,
    "http_version": 10,
    "host": 255,
    "server_name": 255,
    "upstream": 255,
    "context": 64,
}

# Fields already reported at warning level; later clips of a field log at debug.
_clipped_fields_warned: set[str] = set()

HEAD_PREFIX = re.compile(r"^\d{4}/\d\d/\d\d \d\d:\d\d:\d\d \[")
_HEAD = re.compile(
    r"(\d{4})/(\d\d)/(\d\d) (\d\d):(\d\d):(\d\d) "
    r"\[(emerg|alert|crit|error|warn|notice|info|debug)\] (\d+)#(\d+): (?:\*(\d+) )?"
)

FIELD_ORDER = ("client", "server", "request", "subrequest", "upstream", "host", "referrer")
_QUOTED = frozenset({"request", "subrequest", "upstream", "host", "referrer"})
_CONTEXT = "context"
_ORDER_INDEX = {name: index for index, name in enumerate(FIELD_ORDER)}
_MARKER = re.compile(r", (client|server|request|subrequest|upstream|host|referrer|context): ")
_PARTIAL_MARKERS = frozenset(
    f", {name}: "[:length]
    for name in (*FIELD_ORDER, _CONTEXT)
    for length in range(1, len(f", {name}: "))
)
_LONGEST_MARKER = max(len(f", {name}: ") for name in (*FIELD_ORDER, _CONTEXT))
_CONTEXT_VALUE = re.compile(r"[A-Za-z0-9_.]+\*?")
_CUT_ADDRESS = re.compile(r"[0-9A-Fa-f:.]+(?:%\S*)?")
_SPACE_OR_CONTROL = re.compile(r"[\s\x00-\x1f\x7f]")


@dataclass(slots=True)
class ErrorFields:
    """Request fields nginx appends to an error message."""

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
    pid: int
    tid: int
    connection: int | None
    message: str
    fields: ErrorFields
    raw_line: str
    signature: str = ""
    problem_key: str = ""
    log_format: str = "nginx"
    source_timezone: str = "UTC"
    server: str = ""
    sealed: bool = False
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    autonomous_system_number: int | None = None
    autonomous_system_organization: str | None = None


@dataclass(slots=True)
class _Walk:
    """A candidate start that parsed to the end of the line."""

    start: int
    values: dict[str, str | None] = field(default_factory=dict)
    cut: bool = False


def looks_like_head(line: str) -> bool:
    """True when the line starts like an error log head, parsed or not, after the NULs parsing drops."""
    return HEAD_PREFIX.match(line.replace("\x00", "")) is not None


def written_bytes(line: str) -> int:
    """Bytes nginx wrote for the line without its newline, estimating bytes lost to U+FFFD."""
    stripped = line.rstrip("\r\n")
    return len(stripped.encode("utf-8")) - 2 * stripped.count("\ufffd")


def is_at_cap(line: str) -> bool:
    """Whether the line reached nginx's line cap, estimating bytes lost to U+FFFD."""
    return written_bytes(line) >= LINE_CAP_BYTES


def clip_utf8(text: str, max_bytes: int = RAW_LINE_MAX_BYTES) -> str:
    """Clip text to max_bytes of UTF-8 without splitting a character."""
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def parse_error_line(line: str, zone: ZoneInfo, *, log_format: str = "nginx") -> ErrorLine | None:
    """Parse a head line, or return None when it does not parse as one."""
    # The cap counts the bytes nginx wrote, NULs included.
    at_cap = is_at_cap(line)
    text = line.replace("\x00", "").rstrip("\r\n")
    head = _HEAD.match(text)
    if head is None:
        return None
    year, month, day, hour, minute, second = (int(part) for part in head.group(1, 2, 3, 4, 5, 6))
    try:
        local = datetime(year, month, day, hour, minute, second, tzinfo=zone, fold=0)
    except ValueError:
        return None
    message, fields = parse_trailing_fields(text[head.end():], at_cap=at_cap)
    connection = head.group(10)
    level = head.group(7)
    signature = error_signature(message)
    error_line = ErrorLine(
        timestamp=local.astimezone(UTC),
        level=level,
        pid=int(head.group(8)),
        tid=int(head.group(9)),
        connection=int(connection) if connection is not None else None,
        message=message,
        fields=fields,
        raw_line=clip_utf8(text),
        signature=signature,
        problem_key=problem_key(log_format, level, signature),
        log_format=log_format,
        source_timezone=zone.key,
    )
    clip_columns(error_line)
    return error_line


def parse_trailing_fields(text: str, *, at_cap: bool) -> tuple[str, ErrorFields]:
    """Split a message from the request fields nginx appended to it."""
    starts = [marker.start() for marker in _MARKER.finditer(text)]
    if not starts:
        return text, ErrorFields()
    end = len(text)
    dropped_partial = False
    if at_cap:
        end = _end_without_partial_marker(text)
        dropped_partial = end < len(text)

    best: _Walk | None = None
    for start in starts:
        if start >= end:
            break
        walk = _walk(text, start, end, at_cap=at_cap, dropped_partial=dropped_partial)
        if walk is None:
            continue
        if best is None or (len(walk.values), not walk.cut) > (len(best.values), not best.cut):
            best = walk
    if best is None:
        return text, ErrorFields()
    fields = _fields_from(best)
    fields.cut = best.cut or dropped_partial
    return text[:best.start], fields


def _end_without_partial_marker(text: str) -> int:
    for length in range(min(_LONGEST_MARKER, len(text)), 0, -1):
        if text[-length:] in _PARTIAL_MARKERS:
            return len(text) - length
    return len(text)


def _allowed(name: str, last_index: int, context_seen: bool) -> bool:
    if name == _CONTEXT:
        return not context_seen
    return _ORDER_INDEX[name] > last_index


def _walk(text: str, start: int, end: int, *, at_cap: bool, dropped_partial: bool) -> _Walk | None:
    walk = _Walk(start=start)
    last_index = -1
    context_seen = False
    position = start
    # A cut value is one that runs into the real end of a line at the cap.
    runs_off = at_cap and not dropped_partial
    while position < end:
        marker = _MARKER.match(text, position, end)
        if marker is None:
            return None
        name = marker.group(1)
        if not _allowed(name, last_index, context_seen):
            return None
        if name == _CONTEXT:
            context_seen = True
        else:
            last_index = _ORDER_INDEX[name]
        value_start = marker.end()

        if value_start == end:
            if not runs_off and (name in _QUOTED or name in {"client", _CONTEXT}):
                return None
            walk.values[name] = None
            walk.cut = walk.cut or runs_off
            return walk

        if name in _QUOTED:
            if text[value_start] != '"':
                return None
            close = _closing_quote(text, value_start + 1, end, last_index, context_seen)
            if close is None:
                if not at_cap:
                    return None
                walk.values[name] = None if name in {"host", "upstream"} else text[value_start + 1:end]
                walk.cut = True
                return walk
            walk.values[name] = text[value_start + 1:close]
            position = close + 1
            continue

        next_marker = _MARKER.search(text, value_start, end)
        value_end = next_marker.start() if next_marker is not None else end
        value = text[value_start:value_end]
        is_cut = next_marker is None and runs_off
        if name == "client":
            if is_cut:
                unix_prefix = value.startswith("unix:") or "unix:".startswith(value)
                if not unix_prefix and _CUT_ADDRESS.fullmatch(value) is None:
                    return None
                walk.values[name] = None
            elif _is_client(value):
                walk.values[name] = value
            else:
                return None
        elif name == _CONTEXT:
            if _CONTEXT_VALUE.fullmatch(value) is None:
                return None
            walk.values[name] = None if is_cut else value
        else:
            walk.values[name] = value or None
        if is_cut:
            walk.cut = True
        position = value_end

    return walk


def _closing_quote(text: str, search_from: int, end: int, last_index: int, context_seen: bool) -> int | None:
    quote = text.find('"', search_from, end)
    while quote != -1:
        if quote + 1 == end:
            return quote
        marker = _MARKER.match(text, quote + 1, end)
        if marker is not None and _allowed(marker.group(1), last_index, context_seen):
            return quote
        quote = text.find('"', quote + 1, end)
    return None


def _is_client(value: str) -> bool:
    if value.startswith("unix:"):
        return True
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return False
    return True


def _fields_from(walk: _Walk) -> ErrorFields:
    values = walk.values
    fields = ErrorFields()
    if (client := values.get("client")) is not None:
        fields.client_ip = normalize_client(client)
    fields.server_name = values.get("server")
    if (request := values.get("request")) is not None:
        fields.method, fields.url, fields.http_version = _split_request(request)
    if (upstream := values.get("upstream")) is not None:
        fields.upstream = normalize_upstream(upstream)
    if (host := values.get("host")) is not None:
        fields.host = normalize_host(host)
    fields.referrer = values.get("referrer") or None
    fields.context = values.get(_CONTEXT)
    return fields


def _split_request(request: str) -> tuple[str | None, str | None, str | None]:
    method, separator, rest = request.partition(" ")
    if not separator:
        return method or None, None, None
    target, separator, protocol = rest.rpartition(" ")
    if separator and protocol.startswith("HTTP/"):
        return method or None, target or None, protocol
    return method or None, rest or None, None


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
    fields = line.fields
    for name, width in ERROR_LOG_COLUMN_WIDTHS.items():
        value = getattr(fields, name)
        if value is not None and len(value) > width:
            setattr(fields, name, value[:width])
            log = logger.debug if name in _clipped_fields_warned else logger.warning
            _clipped_fields_warned.add(name)
            log(
                "log_field_clipped",
                field=name, length=len(value), width=width, ip_address=fields.client_ip,
            )

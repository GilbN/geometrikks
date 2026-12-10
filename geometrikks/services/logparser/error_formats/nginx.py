"""nginx error log adapter: head line, trailing request fields, cap and continuations."""
from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field, fields
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from geometrikks.services.logparser.error_lines import (
    ErrorFields,
    ErrorLine,
    ParsedError,
    SkipReason,
    clip_columns,
    clip_utf8,
    normalize_client,
    normalize_host,
    normalize_upstream,
    strip_nul,
)

LINE_CAP_BYTES = 2047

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
_CONTINUATION_FIELDS = tuple(entry.name for entry in fields(ErrorFields) if entry.name != "cut")


@dataclass(slots=True)
class _Walk:
    """A candidate start that parsed to the end of the line."""

    start: int
    values: dict[str, str | None] = field(default_factory=dict)
    cut: bool = False


def looks_like_head(line: str) -> bool:
    """True when the line starts like an error log head, parsed or not, after the NULs parsing drops."""
    return HEAD_PREFIX.match(strip_nul(line)) is not None


def written_bytes(line: str) -> int:
    """Bytes nginx wrote for the line without its newline, estimating bytes lost to U+FFFD."""
    stripped = line.rstrip("\r\n")
    return len(stripped.encode("utf-8")) - 2 * stripped.count("\ufffd")


def is_at_cap(line: str) -> bool:
    """Whether the line reached nginx's line cap, estimating bytes lost to U+FFFD."""
    return written_bytes(line) >= LINE_CAP_BYTES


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
    error_fields = _fields_from(best)
    error_fields.cut = best.cut or dropped_partial
    return text[:best.start], error_fields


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
    error_fields = ErrorFields()
    if (client := values.get("client")) is not None:
        error_fields.client_ip = normalize_client(client)
    error_fields.server_name = values.get("server")
    if (request := values.get("request")) is not None:
        error_fields.method, error_fields.url, error_fields.http_version = _split_request(request)
    if (upstream := values.get("upstream")) is not None:
        error_fields.upstream = normalize_upstream(upstream)
    if (host := values.get("host")) is not None:
        error_fields.host = normalize_host(host)
    error_fields.referrer = values.get("referrer") or None
    error_fields.context = values.get(_CONTEXT)
    return error_fields


def _split_request(request: str) -> tuple[str | None, str | None, str | None]:
    method, separator, rest = request.partition(" ")
    if not separator:
        return method or None, None, None
    target, separator, protocol = rest.rpartition(" ")
    if separator and protocol.startswith("HTTP/"):
        return method or None, target or None, protocol
    return method or None, rest or None, None


class NginxErrorFormat:
    """Parses nginx error log lines and stitches multi-line continuations."""

    name = "nginx"
    uses_source_timezone = True
    access_line_marker: str | None = None

    def wrong_shape_hint(self, formats_env: str) -> str:
        return f"Lines look like JSON; set {formats_env} to caddy-json or traefik-json."

    def looks_like_head(self, line: str) -> bool:
        return looks_like_head(line)

    def written_bytes(self, line: str) -> int:
        return written_bytes(line)

    def classify_orphan(self, line: str) -> SkipReason:
        if strip_nul(line).lstrip().startswith("{"):
            return SkipReason.WRONG_SHAPE
        return SkipReason.INVALID

    def parse(self, line: str, zone: ZoneInfo) -> ParsedError | SkipReason:
        # The cap counts the bytes nginx wrote, NULs included.
        at_cap = is_at_cap(line)
        text = strip_nul(line).rstrip("\r\n")
        if text.lstrip().startswith("{"):
            return SkipReason.WRONG_SHAPE
        head = _HEAD.match(text)
        if head is None:
            return SkipReason.INVALID
        year, month, day, hour, minute, second = (int(part) for part in head.group(1, 2, 3, 4, 5, 6))
        try:
            local = datetime(year, month, day, hour, minute, second, tzinfo=zone, fold=0)
        except ValueError:
            return SkipReason.INVALID
        message, error_fields = parse_trailing_fields(text[head.end():], at_cap=at_cap)
        connection = head.group(10)
        return ParsedError(
            timestamp=local.astimezone(UTC),
            level=head.group(7),
            pid=int(head.group(8)),
            tid=int(head.group(9)),
            connection=int(connection) if connection is not None else None,
            message=message,
            fields=error_fields,
            raw_line=text,
        )

    def continue_record(self, record: ErrorLine, line: str, record_bytes: int) -> int:
        """Append a continuation line to an open nginx record and return updated byte count."""
        # nginx caps a whole record, newlines included, so count the joining newline.
        record_bytes += 1 + written_bytes(line)
        text = strip_nul(line).rstrip("\r\n")
        record.raw_line = clip_utf8(f"{record.raw_line}\n{text}")
        if not text:
            return record_bytes
        at_cap = record_bytes >= LINE_CAP_BYTES
        _message, trailing = parse_trailing_fields(text, at_cap=at_cap)
        for name in _CONTINUATION_FIELDS:
            if getattr(record.fields, name) is None:
                setattr(record.fields, name, getattr(trailing, name))
        clip_columns(record)
        return record_bytes

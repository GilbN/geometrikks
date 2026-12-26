"""nginx error line parsing: head, trailing fields, cut lines and field values."""
from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
import structlog

from geometrikks.services.logparser import error_lines
from geometrikks.services.logparser.error_formats import (
    parse_error_line,
    parse_error_line_result,
)
from geometrikks.services.logparser.error_formats.nginx import (
    LINE_CAP_BYTES,
    is_at_cap,
    looks_like_head,
    parse_trailing_fields,
)
from geometrikks.services.logparser.error_lines import (
    ErrorFields,
    ErrorLine,
    SkipReason,
    clip_utf8,
    normalize_client,
    normalize_host,
    normalize_upstream,
)
from geometrikks.services.logparser.error_signature import problem_key

UTC_ZONE = ZoneInfo("UTC")
HEAD = "2026/08/26 02:04:11 [error] 31#31: *1052 "
REQUEST_FIELDS = ', client: 192.0.2.7, server: _, request: "GET / HTTP/1.1"'


def at_cap(prefix: str, suffix: str) -> str:
    """Pad the message between prefix and suffix so the line is exactly at nginx's cap."""
    padding = LINE_CAP_BYTES - len((prefix + suffix).encode())
    assert padding > 0
    line = prefix + "x" * padding + suffix
    assert len(line.encode()) == LINE_CAP_BYTES
    return line


def message_of(line: str) -> str:
    """The text after the head, as the parser sees it."""
    assert line.startswith(HEAD)
    return line[len(HEAD):]


def parse(line: str, zone: ZoneInfo = UTC_ZONE) -> ErrorLine:
    parsed = parse_error_line(line, zone)
    assert parsed is not None
    return parsed


# Spec fixtures


def test_trailing_raw_quote_in_request_target() -> None:
    text = (
        'open() "/usr/share/nginx/html/"><script>" failed (2: No such file or directory), '
        'client: 192.0.2.7, server: _, request: "GET /"><script> HTTP/1.1", host: "example.com"'
    )
    assert parse_trailing_fields(text, at_cap=False) == (
        'open() "/usr/share/nginx/html/"><script>" failed (2: No such file or directory)',
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url='/"><script>',
            http_version="HTTP/1.1", host="example.com",
        ),
    )


def test_trailing_quoted_host_inside_message() -> None:
    text = (
        'upstream rejected header, host: "evil.example" sent twice'
        + REQUEST_FIELDS + ', host: "app.example.com"'
    )
    assert parse_trailing_fields(text, at_cap=False) == (
        'upstream rejected header, host: "evil.example" sent twice',
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/",
            http_version="HTTP/1.1", host="app.example.com",
        ),
    )


def test_trailing_open_path_with_context_marker() -> None:
    text = (
        'open() "/var/www/a, context: bogus/index.html" failed (2: No such file or directory), '
        'client: 192.0.2.7, server: _, request: "GET /a, context: bogus/index.html HTTP/1.1", '
        'host: "example.com"'
    )
    assert parse_trailing_fields(text, at_cap=False) == (
        'open() "/var/www/a, context: bogus/index.html" failed (2: No such file or directory)',
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET",
            url="/a, context: bogus/index.html", http_version="HTTP/1.1", host="example.com",
        ),
    )


def test_trailing_cut_inside_open_path() -> None:
    line = at_cap(HEAD + 'open() "/var/www/', "")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (message_of(line), ErrorFields())


def test_trailing_cut_inside_open_path_ending_in_partial_marker() -> None:
    line = at_cap(HEAD + 'open() "', "/var/www/a, ho")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (message_of(line), ErrorFields())
    assert parsed.raw_line == line


def test_failed_walk_before_partial_marker_keeps_the_marker_in_the_message() -> None:
    line = at_cap(HEAD + 'open() "', "/var/www/a, context: bogus/, ho")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (message_of(line), ErrorFields())
    assert parsed.message.endswith(", ho")


@pytest.mark.parametrize("cut_value", ["u", "uni", "unix"])
def test_client_cut_inside_unix_prefix_keeps_earlier_fields(cut_value: str) -> None:
    line = at_cap(HEAD + "upstream timed out", f", context: ngx.timer, client: {cut_value}")
    parsed = parse(line)
    assert parsed.fields.context == "ngx.timer"
    assert parsed.fields.client_ip is None
    assert parsed.fields.cut is True


def test_trailing_cut_after_host_marker() -> None:
    line = at_cap(
        HEAD + "upstream sent too big header",
        " while reading response header from upstream" + REQUEST_FIELDS + ", host: ",
    )
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/",
            http_version="HTTP/1.1", cut=True,
        ),
    )


def test_trailing_cut_inside_host_value() -> None:
    line = at_cap(HEAD + "upstream sent too big header", REQUEST_FIELDS + ', host: "exa')
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/",
            http_version="HTTP/1.1", cut=True,
        ),
    )


def test_trailing_cut_inside_host_marker() -> None:
    line = at_cap(HEAD + "upstream sent too big header", REQUEST_FIELDS + ", ho")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/",
            http_version="HTTP/1.1", cut=True,
        ),
    )
    assert parsed.raw_line == line


def test_invalid_utf8_line_gets_no_cut_allowance() -> None:
    suffix = b', host: "exa'
    raw = HEAD.encode()
    filler = 726 - len(raw) - len(suffix)
    raw += (b"\xff\xfe\xc3" * filler)[:filler] + suffix
    assert len(raw) == 726
    text = raw.decode("utf-8", errors="replace")

    assert len(text.encode()) >= LINE_CAP_BYTES
    assert is_at_cap(text) is False
    parsed = parse(text)
    assert (parsed.message, parsed.fields) == (message_of(text), ErrorFields())


def test_trailing_cut_inside_client() -> None:
    line = at_cap(HEAD + "connect() failed", ", client: 192.0.2.1")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(cut=True),
    )


def test_trailing_cut_inside_ipv6_upstream() -> None:
    line = at_cap(
        HEAD + "connect() failed",
        ', client: 192.0.2.7, server: _, request: "GET /api HTTP/1.1", upstream: "http://[2001:db8::',
    )
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/api",
            http_version="HTTP/1.1", cut=True,
        ),
    )


def test_trailing_timer_context_without_client() -> None:
    text = "[lua] crowdsec.lua:120: refresh failed, context: ngx.timer"
    assert parse_trailing_fields(text, at_cap=False) == (
        "[lua] crowdsec.lua:120: refresh failed",
        ErrorFields(context="ngx.timer"),
    )


def test_trailing_stream_module_bytes_fields_stay_null() -> None:
    text = (
        "upstream timed out (110: Connection timed out) while proxying connection, "
        'client: 192.0.2.7, server: 0.0.0.0:443, upstream: "198.51.100.3:443", '
        "bytes from/to client:0/0, bytes from/to upstream:0/0"
    )
    assert parse_trailing_fields(text, at_cap=False) == (text, ErrorFields())


def test_trailing_host_in_message_before_real_context() -> None:
    text = "[lua] api.lua:40: connect failed, host: lapi.internal, port: 8080, context: ngx.timer"
    assert parse_trailing_fields(text, at_cap=False) == (
        "[lua] api.lua:40: connect failed, host: lapi.internal, port: 8080",
        ErrorFields(context="ngx.timer"),
    )


def test_trailing_bad_host_header_keeps_client_and_request() -> None:
    text = (
        "client sent invalid host header while reading client request headers"
        + REQUEST_FIELDS + ', host: "bad host"'
    )
    assert parse_trailing_fields(text, at_cap=False) == (
        "client sent invalid host header while reading client request headers",
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/", http_version="HTTP/1.1",
        ),
    )


def test_timing_worst_case() -> None:
    fragments = ['", host: "', '", upstream: "', ", client: "]
    body = ""
    index = 0
    while len((HEAD + body).encode()) < LINE_CAP_BYTES:
        body += fragments[index % len(fragments)]
        index += 1
    line = (HEAD + body).encode()[:LINE_CAP_BYTES].decode() + "\n"
    assert len(line.encode()) == 2048

    started = time.perf_counter()
    parsed = parse_error_line(line, UTC_ZONE)
    elapsed = time.perf_counter() - started

    assert parsed is not None
    assert elapsed < 0.25


# Head and values


def test_head_parses_level_pid_tid_conn() -> None:
    line = (
        "2026/08/26 02:04:11 [error] 31#31: *1052 connect() failed (111: Connection refused) "
        'while connecting to upstream, client: 192.0.2.7, server: _, request: "GET /api HTTP/1.1", '
        'upstream: "http://127.0.0.1:8051/api", host: "app.example.com"'
    )
    parsed = parse(line)
    assert parsed.level == "error"
    assert (parsed.pid, parsed.tid, parsed.connection) == (31, 31, 1052)
    assert parsed.message == "connect() failed (111: Connection refused) while connecting to upstream"
    assert parsed.fields == ErrorFields(
        client_ip="192.0.2.7", server_name="_", method="GET", url="/api",
        http_version="HTTP/1.1", upstream="http://127.0.0.1:8051", host="app.example.com",
    )
    assert parsed.timestamp == datetime(2026, 8, 26, 2, 4, 11, tzinfo=UTC)
    assert parsed.raw_line == line
    assert (parsed.log_format, parsed.server) == ("nginx", "")
    assert parsed.signature == parsed.message
    assert parsed.problem_key == problem_key("nginx", "error", parsed.signature)


def test_head_without_connection() -> None:
    parsed = parse("2026/08/26 02:04:11 [notice] 1#1: signal process started\n")
    assert parsed.connection is None
    assert (parsed.level, parsed.pid, parsed.tid) == ("notice", 1, 1)
    assert parsed.message == "signal process started"
    assert parsed.raw_line == "2026/08/26 02:04:11 [notice] 1#1: signal process started"


def test_time_in_source_zone_to_utc() -> None:
    parsed = parse("2026/07/01 12:00:00 [warn] 1#1: hello", ZoneInfo("Europe/Oslo"))
    assert parsed.timestamp == datetime(2026, 7, 1, 10, 0, tzinfo=UTC)
    assert parsed.timestamp.utcoffset() == timedelta(0)
    assert parsed.source_timezone == "Europe/Oslo"


def test_dst_overlap_takes_first() -> None:
    parsed = parse("2026/10/25 02:30:00 [warn] 1#1: hello", ZoneInfo("Europe/Oslo"))
    assert parsed.timestamp == datetime(2026, 10, 25, 0, 30, tzinfo=UTC)


def test_unknown_log_format_rejected_and_known_formats_stamped() -> None:
    with pytest.raises(ValueError, match="openresty"):
        parse_error_line("2026/07/01 12:00:00 [warn] 1#1: hello", UTC_ZONE, log_format="openresty")
    parsed = parse_error_line("2026/07/01 12:00:00 [warn] 1#1: hello", UTC_ZONE, log_format="nginx")
    assert parsed is not None and parsed.log_format == "nginx"


def test_nul_bytes_stripped() -> None:
    parsed = parse("2026/08/26 02:04:11 [error] 7#7: bad\x00 byte, client: 192.0.2.7, server: _\x00")
    assert parsed.message == "bad byte"
    assert parsed.fields.client_ip == "192.0.2.7"
    assert parsed.fields.server_name == "_"
    assert "\x00" not in parsed.raw_line


def test_no_head_returns_none() -> None:
    assert parse_error_line("stack traceback:", UTC_ZONE) is None
    assert looks_like_head("stack traceback:") is False

    assert parse_error_line("2026/08/26 02:04:11 [error] garbage", UTC_ZONE) is None
    assert looks_like_head("2026/08/26 02:04:11 [error] garbage") is True


@pytest.mark.parametrize(
    "line",
    [
        "2026/08/26 02:04:11 [fatal] 1#1: unknown level",
        "2026/13/26 02:04:11 [error] 1#1: bad month",
        "2026/08/26 02:04:11 [error] 1#: missing tid",
    ],
)
def test_bad_heads_return_none(line: str) -> None:
    assert parse_error_line(line, UTC_ZONE) is None
    assert looks_like_head(line) is True


def test_unquoted_value_stops_at_known_marker() -> None:
    text = 'bad, server: stray, client: 192.0.2.7, server: _, request: "GET / HTTP/1.1"'
    assert parse_trailing_fields(text, at_cap=False) == (
        "bad, server: stray",
        ErrorFields(client_ip="192.0.2.7", server_name="_", method="GET", url="/", http_version="HTTP/1.1"),
    )


def test_invalid_client_rejects_candidate() -> None:
    parsed = parse("2026/08/26 02:04:11 [error] 7#7: failure, client: bogus, server: _, context: ngx.timer")
    assert parsed.message == "failure, client: bogus"
    assert parsed.fields == ErrorFields(server_name="_", context="ngx.timer")


def test_context_only_tail() -> None:
    parsed = parse("2026/08/26 02:04:11 [error] 7#7: [lua] api.lua:12: boom, context: ngx.timer")
    assert parsed.message == "[lua] api.lua:12: boom"
    assert parsed.fields.context == "ngx.timer"
    assert parsed.fields.client_ip is None


def test_context_between_fields() -> None:
    text = "[lua] live.lua:9: denied, client: 192.0.2.7, context: access_by_lua*, server: _"
    assert parse_trailing_fields(text, at_cap=False) == (
        "[lua] live.lua:9: denied",
        ErrorFields(client_ip="192.0.2.7", server_name="_", context="access_by_lua*"),
    )


def test_client_zone_id_dropped() -> None:
    assert normalize_client("fe80::1%eth0") == "fe80::1"
    assert normalize_client("192.0.2.1%junk") is None
    assert normalize_client("2001:db8::1") == "2001:db8::1"
    assert normalize_client("unix:") is None
    assert normalize_client("192.0.2.7") == "192.0.2.7"

    _, fields = parse_trailing_fields("oops, client: fe80::1%eth0, server: _", at_cap=False)
    assert fields == ErrorFields(client_ip="fe80::1", server_name="_")
    message, fields = parse_trailing_fields("oops, client: unix:, server: _", at_cap=False)
    assert (message, fields) == ("oops", ErrorFields(server_name="_"))


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("http://unix:/run/app.sock:/api", "http://unix:/run/app.sock"),
        ("nextcloud:8080", "nextcloud:8080"),
        ("http://[2001:db8::1]:8443/x", "http://[2001:db8::1]:8443"),
        ("http://host:99999/", None),
        ("http://127.0.0.1:8051/api", "http://127.0.0.1:8051"),
        ("http://[2001:db8::", None),
        ("http://bad host/", None),
        ("", None),
    ],
)
def test_upstream_values(value: str, expected: str | None) -> None:
    assert normalize_upstream(value) == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("Example.COM:443", "example.com"),
        ("[2001:db8::1]:443", "2001:db8::1"),
        ("[2001:db8::1]", "2001:db8::1"),
        ("2001:db8::1", "2001:db8::1"),
        ("example.com.", "example.com."),
        ("CAF\u00c9.Example", "caf\u00c9.example"),
        ("\u0130.example:443", "\u0130.example"),
        ("bad host", None),
        ("tab\thost", None),
        ("", None),
    ],
)
def test_host_values(value: str, expected: str | None) -> None:
    assert normalize_host(value) == expected


def test_long_fields_clipped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(error_lines, "_clipped_fields_warned", set())
    line = (
        f"2026/08/26 02:04:11 [error] 7#7: too long, client: 192.0.2.7, server: _, "
        f'request: "{"G" * 40} / HTTP/1.1", host: "{"h" * 300}"'
    )
    with structlog.testing.capture_logs() as logs:
        parsed = parse(line)

    assert parsed.fields.host == "h" * 255
    assert parsed.fields.method == "G" * 32
    clipped = sorted(
        (log["log_level"], log["field"], log["length"], log["width"])
        for log in logs if log["event"] == "log_field_clipped"
    )
    assert clipped == [("warning", "host", 300, 255), ("warning", "method", 40, 32)]


def test_clip_utf8_keeps_whole_characters() -> None:
    clipped = clip_utf8("a" * 2047 + "é")
    assert clipped == "a" * 2047
    assert len(clipped.encode()) == 2047
    assert clip_utf8("short") == "short"


def test_raw_line_clipped_to_cap() -> None:
    line = "2026/08/26 02:04:11 [error] 7#7: " + "é" * 2000
    parsed = parse(line)
    assert len(parsed.raw_line.encode()) <= 2048
    assert line.startswith(parsed.raw_line)


# Cut lines and the pick


def test_at_cap_boundary() -> None:
    assert is_at_cap(at_cap(HEAD, "")) is True
    below = at_cap(HEAD, "")[:-1]
    assert len(below.encode()) == LINE_CAP_BYTES - 1
    assert is_at_cap(below) is False


def test_dropped_partial_marker_does_not_count_as_a_cut_field() -> None:
    line = at_cap(HEAD + "upstream sent", ' bad header, host: "foo, client: 192.0.2.7, se')
    parsed = parse(line)
    assert parsed.message.endswith('bad header, host: "foo')
    assert (parsed.message, parsed.fields) == (
        message_of(line).removesuffix(", client: 192.0.2.7, se"),
        ErrorFields(client_ip="192.0.2.7", cut=True),
    )


def test_empty_quoted_value_before_dropped_partial_marker_is_rejected() -> None:
    line = at_cap(HEAD + "upstream sent", REQUEST_FIELDS + ", host: , se")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (message_of(line), ErrorFields())


def test_empty_server_before_dropped_partial_marker_is_complete() -> None:
    line = at_cap(HEAD + "upstream sent", ", client: 192.0.2.7, server: , re")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).removesuffix(", client: 192.0.2.7, server: , re"),
        ErrorFields(client_ip="192.0.2.7", cut=True),
    )


def test_empty_server_at_end_of_short_line() -> None:
    assert parse_trailing_fields("oops, client: 192.0.2.7, server: ", at_cap=False) == (
        "oops",
        ErrorFields(client_ip="192.0.2.7"),
    )


def test_cut_unix_client_with_space_keeps_earlier_fields() -> None:
    line = at_cap(HEAD + "[lua] api.lua:9: boom", ", context: ngx.timer, client: unix:/run/my sock")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).removesuffix(", context: ngx.timer, client: unix:/run/my sock"),
        ErrorFields(context="ngx.timer", cut=True),
    )


def test_cut_ipv6_client_with_zone_is_kept_as_cut() -> None:
    line = at_cap(HEAD + "connect() failed", ", client: fe80::1%et")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).removesuffix(", client: fe80::1%et"),
        ErrorFields(cut=True),
    )


def test_prose_after_client_marker_at_cap_stays_in_message() -> None:
    line = at_cap(HEAD + "upstream said", ", client: hello there xxx")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (message_of(line), ErrorFields())


def test_cut_context_stores_null() -> None:
    line = at_cap(HEAD + "[lua] api.lua:9: boom", ", client: 192.0.2.7, context: ngx.ti")
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).removesuffix(", client: 192.0.2.7, context: ngx.ti"),
        ErrorFields(client_ip="192.0.2.7", cut=True),
    )


def test_cut_request_keeps_text_without_opening_quote() -> None:
    line = at_cap(HEAD + "upstream sent too big header", ', client: 192.0.2.7, server: _, request: "GET /very/long/pa')
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(client_ip="192.0.2.7", server_name="_", method="GET", url="/very/long/pa", cut=True),
    )


def test_cut_referrer_keeps_text_without_opening_quote() -> None:
    line = at_cap(
        HEAD + "upstream sent too big header",
        REQUEST_FIELDS + ', host: "example.com", referrer: "https://ref.example/pa',
    )
    parsed = parse(line)
    assert (parsed.message, parsed.fields) == (
        message_of(line).split(", client: ")[0],
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/", http_version="HTTP/1.1",
            host="example.com", referrer="https://ref.example/pa", cut=True,
        ),
    )


def test_subrequest_is_parsed_but_not_stored() -> None:
    text = (
        "auth request unexpected status: 500"
        + REQUEST_FIELDS + ', subrequest: "/auth", host: "example.com"'
    )
    message, fields = parse_trailing_fields(text, at_cap=False)
    assert (message, fields) == (
        "auth request unexpected status: 500",
        ErrorFields(
            client_ip="192.0.2.7", server_name="_", method="GET", url="/",
            http_version="HTTP/1.1", host="example.com",
        ),
    )
    assert not hasattr(fields, "subrequest")


def test_clip_logs_warning_once_then_debug(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(error_lines, "_clipped_fields_warned", set())
    line = f'2026/08/26 02:04:11 [error] 7#7: too long, client: 192.0.2.7, host: "{"h" * 300}"'
    with structlog.testing.capture_logs() as logs:
        parse(line)
        parse(line)

    levels = [log["log_level"] for log in logs if log["event"] == "log_field_clipped"]
    assert levels == ["warning", "debug"]


def test_a_head_with_a_leading_nul_looks_like_a_head() -> None:
    assert looks_like_head("\x002026/08/26 02:04:11 [error] 7#7: bad byte") is True


@pytest.mark.parametrize("log_format", ["traefik-json", "caddy-json"])
def test_json_error_line_nested_too_deep_is_skipped(log_format: str) -> None:
    line = '{"x":' + "[" * 200_000 + "]" * 200_000 + "}"
    assert parse_error_line_result(line, ZoneInfo("UTC"), log_format=log_format) == (None, SkipReason.INVALID)

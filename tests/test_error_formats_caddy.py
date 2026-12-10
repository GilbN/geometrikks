"""Caddy JSON error log adapter (caddy-json)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from geometrikks.domain.error_logs.schemas import ERROR_LEVELS
from geometrikks.services.logparser.error_formats import (
    parse_error_line,
    parse_error_line_result,
)
from geometrikks.services.logparser.error_formats.caddy import _LEVEL_MAP
from geometrikks.services.logparser.error_lines import MESSAGE_MAX_BYTES, SkipReason

UTC_ZONE = ZoneInfo("UTC")

# Captured Caddy v2 http.log.error line for a 502 reverse_proxy dial failure.
# Caddy's errLogValues emits msg, status, err_id and err_trace with no "error" key.
CADDY_HTTP_ERROR = json.dumps({
    "level": "error",
    "ts": 1796552130.456789,
    "logger": "http.log.error",
    "msg": "dial tcp 192.0.2.50:8080: connect: connection refused",
    "request": {
        "remote_ip": "198.51.100.1",
        "remote_port": "51432",
        "client_ip": "203.0.113.42",
        "proto": "HTTP/2.0",
        "method": "GET",
        "host": "App.Example.com:443",
        "uri": "/api/items?page=2",
        "headers": {
            "Referer": ["https://app.example.com/dashboard"],
            "X-Forwarded-For": ["192.0.2.99"],
        },
        "tls": {
            "resumed": False,
            "version": 772,
            "server_name": "app.example.com",
        },
    },
    "duration": 0.002134,
    "status": 502,
    "err_id": "8q2v1x9a4",
    "err_trace": "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
})

# Captured Caddy v2 http.handlers.reverse_proxy mid-stream abort line.
CADDY_REVERSE_PROXY_ABORT = json.dumps({
    "level": "warn",
    "ts": 1796552131.5,
    "logger": "http.handlers.reverse_proxy",
    "msg": "aborting with incomplete response",
    "upstream": "192.0.2.50:8080",
    "duration": 1.234,
    "request": {
        "remote_ip": "203.0.113.42",
        "remote_port": "51433",
        "client_ip": "203.0.113.42",
        "proto": "HTTP/2.0",
        "method": "GET",
        "host": "app.example.com",
        "uri": "/stream",
        "headers": {},
    },
    "error": "http2: response body closed",
})


def test_caddy_level_map_stays_within_error_levels() -> None:
    assert set(_LEVEL_MAP.values()) <= set(ERROR_LEVELS)


def test_parse_caddy_http_log_error_extracts_request_and_dial_upstream() -> None:
    line = parse_error_line(CADDY_HTTP_ERROR, ZoneInfo("Europe/Oslo"), log_format="caddy-json")
    assert line is not None
    assert line.log_format == "caddy-json"
    assert line.source_timezone is None
    assert line.pid is None
    assert line.tid is None
    assert line.connection is None
    assert line.level == "error"
    assert line.timestamp == datetime.fromtimestamp(1796552130.456789, tz=UTC)
    assert line.message == "dial tcp 192.0.2.50:8080: connect: connection refused"
    assert line.fields.client_ip == "203.0.113.42"
    assert line.fields.method == "GET"
    assert line.fields.url == "/api/items?page=2"
    assert line.fields.http_version == "HTTP/2.0"
    assert line.fields.host == "app.example.com"
    assert line.fields.server_name == "app.example.com"
    assert line.fields.referrer == "https://app.example.com/dashboard"
    assert line.fields.upstream == "192.0.2.50:8080"
    assert line.fields.context == "http.log.error"


def test_parse_caddy_reverse_proxy_abort_uses_structured_upstream() -> None:
    line = parse_error_line(CADDY_REVERSE_PROXY_ABORT, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.level == "warn"
    assert line.message == "aborting with incomplete response: http2: response body closed"
    assert line.fields.upstream == "192.0.2.50:8080"
    assert line.fields.context == "http.handlers.reverse_proxy"
    assert line.fields.client_ip == "203.0.113.42"


@pytest.mark.parametrize(
    ("logger_name", "msg", "error_field", "err_trace", "expected_upstream"),
    [
        (
            "http.log.error",
            "dial tcp [2001:db8::5]:8080: i/o timeout",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            "[2001:db8::5]:8080",
        ),
        (
            "http.log.error",
            "dial udp4 192.0.2.53:53: connect: network is unreachable",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            "192.0.2.53:53",
        ),
        (
            "http.log.error",
            "dial unix /run/app.sock: connect: no such file or directory",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            "unix:/run/app.sock",
        ),
        (
            "http.log.error",
            "upstream failed",
            "dial tcp 192.0.2.51:9000: connect: connection refused",
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            "192.0.2.51:9000",
        ),
        (
            "http.handlers.reverse_proxy",
            "dial tcp 192.0.2.50:8080: connect: connection refused",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            None,
        ),
        (
            "http.log.error",
            "dial tcp: lookup backend.internal on 127.0.0.11:53: no such host",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            None,
        ),
        (
            "http.log.error",
            "dial tcp 192.0.2.50:8080: connect: connection refused",
            None,
            "fileserver.(*FileServer).ServeHTTP (staticfiles.go:210)",
            None,
        ),
        (
            "http.log.error",
            "EOF",
            None,
            "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
            None,
        ),
    ],
)
def test_caddy_gated_reverseproxy_dial_upstream_extraction(
    logger_name: str,
    msg: str,
    error_field: str | None,
    err_trace: str,
    expected_upstream: str | None,
) -> None:
    payload: dict[str, object] = {
        "level": "error",
        "ts": 1796552130.0,
        "logger": logger_name,
        "msg": msg,
        "err_trace": err_trace,
    }
    if error_field is not None:
        payload["error"] = error_field
    line = parse_error_line(json.dumps(payload), UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.fields.upstream == expected_upstream


def test_caddy_tls_handshake_and_acme_logs_extract_non_request_fields() -> None:
    handshake = json.dumps({
        "level": "debug",
        "ts": "2026-12-06T12:15:30.123+02:00",
        "logger": "tls.handshake",
        "msg": "no matching certificates and no custom selection logic",
        "remote_ip": "[2001:db8::9]:55120",
        "server_name": "Unknown.Example.COM",
    })
    line = parse_error_line(handshake, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.timestamp == datetime(2026, 12, 6, 10, 15, 30, 123000, tzinfo=UTC)
    assert line.fields.client_ip == "2001:db8::9"
    assert line.fields.server_name == "Unknown.Example.COM"
    assert line.fields.host == "unknown.example.com"
    assert line.fields.context == "tls.handshake"

    acme = json.dumps({
        "level": "error",
        "ts": 1796552130000,
        "logger": "tls.obtain",
        "msg": "could not get certificate from issuer",
        "identifier": "Cert.Example.com",
        "error": "HTTP 429 urn:ietf:params:acme:error:rateLimited",
    })
    acme_line = parse_error_line(acme, UTC_ZONE, log_format="caddy-json")
    assert acme_line is not None
    assert acme_line.fields.client_ip is None
    assert acme_line.fields.host == "cert.example.com"
    assert acme_line.fields.context == "tls.obtain"
    assert acme_line.message == (
        "could not get certificate from issuer: HTTP 429 urn:ietf:params:acme:error:rateLimited"
    )

    fallback = json.dumps({
        "level": "error",
        "ts": 1796552130.0,
        "logger": "tls.obtain",
        "msg": "certificate error",
        "server_name": "invalid host with spaces",
        "identifier": "Fallback.Example.com",
    })
    fallback_line = parse_error_line(fallback, UTC_ZONE, log_format="caddy-json")
    assert fallback_line is not None
    assert fallback_line.fields.host == "fallback.example.com"


def test_caddy_client_ip_falls_back_to_remote_ip_and_ignores_xff() -> None:
    raw = json.dumps({
        "level": "error",
        "ts": 1796552130.0,
        "logger": "http.log.error",
        "msg": "upstream failed",
        "request": {
            "client_ip": "-",
            "remote_ip": "198.51.100.7",
            "headers": {"X-Forwarded-For": ["192.0.2.99"]},
        },
    })
    line = parse_error_line(raw, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.fields.client_ip == "198.51.100.7"


@pytest.mark.parametrize("logger_name", ["http.log.access", "http.log.access.log0"])
def test_caddy_skips_access_loggers(logger_name: str) -> None:
    raw = json.dumps({
        "level": "error",
        "ts": 1796552130.0,
        "logger": logger_name,
        "msg": "handled request",
        "status": 502,
    })
    line, reason = parse_error_line_result(raw, UTC_ZONE, log_format="caddy-json")
    assert line is None
    assert reason == SkipReason.ACCESS_LINE


@pytest.mark.parametrize(
    ("raw_level", "expected"),
    [
        ("FATAL", "emerg"),
        ("panic", "crit"),
        ("dpanic", "crit"),
        ("error", "error"),
        ("warn", "warn"),
        ("warning", "warn"),
        ("info", "info"),
        ("debug", "debug"),
    ],
)
def test_caddy_level_mapping(raw_level: str, expected: str) -> None:
    raw = json.dumps({"level": raw_level, "ts": 1796552130.0, "msg": "boom"})
    line = parse_error_line(raw, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.level == expected


@pytest.mark.parametrize(
    "payload",
    [
        {"level": "error", "ts": True, "msg": "bool timestamp"},
        {"level": "error", "ts": False, "msg": "bool timestamp"},
        {"level": "error", "ts": 0, "msg": "zero timestamp"},
        {"level": "error", "ts": -5, "msg": "negative timestamp"},
        {"level": "error", "ts": 10**400, "msg": "huge timestamp"},
        {"level": "error", "ts": "2026-12-06T12:15:30", "msg": "naive iso timestamp"},
        {"level": "error", "ts": "9999-12-31T23:59:59-01:00", "msg": "overflow iso timestamp"},
        {"level": "unknown", "ts": 1796552130.0, "msg": "unknown level"},
        {"level": 500, "ts": 1796552130.0, "msg": "non-string level"},
        {"level": "error", "ts": 1796552130.0, "msg": "   ", "error": "\x00"},
    ],
)
def test_caddy_rejects_invalid_required_fields_without_raising(payload: dict[str, object]) -> None:
    raw = json.dumps(payload)
    line, reason = parse_error_line_result(raw, UTC_ZONE, log_format="caddy-json")
    assert line is None
    assert reason == SkipReason.INVALID


def test_caddy_handles_non_json_and_non_object_shapes() -> None:
    line, reason = parse_error_line_result("2026/12/06 10:00:00 [error] 1#1: boom", UTC_ZONE, log_format="caddy-json")
    assert line is None
    assert reason == SkipReason.WRONG_SHAPE

    for bad in ("{not valid json", "[1, 2, 3]", '{"ts": 1e400, "level": "error", "msg": "x"}'):
        parsed, skip_reason = parse_error_line_result(bad, UTC_ZONE, log_format="caddy-json")
        assert parsed is None
        assert skip_reason in (SkipReason.WRONG_SHAPE, SkipReason.INVALID)


def test_caddy_tolerates_mistyped_optional_fields_and_strips_json_nuls_and_clips() -> None:
    raw = json.dumps({
        "level": "error",
        "ts": 1796552130_000_000_000,
        "logger": "http.log.error\u0000",
        "msg": "a\u0000" + "x" * 3000,
        "upstream": 12345,
        "request": {
            "client_ip": ["not-a-string"],
            "remote_ip": "192.0.2.8\u0000",
            "method": 42,
            "uri": "\u0000",
            "headers": {"Referer": [999]},
            "tls": "not-a-dict",
        },
        "custom_plugin_blob": 1e308,
    })
    line = parse_error_line(raw, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert "\x00" not in line.message
    assert "\x00" not in line.raw_line
    assert len(line.message.encode("utf-8")) <= MESSAGE_MAX_BYTES
    assert line.fields.client_ip == "192.0.2.8"
    assert line.fields.method is None
    assert line.fields.url is None
    assert line.fields.referrer is None
    assert line.fields.server_name is None
    assert line.fields.upstream is None
    assert line.fields.context == "http.log.error"


def test_caddy_message_bidirectional_dedup() -> None:
    raw = json.dumps({
        "level": "error",
        "ts": 1796552130.0,
        "msg": "reverse proxy failed: connection refused",
        "error": "connection refused",
    })
    line = parse_error_line(raw, UTC_ZONE, log_format="caddy-json")
    assert line is not None
    assert line.message == "reverse proxy failed: connection refused"

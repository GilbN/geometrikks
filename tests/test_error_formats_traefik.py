"""Traefik JSON error log adapter (traefik-json, v3 zerolog and v2 logrus)."""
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
from geometrikks.services.logparser.error_formats.traefik import _LEVEL_MAP
from geometrikks.services.logparser.error_lines import MESSAGE_MAX_BYTES, SkipReason

UTC_ZONE = ZoneInfo("UTC")

# Captured Traefik v3 zerolog JSON error line (backend TLS error).
TRAEFIK_V3_ERROR = json.dumps({
    "level": "error",
    "error": "x509: certificate has expired or is not yet valid: current time 2026-12-06T10:15:30Z is after 2026-11-01T00:00:00Z",
    "time": "2026-12-06T11:15:30+01:00",
    "routerName": "api-router@docker",
    "serviceName": "api-svc@docker",
    "entryPointName": "websecure",
    "message": "500 Internal Server Error",
})

# Captured Traefik v2 logrus JSON error line (ACME renewal failure).
TRAEFIK_V2_ERROR = json.dumps({
    "level": "error",
    "msg": "Unable to obtain ACME certificate for domains \"app.example.com\": unable to generate a certificate for the domains [app.example.com]: error: one or more domains had a problem",
    "providerName": "letsencrypt.acme",
    "routerName": "app@file",
    "rule": "Host(`app.example.com`)",
    "time": "2026-12-06T10:20:00Z",
})

# Captured Traefik v3 JSON access log line (must be skipped).
TRAEFIK_ACCESS_LINE = json.dumps({
    "ClientAddr": "192.0.2.10:54321",
    "ClientHost": "192.0.2.10",
    "DownstreamStatus": 502,
    "Duration": 12000000,
    "OriginStatus": 502,
    "RequestHost": "app.example.com",
    "RequestMethod": "GET",
    "RequestPath": "/api",
    "StartUTC": "2026-12-06T10:15:30.123456Z",
    "level": "info",
    "msg": "",
    "time": "2026-12-06T10:15:30Z",
})


def test_traefik_level_map_stays_within_error_levels() -> None:
    assert set(_LEVEL_MAP.values()) <= set(ERROR_LEVELS)


def test_parse_traefik_v3_zerolog_line() -> None:
    line = parse_error_line(TRAEFIK_V3_ERROR, ZoneInfo("Europe/Oslo"), log_format="traefik-json")
    assert line is not None
    assert line.log_format == "traefik-json"
    assert line.source_timezone is None
    assert line.pid is None
    assert line.tid is None
    assert line.connection is None
    assert line.level == "error"
    assert line.timestamp == datetime(2026, 12, 6, 10, 15, 30, tzinfo=UTC)
    assert line.message.startswith("500 Internal Server Error: x509: certificate has expired")
    assert line.fields.upstream == "api-svc@docker"
    assert line.fields.server_name == "api-router@docker"
    assert line.fields.context == "api-router@docker"
    assert line.fields.client_ip is None
    assert line.fields.method is None
    assert line.fields.url is None
    assert line.fields.host is None
    assert "<time>" in line.signature


def test_parse_traefik_v2_logrus_line() -> None:
    line = parse_error_line(TRAEFIK_V2_ERROR, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert line.level == "error"
    assert line.timestamp == datetime(2026, 12, 6, 10, 20, 0, tzinfo=UTC)
    assert line.message.startswith("Unable to obtain ACME certificate")
    assert line.fields.server_name == "app@file"
    assert line.fields.context == "app@file"
    assert line.fields.upstream is None


def test_traefik_prefers_target_url_over_service_name_for_upstream() -> None:
    raw = json.dumps({
        "level": "debug",
        "time": "2026-12-06T10:15:30Z",
        "message": "'502 Bad Gateway' caused by: dial tcp 192.0.2.5:8080: connect: connection refused",
        "targetURL": "http://192.0.2.5:8080/healthz",
        "serviceName": "backend@docker",
    })
    line = parse_error_line(raw, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert line.fields.upstream == "http://192.0.2.5:8080"
    assert "'502 Bad Gateway'" in line.signature


@pytest.mark.parametrize(
    ("extra", "expected_context"),
    [
        ({"routerName": "r@docker", "middlewareName": "m@file"}, "r@docker"),
        ({"middlewareName": "crowdsec@file", "providerName": "file"}, "crowdsec@file"),
        ({"providerName": "docker", "entryPointName": "websecure"}, "docker"),
        ({"entryPointName": "websecure"}, "websecure"),
        ({}, None),
    ],
)
def test_traefik_context_precedence(extra: dict[str, str], expected_context: str | None) -> None:
    raw = json.dumps({"level": "warn", "time": "2026-12-06T10:15:30Z", "message": "config warning", **extra})
    line = parse_error_line(raw, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert line.fields.context == expected_context


@pytest.mark.parametrize(
    "marker_key",
    ["DownstreamStatus", "OriginStatus", "RequestMethod", "RequestPath", "StartUTC", "StartLocal"],
)
def test_traefik_skips_access_log_objects(marker_key: str) -> None:
    raw = json.dumps({
        "level": "error",
        "time": "2026-12-06T10:15:30Z",
        "message": "access",
        marker_key: None,
    })
    line, reason = parse_error_line_result(raw, UTC_ZONE, log_format="traefik-json")
    assert line is None
    assert reason == SkipReason.ACCESS_LINE

    full_line, full_reason = parse_error_line_result(TRAEFIK_ACCESS_LINE, UTC_ZONE, log_format="traefik-json")
    assert full_line is None
    assert full_reason == SkipReason.ACCESS_LINE


@pytest.mark.parametrize(
    ("raw_level", "expected"),
    [
        ("fatal", "emerg"),
        ("panic", "crit"),
        ("ERROR", "error"),
        ("warn", "warn"),
        ("warning", "warn"),
        ("info", "info"),
        ("debug", "debug"),
        ("trace", "debug"),
    ],
)
def test_traefik_level_mapping(raw_level: str, expected: str) -> None:
    raw = json.dumps({"level": raw_level, "time": "2026-12-06T10:15:30Z", "message": "event"})
    line = parse_error_line(raw, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert line.level == expected


@pytest.mark.parametrize(
    "payload",
    [
        {"level": "error", "time": "2026-12-06T10:15:30", "message": "naive time"},
        {"level": "error", "time": "9999-12-31T23:59:59-01:00", "message": "overflow time"},
        {"level": "error", "time": 1796552130, "message": "numeric time"},
        {"level": "unknown", "time": "2026-12-06T10:15:30Z", "message": "bad level"},
        {"level": "error", "time": "2026-12-06T10:15:30Z", "message": "  ", "msg": "\x00"},
    ],
)
def test_traefik_rejects_invalid_required_fields_without_raising(payload: dict[str, object]) -> None:
    raw = json.dumps(payload)
    line, reason = parse_error_line_result(raw, UTC_ZONE, log_format="traefik-json")
    assert line is None
    assert reason == SkipReason.INVALID


def test_traefik_skips_unknown_out_of_range_plugin_field_and_falls_back_from_blank_message_to_msg() -> None:
    raw = (
        '{"level":"error","time":"2026-12-06T10:15:30Z",'
        '"message":"  \\u0000 ","msg":"plugin failed\\u0000",'
        '"serviceName":"svc@docker\\u0000","unknownOverflow":1e400}'
    )
    line = parse_error_line(raw, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert line.message == "plugin failed"
    assert line.fields.upstream == "svc@docker"
    assert "\x00" not in line.raw_line


def test_traefik_clips_huge_message_and_handles_non_json() -> None:
    non_json, reason = parse_error_line_result("ERR failed to bind", UTC_ZONE, log_format="traefik-json")
    assert non_json is None
    assert reason == SkipReason.WRONG_SHAPE

    huge = json.dumps({
        "level": "error",
        "time": "2026-12-06T10:15:30Z",
        "message": "m" * 3500,
    })
    line = parse_error_line(huge, UTC_ZONE, log_format="traefik-json")
    assert line is not None
    assert len(line.message.encode("utf-8")) <= MESSAGE_MAX_BYTES

"""Tests for the rejected-format record on LogParser."""
import json

import pytest
import structlog

from geometrikks.services.logparser.formats import FORMATS
from geometrikks.services.logparser.formats.base import NormalizedLine
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logparser.rejection import (
    REJECTION_SAMPLE_LINES,
    FormatRejection,
    detect_full_match,
)
from tests.test_logparser_formats import CLF_LINE, TRAEFIK_FULL, gjson

TRAEFIK_NO_STATUS = json.dumps(
    {k: v for k, v in json.loads(TRAEFIK_FULL).items() if k != "DownstreamStatus"}
)
TRAEFIK_NUMERIC_CLIENT_HOST = json.dumps(
    {"ClientHost": 203, "StartUTC": "2026-08-07T10:34:56Z", "DownstreamStatus": 200}
)


def _rejection(parser: LogParser) -> FormatRejection:
    rejection = parser.format_rejection
    assert rejection is not None
    return rejection


def test_pinned_full_fail_records_no_match_with_detection() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    parser.reject_format([gjson()])

    rejection = _rejection(parser)
    assert rejection.reason == "no-match"
    assert rejection.format == "traefik-json"
    assert rejection.detected == "geometrikks-json"
    assert rejection.auto is False
    assert rejection.adapter_raised is False
    assert parser.send_logs is False


def test_relaxed_match_records_geo_only() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    parser.reject_format([TRAEFIK_NO_STATUS])

    rejection = _rejection(parser)
    assert rejection.reason == "geo-only"
    assert rejection.detected is None


def test_relaxed_match_past_the_detection_cap_is_geo_only() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    parser.reject_format(["not a log line"] * REJECTION_SAMPLE_LINES + [TRAEFIK_NO_STATUS])

    assert _rejection(parser).reason == "geo-only"


def test_detection_ignores_geo_only_hits() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    parser.reject_format([CLF_LINE])

    rejection = _rejection(parser)
    assert rejection.reason == "no-match"
    assert rejection.detected is None


def test_raising_adapter_is_skipped(monkeypatch: pytest.MonkeyPatch) -> None:
    def raising_parse(line: str, *, geo_only: bool = False) -> NormalizedLine | None:
        raise TypeError("boom")

    monkeypatch.setattr(FORMATS["geometrikks-json"], "parse", raising_parse)
    parser = LogParser("f.log", send_logs=True, log_format="nginx")

    parser.reject_format([TRAEFIK_FULL])

    rejection = _rejection(parser)
    assert rejection.detected == "traefik-json"
    assert rejection.adapter_raised is True


@pytest.fixture
def traefik_raises_on_numeric_host(monkeypatch: pytest.MonkeyPatch) -> None:
    real_parse = FORMATS["traefik-json"].parse

    def parse(line: str, *, geo_only: bool = False) -> NormalizedLine | None:
        if line == TRAEFIK_NUMERIC_CLIENT_HOST:
            raise TypeError("boom")
        return real_parse(line, geo_only=geo_only)

    monkeypatch.setattr(FORMATS["traefik-json"], "parse", parse)


@pytest.mark.usefixtures("traefik_raises_on_numeric_host")
def test_raising_rejected_format_records_no_match() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    parser.reject_format([TRAEFIK_NUMERIC_CLIENT_HOST])

    rejection = _rejection(parser)
    assert rejection.reason == "no-match"
    assert rejection.adapter_raised is True
    assert parser.send_logs is False


def test_large_sample_is_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    real_parse = FORMATS["geometrikks-json"].parse

    def counting_parse(line: str, *, geo_only: bool = False) -> NormalizedLine | None:
        calls.append(line)
        return real_parse(line, geo_only=geo_only)

    monkeypatch.setattr(FORMATS["geometrikks-json"], "parse", counting_parse)
    parser = LogParser("f.log", send_logs=True, log_format="nginx")

    parser.reject_format(["", *[gjson()] * 1000])

    assert _rejection(parser).detected == "geometrikks-json"
    assert len(calls) == REJECTION_SAMPLE_LINES


@pytest.mark.usefixtures("traefik_raises_on_numeric_host")
def test_adapter_raised_does_not_depend_on_order() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="nginx")

    parser.reject_format([TRAEFIK_NUMERIC_CLIENT_HOST, gjson()])

    rejection = _rejection(parser)
    assert rejection.detected == "geometrikks-json"
    assert rejection.adapter_raised is True


@pytest.mark.usefixtures("traefik_raises_on_numeric_host")
@pytest.mark.parametrize(
    "sample",
    [[TRAEFIK_NUMERIC_CLIENT_HOST, TRAEFIK_FULL], [TRAEFIK_FULL, TRAEFIK_NUMERIC_CLIENT_HOST]],
    ids=["raise-then-match", "match-then-raise"],
)
def test_format_that_raised_on_the_sample_is_never_detected(sample: list[str]) -> None:
    parser = LogParser("f.log", send_logs=True, log_format="nginx")

    parser.reject_format(sample)

    rejection = _rejection(parser)
    assert rejection.detected is None
    assert rejection.adapter_raised is True


def test_detect_full_match_never_returns_the_excluded_format() -> None:
    detected, adapter_raised = detect_full_match(
        [gjson()], FORMATS, exclude="geometrikks-json"
    )
    assert detected is None
    assert adapter_raised is False


def test_first_rejection_wins() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")
    parser.reject_format([gjson()])
    first = parser.format_rejection

    parser.reject_format([TRAEFIK_NO_STATUS])

    assert parser.format_rejection == first


def test_send_logs_off_reason_is_no_match() -> None:
    parser = LogParser("f.log", send_logs=False, log_format="traefik-json")

    parser.reject_format([TRAEFIK_NO_STATUS])

    assert _rejection(parser).reason == "no-match"


def test_auto_geo_only_sniff_records_rejection() -> None:
    parser = LogParser("f.log", send_logs=True)

    parser.lock_format_from([CLF_LINE])

    rejection = _rejection(parser)
    assert rejection.reason == "geo-only"
    assert rejection.format == "nginx"
    assert rejection.detected is None
    assert rejection.auto is True
    assert parser.send_logs is False


def test_auto_geo_only_with_send_logs_off_records_nothing() -> None:
    parser = LogParser("f.log", send_logs=False)

    parser.lock_format_from([CLF_LINE])

    assert parser.format_rejection is None


def test_rejection_emits_one_structlog_event() -> None:
    parser = LogParser("f.log", send_logs=True, log_format="traefik-json")

    with structlog.testing.capture_logs() as logs:
        parser.reject_format([gjson()])
        parser.reject_format([gjson()])

    events = [log for log in logs if log["event"] == "log_format_rejected"]
    assert len(events) == 1
    assert events[0]["log_level"] == "warning"
    assert events[0]["source"] == "f.log"
    assert events[0]["format"] == "traefik-json"
    assert events[0]["reason"] == "no-match"
    assert events[0]["detected"] == "geometrikks-json"

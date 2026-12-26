"""Peer classification inside LogParser: kinds, logging, budget."""
from __future__ import annotations

import json
import logging
import time

import pytest
import structlog

from geometrikks.services.logparser.logparser import LogParser, is_private_peer
from geometrikks.services.logparser.peer_window import PeerWindow


def make_line(ip: str) -> str:
    # geometrikks-json fields are ALL strings (GeometrikksJsonLine struct);
    # an int status would fail msgspec decoding and the line would not parse.
    return json.dumps({
        "client_ip": ip, "timestamp": "2026-08-30T10:00:00+00:00",
        "method": "GET", "path": "/", "protocol": "HTTP/1.1",
        "status": "200", "bytes": "123",
    })


def make_parser(*, window: PeerWindow | None, asn: int | None = None) -> LogParser:
    parser = LogParser(
        source_label="/dev/null", send_logs=True,
        log_format="geometrikks-json",
        peer_window=window,
    )
    parser._asn = asn  # ty: ignore[missing-attribute]  # captured by the stub lookups below
    return parser


class FakeASN:
    def __init__(self, number: int) -> None:
        self.autonomous_system_number = number
        self.autonomous_system_organization = "org"


class FakeCountry:
    iso_code = "US"
    name = "United States"


class FakeCityDetail:
    name = "Testville"


class FakeLocation:
    latitude = 37.0
    longitude = -122.0
    time_zone = "America/Los_Angeles"


class FakeSubdivision:
    name = "California"
    iso_code = "CA"


class FakeSubdivisions:
    most_specific = FakeSubdivision()


class FakePostal:
    code = "94103"


class FakeCity:
    """Enough of geoip2.models.City for _parse_geo_data/_parse_access_log."""

    country = FakeCountry()
    city = FakeCityDetail()
    location = FakeLocation()
    subdivisions = FakeSubdivisions()
    postal = FakePostal()


def parse(parser: LogParser, ip: str, *, lookup=None) -> None:
    # CDN classification reads access_log.autonomous_system_number, which
    # _parse_access_log only sets once the City lookup also succeeds; pass a
    # FakeCity stub via `lookup=` for tests that need that row to carry ASN.
    if lookup is None:
        lookup = lambda _ip: None
    stub_asn = parser._asn  # ty: ignore[missing-attribute]
    asn_lookup = (lambda _ip: FakeASN(stub_asn)) if stub_asn else (lambda _ip: None)
    parser.parse_line(make_line(ip), lookup, asn_lookup=asn_lookup)  # ty: ignore[invalid-argument-type]


def test_private_ranges_classify_as_private() -> None:
    for ip in ("10.1.2.3", "172.18.0.1", "192.168.1.9", "100.64.0.7",
               "127.0.0.1", "169.254.10.10", "fc00::1", "::1", "fe80::1"):
        assert is_private_peer(ip), ip


def test_reserved_is_not_private_and_not_recorded() -> None:
    window = PeerWindow(size=100)
    parser = make_parser(window=window)
    parse(parser, "240.0.0.1")                    # RESERVED
    assert not is_private_peer("240.0.0.1")
    assert window.summary().lines == 0


@pytest.mark.parametrize("ip", ["172.18.0.1", "::ffff:172.18.0.1", "0.0.0.0"])
def test_private_line_recorded(ip: str) -> None:
    window = PeerWindow(size=100)
    parser = make_parser(window=window)
    parse(parser, ip)
    s = window.summary()
    assert s.lines == 1 and s.private_share == 1.0


def test_cdn_line_recorded_with_provider() -> None:
    window = PeerWindow(size=100)
    parser = make_parser(window=window, asn=13335)
    parse(parser, "172.69.1.1", lookup=lambda _ip: FakeCity())
    s = window.summary()
    assert s.cdn_share == 1.0 and s.top_provider == "Cloudflare"


def test_private_relay_on_cdn_asn_is_other() -> None:
    """iCloud Private Relay exits on AS13335 outside Cloudflare's edge list."""
    window = PeerWindow(size=100)
    parser = make_parser(window=window, asn=13335)
    parse(parser, "2a09:bac3:4da1:341::53:65", lookup=lambda _ip: FakeCity())
    s = window.summary()
    assert s.lines == 1 and s.cdn_share == 0.0 and s.top_provider is None


def test_public_without_asn_database_is_other() -> None:
    window = PeerWindow(size=100)
    parser = make_parser(window=window)           # asn_lookup returns None
    parse(parser, "203.0.113.7")
    s = window.summary()
    assert s.lines == 1 and s.cdn_share == 0.0 and s.private_share == 0.0


def test_no_window_records_nothing() -> None:
    parser = make_parser(window=None)
    parse(parser, "172.18.0.1")                   # must not raise
    assert parser.peer_summary() is None


def test_detected_and_cleared_logged_once() -> None:
    window = PeerWindow(size=1000)
    parser = make_parser(window=window)
    with structlog.testing.capture_logs() as logs:
        for _ in range(600):
            parse(parser, "172.18.0.1")
        for _ in range(700):
            parse(parser, "203.0.113.7")          # dilutes below 50%
    detected = [e for e in logs if e["event"] == "proxy_peer_detected"]
    cleared = [e for e in logs if e["event"] == "proxy_peer_cleared"]
    assert len(detected) == 1 and detected[0]["kind"] == "private"
    assert "server" not in detected[0]
    assert detected[0]["path"] == parser.source_label
    assert len(cleared) == 1


@pytest.mark.parametrize(
    ("ip", "asn"),
    [("203.0.113.7", None), ("172.69.1.1", 13335)],
    ids=["no-asn", "cdn-edge"],
)
def test_per_line_budget(caplog: pytest.LogCaptureFixture, ip: str, asn: int | None) -> None:
    """Classification must not measurably slow the parser. Generous bound:
    the same 10k lines with the window on may take at most 1.25x the
    no-window time (best of 5 runs each, same parser construction)."""
    caplog.set_level(
        logging.WARNING,
        logger="geometrikks.services.logparser.logparser",
    )
    lines = [make_line(ip)] * 10_000
    city = FakeCity()
    asn_record = FakeASN(asn) if asn is not None else None

    def run(window: PeerWindow | None) -> float:
        parser = make_parser(window=window)
        # Thread CPU time, not wall time: other threads in the test process and
        # a runner that deschedules it must not count against the parser.
        start = time.thread_time()
        for line in lines:
            parser.parse_line(
                line,
                lambda _ip: city,  # ty: ignore[invalid-argument-type]
                asn_lookup=lambda _ip: asn_record,  # ty: ignore[invalid-argument-type]
            )
        return time.thread_time() - start

    # Alternate the two variants so a slow stretch on the machine lands on both.
    with_window: list[float] = []
    without_window: list[float] = []
    for _ in range(5):
        without_window.append(run(None))
        with_window.append(run(PeerWindow()))

    assert min(with_window) <= min(without_window) * 1.25


def test_broken_edge_list_turns_off_only_the_advisory(monkeypatch: pytest.MonkeyPatch) -> None:
    from geometrikks.services.logparser import logparser

    def broken_edge_list():
        raise ValueError("bad edge list")

    monkeypatch.setattr(logparser, "cdn_edge_ranges", broken_edge_list)
    with structlog.testing.capture_logs() as logs:
        parser = make_parser(window=PeerWindow(size=100), asn=13335)
    assert parser.peer_window is None
    [disabled] = [log for log in logs if log["event"] == "proxy_advisory_disabled"]
    assert disabled["path"] == "/dev/null" and disabled["error"] == "bad edge list"
    parse(parser, "172.69.1.1", lookup=lambda _ip: FakeCity())  # still parses

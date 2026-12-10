"""Error line signatures: IP masking, masking rules, named rules and problem keys."""
from __future__ import annotations

import hashlib
import ipaddress
import re
import time
from zoneinfo import ZoneInfo

import pytest

from geometrikks.services.logparser.error_formats import parse_error_line
from geometrikks.services.logparser.error_signature import (
    PHASE_MAX,
    RULES_VERSION,
    SIGNATURE_MAX,
    error_signature,
    mask_ips,
    problem_key,
)

MASK_IPS_TABLE: list[tuple[str, str]] = [
    ("client:2001:db8::1 denied", "client:<ip> denied"),
    ("source:2001:db8::1", "source:<ip>"),
    ("client 2001:db8::1: denied", "client <ip>: denied"),
    ("client:::abcd denied", "client:<ip> denied"),
    ("peer fe80::abcd...", "peer <ip>..."),
    ("::1", "<ip>"),
    ("2001:db8::", "<ip>"),
    ("::ffff:192.0.2.1", "<ip>"),
    ("192.0.2.1:8080", "<ip>"),
    ("resolver: 127.0.0.11:53", "resolver: <ip>"),
    ("connect to 192.0.2.1:8080: refused", "connect to <ip>: refused"),
    ("::ffff:192.0.2.1:443", "<ip>"),
    ("connect() to [2001:db8::2]:443 failed", "connect() to <ip> failed"),
    ("a 192.0.2.1,198.51.100.2 b", "a <ip>,<ip> b"),
    ("x 2001:db8::1:192.0.2.5 y", "x <ip> y"),
    ("192.0.2.1:198.51.100.2", "<ip>:<ip>"),
    ("2001:db8::1:denied", "<ip>:denied"),
    ("192.0.2.1:error", "<ip>:error"),
    ("192.0.2.1.foo", "<ip>.foo"),
    ("client:::1", "client:<ip>"),
    ("client:::ffff:192.0.2.1", "client:<ip>"),
    ("2001:db8:1:2:3:4:5::", "<ip>"),
    ("::1:2:3:4:5:6:7", "<ip>"),
    ("[fe80::1%eth0]:443", "<ip>"),
    ("[fe80::1%br-lan]:443", "<ip>"),
    ("fe80::1%eth0 x", "<ip>%eth0 x"),
    ("for key login_2001:db8::abcd_POST", "for key login_<ip>_POST"),
    ("peer 198.51.100.7.", "peer <ip>."),
    ("SSL routines::wrong version number", "SSL routines::wrong version number"),
    ("Abc::Def", "<ip>"),
    ("at 12:34:56 ok", "at 12:34:56 ok"),
    ("code::deadbeef", "code::deadbeef"),
    ("crowdsec.lua:735:", "crowdsec.lua:735:"),
    ("std::bad_alloc", "std::bad_alloc"),
    ("1.2.840.113549.1.1.11", "1.2.840.113549.1.1.11"),
    ("openresty/1.21.4.1", "openresty/<ip>"),
]


def _fill(fragment: str, length: int = 2048) -> str:
    return (fragment * (length // len(fragment) + 1))[:length]


def _ipv4_with_ports() -> str:
    return ":".join(f"192.0.2.{index % 250 + 1}:{8000 + index}" for index in range(200))


TIMING_INPUTS: list[tuple[str, str]] = [
    ("colons", _fill(":")),
    ("dots", _fill(".")),
    ("one-dot", _fill("1.")),
    ("one-colon-two-dot", _fill("1:2.")),
    ("one-dot-one-colon", _fill("1.1:")),
    ("one-double-colon", _fill("1::")),
    ("ipv4-with-ports", _ipv4_with_ports()),
    ("hex-dump", _fill("de:ad:be:ef:01:23:45:67:")),
    ("durations", _fill("1m2s") + "a"),
    ("rfc3339", _fill("2026-12-06T10:15:30.123456Z ")),
    ("caddy-ids", _fill("{id=abc123XYZ} ")),
]

SIGNATURE_SHAPES: list[tuple[str, str]] = [
    (
        "connect() failed (111: Connection refused) while connecting to upstream",
        "connect() failed (111: Connection refused) while connecting to upstream",
    ),
    (
        "upstream sent too big header while reading response header from upstream",
        "upstream sent too big header while reading response header from upstream",
    ),
    (
        "client intended to send too large body: 7340032 bytes",
        "client intended to send too large body: <n> bytes",
    ),
    (
        'open() "/usr/share/nginx/html/a\\"b.php" failed (2: No such file or directory)',
        'open() "<path>" failed (2: No such file or directory)',
    ),
    (
        'open() "/var/log/nginx/x.log" failed (30: Read-only file system)',
        'open() "<path>" failed (30: Read-only file system)',
    ),
    (
        (
            "an upstream response is buffered to a temporary file "
            "/var/cache/nginx/proxy_temp/1/00/0000000001 while reading upstream"
        ),
        "an upstream response is buffered to a temporary file <file> while reading upstream",
    ),
    (
        "crowdsec could not be resolved (3: Host not found)",
        "crowdsec could not be resolved (3: Host not found)",
    ),
    (
        "[lua] live.lua:88: handler(): failed to send ping to 192.0.2.4",
        "[lua] live.lua:<n>: handler(): failed to send ping to <ip>",
    ),
    (
        "signal process started",
        "signal process started",
    ),
    (
        'limiting requests, excess: 20.540 by zone "api"',
        'limiting requests, excess: <n> by zone "api"',
    ),
    (
        "[lua] crowdsec.lua:735: Allow(): [Crowdsec] denied '192.0.2.4' with 'ban' (by bouncer)",
        "[lua] crowdsec.lua:<n>: Allow(): [Crowdsec] denied '<ip>' with 'ban' (by bouncer)",
    ),
    (
        (
            "SSL_do_handshake() failed (SSL: error:0A00010B:SSL routines::wrong version number) "
            "while SSL handshaking"
        ),
        (
            "SSL_do_handshake() failed (SSL: error:<hex>:SSL routines::wrong version number) "
            "while SSL handshaking"
        ),
    ),
    (
        "upstream timed out (110: Connection timed out) while reading response header from upstream",
        "upstream timed out (110: Connection timed out) while reading response header from upstream",
    ),
    (
        "request 0c3b9f0e-4c1e-4a59-9a0b-6f4e1d2c3b4a failed",
        "request <uuid> failed",
    ),
    (
        "can't open lock file, won't retry",
        "can't open lock file, won't retry",
    ),
    (
        "connect() to [2001:db8::2]:443 failed (111: Connection refused) while connecting to upstream",
        "connect() to <ip> failed (111: Connection refused) while connecting to upstream",
    ),
    (
        "upstream prematurely closed connection while reading upstream, sent 1234ms",
        "upstream prematurely closed connection while reading upstream, sent <n>ms",
    ),
    (
        'client sent invalid header line: "X-Foo: bar" while reading client request headers',
        'client sent invalid header line: "<s>" while reading client request headers',
    ),
    (
        'access forbidden by rule, "GET /"><script> while reading client request',
        'access forbidden by rule, "<s>"><script> while reading client request',
    ),
    (
        'unexpected "HTTP/1.1" token, TLSv1.3 handshake',
        'unexpected "HTTP/1.1" token, TLSv1.3 handshake',
    ),
    (
        "upstream http://192.0.2.9:8080/api failed, peer 198.51.100.7",
        "upstream <url> failed, peer <ip>",
    ),
    (
        "worker 0x7f3a2b1c crashed with value 0xDEADBEEF",
        "worker <hex> crashed with value <hex>",
    ),
    (
        "lua tcp socket   read timed out\twaiting",
        "lua tcp socket read timed out waiting",
    ),
    (
        "[lua] init.lua:12: failed to load 2001:db8::7 config",
        "[lua] init.lua:<n>: failed to load <ip> config",
    ),
    (
        "send() failed, value 'unclosed tail while sending to client",
        "send() failed, value '<s> while sending to client",
    ),
    (
        "{id=8q2v1x9a4} reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648): HTTP 502: dial tcp 192.0.2.5:8080: connect: connection refused",
        "{id=<id>} reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:<n>): HTTP 502: dial tcp <ip>: connect: connection refused",
    ),
    (
        "'502 Bad Gateway' caused by: dial tcp 192.0.2.5:8080: i/o timeout after 1m30.5s",
        "'502 Bad Gateway' caused by: dial tcp <ip>: i/o timeout after <duration>",
    ),
    (
        "'504 Gateway Timeout' caused by: context deadline exceeded after 2h15m30s",
        "'504 Gateway Timeout' caused by: context deadline exceeded after <duration>",
    ),
    (
        "backend returned '413 Request Entity Too Large' and '422 Unprocessable Entity' (418 I'm a teapot)",
        "backend returned '413 Request Entity Too Large' and '422 Unprocessable Entity' (418 I'm a teapot)",
    ),
    (
        "certificate expired at 2026-12-06T10:15:30.123Z for 192.0.2.5 (512 Bytes)",
        "certificate expired at <time> for <ip> (<n> Bytes)",
    ),
    (
        "fetch https://acme.example/orders?since=2026-12-06T10:15:30Z failed after 5.002s",
        "fetch <url> failed after <n>s",
    ),
]

# Unchanged mask_ips cases whose text the crude token check below would misread.
NOT_ADDRESSES = {
    "std::bad_alloc": "a C++ name; d::bad parses as IPv6 but no client wrote it",
}


def test_rules_version_and_limits() -> None:
    assert RULES_VERSION == 2
    assert SIGNATURE_MAX == 512
    assert PHASE_MAX == 200


@pytest.mark.parametrize(("message", "expected"), MASK_IPS_TABLE)
def test_mask_ips_table(message: str, expected: str) -> None:
    assert mask_ips(message) == expected


@pytest.mark.parametrize(("name", "message"), TIMING_INPUTS, ids=[name for name, _ in TIMING_INPUTS])
def test_mask_ips_timing(name: str, message: str) -> None:
    assert len(message) >= 2048
    started = time.perf_counter()
    mask_ips(message)
    assert time.perf_counter() - started < 0.25, name


@pytest.mark.parametrize(("name", "message"), TIMING_INPUTS, ids=[name for name, _ in TIMING_INPUTS])
def test_error_signature_timing(name: str, message: str) -> None:
    started = time.perf_counter()
    error_signature(message)
    assert time.perf_counter() - started < 0.25, name


@pytest.mark.parametrize(
    "message",
    [_fill("\"a'b "), _fill("' "), _fill("a" * 40 + " "), _fill("http://x "), _fill("1 ")],
    ids=["quotes", "single-quotes", "letter-runs", "urls", "numbers"],
)
def test_error_signature_timing_generic_rules(message: str) -> None:
    started = time.perf_counter()
    error_signature(message)
    assert time.perf_counter() - started < 0.25


@pytest.mark.parametrize(("message", "expected"), SIGNATURE_SHAPES)
def test_signature_shapes(message: str, expected: str) -> None:
    assert error_signature(message) == expected


def _key(message: str, level: str = "error") -> str:
    return problem_key("nginx", level, error_signature(message))


def test_problem_key_is_sha256_prefix() -> None:
    expected = hashlib.sha256(b"nginx\0error\0signal process started").hexdigest()[:32]
    assert problem_key("nginx", "error", "signal process started") == expected
    assert len(expected) == 32


def test_body_sizes_share_key() -> None:
    assert _key("client intended to send too large body: 7340032 bytes") == _key(
        "client intended to send too large body: 104857600 bytes"
    )


def test_uuid_values_share_key() -> None:
    assert _key("request 0c3b9f0e-4c1e-4a59-9a0b-6f4e1d2c3b4a failed") == _key(
        "request 9F8E7D6C-5B4A-4321-8765-0FEDCBA98765 failed"
    )


def test_scanner_open_paths_share_key() -> None:
    first = 'open() "/usr/share/nginx/html/"><script>alert(1)</script>" failed (2: No such file or directory)'
    second = "open() \"/usr/share/nginx/html/a'b\"c\"d.php\" failed (2: No such file or directory)"
    assert _key(first) == _key(second)
    assert error_signature(first) == 'open() "<path>" failed (2: No such file or directory)'


def test_open_with_unexpected_errno_text_falls_through() -> None:
    signature = error_signature('open() "/srv/x" failed (2: No such file 192.0.2.1)')
    assert "<path>" not in signature
    assert "192.0.2.1" not in signature


def test_openssl_routines_text_kept() -> None:
    signature = error_signature(
        "SSL_do_handshake() failed (SSL: error:0A00010B:SSL routines::wrong version number) "
        "while SSL handshaking"
    )
    assert "SSL routines::wrong version number" in signature


def test_crowdsec_ban_and_captcha_differ() -> None:
    ban = "[lua] crowdsec.lua:735: Allow(): [Crowdsec] denied '192.0.2.4' with 'ban' (by bouncer)"
    captcha = "[lua] crowdsec.lua:735: Allow(): [Crowdsec] denied '192.0.2.4' with 'captcha' (by bouncer)"
    assert _key(ban) != _key(captcha)
    assert error_signature(captcha).endswith("with 'captcha' (by bouncer)")


def test_crowdsec_other_shape_falls_through() -> None:
    signature = error_signature("[Crowdsec] denied '192.0.2.4' with 'ban' (by bouncer) twice")
    assert signature == "[Crowdsec] denied '<ip>' with '<s>' (by bouncer) twice"


def test_lua_prefix_ip_filename_masked() -> None:
    signature = error_signature(
        "[lua] 192.0.2.1.lua:12: Allow(): [Crowdsec] denied '192.0.2.4' with 'ban' (by bouncer)"
    )
    assert signature == "[lua] <ip>.lua:<n>: Allow(): [Crowdsec] denied '<ip>' with 'ban' (by bouncer)"
    assert "192.0.2" not in signature


def test_phase_after_512_kept() -> None:
    body = "upstream failed " + "padding word " * 60
    first = body + " while reading response header from upstream"
    second = body + " while sending to client"
    assert len(first) >= 600 and len(second) >= 600
    first_signature = error_signature(first)
    second_signature = error_signature(second)
    assert len(first_signature) <= SIGNATURE_MAX
    assert len(second_signature) <= SIGNATURE_MAX
    assert first_signature.endswith(" while reading response header from upstream")
    assert second_signature.endswith(" while sending to client")
    assert _key(first) != _key(second)


def test_long_phase_cut_to_phase_max() -> None:
    message = "upstream failed " + "padding word " * 40 + " while " + "reading " * 60
    signature = error_signature(message)
    phase = signature[signature.rindex(" while "):]
    assert len(phase) == PHASE_MAX
    assert len(signature) == SIGNATURE_MAX


def test_long_signature_without_phase_cut() -> None:
    assert len(error_signature("padding word " * 60)) == SIGNATURE_MAX


def test_level_is_part_of_key() -> None:
    message = "connect() failed (111: Connection refused) while connecting to upstream"
    assert _key(message, "error") != _key(message, "warn")


def test_private_use_characters_in_input_are_not_placeholders() -> None:
    signature = error_signature("weird \ue000\ue100 text (111: Connection refused)")
    assert "\ue000" not in signature
    assert "\ue100" not in signature
    assert signature.endswith("(111: Connection refused)")


def _signatures_in_this_file() -> list[str]:
    messages = [message for message, _ in SIGNATURE_SHAPES]
    messages += [message for message, _ in MASK_IPS_TABLE]
    messages += [
        "[lua] 192.0.2.1.lua:12: Allow(): [Crowdsec] denied '192.0.2.4' with 'ban' (by bouncer)",
        "[lua] crowdsec.lua:735: Allow(): [Crowdsec] denied '192.0.2.4' with 'captcha' (by bouncer)",
        'open() "/srv/x" failed (2: No such file 192.0.2.1)',
        "request 9F8E7D6C-5B4A-4321-8765-0FEDCBA98765 failed",
    ]
    return [error_signature(message) for message in messages]


def test_no_address_survives() -> None:
    for signature in _signatures_in_this_file():
        for text in NOT_ADDRESSES:
            signature = signature.replace(text, " ")
        for token in re.findall(r"[0-9A-Fa-f:.]{2,}", signature):
            candidate = token.rstrip(".:")
            try:
                ipaddress.ip_address(candidate)
            except ValueError:
                continue
            pytest.fail(f"address {candidate!r} survives in {signature!r}")


def test_parse_error_line_sets_key() -> None:
    line = parse_error_line(
        "2026/08/26 02:04:11 [error] 31#31: *1052 connect() failed (111: Connection refused) "
        'while connecting to upstream, client: 192.0.2.7, server: _, request: "GET / HTTP/1.1"',
        ZoneInfo("UTC"),
    )
    assert line is not None
    assert line.signature == "connect() failed (111: Connection refused) while connecting to upstream"
    assert line.problem_key == problem_key("nginx", "error", line.signature)

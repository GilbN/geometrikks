"""How an error line and an access row are normalized before they are compared."""
from __future__ import annotations

import pytest

from geometrikks.domain.error_logs.matching import LEVEL_RANK, ip_twins, match_host

MATCH_HOST_CASES = [
    ("Example.com.:443", "example.com"),
    ("[2001:db8::1]:443", "2001:db8::1"),
    ("2001:db8::1", "2001:db8::1"),
]


@pytest.mark.parametrize(("value", "expected"), MATCH_HOST_CASES)
def test_match_host_cases(value: str, expected: str) -> None:
    assert match_host(value) == expected


def test_match_host_keeps_none() -> None:
    assert match_host(None) is None


def test_ip_twins() -> None:
    assert set(ip_twins("192.0.2.1")) == {"192.0.2.1", "::ffff:192.0.2.1"}
    assert set(ip_twins("::ffff:192.0.2.1")) == {"192.0.2.1", "::ffff:192.0.2.1"}
    assert ip_twins("2001:db8::5") == ["2001:db8::5"]


def test_level_rank_puts_emerg_first() -> None:
    assert LEVEL_RANK["emerg"] == 0
    assert LEVEL_RANK["debug"] == 7
    assert sorted(LEVEL_RANK, key=LEVEL_RANK.__getitem__)[:3] == ["emerg", "alert", "crit"]

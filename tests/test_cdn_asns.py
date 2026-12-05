"""The CDN peer list: shape and deliberate exclusions."""
from __future__ import annotations

from pathlib import Path

import pytest

from geometrikks.domain.analytics.cdn_asns import (
    CDN_ASNS,
    cdn_edge_ranges,
    cdn_provider,
    load_cdn_edge_ranges,
    ranged_cdn_asns,
)


def test_cdn_asns_shape() -> None:
    assert CDN_ASNS, "list must not be empty"
    for asn, provider in CDN_ASNS.items():
        assert isinstance(asn, int) and asn > 0
        assert isinstance(provider, str) and provider


def test_cloudflare_present() -> None:
    assert CDN_ASNS[13335] == "Cloudflare"


def test_dead_networks_excluded() -> None:
    """Edgio (22822) shut down 2025-01-15 and no longer announces routes."""
    assert 22822 not in CDN_ASNS


def test_hyperscalers_excluded() -> None:
    """AWS/GCP/Azure inbound traffic is scanners, not a fronting CDN;
    including them would fire on every low-traffic site."""
    for hyperscaler in (16509, 14618, 15169, 8075):
        assert hyperscaler not in CDN_ASNS


@pytest.mark.parametrize("asn", [13335, 209242])
@pytest.mark.parametrize("ip", ["172.69.1.1", "2606:4700::1"])
def test_cloudflare_edge_inside_published_ranges(asn: int, ip: str) -> None:
    assert cdn_provider(asn, ip) == "Cloudflare"


@pytest.mark.parametrize("asn", [13335, 209242])
@pytest.mark.parametrize(
    "ip",
    [
        "2a09:bac3:4da1:341::53:65",  # iCloud Private Relay, seen on prod
        "2a09:bac0::1",  # WARP
        "104.28.200.1",  # WARP, just past 104.24.0.0/14
    ],
)
def test_cloudflare_asn_outside_published_ranges_is_not_an_edge(asn: int, ip: str) -> None:
    assert cdn_provider(asn, ip) is None


@pytest.mark.parametrize("ip", ["151.101.1.1", "2a04:4e40::1"])
def test_fastly_edge_inside_published_ranges(ip: str) -> None:
    assert cdn_provider(54113, ip) == "Fastly"


@pytest.mark.parametrize("ip", ["2a04:4e41:100::1", "146.75.200.20"])
def test_fastly_relay_egress_is_not_an_edge(ip: str) -> None:
    assert cdn_provider(54113, ip) is None


def test_provider_without_ranges_keeps_the_asn_rule() -> None:
    assert cdn_provider(20940, "2a09:bac3:4da1:341::53:65") == "Akamai"


@pytest.mark.parametrize("asn", [None, 2116])
def test_unknown_asn_is_not_an_edge(asn: int | None) -> None:
    assert cdn_provider(asn, "172.69.1.1") is None


def test_ranged_provider_without_an_address_is_not_an_edge() -> None:
    assert cdn_provider(13335, None) is None
    assert cdn_provider(20940, None) == "Akamai"


def test_ranged_asns_are_every_asn_of_a_listed_provider() -> None:
    assert ranged_cdn_asns() == {13335, 209242, 54113}


@pytest.mark.parametrize("ip", ["not-an-ip", "104.16.1.1/32"])
def test_unparsable_address_on_ranged_asn_is_not_an_edge(ip: str) -> None:
    assert cdn_provider(13335, ip) is None


def test_vendored_ranges_cover_both_families_for_known_providers() -> None:
    ranges = cdn_edge_ranges()
    assert set(ranges) <= set(CDN_ASNS.values())
    for provider in ("Cloudflare", "Fastly"):
        assert ranges[provider][4] and ranges[provider][6], provider


@pytest.mark.parametrize(
    "body",
    [
        "provider,cidr\nCloudflare,not-a-network\n",
        "provider,cidr\nCloudflare,104.16.1.1/13\n",  # host bits set
        "provider,cidr\nCludflare,104.16.0.0/13\n",  # not a CDN_ASNS provider
        "provider,cidr\nCloudflare\n",
        "cidr,provider\n104.16.0.0/13,Cloudflare\n",
        "provider,cidr\nCloudflare,0.0.0.0/0\n",
        "provider,cidr\nCloudflare,104.0.0.0/7\n",
        "provider,cidr\nCloudflare,::/0\n",
        "provider,cidr\nCloudflare,2606::/15\n",
        "provider,cidr\nCloudflare,2606:4700::%eth0/32\n",
    ],
)
def test_loader_rejects_bad_rows(tmp_path: Path, body: str) -> None:
    path = tmp_path / "ranges.csv"
    path.write_text(body, encoding="utf-8")
    with pytest.raises(ValueError):
        load_cdn_edge_ranges(path)


def test_loader_accepts_the_shortest_allowed_prefixes(tmp_path: Path) -> None:
    path = tmp_path / "ranges.csv"
    path.write_text("provider,cidr\nCloudflare,104.0.0.0/8\nCloudflare,2606::/16\n", encoding="utf-8")
    ranges = load_cdn_edge_ranges(path)
    assert [str(network) for network in ranges["Cloudflare"][4]] == ["104.0.0.0/8"]
    assert [str(network) for network in ranges["Cloudflare"][6]] == ["2606::/16"]

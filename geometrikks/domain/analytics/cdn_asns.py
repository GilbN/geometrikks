"""ASNs whose presence as the *peer* means the proxy is logging a CDN edge.

Deliberately separate from hosting_asns.csv: that list answers "is this
traffic probably automated", this one answers "is my geo data wrong".
CDN77 (60068) appears in both, which is harmless.

Imperva and Sucuri are fronting WAFs rather than CDNs, but the symptom is
identical: every peer is their scrubbing network.

Hyperscalers (AWS 16509/14618, GCP 15169, Azure 8075) stay out: inbound
traffic from those is scanners, not a fronting CDN. The cost is that
CloudFront, Azure Front Door and Cloud CDN setups never get the advisory.

Edgio/Limelight (22822) was removed: the network shut down 2025-01-15 and
the ASN is no longer announced. Do not re-add it.

Org names checked against RIPEstat (https://stat.ripe.net/data/as-overview/data.json?resource=AS<asn>) on 2026-09-01.

Some CDNs also run consumer privacy relays. iCloud Private Relay and WARP
send real visitors out from Cloudflare and Fastly addresses, so the ASN
alone can't tell them from an edge. For a provider with a vendored edge list
(data/cdn_edge_ranges.csv), a peer counts only inside that list. Leave
Cloudflare's secondary ASNs (14789, 132892, ...) out. 132892 also carries
Workers outbound traffic, which is scanners, not a fronting CDN.
"""
from __future__ import annotations

import csv
from functools import lru_cache
from ipaddress import IPv4Network, IPv6Network, ip_address, ip_network
from pathlib import Path

CDN_ASNS: dict[int, str] = {
    13335: "Cloudflare",
    209242: "Cloudflare",
    54113: "Fastly",
    20940: "Akamai",
    16625: "Akamai",
    35994: "Akamai",
    60068: "CDN77",
    199524: "G-Core",
    200325: "bunny.net",
    19551: "Imperva",
    30148: "Sucuri",
}

_EDGE_RANGES_PATH = Path(__file__).parent / "data" / "cdn_edge_ranges.csv"

type EdgeRanges = dict[str, dict[int, tuple[IPv4Network | IPv6Network, ...]]]

# Shorter than any range a CDN publishes for its edge. A refresh that brought
# in ::/0 would make every address an edge and quietly restore the ASN rule.
_MIN_EDGE_PREFIX = {4: 8, 6: 16}


def load_cdn_edge_ranges(path: Path) -> EdgeRanges:
    """Provider -> IP version -> networks, from a ``provider,cidr`` CSV.

    A bad row raises instead of being skipped. A provider that silently lost
    its list would fall back to the ASN rule and bring back the relay false
    positives.
    """
    providers = set(CDN_ASNS.values())
    grouped: dict[str, dict[int, list[IPv4Network | IPv6Network]]] = {}
    with path.open(newline="", encoding="utf-8") as f:
        reader = csv.reader(f)
        if next(reader, None) != ["provider", "cidr"]:
            raise ValueError(f"{path}: expected a provider,cidr header")
        for line_number, row in enumerate(reader, start=2):
            if len(row) != 2:
                raise ValueError(f"{path}:{line_number}: expected provider,cidr")
            provider, cidr = row
            if provider not in providers:
                raise ValueError(f"{path}:{line_number}: {provider!r} is not a CDN_ASNS provider")
            network = ip_network(cidr, strict=True)
            if "%" in cidr or network.prefixlen < _MIN_EDGE_PREFIX[network.version]:
                raise ValueError(f"{path}:{line_number}: {cidr} is not an edge range")
            grouped.setdefault(provider, {4: [], 6: []})[network.version].append(network)
    return {
        provider: {version: tuple(networks) for version, networks in by_version.items()}
        for provider, by_version in grouped.items()
    }


@lru_cache(maxsize=1)
def cdn_edge_ranges() -> EdgeRanges:
    return load_cdn_edge_ranges(_EDGE_RANGES_PATH)


def ranged_cdn_asns() -> frozenset[int]:
    """CDN ASNs whose provider has an edge list, so their peers need an address."""
    edge_ranges = cdn_edge_ranges()
    return frozenset(asn for asn, provider in CDN_ASNS.items() if provider in edge_ranges)


def cdn_provider(asn: int | None, ip: str | None) -> str | None:
    """Provider name when a peer with this ASN and address is a CDN edge.

    ``ip`` is only read for providers with an edge list. Such a peer without
    an address can't be placed, so it doesn't count.
    """
    provider = CDN_ASNS.get(asn) if asn is not None else None
    if provider is None:
        return None
    if provider not in cdn_edge_ranges():
        return provider
    if ip is None:
        return None
    return provider if _in_edge_ranges(provider, ip) else None


@lru_cache(maxsize=1024)
def _in_edge_ranges(provider: str, ip: str) -> bool:
    try:
        address = ip_address(ip)
    except ValueError:
        return False
    return any(address in network for network in cdn_edge_ranges()[provider][address.version])

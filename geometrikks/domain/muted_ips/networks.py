"""Input rules for the muted IP list."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from ipaddress import IPv4Network, IPv6Network, ip_interface, ip_network
from typing import Final

from geometrikks.domain.exceptions import DomainValidationError

MUTED_IPS_CAP: Final = 20
NOTE_MAX_LENGTH: Final = 100

_MAPPED_PREFIX: Final = 96
_MAPPED_BASE: Final = 0xFFFF << 32
_IPV4_MASK: Final = 0xFFFFFFFF

type Network = IPv4Network | IPv6Network


def normalize_network(raw: str) -> Network:
    """Parse one address or CIDR with no host bits set, IPv4-mapped IPv6 collapsed to IPv4."""
    if "%" in raw:
        raise DomainValidationError("Remove the zone ID (the part after %) from the address", code="invalid_network")
    value = raw.strip()
    try:
        network = ip_network(value)
    except ValueError as error:
        try:
            interface = ip_interface(value)
        except ValueError:
            raise DomainValidationError("Enter an IP address or CIDR network, such as 203.0.113.7 or 10.0.0.0/8", code="invalid_network") from error
        suggested_range = _collapse_mapped(interface.network)
        suggested_address = _collapse_mapped(ip_network(interface.ip)).network_address
        raise DomainValidationError(
            f"{value} is not the start of a range. Enter {suggested_range} for the range, or {suggested_address} for one address",
            code="invalid_network",
        ) from error
    return _collapse_mapped(network)


def _collapse_mapped(network: Network) -> Network:
    if isinstance(network, IPv6Network) and network.prefixlen >= _MAPPED_PREFIX:
        mapped_block = IPv6Network((_MAPPED_BASE, _MAPPED_PREFIX))
        if network.subnet_of(mapped_block):
            return IPv4Network((int(network.network_address) & _IPV4_MASK, network.prefixlen - _MAPPED_PREFIX))
    return network


def normalize_note(raw: str | None) -> str | None:
    if raw is None:
        return None
    note = raw.strip()
    if not note:
        return None
    if "\x00" in note:
        raise DomainValidationError("Remove the NUL character from the note", code="invalid_note")
    if len(note) > NOTE_MAX_LENGTH:
        raise DomainValidationError(f"Shorten the note to {NOTE_MAX_LENGTH} characters or fewer", code="invalid_note")
    return note


def with_mapped_twins(networks: Iterable[Network]) -> list[Network]:
    """Each IPv4 network plus its ::ffff: form, since log rows may store either."""
    expanded: list[Network] = []
    for network in networks:
        expanded.append(network)
        if isinstance(network, IPv4Network):
            expanded.append(
                IPv6Network((_MAPPED_BASE | int(network.network_address), _MAPPED_PREFIX + network.prefixlen))
            )
    return expanded


def host_ips_if_all_single(networks: Sequence[Network] | None) -> list[str] | None:
    """Host IP strings when every network is a single host (/32 or /128), else None.

    TimescaleDB compressed-chunk Bloom filters match ``ip_address = ANY(inet[])``
    but cannot use ``<<= ANY(cidr[])``. Callers that subtract muted rows from a
    wide scan use this to switch to equality matching when no CIDR subnet is
    present, and fall back to the general ``<<=`` path otherwise.
    """
    if not networks:
        return None
    if not all(network.prefixlen == network.max_prefixlen for network in networks):
        return None
    return [str(network.network_address) for network in networks]

"""Shared validation helpers for client-supplied values."""

from __future__ import annotations

import ipaddress
import zoneinfo
from functools import lru_cache

from geometrikks.domain.exceptions import DomainValidationError


def validate_ip_address(value: str) -> str:
    """Reject a non-IP value before it reaches an INET bind param.

    ``ip_address`` columns are INET, so asyncpg would otherwise fail to
    encode the bind param and surface a 500 instead of a 400.

    Raises:
        DomainValidationError: If the value is not a valid IP address.
    """
    try:
        ipaddress.ip_address(value)
    except ValueError as exc:
        raise DomainValidationError(f"Invalid IP address: {value!r}") from exc
    return value


def canonical_ip(value: str) -> str | None:
    """``value`` in the text form Postgres INET and the log tables use; None
    when it is not an address (LAPI can carry ranges under other scopes)."""
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        return None


@lru_cache(maxsize=1024)
def unwrap_mapped_ip(value: str) -> str:
    """The IPv4 form of an IPv4-mapped address (::ffff:192.0.2.10); other values unchanged."""
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return value
    mapped = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) else None
    return value if mapped is None else str(mapped)


def validate_timezone(value: str) -> str:
    """Reject anything that is not an installed IANA timezone name.

    The value is only ever bound as a query parameter, but an unknown zone
    would make ``time_bucket()`` raise mid-query and surface a 500 instead
    of a 400.

    Raises:
        DomainValidationError: If the value is not a known timezone.
    """
    try:
        zoneinfo.ZoneInfo(value)
    except (zoneinfo.ZoneInfoNotFoundError, ValueError) as exc:
        raise DomainValidationError(f"Unknown timezone: {value!r}") from exc
    return value

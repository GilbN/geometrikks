"""Dependency providers for the muted IPs domain."""

from __future__ import annotations

from ipaddress import IPv4Network, IPv6Network

from litestar.di import NamedDependency
from litestar.params import SkipValidation
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from geometrikks.domain.muted_ips.repositories import MutedIpRepository
from geometrikks.domain.muted_ips.service import load_muted_networks
from geometrikks.lib.parameters import ExcludeMutedIps, ExcludeMutedIpsFromCount


async def provide_muted_ip_repository(db_session: NamedDependency[AsyncSession]) -> MutedIpRepository:
    return MutedIpRepository(session=db_session, wrap_exceptions=False)


async def provide_muted_networks(
    db_engine: NamedDependency[SkipValidation[AsyncEngine]],
    exclude_muted_ips: ExcludeMutedIps = False,
) -> list[IPv4Network | IPv6Network] | None:
    """The saved list with IPv4-mapped twins, or None when the request does not ask for it or the list is empty."""
    if not exclude_muted_ips:
        return None
    # Own connection: Litestar resolves sibling dependencies concurrently, and the request session
    # (also used by provide_drop_snapshot) refuses concurrent operations.
    async with db_engine.connect() as connection:
        networks = await load_muted_networks(connection)
    return networks or None


async def provide_muted_networks_for_count(
    db_engine: NamedDependency[SkipValidation[AsyncEngine]],
    exclude_muted_ips: ExcludeMutedIpsFromCount = False,
) -> list[IPv4Network | IPv6Network] | None:
    """`provide_muted_networks` for a route whose flag only trims a line count."""
    return await provide_muted_networks(db_engine, exclude_muted_ips)

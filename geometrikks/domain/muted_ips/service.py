"""Adds and removes muted IPs."""

from __future__ import annotations

from ipaddress import ip_network
from uuid import UUID

import sqlalchemy.exc
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_scoped_session

from geometrikks.domain.exceptions import DomainConflictError, DomainNotFoundError
from geometrikks.domain.muted_ips.models import MutedIp
from geometrikks.domain.muted_ips.networks import (
    MUTED_IPS_CAP,
    Network,
    normalize_network,
    normalize_note,
    with_mapped_twins,
)
from geometrikks.domain.muted_ips.repositories import MutedIpRepository
from geometrikks.domain.muted_ips.schemas import CreateMutedIpPayload
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)

ALREADY_MUTED_DETAIL = "That IP or range is already muted."


async def load_muted_networks(
    executor: AsyncConnection | AsyncSession | async_scoped_session[AsyncSession],
) -> list[Network]:
    """The saved muted list with IPv4-mapped twins, empty when nothing is muted."""
    values = (await executor.execute(select(MutedIp.network))).scalars().all()
    return with_mapped_twins([ip_network(str(value)) for value in values])


async def add_muted_ip(repo: MutedIpRepository, payload: CreateMutedIpPayload) -> MutedIp:
    network = normalize_network(payload.network)
    note = normalize_note(payload.note)
    if await repo.exists(MutedIp.network == network):
        raise DomainConflictError(ALREADY_MUTED_DETAIL, code="muted_ip_exists")
    if await repo.count() >= MUTED_IPS_CAP:
        raise DomainConflictError(
            f"The list is full ({MUTED_IPS_CAP} entries). Remove one first.", code="muted_ip_list_full"
        )
    try:
        muted_ip = await repo.add(MutedIp(network=network, note=note), auto_commit=True, auto_refresh=True)
    except sqlalchemy.exc.IntegrityError as error:
        await repo.session.rollback()
        raise DomainConflictError(ALREADY_MUTED_DETAIL, code="muted_ip_exists") from error
    logger.info("muted_ip_added", network=str(network))
    return muted_ip


async def remove_muted_ip(repo: MutedIpRepository, entry_id: UUID) -> MutedIp:
    muted_ip = await repo.delete_returning(entry_id)
    await repo.session.commit()
    if muted_ip is None:
        raise DomainNotFoundError("The muted IP does not exist.")
    logger.info("muted_ip_removed", network=str(muted_ip.network))
    return muted_ip

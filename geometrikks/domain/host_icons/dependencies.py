"""Request-scoped icon storage."""

from litestar.di import NamedDependency
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.domain.host_icons.repositories import (
    HostIconRepository,
    HostIconUploadRepository,
)


async def provide_host_icons(db_session: NamedDependency[AsyncSession]) -> HostIconRepository:
    return HostIconRepository(session=db_session, wrap_exceptions=False)


async def provide_uploads(db_session: NamedDependency[AsyncSession]) -> HostIconUploadRepository:
    return HostIconUploadRepository(session=db_session, wrap_exceptions=False)

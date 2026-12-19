"""Read host assignments without fetching every uploaded image."""

from uuid import UUID

from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from sqlalchemy import select

from geometrikks.domain.host_icons.models import HostIcon


class HostIconRepository(SQLAlchemyAsyncRepository[HostIcon]):
    model_type = HostIcon
    id_attribute = "host"

    async def list_icons(self) -> list[tuple[str, UUID, str | None, bool]]:
        rows = await self.session.execute(
            select(HostIcon.host, HostIcon.revision, HostIcon.slug, HostIcon.image.is_not(None)).order_by(HostIcon.host)
        )
        return [tuple(row) for row in rows]

    async def read_image(self, revision: UUID) -> bytes | None:
        return await self.session.scalar(select(HostIcon.image).where(HostIcon.revision == revision))

    async def lock_host(self, host: str) -> HostIcon | None:
        return await self.session.scalar(select(HostIcon).where(HostIcon.host == host).with_for_update())

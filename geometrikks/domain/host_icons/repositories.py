"""List icons without retrieving PNG bytes."""

from uuid import UUID

from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from sqlalchemy import select

from geometrikks.domain.host_icons.models import HostIcon, HostIconUpload


class HostIconUploadRepository(SQLAlchemyAsyncRepository[HostIconUpload]):
    model_type = HostIconUpload

    async def list_uploads(self) -> list[tuple[UUID, str]]:
        rows = await self.session.execute(
            select(HostIconUpload.id, HostIconUpload.filename).order_by(HostIconUpload.created_at.desc(), HostIconUpload.id)
        )
        return [tuple(row) for row in rows]

    async def read_image(self, upload_id: UUID) -> bytes | None:
        return await self.session.scalar(select(HostIconUpload.image).where(HostIconUpload.id == upload_id))

    async def lock_upload(self, upload_id: UUID) -> HostIconUpload | None:
        return await self.session.scalar(select(HostIconUpload).where(HostIconUpload.id == upload_id).with_for_update())


class HostIconRepository(SQLAlchemyAsyncRepository[HostIcon]):
    model_type = HostIcon
    id_attribute = "host"

    async def list_icons(self) -> list[tuple[str, UUID, str | None, UUID | None]]:
        rows = await self.session.execute(
            select(HostIcon.host, HostIcon.revision, HostIcon.slug, HostIcon.upload_id).order_by(HostIcon.host)
        )
        return [tuple(row) for row in rows]

    async def read_image(self, revision: UUID) -> bytes | None:
        return await self.session.scalar(
            select(HostIconUpload.image).join(HostIcon).where(HostIcon.revision == revision)
        )

    async def lock_host(self, host: str) -> HostIcon | None:
        return await self.session.scalar(select(HostIcon).where(HostIcon.host == host).with_for_update())

    async def lock_assignments(self, upload_id: UUID) -> list[HostIcon]:
        rows = await self.session.scalars(
            select(HostIcon).where(HostIcon.upload_id == upload_id).order_by(HostIcon.host).with_for_update()
        )
        return list(rows)

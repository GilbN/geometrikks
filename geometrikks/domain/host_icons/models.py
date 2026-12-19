"""Current host assignments, including the last reset revision."""

from datetime import datetime
from uuid import UUID

from advanced_alchemy import base
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    LargeBinary,
    String,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column


class HostIcon(base.DefaultBase):
    __tablename__ = "host_icons"
    __table_args__ = (CheckConstraint("slug IS NULL OR upload_id IS NULL", name="one_source"),)

    host: Mapped[str] = mapped_column(String(255), primary_key=True)
    revision: Mapped[UUID] = mapped_column(Uuid, unique=True)
    slug: Mapped[str | None] = mapped_column(String(100))
    upload_id: Mapped[UUID | None] = mapped_column(ForeignKey("host_icon_uploads.id"), index=True)


class HostIconUpload(base.DefaultBase):
    __tablename__ = "host_icon_uploads"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    filename: Mapped[str] = mapped_column(String(255))
    image: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

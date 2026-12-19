"""Current host assignments, including the last reset revision."""

from uuid import UUID

from advanced_alchemy import base
from sqlalchemy import CheckConstraint, LargeBinary, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column


class HostIcon(base.DefaultBase):
    __tablename__ = "host_icons"
    __table_args__ = (CheckConstraint("slug IS NULL OR image IS NULL", name="one_source"),)

    host: Mapped[str] = mapped_column(String(255), primary_key=True)
    revision: Mapped[UUID] = mapped_column(Uuid, unique=True)
    slug: Mapped[str | None] = mapped_column(String(100))
    image: Mapped[bytes | None] = mapped_column(LargeBinary)

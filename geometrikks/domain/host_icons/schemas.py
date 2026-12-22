"""Host icon API contracts."""

from uuid import UUID

import msgspec


class HostIconView(msgspec.Struct, kw_only=True, rename="camel"):
    """The slug is a bundled logo ID or initial:X for a letter or digit. If both slug and uploadId are null, the host uses its generated initial."""

    host: str
    revision: UUID
    slug: str | None
    uploaded: bool
    upload_id: UUID | None


class IconUploadView(msgspec.Struct, kw_only=True, rename="camel"):
    """A saved PNG identified by its ID. Several uploads may share a filename."""

    id: UUID
    filename: str


class DeleteIconUploadPayload(msgspec.Struct, kw_only=True, rename="camel", forbid_unknown_fields=True):
    """The assignment revisions shown when confirming deletion."""

    expected_revisions: list[UUID]


class SetHostIconPayload(msgspec.Struct, kw_only=True, rename="camel", forbid_unknown_fields=True):
    """Send a logo slug, initial:X (A-Z, Æ, Ø, Å or 0-9), a PNG data URL, upload:<uuid> or null to reset. New hosts take a null revision."""

    host: str
    expected_revision: UUID | None
    choice: str | None
    filename: str | None = None


class HostIconChange(msgspec.Struct, kw_only=True, rename="camel"):
    """The saved assignment and the previous choice to send back for Undo."""

    current: HostIconView
    previous: str | None

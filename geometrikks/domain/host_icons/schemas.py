"""Host icon API contracts."""

from uuid import UUID

import msgspec


class HostIconView(msgspec.Struct, kw_only=True, rename="camel"):
    """The host and its revision. A null slug with no upload means a generated initial."""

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
    """Send a catalogue slug, a PNG data URL with a filename, upload:<uuid> or null to reset. Use null as the revision for a new host."""

    host: str
    expected_revision: UUID | None
    choice: str | None
    filename: str | None = None


class HostIconChange(msgspec.Struct, kw_only=True, rename="camel"):
    """The saved assignment and the previous choice to send back for Undo."""

    current: HostIconView
    previous: str | None

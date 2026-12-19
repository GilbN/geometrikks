"""Host icon API contracts."""

from uuid import UUID

import msgspec


class HostIconView(msgspec.Struct, kw_only=True, rename="camel"):
    """The host and its revision. A null slug with no upload means a generated initial."""

    host: str
    revision: UUID
    slug: str | None
    uploaded: bool


class SetHostIconPayload(msgspec.Struct, kw_only=True, rename="camel", forbid_unknown_fields=True):
    """Send a catalogue slug, a PNG data URL or null to reset. Use null as the revision for a new host."""

    host: str
    expected_revision: UUID | None
    choice: str | None


class HostIconChange(msgspec.Struct, kw_only=True, rename="camel"):
    """The saved assignment and the previous choice to send back for Undo."""

    current: HostIconView
    previous: str | None

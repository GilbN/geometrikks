"""Validate shared host choices before taking a database lock."""

import asyncio
import base64
import re
import unicodedata
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

from PIL import Image
from sqlalchemy.exc import IntegrityError

from geometrikks.domain.exceptions import (
    DomainConflictError,
    DomainNotFoundError,
    DomainValidationError,
)
from geometrikks.domain.host_icons.models import HostIcon, HostIconUpload
from geometrikks.domain.host_icons.repositories import (
    HostIconRepository,
    HostIconUploadRepository,
)
from geometrikks.domain.host_icons.schemas import (
    HostIconChange,
    HostIconView,
    SetHostIconPayload,
)
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)
PNG_PREFIX = "data:image/png;base64,"


def _decode(choice: str) -> tuple[str | None, bytes | None]:
    if re.fullmatch(r"initial:[A-ZÆØÅ0-9]", choice):
        return choice, None
    if re.fullmatch("[a-z0-9][a-z0-9-]{0,99}", choice):
        # Retired icons remain on disk for saved choices and Undo.
        if any((Path(root) / "host-icons" / f"{choice}.webp").is_file() for root in ("resources/static", "public")):
            return choice, None
        raise DomainValidationError("Unknown icon.")
    if not choice.startswith(PNG_PREFIX):
        raise DomainValidationError("Choose an initial, a bundled icon or a PNG upload.")
    try:
        raw = base64.b64decode(choice[len(PNG_PREFIX):], validate=True)
        if len(raw) > 65536:
            raise ValueError
        with Image.open(BytesIO(raw), formats=["PNG"]) as image:
            if max(image.size) > 96 or getattr(image, "n_frames", 1) != 1:
                raise ValueError
            pixels = image.convert("RGBA")
            pixels.info.clear()
            output = BytesIO()
            pixels.save(output, format="PNG")
            return None, output.getvalue()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise DomainValidationError("Choose a PNG up to 96 pixels wide and tall and 64 KiB.") from exc


def _filename(host: str, filename: str | None) -> str:
    if filename is None:
        return re.sub(r"[/\\]", "_", host[:251]) + ".png"
    name = filename.strip()
    invalid = any(unicodedata.category(char) in {"Cc", "Cs"} for char in filename)
    if not 1 <= len(name) <= 255 or invalid or "/" in name or "\\" in name or name in {".", ".."}:
        raise DomainValidationError("Use a filename between 1 and 255 characters without a path.")
    return name


def _view(row: HostIcon) -> HostIconView:
    return HostIconView(
        host=row.host, revision=row.revision, slug=row.slug, uploaded=row.upload_id is not None, upload_id=row.upload_id
    )


async def save_host_icon(repo: HostIconRepository, data: SetHostIconPayload) -> HostIconChange:
    host = data.host.strip().lower()
    if not 1 <= len(host) <= 255 or not host.isprintable():
        raise DomainValidationError("Use a host between 1 and 255 characters.")
    choice = data.choice
    filename = _filename(host, data.filename) if choice and choice.startswith(PNG_PREFIX) else None
    if data.filename is not None and filename is None:
        raise DomainValidationError("Only new uploads take a filename.")
    slug = None
    upload_id = None
    image = None
    if choice is not None and choice.startswith("upload:"):
        try:
            upload_id = UUID(choice.removeprefix("upload:"))
        except ValueError as exc:
            raise DomainValidationError("Invalid upload ID.") from exc
        # Deletion takes the same lock before checking which hosts use the upload.
        uploads = HostIconUploadRepository(session=repo.session, wrap_exceptions=False)
        if await uploads.lock_upload(upload_id) is None:
            raise DomainNotFoundError("This upload no longer exists.")
    elif choice is not None:
        slug, image = await asyncio.to_thread(_decode, choice)
    current = await repo.lock_host(host)
    if (current.revision if current else None) != data.expected_revision:
        raise DomainConflictError("The icon changed. Reload the list.")
    if current is None:
        current = HostIcon(host=host)
    previous = f"upload:{current.upload_id}" if current.upload_id else current.slug
    if choice is None and previous is None:
        raise DomainValidationError("This host already uses its generated initial.")
    if image is not None and filename is not None:
        upload_id = uuid4()
        repo.session.add(HostIconUpload(id=upload_id, filename=filename, image=image))
        await repo.session.flush()
    current.revision, current.slug, current.upload_id = uuid4(), slug, upload_id
    repo.session.add(current)
    result = HostIconChange(current=_view(current), previous=previous)
    try:
        await repo.session.commit()
    except IntegrityError as exc:
        # FOR UPDATE cannot lock a missing row. Two first assignments can race.
        await repo.session.rollback()
        raise DomainConflictError("The icon changed. Reload the list.") from exc
    logger.info("host_icon_saved", host=host, uploaded=upload_id is not None, reset=choice is None)
    return result


async def delete_upload(
    repo: HostIconRepository, upload_id: UUID, expected_revisions: list[UUID]
) -> list[HostIconView]:
    expected = set(expected_revisions)
    if len(expected) != len(expected_revisions):
        raise DomainValidationError("List each host revision once.")
    uploads = HostIconUploadRepository(session=repo.session, wrap_exceptions=False)
    upload = await uploads.lock_upload(upload_id)
    if upload is None:
        raise DomainNotFoundError("This upload no longer exists.")
    hosts = await repo.lock_assignments(upload_id)
    if {row.revision for row in hosts} != expected:
        raise DomainConflictError("The hosts using this upload changed. Check the list and try again.")
    for row in hosts:
        row.upload_id = None
        row.revision = uuid4()
    result = [_view(row) for row in hosts]
    await repo.session.flush()
    await repo.session.delete(upload)
    await repo.session.commit()
    logger.info("host_icon_upload_deleted", upload_id=str(upload_id), host_count=len(hosts))
    return result

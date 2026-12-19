"""Validate shared host choices before taking a database lock."""

import asyncio
import base64
import re
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image
from sqlalchemy.exc import IntegrityError

from geometrikks.domain.exceptions import DomainConflictError, DomainValidationError
from geometrikks.domain.host_icons.models import HostIcon
from geometrikks.domain.host_icons.repositories import HostIconRepository
from geometrikks.domain.host_icons.schemas import (
    HostIconChange,
    HostIconView,
    SetHostIconPayload,
)
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)
PNG_PREFIX = "data:image/png;base64,"


def _decode(choice: str) -> tuple[str | None, bytes | None]:
    if re.fullmatch("[a-z0-9][a-z0-9-]{0,99}", choice):
        # Retired icons remain on disk for saved choices and Undo.
        if any((Path(root) / "host-icons" / f"{choice}.webp").is_file() for root in ("resources/static", "public")):
            return choice, None
        raise DomainValidationError("Unknown icon.")
    if not choice.startswith(PNG_PREFIX):
        raise DomainValidationError("Choose a bundled icon or upload a PNG.")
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


async def save_host_icon(repo: HostIconRepository, data: SetHostIconPayload) -> HostIconChange:
    host = data.host.strip().lower()
    if not 1 <= len(host) <= 255 or not host.isprintable():
        raise DomainValidationError("Use a host between 1 and 255 characters.")
    slug, image = await asyncio.to_thread(_decode, data.choice) if data.choice is not None else (None, None)
    current = await repo.lock_host(host)
    if (current.revision if current else None) != data.expected_revision:
        raise DomainConflictError("The icon changed. Reload the list.")
    if current is None:
        current = HostIcon(host=host)
    old_slug, old_image = current.slug, current.image
    if data.choice is None and old_slug is None and old_image is None:
        raise DomainValidationError("This host already uses an initial.")
    revision = uuid4()
    current.revision, current.slug, current.image = revision, slug, image
    repo.session.add(current)
    try:
        await repo.session.commit()
    except IntegrityError as exc:
        # FOR UPDATE cannot lock a missing row. Two first assignments can race.
        await repo.session.rollback()
        raise DomainConflictError("The icon changed. Reload the list.") from exc
    logger.info("host_icon_saved", host=host, uploaded=image is not None, reset=data.choice is None)
    return HostIconChange(
        current=HostIconView(host=host, revision=revision, slug=slug, uploaded=image is not None),
        previous=PNG_PREFIX + base64.b64encode(old_image).decode("ascii") if old_image else old_slug,
    )

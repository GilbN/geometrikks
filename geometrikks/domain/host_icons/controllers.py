"""Shared host icon routes."""

from typing import Annotated
from uuid import UUID

from litestar import Controller, Response, get, post, put
from litestar.di import NamedDependency, Provide
from litestar.openapi.datastructures import ResponseSpec
from litestar.params import JSONBody, KwargDefinition, PathParameter

from geometrikks.domain.auth.api_key_controllers import requires_json_body
from geometrikks.domain.exceptions import DomainNotFoundError
from geometrikks.domain.host_icons.dependencies import (
    provide_host_icons,
    provide_uploads,
)
from geometrikks.domain.host_icons.repositories import (
    HostIconRepository,
    HostIconUploadRepository,
)
from geometrikks.domain.host_icons.schemas import (
    DeleteIconUploadPayload,
    HostIconChange,
    HostIconView,
    IconUploadView,
    SetHostIconPayload,
)
from geometrikks.domain.host_icons.service import delete_upload, save_host_icon
from geometrikks.server.exceptions import ErrorEnvelope


class HostIconController(Controller):
    path = "/host-icons"
    tags = ["Host icons"]
    dependencies = {"icons": Provide(provide_host_icons), "uploads": Provide(provide_uploads)}

    @get(
        "/",
        summary="List host icons",
        description="Returns current revisions, including resets. Use uploadId to read a saved PNG.",
    )
    async def list_host_icons(self, icons: NamedDependency[HostIconRepository]) -> list[HostIconView]:
        return [
            HostIconView(host=host, revision=revision, slug=slug, uploaded=upload_id is not None, upload_id=upload_id)
            for host, revision, slug, upload_id in await icons.list_icons()
        ]

    @get(
        "/{revision:uuid}",
        media_type="image/png",
        summary="Read an uploaded host icon",
        responses={404: ResponseSpec(data_container=ErrorEnvelope, description="No image has this revision.")},
        description="Returns a PNG up to 96 pixels wide and tall. An expired revision or a built-in icon gets a 404.",
    )
    async def read_host_icon(
        self,
        icons: NamedDependency[HostIconRepository],
        revision: Annotated[UUID, PathParameter(description="The uploaded image revision from the host icon list.")],
    ) -> Response[Annotated[bytes, KwargDefinition(format="binary")]]:
        image = await icons.read_image(revision)
        if image is None:
            raise DomainNotFoundError("No uploaded image for this revision.")
        return Response(image, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})

    @get(
        "/uploads",
        summary="List uploaded icons",
        description="Lists saved filenames and upload IDs, including uploads that no host currently uses.",
    )
    async def list_uploads(self, uploads: NamedDependency[HostIconUploadRepository]) -> list[IconUploadView]:
        return [
            IconUploadView(id=upload_id, filename=filename)
            for upload_id, filename in await uploads.list_uploads()
        ]

    @get(
        "/uploads/{upload_id:uuid}",
        media_type="image/png",
        summary="Read a saved icon",
        responses={404: ResponseSpec(data_container=ErrorEnvelope, description="No upload has this ID.")},
        description="Returns the resized PNG by upload ID, even if its original host now uses a different icon.",
    )
    async def read_upload(
        self,
        uploads: NamedDependency[HostIconUploadRepository],
        upload_id: Annotated[UUID, PathParameter(description="The ID returned by the uploaded icons list.")],
    ) -> Response[Annotated[bytes, KwargDefinition(format="binary")]]:
        image = await uploads.read_image(upload_id)
        if image is None:
            raise DomainNotFoundError("This upload no longer exists.")
        return Response(image, media_type="image/png", headers={"Cache-Control": "private, no-cache"})

    @post(
        "/uploads/{upload_id:uuid}/delete",
        status_code=200,
        request_max_body_size=10 * 1024 * 1024,
        guards=[requires_json_body],
        summary="Delete an uploaded icon",
        description=(
            "Permanently deletes the upload and restores initials for its hosts. Send expectedRevisions with "
            "all current assignment revisions for this upload, or an empty list for an unused upload. "
            "Returns the reset assignments. If the set changed, nothing is deleted."
        ),
        responses={
            404: ResponseSpec(data_container=ErrorEnvelope, description="No upload has this ID."),
            409: ResponseSpec(data_container=ErrorEnvelope, description="The assignments changed."),
            415: ResponseSpec(data_container=ErrorEnvelope, description="Send application/json."),
        },
    )
    async def remove_upload(
        self,
        icons: NamedDependency[HostIconRepository],
        upload_id: Annotated[UUID, PathParameter(description="The upload ID to remove from this instance.")],
        data: JSONBody[DeleteIconUploadPayload],
    ) -> list[HostIconView]:
        return await delete_upload(icons, upload_id, data.expected_revisions)

    @put(
        "/",
        guards=[requires_json_body],
        request_max_body_size=96 * 1024,
        summary="Set a host icon",
        description=(
            "Send the HTTP host including its port, expectedRevision and choice. Use the last listed revision "
            "or null for a new host. Choose a bundled icon slug, initial:X (A-Z, Æ, Ø, Å or 0-9), "
            "a base64 PNG data URL up to 96 × 96 pixels and 64 KiB decoded with its filename, "
            "upload:<uuid> to reuse a saved icon, or null to restore the generated initial. "
            "To undo, send previous with the new revision. The filename must be a basename of up to 255 characters."
        ),
        responses={
            404: ResponseSpec(data_container=ErrorEnvelope, description="No upload has this ID."),
            409: ResponseSpec(data_container=ErrorEnvelope, description="The host icon changed. Reload the list."),
            415: ResponseSpec(data_container=ErrorEnvelope, description="Send application/json."),
        },
    )
    async def set_host_icon(
        self, icons: NamedDependency[HostIconRepository], data: JSONBody[SetHostIconPayload]
    ) -> HostIconChange:
        return await save_host_icon(icons, data)

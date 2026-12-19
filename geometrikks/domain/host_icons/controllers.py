"""Shared host icon routes."""

from typing import Annotated
from uuid import UUID

from litestar import Controller, Response, get, put
from litestar.di import NamedDependency, Provide
from litestar.openapi.datastructures import ResponseSpec
from litestar.params import JSONBody, KwargDefinition, PathParameter

from geometrikks.domain.auth.api_key_controllers import requires_json_body
from geometrikks.domain.exceptions import DomainNotFoundError
from geometrikks.domain.host_icons.dependencies import provide_host_icons
from geometrikks.domain.host_icons.repositories import HostIconRepository
from geometrikks.domain.host_icons.schemas import (
    HostIconChange,
    HostIconView,
    SetHostIconPayload,
)
from geometrikks.domain.host_icons.service import save_host_icon
from geometrikks.server.exceptions import ErrorEnvelope


class HostIconController(Controller):
    path = "/host-icons"
    tags = ["Host icons"]
    dependencies = {"icons": Provide(provide_host_icons)}

    @get(
        "/",
        summary="List host icons",
        description="Returns current revisions, including resets. Read uploaded images separately by revision.",
    )
    async def list_host_icons(self, icons: NamedDependency[HostIconRepository]) -> list[HostIconView]:
        return [
            HostIconView(host=host, revision=revision, slug=slug, uploaded=uploaded)
            for host, revision, slug, uploaded in await icons.list_icons()
        ]

    @get(
        "/{revision:uuid}",
        media_type="image/png",
        summary="Read an uploaded host icon",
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

    @put(
        "/",
        guards=[requires_json_body],
        request_max_body_size=96 * 1024,
        summary="Set a host icon",
        description=(
            "Send the HTTP host including its port, expectedRevision and choice. Use the last listed revision "
            "or null for a new host. Choose a bundled icon slug, a base64 PNG data URL up to 96 × 96 pixels "
            "and 64 KiB decoded, or null to restore the initial. To undo, send previous with the new revision."
        ),
        responses={
            409: ResponseSpec(data_container=ErrorEnvelope, description="The host icon changed. Reload the list."),
            415: ResponseSpec(data_container=ErrorEnvelope, description="Send application/json."),
        },
    )
    async def set_host_icon(
        self, icons: NamedDependency[HostIconRepository], data: JSONBody[SetHostIconPayload]
    ) -> HostIconChange:
        return await save_host_icon(icons, data)

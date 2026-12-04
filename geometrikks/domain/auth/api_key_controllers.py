"""Session-only endpoints that list, create and revoke API keys."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any
from uuid import UUID

from litestar import Controller, Request, delete, get, post
from litestar.di import NamedDependency
from litestar.exceptions import HTTPException
from litestar.openapi.datastructures import ResponseSpec
from litestar.params import JSONBody, PathParameter, SkipValidation
from litestar.status_codes import (
    HTTP_403_FORBIDDEN,
    HTTP_404_NOT_FOUND,
    HTTP_409_CONFLICT,
    HTTP_415_UNSUPPORTED_MEDIA_TYPE,
    HTTP_503_SERVICE_UNAVAILABLE,
)

from geometrikks.config.settings import Settings
from geometrikks.domain.auth.api_keys import ApiKeyRecord
from geometrikks.domain.auth.schemas import (
    ApiKeyList,
    ApiKeyView,
    CreateApiKeyPayload,
    CreatedApiKey,
)
from geometrikks.domain.exceptions import DomainConflictError
from geometrikks.lib.client_ip import resolve_client_ip
from geometrikks.server import runtime
from geometrikks.server.api_key_auth import (
    SESSION_ONLY_RESPONSE,
    SESSION_ONLY_SECURITY,
    requires_session_user,
)
from geometrikks.server.api_key_store import API_KEY_NAME_MAX_LENGTH, ApiKeyStore
from geometrikks.server.auth import AdminUser
from geometrikks.server.exceptions import ApiKeysUnavailableError, ErrorEnvelope
from geometrikks.server.logging import LOGIN_LOGGER_NAME, get_logger

if TYPE_CHECKING:
    from litestar.connection import ASGIConnection
    from litestar.handlers import BaseRouteHandler

login_logger = get_logger(LOGIN_LOGGER_NAME)

AUTH_DISABLED_DETAIL = "API keys need the built-in login. With APP_AUTH_DISABLED=true the API is already open."

_STORE_UNAVAILABLE = ResponseSpec(data_container=ErrorEnvelope, description="The API key store is unavailable.")
_AUTH_DISABLED = ResponseSpec(
    data_container=ErrorEnvelope, description="APP_AUTH_DISABLED=true, where API keys cannot exist."
)


def _store_for(request: Request) -> ApiKeyStore:
    store = runtime.get_api_key_store(request.app)
    if store is None:
        raise ApiKeysUnavailableError(detail="API keys are unavailable.")
    return store


def requires_json_body(connection: ASGIConnection[Any, Any, Any, Any], _: BaseRouteHandler) -> None:
    """Only application/json, which a cross-origin page cannot send without a CORS preflight.

    A text/plain POST is a simple request. A sibling subdomain could send one with the
    SameSite=Lax cookie and no preflight, and Litestar would still parse its JSON body.
    """
    media_type = connection.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media_type != "application/json":
        raise HTTPException(
            status_code=HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="Send the request body as application/json."
        )


def _expires_at_field(api_key_record: ApiKeyRecord) -> str | None:
    return None if api_key_record.expires_at is None else api_key_record.expires_at.isoformat()


class ApiKeyController(Controller):
    """Registered in every mode, like AuthController, so the settings page gets an answer
    instead of a 404 with APP_AUTH_DISABLED=true."""

    path = "/auth/api-keys"
    tags = ["Auth"]
    guards = [requires_session_user]
    security = SESSION_ONLY_SECURITY

    @get(
        "/",
        summary="List API keys",
        description=(
            "Returns every key, newest first, with its scope, expiry, and when and from which IP it was last "
            "used. The key itself never appears after creation. API keys get a 403 here; use a browser session."
        ),
        responses={HTTP_403_FORBIDDEN: SESSION_ONLY_RESPONSE, HTTP_503_SERVICE_UNAVAILABLE: _STORE_UNAVAILABLE},
    )
    async def list_api_keys(
        self,
        request: Request,
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> ApiKeyList:
        if settings.auth_disabled:
            return ApiKeyList(available=False, keys=[])
        store = _store_for(request)
        api_key_records = await store.list_records()
        now = store.clock()
        return ApiKeyList(
            available=True,
            keys=[ApiKeyView.from_record(api_key_record, now) for api_key_record in api_key_records],
        )

    @post(
        "/",
        guards=[requires_json_body],
        summary="Create an API key",
        description=(
            "Creates a key and returns it in `key`. This is the only time the full key appears, so store it "
            "now. A taken name gets a 409, and a name outside "
            f"1 to {API_KEY_NAME_MAX_LENGTH} characters or an expiry in the past gets a 400. Send the body as "
            "`application/json`. API keys get a 403 here; use a browser session."
        ),
        responses={
            HTTP_403_FORBIDDEN: SESSION_ONLY_RESPONSE,
            HTTP_409_CONFLICT: ResponseSpec(
                data_container=ErrorEnvelope,
                description="A key with this name exists, ignoring case, or APP_AUTH_DISABLED=true.",
            ),
            HTTP_415_UNSUPPORTED_MEDIA_TYPE: ResponseSpec(
                data_container=ErrorEnvelope, description="The body is not sent as application/json."
            ),
            HTTP_503_SERVICE_UNAVAILABLE: _STORE_UNAVAILABLE,
        },
    )
    async def create_api_key(
        self,
        request: Request,
        data: JSONBody[CreateApiKeyPayload],
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> CreatedApiKey:
        if settings.auth_disabled:
            raise DomainConflictError(AUTH_DISABLED_DETAIL)
        store = _store_for(request)
        admin_user: AdminUser = request.user
        api_key_record, api_key = await store.create(
            name=data.name.strip(),
            scope=data.scope,
            expires_at=data.expires_at,
            created_by=admin_user.username,
        )
        login_logger.info(
            "api_key_created",
            user=admin_user.username,
            ip=resolve_client_ip(request),
            key=api_key_record.name,
            scope=api_key_record.scope,
            expires_at=_expires_at_field(api_key_record),
        )
        return CreatedApiKey(api_key=ApiKeyView.from_record(api_key_record, store.clock()), key=api_key)

    @delete(
        "/{key_id:uuid}",
        summary="Revoke an API key",
        description=(
            "Deletes the key, so every request that sends it gets a 401 from then on. API keys get a 403 "
            "here; use a browser session."
        ),
        responses={
            HTTP_403_FORBIDDEN: SESSION_ONLY_RESPONSE,
            HTTP_404_NOT_FOUND: ResponseSpec(data_container=ErrorEnvelope, description="No key has this id."),
            HTTP_409_CONFLICT: _AUTH_DISABLED,
            HTTP_503_SERVICE_UNAVAILABLE: _STORE_UNAVAILABLE,
        },
    )
    async def revoke_api_key(
        self,
        request: Request,
        key_id: Annotated[UUID, PathParameter(description="The `id` of the key, from the key list.")],
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> None:
        if settings.auth_disabled:
            raise DomainConflictError(AUTH_DISABLED_DETAIL)
        store = _store_for(request)
        admin_user: AdminUser = request.user
        api_key_record = await store.revoke(key_id)
        login_logger.info(
            "api_key_revoked",
            user=admin_user.username,
            ip=resolve_client_ip(request),
            key=api_key_record.name,
            scope=api_key_record.scope,
            expires_at=_expires_at_field(api_key_record),
        )

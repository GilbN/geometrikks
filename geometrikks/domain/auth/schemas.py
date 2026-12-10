"""Request and response shapes for login, logout, the session, OIDC status and API keys."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

import msgspec

from geometrikks.domain.auth.api_keys import ApiKeyRecord, ApiKeyScope
from geometrikks.server.api_key_store import API_KEY_NAME_MAX_LENGTH


class LoginPayload(msgspec.Struct, rename="camel"):
    """The admin username and password."""

    username: str
    password: str


class SessionUser(msgspec.Struct, tag_field="mode", tag="session", rename="camel"):
    """The user of the current browser session."""

    username: str
    provider: Annotated[
        Literal["password", "oidc"],
        msgspec.Meta(description="How the user logged in, with the admin password or through OIDC single sign-on."),
    ]


class AuthDisabled(msgspec.Struct, tag_field="mode", tag="disabled", rename="camel"):
    """The server runs with APP_AUTH_DISABLED=true, so there is no session and no user."""


# A tagged union rather than one struct with a nullable username: it makes the
# generated TypeScript a discriminated union, so the UI cannot read username
# without first narrowing on mode.
MeResponse = SessionUser | AuthDisabled


class OidcOption(msgspec.Struct, rename="camel"):
    """The OIDC single sign-on login."""

    provider_name: Annotated[
        str, msgspec.Meta(description="The name in the Sign in with button, from OIDC_PROVIDER_NAME. Defaults to SSO.")
    ]


class AuthOptions(msgspec.Struct, rename="camel"):
    """The login methods this server offers."""

    password: Annotated[bool, msgspec.Meta(description="Whether the username and password login is on.")]
    oidc: OidcOption | None


class LogoutResponse(msgspec.Struct, rename="camel"):
    """Where the browser goes after logging out."""

    redirect_to: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The identity provider's sign-out URL. GeoMetrikks sets it when the session came from OIDC, "
                "OIDC_LOGOUT_IDP is on and the provider's discovery document lists an end_session_endpoint. "
                "Null means the login page."
            )
        ),
    ]


class OidcStatus(msgspec.Struct, rename="camel"):
    """The state of OIDC single sign-on, as Settings > Status shows it."""

    configured: bool
    provider_name: str | None
    issuer: str | None
    discovery: Annotated[
        Literal["ok", "failed", "pending"],
        msgspec.Meta(
            description=(
                "Whether reading the issuer's discovery document worked. `pending` means no attempt has "
                "finished yet, or OIDC is not configured."
            )
        ),
    ]
    detail: Annotated[
        str | None, msgspec.Meta(description="The error from the last failed discovery attempt, else null.")
    ]
    password_login: Annotated[bool, msgspec.Meta(description="Whether the username and password login is on.")]
    idp_logout: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "OIDC_LOGOUT_IDP. When true, logout also ends the identity provider session if the provider "
                "lists an end_session_endpoint."
            )
        ),
    ]


SCOPE_DESCRIPTION = "`read` allows GET and HEAD requests and the WebSocket feeds. `read_write` also allows writes."


class ApiKeyView(msgspec.Struct, kw_only=True, rename="camel"):
    """A stored API key. The key itself is never part of it."""

    id: UUID
    name: str
    scope: Annotated[ApiKeyScope, msgspec.Meta(description=SCOPE_DESCRIPTION)]
    display_prefix: Annotated[
        str,
        msgspec.Meta(
            description=(
                "The first eight characters of the key. They identify it here, and an api_key_rejected line in "
                "login.log carries them in place of the key."
            )
        ),
    ]
    created_at: datetime
    created_by: Annotated[str, msgspec.Meta(description="The username that created the key.")]
    expires_at: Annotated[datetime | None, msgspec.Meta(description="When the key stops working. Null means never.")]
    last_used_at: Annotated[
        datetime | None,
        msgspec.Meta(
            description=(
                "When a request last used the key, or null if none has. It updates at most once a minute "
                "while the IP stays the same."
            )
        ),
    ]
    last_used_ip: Annotated[
        str | None,
        msgspec.Meta(description="The client IP of the request that last used the key."),
    ]
    expired: Annotated[
        bool,
        msgspec.Meta(
            description="Whether `expiresAt` has passed. An expired key stays in the list until you revoke it."
        ),
    ]

    @classmethod
    def from_record(cls, api_key_record: ApiKeyRecord, now: datetime) -> ApiKeyView:
        return cls(
            id=api_key_record.id,
            name=api_key_record.name,
            scope=api_key_record.scope,
            display_prefix=api_key_record.display_prefix,
            created_at=api_key_record.created_at,
            created_by=api_key_record.created_by,
            expires_at=api_key_record.expires_at,
            last_used_at=api_key_record.last_used_at,
            last_used_ip=api_key_record.last_used_ip,
            expired=api_key_record.is_expired(now),
        )


class ApiKeyList(msgspec.Struct, rename="camel"):
    """Every stored API key, newest first."""

    available: Annotated[
        bool, msgspec.Meta(description="False on a server with APP_AUTH_DISABLED=true, where keys cannot exist.")
    ]
    keys: list[ApiKeyView]


class CreateApiKeyPayload(msgspec.Struct, kw_only=True, rename="camel"):
    """The name, scope and expiry of a new API key."""

    name: Annotated[
        str,
        msgspec.Meta(
            min_length=1,
            description=(
                f"1 to {API_KEY_NAME_MAX_LENGTH} characters once surrounding whitespace is trimmed. "
                "No two keys may share a name, ignoring case."
            ),
        ),
    ]
    scope: Annotated[ApiKeyScope, msgspec.Meta(description=f"{SCOPE_DESCRIPTION} Defaults to `read`.")] = "read"
    expires_at: Annotated[
        Annotated[datetime, msgspec.Meta(tz=True)] | None,
        msgspec.Meta(
            description=(
                "When the key stops working, as ISO 8601 with a timezone. It must lie in the future. "
                "Omit it or send null for a key that never expires."
            )
        ),
    ] = None


class CreatedApiKey(msgspec.Struct, rename="camel"):
    """A new API key. This response is the only place the full key ever appears."""

    api_key: ApiKeyView
    key: Annotated[
        str,
        msgspec.Meta(description="The full key, starting with gmk_. Send it as `Authorization: Bearer <key>`."),
    ]

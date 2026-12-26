"""API error codes alongside status, detail and validation extra."""
from __future__ import annotations

import pytest
from litestar import Litestar, get
from litestar.exceptions import (
    InternalServerException,
    NotFoundException,
    PermissionDeniedException,
)
from litestar.testing import AsyncTestClient, RequestFactory

from geometrikks.config.settings import DatabaseSettings, Settings
from geometrikks.domain.exceptions import (
    DomainConflictError,
    DomainNotFoundError,
    DomainValidationError,
)
from geometrikks.server import exceptions
from geometrikks.server.core import create_app

pytestmark = pytest.mark.anyio


async def test_api_error_envelope():
    cases = [
        ("GET", "/api/v1/does-not-exist", 404, "not_found"),
        ("POST", "/api/v1/settings", 405, "method_not_allowed"),
        ("GET", "/api/v1/access-logs/?fromTimestamp=not-a-date", 400, "validation_failed"),
        ("GET", "/api/v1/geo-events/?ipAddressIn=not-an-ip", 400, "invalid_network"),
    ]
    settings = Settings(auth_disabled=True, database=DatabaseSettings(host="127.0.0.1", port=59999))
    async with AsyncTestClient(app=create_app(settings=settings)) as client:
        for method, path, status, code in cases:
            response = await client.request(method, path)
            assert response.status_code == status, path
            body = response.json()
            assert body["status_code"] == status
            assert body["code"] == code
            assert isinstance(body["detail"], str)
            if code == "validation_failed":
                assert "extra" in body
            if code == "invalid_network":
                assert "Enter an IP address or CIDR network" in body["detail"]


def test_non_api_404_keeps_empty_body():
    """Non-API 404s keep the empty-body behavior the vite plugin uses for
    static-asset misses; only API paths render the JSON envelope."""
    request = RequestFactory().get("/some/asset.js")
    response = exceptions.handle_not_found(request, NotFoundException())
    assert response.status_code == 404
    assert response.content == b""


async def test_unauthenticated_api_request_is_native_401_envelope():
    app = create_app(
        settings=Settings(
            admin_user="admin",
            admin_password="bestpasswordintheworldnojoke",
            database=DatabaseSettings(host="127.0.0.1", port=59999),
        )
    )
    async with AsyncTestClient(app=app) as client:
        resp = await client.get("/api/v1/settings")
    assert resp.status_code == 401
    body = resp.json()
    assert body["status_code"] == 401
    assert isinstance(body["detail"], str)
    assert isinstance(body["code"], str)


@pytest.mark.parametrize(
    ("exc", "status"),
    [
        (DomainNotFoundError("gone"), 404),
        (DomainConflictError("pinned"), 409),
    ],
)
def test_domain_lookup_errors_render_native_envelope(exc, status):
    handler = exceptions.EXCEPTION_HANDLERS[type(exc)]
    response = handler(RequestFactory().get("/api/v1/x"), exc)
    assert response.status_code == status
    assert response.content == {"status_code": status, "detail": exc.detail, "code": exc.code}


@pytest.mark.parametrize(
    ("exception_type", "expected_code"),
    [
        ("InvalidApiKeyError", "api_key_invalid"),
        ("ExpiredApiKeyError", "api_key_expired"),
        ("ReadOnlyApiKeyError", "api_key_read_only"),
        ("SessionRequiredError", "session_required"),
        ("ApiKeysUnavailableError", "api_keys_unavailable"),
    ],
)
async def test_specific_codes_preserve_headers_and_extra(exception_type, expected_code):
    @get("/api/v1/error")
    async def fail() -> None:
        raise getattr(exceptions, exception_type)(
            detail="unchanged", headers={"Retry-After": "60"}, extra=[{"key": "field"}],
        )

    async with AsyncTestClient(app=Litestar([fail], exception_handlers=exceptions.EXCEPTION_HANDLERS)) as client:
        response = await client.get("/api/v1/error")
    assert response.headers["Retry-After"] == "60"
    assert response.json() == {
        "status_code": response.status_code, "detail": "unchanged",
        "code": expected_code, "extra": [{"key": "field"}],
    }


async def test_internal_http_errors_do_not_expose_the_detail():
    @get("/api/v1/error")
    async def fail() -> None:
        raise InternalServerException(detail="private information")

    async with AsyncTestClient(app=Litestar([fail], exception_handlers=exceptions.EXCEPTION_HANDLERS)) as client:
        response = await client.get("/api/v1/error")
    assert response.json() == {"status_code": 500, "detail": "Internal Server Error", "code": "internal_error"}


def test_domain_error_can_supply_a_specific_code():
    response = exceptions.handle_domain_validation_error(
        RequestFactory().get("/api/v1/x"), DomainValidationError("Invalid bounds", code="invalid_range"),
    )
    assert response.content["code"] == "invalid_range"


async def test_non_api_http_errors_keep_the_framework_envelope():
    @get("/outside")
    async def fail() -> None:
        raise PermissionDeniedException(detail="denied", headers={"X-Reason": "example"})

    async with AsyncTestClient(app=Litestar([fail], exception_handlers=exceptions.EXCEPTION_HANDLERS)) as client:
        response = await client.get("/outside")
    assert response.json() == {"status_code": 403, "detail": "denied"}
    assert response.headers["X-Reason"] == "example"


def test_debug_http_errors_keep_the_debug_response():
    app = Litestar(debug=True)
    response = exceptions.handle_http_exception(
        RequestFactory(app=app).get("/api/v1/error"), InternalServerException(detail="debug detail"),
    )
    assert response.status_code == 500
    assert response.media_type != "application/json"

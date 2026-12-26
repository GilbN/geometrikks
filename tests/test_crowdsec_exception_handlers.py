"""CrowdSec domain exceptions translate to clean HTTP responses."""
from __future__ import annotations

import pytest
from litestar import Litestar, get
from litestar.testing import AsyncTestClient

from geometrikks.server.exceptions import EXCEPTION_HANDLERS
from geometrikks.services.crowdsec import (
    CrowdSecAuthError,
    CrowdSecUnavailableError,
    CrowdSecUnsupportedError,
)

pytestmark = pytest.mark.anyio


@get("/boom-unavailable")
async def raise_unavailable() -> None:
    raise CrowdSecUnavailableError("LAPI unreachable: connect timeout to 192.0.2.1")


@get("/boom-auth")
async def raise_auth() -> None:
    raise CrowdSecAuthError("LAPI rejected the bouncer API key")


def make_app() -> Litestar:
    return Litestar(
        route_handlers=[raise_unavailable, raise_auth],
        exception_handlers=EXCEPTION_HANDLERS,
    )


async def test_unavailable_maps_to_502():
    async with AsyncTestClient(app=make_app()) as client:
        resp = await client.get("/boom-unavailable")
    assert resp.status_code == 502
    assert resp.json()["detail"] == "CrowdSec LAPI is unreachable"
    assert "192.0.2.1" not in resp.text


async def test_auth_error_maps_to_500_without_upstream_detail():
    async with AsyncTestClient(app=make_app()) as client:
        resp = await client.get("/boom-auth")
    assert resp.status_code == 500
    assert resp.json()["detail"] == (
        "CrowdSec credentials rejected; check CROWDSEC_* settings"
    )


@get("/boom-unsupported")
async def raise_unsupported() -> None:
    raise CrowdSecUnsupportedError("Filtering alerts by kind needs CrowdSec 1.7 or newer")


async def test_unsupported_maps_to_400_with_its_own_message():
    app = Litestar(route_handlers=[raise_unsupported], exception_handlers=EXCEPTION_HANDLERS)
    async with AsyncTestClient(app=app) as client:
        resp = await client.get("/boom-unsupported")
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Filtering alerts by kind needs CrowdSec 1.7 or newer"

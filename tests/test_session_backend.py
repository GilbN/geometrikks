"""Session backend: id rotation on login, write-on-change, absolute lifetime.

Stock Litestar reuses the incoming session id and writes the session back on
every response, renewing its expiry. The subclass under test changes both.
"""
from __future__ import annotations

import asyncio
import re
import threading
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import structlog
from litestar import Request, get
from litestar.exceptions import ServiceUnavailableException
from litestar.stores import base as store_base
from litestar.stores.memory import MemoryStore
from litestar.testing import AsyncTestClient, TestClient

from geometrikks.config.settings import Settings
from geometrikks.server.auth import PENDING_SESSION_HEADROOM_SECONDS
from geometrikks.services.oidc.client import PENDING_LIFETIME_SECONDS
from tests.test_auth_endpoints import make_app

pytestmark = pytest.mark.anyio

CREDS = {"username": "admin", "password": "bestpasswordintheworldnojoke"}


@pytest.fixture
def advance_store_time(monkeypatch: pytest.MonkeyPatch) -> Callable[[float], None]:
    # The cookie jar uses the system clock. Only the session store sees this clock.
    current = datetime(2026, 1, 1, tzinfo=UTC)

    class StoreDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return current.astimezone(tz) if tz else current.replace(tzinfo=None)

    def advance(seconds: float) -> None:
        nonlocal current
        current += timedelta(seconds=seconds)

    monkeypatch.setattr(store_base, "datetime", StoreDateTime)
    return advance


@get("/api/v1/seed", exclude_from_auth=True)
async def seed(request: Request) -> dict[str, bool]:
    """Plant a pre-login session, the way the OIDC start endpoint will."""
    request.set_session({"stage": "pre-login"})
    return {"ok": True}


async def test_login_rotates_the_session_id():
    app = make_app(extra_handlers=[seed])
    async with AsyncTestClient(app=app) as client:
        pre = (await client.get("/api/v1/seed")).cookies["session"]
        res = await client.post("/api/v1/auth/login", json=CREDS)
        assert res.status_code == 200
        after = res.cookies["session"]
        assert after != pre
        store = app.stores.get("sessions")
        assert await store.get(pre) is None
        assert await store.get(after) is not None
        client.cookies.set("session", pre)
        assert (await client.get("/api/v1/protected")).status_code == 401


async def test_first_login_without_a_prior_cookie_still_sets_one():
    async with AsyncTestClient(app=make_app()) as client:
        res = await client.post("/api/v1/auth/login", json=CREDS)
        assert res.status_code == 200
        assert res.cookies.get("session")
        assert (await client.get("/api/v1/protected")).status_code == 200


async def test_anonymous_requests_get_no_cookie():
    async with AsyncTestClient(app=make_app()) as client:
        res = await client.get("/api/v1/auth/me")
        assert res.status_code == 401
        assert "set-cookie" not in res.headers


async def test_untouched_session_is_not_rewritten_and_does_not_renew(advance_store_time):
    app = make_app(session_max_age=100)
    async with AsyncTestClient(app=app) as client:
        sid = (await client.post("/api/v1/auth/login", json=CREDS)).cookies["session"]
        store = app.stores.get("sessions")
        advance_store_time(2)
        res = await client.get("/api/v1/protected")
        assert res.status_code == 200
        assert "set-cookie" not in res.headers
        remaining = await store.expires_in(sid)
        assert remaining == 98


async def test_session_expires_absolutely(advance_store_time):
    app = make_app(session_max_age=1)
    async with AsyncTestClient(app=app) as client:
        sid = (await client.post("/api/v1/auth/login", json=CREDS)).cookies["session"]
        # The cookie jar drops a cookie at its floored Max-Age, before the
        # server would. Sending the cookie by hand makes the 401 below come
        # from the store's expiry, not from a request without a cookie.
        cookie = {"Cookie": f"session={sid}"}
        assert (await client.get("/api/v1/protected", headers=cookie)).status_code == 200
        advance_store_time(1.2)
        assert (await client.get("/api/v1/protected", headers=cookie)).status_code == 401
        assert await app.stores.get("sessions").get(sid) is None


@get("/api/v1/touch-session", exclude_from_auth=True)
async def touch_session(request: Request) -> dict[str, bool]:
    """A session-mutating authenticated request, the shape of /oidc/start
    merging oidc_pending into an already-logged-in session."""
    session = dict(request.session or {})
    session["touched"] = True
    request.set_session(session)
    return {"ok": True}


async def test_writing_a_loaded_session_does_not_renew_its_absolute_expiry(advance_store_time):
    """A write of a loaded session keeps the store's remaining lifetime.

    Otherwise every /oidc/start from a logged-in caller would extend the
    7-day expiry set at login.
    """
    app = make_app(extra_handlers=[touch_session], session_max_age=100)
    async with AsyncTestClient(app=app) as client:
        sid = (await client.post("/api/v1/auth/login", json=CREDS)).cookies["session"]
        store = app.stores.get("sessions")
        login_remaining = await store.expires_in(sid)
        # The rotation path (a fresh login) still gets the full max_age.
        assert login_remaining == 100

        advance_store_time(3)
        remaining_before = await store.expires_in(sid)
        res = await client.get("/api/v1/touch-session")
        assert res.status_code == 200
        assert res.cookies["session"] == sid  # no rotation, same store entry

        remaining = await store.expires_in(sid)
        assert remaining == 97

        # The cookie must not outlive or undercut the store entry it names.
        match = re.search(r"Max-Age=(\d+)", res.headers["set-cookie"])
        assert match is not None
        assert remaining == int(match.group(1)) == remaining_before


async def test_final_second_session_write_clears_rather_than_renews(advance_store_time):
    """A session with under a second left is cleared, not revived.

    MemoryStore.expires_in truncates to whole seconds, so 0.4 s left reads
    as 0; treating 0 as "nothing stored" would hand the session a fresh
    7 days under the same id.
    """
    app = make_app(extra_handlers=[touch_session], session_max_age=2)
    async with AsyncTestClient(app=app) as client:
        sid = (await client.post("/api/v1/auth/login", json=CREDS)).cookies["session"]
        store = app.stores.get("sessions")
        advance_store_time(1.6)
        assert await store.expires_in(sid) == 0
        assert await store.get(sid) is not None

        # http.cookiejar floors the Max-Age expiry to a whole second, so the
        # jar can drop the cookie up to a second before the store entry
        # expires. Send it by hand so the request always carries the session.
        cookie = {"Cookie": f"session={sid}"}
        res = await client.get("/api/v1/touch-session", headers=cookie)
        assert res.status_code == 200
        assert await store.get(sid) is None

        assert (await client.get("/api/v1/protected", headers=cookie)).status_code == 401


def test_logout_during_a_parked_session_write_is_not_undone():
    """A session write that finishes after logout must not plant the entry back.

    The real shape is /oidc/start merging oidc_pending into a logged-in
    session while the same browser logs out.
    """
    events: dict[str, asyncio.Event] = {}

    @get("/api/v1/slow-touch", exclude_from_auth=True)
    async def slow_touch(request: Request) -> dict[str, bool]:
        events["entered"].set()
        await events["gate"].wait()
        session = dict(request.session or {})
        session["touched"] = True
        request.set_session(session)
        return {"ok": True}

    app = make_app(extra_handlers=[slow_touch])
    with TestClient(app=app) as client, client.portal() as portal:
        events["entered"], events["gate"] = portal.call(asyncio.Event), portal.call(asyncio.Event)
        sid = client.post("/api/v1/auth/login", json=CREDS).cookies["session"]
        store = app.stores.get("sessions")
        results: list = []
        worker = threading.Thread(
            target=lambda: results.append(client.get("/api/v1/slow-touch"))
        )
        worker.start()
        portal.call(events["entered"].wait)
        assert client.post("/api/v1/auth/logout").status_code in (200, 204)
        portal.call(events["gate"].set)
        worker.join(timeout=30)

        response = results[0]
        assert response.status_code == 200
        assert "set-cookie" not in response.headers
        assert portal.call(store.get, sid) is None
        assert client.get("/api/v1/protected").status_code == 401


def test_write_lock_blocks_a_racing_logout_until_the_parked_write_finishes(monkeypatch):
    """_store_loaded_session reads store.expires_in and then writes, in two
    awaits. Without one lock across both, a logout's delete can land between
    them and the resumed write puts the session back. A patched expires_in
    forces that interleaving here.

    Litestar builds one session backend per route handler (SessionAuth's
    session_backend is a plain property), so the lock has to live on the
    shared session config; a lock on the backend instance would never see
    the logout handler's delete.
    """
    from litestar.stores.memory import MemoryStore

    events: dict[str, asyncio.Event] = {}
    calls = {"n": 0}
    original_expires_in = MemoryStore.expires_in

    async def patched_expires_in(store_self, session_id):
        calls["n"] += 1
        remaining = await original_expires_in(store_self, session_id)
        if calls["n"] == 1:
            events["paused"].set()
            await events["resume"].wait()
        return remaining

    monkeypatch.setattr(MemoryStore, "expires_in", patched_expires_in)

    app = make_app(extra_handlers=[touch_session])
    with TestClient(app=app) as client, client.portal() as portal:
        events["paused"], events["resume"] = portal.call(asyncio.Event), portal.call(asyncio.Event)
        sid = client.post("/api/v1/auth/login", json=CREDS).cookies["session"]
        store = app.stores.get("sessions")

        touch_results: list = []
        touch_worker = threading.Thread(
            target=lambda: touch_results.append(client.get("/api/v1/touch-session"))
        )
        touch_worker.start()
        portal.call(events["paused"].wait)

        logout_results: list = []
        logout_worker = threading.Thread(
            target=lambda: logout_results.append(client.post("/api/v1/auth/logout"))
        )
        logout_worker.start()
        try:
            logout_worker.join(timeout=0.2)
            still_blocked = logout_worker.is_alive()
        finally:
            # Release the parked write regardless of the outcome above: the
            # touch worker is parked inside the app's event loop, and leaving
            # it there would hang the portal's shutdown instead of failing
            # the assertion cleanly.
            portal.call(events["resume"].set)
        assert still_blocked, "logout must block on the write lock, not run ahead of the parked write"

        touch_worker.join(timeout=30)
        logout_worker.join(timeout=30)

        assert touch_results[0].status_code == 200
        assert logout_results[0].status_code in (200, 204)
        assert portal.call(store.get, sid) is None
        assert client.get("/api/v1/protected").status_code == 401


def test_logout_is_not_undone_by_an_in_flight_request():
    events: dict[str, asyncio.Event] = {}

    @get("/api/v1/slow")
    async def slow() -> dict[str, bool]:
        events["entered"].set()
        await events["gate"].wait()
        return {"ok": True}

    app = make_app(extra_handlers=[slow])
    with TestClient(app=app) as client, client.portal() as portal:
        # Events must belong to the loop the app runs on, which is the portal's.
        events["entered"], events["gate"] = portal.call(asyncio.Event), portal.call(asyncio.Event)
        sid = client.post("/api/v1/auth/login", json=CREDS).cookies["session"]
        store = app.stores.get("sessions")
        results: list[int] = []
        worker = threading.Thread(
            target=lambda: results.append(client.get("/api/v1/slow").status_code)
        )
        worker.start()
        portal.call(events["entered"].wait)
        assert client.post("/api/v1/auth/logout").status_code in (200, 204)
        portal.call(events["gate"].set)
        worker.join(timeout=30)
        assert results == [200]
        assert portal.call(store.get, sid) is None
        assert client.get("/api/v1/protected").status_code == 401


def test_a_parked_write_on_a_rotated_session_leaves_the_new_cookie_alone():
    """The parked write answers after the login that rotated its session away.

    A deletion cookie on that late response would erase the cookie the login
    just set, and the browser would be logged out again.
    """
    events: dict[str, asyncio.Event] = {}

    @get("/api/v1/slow-touch", exclude_from_auth=True)
    async def slow_touch(request: Request) -> dict[str, bool]:
        events["entered"].set()
        await events["gate"].wait()
        session = dict(request.session or {})
        session["touched"] = True
        request.set_session(session)
        return {"ok": True}

    app = make_app(extra_handlers=[slow_touch])
    with TestClient(app=app) as client, client.portal() as portal:
        events["entered"], events["gate"] = portal.call(asyncio.Event), portal.call(asyncio.Event)
        old = client.post("/api/v1/auth/login", json=CREDS).cookies["session"]
        store = app.stores.get("sessions")
        results: list = []
        worker = threading.Thread(
            target=lambda: results.append(client.get("/api/v1/slow-touch"))
        )
        worker.start()
        portal.call(events["entered"].wait)
        new = client.post("/api/v1/auth/login", json=CREDS).cookies["session"]
        portal.call(events["gate"].set)
        worker.join(timeout=30)

        response = results[0]
        assert response.status_code == 200
        assert "set-cookie" not in response.headers
        assert portal.call(store.get, old) is None
        assert client.cookies["session"] == new
        assert client.get("/api/v1/protected").status_code == 200


def test_in_flight_request_cannot_restore_the_pre_rotation_session():
    events: dict[str, asyncio.Event] = {}

    @get("/api/v1/slow-seeded", exclude_from_auth=True)
    async def slow_seeded(request: Request) -> dict[str, bool]:
        events["entered"].set()
        await events["gate"].wait()
        return {"seeded": request.session.get("stage") == "pre-login"}

    app = make_app(extra_handlers=[seed, slow_seeded])
    with TestClient(app=app) as client, client.portal() as portal:
        events["entered"], events["gate"] = portal.call(asyncio.Event), portal.call(asyncio.Event)
        pre = client.get("/api/v1/seed").cookies["session"]
        store = app.stores.get("sessions")
        results: list[int] = []
        worker = threading.Thread(
            target=lambda: results.append(client.get("/api/v1/slow-seeded").status_code)
        )
        worker.start()
        portal.call(events["entered"].wait)
        assert client.post("/api/v1/auth/login", json=CREDS).status_code == 200
        portal.call(events["gate"].set)
        worker.join(timeout=30)
        assert results == [200]
        assert portal.call(store.get, pre) is None
        assert client.get("/api/v1/protected").status_code == 200


def test_pending_session_gets_a_short_lifetime_not_the_configured_one():
    """/oidc/start writes a pending session for anyone who asks.

    With the 7-day max_age a loop of anonymous starts would grow the store
    without bound; the PendingLogin is only good for PENDING_LIFETIME_SECONDS
    plus the headroom.
    """
    pending_ttl = PENDING_LIFETIME_SECONDS + PENDING_SESSION_HEADROOM_SECONDS
    app = make_app(extra_handlers=[seed])
    with TestClient(app=app) as client, client.portal() as portal:
        store = app.stores.get("sessions")

        pending = client.get("/api/v1/seed")
        pending_sid = pending.cookies["session"]
        remaining = portal.call(store.expires_in, pending_sid)
        assert remaining is not None and remaining <= pending_ttl
        assert f"Max-Age={pending_ttl}" in pending.headers["set-cookie"]

        login = client.post("/api/v1/auth/login", json=CREDS)
        assert login.status_code == 200
        login_sid = login.cookies["session"]
        login_remaining = portal.call(store.expires_in, login_sid)
        assert login_remaining is not None and login_remaining > PENDING_LIFETIME_SECONDS
        max_age = Settings(_env_file=None).session_max_age_seconds
        assert f"Max-Age={max_age}" in login.headers["set-cookie"]


def test_login_lifetime_follows_the_session_max_age_days_setting():
    thirty_days = 30 * 86400
    pending_ttl = PENDING_LIFETIME_SECONDS + PENDING_SESSION_HEADROOM_SECONDS
    app = make_app(extra_handlers=[seed], session_max_age_days=30)
    with TestClient(app=app) as client, client.portal() as portal:
        store = app.stores.get("sessions")

        pending = client.get("/api/v1/seed")
        assert f"Max-Age={pending_ttl}" in pending.headers["set-cookie"]
        pending_remaining = portal.call(store.expires_in, pending.cookies["session"])
        assert pending_remaining is not None and pending_remaining <= pending_ttl

        login = client.post("/api/v1/auth/login", json=CREDS)
        assert login.status_code == 200
        assert f"Max-Age={thirty_days}" in login.headers["set-cookie"]
        login_remaining = portal.call(store.expires_in, login.cookies["session"])
        assert login_remaining is not None
        assert thirty_days - 60 < login_remaining <= thirty_days


def test_a_pending_write_sweeps_expired_entries_once_the_throttle_allows_it(advance_store_time):
    """MemoryStore only drops an expired row when something reads it; nothing
    else sweeps it on a schedule. The very first pending write is always due
    (the sweep throttle starts at zero), so it must clear out rows that
    expired before anyone came back to read them.
    """
    app = make_app(extra_handlers=[seed])
    with TestClient(app=app) as client, client.portal() as portal:
        store = app.stores.get("sessions")
        portal.call(store.set, "stale-pending", b"{}", 0.01)
        advance_store_time(0.05)
        # Not swept yet: exists() doesn't check expiry, only get() and delete_expired() do.
        assert portal.call(store.exists, "stale-pending") is True

        client.get("/api/v1/seed")

        assert portal.call(store.exists, "stale-pending") is False


def test_a_login_sweeps_expired_entries(advance_store_time):
    app = make_app()
    with TestClient(app=app) as client, client.portal() as portal:
        store = app.stores.get("sessions")
        portal.call(store.set, "stale-login", b"{}", 0.01)
        advance_store_time(0.05)
        assert portal.call(store.exists, "stale-login") is True

        assert client.post("/api/v1/auth/login", json=CREDS).status_code == 200

        assert portal.call(store.exists, "stale-login") is False


def test_the_sweep_throttle_is_shared_across_routes(advance_store_time):
    """Each route handler gets its own backend instance, so a throttle kept on
    the backend would let the login sweep right after the seed route's sweep.
    """
    app = make_app(extra_handlers=[seed])
    with TestClient(app=app) as client, client.portal() as portal:
        store = app.stores.get("sessions")

        client.get("/api/v1/seed")

        portal.call(store.set, "stale-after-sweep", b"{}", 1)
        advance_store_time(3)
        remaining = portal.call(store.expires_in, "stale-after-sweep")
        assert remaining is not None and remaining < 0
        assert client.post("/api/v1/auth/login", json=CREDS).status_code == 200

        assert portal.call(store.exists, "stale-after-sweep") is True


class SweepFailingStore(MemoryStore):
    def __init__(self) -> None:
        super().__init__()
        self.sweeps = 0

    async def delete_expired(self) -> None:
        self.sweeps += 1
        raise ServiceUnavailableException("store down")


def _sweep_failures(captured: Sequence[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    return [entry for entry in captured if entry["event"] == "session_sweep_failed"]


def test_a_failing_sweep_does_not_fail_the_login():
    inner = SweepFailingStore()
    app = make_app(inner_store=inner)
    with TestClient(app=app) as client, structlog.testing.capture_logs() as captured:
        res = client.post("/api/v1/auth/login", json=CREDS)

        assert res.status_code == 200
        assert res.cookies.get("session")
        assert client.get("/api/v1/protected").status_code == 200
    [warning] = _sweep_failures(captured)
    assert warning["log_level"] == "warning"
    assert warning["cause"] == "ServiceUnavailableException"


def test_a_failing_sweep_does_not_fail_a_pending_write():
    inner = SweepFailingStore()
    app = make_app(extra_handlers=[seed], inner_store=inner)
    with TestClient(app=app) as client, structlog.testing.capture_logs() as captured:
        res = client.get("/api/v1/seed")

        assert res.status_code == 200
        assert res.cookies.get("session")
    assert len(_sweep_failures(captured)) == 1


def test_a_failed_sweep_waits_for_the_next_interval():
    inner = SweepFailingStore()
    app = make_app(inner_store=inner)
    with TestClient(app=app) as client:
        assert client.post("/api/v1/auth/login", json=CREDS).status_code == 200
        assert inner.sweeps == 1

        assert client.post("/api/v1/auth/login", json=CREDS).status_code == 200

        assert inner.sweeps == 1

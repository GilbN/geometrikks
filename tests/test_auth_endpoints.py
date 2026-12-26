"""Endpoint tests for login/logout/me and the auth middleware boundary."""
from __future__ import annotations

import asyncio
import threading
import time
import warnings
from collections.abc import Sequence
from typing import Any, cast

import httpx2
import pytest
from litestar import Litestar, get
from litestar.channels import ChannelsPlugin
from litestar.channels.backends.memory import MemoryChannelsBackend
from litestar.logging.config import BaseLoggingConfig
from litestar.middleware._utils import build_exclude_path_pattern
from litestar.middleware.session import SessionMiddleware
from litestar.stores.base import Store
from litestar.stores.memory import MemoryStore
from litestar.testing import TestClient

from geometrikks.config.settings import Settings
from geometrikks.domain.auth.controllers import AuthController
from geometrikks.domain.realtime.controllers import crowdsec_feed, live_feed, logs_feed
from geometrikks.domain.realtime.events import LIVE_EVENTS_CHANNEL
from geometrikks.server import auth as auth_module
from geometrikks.server.api_key_auth import api_key_scope_guard
from geometrikks.server.api_key_store import ApiKeyRepository, install_api_key_store
from geometrikks.server.auth import (
    NON_API_PATTERN,
    AuthState,
    build_auth_state,
    create_session_auth,
)
from geometrikks.server.dependencies import create_settings_provider
from geometrikks.server.exceptions import EXCEPTION_HANDLERS
from geometrikks.server.routes import create_api_v1_router
from geometrikks.server.session_store import install_session_store
from tests.api_key_support import MemoryApiKeyRepository


@get("/api/v1/protected")
async def protected() -> dict[str, Any]:
    return {"ok": True}


@get("/health")
async def fake_health() -> dict[str, Any]:
    return {"status": "healthy"}


def make_app(
    *,
    extra_handlers: Sequence[Any] = (),
    session_max_age: int | None = None,
    inner_store: Store | None = None,
    logging_config: BaseLoggingConfig | None = None,
    api_key_repository: ApiKeyRepository | None = None,
    **settings_kwargs,
) -> Litestar:
    kwargs: dict[str, Any] = {"admin_user": "admin", "admin_password": "bestpasswordintheworldnojoke"}
    kwargs.update(settings_kwargs)
    settings = Settings(**kwargs, _env_file=None)
    session_auth = create_session_auth(settings)
    if session_max_age is not None:
        # The backend is built lazily from this config, so the override takes.
        session_auth.session_backend_config.max_age = session_max_age
    channels = ChannelsPlugin(backend=MemoryChannelsBackend(), channels=[LIVE_EVENTS_CHANNEL])
    app = Litestar(
        route_handlers=[
            create_api_v1_router([AuthController]),
            protected, fake_health, live_feed, crowdsec_feed, logs_feed,
            *extra_handlers,
        ],
        dependencies={"settings": create_settings_provider(settings)},
        on_app_init=[session_auth.on_app_init],
        guards=[api_key_scope_guard],
        exception_handlers=EXCEPTION_HANDLERS,
        plugins=[channels],
        logging_config=logging_config,
    )
    install_session_store(app, inner_store if inner_store is not None else MemoryStore())
    install_api_key_store(
        app, api_key_repository if api_key_repository is not None else MemoryApiKeyRepository()
    )
    app.state.auth_state = build_auth_state(settings)
    # DB "available" so the authenticated branch streams rather than taking
    # the 1013-close (degraded) path.
    app.state.db_available = True
    return app


def make_disabled_app(*, extra_handlers: Sequence[Any] = ()) -> Litestar:
    """APP_AUTH_DISABLED=true: no session middleware, no auth_state.

    Mirrors what create_app() composes in that mode, without the lifespan
    (and therefore without needing a database).
    """
    settings = Settings(admin_user="admin", auth_disabled=True, _env_file=None)
    app = Litestar(
        route_handlers=[create_api_v1_router([AuthController]), protected, fake_health, *extra_handlers],
        dependencies={"settings": create_settings_provider(settings)},
        guards=[api_key_scope_guard],
        exception_handlers=EXCEPTION_HANDLERS,
        logging_config=None,
    )
    app.state.auth_state = None
    return app


@pytest.mark.anyio
async def test_password_checks_run_off_the_event_loop_two_at_a_time(monkeypatch):
    loop_thread = threading.get_ident()
    running = 0
    peak = 0
    threads: set[int] = set()
    lock = threading.Lock()

    class SlowHasher:
        def verify(self, password: str, password_hash: str) -> bool:
            nonlocal running, peak
            with lock:
                running += 1
                peak = max(peak, running)
                threads.add(threading.get_ident())
            time.sleep(0.05)
            with lock:
                running -= 1
            return False

    app = make_app()
    monkeypatch.setattr(auth_module, "_hasher", SlowHasher())
    # AsyncTestClient blocks its own loop per request, so attempts would never overlap.
    transport = httpx2.ASGITransport(app=cast("Any", app))
    async with httpx2.AsyncClient(transport=transport, base_url="http://testserver.local") as client:
        attempts = [client.post("/api/v1/auth/login", json={"username": "x", "password": "y"}) for _ in range(6)]
        responses = await asyncio.gather(*attempts)

    assert [response.status_code for response in responses] == [401] * 6
    assert loop_thread not in threads
    assert peak == 2


def test_protected_route_401_without_session():
    with TestClient(app=make_app()) as client:
        assert client.get("/api/v1/protected").status_code == 401


def test_auth_exclude_patterns_do_not_warn_greedy_match():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with TestClient(app=make_app()) as client:
            client.get("/health")
            client.get("/api/v1/protected")
        build_exclude_path_pattern(exclude="^/.*", middleware_cls=SessionMiddleware)
        build_exclude_path_pattern(exclude=[NON_API_PATTERN, "^/.*"], middleware_cls=SessionMiddleware)

    greedy = [str(warning.message) for warning in caught if "greedily matches all paths" in str(warning.message)]
    assert len(greedy) == 2
    assert greedy[0].startswith("Middleware 'SessionMiddleware' exclude pattern '^/.*'")
    assert greedy[1].startswith(f"Middleware 'SessionMiddleware' exclude pattern '{NON_API_PATTERN}|^/.*'")


def test_excluded_paths_do_not_require_auth():
    with TestClient(app=make_app()) as client:
        assert client.get("/health").status_code == 200


def test_login_wrong_password_is_401():
    with TestClient(app=make_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "wrong"},
        )
        assert res.status_code == 401


def test_login_logout_flow():
    with TestClient(app=make_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert res.status_code == 200
        assert res.json() == {"mode": "session", "username": "admin", "provider": "password"}

        # Session cookie now grants access
        assert client.get("/api/v1/protected").status_code == 200
        me = client.get("/api/v1/auth/me")
        assert me.status_code == 200
        assert me.json() == {"mode": "session", "username": "admin", "provider": "password"}

        logout = client.post("/api/v1/auth/logout")
        assert logout.status_code == 200
        assert logout.json() == {"redirectTo": None}
        assert client.get("/api/v1/protected").status_code == 401


@pytest.mark.parametrize("path", ["/ws/live", "/ws/crowdsec", "/ws/logs"])
def test_ws_feeds_rejected_without_session(path):
    from litestar.exceptions import WebSocketDisconnect

    with TestClient(app=make_app()) as client:
        # The middleware's NotAuthorizedException closes the handshake with
        # code 4500, surfaced by the test client as a disconnect.
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(path) as ws:
                ws.receive_json(timeout=10)


def test_ws_live_streams_after_login():
    from tests.test_live_ws import publish_once_subscribed

    with TestClient(app=make_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert res.status_code == 200
        # Same client -> the session cookie persists onto the WS handshake.
        channels = client.app.plugins.get(ChannelsPlugin)
        with client.websocket_connect("/ws/live") as ws:
            publish_once_subscribed(client, channels, _ws_event())
            frame = ws.receive_json(timeout=5)
        assert frame["type"] == "batch"
        assert [e["type"] for e in frame["events"]] == ["request"]


def _ws_event():
    from geometrikks.domain.realtime.events import record_to_event
    from tests.test_live_ws import make_record

    return record_to_event(make_record())


def test_create_app_requires_password_when_auth_enabled(monkeypatch):
    monkeypatch.setenv("APP_AUTH_DISABLED", "false")
    # Empty string (falsy) rather than delenv: real env vars beat .env, so this
    # holds even when a local .env sets APP_ADMIN_PASSWORD for dev.
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "")
    from geometrikks.server.core import create_app
    with pytest.raises(RuntimeError, match="APP_ADMIN_PASSWORD"):
        create_app()


def test_create_app_auth_disabled_builds_without_password(monkeypatch):
    monkeypatch.setenv("APP_AUTH_DISABLED", "true")
    monkeypatch.delenv("APP_ADMIN_PASSWORD", raising=False)
    from geometrikks.server.core import create_app
    app = create_app()
    assert app.state.auth_state is None


AUTH_ROUTE_PATHS = {"/api/v1/auth/login", "/api/v1/auth/logout", "/api/v1/auth/me"}


def test_auth_routes_registered_when_auth_disabled(monkeypatch):
    # The SPA calls /auth/me on every load. Leaving the routes unregistered
    # made every load raise NotFoundException and log an error-level
    # traceback, which is the whole point of this change.
    monkeypatch.setenv("APP_AUTH_DISABLED", "true")
    monkeypatch.delenv("APP_ADMIN_PASSWORD", raising=False)
    from geometrikks.server.core import create_app
    app = create_app()
    paths = {route.path for route in app.routes}
    assert AUTH_ROUTE_PATHS <= paths


def test_me_reports_disabled_mode():
    with TestClient(app=make_disabled_app()) as client:
        res = client.get("/api/v1/auth/me")
        assert res.status_code == 200
        assert res.json() == {"mode": "disabled"}


def test_login_is_a_no_op_when_auth_disabled():
    with TestClient(app=make_disabled_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "does-not-matter"},
        )
        assert res.status_code == 200
        assert res.json() == {"mode": "disabled"}
        # No session was established, so nothing to set.
        assert "set-cookie" not in res.headers


def test_login_still_validates_its_body_when_auth_disabled():
    # Litestar validates `data: LoginPayload` before the handler runs. The
    # mode changes what valid credentials do, not whether the request shape
    # is checked, and a 400 stays loud in the log.
    with TestClient(app=make_disabled_app()) as client:
        assert client.post("/api/v1/auth/login", json={"username": "admin"}).status_code == 400


def test_logout_is_a_no_op_when_auth_disabled():
    with TestClient(app=make_disabled_app()) as client:
        logout = client.post("/api/v1/auth/logout")
        assert logout.status_code == 200
        assert logout.json() == {"redirectTo": None}


def test_disabled_login_writes_no_audit_event():
    # Nobody logged in, so the login.log contract must stay silent. A
    # login_success here would be a false audit record.
    import structlog

    with structlog.testing.capture_logs() as captured:
        with TestClient(app=make_disabled_app()) as client:
            client.post(
                "/api/v1/auth/login",
                json={"username": "admin", "password": "does-not-matter"},
            )
            client.post("/api/v1/auth/logout")
    events = {e["event"] for e in captured}
    assert not events & {"login_success", "login_failed", "logout"}


def test_me_is_401_for_an_anonymous_caller_when_auth_enabled():
    # The frontend depends on this: the axios interceptor turns the 401 into
    # a redirect to /login. Adding the disabled-mode branch must not have
    # made /auth/me publicly readable.
    with TestClient(app=make_app()) as client:
        assert client.get("/api/v1/auth/me").status_code == 401


def test_auth_routes_registered_when_auth_enabled(monkeypatch):
    monkeypatch.setenv("APP_AUTH_DISABLED", "false")
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "bestpasswordintheworldnojoke")
    from geometrikks.server.core import create_app
    app = create_app()
    paths = {route.path for route in app.routes}
    assert AUTH_ROUTE_PATHS <= paths


def test_session_cookie_secure_flag_follows_setting():
    with TestClient(app=make_app(session_secure=True)) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert res.status_code == 200
        assert "secure" in res.headers["set-cookie"].lower()

    with TestClient(app=make_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert "secure" not in res.headers["set-cookie"].lower()


def test_non_api_responses_never_touch_the_session():
    """The session middleware must not run outside /api and /ws.

    When it runs on the SPA shell and static assets, every such response
    writes the session it loaded at request start back to the store. A slow
    asset response that started before login then overwrites the fresh
    authenticated session with stale pre-login data, and the next API call
    401s: login bounces straight back to the login page.
    """
    with TestClient(app=make_app()) as client:
        res = client.get("/health")
        assert res.status_code == 200
        assert "set-cookie" not in res.headers


def test_session_survives_non_api_requests_after_login():
    with TestClient(app=make_app()) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert res.status_code == 200
        client.get("/health")
        assert client.get("/api/v1/auth/me").status_code == 200


def test_login_attempts_are_logged_with_client_ip():
    import structlog

    app = make_app()
    with structlog.testing.capture_logs() as captured:
        with TestClient(app=app) as client:
            client.post(
                "/api/v1/auth/login",
                json={"username": "admin", "password": "wrong"},
            )
            client.post(
                "/api/v1/auth/login",
                json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
            )
    failed = [e for e in captured if e["event"] == "login_failed"]
    succeeded = [e for e in captured if e["event"] == "login_success"]
    assert len(failed) == 1 and failed[0]["log_level"] == "warning"
    assert len(succeeded) == 1 and succeeded[0]["log_level"] == "info"
    # Both carry the username and the client IP (TestClient peer).
    assert failed[0]["user"] == "admin" and failed[0]["ip"]
    assert succeeded[0]["user"] == "admin" and succeeded[0]["ip"]


class TestLoginLogFile:
    def test_login_events_written_in_contract_format(self, tmp_path, monkeypatch):
        from tests.test_logging_pipeline import LOGIN_LINE_RE, _wait_for

        monkeypatch.setenv("LOG_DIR", str(tmp_path / "logs"))
        from geometrikks.config.settings import get_settings
        get_settings.cache_clear()
        from geometrikks.server.logging import create_logging_config
        config = create_logging_config(get_settings())
        config.configure()
        assert config.standard_lib_logging_config is not None
        config.standard_lib_logging_config.configure()

        with TestClient(app=make_app()) as client:
            client.post("/api/v1/auth/login", json={"username": "admin", "password": "wrong"})
            client.post(
                "/api/v1/auth/login",
                json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
            )
            client.post("/api/v1/auth/logout")

        login_file = tmp_path / "logs" / "login.log"
        assert _wait_for(lambda: login_file.exists() and "logout" in login_file.read_text(encoding="utf-8"))
        lines = login_file.read_text(encoding="utf-8").splitlines()
        assert [l.split(" ")[1] for l in lines] == ["login_failed", "login_success", "logout"]
        for line in lines:
            assert LOGIN_LINE_RE.match(line), line


def test_password_login_is_401_when_no_password_and_oidc_enabled():
    from geometrikks.config.settings import OidcSettings

    oidc = OidcSettings(
        _env_file=None,
        issuer="http://127.0.0.1:9",
        client_id="geo",
        client_secret="s3cret",
        redirect_uri="http://localhost/api/v1/auth/oidc/callback",
        allowed_groups=["admins"],
    )
    with TestClient(app=make_app(admin_password=None, oidc=oidc)) as client:
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert res.status_code == 401
        assert "set-cookie" not in res.headers


def _set_oidc_env(monkeypatch):
    monkeypatch.setenv("OIDC_ISSUER", "http://127.0.0.1:9")
    monkeypatch.setenv("OIDC_CLIENT_ID", "geo")
    monkeypatch.setenv("OIDC_CLIENT_SECRET", "s3cret")
    monkeypatch.setenv("OIDC_REDIRECT_URI", "http://localhost:8000/api/v1/auth/oidc/callback")
    monkeypatch.setenv("OIDC_ALLOWED_GROUPS", "admins")


def test_create_app_builds_the_oidc_client_without_a_password(monkeypatch):
    _set_oidc_env(monkeypatch)
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "")
    from geometrikks.server.core import create_app
    from geometrikks.services.oidc import OidcClient

    app = create_app()
    assert app.state.auth_state is None
    assert isinstance(app.state.oidc_client, OidcClient)


def test_create_app_leaves_the_oidc_client_unset_without_config(monkeypatch):
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "bestpasswordintheworldnojoke")
    from geometrikks.server.core import create_app

    assert create_app().state.oidc_client is None


def test_create_app_in_agent_mode_ignores_oidc(monkeypatch):
    _set_oidc_env(monkeypatch)
    monkeypatch.setenv("APP_MODE", "agent")
    from geometrikks.server.core import create_app

    assert create_app().state.oidc_client is None


def test_login_answers_503_before_checking_the_password_while_the_database_is_down(monkeypatch):
    def fail_if_called(*_args, **_kwargs):
        raise AssertionError("the password was checked while the database is down")

    monkeypatch.setattr(AuthState, "verify", fail_if_called)
    app = make_app()
    app.state.session_store_ready = False
    with TestClient(app=app) as client:
        response = client.post("/api/v1/auth/login", json={"username": "admin", "password": "wrong"})
    assert response.status_code == 503
    assert response.json()["detail"] == "The database is unavailable, so nobody can sign in right now."


def test_login_works_when_recovery_left_db_bound_services_down():
    app = make_app()
    app.state.db_available = False
    app.state.session_store_ready = True
    with TestClient(app=app) as client:
        response = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "bestpasswordintheworldnojoke"},
        )
        assert response.status_code == 200
        assert client.get("/api/v1/auth/me").status_code == 200


def test_oidc_start_answers_503_while_the_database_is_down():
    from tests.oidc_fake import make_fake_idp
    from tests.test_oidc_flow import make_oidc_app

    fake = make_fake_idp()
    app = make_oidc_app(fake)
    app.state.session_store_ready = False
    with TestClient(app=app) as client:
        response = client.get("/api/v1/auth/oidc/start", follow_redirects=False)
    assert response.status_code == 503
    assert fake.config.discovery_fetches == 0
    assert fake.config.authorize_requests == []


def test_oidc_callback_answers_503_without_contacting_the_provider_while_the_database_is_down():
    from tests.oidc_fake import make_fake_idp
    from tests.test_oidc_flow import make_oidc_app

    fake = make_fake_idp()
    app = make_oidc_app(fake)
    with TestClient(app=app) as client:
        start = client.get("/api/v1/auth/oidc/start", follow_redirects=False)
        assert start.status_code == 302
        callback_url = fake.issue_code(start.headers["location"])
        # The session store would answer 503 for the cookie on its own, so
        # keep it reachable and leave the handler's guard as the only barrier.
        app.stores.get("sessions").is_available = lambda: True  # ty: ignore[missing-attribute]
        app.state.session_store_ready = False
        response = client.get(callback_url, follow_redirects=False)
    assert response.status_code == 503
    assert fake.config.token_requests == []


@pytest.mark.parametrize("path", ["/api/v1/auth/oidc/start", "/api/v1/auth/oidc/callback?code=x&state=y"])
@pytest.mark.parametrize("build_app", [make_app, make_disabled_app])
def test_oidc_routes_answer_404_without_oidc_even_while_the_database_is_down(build_app, path):
    app = build_app()
    app.state.session_store_ready = False
    with TestClient(app=app) as client:
        response = client.get(path, follow_redirects=False)
    assert response.status_code == 404


def test_disabled_mode_login_ignores_the_database():
    app = make_disabled_app()
    app.state.session_store_ready = False
    with TestClient(app=app) as client:
        response = client.post("/api/v1/auth/login", json={"username": "admin", "password": "x"})
    assert response.status_code == 200
    assert response.json() == {"mode": "disabled"}

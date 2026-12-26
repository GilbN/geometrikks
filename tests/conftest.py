import os
from pathlib import Path
from typing import Any

import pytest
import structlog

# Tests must never read a developer's .env. Every settings section resolves
# its dotenv path through GEOMETRIKKS_ENV_FILE at class-creation time (empty
# disables it), so this must run before geometrikks.config.settings is
# imported anywhere; conftest module import precedes test collection.
os.environ["GEOMETRIKKS_ENV_FILE"] = ""

# The app's entire configuration namespace is scrubbed from the inherited
# environment for the same reason: a developer shell exporting perfectly
# valid values (SCHEDULER_ENABLED=false, CROWDSEC_MACHINE_ID=..., MAP_HOME_*)
# must not change test results. Values tests do rely on are re-set in
# baseline_settings_env below; tests needing others use monkeypatch.setenv.
_SETTINGS_ENV_PREFIXES = (
    "APP_", "API_", "DB_", "GEOIP_", "LOG_", "LOGPARSER_", "LOKI_", "ANALYTICS_",
    "SCHEDULER_", "MAP_", "CROWDSEC_", "OIDC_", "VITE_", "MAXMINDDB_", "DROP_",
    "ABUSEIPDB_",
)
for _key in [k for k in os.environ if k.startswith(_SETTINGS_ENV_PREFIXES)]:
    del os.environ[_key]


@pytest.fixture
def anyio_backend() -> str:
    """Async tests run on asyncio; Litestar's runtime is AnyIO-based."""
    return "asyncio"


@pytest.fixture
def openapi_document(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The OpenAPI document the app builds, as `/schema` serves it."""
    from litestar.dto._backend import DTOBackend

    from geometrikks.server.core import create_app

    monkeypatch.setenv("APP_ADMIN_PASSWORD", "openapi-docs-test")
    # Litestar remembers every DTO model name per process and qualifies repeats, so a fresh
    # registry gives each build the names the running app and /schema use.
    monkeypatch.setattr(DTOBackend, "_seen_model_names", set())
    return create_app().openapi_schema.to_schema()


@pytest.fixture(scope="session", autouse=True)
def disable_wait_env():
    """Ensure retry loops are disabled during test runs.

    Sets DISABLE_WAIT=true for the entire pytest session so retry loops
    (log-file existence, log-format validation) run once and return
    immediately, preventing slow/hanging tests. Tests that exercise the
    retry behaviour itself opt back in with monkeypatch.
    """
    os.environ["DISABLE_WAIT"] = "true"


@pytest.fixture(scope="session", autouse=True)
def baseline_settings_env():
    """Provide baseline env vars so tests are not affected by local .env.

    Pydantic-settings precedence: init args > env vars > .env > defaults.
    Setting these ensures stable defaults regardless of any .env present.
    """
    os.environ.update({
        # App
        "APP_DEBUG": "false",
        "APP_ENVIRONMENT": "production",
        # API
        "LOG_LEVEL": "INFO",
        # Database
        "DB_ECHO": "false",
        "DB_POOL_SIZE": "5",
        "DB_MAX_OVERFLOW": "10",
        "DB_POOL_TIMEOUT": "30",
        "DB_POOL_RECYCLE": "3600",
        "DB_DROP_ON_STARTUP": "false",
        # Auth
        "APP_AUTH_DISABLED": "false",
        # GeoIP
        "GEOIP_DB_PATH": "tests/GeoLite2-City-Test.mmdb",
        # Map (tests must never depend on an external public-IP service)
        "MAP_AUTO_DETECT_SERVER_LOCATION": "false",
        # Release check (tests must never reach api.github.com)
        "APP_UPDATE_CHECK": "false",
        # Log parser
        "LOGPARSER_LOG_PATHS": "/var/log/access/access.log",
    })


@pytest.fixture(autouse=True)
def disable_heartbeat_writer(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch):
    """Keep unit-test lifespans from writing heartbeat rows into the developer's database.

    Integration tests (scratch database) and modules that redefine this fixture keep the real writer.
    """
    if not request.node.path.is_relative_to(Path(__file__).parent / "integration"):
        from geometrikks.domain.instances.heartbeat import HeartbeatWriter

        async def skip_beat(self) -> bool:
            return True

        monkeypatch.setattr(HeartbeatWriter, "start", lambda self: None)
        monkeypatch.setattr(HeartbeatWriter, "beat", skip_beat)
    yield


@pytest.fixture(autouse=True)
def reset_structlog():
    """Litestar can replace the process-wide logger and leave later tests without logger.success()."""
    from geometrikks.server.logging import ensure_default_configuration

    yield
    structlog.reset_defaults()
    ensure_default_configuration()


@pytest.fixture(autouse=True)
def reset_outdated_extensions(monkeypatch: pytest.MonkeyPatch):
    """The extension probe result is process-global, and integration setup runs can fill it."""
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_outdated_extensions", [])


@pytest.fixture(autouse=True)
def reset_drop_snapshot_between_tests():
    """The DROP snapshot is process-global; keep one test's data out of the next."""
    from geometrikks.domain.drop.snapshot import reset_drop_snapshot

    reset_drop_snapshot()
    yield
    reset_drop_snapshot()


@pytest.fixture(autouse=True)
def reset_blacklist_body_between_tests():
    """The encoded blacklist is process-global; keep one test's list out of the next."""
    from geometrikks.domain.abuseipdb.blacklist import reset_blacklist_body

    reset_blacklist_body()
    yield
    reset_blacklist_body()


@pytest.fixture(autouse=True)
def refresh_settings_cache():
    """Clear settings cache so env changes take effect per test.

    Ensures tests using monkeypatch.setenv() get a fresh Settings instance.
    """
    from geometrikks.config.settings import get_settings
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture(autouse=True)
def block_abuseipdb_network(monkeypatch: pytest.MonkeyPatch):
    """No test reaches api.abuseipdb.com; tests that need a client pass their own transport."""
    import httpx2

    def refuse(request: httpx2.Request) -> httpx2.Response:
        pytest.fail("a test tried to reach AbuseIPDB")

    monkeypatch.setattr("geometrikks.services.abuseipdb.default_transport", lambda: httpx2.MockTransport(refuse))


@pytest.fixture(autouse=True)
def reset_abuseipdb_client_between_tests():
    """The AbuseIPDB client is process-global; keep one test's cache out of the next."""
    from geometrikks.services.abuseipdb import reset_abuseipdb_client

    reset_abuseipdb_client()
    yield
    reset_abuseipdb_client()

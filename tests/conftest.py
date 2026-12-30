import logging
import os
from copy import deepcopy
from logging.handlers import QueueHandler
from pathlib import Path
from tempfile import TemporaryDirectory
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
# must not change test results. pytest_configure sets LOG_DIR before collection.
# baseline_settings_env sets the other defaults before the tests run.
_SETTINGS_ENV_PREFIXES = (
    "APP_", "API_", "DB_", "GEOIP_", "LOG_", "LOGPARSER_", "LOKI_", "ANALYTICS_",
    "SCHEDULER_", "MAP_", "CROWDSEC_", "OIDC_", "VITE_", "MAXMINDDB_", "DROP_",
    "ABUSEIPDB_",
)
for _key in [k for k in os.environ if k.startswith(_SETTINGS_ENV_PREFIXES)]:
    del os.environ[_key]


def pytest_configure(config: pytest.Config) -> None:
    # Integration tests cache settings during collection, before session fixtures run.
    log_dir = TemporaryDirectory(prefix="geometrikks-test-logs-")
    config.add_cleanup(log_dir.cleanup)
    env = pytest.MonkeyPatch()
    config.add_cleanup(env.undo)
    env.setenv("LOG_DIR", log_dir.name)

    def close_test_logs() -> None:
        # Litestar stops its listener at process exit, after pytest removes the directory.
        files = [
            handler for name in ("main_file", "login_file")
            if isinstance(handler := logging.getHandlerByName(name), logging.FileHandler)
            and Path(handler.baseFilename).parent == Path(log_dir.name)
        ]
        if not files:
            return
        queue = logging.getHandlerByName("queue_listener")
        if isinstance(queue, QueueHandler) and queue.listener is not None:
            logging.getLogger().removeHandler(queue)
            logging.getLogger("litestar").removeHandler(queue)
            queue.listener.stop()
        for handler in files:
            handler.close()

    config.add_cleanup(close_test_logs)


@pytest.fixture
def anyio_backend() -> str:
    """Async tests run on asyncio; Litestar's runtime is AnyIO-based."""
    return "asyncio"


@pytest.fixture(scope="session")
def _openapi_template() -> dict[str, Any]:
    from litestar.dto import AbstractDTO
    from litestar.dto._backend import DTOBackend

    from geometrikks.config.settings import get_settings
    from geometrikks.server.core import create_app

    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("APP_ADMIN_PASSWORD", "openapi-docs-test")
        # Litestar caches DTOs per handler and qualifies repeated model names across apps.
        patch.setattr(AbstractDTO, "_dto_backends", {})
        patch.setattr(DTOBackend, "_seen_model_names", set())
        # Session fixtures run before the settings and logging resets.
        get_settings.cache_clear()
        try:
            return create_app().openapi_schema.to_schema()
        finally:
            get_settings.cache_clear()
            _restore_logging()


@pytest.fixture
def openapi_document(_openapi_template: dict[str, Any]) -> dict[str, Any]:
    """Copy the schema built with session settings. Per-test overrides do not affect it."""
    return deepcopy(_openapi_template)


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
    """Set test paths and disable network lookups."""
    os.environ.update({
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
    yield
    _restore_logging()


def _restore_logging() -> None:
    from geometrikks.server.logging import ensure_default_configuration

    structlog.reset_defaults()
    ensure_default_configuration()


@pytest.fixture(autouse=True)
def reset_process_globals(monkeypatch: pytest.MonkeyPatch):
    from geometrikks.domain.abuseipdb.blacklist import reset_blacklist_body
    from geometrikks.domain.drop.snapshot import reset_drop_snapshot
    from geometrikks.server import timescale
    from geometrikks.services.abuseipdb import reset_abuseipdb_client

    monkeypatch.setattr(timescale, "_outdated_extensions", [])
    reset_drop_snapshot()
    reset_blacklist_body()
    reset_abuseipdb_client()
    yield
    reset_drop_snapshot()
    reset_blacklist_body()
    reset_abuseipdb_client()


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

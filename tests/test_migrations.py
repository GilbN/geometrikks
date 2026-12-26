"""Alembic migration and startup checks."""
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Literal, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from structlog.testing import capture_logs

from geometrikks.config.settings import DatabaseSettings, Settings, get_settings
from geometrikks.server import lifecycle as lc
from geometrikks.server import migrations as mod
from geometrikks.server.migrations import migrate_database
from tests.startup import patch_startup
from tests.support import enter_lifespan

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncEngine

pytestmark = pytest.mark.anyio

REPO_ROOT = Path(__file__).resolve().parent.parent


def _script_directory() -> ScriptDirectory:
    cfg = Config(str(REPO_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(REPO_ROOT / "migrations"))
    return ScriptDirectory.from_config(cfg)


def test_single_head() -> None:
    """A forked migration history breaks `upgrade head`; exactly one head allowed."""
    heads = _script_directory().get_heads()
    assert len(heads) == 1, f"expected exactly one alembic head, got {heads}"


SWAP_REVISION = "59dc39684c1f"
CAGG_REFRESH_REVISION = "5f1c8a7d24b3"
METHOD_WIDTH_REVISION = "8b7884d1daaf"
GEO_ASN_REVISION = "e7a1c3b5d904"
IMPORT_CUTOFF_REVISION = "5c2e9a71d3f4"
LOKI_IMPORTS_REVISION = "a4d1f0c2b7e9"
INSTANCE_HEARTBEATS_REVISION = "3f8a6c1d9b72"
AUTH_SESSIONS_REVISION = "a41d7e6c2b95"
DEBUG_LOG_FORMAT_REVISION = "c5e2a9f7d813"
DROP_LISTS_REVISION = "d7b3e1a94c60"
ACCESS_LOG_CONNECTION_REVISION = "9f4b2e8c1a73"


def _revision_source(revision: str) -> str:
    script = _script_directory().get_revision(revision)
    assert script is not None
    return Path(script.path).read_text(encoding="utf-8")


def test_url_swap_revision_is_transactional() -> None:
    """The swap UPDATE is its own inverse, so it must commit with its stamp.

    Under autocommit a crash between the swap and the version stamp reruns
    the revision on the next startup and swaps the data back, silently.
    """
    source = _revision_source(SWAP_REVISION)
    assert "autocommit_block" not in source
    assert "op.execute(f\"CALL refresh_continuous_aggregate" not in source


def test_cagg_refresh_revision_follows_the_swap() -> None:
    """The non-transactional half is a separate, rerun-idempotent revision."""
    revision = _script_directory().get_revision(CAGG_REFRESH_REVISION)
    assert revision.down_revision == SWAP_REVISION
    source = _revision_source(CAGG_REFRESH_REVISION)
    assert "autocommit_block" in source
    assert "refresh_continuous_aggregate" in source


def test_method_width_revision_handles_compressed_hypertables() -> None:
    source = _revision_source(METHOD_WIDTH_REVISION)
    assert 'TABLES = ("access_logs", "access_log_debug")' in source
    assert "_decompress_method_tables(op.get_bind())" in source
    assert "decompress_chunk" in source
    assert "startup may take several minutes" in source
    assert "decompression progress" in source
    assert "TYPE VARCHAR(32)" in source
    assert "char_length(method) > 10" in source


def test_geo_event_asn_revision_is_rerun_safe() -> None:
    source = _revision_source(GEO_ASN_REVISION)
    assert "ADD COLUMN IF NOT EXISTS autonomous_system_number BIGINT" in source
    assert "ADD COLUMN IF NOT EXISTS autonomous_system_organization VARCHAR(255)" in source
    assert "CREATE INDEX IF NOT EXISTS ix_geo_events_asn" in source
    assert "timescaledb.transaction_per_chunk" in source
    assert "DROP MATERIALIZED VIEW IF EXISTS ip_location_hourly_stats CASCADE" in source


def test_import_cutoff_revision_is_rerun_safe() -> None:
    source = _revision_source(IMPORT_CUTOFF_REVISION)
    assert "ADD COLUMN IF NOT EXISTS cutoff TIMESTAMPTZ" in source
    assert "DROP COLUMN IF EXISTS cutoff" in source


def test_loki_imports_revision_is_rerun_safe() -> None:
    source = _revision_source(LOKI_IMPORTS_REVISION)
    assert "CREATE TABLE IF NOT EXISTS loki_imports" in source
    assert "CREATE INDEX IF NOT EXISTS ix_loki_imports_url_query" in source
    assert "DROP TABLE IF EXISTS loki_imports" in source


def test_instance_heartbeats_revision_is_rerun_safe() -> None:
    source = _revision_source(INSTANCE_HEARTBEATS_REVISION)
    assert "CREATE TABLE IF NOT EXISTS instance_heartbeats" in source
    assert "DROP TABLE IF EXISTS instance_heartbeats" in source


def test_auth_sessions_revision_is_rerun_safe() -> None:
    source = _revision_source(AUTH_SESSIONS_REVISION)
    assert "CREATE TABLE IF NOT EXISTS auth_sessions" in source
    assert "CREATE INDEX IF NOT EXISTS ix_auth_sessions_expires_at" in source
    assert "DROP TABLE IF EXISTS auth_sessions" in source


def test_debug_log_format_revision_is_rerun_safe() -> None:
    source = _revision_source(DEBUG_LOG_FORMAT_REVISION)
    assert "ADD COLUMN IF NOT EXISTS log_format VARCHAR(32)" in source
    assert "DROP COLUMN IF EXISTS log_format" in source


def test_drop_lists_revision_is_rerun_safe() -> None:
    source = _revision_source(DROP_LISTS_REVISION)
    assert "CREATE TABLE IF NOT EXISTS drop_networks" in source
    assert "CREATE INDEX IF NOT EXISTS ix_drop_networks_cidr_gist" in source
    assert "CREATE TABLE IF NOT EXISTS drop_asns" in source
    assert "CREATE TABLE IF NOT EXISTS drop_list_state" in source
    assert "DROP TABLE IF EXISTS drop_list_state" in source
    assert "DROP TABLE IF EXISTS drop_asns" in source
    assert "DROP TABLE IF EXISTS drop_networks" in source


def test_access_log_connection_revision_is_rerun_safe() -> None:
    source = _revision_source(ACCESS_LOG_CONNECTION_REVISION)
    assert "autocommit_block" in source
    assert "ADD COLUMN IF NOT EXISTS connection BIGINT" in source
    assert "CREATE INDEX IF NOT EXISTS {INDEX_NAME}" in source
    assert "ix_access_logs_server_connection_ts" in source
    assert "timescaledb.transaction_per_chunk" in source
    assert "WHERE connection IS NOT NULL" in source
    assert "indisvalid" in source
    assert "DROP INDEX IF EXISTS {INDEX_NAME}" in source
    assert "DROP COLUMN IF EXISTS connection" in source


def test_revisions_parse_and_chain() -> None:
    """Every revision file loads and the chain walks back to base."""
    script = _script_directory()
    revisions = list(script.walk_revisions("base", "heads"))
    # Inserting a migration before a released stamp skips it on existing databases.
    released_through_v029 = [
        "3aabc8810af0", "2068e0410f83", "b7d41e9c2a30", SWAP_REVISION, CAGG_REFRESH_REVISION,
        "b3fef8968d06", "a1c4e7d90b21", "c9d2e4f7a815", "d4e8f2a6b913", METHOD_WIDTH_REVISION,
        GEO_ASN_REVISION, IMPORT_CUTOFF_REVISION, LOKI_IMPORTS_REVISION, "18be2778bd7c",
        INSTANCE_HEARTBEATS_REVISION, AUTH_SESSIONS_REVISION, DEBUG_LOG_FORMAT_REVISION,
        DROP_LISTS_REVISION, "47b5f6c769ad", "9c41e7b2d5a8", "b7e3d1f04a26", "c3f9a2d17e58",
        "06e06fc1eceb", ACCESS_LOG_CONNECTION_REVISION, "a7c3e9f1b4d2", "d8be9cc1651a",
        "e9914afcf730", "b273591de846",
    ]
    revisions.reverse()
    assert [rev.revision for rev in revisions[:len(released_through_v029)]] == released_through_v029
    assert revisions[0].down_revision is None


class _FakeConn:
    """Records what migrate_database's drop path executes."""

    def __init__(self) -> None:
        self.executed: list[str] = []
        self.run_sync_calls: list[object] = []

    async def execute(self, stmt) -> None:
        self.executed.append(str(stmt))

    async def run_sync(self, fn) -> None:
        self.run_sync_calls.append(fn)


class _FakeEngine:
    def __init__(self) -> None:
        self.conn = _FakeConn()
        self.begin_count = 0

    def begin(self):
        engine = self

        class _Ctx:
            async def __aenter__(self):
                engine.begin_count += 1
                return engine.conn

            async def __aexit__(self, *exc) -> bool:
                return False

        return _Ctx()


def _settings(environment: Literal["development", "staging", "production"], drop: bool) -> Settings:
    return Settings(
        environment=environment,
        database=DatabaseSettings(drop_on_startup=drop),
    )


@pytest.fixture
def migration_mocks(monkeypatch):
    """Stub the side-effecting collaborators; record call order."""

    order: list[str] = []
    monkeypatch.setattr(
        mod, "upgrade_to_head", lambda database_url=None: order.append("upgrade")
    )

    async def fake_teardown(conn) -> None:
        order.append("teardown")

    monkeypatch.setattr(mod, "teardown_timescaledb", fake_teardown)
    return order


async def test_drop_gate_runs_in_development(migration_mocks) -> None:
    engine = _FakeEngine()
    await migrate_database(cast("AsyncEngine", engine), _settings("development", drop=True))

    assert engine.begin_count == 1
    assert migration_mocks == ["teardown", "upgrade"]
    assert engine.conn.run_sync_calls, "metadata.drop_all must run via run_sync"
    assert any("alembic_versions" in stmt for stmt in engine.conn.executed)


@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_drop_gate_refused_outside_development(
    migration_mocks, environment
) -> None:
    engine = _FakeEngine()
    with capture_logs() as logs:
        await migrate_database(cast("AsyncEngine", engine), _settings(environment, drop=True))

    assert engine.begin_count == 0, "drop must not run outside development"
    assert migration_mocks == ["upgrade"], "upgrade still runs after the refusal"
    assert any("drop_on_startup ignored" in log["event"] for log in logs if log["log_level"] == "error")


async def test_no_drop_flag_goes_straight_to_upgrade(migration_mocks) -> None:
    engine = _FakeEngine()
    await migrate_database(cast("AsyncEngine", engine), _settings("development", drop=False))

    assert engine.begin_count == 0
    assert migration_mocks == ["upgrade"]


async def test_upgrade_failure_propagates(monkeypatch) -> None:
    def boom(database_url=None) -> None:
        raise RuntimeError("broken migration")

    monkeypatch.setattr(mod, "upgrade_to_head", boom)
    with pytest.raises(RuntimeError, match="broken migration"):
        await mod.migrate_database(cast("AsyncEngine", _FakeEngine()), _settings("production", drop=False))


def test_upgrade_to_head_uses_dedicated_url_config(monkeypatch) -> None:
    """upgrade_to_head must build its own config from the settings URL, never
    reuse the app engine (env.py runs its own event loop via asyncio.run)."""

    commands = MagicMock()
    monkeypatch.setattr(mod, "AlembicCommands", commands)

    mod.upgrade_to_head()

    (config,), _ = commands.call_args
    assert config.connection_string == get_settings().database.url
    assert config.engine_instance is None
    assert config.alembic_config.script_location == "migrations"
    commands.return_value.upgrade.assert_called_once_with(revision="head")


def test_upgrade_to_head_honors_explicit_url(monkeypatch) -> None:
    """migrate_database passes the app-bound URL; ambient settings must not win."""

    commands = MagicMock()
    monkeypatch.setattr(mod, "AlembicCommands", commands)

    mod.upgrade_to_head("postgresql+asyncpg://x:y@explicit.invalid:5432/appdb")

    (config,), _ = commands.call_args
    assert config.connection_string == "postgresql+asyncpg://x:y@explicit.invalid:5432/appdb"


async def test_lifespan_migrates_before_timescale(monkeypatch) -> None:
    """Migrations own the schema; setup_timescaledb depends on the tables
    existing, so it must run strictly after migrate_database."""

    order: list[str] = []

    ingestion, _ = patch_startup(monkeypatch)
    cast("AsyncMock", lc.migrate_database).side_effect = lambda *_: order.append("migrate")
    cast("AsyncMock", lc.setup_timescaledb).side_effect = lambda *_: order.append("timescale")
    ingestion.start.side_effect = lambda **_: order.append("ingestion")

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    assert order == ["migrate", "timescale", "ingestion"]


async def test_lifespan_skips_migrations_when_disabled(monkeypatch) -> None:
    """DB_MIGRATE_ON_STARTUP=false defers schema ownership to an external
    'litestar database upgrade' step; TimescaleDB setup still runs and is
    the deliberate startup failure if that step was skipped."""

    monkeypatch.setenv("DB_MIGRATE_ON_STARTUP", "false")
    patch_startup(monkeypatch)

    app = SimpleNamespace(state=SimpleNamespace())
    async with enter_lifespan(app):
        pass

    cast("AsyncMock", lc.migrate_database).assert_not_awaited()
    cast("AsyncMock", lc.setup_timescaledb).assert_awaited_once()

"""Application lifecycle as focused lifespan context managers.

Each concern owns both its startup and its cleanup in one async context
manager. :class:`LifecyclePlugin` registers :data:`LIFESPAN` with Litestar,
which enters the managers in order on an ``AsyncExitStack`` and exits them
in reverse:

- teardown reverses startup: recovery stops before ingestion, then the
  scheduler stops and the CrowdSec client closes, and
- a failure during startup unwinds only the managers that already started,
  so partial startup no longer leaks running services.

The plugin, not the ``lifespan=`` constructor argument, is what puts these
managers after the ones other plugins register. ChannelsPlugin appends its
own lifespan during ``on_app_init``; had ours been passed to the
constructor they would sit ahead of it, exit first, and ingestion's final
flush would publish into a channels plugin that had already torn down its
queue.

DB-degraded mode is entered once by :func:`database_lifespan`; the scheduler
and ingestion managers start nothing while ``app.state.db_available`` is
False. :func:`db_recovery_lifespan` re-probes and runs the
deferred startup in-process. Missing GeoLite2 puts the app in geo-degraded
mode (API/UI up, ingestion inert) without failing startup.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Protocol
from zoneinfo import ZoneInfo

from apscheduler.events import EVENT_SCHEDULER_SHUTDOWN
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from litestar.plugins import InitPlugin
from sqlalchemy import text

from geometrikks.config.settings import get_settings
from geometrikks.domain.instances.heartbeat import HeartbeatWriter
from geometrikks.lib.advisories import (
    DATABASE_RECOVERY_FAILED,
    DATABASE_UNAVAILABLE,
    SERVER_LOCATION_UNDETECTED,
    Advisory,
)
from geometrikks.lib.utils import retries_disabled
from geometrikks.server import runtime
from geometrikks.server.database_tls import unusable_tls_files
from geometrikks.server.logging import get_logger
from geometrikks.server.migrations import migrate_database
from geometrikks.server.plugins import get_app_db_config
from geometrikks.server.scheduler import create_scheduler
from geometrikks.server.scheduler_tracking import JobRunTracker
from geometrikks.server.schema_wait import wait_for_schema
from geometrikks.server.session_revocation import revoke_sessions_if_auth_changed
from geometrikks.server.session_store import (
    FINGERPRINT_NAMESPACE,
    SESSION_NAMESPACE,
    create_session_table_store,
)
from geometrikks.server.timescale import setup_timescaledb
from geometrikks.services.crowdsec import CrowdSecService
from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller
from geometrikks.services.geoip.downloader import refresh_geoip_databases
from geometrikks.services.geoip.self_location import resolve_self_location
from geometrikks.services.geoip.server_locations import (
    reconcile_override_server_locations,
    upsert_auto_server_locations,
)
from geometrikks.services.ingestion import LogIngestionService, LogInput
from geometrikks.services.ingestion.error_service import (
    ErrorLogIngestionService,
    ErrorLogInput,
)
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logparser.peer_window import PeerWindow
from geometrikks.services.logsources import FileSource, LokiSource

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Callable

    from litestar import Litestar
    from litestar.config.app import AppConfig

    from geometrikks.config.settings import Settings
    from geometrikks.server.plugins import DegradedTolerantAsyncPgBackend

logger = get_logger(__name__)

_PROBE_RETRY_DELAY = 2.0


class _Clock(Protocol):
    def monotonic(self) -> float: ...

    async def sleep(self, seconds: float) -> None: ...


class _SystemClock:
    @staticmethod
    def monotonic() -> float:
        return time.monotonic()

    @staticmethod
    async def sleep(seconds: float) -> None:
        await asyncio.sleep(seconds)


_SYSTEM_CLOCK = _SystemClock()


def _resolve_settings(app: Litestar) -> Settings:
    """The settings the app was composed with.

    create_app() stores its composed settings on state; the fallback keeps
    hand-built test apps that attach these managers directly working.
    """
    return getattr(app.state, "settings", None) or get_settings()


async def _db_available(app: Litestar, timeout: float = 10.0) -> bool:
    """Run one bounded database connection probe."""
    try:
        async def _probe():
            async with get_app_db_config(app).get_engine().connect() as conn:
                await conn.execute(text("SELECT 1"))

        await asyncio.wait_for(_probe(), timeout=timeout)
        return True
    except Exception as e:
        logger.debug("database_probe_failed", error=str(e))
        return False


async def _wait_for_database(
    app: Litestar, wait_seconds: float, *, _clock: _Clock = _SYSTEM_CLOCK
) -> bool:
    """Probe until the database answers or the startup window expires."""
    if wait_seconds == 0 or retries_disabled():
        available = await _db_available(app)
        if not available:
            logger.warning(
                "database_startup_wait_expired",
                wait_seconds=wait_seconds,
                retrying_in_background=True,
            )
        return available

    deadline = _clock.monotonic() + wait_seconds
    while True:
        remaining = deadline - _clock.monotonic()
        if remaining <= 0:
            logger.warning(
                "database_startup_wait_expired",
                wait_seconds=wait_seconds,
                retrying_in_background=True,
            )
            return False
        if await _db_available(app, timeout=min(10.0, remaining)):
            return True
        remaining = deadline - _clock.monotonic()
        if remaining <= 0:
            logger.warning(
                "database_startup_wait_expired",
                wait_seconds=wait_seconds,
                retrying_in_background=True,
            )
            return False
        await _clock.sleep(min(_PROBE_RETRY_DELAY, remaining))


@asynccontextmanager
async def core_state_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Process start time, the log broadcaster's event loop binding and startup warnings.

    Runs first so /about reports uptime even when later managers degrade.
    """
    app.state.started_at = datetime.now(UTC)
    app.state.ingestion_starting = True
    runtime.get_advisories(app)

    from geometrikks.server.logging import log_broadcaster
    log_broadcaster.bind_loop(asyncio.get_running_loop())

    settings = _resolve_settings(app)
    legacy_env_names = settings.legacy_env_names_in_use()
    if legacy_env_names:
        logger.warning(
            "legacy_env_names_in_use",
            names=[
                {"old": legacy_env_name.old, "new": legacy_env_name.new}
                for legacy_env_name in legacy_env_names
            ],
        )
    if settings.geoip.asn_enabled is not None:
        logger.warning(
            "removed_env_var_ignored",
            variable="GEOIP_ASN_ENABLED",
            detail="ASN lookups can no longer be turned off. Remove this variable.",
        )
    for tls_file in unusable_tls_files(os.environ):
        logger.warning(
            "database_tls_file_unusable",
            variable=tls_file.variable,
            path=tls_file.path,
            reason=tls_file.reason,
        )
    yield


@asynccontextmanager
async def geoip_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """GeoLite2 download/refresh and detection of this server's location.

    Runs before the DB gate: geo enrichment does not need the database, and
    /health must report geoip state accurately even in DB-degraded mode.
    A missing database must not prevent startup.
    """
    settings = _resolve_settings(app)
    geoip = settings.geoip
    if geoip.provider == "maxmind" and geoip.source is None and bool(geoip.account_id) != bool(geoip.license_key):
        logger.warning(
            "maxmind_credentials_incomplete",
            missing="MAXMINDDB_LICENSE_KEY" if geoip.account_id else "MAXMINDDB_USER_ID",
            source=geoip.effective_source,
        )
    result = await refresh_geoip_databases(geoip)
    geoip_available = result.city_available
    app.state.geoip_available = geoip_available
    app.state.asn_available = result.asn_available
    app.state.self_location = await resolve_self_location(
        settings.map,
        settings.geoip,
        geoip_available=geoip_available,
    )
    location_configured = (
        settings.map.server_latitude is not None
        and settings.map.server_longitude is not None
    )
    if (
        app.state.self_location is None
        and geoip_available
        and settings.map.auto_detect_server_location
        and not location_configured
    ):
        runtime.get_advisories(app).set(SERVER_LOCATION_UNDETECTED)
    if not geoip_available:
        logger.warning("geoip_city_unavailable", provider=settings.geoip.provider, source=settings.geoip.effective_source)
    yield


@asynccontextmanager
async def crowdsec_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """CrowdSec LAPI client and decision-stream poller wiring.

    The LAPI client needs no database, so this runs before the DB gate;
    missing config degrades the feature instead of failing startup. The
    stream poller is active only when its scheduler job can run. The database
    manager may later defer that poller when startup cannot reach the database.

    Teardown closes the LAPI client; it exits after the scheduler and
    ingestion managers, so nothing that could still use the client outlives it.

    No-ops entirely in agent mode: the primary instance owns bans, so an
    agent wires no LAPI client and no poller regardless of CROWDSEC_ settings.
    """
    settings = _resolve_settings(app)
    if settings.is_agent:
        app.state.crowdsec_service = None
        app.state.crowdsec_stream_poller = None
        yield
        return

    service: CrowdSecService | None = None
    # The finally covers the setup phase too: if wiring fails after the LAPI
    # client exists (e.g. poller construction), the client is still closed.
    try:
        if settings.crowdsec.enabled:
            service = CrowdSecService(settings.crowdsec)
            app.state.crowdsec_service = service
            if settings.scheduler.enabled:
                app.state.crowdsec_stream_poller = CrowdSecStreamPoller(service)
            else:
                app.state.crowdsec_stream_poller = None
                logger.info(
                    "crowdsec_stream_poller_disabled", reason="scheduler_disabled"
                )
            logger.info(
                "CrowdSec integration enabled (write=%s)", settings.crowdsec.write_enabled
            )
        else:
            app.state.crowdsec_service = None
            app.state.crowdsec_stream_poller = None
        yield
    finally:
        crowdsec_service = runtime.get_crowdsec_service(app) or service
        if crowdsec_service:
            await crowdsec_service.aclose()


@asynccontextmanager
async def oidc_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Background discovery warm-up and client shutdown.

    Discovery runs as a task rather than inline so an identity provider that
    is still starting (compose brings both up together) never delays or
    fails boot. The outcome shows on Settings > Status; every login retries.
    """
    client = runtime.get_oidc_client(app)
    if client is None:
        yield
        return
    warm_up = asyncio.create_task(client.warm_up(), name="oidc-discovery")
    try:
        yield
    finally:
        warm_up.cancel()
        # asyncio.wait() does not re-raise the task's exception; shutdown
        # must not fail because discovery did.
        await asyncio.wait([warm_up])
        if not warm_up.cancelled():
            error = warm_up.exception()
            if error is not None:
                logger.warning("oidc_warm_up_failed", error=str(error))
        await client.aclose()


@asynccontextmanager
async def heartbeat_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Start the heartbeat writer; it writes its first row from its own task."""
    writer = HeartbeatWriter(app, _resolve_settings(app), get_app_db_config(app).get_engine())
    app.state.heartbeat_writer = writer
    writer.start()
    try:
        yield
    except Exception:
        if runtime.is_ingestion_starting(app):
            # Startup failed before ingestion ran, so the last row would say
            # "starting" for a process that is exiting. Stopping the loop
            # first means its own beat can't run at the same time as this one.
            app.state.ingestion_starting = False
            await writer.stop()
            await writer.beat()
        raise
    finally:
        # Normally already stopped by heartbeat_shutdown_lifespan; this covers
        # a startup failure that unwinds before that manager was entered.
        await writer.stop()


@asynccontextmanager
async def heartbeat_shutdown_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Stop the heartbeat writer before any other manager tears down."""
    try:
        yield
    finally:
        writer = runtime.get_heartbeat_writer(app)
        if writer is not None:
            await writer.stop()


def _enter_db_degraded(app: Litestar, *, detail: str | None = None) -> None:
    """Record DB-degraded mode and pause database-bound services."""
    app.state.db_available = False
    app.state.session_store_ready = False
    app.state.db_degraded_since = datetime.now(UTC)
    poller = runtime.get_crowdsec_poller(app)
    if poller is not None:
        app.state.crowdsec_stream_poller_deferred = poller
        app.state.crowdsec_stream_poller = None
        logger.warning("crowdsec_stream_poller_deferred")
    advisory = DATABASE_UNAVAILABLE
    if detail is not None:
        advisory = Advisory(
            id=advisory.id,
            severity=advisory.severity,
            summary=advisory.summary,
            detail=detail,
        )
    runtime.get_advisories(app).set(advisory)
    logger.warning("database_degraded_mode_entered", detail=detail)


async def bring_up_database(
    app: Litestar,
    *,
    _on_stage: Callable[[str], None] | None = None,
    _shield_migration: bool = False,
) -> None:
    """Prepare a reachable database for startup or in-process recovery."""
    settings = _resolve_settings(app)
    engine = get_app_db_config(app).get_engine()
    if settings.database.migrate_on_startup:
        if _on_stage is not None:
            _on_stage("migration")
        if _shield_migration:
            migration = asyncio.create_task(
                migrate_database(engine, settings), name="db-recovery-migration"
            )
            try:
                await asyncio.shield(migration)
            except asyncio.CancelledError:
                # Cancelling to_thread cannot stop Alembic's worker thread.
                logger.info("db_recovery_waiting_for_migration")
                while not migration.done():
                    try:
                        await asyncio.shield(migration)
                    except asyncio.CancelledError:
                        continue
                    except Exception:
                        break
                if not migration.cancelled() and (error := migration.exception()) is not None:
                    logger.error("db_recovery_migration_failed_after_cancel", error=str(error))
                raise
        else:
            await migrate_database(engine, settings)
    else:
        logger.info("database_startup_migrations_disabled")

    if _on_stage is not None:
        _on_stage("database setup")
    await setup_timescaledb(engine, settings.analytics)

    if not settings.is_agent and not settings.auth_disabled:
        db_config = get_app_db_config(app)
        await revoke_sessions_if_auth_changed(
            create_session_table_store(db_config, namespace=SESSION_NAMESPACE),
            create_session_table_store(db_config, namespace=FINGERPRINT_NAMESPACE),
            settings,
        )

    session_maker = get_app_db_config(app).create_session_maker()
    try:
        await reconcile_override_server_locations(session_maker, settings.map.server_locations)
        if settings.logparser.enabled:
            await upsert_auto_server_locations(
                session_maker,
                settings.access_server_names(),
                runtime.get_self_location(app),
            )
    except Exception:
        logger.warning("server_locations_startup_write_failed", exc_info=True)


@asynccontextmanager
async def database_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Probe the database, then prepare it or enter degraded mode."""
    settings = _resolve_settings(app)

    if settings.is_agent:
        engine = get_app_db_config(app).get_engine()
        result = await wait_for_schema(engine)
        runtime.check_geoip_files(app, settings.geoip)
        app.state.schema_wait_result = result
        if result == "timeout":
            logger.error("database_schema_wait_timed_out")
            _enter_db_degraded(
                app,
                detail=(
                    "This agent timed out waiting for the head to finish "
                    "migrating the database. Restart the agent once the head "
                    "reports healthy."
                ),
            )
        else:
            app.state.db_available = True
            if settings.logparser.enabled:
                session_maker = get_app_db_config(app).create_session_maker()
                try:
                    await upsert_auto_server_locations(
                        session_maker,
                        settings.access_server_names(),
                        runtime.get_self_location(app),
                    )
                except Exception:
                    logger.warning("server_locations_startup_write_failed", exc_info=True)
        yield
        return

    if not await _wait_for_database(app, settings.database.startup_wait_seconds):
        _enter_db_degraded(app)
        yield
        return

    app.state.db_available = True
    await bring_up_database(app)
    app.state.session_store_ready = True
    yield


async def start_scheduler(app: Litestar) -> None:
    """Create, attach and start APScheduler."""
    settings = _resolve_settings(app)
    session_maker = get_app_db_config(app).create_session_maker()
    crowdsec_poller = runtime.get_crowdsec_poller(app)
    kwargs = {"mode": "agent"} if settings.is_agent else {}
    scheduler: AsyncIOScheduler = await create_scheduler(
        session_maker, settings, crowdsec_poller=crowdsec_poller, app=app, **kwargs
    )
    app.state.scheduler = scheduler
    if not settings.scheduler.enabled:
        return
    scheduler_tracker = JobRunTracker()
    scheduler_tracker.attach(scheduler)
    app.state.scheduler_tracker = scheduler_tracker
    scheduler.start()
    logger.info("scheduler_started")


async def stop_scheduler(app: Litestar) -> None:
    """Stop and detach the current scheduler, if any."""
    scheduler = runtime.get_scheduler(app)
    stopped_cleanly = scheduler is None or not scheduler.running
    try:
        if scheduler is not None and scheduler.running:
            if isinstance(scheduler, AsyncIOScheduler):
                stopped = asyncio.Event()

                def on_shutdown(_event: object) -> None:
                    stopped.set()

                scheduler.add_listener(on_shutdown, EVENT_SCHEDULER_SHUTDOWN)
                try:
                    scheduler.shutdown(wait=True)
                    await stopped.wait()
                finally:
                    scheduler.remove_listener(on_shutdown)
            else:
                scheduler.shutdown(wait=True)
            stopped_cleanly = True
            logger.info("scheduler_stopped")
    finally:
        owns_scheduler = (
            hasattr(app.state, "scheduler") and app.state.scheduler is scheduler
        )
        if stopped_cleanly and owns_scheduler:
            delattr(app.state, "scheduler")
        if stopped_cleanly and owns_scheduler and hasattr(app.state, "scheduler_tracker"):
            delattr(app.state, "scheduler_tracker")


@asynccontextmanager
async def scheduler_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Start the scheduler when the database is available."""
    try:
        if runtime.is_db_available(app, default=False):
            await start_scheduler(app)
        yield
    finally:
        await stop_scheduler(app)


def build_log_inputs(settings: Settings) -> list[LogInput]:
    """One LogInput per configured source: tailed files first, then Loki queries."""
    proxy_advisory = settings.app.proxy_advisory
    inputs = [
        LogInput(
            source=FileSource(
                path,
                poll_interval=settings.logparser.poll_interval,
                server=server_name,
            ),
            parser=LogParser(
                source_label=str(path),
                send_logs=settings.logparser.send_logs,
                provider=settings.geoip.provider,
                ignore_ips=settings.logparser.ignore_ips,
                log_format=fmt,
                peer_window=PeerWindow() if proxy_advisory else None,
            ),
        )
        for path, fmt, server_name in zip(
            settings.logparser.log_paths,
            settings.logparser.resolved_formats(),
            settings.logparser.resolved_server_names(),
        )
    ]
    loki = settings.loki
    if loki.url is None or not loki.queries:
        return inputs
    default_server_name = settings.logparser.server_name[0]
    password = loki.password.get_secret_value() if loki.password is not None else None
    for index, (query, fmt, server_name) in enumerate(
        zip(loki.queries, loki.resolved_formats(), loki.resolved_server_names(default_server_name)),
        start=1,
    ):
        inputs.append(
            LogInput(
                source=LokiSource(
                    url=loki.url,
                    query=query,
                    label=f"loki:{index}",
                    server=server_name,
                    tenant_id=loki.tenant_id,
                    username=loki.username,
                    password=password,
                    poll_interval=loki.poll_interval,
                    lookback=loki.lookback,
                ),
                parser=LogParser(
                    source_label=f"loki:{query}",
                    send_logs=settings.logparser.send_logs,
                    provider=settings.geoip.provider,
                    ignore_ips=settings.logparser.ignore_ips,
                    log_format=fmt,
                    peer_window=PeerWindow() if proxy_advisory else None,
                ),
            )
        )
    return inputs


async def start_ingestion(app: Litestar) -> None:
    """Build and start the log ingestion service."""
    settings = _resolve_settings(app)
    from litestar.channels import ChannelsPlugin

    session_maker = get_app_db_config(app).create_session_maker()
    channels: ChannelsPlugin | None = None
    plugins = getattr(app, "plugins", None)
    if plugins is not None:
        try:
            channels = plugins.get(ChannelsPlugin)
        except KeyError:
            logger.warning("live_events_channel_unavailable")

    inputs = build_log_inputs(settings)

    ingestion_service = LogIngestionService(
        inputs=inputs,
        session_maker=session_maker,
        geoip_path=settings.geoip.db_path,
        locales=settings.geoip.locales,
        asn_db_path=settings.geoip.asn_db_path,
        provider=settings.geoip.provider,
        server=settings.logparser.server_name[0],
        batch_size=settings.logparser.batch_size,
        commit_interval=settings.logparser.commit_interval,
        store_debug_lines=settings.logparser.store_debug_lines,
        channels=channels,
    )
    app.state.ingestion_service = ingestion_service
    await ingestion_service.start(skip_validation=settings.logparser.skip_validation)
    logger.info("ingestion_started")


async def stop_ingestion(app: Litestar) -> None:
    """Stop and detach the current ingestion service, if any."""
    service = runtime.get_ingestion_service(app)
    stopped_cleanly = service is None
    try:
        if service is not None:
            service.disable_reloads()
            await service.stop(timeout=5.0)
            stopped_cleanly = True
            logger.info("ingestion_stopped")
    finally:
        if (
            stopped_cleanly
            and hasattr(app.state, "ingestion_service")
            and app.state.ingestion_service is service
        ):
            delattr(app.state, "ingestion_service")


@asynccontextmanager
async def ingestion_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Start ingestion when configured and the database is available."""
    settings = _resolve_settings(app)
    if not settings.logparser.enabled:
        app.state.ingestion_starting = False
        logger.info("ingestion_disabled")
        try:
            yield
        finally:
            await _finish_error_ingestion_stop(app)
        return

    try:
        if runtime.is_db_available(app, default=False):
            await start_ingestion(app)
        app.state.ingestion_starting = False
        heartbeat_writer = runtime.get_heartbeat_writer(app)
        if heartbeat_writer is not None:
            heartbeat_writer.beat_soon()
        yield
    finally:
        try:
            await stop_ingestion(app)
        finally:
            await _finish_error_ingestion_stop(app)


def build_error_log_inputs(settings: Settings) -> list[ErrorLogInput]:
    """One ErrorLogInput per configured error log source; empty when none are set."""
    file_poll_interval = settings.logparser.poll_interval
    loki = settings.loki
    loki_password = loki.password.get_secret_value() if loki.password is not None else None
    inputs: list[ErrorLogInput] = []
    loki_index = 0
    for source in settings.error_log_source_configs():
        if source.kind == "loki":
            assert loki.url is not None
            loki_index += 1
            line_source = LokiSource(
                url=loki.url,
                query=source.name,
                label=f"loki-error:{loki_index}",
                server=source.server_name,
                tenant_id=loki.tenant_id,
                username=loki.username,
                password=loki_password,
                poll_interval=loki.poll_interval,
                lookback=loki.lookback,
                queries_env="LOKI_ERROR_LOG_QUERIES",
                unavailable_log_level="warning",
            )
        else:
            line_source = FileSource(
                Path(source.name),
                poll_interval=file_poll_interval,
                server=source.server_name,
                missing_during_grace=True,
            )
        inputs.append(
            ErrorLogInput(
                source=line_source,
                zone=ZoneInfo(source.zone_name),
                log_format=source.log_format,
                server=source.server_name,
                display_name=source.name,
            )
        )
    return inputs


async def start_error_ingestion(app: Litestar) -> None:
    """Build and start the error log ingestion service when error log sources are set.

    Raises whatever the start raises; callers contain it. The DB gate is the
    caller's too: recovery calls this before it marks the DB available.
    """
    settings = _resolve_settings(app)
    inputs = build_error_log_inputs(settings)
    if not inputs:
        return
    app.state.error_ingestion_failed = False
    _default_zone, tz_warning = settings.error_log_timezone_default()
    if tz_warning is not None:
        logger.warning("error_log_timezone_env_invalid", detail=tz_warning)
    elif settings.error_log_timezone_unset():
        logger.warning(
            "error_log_timezone_unset",
            detail=(
                "TZ is not set, so GeoMetrikks reads error log times as UTC. Set TZ to the "
                "proxy's time zone, or set LOGPARSER_ERROR_LOG_TIMEZONES or LOKI_ERROR_LOG_TIMEZONES."
            ),
        )

    service = ErrorLogIngestionService(
        inputs,
        get_app_db_config(app).create_session_maker(),
        settings.geoip.db_path,
        settings.geoip.locales,
        settings.geoip.asn_db_path,
        provider=settings.geoip.provider,
        ignore_ips=settings.logparser.ignore_ips,
        batch_size=settings.logparser.batch_size,
        commit_interval=settings.logparser.commit_interval,
    )
    app.state.error_ingestion_service = service
    await service.start()
    logger.info(
        "error_ingestion_started",
        sources=[
            {
                "source": error_input.source.label,
                **({"query": error_input.display_name} if error_input.source.kind == "loki" else {}),
                "format": error_input.log_format,
                **({"zone": error_input.zone.key} if error_input.adapter.uses_source_timezone else {}),
            }
            for error_input in inputs
        ],
    )


async def stop_error_ingestion(app: Litestar) -> None:
    """Stop and detach the error ingestion service, if any. The service logs its own stop."""
    service = runtime.get_error_ingestion_service(app)
    stopped_cleanly = service is None
    try:
        if service is not None:
            service.disable_reloads()
            await service.stop(timeout=5.0)
            stopped_cleanly = True
    finally:
        if (
            stopped_cleanly
            and hasattr(app.state, "error_ingestion_service")
            and app.state.error_ingestion_service is service
        ):
            delattr(app.state, "error_ingestion_service")


async def _start_error_ingestion_contained(app: Litestar) -> None:
    """Start error ingestion; a failure is logged and flagged, never raised."""
    try:
        await start_error_ingestion(app)
    except Exception as exc:
        app.state.error_ingestion_failed = True
        logger.exception("error_ingestion_start_failed", error=str(exc))
        await _stop_error_ingestion_contained(app)


async def _stop_error_ingestion_contained(app: Litestar) -> None:
    try:
        await stop_error_ingestion(app)
    except Exception as exc:
        logger.exception("error_ingestion_stop_failed", error=str(exc))


@asynccontextmanager
async def error_ingestion_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Start error ingestion when error log sources are set and the database is available.

    Independent of LOGPARSER_ENABLED. A failure here never stops the app or
    access ingestion. Its exit only starts the stop, which ``ingestion_lifespan``
    awaits, so ``ingestion_lifespan`` must sit directly before it in ``LIFESPAN``
    for its exit to run right after this one.
    """
    settings = _resolve_settings(app)
    app.state.error_ingestion_failed = False
    try:
        if settings.error_logs_enabled and runtime.is_db_available(app, default=False):
            await _start_error_ingestion_contained(app)
            heartbeat_writer = runtime.get_heartbeat_writer(app)
            if heartbeat_writer is not None:
                heartbeat_writer.beat_soon()
        yield
    finally:
        app.state.error_ingestion_stop_task = asyncio.create_task(
            _stop_error_ingestion_contained(app), name="error-ingestion-stop"
        )


async def _finish_error_ingestion_stop(app: Litestar) -> None:
    """Await the stop that :func:`error_ingestion_lifespan` started, if any."""
    task: asyncio.Task[None] | None = getattr(app.state, "error_ingestion_stop_task", None)
    if task is None:
        return
    app.state.error_ingestion_stop_task = None
    await task


_RECOVERY_INITIAL_DELAY = 10.0
_RECOVERY_MAX_DELAY = 60.0


async def _unwind_database_recovery(app: Litestar) -> None:
    poller = runtime.get_crowdsec_poller(app)
    if poller is not None:
        app.state.crowdsec_stream_poller_deferred = poller
        app.state.crowdsec_stream_poller = None
        logger.warning("crowdsec_stream_poller_deferred")

    cancelled: asyncio.CancelledError | None = None
    for service, stop in (
        ("error_ingestion", stop_error_ingestion),
        ("ingestion", stop_ingestion),
        ("scheduler", stop_scheduler),
    ):
        try:
            await stop(app)
        except asyncio.CancelledError as exc:
            cancelled = exc
            logger.warning("db_recovery_cleanup_cancelled", service=service)
        except Exception:
            # Retained state lets the owning lifespan retry cleanup at shutdown.
            logger.exception("db_recovery_cleanup_failed", service=service)
    if cancelled is not None:
        raise cancelled


async def _recover_database(app: Litestar) -> None:
    """Re-probe with backoff and complete the startup skipped by the DB gate."""
    settings = _resolve_settings(app)
    registry = runtime.get_advisories(app)
    since: datetime | None = getattr(app.state, "db_degraded_since", None)
    stage = "database connection"

    def set_stage(value: str) -> None:
        nonlocal stage
        stage = value

    def degraded_seconds() -> float | None:
        return (datetime.now(UTC) - since).total_seconds() if since else None

    try:
        delay = _RECOVERY_INITIAL_DELAY
        while True:
            await _SYSTEM_CLOCK.sleep(delay)
            if await _db_available(app):
                break
            delay = min(delay * 2, _RECOVERY_MAX_DELAY)

        logger.info("db_recovery_started", degraded_seconds=degraded_seconds())
        stage = "database setup"
        await bring_up_database(app, _on_stage=set_stage, _shield_migration=True)
        app.state.session_store_ready = True

        deferred = getattr(app.state, "crowdsec_stream_poller_deferred", None)
        if deferred is not None:
            app.state.crowdsec_stream_poller = deferred
            app.state.crowdsec_stream_poller_deferred = None
            logger.info("crowdsec_stream_poller_restored")

        stage = "channels"
        backend = runtime.get_channels_backend(app)
        if backend is not None:
            try:
                await backend.recover()
            except Exception as exc:
                # The backend owns listener retries independently of DB startup.
                logger.warning("channels_backend_recover_failed", error=str(exc))

        stage = "scheduler"
        runtime.check_geoip_files(app, settings.geoip)
        await start_scheduler(app)
        if settings.logparser.enabled:
            stage = "ingestion"
            await start_ingestion(app)
        if settings.error_logs_enabled:
            stage = "error ingestion"
            await _start_error_ingestion_contained(app)
    except asyncio.CancelledError:
        logger.info("db_recovery_cancelled", stage=stage)
        await _unwind_database_recovery(app)
        raise
    except Exception as exc:
        logger.exception("db_recovery_failed", stage=stage, error=str(exc))
        advisory = DATABASE_RECOVERY_FAILED
        if stage != "migration":
            failed_step = f"{stage} startup" if stage in {"scheduler", "ingestion"} else stage
            advisory = Advisory(
                id=advisory.id,
                severity=advisory.severity,
                summary=f"Database recovery stopped because {failed_step} failed.",
                detail=(
                    "Automatic recovery has stopped. Check the app log for the "
                    "startup error and fix the reported problem. Restart the "
                    "container to retry."
                ),
            )
        registry.clear(DATABASE_UNAVAILABLE.id)
        registry.set(advisory)
        await _unwind_database_recovery(app)
        return

    app.state.db_available = True
    app.state.db_degraded_since = None
    registry.clear(DATABASE_UNAVAILABLE.id)
    logger.info("db_recovered", degraded_seconds=degraded_seconds())


@asynccontextmanager
async def db_recovery_lifespan(app: Litestar) -> AsyncGenerator[None]:
    """Recover full-mode degraded startup, cancelling before service teardown."""
    settings = _resolve_settings(app)
    task: asyncio.Task[None] | None = None
    if not settings.is_agent and not runtime.is_db_available(app, default=True):
        task = asyncio.create_task(_recover_database(app), name="db-recovery")
        app.state.db_recovery_task = task
    try:
        yield
    finally:
        if task is not None:
            if not task.done():
                task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


# Entered in order by Litestar's lifespan AsyncExitStack; exited in reverse.
# heartbeat_lifespan must come before database_lifespan: an agent blocks in
# wait_for_schema there, and it has to keep writing heartbeats meanwhile or
# the head shows it as missing instead of waiting. heartbeat_shutdown_lifespan
# must stay last so it exits first: the writer stops before ingestion and the
# scheduler, which keeps the overlap with a replacement process short.
# db_recovery_lifespan must come after error_ingestion_lifespan, so it exits
# first and a late recovery cannot start error ingestion after its stop.
# error_ingestion_lifespan must directly follow ingestion_lifespan: its exit
# only starts the error stop, and ingestion_lifespan's exit awaits it after
# the access stop. The two drains run side by side, so a stalled error log
# never eats into the access drain's share of the kill timeout, and both are
# done before the scheduler and the database engine close.
LIFESPAN = [
    core_state_lifespan,
    geoip_lifespan,
    crowdsec_lifespan,
    oidc_lifespan,
    heartbeat_lifespan,
    database_lifespan,
    scheduler_lifespan,
    ingestion_lifespan,
    error_ingestion_lifespan,
    db_recovery_lifespan,
    heartbeat_shutdown_lifespan,
]


class LifecyclePlugin(InitPlugin):
    """Registers :data:`LIFESPAN` after every plugin listed before it.

    Must be the last entry in ``create_plugins()`` so the app's managers
    nest inside the plugin-owned ones (channels, database engine).
    """

    def __init__(self, channels_backend: DegradedTolerantAsyncPgBackend | None = None) -> None:
        self._channels_backend = channels_backend

    def on_app_init(self, app_config: AppConfig) -> AppConfig:
        app_config.lifespan.extend(LIFESPAN)
        if self._channels_backend is not None:
            app_config.state.channels_backend = self._channels_backend
        return app_config

"""Typed access to the runtime services stored on ``app.state``.

Lifecycle startup (server/lifecycle.py) populates these attributes; every
one of them is optional by design because the app deliberately serves in
degraded mode when the database, the GeoLite2 database, or the CrowdSec
integration is unavailable. These accessors centralize that optionality
instead of scattering ``getattr(app.state, ..., None)`` defaults across
handlers.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from geometrikks.lib.advisories import AdvisoryRegistry
from geometrikks.server.scheduler_tracking import JobRunTracker

if TYPE_CHECKING:
    from datetime import datetime

    from apscheduler.schedulers.asyncio import AsyncIOScheduler
    from litestar import Litestar

    from geometrikks.config.settings import GeoIPSettings
    from geometrikks.domain.instances.heartbeat import HeartbeatWriter
    from geometrikks.domain.instances.monitor import InstanceMonitor
    from geometrikks.server.api_key_store import ApiKeyStore
    from geometrikks.server.plugins import DegradedTolerantAsyncPgBackend
    from geometrikks.services.crowdsec import CrowdSecService
    from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller
    from geometrikks.services.geoip.self_location import SelfLocation
    from geometrikks.services.ingestion import LogIngestionService
    from geometrikks.services.ingestion.error_service import ErrorLogIngestionService
    from geometrikks.services.oidc import OidcClient
    from geometrikks.services.release_check import ReleaseChecker


def get_ingestion_service(app: Litestar) -> LogIngestionService | None:
    """None when ingestion never started (DB- or geo-degraded mode)."""
    return getattr(app.state, "ingestion_service", None)


def get_error_ingestion_service(app: Litestar) -> ErrorLogIngestionService | None:
    """None when no error log paths are set, the DB is down, or the start failed."""
    return getattr(app.state, "error_ingestion_service", None)


def is_error_ingestion_failed(app: Litestar) -> bool:
    """Whether the last start of error ingestion raised. The next start clears it."""
    return bool(getattr(app.state, "error_ingestion_failed", False))


def error_ingestion_fallback_reason(app: Litestar) -> Literal["failed", "paused"]:
    """Reason for configured error log sources while no ErrorLogIngestionService is attached."""
    return "failed" if is_db_available(app) and is_error_ingestion_failed(app) else "paused"


def is_ingestion_starting(app: Litestar) -> bool:
    """Whether startup has yet to reach the point where it starts ingestion.

    The first heartbeat goes out before then, and an agent can wait minutes
    there for the head's migration.
    """
    return bool(getattr(app.state, "ingestion_starting", False))


def get_release_checker(app: Litestar) -> ReleaseChecker | None:
    """None when the release check is off or the scheduler never registered it."""
    return getattr(app.state, "release_checker", None)


def get_advisories(app: Litestar) -> AdvisoryRegistry:
    """The app's open advisories, created on first access."""
    registry: AdvisoryRegistry | None = getattr(app.state, "advisories", None)
    if registry is None:
        registry = AdvisoryRegistry()
        app.state.advisories = registry
    return registry


def get_instance_monitor(app: Litestar) -> InstanceMonitor:
    """The head's agent-state monitor, created on first access."""
    monitor: InstanceMonitor | None = getattr(app.state, "instance_monitor", None)
    if monitor is None:
        from geometrikks.domain.instances.monitor import InstanceMonitor

        monitor = InstanceMonitor()
        app.state.instance_monitor = monitor
    return monitor


def get_crowdsec_service(app: Litestar) -> CrowdSecService | None:
    """None when the integration is not enabled (no LAPI URL/bouncer key)."""
    return getattr(app.state, "crowdsec_service", None)


def get_crowdsec_poller(app: Litestar) -> CrowdSecStreamPoller | None:
    """None when CrowdSec is disabled or the app is DB-degraded or scheduler-disabled."""
    return getattr(app.state, "crowdsec_stream_poller", None)


def get_oidc_client(app: Litestar) -> OidcClient | None:
    """None unless OIDC_* is configured; create_app builds the client."""
    return getattr(app.state, "oidc_client", None)


def get_scheduler(app: Litestar) -> AsyncIOScheduler | None:
    """None when startup never reached the scheduler (DB-degraded mode)."""
    return getattr(app.state, "scheduler", None)


def get_scheduler_tracker(app: Litestar) -> JobRunTracker:
    """The job-run tracker; an empty tracker when startup never set one."""
    tracker: JobRunTracker | None = getattr(app.state, "scheduler_tracker", None)
    return tracker if tracker is not None else JobRunTracker()


def get_started_at(app: Litestar) -> datetime | None:
    """Process start time; None before lifespan startup has run."""
    return getattr(app.state, "started_at", None)


def get_heartbeat_writer(app: Litestar) -> HeartbeatWriter | None:
    """None before the heartbeat lifespan has started the writer."""
    return getattr(app.state, "heartbeat_writer", None)


def get_self_location(app: Litestar) -> SelfLocation | None:
    """This server's resolved location; None before startup or when undetectable."""
    return getattr(app.state, "self_location", None)


def check_geoip_files(app: Litestar, geoip: GeoIPSettings) -> None:
    """Recheck mounted files after a schema wait, database recovery or refresh."""
    from geometrikks.lib.geoip import ASN_DATABASE_TYPE, CITY_DATABASE_TYPE
    from geometrikks.lib.utils import geoip_info

    app.state.geoip_available = geoip_info(geoip.db_path, CITY_DATABASE_TYPE, geoip.provider).available
    app.state.asn_available = geoip_info(geoip.asn_db_path, ASN_DATABASE_TYPE, geoip.provider).available


def is_geoip_available(app: Litestar, *, default: bool = False) -> bool:
    """Whether a usable GeoLite2 database is loaded.

    ``default`` is returned before lifespan startup has recorded the real value:
    the health endpoint passes True (don't report degraded during boot),
    settings introspection passes False (don't claim a database exists).
    """
    for service in (get_ingestion_service(app), get_error_ingestion_service(app)):
        if service is not None and getattr(service, "city_loaded", False) is True:
            return True
    return bool(getattr(app.state, "geoip_available", default))


def is_asn_available(app: Litestar, *, default: bool = False) -> bool:
    """Whether new records get ASN data.

    A running ingestion service answers from the reader it has open. Without
    one, this is whether the file was usable at startup or the last refresh.
    ASN is optional enrichment; False never means degraded, only that rows
    ingest without ASN columns. ``default`` mirrors is_geoip_available.
    """
    for service in (get_ingestion_service(app), get_error_ingestion_service(app)):
        if service is not None and service.is_running:
            return service.asn_loaded
    return bool(getattr(app.state, "asn_available", default))


def is_db_available(app: Litestar, *, default: bool = True) -> bool:
    """Whether database-bound services were wired during startup."""
    return bool(getattr(app.state, "db_available", default))


def is_session_store_ready(app: Litestar, *, default: bool = True) -> bool:
    """Whether startup has migrated and set up the database, so session reads and writes can run.

    A recovery that brings the database up but fails to start the scheduler
    or ingestion leaves this True and ``db_available`` False.
    """
    return bool(getattr(app.state, "session_store_ready", default))


def get_api_key_store(app: Litestar) -> ApiKeyStore | None:
    """None until install_api_key_store has run."""
    return getattr(app.state, "api_key_store", None)


def get_channels_backend(app: Litestar) -> DegradedTolerantAsyncPgBackend | None:
    """The live-events backend; None on hand-built test apps."""
    return getattr(app.state, "channels_backend", None)

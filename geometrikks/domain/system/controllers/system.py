"""System administration API: settings overview and scheduler control.

All /api routes are session-authenticated by middleware; the single admin
is the only user, so no extra guards are needed here.
"""

from __future__ import annotations

import platform
from datetime import UTC, datetime
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as dist_version
from ipaddress import ip_address, ip_network
from typing import TYPE_CHECKING, Annotated

from litestar import Controller, Litestar, Request, get, post
from litestar.di import NamedDependency
from litestar.exceptions import NotFoundException
from litestar.params import PathParameter, SkipValidation
from litestar.status_codes import HTTP_202_ACCEPTED
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from geometrikks.config.introspection import (
    ComputedField,
    SystemSettingsResponse,
    build_settings_overview,
)
from geometrikks.config.settings import Settings
from geometrikks.domain.abuseipdb.blacklist import blacklist_about
from geometrikks.domain.abuseipdb.repositories import AbuseIpdbBlacklistRepository
from geometrikks.domain.abuseipdb.schemas import AbuseIpdbBlacklistAboutView
from geometrikks.domain.analytics.asn_classification import (
    DATASET_LICENSE,
    DATASET_NAME,
    DATASET_URL,
    hosting_asn_count,
    hosting_asn_entries,
)
from geometrikks.domain.drop.schemas import DropListsAboutView, build_drop_lists_about
from geometrikks.domain.drop.snapshot import ensure_drop_snapshot
from geometrikks.domain.system import changelog, commit
from geometrikks.domain.system.database_info import database_stats, database_versions
from geometrikks.domain.system.schemas import (
    AboutAppView,
    AboutLinksView,
    AboutResponse,
    AsnClassificationListResponse,
    AsnClassificationView,
    ClientIpResponse,
    DatabaseInfoResponse,
    HostingAsnEntryView,
    LatestReleaseView,
    ReleaseCheckResponse,
    RuntimeVersionsView,
    SchedulerJobsResponse,
    SchedulerJobView,
)
from geometrikks.lib.client_ip import resolve_client_ip
from geometrikks.lib.geoip import ASN_DATABASE_TYPE, CITY_DATABASE_TYPE
from geometrikks.lib.utils import geoip_info
from geometrikks.lib.validation import canonical_ip
from geometrikks.lib.versioning import display_version
from geometrikks.server import runtime
from geometrikks.server.logging import get_logger
from geometrikks.server.scheduler_tracking import JobRunTracker
from geometrikks.services.release_check import release_check_enabled

if TYPE_CHECKING:
    from apscheduler.job import Job

logger = get_logger(__name__)


REPO_URL = "https://github.com/GilbN/geometrikks"


def _normalized_ip(value: str | None) -> str | None:
    # Postgres INET rejects IPv6 zone IDs, so a scoped peer would break the logs query.
    if value is None or "%" in value:
        return None
    return canonical_ip(value)


def _dist_version(name: str) -> str | None:
    try:
        return dist_version(name)
    except PackageNotFoundError:
        return None


async def _drop_lists_about(engine: AsyncEngine, *, enabled: bool) -> DropListsAboutView | None:
    """DROP state for About; None when disabled or the database cannot answer."""
    if not enabled:
        return None
    try:
        async with AsyncSession(engine) as session:
            drop_snapshot = await ensure_drop_snapshot(session, enabled=True)
    except Exception:
        # About must render in DB-degraded mode
        logger.warning("drop_lists_about_unavailable", exc_info=True)
        return None
    return build_drop_lists_about(drop_snapshot, enabled=True)


async def _abuseipdb_blacklist_about(engine: AsyncEngine, settings: Settings) -> AbuseIpdbBlacklistAboutView | None:
    """AbuseIPDB blacklist state for About; None when disabled or the database cannot answer."""
    if not settings.abuseipdb.blacklist_enabled:
        return None
    try:
        async with AsyncSession(engine) as session:
            repository = AbuseIpdbBlacklistRepository(session=session, wrap_exceptions=False)
            return await blacklist_about(repository, file_path=settings.abuseipdb.blacklist_file, now=datetime.now(UTC))
    except Exception:
        logger.warning("abuseipdb_blacklist_about_unavailable", exc_info=True)
        return None


def _job_view(job: Job, tracker: JobRunTracker) -> SchedulerJobView:
    info = tracker.get(job.id)
    return SchedulerJobView(
        id=job.id,
        name=job.name,
        trigger=str(job.trigger),
        next_run_time=job.next_run_time,
        running=info.running,
        last_run_time=info.last_start,
        last_duration_seconds=info.last_duration_seconds,
        last_status=info.last_status,
        last_error=info.last_error,
    )


def _computed_settings_overlay(
    settings: Settings, app: Litestar
) -> dict[tuple[str, str], ComputedField]:
    """Runtime-resolved values the raw config does not expose."""
    overlay: dict[tuple[str, str], ComputedField] = {}

    self_location = runtime.get_self_location(app)
    if self_location is not None and self_location.source == "external_ip":
        overlay[("map", "server_latitude")] = ComputedField(self_location.latitude, "external_ip")
        overlay[("map", "server_longitude")] = ComputedField(self_location.longitude, "external_ip")

    if settings.geoip.source is None:
        overlay[("geoip", "source")] = ComputedField(settings.geoip.effective_source, "runtime")
    overlay[("geoip", "available")] = ComputedField(
        runtime.is_geoip_available(app),
        "runtime",
        "Whether a usable GeoIP database is loaded",
    )
    overlay[("geoip", "asn_available")] = ComputedField(
        runtime.is_asn_available(app),
        "runtime",
        "Whether a usable GeoIP ASN database is loaded",
    )

    overlay[("crowdsec", "enabled")] = ComputedField(settings.crowdsec.enabled, "runtime")
    overlay[("crowdsec", "write_enabled")] = ComputedField(
        settings.crowdsec.write_enabled, "runtime"
    )
    return overlay


class SystemController(Controller):
    """Settings overview and scheduler administration."""

    path = "/system"
    tags = ["System"]

    @get(
        "/settings",
        summary="Get every setting with its environment variable",
        description=(
            "Returns the whole configuration in sections, with each setting's value, default, description "
            "and environment variable. A secret that is set shows as `******` and one that is not shows as "
            "null. Some rows add a value worked out at runtime, such as the auto-detected server location."
        ),
    )
    async def get_system_settings(
        self, request: Request, settings: NamedDependency[SkipValidation[Settings]]
    ) -> SystemSettingsResponse:
        """Full settings tree with descriptions; secrets structurally redacted.

        Overlays runtime-resolved values (auto-detected server location, GeoIP
        availability, CrowdSec effective status) that the raw config omits.
        """
        overlay = _computed_settings_overlay(settings, request.app)
        return build_settings_overview(settings, computed=overlay)

    @get(
        "/about",
        summary="Get version, runtime and database details",
        description=(
            "Returns the app version and image, the Python and library versions, the PostgreSQL, TimescaleDB "
            "and PostGIS versions, the schema migration, and the state of the GeoIP databases, the DROP "
            "lists and the AbuseIPDB blacklist. When the database is unreachable, every database field is null "
            "except `migrationHead`, the newest migration this build ships."
        ),
    )
    async def get_about(
        self,
        request: Request,
        settings: NamedDependency[SkipValidation[Settings]],
        db_engine: NamedDependency[SkipValidation[AsyncEngine]],
    ) -> AboutResponse:
        """App, runtime, database, and GeoIP metadata for the About page."""
        s = settings
        database = await database_versions(db_engine)
        return AboutResponse(
            app=AboutAppView(
                name=s.name,
                version=s.version,
                environment=s.environment,
                container=s.runtime == "container",
                image_tag=s.image_tag if s.runtime == "container" else None,
                started_at=runtime.get_started_at(request.app),
                changelog_digest=changelog.read_changelog().digest,
                commit=commit.resolve_commit(),
            ),
            runtime=RuntimeVersionsView(
                python_version=platform.python_version(),
                litestar_version=_dist_version("litestar"),
                apscheduler_version=_dist_version("apscheduler"),
            ),
            database=database,
            geoip=geoip_info(s.geoip.db_path, CITY_DATABASE_TYPE, s.geoip.provider),
            geoip_provider=s.geoip.provider,
            geoip_source=s.geoip.effective_source,
            links=AboutLinksView(repository=REPO_URL, issues=f"{REPO_URL}/issues"),
            geoip_asn=geoip_info(s.geoip.asn_db_path, ASN_DATABASE_TYPE, s.geoip.provider),
            asn_classification=AsnClassificationView(
                dataset=DATASET_NAME,
                entries=hosting_asn_count(),
                license=DATASET_LICENSE,
                source_url=DATASET_URL,
            ),
            drop_enabled=s.drop.enabled,
            drop_lists=await _drop_lists_about(db_engine, enabled=s.drop.enabled),
            # A second connect to a database that just failed can wait out the full connect timeout again.
            abuseipdb_blacklist=(
                await _abuseipdb_blacklist_about(db_engine, s) if database.postgres_version is not None else None
            ),
        )

    @get(
        "/asn-classification",
        summary="List the ASNs that count as hosting providers",
        description=(
            "Returns the bundled list that puts an ASN in the hosting category on the ASN views, with its "
            "source and license. The whole list comes in one response."
        ),
    )
    async def get_asn_classification(self) -> AsnClassificationListResponse:
        """The vendored hosting-ASN list behind the category badges.

        Around 700 entries, so it ships whole and the About page filters
        client-side.
        """
        return AsnClassificationListResponse(
            dataset=DATASET_NAME,
            source_url=DATASET_URL,
            license=DATASET_LICENSE,
            entries=[
                HostingAsnEntryView(asn=asn, entity=entity)
                for asn, entity in hosting_asn_entries()
            ],
        )

    @get(
        "/changelog",
        summary="List the releases in the changelog",
        description=(
            "Returns every release in the bundled CHANGELOG.md, newest first, with its sections and entries. "
            "Entry text keeps its inline markdown. The list is empty when the install has no changelog."
        ),
    )
    async def get_changelog(self) -> changelog.ChangelogResponse:
        """Every release in CHANGELOG.md, newest first, for the Changelog page."""
        return changelog.ChangelogResponse(releases=changelog.read_changelog().releases)

    @get(
        "/release-check",
        summary="Get the newest release above the running version",
        description=(
            "Reports the last check against GitHub Releases. `status` is `off` with APP_UPDATE_CHECK=false, "
            "with SCHEDULER_ENABLED=false, on agents and on local builds. This endpoint never calls GitHub "
            "itself."
        ),
    )
    async def get_release_check(
        self, request: Request, settings: NamedDependency[SkipValidation[Settings]]
    ) -> ReleaseCheckResponse:
        """The newest GitHub release above the running version, once one is known."""
        if not release_check_enabled(settings):
            return ReleaseCheckResponse(status="off", latest=None, checked_at=None)
        release_checker = runtime.get_release_checker(request.app)
        if release_checker is None or release_checker.checked_at is None:
            return ReleaseCheckResponse(status="pending", latest=None, checked_at=None)
        github_release = release_checker.latest
        return ReleaseCheckResponse(
            status="checked",
            latest=None
            if github_release is None
            else LatestReleaseView(
                version=str(github_release.version),
                display_version=display_version(str(github_release.version)),
                url=github_release.url,
                published_at=github_release.published_at,
                newer_release_count=release_checker.newer_release_count,
                newer_release_count_exact=release_checker.newer_release_count_exact,
            ),
            checked_at=release_checker.checked_at,
        )

    @get(
        "/client-ip",
        summary="Get the caller's IP address",
        description=(
            "Returns the address this server sees for the request, so a client can filter out its own "
            "traffic. Behind a reverse proxy, it is the real address only when the proxy is in "
            "APP_TRUSTED_PROXIES. `behindUntrustedProxy` is true when it is not."
        ),
        response_headers={"Cache-Control": "no-store"},
    )
    async def get_client_ip(
        self, request: Request, settings: NamedDependency[SkipValidation[Settings]]
    ) -> ClientIpResponse:
        trusted_networks = [ip_network(entry, strict=False) for entry in settings.trusted_proxies]
        peer = request.client.host if request.client else None
        peer_ip = _normalized_ip(peer)

        def trusted(value: str | None) -> bool:
            return value is not None and any(ip_address(value) in net for net in trusted_networks)

        peer_trusted = trusted(peer_ip)
        forwarded = [
            _normalized_ip(entry.strip().strip("[]"))
            for header in request.headers.getall("x-forwarded-for", [])
            for entry in header.split(",")
            if entry.strip()
        ]
        ip = _normalized_ip(resolve_client_ip(request, trusted_networks))
        if forwarded and peer_trusted and ip == peer_ip:
            # Every hop is a trusted proxy, so the leftmost entry is the
            # original client. resolve_client_ip keeps the peer for rate limiting.
            # A malformed entry also lands here, and then the client is unknown.
            ip = forwarded[0] if all(trusted(entry) for entry in forwarded) else None
        # An ASGI server can rewrite the peer from X-Forwarded-For itself. Then
        # the peer is a chain entry with only trusted proxies after it.
        resolved_upstream = ip is not None and ip in forwarded and all(
            trusted(entry) for entry in forwarded[len(forwarded) - forwarded[::-1].index(ip) :]
        )
        untrusted = bool(forwarded) and not peer_trusted and not resolved_upstream
        return ClientIpResponse(ip=ip, behind_untrusted_proxy=untrusted)

    @get(
        "/database",
        summary="Get the database size, retention and table stats",
        description=(
            "Returns the database size, the PostgreSQL and TimescaleDB versions, the retention days, and row "
            "and size estimates for the geo_events, access_logs, access_log_debug and error_logs tables. With the "
            "database unreachable it still answers 200, with `reachable` false and the stats null or empty."
        ),
    )
    async def get_database_info(
        self,
        settings: NamedDependency[SkipValidation[Settings]],
        db_engine: NamedDependency[SkipValidation[AsyncEngine]],
    ) -> DatabaseInfoResponse:
        """Size, versions, retention and hypertable stats for the Status page.

        Renders nulls instead of failing in DB-degraded mode: the plugin's
        db_engine provider hands out the engine without connecting, so
        failures surface at query time inside the try/except blocks.
        """
        s = settings
        versions = await database_versions(db_engine)
        size_bytes, hypertables = await database_stats(db_engine)
        return DatabaseInfoResponse(
            reachable=size_bytes is not None,
            size_bytes=size_bytes,
            postgres_version=versions.postgres_version,
            timescaledb_version=versions.timescaledb_version,
            retention_days=s.analytics.raw_retention_days,
            debug_retention_days=s.analytics.debug_retention_days,
            hypertables=hypertables,
        )

    @get(
        "/scheduler/jobs",
        summary="List the scheduler jobs",
        description=(
            "Returns every scheduled job with its trigger, its next run and the outcome of its last run since "
            "this process started."
        ),
    )
    async def get_scheduler_jobs(
        self, request: Request, settings: NamedDependency[SkipValidation[Settings]]
    ) -> SchedulerJobsResponse:
        """All scheduled jobs with next-run and tracked last-run state."""
        scheduler = runtime.get_scheduler(request.app)
        if scheduler is None:
            return SchedulerJobsResponse(
                scheduler_enabled=False,
                scheduler_running=False,
                jobs=[],
                status="unavailable",
            )
        tracker = runtime.get_scheduler_tracker(request.app)
        return SchedulerJobsResponse(
            scheduler_enabled=settings.scheduler.enabled,
            scheduler_running=scheduler.running,
            jobs=[_job_view(job, tracker) for job in scheduler.get_jobs()],
            status="running" if settings.scheduler.enabled else "disabled",
        )

    @post(
        "/scheduler/jobs/{job_id:str}/run",
        status_code=HTTP_202_ACCEPTED,
        summary="Run a scheduler job now",
        description=(
            "Moves the job's next run to now and answers 202 right away, before the job finishes. A job that "
            "is already running does not start a second time, and an interval job counts its next run from "
            "this one. An unknown job id gets a 404, and so does every id while this process has no "
            "scheduler. Needs a Read/write API key or a browser session."
        ),
    )
    async def run_scheduler_job(
        self,
        request: Request,
        job_id: Annotated[str, PathParameter(description="The job's `id` from the job list, such as `geoip-refresh`.")],
    ) -> SchedulerJobView:
        """Trigger a job ASAP by moving its next_run_time to now.

        The scheduler executes it through its normal machinery, so
        max_instances still prevents overlapping runs and the event tracker
        observes the execution. An interval trigger's cadence restarts from
        the manual run.
        """
        scheduler = runtime.get_scheduler(request.app)
        if scheduler is None or scheduler.get_job(job_id) is None:
            raise NotFoundException(detail=f"Unknown scheduler job: {job_id}")
        logger.info("scheduler_job_triggered_manually", job_id=job_id)
        scheduler.modify_job(job_id, next_run_time=datetime.now(UTC))
        return _job_view(scheduler.get_job(job_id), runtime.get_scheduler_tracker(request.app))

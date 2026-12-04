"""Request and response shapes for the system domain: About, the scheduler, the database and release checks."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

import msgspec

from geometrikks.domain.abuseipdb.schemas import AbuseIpdbBlacklistAboutView
from geometrikks.domain.drop.schemas import DropListsAboutView
from geometrikks.lib.utils import GeoIPInfoView
from geometrikks.server.scheduler_tracking import JobStatus


class SchedulerJobView(msgspec.Struct, rename="camel"):
    """One scheduled job. The last-run fields cover runs since this process started."""

    id: Annotated[str, msgspec.Meta(description="The job id that the run endpoint takes, such as `geoip-refresh`.")]
    name: str
    trigger: Annotated[str, msgspec.Meta(description="When the job runs, as APScheduler describes its trigger.")]
    next_run_time: Annotated[
        datetime | None, msgspec.Meta(description="Null when no next run is scheduled.")
    ]
    running: Annotated[bool, msgspec.Meta(description="Whether a run is in progress.")]
    last_run_time: Annotated[datetime | None, msgspec.Meta(description="When the last run started.")]
    last_duration_seconds: Annotated[float | None, msgspec.Meta(description="How long the last run took, in seconds.")]
    last_status: Annotated[
        JobStatus | None,
        msgspec.Meta(
            description="`missed` means a run came due but could not start in time, so the scheduler skipped it."
        ),
    ]
    last_error: Annotated[str | None, msgspec.Meta(description="The error of the last run when it failed.")]


SchedulerStatus = Literal["running", "disabled", "unavailable"]


class SchedulerJobsResponse(msgspec.Struct, rename="camel"):
    """The scheduler and its jobs."""

    scheduler_enabled: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "Whether the scheduler is turned on in this process. False with SCHEDULER_ENABLED=false and "
                "whenever the process has no scheduler, such as after a start without the database."
            )
        ),
    ]
    scheduler_running: bool
    jobs: list[SchedulerJobView]
    # "unavailable" means DB-degraded mode never started the scheduler.
    status: Annotated[
        SchedulerStatus,
        msgspec.Meta(
            description=(
                "`disabled` with SCHEDULER_ENABLED=false. `unavailable` when the app started without its "
                "database and has no scheduler."
            )
        ),
    ] = "running"


class AboutAppView(msgspec.Struct, rename="camel"):
    """The running app."""

    name: str
    version: str
    environment: Annotated[
        str, msgspec.Meta(description="APP_ENVIRONMENT, one of `development`, `staging` or `production`.")
    ]
    container: Annotated[bool, msgspec.Meta(description="Whether the app runs from the GeoMetrikks container image.")]
    image_tag: Annotated[str | None, msgspec.Meta(description="The container image tag. Null outside a container.")]
    started_at: Annotated[datetime | None, msgspec.Meta(description="When this process started.")]
    # Changes whenever the shipped changelog does; the UI keys "new since
    # you last looked" on it. None when the install has no changelog.
    changelog_digest: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "A short hash of the bundled CHANGELOG.md that changes whenever the changelog does. "
                "Null when the install has no changelog."
            )
        ),
    ]
    commit: Annotated[str | None, msgspec.Meta(description="The git commit the app was built from, when known.")]


class RuntimeVersionsView(msgspec.Struct, rename="camel"):
    """The Python runtime and the versions of key libraries."""

    python_version: str
    litestar_version: str | None
    apscheduler_version: str | None


class DatabaseVersionsView(msgspec.Struct, rename="camel"):
    """The database server, its extensions and the schema version.

    Everything except `migrationHead` is null when the database is unreachable.
    """

    postgres_version: str | None
    timescaledb_version: str | None
    postgis_version: str | None
    # The alembic revision the database is on versus the one this build
    # ships. They only differ after a degraded start, a rollback, or an
    # agent running behind a newer head.
    migration_revision: Annotated[
        str | None,
        msgspec.Meta(description="The migration the database schema is on. Null before the first migration ran."),
    ]
    migration_name: Annotated[
        str | None, msgspec.Meta(description="The title of that migration, when this build knows it.")
    ]
    migration_head: Annotated[
        str,
        msgspec.Meta(
            description=(
                "The newest migration this build ships. It differs from `migrationRevision` only after a start "
                "without the database, a rollback, or on an agent older than the head."
            )
        ),
    ]


class AboutLinksView(msgspec.Struct, rename="camel"):
    """Links to the GeoMetrikks repository and its issue tracker."""

    repository: str
    issues: str


class AsnClassificationView(msgspec.Struct, rename="camel"):
    """The bundled list of hosting ASNs that sorts ASNs into hosting and other."""

    dataset: str
    entries: Annotated[int, msgspec.Meta(description="How many ASNs the list holds.")]
    license: str
    source_url: str


class HostingAsnEntryView(msgspec.Struct, rename="camel"):
    """One ASN that counts as a hosting provider."""

    asn: int
    entity: Annotated[str, msgspec.Meta(description="The organization behind the ASN, as the list names it.")]


class AsnClassificationListResponse(msgspec.Struct, rename="camel"):
    """The bundled list of hosting ASNs, with its source and license."""

    dataset: str
    source_url: str
    license: str
    entries: list[HostingAsnEntryView]


class AboutResponse(msgspec.Struct, rename="camel"):
    """Version, runtime and database details for the About page.

    `geoip` describes the GeoLite2 City database and `geoipAsn` the ASN database. `dropLists` is null
    with DROP_ENABLED=false, and `abuseipdbBlacklist` with ABUSEIPDB_BLACKLIST_ENABLED=false.
    When the database cannot answer, `abuseipdbBlacklist` is null, and so is `dropLists` until this process has
    loaded it once.
    """

    app: AboutAppView
    runtime: RuntimeVersionsView
    database: DatabaseVersionsView
    geoip: GeoIPInfoView
    links: AboutLinksView
    # asn_enabled distinguishes a disabled feature from a missing database.
    geoip_asn: GeoIPInfoView | None = None
    geoip_asn_enabled: Annotated[
        bool,
        msgspec.Meta(description="Whether ASN lookups are on. With it false, `geoipAsn` may still describe a file."),
    ] = False
    asn_classification: AsnClassificationView | None = None
    # None when DROP_ENABLED is off.
    drop_lists: DropListsAboutView | None = None
    abuseipdb_blacklist: AbuseIpdbBlacklistAboutView | None = None


ReleaseCheckStatus = Literal["off", "pending", "checked"]


class ClientIpResponse(msgspec.Struct, rename="camel"):
    """The address this server sees for the caller."""

    ip: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The caller's address, read from X-Forwarded-For when the request came through a proxy in "
                "APP_TRUSTED_PROXIES. Null when the connection has no usable address."
            )
        ),
    ]
    behind_untrusted_proxy: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "True when the request carried an X-Forwarded-For header that was not used, so `ip` is most "
                "likely the reverse proxy's address. Add the proxy to APP_TRUSTED_PROXIES to fix it."
            )
        ),
    ]


class LatestReleaseView(msgspec.Struct, rename="camel"):
    """The newest GitHub release above the running version."""

    version: str
    display_version: Annotated[str, msgspec.Meta(description="The version in tag style, such as `v0.22.0-dev.4`.")]
    url: Annotated[str, msgspec.Meta(description="The release page on GitHub.")]
    published_at: datetime
    # Releases above the running version, this one included.
    newer_release_count: Annotated[
        int, msgspec.Meta(description="How many releases are newer than the running version, this one included.")
    ]
    # False when the release check stopped paging before reaching the running version.
    newer_release_count_exact: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "False when the check stopped paging before it reached the running version, so the count is a minimum."
            )
        ),
    ]


class ReleaseCheckResponse(msgspec.Struct, rename="camel"):
    """The result of the last check for a newer release. `latest` is null when none is newer."""

    # "off": this process never checks. "pending": no successful check yet.
    status: Annotated[
        ReleaseCheckStatus,
        msgspec.Meta(
            description="`off` when this process never checks, `pending` until a check succeeds, then `checked`."
        ),
    ]
    # Only a release newer than the running version, else None.
    latest: LatestReleaseView | None
    checked_at: Annotated[datetime | None, msgspec.Meta(description="When the last successful check ran.")]


class HypertableStatsView(msgspec.Struct, rename="camel"):
    """Size and row estimates for one of the large time series tables."""

    name: Annotated[str, msgspec.Meta(description="`geo_events`, `access_logs` or `access_log_debug`.")]
    approx_rows: Annotated[int | None, msgspec.Meta(description="TimescaleDB's estimate of the row count.")]
    total_bytes: Annotated[
        int | None,
        msgspec.Meta(description="The table's size on disk, indexes included, in bytes."),
    ]
    # Compression stats; nulls until the compression policy has compressed
    # at least one chunk.
    before_compression_bytes: Annotated[
        int | None,
        msgspec.Meta(
            description="Bytes the compressed chunks took before compression. Null until a chunk is compressed."
        ),
    ]
    after_compression_bytes: Annotated[
        int | None,
        msgspec.Meta(description="Bytes the compressed chunks take now. Null until a chunk is compressed."),
    ]


class DatabaseInfoResponse(msgspec.Struct, rename="camel"):
    """Database size, versions, retention and table stats for the Status page."""

    reachable: bool
    size_bytes: Annotated[int | None, msgspec.Meta(description="The whole database on disk, in bytes.")]
    postgres_version: str | None
    timescaledb_version: str | None
    retention_days: Annotated[int, msgspec.Meta(description="Days to keep raw geo events and access log lines.")]
    debug_retention_days: Annotated[int, msgspec.Meta(description="Days to keep the access log debug lines.")]
    hypertables: Annotated[
        list[HypertableStatsView], msgspec.Meta(description="Empty when the database is unreachable.")
    ]

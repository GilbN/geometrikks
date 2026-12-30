"""Request and response shapes for the system domain: health, settings, logs, ingestion stats, About, the scheduler, the database and release checks."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

import msgspec

from geometrikks.domain.abuseipdb.schemas import AbuseIpdbBlacklistAboutView
from geometrikks.domain.drop.schemas import DropListsAboutView
from geometrikks.lib.advisories import Advisory
from geometrikks.lib.geoip import Provider, Source
from geometrikks.lib.utils import GeoIPInfoView
from geometrikks.server.scheduler_tracking import JobStatus
from geometrikks.services.geoip.self_location import SelfLocationSource
from geometrikks.services.logfiles import LogFileKind, LogTailRecord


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

    `geoip` describes the GeoIP City database and `geoipAsn` the ASN database. `dropLists` is null
    with DROP_ENABLED=false, and `abuseipdbBlacklist` with ABUSEIPDB_BLACKLIST_ENABLED=false.
    When the database cannot answer, `abuseipdbBlacklist` is null, and so is `dropLists` until this process has
    loaded it once.
    """

    app: AboutAppView
    runtime: RuntimeVersionsView
    database: DatabaseVersionsView
    geoip: GeoIPInfoView
    geoip_asn: GeoIPInfoView
    links: AboutLinksView
    geoip_provider: Annotated[Provider, msgspec.Meta(description="Provider of both GeoIP databases.")] = "maxmind"
    geoip_source: Annotated[Source | None, msgspec.Meta(description="How this instance obtains GeoIP databases.")] = None
    asn_classification: AsnClassificationView | None = None
    drop_enabled: Annotated[
        bool, msgspec.Meta(description="Whether DROP is enabled, even when the database cannot return list metadata.")
    ] = False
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

    name: Annotated[str, msgspec.Meta(description="`geo_events`, `access_logs`, `access_log_debug` or `error_logs`.")]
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
    retention_days: Annotated[int, msgspec.Meta(description="Days to keep raw geo events, access log lines and error log lines.")]
    debug_retention_days: Annotated[int, msgspec.Meta(description="Days to keep the access log debug lines.")]
    hypertables: Annotated[
        list[HypertableStatsView], msgspec.Meta(description="Empty when the database is unreachable.")
    ]


# The settings views are a whitelist: only the fields listed in them reach
# the frontend, so add new fields consciously.
class LogparserSettingsView(msgspec.Struct, rename="camel"):
    """The log ingestion settings."""

    log_paths: Annotated[
        list[str],
        msgspec.Meta(description="The access log files this server tails, from LOGPARSER_LOG_PATHS."),
    ]
    send_logs: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "Whether ingestion parses each line in full and stores an access log row with its HTTP fields. "
                "When false, GeoMetrikks still stores geo events but no access log rows."
            )
        ),
    ]
    store_debug_lines: Annotated[
        bool,
        msgspec.Meta(description="Whether every raw line goes to the debug table. When false, only malformed ones do."),
    ]


class AnalyticsSettingsView(msgspec.Struct, rename="camel"):
    """How many days the database keeps each kind of data, and when it compresses it."""

    raw_retention_days: Annotated[int, msgspec.Meta(description="Days to keep raw geo events, access log lines and error log lines.")]
    debug_retention_days: Annotated[int, msgspec.Meta(description="Days to keep the access log debug lines.")]
    hourly_retention_days: Annotated[
        int,
        msgspec.Meta(description="Days to keep the hourly aggregates. GeoMetrikks keeps the daily aggregates forever."),
    ]
    compression_after_days: Annotated[
        int, msgspec.Meta(description="The age in days at which TimescaleDB compresses stored data.")
    ]


class DefaultMapView(msgspec.Struct, rename="camel"):
    """Where the map opens, from MAP_DEFAULT_VIEW."""

    latitude: float
    longitude: float
    zoom: Annotated[float, msgspec.Meta(description="The zoom level, from 0 to 22.")]


class MapSettingsView(msgspec.Struct, rename="camel"):
    """The map setup."""

    server_latitude: Annotated[
        float | None, msgspec.Meta(description="Where this server sits, in decimal degrees. Null when unknown.")
    ]
    server_longitude: Annotated[
        float | None, msgspec.Meta(description="Where this server sits, in decimal degrees. Null when unknown.")
    ]
    server_location_source: Annotated[
        SelfLocationSource | None,
        msgspec.Meta(
            description=(
                "`configured` when MAP_SERVER_LATITUDE and MAP_SERVER_LONGITUDE set the location, `external_ip` "
                "when GeoMetrikks looked up its own public IP."
            )
        ),
    ]
    carto_api_key: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The CARTO basemap key from MAP_CARTO_API_KEY, or null. It is no secret, since the browser sends "
                "it with every map tile request."
            )
        ),
    ]
    esri_api_key: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The Esri imagery key from MAP_ESRI_API_KEY, or null. Null turns the map's Satellite view off. It "
                "is no secret, since the browser sends it with every satellite tile request."
            )
        ),
    ]
    default_view: Annotated[
        DefaultMapView | None,
        msgspec.Meta(description="Null means the map opens on the server locations, or on the whole world."),
    ]


class RuntimeSettingsView(msgspec.Struct, rename="camel"):
    """Where the app runs."""

    container: Annotated[bool, msgspec.Meta(description="Whether the app runs from the GeoMetrikks container image.")]
    image_tag: Annotated[str | None, msgspec.Meta(description="The container image tag. Null outside a container.")]


class SafeSettingsResponse(msgspec.Struct, rename="camel"):
    """The settings the web app reads to set itself up. No credentials appear here."""

    name: str
    version: str
    environment: Annotated[
        str, msgspec.Meta(description="APP_ENVIRONMENT, one of `development`, `staging` or `production`.")
    ]
    runtime: RuntimeSettingsView
    logparser: LogparserSettingsView
    analytics: AnalyticsSettingsView
    map: MapSettingsView


class LogFileView(msgspec.Struct, rename="camel"):
    """A log file on this server."""

    name: Annotated[
        str,
        msgspec.Meta(
            description=(
                "The file name the download endpoint takes. A second access log with the same file name "
                "gets a `.2` suffix, a third `.3`."
            )
        ),
    ]
    kind: Annotated[
        LogFileKind,
        msgspec.Meta(description="`app` for geometrikks.log, `login` for login.log, `access` for a tailed access log."),
    ]
    size_bytes: Annotated[int, msgspec.Meta(description="The file size in bytes. Zero when the file is missing.")]
    modified_at: Annotated[datetime | None, msgspec.Meta(description="Null when the file is missing.")]
    available: Annotated[
        bool,
        msgspec.Meta(
            description="Whether the file exists and is readable. The download endpoint serves only available files."
        ),
    ]
    path: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The access log's path as configured in LOGPARSER_LOG_PATHS. Null for geometrikks.log, "
                "login.log and their archives."
            )
        ),
    ] = None


class LogFilesResponse(msgspec.Struct, rename="camel"):
    """The log files on this server."""

    files: list[LogFileView]


class LogTailResponse(msgspec.Struct, rename="camel"):
    """The newest records of one log, oldest first."""

    # LogTailRecord is a TypedDict: app-log records keep their extra
    # structlog context keys on the wire; the schema documents the stable ones.
    records: list[LogTailRecord]


class LogRotateResponse(msgspec.Struct, rename="camel"):
    """The log files that rotated."""

    rotated: Annotated[list[str], msgspec.Meta(description="Their file names, such as `geometrikks.log`.")]


# The selector and the server name describe the operator's log setup, so
# they are served on /stats, behind auth, and never on /health.
class LokiSourceStats(msgspec.Struct, rename="camel"):
    """One query from LOKI_QUERIES and how ingestion is reading it."""

    query: Annotated[str, msgspec.Meta(description="The LogQL selector as configured.")]
    label: Annotated[
        str,
        msgspec.Meta(
            description=(
                "`loki:` and the query's position in LOKI_QUERIES, counted from 1. `/health` names an "
                "unavailable source by this label."
            )
        ),
    ]
    server: Annotated[str, msgspec.Meta(description="The server name GeoMetrikks stores this query's lines under.")]
    available: Annotated[
        bool, msgspec.Meta(description="False while GeoMetrikks cannot reach Loki or Loki rejects the query.")
    ]
    reason: Annotated[
        str | None,
        msgspec.Meta(description="`unreachable` or `rejected` while the source is unavailable, otherwise null."),
    ]
    log_format: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The log format in use, such as `traefik-json`, either configured or detected from the lines. "
                "Null while a detected format has not been found yet."
            )
        ),
    ]
    parsed_lines: Annotated[int, msgspec.Meta(description="Lines from this query that parsed.")]


class ErrorSourceStatsView(msgspec.Struct, kw_only=True, rename="camel"):
    """One error log source (file path or Loki query) and how error ingestion is reading it."""

    name: Annotated[str, msgspec.Meta(description="The error log path or Loki LogQL query as configured.")]
    kind: Annotated[str, msgspec.Meta(description="The source type, `file` or `loki`.")] = "file"
    available: Annotated[bool, msgspec.Meta(description="False while GeoMetrikks cannot read this error log.")]
    reason: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "`missing` or `unreadable` while a file cannot be read, `unreachable` or `rejected` while a "
                "Loki query cannot be read, `paused` while error ingestion waits for the database, `failed` "
                "when it failed to start, stopped on its own or failed a GeoIP reload. Null while the source "
                "is available."
            )
        ),
    ]
    lines_read: Annotated[
        int, msgspec.Meta(description="Lines read from this source since error ingestion last started.")
    ]
    skipped_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Raw lines from this source skipped since error ingestion last started: unparsed lines, "
                "orphaned continuation lines, or access-log entries skipped by JSON error formats."
            )
        ),
    ]
    size_bytes: Annotated[
        int | None,
        msgspec.Meta(
            description=(
                "File size in bytes from the latest stat while the source is available. "
                "Null for Loki sources, while unavailable, or before the first stat."
            )
        ),
    ] = None


class IngestionStatsResponse(msgspec.Struct, kw_only=True, rename="camel"):
    """The log ingestion counters of this process.

    Access counters start at zero when the process starts; error counters start at zero when error ingestion
    last started.
    """

    total_parsed_lines: Annotated[int, msgspec.Meta(description="Log lines that parsed, across all sources.")]
    total_skipped_lines: Annotated[int, msgspec.Meta(description="Log lines that did not match the log format.")]
    total_pending_records: Annotated[
        int, msgspec.Meta(description="Parsed records held in memory until the next database write.")
    ]
    total_ignored_lines: Annotated[
        int, msgspec.Meta(description="Log lines GeoMetrikks dropped because the client IP is in LOGPARSER_IGNORE_IPS.")
    ]
    total_processed: Annotated[
        int, msgspec.Meta(description="Parsed records that ingestion has passed to a database write.")
    ]
    is_running: Annotated[
        bool,
        msgspec.Meta(
            description="False when LOGPARSER_ENABLED is false, or when ingestion failed to start or stopped."
        ),
    ]
    loki_sources: list[LokiSourceStats] = msgspec.field(default_factory=list)
    error_sources: Annotated[
        list[ErrorSourceStatsView],
        msgspec.Meta(
            description=(
                "Each configured error log source from LOGPARSER_ERROR_LOG_PATHS and LOKI_ERROR_LOG_QUERIES, "
                "files first then Loki queries. Empty when none are set."
            )
        ),
    ] = msgspec.field(default_factory=list)
    error_ignored_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Since error ingestion last started, error log entries ignored because the client IP is in "
                "LOGPARSER_IGNORE_IPS. A multi-line entry counts once."
            )
        ),
    ]
    error_dropped_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Error log entries lost to failed database writes since error ingestion last started. "
                "A multi-line entry counts once."
            )
        ),
    ]


class UnavailableSourceHealth(msgspec.Struct, rename="camel"):
    """A log source that ingestion cannot read right now."""

    kind: Annotated[str, msgspec.Meta(description="The source type, `file` or `loki`.")]
    label: Annotated[
        str, msgspec.Meta(description="The file path, or an opaque name such as `loki:1` for a Loki query.")
    ]
    reason: Annotated[str | None, msgspec.Meta(description="Why the source is unavailable, when known.")]


class FormatRejectedSourceHealth(msgspec.Struct, rename="camel"):
    """A log source whose log format GeoMetrikks rejected. It stays listed until the next restart."""

    kind: Annotated[str, msgspec.Meta(description="The source type, `file` or `loki`.")]
    label: Annotated[
        str, msgspec.Meta(description="The file path, or an opaque name such as `loki:1` for a Loki query.")
    ]
    reason: Annotated[
        str,
        msgspec.Meta(
            description=(
                "`no-match` when the startup sample fails even the format's relaxed pattern, `geo-only` when "
                "it matches only that pattern."
            )
        ),
    ]
    format: Annotated[str, msgspec.Meta(description="The rejected format, such as `traefik-json`.")]
    detected_format: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "Another format that fully parses a line of the startup sample without raising on "
                "any. Null when none does."
            )
        ),
    ]


class IngestionHealth(msgspec.Struct, rename="camel"):
    """The log ingestion of this process. The counters start at zero when the process starts."""

    running: Annotated[
        bool, msgspec.Meta(description="False when ingestion is turned off, failed to start or has stopped.")
    ]
    parsed_lines: Annotated[int, msgspec.Meta(description="Log lines parsed, across all sources.")]
    pending_records: Annotated[
        int, msgspec.Meta(description="Parsed records held in memory until the next database write.")
    ]
    missing_files: Annotated[
        list[str],
        msgspec.Meta(
            description="The labels of the unavailable sources. `unavailableSources` adds the reason for each."
        ),
    ]
    last_record_at: Annotated[
        str | None,
        msgspec.Meta(description="When ingestion last parsed a record, as ISO 8601 in UTC. Null before the first one."),
    ]
    # Additive: kept alongside `running` for wire compatibility.
    status: Annotated[
        Literal["running", "starting", "degraded", "disabled"],
        msgspec.Meta(
            description=(
                "`disabled` with LOGPARSER_ENABLED=false, `starting` while startup has not reached ingestion "
                "yet, `degraded` when ingestion should run but does not, else `running`."
            )
        ),
    ] = "running"
    publish_dropped: Annotated[
        int, msgspec.Meta(description="Live feed events left out because they were too large to send.")
    ] = 0
    failed_batches: Annotated[
        int,
        msgspec.Meta(
            description="Database writes that failed. GeoMetrikks drops their records and does not retry them."
        ),
    ] = 0
    failed_records: Annotated[int, msgspec.Meta(description="Records lost in the failed writes.")] = 0
    # Additive: richer than missing_files, which keeps the labels for older clients.
    unavailable_sources: list[UnavailableSourceHealth] = []
    format_rejected_sources: Annotated[
        list[FormatRejectedSourceHealth],
        msgspec.Meta(description="The sources whose log format was rejected at startup. Never sets `status`."),
    ] = msgspec.field(default_factory=list)


class DatabaseHealth(msgspec.Struct, rename="camel"):
    """The database connection."""

    reachable: Annotated[bool, msgspec.Meta(description="Whether `SELECT 1` answered within two seconds.")]
    # Additive: False while the app runs DB-degraded (scheduler, ingestion
    # and live feeds paused) even though `reachable` may already be True.
    services_active: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "False while the app runs without its database, with the scheduler, ingestion and live feeds "
                "paused. It can stay false for a while after `reachable` turns true."
            )
        ),
    ] = True


class GeoIPHealth(msgspec.Struct, rename="camel"):
    """The GeoIP databases."""

    available: Annotated[bool, msgspec.Meta(description="Whether a usable GeoIP City database is loaded.")]
    db_build_date: Annotated[
        str | None,
        msgspec.Meta(description="When the provider built the City database file, as ISO 8601. Null without a file."),
    ]
    provider: Annotated[Provider, msgspec.Meta(description="Selected GeoIP provider.")] = "maxmind"
    source: Annotated[Source | None, msgspec.Meta(description="GeoIP source. Older agents may omit this.")] = None
    # Additive: optional ASN edition state; never flips overall status.
    asn_available: Annotated[
        bool, msgspec.Meta(description="Whether a usable GeoIP ASN database is loaded.")
    ] = False
    asn_db_build_date: Annotated[
        str | None,
        msgspec.Meta(description="When the provider built the ASN database file, as ISO 8601. Null without a file."),
    ] = None


class CrowdSecHealth(msgspec.Struct, rename="camel"):
    """The CrowdSec integration."""

    enabled: Annotated[bool, msgspec.Meta(description="Whether the CrowdSec integration is configured.")]
    lapi_reachable: Annotated[
        bool | None,
        msgspec.Meta(
            description=(
                "Whether the last poll reached the CrowdSec LAPI. Null when CrowdSec is off, with "
                "SCHEDULER_ENABLED=false, while the app runs without its database, and before the first poll."
            )
        ),
    ]


class HealthResponse(msgspec.Struct, rename="camel"):
    """How the app and its parts are doing."""

    status: Annotated[
        Literal["healthy", "degraded"],
        msgspec.Meta(
            description=(
                "`healthy` when the database answers, the app runs with it, every log source is readable and "
                "ingestion is running or turned off. GeoIP, CrowdSec and the advisories never change it."
            )
        ),
    ]
    started_at: Annotated[
        str | None, msgspec.Meta(description="When this process started, as ISO 8601 in UTC.")
    ]
    ingestion: IngestionHealth
    database: DatabaseHealth
    geoip: GeoIPHealth
    crowdsec: CrowdSecHealth
    timestamp: Annotated[str, msgspec.Meta(description="When this report was built, as ISO 8601 in UTC.")]
    # Additive: agent-mode reporting (Task 5/6). schema_wait is None in full
    # mode, since only agent startup ever sets app.state.schema_wait_result,
    # and "waiting" in an agent that has not recorded a result yet.
    mode: Annotated[
        Literal["full", "agent"],
        msgspec.Meta(
            description="`agent` for a process that only tails logs, `full` for one that also serves the API."
        ),
    ] = "full"
    schema_wait: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "Agents only. How the wait for the database schema ended, `ready`, `newer` or `timeout`, "
                "and `waiting` until it ends. Null in full mode."
            )
        ),
    ] = None
    # Additive: generic operator advisories; empty when nothing needs
    # attention. Producers append here rather than growing bespoke fields.
    advisories: Annotated[
        list[Advisory],
        msgspec.Meta(description="Problems that need an operator, critical ones first. Empty when nothing does."),
    ] = msgspec.field(default_factory=list)


class ReadinessResponse(msgspec.Struct, rename="camel"):
    """Whether the app is ready for traffic."""

    ready: bool

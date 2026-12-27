"""TimescaleDB setup and configuration.

This module handles all TimescaleDB-specific setup including:
- Extension activation (timescaledb, timescaledb_toolkit)
- Hypertable creation and migration
- Continuous aggregate (CAGG) definitions
- Refresh, retention, and compression policies

CAGG Structure:
- summary_hourly_stats / summary_daily_stats: Access log metrics
- geo_summary_hourly_stats / geo_summary_daily_stats: Geo metrics with HyperLogLog
- location_hourly_stats / location_daily_stats: Location event counts for map
- ip_location_{hourly,daily}_stats: Per-IP counts by location for top IPs
- log_ip_{hourly,daily}_stats: Per-IP access-log counts (top IPs/countries/cities, facets)
- url_{hourly,daily}_stats: Per-host-and-URL access-log counts (top URLs)
- user_agent_{hourly,daily}_stats: Per-user-agent counts (top user agents)
- host_daily_stats / server_daily_stats: Daily host and server rollups for facet dropdowns
- log_source_daily_stats: Daily server/log_format rollups for source facets
- error_log_facets_daily_stats: Daily level/host/server_name/server/upstream/log_format/context rollups for error log facets
- error_log_client_facets_daily_stats: Daily country/city/ASN rollups for error log client facets
"""

from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal

from sqlalchemy import bindparam, text

from geometrikks.lib.cagg_coverage import covered_bucket_ranges
from geometrikks.server.logging import get_logger

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

    from geometrikks.config.settings import AnalyticsSettings

logger = get_logger(__name__)


# =============================================================================
# Server Name Pollution Detection
# =============================================================================

# Docker's default container hostname is the short container ID, and it
# becomes the server name when LOGPARSER_SERVER_NAME is unset; 12 lowercase
# hex chars is that exact shape.
CONTAINER_ID_RE = re.compile(r"^[0-9a-f]{12}$")
CONTAINER_ID_THRESHOLD = 10
DISTINCT_SERVER_CEILING = 50
# +1: fetching one past the ceiling proves it was exceeded without an
# unbounded DISTINCT over the hypertable.
_POLLUTION_PROBE_LIMIT = DISTINCT_SERVER_CEILING + 1


@dataclass(frozen=True)
class ServerNamePollution:
    distinct_count: int
    container_id_count: int

    @property
    def probe_capped(self) -> bool:
        """distinct_count is a floor, not a total: the probe hit its LIMIT."""
        return self.distinct_count >= _POLLUTION_PROBE_LIMIT

    @property
    def distinct_label(self) -> str:
        """Renders a capped count as `50+` so messages do not understate."""
        if self.probe_capped:
            return f"{DISTINCT_SERVER_CEILING}+"
        return str(self.distinct_count)

    @property
    def reason(self) -> Literal["container-ids", "server-count"] | None:
        """Which threshold tripped; callers word their message from this."""
        if self.container_id_count >= CONTAINER_ID_THRESHOLD:
            return "container-ids"
        if self.distinct_count > DISTINCT_SERVER_CEILING:
            return "server-count"
        return None

    @property
    def polluted(self) -> bool:
        return self.reason is not None


def classify_server_names(server_names: list[str]) -> ServerNamePollution:
    """Pure classification so the heuristics are unit-testable without a DB."""
    return ServerNamePollution(
        distinct_count=len(server_names),
        container_id_count=sum(1 for server_name in server_names if CONTAINER_ID_RE.match(server_name)),
    )


async def detect_server_name_pollution(conn: AsyncConnection) -> ServerNamePollution:
    """Bounded distinct-server probe against geo_events.

    GROUP BY + LIMIT streams groups off ix_geo_events_server and stops at
    the cap, so this stays cheap on large hypertables and does not depend on
    facet-CAGG freshness.
    """
    result = await conn.execute(text(
        "SELECT server FROM geo_events GROUP BY server ORDER BY server LIMIT :cap"
    ), {"cap": _POLLUTION_PROBE_LIMIT})
    return classify_server_names([row.server for row in result])


_server_name_pollution: ServerNamePollution | None = None


def get_server_name_pollution() -> ServerNamePollution | None:
    """Result of the startup probe; None before setup_timescaledb ran."""
    return _server_name_pollution


def _set_server_name_pollution(value: ServerNamePollution | None) -> None:
    global _server_name_pollution
    _server_name_pollution = value


@dataclass(frozen=True)
class PolicyFailure:
    policy: str
    target: str
    error: str


_policy_failures: list[PolicyFailure] = []


def get_policy_failures() -> list[PolicyFailure]:
    """Return policy intervals that could not be synced during the last setup run."""
    return list(_policy_failures)


def _record_policy_failure(policy: str, target: str, error: str) -> None:
    _policy_failures.append(PolicyFailure(policy, target, error))


def _reset_policy_failures() -> None:
    count = len(_policy_failures)
    if count == 0:
        return
    _policy_failures.clear()
    logger.info("policy_failures_cleared", count=count)


# =============================================================================
# Hypertable Configuration
# =============================================================================

HYPERTABLES = [
    # (table_name, time_column, chunk_interval, pk_constraint_name)
    ("geo_events", "timestamp", "1 day", "pk_geo_events"),
    ("access_logs", "timestamp", "1 day", "pk_access_logs"),
    ("access_log_debug", "created_at", "1 week", "pk_access_log_debug"),
    ("error_logs", "timestamp", "1 day", "pk_error_logs"),
]


async def _enable_extensions(conn: AsyncConnection) -> None:
    """Enable TimescaleDB and toolkit extensions."""
    await conn.execute(text("CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE"))
    await conn.execute(text("CREATE EXTENSION IF NOT EXISTS timescaledb_toolkit CASCADE"))
    logger.info("TimescaleDB and toolkit extensions enabled")


# =============================================================================
# Extension Version Check
# =============================================================================

# timescaledb first: ALTER EXTENSION timescaledb UPDATE must be the first
# statement of its session, so the remedy lists it before the toolkit.
CHECKED_EXTENSIONS = ("timescaledb", "timescaledb_toolkit")
_VERSION_RE = re.compile(r"^(\d+(?:\.\d+)*)(?:[-+~].*)?$")


@dataclass(frozen=True)
class OutdatedExtension:
    name: str
    installed: str
    available: str


_outdated_extensions: list[OutdatedExtension] = []


def get_outdated_extensions() -> list[OutdatedExtension]:
    """Extensions older than the database server's default version at the last setup run."""
    return list(_outdated_extensions)


def _set_outdated_extensions(extensions: list[OutdatedExtension]) -> None:
    _outdated_extensions[:] = extensions


def _parse_version(version: str | None) -> tuple[int, ...] | None:
    match = _VERSION_RE.match(version or "")
    if match is None:
        return None
    return tuple(int(part) for part in match.group(1).split("."))


def _is_older(installed: str | None, available: str | None) -> bool:
    """True when both versions parse and ``installed`` is strictly older."""
    installed_parts = _parse_version(installed)
    available_parts = _parse_version(available)
    if installed_parts is None or available_parts is None:
        return False
    width = max(len(installed_parts), len(available_parts))
    return (installed_parts + (0,) * (width - len(installed_parts))) < (
        available_parts + (0,) * (width - len(available_parts))
    )


async def _find_outdated_extensions(conn: AsyncConnection) -> list[OutdatedExtension]:
    """Compare each installed extension with the version ``ALTER EXTENSION ... UPDATE`` targets."""
    result = await conn.execute(
        text("""
            SELECT e.extname, e.extversion, a.default_version
            FROM pg_extension e
            JOIN pg_available_extensions a ON a.name = e.extname
            WHERE e.extname IN :names
        """).bindparams(bindparam("names", expanding=True)),
        {"names": list(CHECKED_EXTENSIONS)},
    )
    outdated = [
        OutdatedExtension(row.extname, row.extversion, row.default_version)
        for row in result
        if _is_older(row.extversion, row.default_version)
    ]
    return sorted(outdated, key=lambda extension: CHECKED_EXTENSIONS.index(extension.name))


async def _record_outdated_extensions(conn: AsyncConnection) -> None:
    """Store outdated extensions for the health advisory; a failed probe never fails setup."""
    try:
        async with conn.begin_nested():
            outdated = await _find_outdated_extensions(conn)
    except Exception as e:
        logger.warning("timescaledb_extension_probe_failed", error=str(e))
        _set_outdated_extensions([])
        return
    for extension in outdated:
        logger.warning(
            "timescaledb_extension_outdated",
            extension=extension.name,
            installed=extension.installed,
            available=extension.available,
        )
    _set_outdated_extensions(outdated)


async def _create_hypertables(conn: AsyncConnection) -> None:
    """Convert tables to TimescaleDB hypertables."""
    for table, time_col, chunk_interval, pk_name in HYPERTABLES:
        try:
            # Check if already a hypertable
            result = await conn.execute(text(f"""
                SELECT 1 FROM timescaledb_information.hypertables
                WHERE hypertable_name = '{table}'
            """))
            if result.scalar():
                logger.debug("Hypertable already exists: %s", table)
                continue

            # Drop existing primary key constraint
            await conn.execute(text(f"""
                ALTER TABLE {table} DROP CONSTRAINT IF EXISTS {pk_name}
            """))

            # Create hypertable
            await conn.execute(text(f"""
                SELECT create_hypertable(
                    '{table}',
                    '{time_col}',
                    chunk_time_interval => INTERVAL '{chunk_interval}',
                    if_not_exists => TRUE,
                    migrate_data => TRUE
                )
            """))

            # Add composite primary key with time column
            await conn.execute(text(f"""
                ALTER TABLE {table} ADD CONSTRAINT {pk_name} PRIMARY KEY (id, {time_col})
            """))

            logger.info("Hypertable created: %s (chunk: %s)", table, chunk_interval)
        except Exception:
            logger.exception("Hypertable %s setup failed", table)
            raise


# Alembic renames the base columns; the views over them keep working under
# their legacy column names until this step catches up.
_LEGACY_SERVER_VIEW_RENAMES = (("hostname_daily_stats", "server_daily_stats"),)
_LEGACY_SERVER_COLUMN_RENAMES = (
    ("location_hourly_stats", "hostname", "server"),
    ("location_daily_stats", "hostname", "server"),
    ("ip_location_hourly_stats", "hostnames", "servers"),
    ("ip_location_hourly_stats", "hostname_hits", "server_hits"),
    ("ip_location_daily_stats", "hostnames", "servers"),
    ("ip_location_daily_stats", "hostname_hits", "server_hits"),
    ("server_daily_stats", "hostname", "server"),
    ("log_source_daily_stats", "hostname", "server"),
)
_LEGACY_SERVER_INDEX_RENAMES = (
    ("location_hourly_stats", "ix_location_hourly_hostname", "ix_location_hourly_server"),
    ("location_daily_stats", "ix_location_daily_hostname", "ix_location_daily_server"),
    ("server_daily_stats", "ix_hostname_daily_stats_bucket", "ix_server_daily_stats_bucket"),
)


async def _rename_legacy_server_objects(conn: AsyncConnection) -> list[str]:
    """Rename the CAGG objects that still carry the legacy hostname names.

    Every rename is a catalog change guarded by an existence check, so a
    fresh install, a rerun and a start interrupted halfway all finish here.
    The one exception is a CAGG index the role may not rename, which is
    dropped and rebuilt instead. Runs before every probe that looks for the
    new column names.

    Returns:
        ``"<object>: <old> -> <new>"`` for each rename done, with
        ``" (rebuilt)"`` appended to an index that was dropped instead.
    """
    renamed: list[str] = []
    for legacy_view, view in _LEGACY_SERVER_VIEW_RENAMES:
        view_presence = (await conn.execute(text("""
            SELECT
                to_regclass(:legacy) IS NOT NULL AS has_legacy,
                to_regclass(:current) IS NOT NULL AS has_current
        """), {"legacy": f"public.{legacy_view}", "current": f"public.{view}"})).one()
        if view_presence.has_legacy and not view_presence.has_current:
            await conn.execute(text(f"ALTER MATERIALIZED VIEW {legacy_view} RENAME TO {view}"))
            renamed.append(f"{legacy_view}: {legacy_view} -> {view}")

    view_columns = {
        (row.table_name, row.column_name)
        for row in await conn.execute(text("""
            SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ANY(:views)
        """), {"views": sorted({view for view, _, _ in _LEGACY_SERVER_COLUMN_RENAMES})})
    }
    for view, legacy_column, column in _LEGACY_SERVER_COLUMN_RENAMES:
        if (view, legacy_column) in view_columns and (view, column) not in view_columns:
            await conn.execute(text(
                f"ALTER MATERIALIZED VIEW {view} RENAME COLUMN {legacy_column} TO {column}"
            ))
            renamed.append(f"{view}: {legacy_column} -> {column}")

    for view, legacy_index, index in _LEGACY_SERVER_INDEX_RENAMES:
        # A CAGG's indexes sit on its materialization hypertable in
        # _timescaledb_internal; an unqualified ALTER INDEX does not find them.
        # Renaming one also needs CREATE on that schema, and a non-superuser
        # app role only has USAGE there. That role drops the legacy index
        # instead, and the CAGG's CREATE INDEX IF NOT EXISTS later in setup
        # rebuilds it.
        index_rows = {
            row.indexname: row
            for row in await conn.execute(text("""
                SELECT i.indexname,
                       has_schema_privilege(i.schemaname, 'CREATE') AS can_rename,
                       format('ALTER INDEX %I.%I RENAME TO %I', i.schemaname, i.indexname,
                              CAST(:index AS text)) AS rename_statement,
                       format('DROP INDEX %I.%I', i.schemaname, i.indexname) AS drop_statement
                FROM timescaledb_information.continuous_aggregates c
                JOIN pg_indexes i
                  ON i.schemaname = c.materialization_hypertable_schema
                 AND i.tablename = c.materialization_hypertable_name
                WHERE c.view_schema = 'public' AND c.view_name = :view
                  AND i.indexname IN (:legacy_index, :index)
            """), {"view": view, "legacy_index": legacy_index, "index": index})
        }
        if legacy_index in index_rows and index not in index_rows:
            legacy_row = index_rows[legacy_index]
            if legacy_row.can_rename:
                await conn.execute(text(legacy_row.rename_statement))
                renamed.append(f"{view}: {legacy_index} -> {index}")
            else:
                await conn.execute(text(legacy_row.drop_statement))
                renamed.append(f"{view}: {legacy_index} -> {index} (rebuilt)")

    if renamed:
        logger.info("legacy_server_objects_renamed", renamed=renamed)
    return renamed


# =============================================================================
# Continuous Aggregate Definitions
# =============================================================================

async def _create_summary_caggs(conn: AsyncConnection) -> None:
    """Create summary stats CAGGs from access_logs.

    Used for: Summary page, Analytics charts. The `latency_*` pair repeats
    both over latency rows only (see `LATENCY_STATUS_EXCLUSIONS`).
    """
    await conn.execute(text(f"""
        CREATE MATERIALIZED VIEW IF NOT EXISTS summary_hourly_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 hour', timestamp) AS bucket,
            COUNT(*) AS total_requests,
            COALESCE(SUM(bytes_sent), 0) AS total_bytes,
            COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS status_2xx,
            COUNT(*) FILTER (WHERE status_code >= 300 AND status_code < 400) AS status_3xx,
            COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS status_4xx,
            COUNT(*) FILTER (WHERE status_code >= 500 AND status_code < 600) AS status_5xx,
            COUNT(request_time) AS timed_requests,
            AVG(request_time) AS avg_request_time,
            MAX(request_time) AS max_request_time,
            percentile_agg(request_time) AS pct_agg,
            COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS latency_requests,
            AVG(request_time) FILTER (WHERE {LATENCY_FILTER}) AS avg_latency,
            MAX(request_time) FILTER (WHERE {LATENCY_FILTER}) AS max_latency,
            percentile_agg(request_time) FILTER (WHERE {LATENCY_FILTER}) AS latency_pct_agg
        FROM access_logs
        GROUP BY bucket
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: summary_hourly_stats")

    await conn.execute(text(f"""
        CREATE MATERIALIZED VIEW IF NOT EXISTS summary_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            COUNT(*) AS total_requests,
            COALESCE(SUM(bytes_sent), 0) AS total_bytes,
            COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS status_2xx,
            COUNT(*) FILTER (WHERE status_code >= 300 AND status_code < 400) AS status_3xx,
            COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS status_4xx,
            COUNT(*) FILTER (WHERE status_code >= 500 AND status_code < 600) AS status_5xx,
            COUNT(request_time) AS timed_requests,
            AVG(request_time) AS avg_request_time,
            MAX(request_time) AS max_request_time,
            percentile_agg(request_time) AS pct_agg,
            COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS latency_requests,
            AVG(request_time) FILTER (WHERE {LATENCY_FILTER}) AS avg_latency,
            MAX(request_time) FILTER (WHERE {LATENCY_FILTER}) AS max_latency,
            percentile_agg(request_time) FILTER (WHERE {LATENCY_FILTER}) AS latency_pct_agg
        FROM access_logs
        GROUP BY bucket
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: summary_daily_stats")


async def _create_geo_summary_caggs(conn: AsyncConnection) -> None:
    """Create geo summary stats CAGGs with HyperLogLog.

    Used for: Summary page unique counts (IPs, countries, cities)
    HyperLogLog enables mergeable unique counts across any time range.
    """
    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS geo_summary_hourly_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 hour', ge.timestamp) AS bucket,
            COUNT(*) AS total_events,
            hyperloglog(32768, ge.ip_address) AS hll_ips,
            hyperloglog(32768, gl.country_code) AS hll_countries,
            hyperloglog(32768, gl.city) AS hll_cities
        FROM geo_events ge
        JOIN geo_locations gl ON ge.location_id = gl.id
        GROUP BY bucket
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: geo_summary_hourly_stats")

    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS geo_summary_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', ge.timestamp) AS bucket,
            COUNT(*) AS total_events,
            hyperloglog(32768, ge.ip_address) AS hll_ips,
            hyperloglog(32768, gl.country_code) AS hll_countries,
            hyperloglog(32768, gl.city) AS hll_cities
        FROM geo_events ge
        JOIN geo_locations gl ON ge.location_id = gl.id
        GROUP BY bucket
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: geo_summary_daily_stats")


async def _create_location_caggs(conn: AsyncConnection) -> None:
    """Create location stats CAGGs.

    Used for: Map page GeoJSON with location event counts
    """
    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS location_hourly_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 hour', timestamp) AS bucket,
            location_id,
            server,
            COUNT(*) AS event_count
        FROM geo_events
        GROUP BY bucket, location_id, server
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: location_hourly_stats")

    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS location_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            location_id,
            server,
            COUNT(*) AS event_count
        FROM geo_events
        GROUP BY bucket, location_id, server
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: location_daily_stats")

    # Create indexes for fast queries
    for suffix in ["hourly", "daily"]:
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_location_{suffix}_bucket
            ON location_{suffix}_stats (bucket DESC)
        """))
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_location_{suffix}_location
            ON location_{suffix}_stats (location_id)
        """))
        # Pollution-gated skip leaves the pre-server view in place, so probe
        # before creating. A CREATE INDEX on a missing column would
        # abort the whole setup transaction (not just this statement).
        has_server = (await conn.execute(text(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_name = :table AND column_name = 'server' LIMIT 1"
        ), {"table": f"location_{suffix}_stats"})).scalar()
        if has_server:
            await conn.execute(text(f"""
                CREATE INDEX IF NOT EXISTS ix_location_{suffix}_server
                ON location_{suffix}_stats (server, bucket DESC)
            """))


async def _create_ip_location_cagg(conn: AsyncConnection) -> None:
    """Create IP-location stats CAGGs (hourly + daily).

    Used for: Top IPs per location, Global top IPs, grouped geo-logs rows,
    and the ASN behind each IP (Geo Logs top IPs, top ASNs, ASN filters).

    Both granularities exist so the query layer can honour the same routing
    the summary/location CAGGs use (hourly for 24h-30d, daily above). Serving
    a 14-day range from the daily CAGG forces callers to align the window to
    a whole day, which over-counts the partial first day.
    """
    for suffix, interval in (("hourly", "1 hour"), ("daily", "1 day")):
        await conn.execute(text(f"""
            CREATE MATERIALIZED VIEW IF NOT EXISTS ip_location_{suffix}_stats
            WITH (timescaledb.continuous) AS
            SELECT
                time_bucket('{interval}', timestamp) AS bucket,
                location_id,
                ip_address,
                COUNT(*) AS event_count,
                MAX(autonomous_system_number) AS asn,
                MAX(autonomous_system_organization) AS as_org,
                COUNT(autonomous_system_number) AS asn_hits,
                array_agg(DISTINCT server) AS servers,
                COUNT(server) AS server_hits,
                MIN(accuracy_radius_km) AS min_accuracy_radius_km,
                MAX(accuracy_radius_km) AS max_accuracy_radius_km,
                COUNT(accuracy_radius_km) AS accuracy_hits
            FROM geo_events
            GROUP BY bucket, location_id, ip_address
            WITH NO DATA
        """))
        logger.info("CAGG created/verified: ip_location_%s_stats", suffix)

        # Create indexes for fast queries
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_ip_location_{suffix}_stats_bucket
            ON ip_location_{suffix}_stats (bucket DESC)
        """))
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_ip_location_{suffix}_stats_location
            ON ip_location_{suffix}_stats (location_id)
        """))
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_ip_location_{suffix}_stats_location_ip
            ON ip_location_{suffix}_stats (location_id, ip_address)
        """))
        # Banned-IP overlay filters thousands of IPs at once (CAPI blocklist)
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_ip_location_{suffix}_stats_ip_bucket
            ON ip_location_{suffix}_stats (ip_address, bucket DESC)
        """))


async def _create_log_ip_caggs(conn: AsyncConnection) -> None:
    """Create per-IP access-log CAGGs (hourly + daily).

    Used for: analytics /top-ips, /top-countries, /top-cities and the
    access-log country/city facets. Keyed by IP (with its country/city), so
    COUNT(DISTINCT ip_address) per country/city stays exact and
    country/city/IP filters apply directly to CAGG columns.
    """
    for suffix, interval in (("hourly", "1 hour"), ("daily", "1 day")):
        await conn.execute(text(f"""
            CREATE MATERIALIZED VIEW IF NOT EXISTS log_ip_{suffix}_stats
            WITH (timescaledb.continuous) AS
            SELECT
                time_bucket('{interval}', timestamp) AS bucket,
                ip_address,
                country_code,
                city,
                MAX(country_name) AS country_name,
                COUNT(*) AS hits,
                COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits,
                COALESCE(SUM(bytes_sent), 0) AS total_bytes
            FROM access_logs
            GROUP BY bucket, ip_address, country_code, city
            WITH NO DATA
        """))
        logger.info("CAGG created/verified: log_ip_%s_stats", suffix)

        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_log_ip_{suffix}_stats_bucket
            ON log_ip_{suffix}_stats (bucket DESC)
        """))
        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_log_ip_{suffix}_stats_ip_bucket
            ON log_ip_{suffix}_stats (ip_address, bucket DESC)
        """))


async def _create_url_caggs(conn: AsyncConnection) -> None:
    """Create per-host-and-URL access-log CAGGs (hourly + daily).

    Used for: analytics /top-urls (unfiltered path). One group per host and
    path, so a path two vhosts share is not summed across them; a NULL host
    (combined-format archives carry none) is its own group. total_request_time
    is a SUM and timed_hits a COUNT of measured rows, so the rolled-up
    average is exact (SUM/COUNT of timed rows), never an AVG of AVGs. The
    `latency_*` pair repeats both over latency rows only (see
    `LATENCY_STATUS_EXCLUSIONS`).
    """
    for suffix, interval in (("hourly", "1 hour"), ("daily", "1 day")):
        await conn.execute(text(f"""
            CREATE MATERIALIZED VIEW IF NOT EXISTS url_{suffix}_stats
            WITH (timescaledb.continuous) AS
            SELECT
                time_bucket('{interval}', timestamp) AS bucket,
                host,
                url,
                COUNT(*) AS hits,
                COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits,
                COUNT(request_time) AS timed_hits,
                COALESCE(SUM(bytes_sent), 0) AS total_bytes,
                SUM(request_time) AS total_request_time,
                COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS latency_hits,
                SUM(request_time) FILTER (WHERE {LATENCY_FILTER}) AS total_latency
            FROM access_logs
            WHERE url IS NOT NULL
            GROUP BY bucket, host, url
            WITH NO DATA
        """))
        logger.info("CAGG created/verified: url_%s_stats", suffix)

        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_url_{suffix}_stats_bucket
            ON url_{suffix}_stats (bucket DESC)
        """))


async def _create_user_agent_caggs(conn: AsyncConnection) -> None:
    """Create per-user-agent access-log CAGGs (hourly + daily).

    Used for: analytics /top-user-agents (unfiltered path).
    """
    for suffix, interval in (("hourly", "1 hour"), ("daily", "1 day")):
        await conn.execute(text(f"""
            CREATE MATERIALIZED VIEW IF NOT EXISTS user_agent_{suffix}_stats
            WITH (timescaledb.continuous) AS
            SELECT
                time_bucket('{interval}', timestamp) AS bucket,
                user_agent,
                COUNT(*) AS hits
            FROM access_logs
            WHERE user_agent IS NOT NULL
            GROUP BY bucket, user_agent
            WITH NO DATA
        """))
        logger.info("CAGG created/verified: user_agent_%s_stats", suffix)

        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_user_agent_{suffix}_stats_bucket
            ON user_agent_{suffix}_stats (bucket DESC)
        """))


# Views whose GROUP BY holds an unbounded text column: (view, column).
UNBOUNDED_GROUP_COLUMNS: tuple[tuple[str, str], ...] = (
    ("url_hourly_stats", "url"),
    ("url_daily_stats", "url"),
    ("user_agent_hourly_stats", "user_agent"),
    ("user_agent_daily_stats", "user_agent"),
)


async def _drop_unbounded_group_indexes(conn: AsyncConnection) -> None:
    """Drop the (url, bucket) and (user_agent, bucket) indexes TimescaleDB adds.

    A CAGG indexes every GROUP BY column by default. A btree entry caps at
    2704 bytes, so one long scanner path or user agent fails the whole
    refresh window, every row in it included. No read filters these views
    on url or user_agent. Runs after every CREATE because a recreated view
    gets the indexes back; the (host, bucket) index stays.
    """
    for view, column in UNBOUNDED_GROUP_COLUMNS:
        rows = await conn.execute(text("""
            SELECT format('%I.%I', idx_ns.nspname, idx.relname) AS qualified_name,
                   idx.relname AS index_name
            FROM timescaledb_information.continuous_aggregates ca
            JOIN pg_namespace mat_ns ON mat_ns.nspname = ca.materialization_hypertable_schema
            JOIN pg_class mat ON mat.relname = ca.materialization_hypertable_name
                AND mat.relnamespace = mat_ns.oid
            JOIN pg_index ind ON ind.indrelid = mat.oid
            JOIN pg_class idx ON idx.oid = ind.indexrelid
            JOIN pg_namespace idx_ns ON idx_ns.oid = idx.relnamespace
            JOIN pg_attribute att ON att.attrelid = mat.oid AND att.attnum = ind.indkey[0]
            WHERE ca.view_schema = 'public' AND ca.view_name = :view AND att.attname = :column
        """), {"view": view, "column": column})
        for index in rows.all():
            await conn.execute(text(f"DROP INDEX IF EXISTS {index.qualified_name}"))
            logger.info("cagg_group_index_dropped", view=view, index=index.index_name)


async def _create_asn_caggs(conn: AsyncConnection) -> None:
    """Create per-ASN access-log CAGGs (hourly + daily) for /top-asns.

    max(as_org) keeps one series per ASN when an mmdb build renames the
    organization. Changing the column set means drop and recreate, which
    loses history older than raw retention.
    """
    for suffix, interval in (("hourly", "1 hour"), ("daily", "1 day")):
        await conn.execute(text(f"""
            CREATE MATERIALIZED VIEW IF NOT EXISTS asn_{suffix}_stats
            WITH (timescaledb.continuous) AS
            SELECT
                time_bucket('{interval}', timestamp) AS bucket,
                autonomous_system_number AS asn,
                max(autonomous_system_organization) AS as_org,
                COUNT(*) AS hits,
                SUM(bytes_sent) AS total_bytes
            FROM access_logs
            WHERE autonomous_system_number IS NOT NULL
            GROUP BY bucket, autonomous_system_number
            WITH NO DATA
        """))
        logger.info("CAGG created/verified: asn_%s_stats", suffix)

        await conn.execute(text(f"""
            CREATE INDEX IF NOT EXISTS ix_asn_{suffix}_stats_bucket
            ON asn_{suffix}_stats (bucket DESC)
        """))


async def _create_host_facet_caggs(conn: AsyncConnection) -> None:
    """Create tiny daily host/server/log-source CAGGs for the facet dropdowns.

    A DISTINCT over the raw hypertables scans every chunk (compressed chunks
    carry no usable btree for a loose index scan), which costs ~600ms at 18M
    rows for a handful of values. These daily rollups keep the facet reads at
    a few ms. Daily only: no query needs hourly host data.
    """
    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS host_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            host,
            COUNT(*) AS hits
        FROM access_logs
        WHERE host IS NOT NULL
        GROUP BY bucket, host
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: host_daily_stats")
    await conn.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_host_daily_stats_bucket
        ON host_daily_stats (bucket DESC)
    """))

    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS server_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            server,
            COUNT(*) AS event_count
        FROM geo_events
        GROUP BY bucket, server
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: server_daily_stats")
    await conn.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_server_daily_stats_bucket
        ON server_daily_stats (bucket DESC)
    """))

    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS log_source_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            server,
            log_format,
            COUNT(*) AS hits
        FROM access_logs
        WHERE server IS NOT NULL OR log_format IS NOT NULL
        GROUP BY bucket, server, log_format
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: log_source_daily_stats")
    await conn.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_log_source_daily_stats_bucket
        ON log_source_daily_stats (bucket DESC)
    """))


async def _create_error_log_facet_cagg(conn: AsyncConnection) -> None:
    """Create the daily error-log facet rollup for GET /api/v1/error-logs/facets.

    level, server_name, upstream, log_format and context have no index on
    error_logs, so distinct queries over long ranges scan every line. Grouping
    by UTC day and the seven facet columns keeps multi-day reads proportional
    to distinct daily values. Group indexes are disabled because reads filter
    only on bucket.
    """
    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS error_log_facets_daily_stats
        WITH (timescaledb.continuous, timescaledb.create_group_indexes = false) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            level,
            host,
            server_name,
            server,
            upstream,
            log_format,
            context,
            COUNT(*) AS lines
        FROM error_logs
        GROUP BY bucket, level, host, server_name, server, upstream, log_format, context
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: error_log_facets_daily_stats")
    await conn.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_error_log_facets_daily_stats_bucket
        ON error_log_facets_daily_stats (bucket DESC)
    """))


async def _create_error_log_client_facet_cagg(conn: AsyncConnection) -> None:
    """Create the daily error-log client geo/ASN facet rollup.

    Kept separate from error_log_facets_daily_stats so country/city/ASN do not
    cross-multiply with level/host/server/upstream/log_format/context. No WHERE
    clause is applied so backfill_cagg_gaps sees a materialized bucket on days
    with only clientless lines instead of re-backfilling on every restart.
    """
    await conn.execute(text("""
        CREATE MATERIALIZED VIEW IF NOT EXISTS error_log_client_facets_daily_stats
        WITH (timescaledb.continuous, timescaledb.create_group_indexes = false) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            country_code,
            city,
            autonomous_system_number,
            MAX(country_name) AS country_name,
            MAX(autonomous_system_organization) AS autonomous_system_organization,
            COUNT(*) AS lines
        FROM error_logs
        GROUP BY bucket, country_code, city, autonomous_system_number
        WITH NO DATA
    """))
    logger.info("CAGG created/verified: error_log_client_facets_daily_stats")
    await conn.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_error_log_client_facets_daily_stats_bucket
        ON error_log_client_facets_daily_stats (bucket DESC)
    """))


# =============================================================================
# Policy Configuration
# =============================================================================

# (cagg_name, start_offset, end_offset)
# Note: end_offset controls how close to "now" the refresh goes.
# Smaller end_offset = more up-to-date materialized data.
# Real-time aggregation fills the gap between materialized data and now.
CAGG_REFRESH_CONFIG = [
    # Hourly CAGGs: refresh up to 1 hour ago, real-time fills the current hour
    ("summary_hourly_stats", "3 hours", "1 hour"),
    ("geo_summary_hourly_stats", "3 hours", "1 hour"),
    ("location_hourly_stats", "3 hours", "1 hour"),
    ("ip_location_hourly_stats", "3 hours", "1 hour"),
    ("log_ip_hourly_stats", "3 hours", "1 hour"),
    ("url_hourly_stats", "3 hours", "1 hour"),
    ("user_agent_hourly_stats", "3 hours", "1 hour"),
    ("asn_hourly_stats", "3 hours", "1 hour"),
    # Daily CAGGs: refresh up to 1 hour ago to keep data fresh
    # (using "1 day" would leave too large a gap for real-time aggregation)
    ("summary_daily_stats", "3 days", "1 hour"),
    ("geo_summary_daily_stats", "3 days", "1 hour"),
    ("location_daily_stats", "3 days", "1 hour"),
    ("ip_location_daily_stats", "3 days", "1 hour"),
    ("log_ip_daily_stats", "3 days", "1 hour"),
    ("url_daily_stats", "3 days", "1 hour"),
    ("user_agent_daily_stats", "3 days", "1 hour"),
    ("asn_daily_stats", "3 days", "1 hour"),
    ("host_daily_stats", "3 days", "1 hour"),
    ("server_daily_stats", "3 days", "1 hour"),
    ("log_source_daily_stats", "3 days", "1 hour"),
    ("error_log_facets_daily_stats", "3 days", "1 hour"),
    ("error_log_client_facets_daily_stats", "3 days", "1 hour"),
]

HOURLY_CAGGS = [
    "summary_hourly_stats",
    "geo_summary_hourly_stats",
    "location_hourly_stats",
    "ip_location_hourly_stats",
    "log_ip_hourly_stats",
    "url_hourly_stats",
    "user_agent_hourly_stats",
    "asn_hourly_stats",
]


def _interval_days(interval: str) -> float:
    """Days in a ``'<n> hours'`` / ``'<n> days'`` policy interval."""
    amount, unit = interval.split()
    if unit.startswith("hour"):
        return int(amount) / 24
    if unit.startswith("day"):
        return int(amount)
    raise ValueError(f"Unsupported policy interval unit: {interval!r}")


def check_refresh_offsets(*, raw_retention_days: int) -> None:
    """Refuse a raw retention that a CAGG refresh window would reach past.

    A refresh recomputes every bucket in ``[now - start_offset, now -
    end_offset]`` from the source hypertable. Once retention has dropped the
    raw chunks under part of that window, the refresh finds nothing there
    and deletes the materialized rows, silently, on every run. Raising here
    fails startup before any policy is touched.

    Raises:
        ValueError: when any refresh ``start_offset`` is at or beyond
            ``raw_retention_days``.
    """
    reaching = [
        (cagg, start_offset)
        for cagg, start_offset, _end in CAGG_REFRESH_CONFIG
        if _interval_days(start_offset) >= raw_retention_days
    ]
    if not reaching:
        return
    minimum = int(max(_interval_days(offset) for _cagg, offset in reaching)) + 1
    cagg, start_offset = reaching[0]
    others = f" and {len(reaching) - 1} more" if len(reaching) > 1 else ""
    raise ValueError(
        f"ANALYTICS_RAW_RETENTION_DAYS={raw_retention_days} is inside the "
        f"{start_offset} refresh window of {cagg}{others}: each refresh would "
        "recompute buckets from raw rows retention has already dropped and "
        "delete the materialized rows. Set ANALYTICS_RAW_RETENTION_DAYS to "
        f"at least {minimum}."
    )


async def _add_refresh_policies(
    conn: AsyncConnection,
    refresh_interval_minutes: int,
) -> None:
    """Add refresh policies for all CAGGs."""
    refresh_interval = f"{refresh_interval_minutes} minutes"

    for cagg, start_offset, end_offset in CAGG_REFRESH_CONFIG:
        try:
            async with conn.begin_nested():
                await conn.execute(text(f"""
                    SELECT add_continuous_aggregate_policy(
                        '{cagg}',
                        start_offset => INTERVAL '{start_offset}',
                        end_offset => INTERVAL '{end_offset}',
                        schedule_interval => INTERVAL '{refresh_interval}',
                        if_not_exists => TRUE
                    )
                """))
                await _sync_policy_schedule(
                    conn,
                    policy="refresh",
                    proc="policy_refresh_continuous_aggregate",
                    target=cagg,
                    interval=timedelta(minutes=refresh_interval_minutes),
                )
            logger.info("Refresh policy added/verified: %s (every %s)", cagg, refresh_interval)
        except Exception as e:
            logger.warning("policy_update_failed", policy="refresh", target=cagg, error=str(e))
            _record_policy_failure("refresh", cagg, str(e))


async def _add_retention_policies(
    conn: AsyncConnection,
    raw_retention_days: int,
    debug_retention_days: int,
    hourly_retention_days: int,
) -> None:
    """Add retention policies for hypertables, hourly CAGGs and the error-log
    facet CAGGs, and point the ones that already exist at the configured
    drop_after."""
    retention_configs = [
        ("geo_events", raw_retention_days),
        ("access_logs", raw_retention_days),
        ("access_log_debug", debug_retention_days),
        ("error_logs", raw_retention_days),
        # Error logs have no history beyond raw retention, so drop old facet
        # chunks at raw_retention_days too. Materialization chunks span 10 days,
        # so expired values clear within about 10 days of their raw lines.
        ("error_log_facets_daily_stats", raw_retention_days),
        ("error_log_client_facets_daily_stats", raw_retention_days),
        *((cagg, hourly_retention_days) for cagg in HOURLY_CAGGS),
    ]

    for target, days in retention_configs:
        try:
            async with conn.begin_nested():
                await conn.execute(text(f"""
                    SELECT add_retention_policy(
                        '{target}',
                        drop_after => INTERVAL '{days} days',
                        if_not_exists => TRUE
                    )
                """))
                await _sync_policy_config(
                    conn,
                    policy="retention",
                    proc="policy_retention",
                    target=target,
                    key="drop_after",
                    interval=timedelta(days=days),
                )
            logger.info("Retention policy added/verified: %s (%d days)", target, days)
        except Exception as e:
            logger.warning("policy_update_failed", policy="retention", target=target, error=str(e))
            _record_policy_failure("retention", target, str(e))


_POLICY_JOB_FOR_TARGET = """
    FROM timescaledb_information.jobs j
    LEFT JOIN timescaledb_information.continuous_aggregates c
           ON c.materialization_hypertable_schema = j.hypertable_schema
          AND c.materialization_hypertable_name = j.hypertable_name
    WHERE j.proc_name = :proc
      AND COALESCE(c.view_name, j.hypertable_name) = :target
"""


async def _sync_policy_config(
    conn: AsyncConnection, *, policy: str, proc: str, target: str, key: str, interval: timedelta
) -> None:
    """Update an existing policy whose config interval differs from the setting.

    Every ``add_*_policy(if_not_exists => TRUE)`` only issues a notice when
    the policy already exists, so a changed ``ANALYTICS_*`` setting would
    otherwise never reach the database. A CAGG's policies hang off its
    materialization hypertable, hence the continuous_aggregates join.
    """
    rows = (await conn.execute(text(f"""
        SELECT j.job_id, j.config->>:key AS current {_POLICY_JOB_FOR_TARGET}
          AND (j.config->>:key)::interval IS DISTINCT FROM :interval
    """), {"proc": proc, "target": target, "key": key, "interval": interval})).all()
    after = f"{interval.days} days"
    for job_id, current in rows:
        await conn.execute(text("""
            SELECT alter_job(
                :job_id,
                config => (SELECT config FROM timescaledb_information.jobs WHERE job_id = :job_id)
                          || jsonb_build_object(CAST(:key AS text), CAST(:after AS text))
            )
        """), {"job_id": job_id, "key": key, "after": after})
        logger.info("policy_updated", policy=policy, target=target, before=current, after=after)


async def _sync_policy_schedule(
    conn: AsyncConnection, *, policy: str, proc: str, target: str, interval: timedelta
) -> None:
    """Update an existing policy whose schedule_interval differs from the setting."""
    rows = (await conn.execute(text(f"""
        SELECT j.job_id, j.schedule_interval {_POLICY_JOB_FOR_TARGET}
          AND j.schedule_interval IS DISTINCT FROM :interval
    """), {"proc": proc, "target": target, "interval": interval})).all()
    for job_id, current in rows:
        await conn.execute(
            text("SELECT alter_job(:job_id, schedule_interval => :interval)"),
            {"job_id": job_id, "interval": interval},
        )
        logger.info(
            "policy_updated", policy=policy, target=target, before=str(current), after=str(interval)
        )


async def _add_compression_policies(
    conn: AsyncConnection,
    compression_after_days: int,
) -> None:
    """Add compression policies for hypertables."""
    for table, time_col in [
        ("geo_events", "timestamp"),
        ("access_logs", "timestamp"),
        ("access_log_debug", "created_at"),
        ("error_logs", "timestamp"),
    ]:
        try:
            async with conn.begin_nested():
                # Enable compression on the hypertable
                await conn.execute(text(f"""
                    ALTER TABLE {table} SET (
                        timescaledb.compress,
                        timescaledb.compress_orderby = '{time_col} DESC'
                    )
                """))
                # Add compression policy
                await conn.execute(text(f"""
                    SELECT add_compression_policy(
                        '{table}',
                        compress_after => INTERVAL '{compression_after_days} days',
                        if_not_exists => TRUE
                    )
                """))
                await _sync_policy_config(
                    conn,
                    policy="compression",
                    proc="policy_compression",
                    target=table,
                    key="compress_after",
                    interval=timedelta(days=compression_after_days),
                )
            logger.info(
                "Compression policy added/verified: %s (after %d days)",
                table,
                compression_after_days,
            )
        except Exception as e:
            logger.warning("policy_update_failed", policy="compression", target=table, error=str(e))
            _record_policy_failure("compression", table, str(e))


async def _enable_realtime_aggregation(conn: AsyncConnection) -> None:
    """Enable real-time aggregation on all CAGGs.

    By default (TimescaleDB 2.7+), CAGGs are created with
    materialized_only = true, meaning queries return only materialized data.

    Setting materialized_only = false enables real-time aggregation,
    which merges materialized data with any non-materialized time
    ranges from the underlying hypertable (typically the current
    incomplete bucket).
    """

    for cagg in ALL_CAGGS:
        try:
            await conn.execute(text(f"""
                ALTER MATERIALIZED VIEW {cagg} SET (timescaledb.materialized_only = false)
            """))
            logger.debug("Real-time aggregation enabled: %s", cagg)
        except Exception as e:
            logger.debug("Real-time aggregation for %s: %s", cagg, e)

    logger.info("Real-time aggregation enabled for all CAGGs")


# =============================================================================
# Public API
# =============================================================================

# All CAGGs for refresh operations
ALL_CAGGS = [
    "summary_hourly_stats",
    "summary_daily_stats",
    "geo_summary_hourly_stats",
    "geo_summary_daily_stats",
    "location_hourly_stats",
    "location_daily_stats",
    "ip_location_hourly_stats",
    "ip_location_daily_stats",
    "log_ip_hourly_stats",
    "log_ip_daily_stats",
    "url_hourly_stats",
    "url_daily_stats",
    "user_agent_hourly_stats",
    "user_agent_daily_stats",
    "asn_hourly_stats",
    "asn_daily_stats",
    "host_daily_stats",
    "server_daily_stats",
    "log_source_daily_stats",
    "error_log_facets_daily_stats",
    "error_log_client_facets_daily_stats",
]


async def teardown_timescaledb(conn: AsyncConnection) -> None:
    """Tear down TimescaleDB objects so metadata.drop_all() can succeed.

    Must be called BEFORE metadata.drop_all() to avoid dependency errors.

    Args:
        conn: SQLAlchemy async connection
    """
    # Check TimescaleDB exists
    try:
        result = await conn.execute(text("""
            SELECT 1 FROM pg_extension WHERE extname = 'timescaledb'
        """))
        if not result.scalar():
            logger.debug("TimescaleDB extension not found, skipping teardown")
            return
    except Exception:
        logger.exception("Could not check TimescaleDB extension")
        return

    # 1. Drop CAGGs, including legacy names a not-yet-upgraded database
    # still carries, because drop_all cannot drop a table a view depends on.
    legacy_views = [legacy_view for legacy_view, _ in _LEGACY_SERVER_VIEW_RENAMES]
    for cagg in [*ALL_CAGGS, *legacy_views]:
        try:
            await conn.execute(
                text(f"DROP MATERIALIZED VIEW IF EXISTS {cagg} CASCADE")
            )
            logger.debug("Dropped CAGG: %s", cagg)
        except Exception as e:
            logger.warning("Failed to drop CAGG %s: %s", cagg, e)

    # 2. Drop hypertables
    for table, _, _, _ in HYPERTABLES:
        try:
            # The savepoint matters because TimescaleDB 2.x has no
            # drop_hypertable(), and the failed call would otherwise abort the
            # caller's transaction before drop_all.
            async with conn.begin_nested():
                await conn.execute(text("""
                    SELECT drop_hypertable(:table, if_exists => TRUE)
                """), {"table": table})
            logger.debug("Dropped hypertable: %s", table)
        except Exception as e:
            logger.warning("Failed to drop hypertable %s: %s", table, e)

    # 3. drop_all does not know the legacy site_homes table. Left in place,
    # the upgrade migration renames it to server_locations with its old rows.
    await conn.execute(text("DROP TABLE IF EXISTS site_homes CASCADE"))

    logger.info("TimescaleDB teardown complete")


SUMMARY_CAGGS = ["summary_hourly_stats", "summary_daily_stats"]

# Rows whose request_time is a connection's lifetime, not a response time.
# 101 is the WebSocket upgrade handshake: nginx and Traefik log the whole
# connection under it, so a day-long socket reads as a day-long request.
# 0 is "no status written" (nginx logs 000, Traefik 0), a connection that
# ended before any response; its duration is time-to-abort.
LATENCY_STATUS_EXCLUSIONS: tuple[int, ...] = (0, 101)


def latency_filter(alias: str = "") -> str:
    """SQL predicate selecting latency rows; ``alias`` prefixes the column.

    Args:
        alias: Table alias including the dot, e.g. ``"al."``, or empty.
    """
    codes = ", ".join(str(code) for code in LATENCY_STATUS_EXCLUSIONS)
    return f"{alias}status_code NOT IN ({codes})"


LATENCY_FILTER = latency_filter()


@dataclass(frozen=True)
class CaggColumn:
    """A column a continuous aggregate gains after its first release.

    Fresh installs get it from the CREATE statement; existing views get it
    in place from ``_add_cagg_columns`` with the same expression.
    """

    name: str
    sql_type: str
    expression: str

    @property
    def ddl(self) -> str:
        return f"{self.name} {self.sql_type} GENERATED ALWAYS AS ({self.expression}) STORED"


@dataclass(frozen=True)
class CaggGeneration:
    """One release's worth of columns added to a continuous aggregate.

    ``count`` names the generation's COUNT column. A COUNT is 0, never NULL,
    once a bucket has been refreshed, so a NULL there means the bucket
    predates this generation's forced refresh and still needs it. Every
    generation carries its own count so the probe can check each one; a
    refresh interrupted while backfilling an older generation is caught
    even after a newer generation's refresh completed.

    Manual generations add their columns at startup but leave historical
    refreshes to an operator command.
    """

    count: str
    columns: tuple[CaggColumn, ...]
    manual_backfill: bool = False


_SUMMARY_GENERATIONS: tuple[CaggGeneration, ...] = (
    CaggGeneration("timed_requests", (
        CaggColumn("timed_requests", "bigint", "COUNT(request_time)"),
    )),
    CaggGeneration("latency_requests", (
        CaggColumn("latency_requests", "bigint", f"COUNT(request_time) FILTER (WHERE {LATENCY_FILTER})"),
        CaggColumn("avg_latency", "double precision", f"AVG(request_time) FILTER (WHERE {LATENCY_FILTER})"),
        CaggColumn("max_latency", "double precision", f"MAX(request_time) FILTER (WHERE {LATENCY_FILTER})"),
        CaggColumn("latency_pct_agg", "uddsketch", f"percentile_agg(request_time) FILTER (WHERE {LATENCY_FILTER})"),
    )),
)
_URL_GENERATIONS: tuple[CaggGeneration, ...] = (
    CaggGeneration("timed_hits", (
        CaggColumn("timed_hits", "bigint", "COUNT(request_time)"),
    )),
    CaggGeneration("latency_hits", (
        CaggColumn("latency_hits", "bigint", f"COUNT(request_time) FILTER (WHERE {LATENCY_FILTER})"),
        CaggColumn("total_latency", "double precision", f"SUM(request_time) FILTER (WHERE {LATENCY_FILTER})"),
    )),
)

# One IP has one ASN, so MAX per (bucket, location, IP) is the value itself;
# asn_hits is the generation's never-NULL count for the upgrade probe.
_IP_LOCATION_GENERATIONS: tuple[CaggGeneration, ...] = (
    CaggGeneration("asn_hits", (
        CaggColumn("asn", "bigint", "MAX(autonomous_system_number)"),
        CaggColumn("as_org", "varchar(255)", "MAX(autonomous_system_organization)"),
        CaggColumn("asn_hits", "bigint", "COUNT(autonomous_system_number)"),
    )),
    CaggGeneration("server_hits", (
        CaggColumn("servers", "varchar(255)[]", "array_agg(DISTINCT server)"),
        CaggColumn("server_hits", "bigint", "COUNT(server)"),
    ), manual_backfill=True),
    CaggGeneration("accuracy_hits", (
        CaggColumn("min_accuracy_radius_km", "integer", "MIN(accuracy_radius_km)"),
        CaggColumn("max_accuracy_radius_km", "integer", "MAX(accuracy_radius_km)"),
        CaggColumn("accuracy_hits", "bigint", "COUNT(accuracy_radius_km)"),
    ), manual_backfill=True),
)

IP_LOCATION_CAGGS_NAMES = ["ip_location_hourly_stats", "ip_location_daily_stats"]

# View -> generations added after the view first shipped, oldest first. A
# database missing several gets them all in one pass and one forced refresh.
CAGG_GENERATIONS: dict[str, tuple[CaggGeneration, ...]] = {
    "summary_hourly_stats": _SUMMARY_GENERATIONS,
    "summary_daily_stats": _SUMMARY_GENERATIONS,
    "url_hourly_stats": _URL_GENERATIONS,
    "url_daily_stats": _URL_GENERATIONS,
    "ip_location_hourly_stats": _IP_LOCATION_GENERATIONS,
    "ip_location_daily_stats": _IP_LOCATION_GENERATIONS,
}

# Flat view of the same table for callers that only need the columns.
CAGG_COLUMNS: dict[str, tuple[CaggColumn, ...]] = {
    view: tuple(column for generation in generations for column in generation.columns)
    for view, generations in CAGG_GENERATIONS.items()
}


async def _cagg_columns_need_upgrade(
    conn: AsyncConnection, *, raw_retention_days: int, include_manual: bool = True,
    columns_only: bool = False,
) -> list[str]:
    """Views missing an upgrade column, or not yet backfilled after one.

    A view that does not exist yet needs nothing: the CREATE includes every
    column. "Any bucket with a NULL generation count" is the rerun-safe half
    of the rule: a container killed during the forced refresh comes back
    with the columns present and history still uncounted, and must refresh
    again. One query per raw-covered range checks every generation's count.

    That half is scoped to the days raw chunks still cover, the only ones the
    forced refresh can recount. Other daily buckets keep a NULL count for
    good, and an unscoped probe would see those and schedule the full refresh
    again on every start. Readers fall back to the bucket's older columns for
    them.

    Args:
        conn: Open connection inside the setup transaction.
        raw_retention_days: Window the forced refresh covers.
        include_manual: Include generations whose history is filled by a CLI.
        columns_only: Check schema shape without scanning aggregate history.
    """
    result = await conn.execute(text("""
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name = ANY(:views) AND table_schema = 'public'
    """), {"views": list(CAGG_COLUMNS)})
    columns = {(r.table_name, r.column_name) for r in result}
    existing_views = {name for name, _ in columns}
    pending: list[str] = []
    for view, generations in CAGG_GENERATIONS.items():
        generations = tuple(g for g in generations if include_manual or not g.manual_backfill)
        if not generations or view not in existing_views:
            continue
        if any((view, column.name) not in columns for g in generations for column in g.columns):
            pending.append(view)
            continue
        if columns_only:
            continue
        null_counts = " OR ".join(f"{generation.count} IS NULL" for generation in generations)
        now = datetime.now(UTC)
        ranges = await _raw_covered_ranges(
            conn, view, now - timedelta(days=raw_retention_days), open_bucket_start(view, now)
        )
        for start, end in ranges:
            has_null = (await conn.execute(
                text(f"SELECT 1 FROM {view} WHERE ({null_counts}) AND bucket >= :start AND bucket < :end LIMIT 1"),
                {"start": start, "end": end},
            )).scalar()
            if has_null:
                pending.append(view)
                break
    return pending


# A TimescaleDB version without in-place ADD COLUMN keeps its old per-IP aggregates.
_unavailable_generations: set[tuple[str, str]] = set()


def server_cagg_available(view: str) -> bool:
    return (view, "server_hits") not in _unavailable_generations


def accuracy_cagg_available(view: str) -> bool:
    return (view, "accuracy_hits") not in _unavailable_generations


async def _add_cagg_columns(conn: AsyncConnection, views: list[str]) -> list[str]:
    """Add every missing upgrade column of ``views`` in place.

    The in-place ALTER keeps every existing bucket; only the new columns are
    filled by a forced refresh, at startup or through a manual backfill. TimescaleDB
    versions without in-place CAGG columns raise here, and for those the
    old percentile-upgrade route applies: drop the view (setup recreates it
    with the columns) and accept that daily history older than raw retention
    cannot be rebuilt.

    Manual generations preserve the old view if ALTER fails. Their readers
    omit the unavailable fields and an operator can fix the database version
    or DDL error before restarting.

    Returns:
        Views that were dropped and will be recreated by the CREATE step.
    """
    dropped: list[str] = []
    for view in views:
        existing = {
            row.column_name
            for row in await conn.execute(text("""
                SELECT column_name FROM information_schema.columns
                WHERE table_name = :view AND table_schema = 'public'
            """), {"view": view})
        }
        for generation in CAGG_GENERATIONS[view]:
            try:
                for column in generation.columns:
                    if column.name in existing:
                        continue
                    # A failed ALTER would abort the surrounding setup transaction.
                    async with conn.begin_nested():
                        await conn.execute(text(
                            f"ALTER MATERIALIZED VIEW {view} ADD COLUMN {column.ddl}"
                        ))
                    logger.info("cagg_column_added", view=view, column=column.name)
            except Exception as exc:
                if generation.manual_backfill:
                    _unavailable_generations.add((view, generation.count))
                    logger.warning(
                        "server_cagg_columns_unavailable" if generation.count == "server_hits"
                        else "accuracy_cagg_columns_unavailable",
                        view=view, generation=generation.count, error=str(exc),
                        detail="Existing counts preserved. In-place aggregate columns require "
                        "TimescaleDB 2.28 or later. Check the database error and restart after fixing it.",
                    )
                    continue
                logger.warning(
                    "In-place column add failed on %s (%s). Recreating the view discards "
                    "history older than the raw retention window.",
                    view,
                    exc,
                )
                await conn.execute(text(f"DROP MATERIALIZED VIEW IF EXISTS {view} CASCADE"))
                dropped.append(view)
                break
    return dropped


async def _summary_caggs_need_upgrade(conn: AsyncConnection) -> bool:
    """True when a summary CAGG exists in the pre-percentile_agg shape.

    CAGGs are plain views over the internal materialized hypertable, so
    information_schema.columns lists their columns directly, so one probe is
    enough.
    """
    result = await conn.execute(text("""
        SELECT 1 FROM information_schema.columns
        WHERE table_name = ANY(:views) AND column_name = 'p50_request_time'
        LIMIT 1
    """), {"views": SUMMARY_CAGGS})
    return bool(result.scalar())


async def _upgrade_summary_caggs(conn: AsyncConnection) -> None:
    """Drop old-shape summary CAGGs so setup recreates them with pct_agg.

    Materialized data is lost and rebuilt from raw access_logs: refresh
    policies backfill their windows and the caller schedules a full refresh.
    CAVEAT: raw data only survives raw_retention_days (default 180d), so
    daily-summary history OLDER than that cannot be rebuilt and is
    permanently discarded by this upgrade.
    """
    for cagg in SUMMARY_CAGGS:
        await conn.execute(text(f"DROP MATERIALIZED VIEW IF EXISTS {cagg} CASCADE"))
        logger.warning(
            "Recreating %s with percentile_agg (old percentile columns were mathematically wrong)",
            cagg,
        )


LOCATION_CAGGS = ["location_hourly_stats", "location_daily_stats"]

_location_caggs_have_server: bool = False


def location_caggs_have_server() -> bool:
    """Startup-cached CAGG capability; False means server filters go raw."""
    return _location_caggs_have_server


def _set_location_caggs_have_server(value: bool) -> None:
    global _location_caggs_have_server
    _location_caggs_have_server = value


async def _location_caggs_need_upgrade(conn: AsyncConnection) -> bool:
    """True when any existing location CAGG is in the pre-server shape.

    Every existing CAGG must carry the column, not just one of them: the
    upgrade drops and recreates the pair, so declaring victory on a partial
    match would strand the laggard in the old shape forever while the
    capability flag sends server-filtered queries at it.
    """
    existing = (await conn.execute(text("""
        SELECT count(*) FROM information_schema.views
        WHERE table_name = ANY(:views) AND table_schema = 'public'
    """), {"views": LOCATION_CAGGS})).scalar_one()
    if not existing:
        return False
    with_server = (await conn.execute(text("""
        SELECT count(DISTINCT table_name) FROM information_schema.columns
        WHERE table_name = ANY(:views) AND column_name = 'server' AND table_schema = 'public'
    """), {"views": LOCATION_CAGGS})).scalar_one()
    return with_server < existing


URL_CAGGS = ["url_hourly_stats", "url_daily_stats"]


async def _url_caggs_need_upgrade(conn: AsyncConnection) -> bool:
    """True when an existing URL CAGG is in the pre-host shape.

    A GROUP BY cannot change in place, so the pair is dropped and recreated
    together; as with the location CAGGs, a partial match must not declare
    victory or the laggard stays in the old shape forever.
    """
    existing = (await conn.execute(text("""
        SELECT count(*) FROM information_schema.views
        WHERE table_name = ANY(:views) AND table_schema = 'public'
    """), {"views": URL_CAGGS})).scalar_one()
    if not existing:
        return False
    with_host = (await conn.execute(text("""
        SELECT count(DISTINCT table_name) FROM information_schema.columns
        WHERE table_name = ANY(:views) AND column_name = 'host' AND table_schema = 'public'
    """), {"views": URL_CAGGS})).scalar_one()
    return with_host < existing


async def _drop_caggs(
    conn: AsyncConnection, views: Sequence[str], *, attempts: int = 3
) -> None:
    """Drop continuous aggregates, retrying a transient catalog error.

    A refresh-policy job running on a view makes the DROP fail with
    "tuple concurrently deleted". Each attempt runs in a savepoint: a
    failed DDL poisons the setup transaction until the savepoint rolls
    back, and without one the retry would hit "current transaction is
    aborted". The last failure propagates and startup fails, the same
    contract as the location upgrade.
    """
    for cagg in views:
        for attempt in range(attempts):
            try:
                async with conn.begin_nested():
                    await conn.execute(text(f"DROP MATERIALIZED VIEW IF EXISTS {cagg} CASCADE"))
                break
            except Exception:
                if attempt == attempts - 1:
                    raise
                await asyncio.sleep(0.5 * (attempt + 1))


async def _drop_url_caggs(conn: AsyncConnection, *, attempts: int = 3) -> None:
    """Drop both URL CAGGs, retrying a transient catalog error."""
    await _drop_caggs(conn, URL_CAGGS, attempts=attempts)


ERROR_LOG_FACET_CAGG = "error_log_facets_daily_stats"
ERROR_LOG_FACET_CAGGS = frozenset({
    "error_log_facets_daily_stats",
    "error_log_client_facets_daily_stats",
})
_ERROR_LOG_FACET_REQUIRED_COLUMNS = ("log_format", "context", "server_name")


async def _error_log_facet_cagg_needs_upgrade(conn: AsyncConnection) -> bool:
    """True when an existing error_log_facets_daily_stats view lacks log_format, context or server_name."""
    exists = (await conn.execute(text("""
        SELECT count(*) FROM information_schema.views
        WHERE table_name = :view AND table_schema = 'public'
    """), {"view": ERROR_LOG_FACET_CAGG})).scalar_one()
    if not exists:
        return False
    present = (await conn.execute(text("""
        SELECT count(DISTINCT column_name) FROM information_schema.columns
        WHERE table_name = :view
          AND column_name = ANY(:columns)
          AND table_schema = 'public'
    """), {"view": ERROR_LOG_FACET_CAGG, "columns": list(_ERROR_LOG_FACET_REQUIRED_COLUMNS)})).scalar_one()
    return present < len(_ERROR_LOG_FACET_REQUIRED_COLUMNS)


async def _drop_error_log_facet_cagg(conn: AsyncConnection, *, attempts: int = 3) -> None:
    """Drop error_log_facets_daily_stats, retrying a transient catalog error."""
    await _drop_caggs(conn, (ERROR_LOG_FACET_CAGG,), attempts=attempts)


async def setup_timescaledb(
    engine: AsyncEngine,
    analytics: AnalyticsSettings,
) -> None:
    """Set up TimescaleDB hypertables, continuous aggregates, and policies.

    This function is idempotent - safe to call on every startup.

    Args:
        engine: SQLAlchemy async engine.
        analytics: Analytics settings for policy configuration.

    Raises:
        ValueError: when the raw retention is inside a CAGG refresh window
            (see ``check_refresh_offsets``).
    """
    check_refresh_offsets(raw_retention_days=analytics.raw_retention_days)
    _reset_policy_failures()
    _set_outdated_extensions([])
    _unavailable_generations.clear()

    async with engine.begin() as conn:
        # Enable extensions
        await _enable_extensions(conn)
        await _record_outdated_extensions(conn)

        # Create hypertables
        await _create_hypertables(conn)

        await _rename_legacy_server_objects(conn)

        # Upgrade pre-percentile_agg summary CAGGs (drop; recreated below)
        upgraded = await _summary_caggs_need_upgrade(conn)
        if upgraded:
            await _upgrade_summary_caggs(conn)

        # Rebuild pre-host URL CAGGs: a GROUP BY cannot change in place.
        # Runs before the column probe, which skips views that no longer
        # exist, so the drop never races an in-place ALTER on the same view.
        url_upgrade = await _url_caggs_need_upgrade(conn)
        if url_upgrade:
            await _drop_url_caggs(conn)
            logger.warning(
                "url_caggs_recreated",
                views=URL_CAGGS,
                detail="host dimension added; per-URL history older than the "
                "raw retention window cannot be rebuilt and is discarded",
            )

        # Add upgrade columns before CREATE IF NOT EXISTS. Detect automatic
        # refreshes separately so server history stays a manual backfill.
        # Probed before the CREATE step:
        # CREATE IF NOT EXISTS never alters an existing view. The forced
        # refresh runs after policies, outside the transaction (CALL cannot
        # run inside one).
        pending_views = await _cagg_columns_need_upgrade(
            conn, raw_retention_days=analytics.raw_retention_days, include_manual=False
        )
        column_views = await _cagg_columns_need_upgrade(
            conn, raw_retention_days=analytics.raw_retention_days, columns_only=True
        )
        if column_views:
            recreated = await _add_cagg_columns(conn, column_views)
            if recreated:
                logger.info("cagg_views_recreated", views=recreated)

        # Upgrade pre-server location CAGGs only when server names aren't
        # polluted. Migrating container-ID server names would make the map's
        # Server filter useless, so the old shape stays until the deployment
        # consolidates server names and restarts.
        location_upgrade = await _location_caggs_need_upgrade(conn)
        pollution = await detect_server_name_pollution(conn)
        _set_server_name_pollution(pollution)
        if location_upgrade and pollution.polluted:
            if pollution.reason == "container-ids":
                logger.warning(
                    "Skipping the location-CAGG server upgrade because %d of %s distinct "
                    "server names look like Docker container IDs. The map's Server "
                    "filter stays on raw scans. Run `litestar backfill-server NAME "
                    "--consolidate`, then restart to migrate.",
                    pollution.container_id_count,
                    pollution.distinct_label,
                )
            else:
                logger.warning(
                    "Skipping the location-CAGG server upgrade because the %s distinct "
                    "server names exceed the %d ceiling. The map's Server "
                    "filter stays on raw scans.",
                    pollution.distinct_label,
                    DISTINCT_SERVER_CEILING,
                )
            location_upgrade = False
        elif location_upgrade:
            for cagg in LOCATION_CAGGS:
                await conn.execute(text(f"DROP MATERIALIZED VIEW IF EXISTS {cagg} CASCADE"))
            logger.warning(
                "Recreating location CAGGs with a server dimension; history "
                "older than the raw retention window cannot be rebuilt and is "
                "discarded."
            )

        error_log_facet_upgrade = await _error_log_facet_cagg_needs_upgrade(conn)
        if error_log_facet_upgrade:
            await _drop_error_log_facet_cagg(conn)
            logger.info("error_log_facet_cagg_recreated", view=ERROR_LOG_FACET_CAGG)

        # Create continuous aggregates
        await _create_summary_caggs(conn)
        await _create_geo_summary_caggs(conn)
        await _create_location_caggs(conn)
        await _create_ip_location_cagg(conn)
        await _create_log_ip_caggs(conn)
        await _create_url_caggs(conn)
        await _create_user_agent_caggs(conn)
        await _drop_unbounded_group_indexes(conn)
        await _create_asn_caggs(conn)
        await _create_host_facet_caggs(conn)
        await _create_error_log_facet_cagg(conn)
        await _create_error_log_client_facet_cagg(conn)

        _set_location_caggs_have_server(
            not await _location_caggs_need_upgrade(conn)
        )

        # Enable real-time aggregation (merges materialized + live data)
        await _enable_realtime_aggregation(conn)

        # Add policies
        await _add_refresh_policies(conn, analytics.cagg_refresh_interval_minutes)
        await _add_retention_policies(
            conn,
            analytics.raw_retention_days,
            analytics.debug_retention_days,
            analytics.hourly_retention_days,
        )
        await _add_compression_policies(conn, analytics.compression_after_days)

    if upgraded:
        # Rebuild the recreated summary CAGGs from raw logs. Bounded by the
        # raw retention window: older raw rows are already dropped, so
        # refreshing further back is pure waste.
        await refresh_caggs_range(
            engine,
            start=datetime.now(UTC) - timedelta(days=analytics.raw_retention_days),
            end=datetime.now(UTC),
            caggs=SUMMARY_CAGGS,
        )

    if location_upgrade:
        await refresh_caggs_range(
            engine,
            start=datetime.now(UTC) - timedelta(days=analytics.raw_retention_days),
            end=datetime.now(UTC),
            caggs=LOCATION_CAGGS,
        )

    if url_upgrade:
        started = time.monotonic()
        failed = await refresh_caggs_range(
            engine,
            start=datetime.now(UTC) - timedelta(days=analytics.raw_retention_days),
            end=datetime.now(UTC),
            caggs=URL_CAGGS,
        )
        if failed:
            # The views exist with every column but miss history. The next
            # 6-hourly refresh fills it from the raw rows.
            logger.warning("url_caggs_refresh_failed", views=failed)
        logger.info(
            "url_caggs_refresh_done",
            views=[view for view in URL_CAGGS if view not in failed],
            seconds=round(time.monotonic() - started, 1),
        )

    if pending_views:
        started = time.monotonic()
        failed = await refresh_caggs_range(
            engine,
            start=datetime.now(UTC) - timedelta(days=analytics.raw_retention_days),
            end=datetime.now(UTC),
            caggs=pending_views,
            force=True,
        )
        if failed:
            # The columns are there but those views' history stays unfilled;
            # the next start finds the NULL counts and refreshes them again.
            logger.warning("cagg_columns_refresh_failed", views=failed)
        logger.info(
            "cagg_columns_refresh_done",
            views=[view for view in pending_views if view not in failed],
            seconds=round(time.monotonic() - started, 1),
        )

    # Repair deployments whose data predates CAGG refresh coverage
    # (issue #14: long-range charts truncated while top lists are not).
    await backfill_cagg_gaps(
        engine,
        raw_retention_days=analytics.raw_retention_days,
        hourly_retention_days=analytics.hourly_retention_days,
    )

    logger.info("TimescaleDB setup complete")


def whole_day_window(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    """Widen [start, end) to whole UTC days, the widest CAGG bucket.

    refresh_continuous_aggregate only materializes buckets that lie wholly
    inside the window, and raises "refresh window too small" when none does.
    A backfill's first-to-last range rarely starts or ends on midnight.

    Args:
        start: Range start (inclusive), timezone-aware.
        end: Range end (exclusive), timezone-aware.

    Returns:
        (start floored to UTC midnight, end raised to the next UTC midnight).
    """
    day_start = start.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    end_utc = end.astimezone(UTC)
    day_end = end_utc.replace(hour=0, minute=0, second=0, microsecond=0)
    if day_end < end_utc:
        day_end += timedelta(days=1)
    return day_start, day_end


def open_bucket_start(cagg: str, now: datetime) -> datetime:
    """Start of the cagg's bucket that contains now and is still filling."""
    hour = now.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    return hour if cagg in HOURLY_CAGGS else hour.replace(hour=0)


async def _raw_covered_ranges(
    conn: AsyncConnection, cagg: str, start: datetime, end: datetime
) -> list[tuple[datetime, datetime]]:
    """Parts of [start, end) where ``cagg``'s whole buckets still have raw chunks under them."""
    chunks = await conn.execute(
        text("""
            SELECT c.range_start, c.range_end
            FROM timescaledb_information.chunks c
            JOIN pg_namespace ns ON ns.nspname = c.hypertable_schema
            JOIN pg_class cl ON cl.relnamespace = ns.oid AND cl.relname = c.hypertable_name
            WHERE cl.oid = to_regclass(:source)
        """),
        {"source": CAGG_SOURCE_TABLES[cagg]},
    )
    step = timedelta(hours=1) if cagg in HOURLY_CAGGS else timedelta(days=1)
    return covered_bucket_ranges(start, end, step, [(range_start, range_end) for range_start, range_end in chunks])


async def _refresh_window(
    engine: AsyncEngine, cagg: str, start: datetime, end: datetime, *, force: bool
) -> bool:
    """Refresh one window of one CAGG; log and return False when it fails."""
    # A background refresh-policy job on an overlapping window makes
    # refresh_continuous_aggregate raise "concurrent refresh"; without a
    # retry the range would silently stay stale until the next policy run
    # (which may never cover it, e.g. historical imports).
    for attempt in range(5):
        try:
            async with engine.connect() as conn:
                # Raw chunks can be dropped while earlier windows refresh or a
                # retry waits.
                covered = await _raw_covered_ranges(conn, cagg, start, end)
                # CALL cannot run in the transaction the query opened.
                await conn.rollback()
                raw_conn = await conn.get_raw_connection()
                driver_conn = raw_conn.driver_connection
                if driver_conn is None:
                    raise RuntimeError("No driver connection available for CALL statement")
                force_arg = ", force => true" if force else ""
                for covered_start, covered_end in covered:
                    await driver_conn.execute(
                        f"CALL refresh_continuous_aggregate('{cagg}', $1::timestamptz, $2::timestamptz{force_arg})",
                        covered_start,
                        covered_end,
                    )
                    logger.debug("CAGG refreshed: %s (%s → %s)", cagg, covered_start, covered_end)
            return True
        except Exception as e:
            if "concurrent refresh" in str(e) and attempt < 4:
                await asyncio.sleep(0.5 * (attempt + 1))
                continue
            logger.warning("CAGG refresh failed: %s (%s → %s): %s", cagg, start, end, e)
            return False
    return False


async def refresh_caggs_range(
    engine: AsyncEngine,
    *,
    start: datetime,
    end: datetime,
    caggs: list[str] | None = None,
    force: bool = False,
    now: datetime | None = None,
) -> list[str]:
    """Refresh CAGGs for a specific time range, where raw rows still exist.

    A refresh recomputes its whole window from the raw hypertable and deletes
    the buckets it finds no rows for. Raw retention drops whole chunks, so
    only the parts of the range that raw chunks still cover are refreshed.
    The chunks decide, not the retention setting: after the setting is
    raised, or old logs are imported, dropped days lie inside the range.

    Timestamps are bound as asyncpg parameters. CAGG names cannot be bound
    (identifiers), so they are validated against the ALL_CAGGS allowlist.

    Never raises on a refresh failure (startup and the scheduler must survive
    one), but returns the CAGGs that could not be refreshed so callers whose
    correctness depends on it - the backfill commands, whose written rows stay
    invisible to analytics until the aggregates catch up - can report or exit
    nonzero. An empty list means every requested CAGG refreshed.

    Args:
        engine: Async engine (raw asyncpg connection is used: CALL cannot
            run inside a transaction block).
        start: Range start (inclusive), timezone-aware. Widened to whole
            UTC days, see ``whole_day_window``.
        end: Range end (exclusive), timezone-aware. Widened likewise, then
            capped per CAGG at its bucket that is still filling. A CAGG with
            no complete bucket left in the window is skipped.
        caggs: Optional subset of CAGGs (defaults to all).
        force: Re-materialize buckets that are already up to date. Needed
            once after a column is added to an existing view, since a normal
            refresh skips buckets it considers current.
        now: The current time; defaults to the clock.

    Returns:
        Names of CAGGs whose refresh failed; empty when all succeeded.
    """
    if not start or not end:
        raise ValueError("Both start and end must be provided")

    target_caggs = caggs or ALL_CAGGS
    unknown = set(target_caggs) - set(ALL_CAGGS)
    if unknown:
        raise ValueError(f"Unknown CAGG name(s): {sorted(unknown)}")
    start, end = whole_day_window(start, end)
    now = now or datetime.now(UTC)

    failed: list[str] = []
    for cagg in target_caggs:
        # Materializing the open bucket moves the watermark past it, and
        # real-time queries then miss its later rows until the policy
        # refreshes it. Rows in it are already served in real time.
        cagg_end = min(end, open_bucket_start(cagg, now))
        if cagg_end <= start:
            continue
        try:
            async with engine.connect() as conn:
                windows = await _raw_covered_ranges(conn, cagg, start, cagg_end)
        except Exception as e:
            logger.warning("CAGG refresh failed: %s: cannot read its raw chunks: %s", cagg, e)
            failed.append(cagg)
            continue
        refreshed = [await _refresh_window(engine, cagg, *window, force=force) for window in windows]
        if not all(refreshed):
            failed.append(cagg)
        elif refreshed:
            logger.info("CAGG refreshed: %s", cagg)
    return failed


# CAGG -> raw source hypertable (all use a "timestamp" time column)
CAGG_SOURCE_TABLES: dict[str, str] = {
    "summary_hourly_stats": "access_logs",
    "summary_daily_stats": "access_logs",
    "geo_summary_hourly_stats": "geo_events",
    "geo_summary_daily_stats": "geo_events",
    "location_hourly_stats": "geo_events",
    "location_daily_stats": "geo_events",
    "ip_location_hourly_stats": "geo_events",
    "ip_location_daily_stats": "geo_events",
    "log_ip_hourly_stats": "access_logs",
    "log_ip_daily_stats": "access_logs",
    "url_hourly_stats": "access_logs",
    "url_daily_stats": "access_logs",
    "user_agent_hourly_stats": "access_logs",
    "user_agent_daily_stats": "access_logs",
    "asn_hourly_stats": "access_logs",
    "asn_daily_stats": "access_logs",
    "host_daily_stats": "access_logs",
    "server_daily_stats": "geo_events",
    "log_source_daily_stats": "access_logs",
    "error_log_facets_daily_stats": "error_logs",
    "error_log_client_facets_daily_stats": "error_logs",
}


async def backfill_cagg_gaps(
    engine: AsyncEngine, *, raw_retention_days: int, hourly_retention_days: int
) -> None:
    """Materialize CAGG history that predates refresh-policy coverage.

    CAGGs are created WITH NO DATA and refresh policies only cover a
    trailing window, so buckets older than the coverage are never
    materialized. Once the watermark advances, the real-time union stops
    reading those raw rows and the history disappears from CAGG queries
    while raw-table queries still see it (issue #14 symptom). Detect the
    gap (earliest raw row older than earliest materialized bucket) and
    refresh the missing range. Idempotent and cheap when there is no gap.

    Hourly CAGGs keep only ``hourly_retention_days`` of buckets, so their
    probe horizon is clamped to that window: when raw retention is longer,
    buckets beyond hourly retention are deliberately dropped, and treating
    them as a gap would re-backfill (and re-drop) the same ~120 days of
    hourly buckets on every startup.
    """
    now = datetime.now(UTC)
    raw_horizon = now - timedelta(days=raw_retention_days)
    hourly_horizon = now - timedelta(days=hourly_retention_days)
    to_backfill: list[tuple[str, datetime]] = []

    for cagg, source in CAGG_SOURCE_TABLES.items():
        horizon = max(raw_horizon, hourly_horizon) if cagg in HOURLY_CAGGS else raw_horizon
        # Isolate each CAGG on its own connection: a probe failure (e.g. a
        # future CAGG whose time column is not "bucket") must not abort app
        # startup, and a failed statement poisons its whole connection's
        # transaction, so a shared connection would cascade the failure to
        # every later CAGG. Matches refresh_caggs_range's per-item pattern.
        try:
            async with engine.connect() as conn:
                raw_min = (await conn.execute(
                    text(f"SELECT MIN(timestamp) FROM {source} WHERE timestamp >= :horizon"),
                    {"horizon": horizon},
                )).scalar()
                if raw_min is None:
                    continue

                mat_table = (await conn.execute(text("""
                    SELECT format('%I.%I', materialization_hypertable_schema,
                                  materialization_hypertable_name)
                    FROM timescaledb_information.continuous_aggregates
                    WHERE view_name = :cagg
                """), {"cagg": cagg})).scalar()
                if mat_table is None:
                    continue

                cagg_min = (await conn.execute(
                    text(f"SELECT MIN(bucket) FROM {mat_table}")
                )).scalar()
        except Exception as e:
            logger.warning("CAGG gap probe failed: %s: %s", cagg, e)
            continue

        bucket_width = timedelta(days=1) if "daily" in cagg else timedelta(hours=1)
        # refresh_continuous_aggregate silently skips the bucket
        # containing an unaligned start (it does not floor it), so
        # align start to the bucket boundary or the earliest row's
        # bucket is dropped instead of backfilled.
        raw_min_utc = raw_min.astimezone(UTC)
        if bucket_width == timedelta(days=1):
            aligned_start = raw_min_utc.replace(hour=0, minute=0, second=0, microsecond=0)
        else:
            aligned_start = raw_min_utc.replace(minute=0, second=0, microsecond=0)
        # Error-log facet CAGGs have no WHERE clause, so every day with lines
        # produces a bucket and an adjacent-day gap is always real. Other CAGGs
        # filter NULLs and keep the one-bucket margin so an all-NULL earliest
        # bucket does not re-backfill on every restart.
        if cagg_min is None:
            has_gap = aligned_start < open_bucket_start(cagg, now)
        elif cagg in ERROR_LOG_FACET_CAGGS:
            has_gap = aligned_start < cagg_min
        else:
            has_gap = raw_min < cagg_min - bucket_width
        if has_gap:
            to_backfill.append((cagg, aligned_start))

    for cagg, start in to_backfill:
        logger.warning("CAGG %s is missing history since %s; backfilling", cagg, start)
        await refresh_caggs_range(
            engine, start=start, end=datetime.now(UTC), caggs=[cagg]
        )


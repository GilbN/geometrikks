"""Per-IP access-log profile for the IP inspector sheet.

Raw-only on purpose. The per-IP CAGGs hold only counts per country, city or
location, not the request detail this profile shows, so this always goes
straight to ``access_logs`` and ``error_logs``. Up to five sequential
queries per profile (after transaction-local planner setup), each filtered on
the client address. Chunks still on the recent, uncompressed side get an
indexed lookup; ``server/timescale.py`` compresses ``access_logs`` past
``ANALYTICS_COMPRESSION_AFTER_DAYS`` with ``compress_orderby =
'timestamp DESC'`` and no ``compress_segmentby``, so older chunks are
decompressed and filtered row by row instead. That is why this lives
outside ``repositories.py``, whose job is stitching CAGG reads with raw
tails.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal

from sqlalchemy import TextClause, text
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.lib.ip_filters import ip_match_sql
from geometrikks.lib.scan_planning import plan_for_wide_scan
from geometrikks.lib.time import ensure_utc, postgres_zone_name
from geometrikks.server.timescale import LATENCY_FILTER

BucketWidth = Literal["hourly", "daily"]

# A sparkline at sheet width is unreadable past ~170 bars; the charts
# switch at 30 days but that would be 720 hourly buckets here.
HOURLY_MAX_SPAN = timedelta(days=7)
HOST_LIMIT = 5
PATH_LIMIT = 5
USER_AGENT_LIMIT = 3
PROXY_ERROR_LIMIT = 5
PROXY_ERROR_HOST_LIMIT = 3

_BUCKET_INTERVAL: dict[BucketWidth, str] = {"hourly": "1 hour", "daily": "1 day"}


def profile_bucket_width(start: datetime, end: datetime) -> BucketWidth:
    """Hourly buckets up to and including seven days, daily above."""
    return "hourly" if end - start <= HOURLY_MAX_SPAN else "daily"


@dataclass(frozen=True)
class IpProfileBucket:
    timestamp: datetime
    hits: int
    error_hits: int


@dataclass(frozen=True)
class IpProfileHost:
    host: str | None
    hits: int
    error_hits: int


@dataclass(frozen=True)
class IpProfilePath:
    host: str | None
    url: str
    hits: int
    error_hits: int


@dataclass(frozen=True)
class IpProfileUserAgent:
    user_agent: str
    hits: int


@dataclass(frozen=True)
class IpProfileProblemRow:
    key: str
    level: str
    signature: str
    lines: int
    hosts: list[str]


@dataclass
class IpProfile:
    """Everything the sheet shows from access_logs and error_logs for one IP and range."""

    total_requests: int = 0
    status_2xx: int = 0
    status_3xx: int = 0
    status_4xx: int = 0
    status_5xx: int = 0
    total_bytes: int = 0
    timed_requests: int = 0
    avg_request_time: float | None = None
    p95_request_time: float | None = None
    first_seen: datetime | None = None
    last_seen: datetime | None = None
    distinct_paths: int = 0
    malformed_requests: int = 0
    asn: int | None = None
    asn_organization: str | None = None
    granularity: BucketWidth = "hourly"
    series: list[IpProfileBucket] = field(default_factory=list)
    hosts: list[IpProfileHost] = field(default_factory=list)
    paths: list[IpProfilePath] = field(default_factory=list)
    user_agents: list[IpProfileUserAgent] = field(default_factory=list)
    proxy_errors: list[IpProfileProblemRow] = field(default_factory=list)
    total_error_lines: int = 0

    @property
    def peak(self) -> IpProfileBucket | None:
        """Busiest bucket; the earliest one on a tie, since series is ascending."""
        # max(..., default=None) trips a ty overload-resolution bug that
        # infers the lambda's parameter as IpProfileBucket | None.
        if not self.series:
            return None
        return max(self.series, key=lambda b: b.hits)


_WINDOW = (
    "WHERE ip_address = CAST(:ip AS inet) "
    "AND timestamp >= :start AND timestamp < :end"
)

# GROUPING(quarter, host, url, user_agent) bitmask values:
# bit 3 = quarter (8), bit 2 = host (4), bit 1 = url (2), bit 0 = user_agent (1).
# 15 = (), 7 = (quarter), 11 = (host), 9 = (host, url), 14 = (user_agent).
_GRP_TOTALS = 15
_GRP_QUARTER = 7
_GRP_HOST = 11
_GRP_PATH = 9
_GRP_USER_AGENT = 14


def _rollup_stmt(width: BucketWidth) -> TextClause:
    """Single-scan rollup for totals, distinct paths, series and top-N lists.

    Collapsing five of the access_logs scans (totals, series, hosts, paths and
    user agents) into one GROUPING SETS pass avoids decompressing every
    compressed chunk five times; p95 and ASN remain separate queries. Daily
    buckets roll up UTC 15-minute quarters into local days instead of calling
    time_bucket(tz) on every raw row. Every current IANA zone offset is a
    multiple of 15 minutes, so no quarter straddles a local midnight.
    """
    bucket = (
        "time_bucket('1 day', quarter, CAST(:tz AS TEXT))"
        if width == "daily"
        else f"time_bucket('{_BUCKET_INTERVAL[width]}', quarter)"
    )
    return text(f"""
        WITH agg AS MATERIALIZED (
            SELECT
                GROUPING(quarter, host, url, user_agent) AS grp,
                quarter,
                host,
                url,
                user_agent,
                COUNT(*) AS hits,
                COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS status_2xx,
                COUNT(*) FILTER (WHERE status_code >= 300 AND status_code < 400) AS status_3xx,
                COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS status_4xx,
                COUNT(*) FILTER (WHERE status_code >= 500 AND status_code < 600) AS status_5xx,
                COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits,
                COALESCE(SUM(bytes_sent), 0) AS total_bytes,
                COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS timed_requests,
                AVG(request_time) FILTER (WHERE {LATENCY_FILTER}) AS avg_request_time,
                MIN(timestamp) AS first_seen,
                MAX(timestamp) AS last_seen
            FROM (
                SELECT
                    time_bucket('15 minutes', timestamp) AS quarter,
                    timestamp,
                    status_code,
                    bytes_sent,
                    request_time,
                    host,
                    url,
                    user_agent
                FROM access_logs
                {_WINDOW}
            ) sub
            GROUP BY GROUPING SETS ((), (quarter), (host), (host, url), (user_agent))
        ),
        series_rows AS (
            SELECT
                {bucket} AS bucket,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(SUM(error_hits) AS BIGINT) AS error_hits
            FROM agg
            WHERE grp = {_GRP_QUARTER}
            GROUP BY bucket
        ),
        host_rows AS (
            SELECT host, hits, error_hits
            FROM agg
            WHERE grp = {_GRP_HOST}
            ORDER BY hits DESC, host NULLS LAST
            LIMIT :host_limit
        ),
        path_rows AS (
            SELECT host, url, hits, error_hits
            FROM agg
            WHERE grp = {_GRP_PATH} AND url IS NOT NULL
            ORDER BY hits DESC, host NULLS LAST, url
            LIMIT :path_limit
        ),
        ua_rows AS (
            SELECT user_agent, hits
            FROM agg
            WHERE grp = {_GRP_USER_AGENT} AND user_agent IS NOT NULL
            ORDER BY hits DESC, user_agent
            LIMIT :ua_limit
        )
        SELECT
            t.hits AS total_requests,
            t.status_2xx,
            t.status_3xx,
            t.status_4xx,
            t.status_5xx,
            t.total_bytes,
            t.timed_requests,
            t.avg_request_time,
            t.first_seen,
            t.last_seen,
            (SELECT COUNT(DISTINCT url) FROM agg WHERE grp = {_GRP_PATH} AND url IS NOT NULL) AS distinct_paths,
            (
                SELECT COALESCE(
                    json_agg(
                        json_build_object('bucket', bucket, 'hits', hits, 'error_hits', error_hits)
                        ORDER BY bucket
                    ),
                    '[]'::json
                )
                FROM series_rows
            ) AS series,
            (
                SELECT COALESCE(
                    json_agg(
                        json_build_object('host', host, 'hits', hits, 'error_hits', error_hits)
                        ORDER BY hits DESC, host NULLS LAST
                    ),
                    '[]'::json
                )
                FROM host_rows
            ) AS hosts,
            (
                SELECT COALESCE(
                    json_agg(
                        json_build_object('host', host, 'url', url, 'hits', hits, 'error_hits', error_hits)
                        ORDER BY hits DESC, host NULLS LAST, url
                    ),
                    '[]'::json
                )
                FROM path_rows
            ) AS paths,
            (
                SELECT COALESCE(
                    json_agg(
                        json_build_object('user_agent', user_agent, 'hits', hits)
                        ORDER BY hits DESC, user_agent
                    ),
                    '[]'::json
                )
                FROM ua_rows
            ) AS user_agents
        FROM agg t
        WHERE t.grp = {_GRP_TOTALS}
    """)


_P95 = text(f"""
    SELECT PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY request_time) AS p95_request_time
    FROM access_logs
    {_WINDOW}
      AND {LATENCY_FILTER}
      AND request_time IS NOT NULL
""")

# created_at, not log_timestamp: malformed lines often carry no parsable
# timestamp. The summary card counts them the same way.
_MALFORMED = text("""
    SELECT COUNT(*)
    FROM access_log_debug
    WHERE ip_address = CAST(:ip AS inet)
      AND is_malformed
      AND created_at >= :start AND created_at < :end
""")

_ASN = text(f"""
    SELECT autonomous_system_number, autonomous_system_organization
    FROM access_logs
    {_WINDOW}
      AND autonomous_system_number IS NOT NULL
    ORDER BY timestamp DESC
    LIMIT 1
""")


def _proxy_errors_stmt(ip: str):
    """Top problems by lines for the address and its IPv4-mapped twin, with every problem's lines in the window.

    The end bound is inclusive, like the Error Logs Lines filter the inspector links to.
    """
    match, params = ip_match_sql("client_ip", [ip], "error_ip")
    stmt = text(f"""
        WITH per_host AS (
            SELECT problem_key, host, COUNT(*) AS host_lines
            FROM error_logs
            WHERE {match}
              AND timestamp >= :start AND timestamp <= :end
            GROUP BY problem_key, host
        ),
        per_problem AS (
            SELECT problem_key,
                   SUM(host_lines) AS lines,
                   (ARRAY_AGG(host ORDER BY host_lines DESC, host)
                       FILTER (WHERE host IS NOT NULL))[1:{PROXY_ERROR_HOST_LIMIT}] AS hosts,
                   SUM(SUM(host_lines)) OVER () AS total_lines
            FROM per_host
            GROUP BY problem_key
        )
        SELECT error_problems.key,
               error_problems.level,
               error_problems.signature,
               per_problem.lines,
               per_problem.hosts,
               per_problem.total_lines
        FROM per_problem
        JOIN error_problems ON error_problems.key = per_problem.problem_key
        ORDER BY per_problem.lines DESC, error_problems.signature, error_problems.key
        LIMIT :limit
    """)
    return stmt, {**params, "limit": PROXY_ERROR_LIMIT}


class IpProfileRepository:
    """Fetches one IP's access-log rollup, p95 latency, ASN, malformed count and proxy errors."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get_profile(
        self, ip: str, start: datetime, end: datetime, tz: str | None = None
    ) -> IpProfile:
        params = {"ip": ip, "start": start, "end": end}
        profile = IpProfile(granularity=profile_bucket_width(start, end))

        await plan_for_wide_scan(self.session)
        rollup_params: dict = {
            **params,
            "host_limit": HOST_LIMIT,
            "path_limit": PATH_LIMIT,
            "ua_limit": USER_AGENT_LIMIT,
        }
        if profile.granularity == "daily":
            rollup_params["tz"] = postgres_zone_name(tz or "UTC")
        totals = (await self.session.execute(_rollup_stmt(profile.granularity), rollup_params)).one()

        malformed = (await self.session.execute(_MALFORMED, params)).scalar_one()
        profile.malformed_requests = int(malformed)
        await self._load_proxy_errors(profile, ip, start, end)
        if not totals.total_requests:
            return profile

        profile.total_requests = int(totals.total_requests)
        profile.status_2xx = int(totals.status_2xx)
        profile.status_3xx = int(totals.status_3xx)
        profile.status_4xx = int(totals.status_4xx)
        profile.status_5xx = int(totals.status_5xx)
        profile.total_bytes = int(totals.total_bytes)
        profile.timed_requests = int(totals.timed_requests)
        profile.avg_request_time = (
            float(totals.avg_request_time) if totals.avg_request_time is not None else None
        )
        profile.first_seen = totals.first_seen
        profile.last_seen = totals.last_seen
        profile.distinct_paths = int(totals.distinct_paths)

        profile.series = [
            IpProfileBucket(
                timestamp=ensure_utc(datetime.fromisoformat(entry["bucket"])),
                hits=int(entry["hits"]),
                error_hits=int(entry["error_hits"]),
            )
            for entry in (totals.series or [])
        ]
        profile.hosts = [
            IpProfileHost(host=entry["host"], hits=int(entry["hits"]), error_hits=int(entry["error_hits"]))
            for entry in (totals.hosts or [])
        ]
        profile.paths = [
            IpProfilePath(
                host=entry["host"],
                url=entry["url"],
                hits=int(entry["hits"]),
                error_hits=int(entry["error_hits"]),
            )
            for entry in (totals.paths or [])
        ]
        profile.user_agents = [
            IpProfileUserAgent(user_agent=entry["user_agent"], hits=int(entry["hits"]))
            for entry in (totals.user_agents or [])
        ]

        if profile.timed_requests:
            p95 = (await self.session.execute(_P95, params)).scalar_one()
            profile.p95_request_time = float(p95) if p95 is not None else None

        asn_row = (await self.session.execute(_ASN, params)).one_or_none()
        if asn_row is not None:
            profile.asn = int(asn_row.autonomous_system_number)
            profile.asn_organization = asn_row.autonomous_system_organization

        return profile

    async def _load_proxy_errors(self, profile: IpProfile, ip: str, start: datetime, end: datetime) -> None:
        stmt, params = _proxy_errors_stmt(ip)
        rows = (await self.session.execute(stmt, {**params, "start": start, "end": end})).fetchall()
        profile.proxy_errors = [
            IpProfileProblemRow(
                key=row.key,
                level=row.level,
                signature=row.signature,
                lines=int(row.lines),
                hosts=list(row.hosts or []),
            )
            for row in rows
        ]
        profile.total_error_lines = int(rows[0].total_lines) if rows else 0

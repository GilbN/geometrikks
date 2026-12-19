"""Repositories for analytics data access.

Query Routing:
- RAW (hypertables): For time ranges ≤ 24 hours (exact granularity needed)
- Hourly CAGGs: For time ranges > 24 hours and ≤ 30 days
- Daily CAGGs: For time ranges > 30 days

Note: We use hourly CAGGs for up to 30 days because they properly support
real-time aggregation. Daily CAGGs have watermark limitations that can cause
staleness for the current day.

CAGG Structure:
- summary_hourly_stats / summary_daily_stats: Access log metrics (requests, bytes, status codes, latency)
- geo_summary_hourly_stats / geo_summary_daily_stats: Geo metrics with HyperLogLog (events, unique IPs/countries/cities)
- location_hourly_stats / location_daily_stats: Location event counts for map (GeoJSON features)
- ip_location_daily_stats: Per-IP counts by location for top IPs
- url_hourly_stats / url_daily_stats: Top host-and-path pairs by hits, error_hits, total_bytes, total_request_time
- user_agent_hourly_stats / user_agent_daily_stats: Top user agents by hits
- log_ip_{hourly,daily}_stats: Per-IP access-log counts (top IPs/countries/cities, facets)

HyperLogLog sketches enable accurate unique counts across any time range.
For short ranges (≤1 hour), raw table queries provide exact time range results.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from enum import Enum
from ipaddress import IPv4Network, IPv6Network
from typing import TYPE_CHECKING, TypedDict, cast

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.domain.muted_ips.filters import muted_ip_sql
from geometrikks.domain.muted_ips.networks import host_ips_if_all_single
from geometrikks.lib.cagg_coverage import cagg_covered_by_raw
from geometrikks.lib.ip_filters import ip_match_sql
from geometrikks.lib.scan_planning import (
    plan_for_wide_scan,
    reset_bucketed_scan_overrides,
)
from geometrikks.lib.time import ensure_utc, postgres_zone_name
from geometrikks.server.logging import get_logger
from geometrikks.server.timescale import LATENCY_FILTER, latency_filter

if TYPE_CHECKING:
    from sqlalchemy import Row

logger = get_logger(__name__)

class StatsGranularity(Enum):
    """Granularity for query routing."""

    RAW = "raw"  # Raw hypertables (≤ 24 hours) - exact granularity
    HOURLY = "hourly"  # hourly CAGGs (> 24 hours, ≤ 30 days)
    DAILY = "daily"  # daily CAGGs (> 30 days)


def get_stats_granularity(start: datetime, end: datetime) -> StatsGranularity:
    """Determine the optimal query source based on time range duration.

    Routing logic:
    - ≤ 24 hours: RAW (query hypertables for exact granularity)
    - > 24 hours, ≤ 30 days: HOURLY CAGG (real-time aggregation provides fresh data)
    - > 30 days: DAILY CAGG (some staleness acceptable for long ranges)

    Note: We use hourly CAGG for up to 30 days because daily CAGGs can't
    do real-time aggregation for the current day (watermark is at next day).

    Args:
        start: Start of time range.
        end: End of time range.

    Returns:
        StatsGranularity indicating which source to query.
    """
    duration = end - start

    if duration <= timedelta(hours=24):
        return StatsGranularity.RAW
    elif duration <= timedelta(days=30):
        return StatsGranularity.HOURLY
    return StatsGranularity.DAILY


def use_local_days(
    granularity: StatsGranularity,
    start: datetime,
    end: datetime,
    tz: str | None,
) -> bool:
    """True when daily buckets should be local days in ``tz``.

    Daily buckets in a non-UTC zone can only be assembled from hourly source
    data. Ranges that route to the daily CAGGs (> 30 days) keep UTC day
    buckets: hourly CAGG retention is not guaranteed to reach that far back,
    and the daily CAGGs are baked as UTC days.
    """
    return (
        granularity == StatsGranularity.DAILY
        and tz is not None
        and tz != "UTC"
        and get_stats_granularity(start, end) != StatsGranularity.DAILY
    )


def _optional_float(value: object) -> float | None:
    """A timing aggregate is None when the range had no measured rows."""
    return float(cast("float", value)) if value is not None else None


def latency_col(new: str, old: str, *, count: str = "latency_requests") -> str:
    """Read a latency column with a fallback for buckets that predate it.

    Keyed on the count column, not the value: a post-upgrade bucket holding
    only WebSocket rows has a count of 0 and a legitimately NULL figure, and
    must not fall back to the unfiltered one. Buckets older than the raw
    retention window never get the new columns (their raw rows are gone) and
    keep reading their pre-upgrade, unfiltered figures.
    """
    return f"CASE WHEN {count} IS NULL THEN {old} ELSE {new} END"


# Summary CAGG reads. The count chains through every upgrade generation:
# latency_requests (this one), timed_requests (nullable timings), and the
# bucket total for buckets that predate both and averaged over every row.
LATENCY_COUNT = "COALESCE(latency_requests, timed_requests, total_requests)"
LATENCY_AVG = latency_col("avg_latency", "avg_request_time")
LATENCY_MAX = latency_col("max_latency", "max_request_time")
LATENCY_PCT = latency_col("latency_pct_agg", "pct_agg")
# URL CAGG reads, same chain over hits.
URL_LATENCY_HITS = "COALESCE(latency_hits, timed_hits, hits)"
URL_LATENCY_TOTAL = latency_col("total_latency", "total_request_time", count="latency_hits")


@dataclass
class SummaryStatsRow:
    """A row from summary stats CAGGs."""

    bucket: datetime
    total_requests: int
    total_bytes: int
    status_2xx: int
    status_3xx: int
    status_4xx: int
    status_5xx: int
    avg_request_time: float | None
    max_request_time: float | None
    p50_request_time: float | None
    p95_request_time: float | None
    p99_request_time: float | None
    timed_requests: int = 0


@dataclass
class SummaryStats:
    """Aggregated summary statistics for a time period."""

    # Access log metrics
    total_log_records: int
    total_bytes: int
    avg_bytes_per_request: float
    status_2xx: int
    status_3xx: int
    status_4xx: int
    status_5xx: int
    avg_request_time: float | None
    max_request_time: float | None
    p50_request_time: float | None
    p95_request_time: float | None
    p99_request_time: float | None
    error_rate: float

    # Geo metrics (from HyperLogLog)
    total_geo_records: int
    unique_ips: int
    unique_countries: int
    unique_cities: int

    # Optional fields for backwards compatibility
    malformed_requests: int = 0
    timed_requests: int = 0

    @property
    def total_bytes_sent(self) -> int:
        """Alias for total_bytes (backwards compatibility)."""
        return self.total_bytes


class SummaryStatsRepository:
    """Repository for querying summary statistics from CAGGs.

    Combines data from:
    - summary_hourly_stats / summary_daily_stats: Access log metrics
    - geo_summary_hourly_stats / geo_summary_daily_stats: Geo metrics with HyperLogLog
    """

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def latest_event_at(self, start: datetime, end: datetime) -> datetime | None:
        """Latest retained access-log event time in the inclusive/exclusive range."""
        result = await self.session.execute(
            text("SELECT max(timestamp) FROM access_logs WHERE timestamp >= :start AND timestamp < :end"),
            {"start": start, "end": end},
        )
        return result.scalar_one()

    async def get_summary(
        self,
        start: datetime,
        end: datetime,
        *,
        include_percentiles: bool = True,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> SummaryStats | None:
        """Get combined summary stats for a time range.

        Hiding muted IPs requires raw rows. Otherwise the range decides the source:
        - ≤ 24 hours: RAW hypertables (exact granularity)
        - > 24 hours, ≤ 30 days: hourly CAGGs with HyperLogLog
        - > 30 days: daily CAGGs with HyperLogLog

        Args:
            start: Start datetime.
            end: End datetime.
            include_percentiles: Compute p50/p95/p99 latency percentiles.
                Callers that discard percentiles pass False to avoid sorting
                raw rows or merging percentile sketches.
        Returns:
            SummaryStats or None if no data.
        Raises:
            ValueError: If start or end are not timezone-aware datetimes.
        """
        if not isinstance(start, datetime) or not isinstance(end, datetime):
            raise ValueError("start and end must be datetime instances")
        if not start.tzinfo or not end.tzinfo:
            raise ValueError("start and end must be timezone-aware")

        granularity = StatsGranularity.RAW if muted_networks else get_stats_granularity(start, end)

        logger.debug(f"Fetching summary stats from {granularity.value} source for range {start} to {end}")

        if granularity == StatsGranularity.RAW:
            return await self._get_summary_from_raw(
                start, end, include_percentiles=include_percentiles, muted_networks=muted_networks
            )
        else:
            return await self._get_summary_from_cagg(
                start, end, granularity, include_percentiles=include_percentiles
            )

    async def _get_summary_from_raw(
        self,
        start: datetime,
        end: datetime,
        *,
        include_percentiles: bool = True,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> SummaryStats | None:
        """Get summary stats by querying raw hypertables.

        Provides exact time range granularity for short ranges.
        """
        return await LiveStatsRepository(self.session).get_summary(
            start, end, include_percentiles=include_percentiles, muted_networks=muted_networks
        )

    async def _get_summary_from_cagg(
        self,
        start: datetime,
        end: datetime,
        granularity: StatsGranularity,
        *,
        include_percentiles: bool = True,
    ) -> SummaryStats | None:
        """Get summary stats from continuous aggregates.

        Uses HyperLogLog rollup for accurate unique counts.
        """
        summary_table = f"summary_{granularity.value}_stats"
        geo_table = f"geo_summary_{granularity.value}_stats"
        bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

        outer_pct_cols = (
            ",\n                log.p50_request_time,\n                log.p95_request_time,\n                log.p99_request_time"
            if include_percentiles
            else ""
        )
        inner_pct_cols = (
            f""",
                    approx_percentile(0.50, rollup({LATENCY_PCT})) AS p50_request_time,
                    approx_percentile(0.95, rollup({LATENCY_PCT})) AS p95_request_time,
                    approx_percentile(0.99, rollup({LATENCY_PCT})) AS p99_request_time"""
            if include_percentiles
            else ""
        )

        # Combined query for access log, geo metrics, and malformed requests
        # Floor start time to bucket boundary for CAGG queries
        # LATENCY_*: buckets older than the raw retention window never got the
        # latency columns (the rows needed to recount them are gone); they
        # keep their unfiltered figures, and every row of theirs counts as
        # timed. See latency_col.
        stmt = text(f"""
            SELECT
                log.total_log_records,
                log.total_bytes,
                log.status_2xx,
                log.status_3xx,
                log.status_4xx,
                log.status_5xx,
                log.timed_requests,
                log.avg_request_time,
                log.max_request_time{outer_pct_cols},
                geo.total_geo_records,
                geo.unique_ips,
                geo.unique_countries,
                geo.unique_cities,
                mal.malformed_requests
            FROM (
                SELECT
                    CAST(COALESCE(SUM(total_requests), 0) AS BIGINT) AS total_log_records,
                    COALESCE(SUM(total_bytes), 0) AS total_bytes,
                    CAST(COALESCE(SUM(status_2xx), 0) AS BIGINT) AS status_2xx,
                    CAST(COALESCE(SUM(status_3xx), 0) AS BIGINT) AS status_3xx,
                    CAST(COALESCE(SUM(status_4xx), 0) AS BIGINT) AS status_4xx,
                    CAST(COALESCE(SUM(status_5xx), 0) AS BIGINT) AS status_5xx,
                    COALESCE(SUM({LATENCY_COUNT}), 0) AS timed_requests,
                    SUM({LATENCY_AVG} * {LATENCY_COUNT})
                        / NULLIF(SUM({LATENCY_COUNT}), 0) AS avg_request_time,
                    MAX({LATENCY_MAX}) AS max_request_time{inner_pct_cols}
                FROM {summary_table}
                WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                AND bucket < :end
            ) log
            CROSS JOIN (
                SELECT
                    CAST(COALESCE(SUM(total_events), 0) AS BIGINT) AS total_geo_records,
                    COALESCE(distinct_count(rollup(hll_ips)), 0) AS unique_ips,
                    COALESCE(distinct_count(rollup(hll_countries)), 0) AS unique_countries,
                    COALESCE(distinct_count(rollup(hll_cities)), 0) AS unique_cities
                FROM {geo_table}
                WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                AND bucket < :end
            ) geo
            CROSS JOIN (
                SELECT COALESCE(COUNT(*), 0) AS malformed_requests
                FROM access_log_debug
                WHERE created_at >= :start AND created_at < :end
                AND is_malformed = true
            ) mal
        """)

        result = await self.session.execute(stmt, {"start": start, "end": end})
        row = result.one_or_none()

        if row is None or not (row.total_log_records or row.total_geo_records or row.malformed_requests):
            return None

        total_errors = row.status_4xx + row.status_5xx
        error_rate = total_errors / row.total_log_records if row.total_log_records > 0 else 0.0
        avg_bytes = float(row.total_bytes) / float(row.total_log_records) if row.total_log_records > 0 else 0.0

        return SummaryStats(
            total_log_records=row.total_log_records,
            total_bytes=int(row.total_bytes),
            avg_bytes_per_request=avg_bytes,
            status_2xx=row.status_2xx,
            status_3xx=row.status_3xx,
            status_4xx=row.status_4xx,
            status_5xx=row.status_5xx,
            timed_requests=int(row.timed_requests),
            avg_request_time=_optional_float(row.avg_request_time),
            max_request_time=_optional_float(row.max_request_time),
            p50_request_time=_optional_float(row.p50_request_time) if include_percentiles else None,
            p95_request_time=_optional_float(row.p95_request_time) if include_percentiles else None,
            p99_request_time=_optional_float(row.p99_request_time) if include_percentiles else None,
            error_rate=error_rate,
            total_geo_records=row.total_geo_records,
            unique_ips=row.unique_ips,
            unique_countries=row.unique_countries,
            unique_cities=row.unique_cities,
            malformed_requests=row.malformed_requests,
        )

    async def get_malformed_time_series(
        self, start: datetime, end: datetime, *, granularity: StatsGranularity, tz: str | None,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> list[tuple[datetime, int]]:
        """Count malformed lines by storage time, including lines with no parsed timestamp."""
        local_days = use_local_days(granularity, start, end, tz) or (
            bool(muted_networks) and granularity == StatsGranularity.DAILY
        )
        zone = postgres_zone_name(tz) if tz and local_days else None
        if zone:
            bucket = "time_bucket('1 day', created_at, CAST(:tz AS TEXT))"
        elif granularity == StatsGranularity.DAILY:
            bucket = "time_bucket('1 day', created_at)"
        else:
            bucket = "time_bucket('1 hour', created_at)"
        muted_sql, params = muted_ip_sql(muted_networks)
        result = await self.session.execute(
            text(f"""
                SELECT {bucket} AS bucket, COUNT(*) AS malformed_requests
                FROM access_log_debug
                WHERE created_at >= :start AND created_at < :end AND is_malformed {muted_sql}
                GROUP BY 1 ORDER BY 1
            """),
            {"start": start, "end": end, "tz": zone, **params},
        )
        return [(ensure_utc(row.bucket), row.malformed_requests) for row in result]

    async def get_time_series(
        self,
        start: datetime,
        end: datetime,
        granularity: StatsGranularity | None = None,
        tz: str | None = None,
    ) -> Sequence[SummaryStatsRow]:
        """Get time series data for charts.

        Args:
            start: Start datetime.
            end: End datetime.
            granularity: Explicit bucket granularity override. None auto-routes
                via get_stats_granularity (RAW is clamped to HOURLY).
            tz: IANA timezone for daily buckets. When set (and non-UTC), daily
                buckets are local days rolled up from the hourly CAGG; ranges
                routed to the daily CAGGs keep UTC days (see use_local_days).

        Returns:
            List of SummaryStatsRow ordered by bucket ascending.
        """
        if granularity is None:
            granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW:
            granularity = StatsGranularity.HOURLY  # no raw CAGG; hourly + real-time agg covers <=24h

        local_tz = postgres_zone_name(tz) if tz is not None and use_local_days(granularity, start, end, tz) else None
        if local_tz is not None:
            # Local days assembled from hourly buckets: counts sum, sketches
            # merge via rollup(), and the mean is weighted by the timed rows
            # of each hour, so hours with unmeasured requests do not dilute
            # it. Buckets predating a count column fall back through
            # LATENCY_COUNT and weigh in with what they were averaged over.
            # GROUP BY 1: a bare "bucket" would resolve to the source column.
            stmt = text(f"""
                SELECT
                    time_bucket('1 day', bucket, CAST(:tz AS TEXT)) AS bucket,
                    CAST(SUM(total_requests) AS BIGINT) AS total_requests,
                    CAST(COALESCE(SUM(total_bytes), 0) AS BIGINT) AS total_bytes,
                    CAST(SUM(status_2xx) AS BIGINT) AS status_2xx,
                    CAST(SUM(status_3xx) AS BIGINT) AS status_3xx,
                    CAST(SUM(status_4xx) AS BIGINT) AS status_4xx,
                    CAST(SUM(status_5xx) AS BIGINT) AS status_5xx,
                    CAST(COALESCE(SUM({LATENCY_COUNT}), 0) AS BIGINT) AS timed_requests,
                    SUM({LATENCY_AVG} * {LATENCY_COUNT})
                        / NULLIF(SUM({LATENCY_COUNT}), 0) AS avg_request_time,
                    MAX({LATENCY_MAX}) AS max_request_time,
                    approx_percentile(0.50, rollup({LATENCY_PCT})) AS p50_request_time,
                    approx_percentile(0.95, rollup({LATENCY_PCT})) AS p95_request_time,
                    approx_percentile(0.99, rollup({LATENCY_PCT})) AS p99_request_time
                FROM summary_hourly_stats
                WHERE bucket >= time_bucket('1 day', CAST(:start AS timestamptz), CAST(:tz AS TEXT))
                  AND bucket < :end
                GROUP BY 1
                ORDER BY 1 ASC
            """)
            params: dict = {"start": start, "end": end, "tz": local_tz}
        else:
            table = f"summary_{granularity.value}_stats"
            bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

            stmt = text(f"""
                SELECT
                    bucket,
                    total_requests,
                    total_bytes,
                    status_2xx,
                    status_3xx,
                    status_4xx,
                    status_5xx,
                    {LATENCY_COUNT} AS timed_requests,
                    {LATENCY_AVG} AS avg_request_time,
                    {LATENCY_MAX} AS max_request_time,
                    approx_percentile(0.50, {LATENCY_PCT}) AS p50_request_time,
                    approx_percentile(0.95, {LATENCY_PCT}) AS p95_request_time,
                    approx_percentile(0.99, {LATENCY_PCT}) AS p99_request_time
                FROM {table}
                WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                  AND bucket < :end
                ORDER BY bucket ASC
            """)
            params = {"start": start, "end": end}

        result = await self.session.execute(stmt, params)
        rows = result.fetchall()

        return [
            SummaryStatsRow(
                bucket=row.bucket,
                total_requests=row.total_requests or 0,
                total_bytes=int(row.total_bytes or 0),
                status_2xx=row.status_2xx or 0,
                status_3xx=row.status_3xx or 0,
                status_4xx=row.status_4xx or 0,
                status_5xx=row.status_5xx or 0,
                timed_requests=int(row.timed_requests or 0),
                avg_request_time=_optional_float(row.avg_request_time),
                max_request_time=_optional_float(row.max_request_time),
                p50_request_time=_optional_float(row.p50_request_time),
                p95_request_time=_optional_float(row.p95_request_time),
                p99_request_time=_optional_float(row.p99_request_time),
            )
            for row in rows
        ]

    async def get_geo_time_series(
        self,
        start: datetime,
        end: datetime,
        granularity: StatsGranularity | None = None,
        tz: str | None = None,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> Sequence[dict]:
        """Get geo event time series data for charts.

        Returns per-bucket counts and unique metrics (via HyperLogLog).

        Args:
            start: Start datetime.
            end: End datetime.
            granularity: Explicit bucket granularity override. None auto-routes
                via get_stats_granularity (RAW is clamped to HOURLY).
            tz: IANA timezone for daily buckets (see get_time_series).

        Returns:
            List of dicts with bucket, total_events, unique_ips, unique_countries, unique_cities.
        """
        if granularity is None:
            granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW:
            granularity = StatsGranularity.HOURLY  # no raw CAGG; hourly + real-time agg covers <=24h

        local_tz = postgres_zone_name(tz) if tz is not None and use_local_days(granularity, start, end, tz) else None
        if muted_networks:
            await plan_for_wide_scan(self.session)
            muted_sql, params = muted_ip_sql(muted_networks)
            params.update(start=start, end=end)
            if granularity == StatsGranularity.HOURLY:
                bucket = "time_bucket('1 hour', ge.timestamp)"
            elif tz:
                bucket = "time_bucket('1 day', ge.timestamp, CAST(:tz AS TEXT))"
                params["tz"] = postgres_zone_name(tz)
            else:
                bucket = "time_bucket('1 day', ge.timestamp)"
            stmt = text(f"""
                SELECT {bucket} AS bucket, COUNT(*) AS total_events,
                       COUNT(DISTINCT ge.ip_address) AS unique_ips,
                       COUNT(DISTINCT gl.country_code) AS unique_countries,
                       COUNT(DISTINCT gl.city) AS unique_cities
                FROM geo_events ge JOIN geo_locations gl ON gl.id = ge.location_id
                WHERE ge.timestamp >= :start AND ge.timestamp < :end {muted_sql}
                GROUP BY 1 ORDER BY 1
            """)
        elif local_tz is not None:
            # GROUP BY 1: a bare "bucket" would resolve to the source column.
            stmt = text("""
                SELECT
                    time_bucket('1 day', bucket, CAST(:tz AS TEXT)) AS bucket,
                    CAST(SUM(total_events) AS BIGINT) AS total_events,
                    distinct_count(rollup(hll_ips)) AS unique_ips,
                    distinct_count(rollup(hll_countries)) AS unique_countries,
                    distinct_count(rollup(hll_cities)) AS unique_cities
                FROM geo_summary_hourly_stats
                WHERE bucket >= time_bucket('1 day', CAST(:start AS timestamptz), CAST(:tz AS TEXT))
                  AND bucket < :end
                GROUP BY 1
                ORDER BY 1 ASC
            """)
            params = {"start": start, "end": end, "tz": local_tz}
        else:
            table = f"geo_summary_{granularity.value}_stats"
            bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

            stmt = text(f"""
                SELECT
                    bucket,
                    total_events,
                    distinct_count(hll_ips) AS unique_ips,
                    distinct_count(hll_countries) AS unique_countries,
                    distinct_count(hll_cities) AS unique_cities
                FROM {table}
                WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                  AND bucket < :end
                ORDER BY bucket ASC
            """)
            params = {"start": start, "end": end}

        result = await self.session.execute(stmt, params)
        return [dict(row._mapping) for row in result.fetchall()]

    async def get_cumulative_time_series(
        self,
        start: datetime,
        end: datetime,
    ) -> Sequence[dict]:
        """Get cumulative time series data for area charts.

        Returns running totals for geo events, access logs, and bytes
        that reset at the start of the selected time range.

        Routes to optimal source based on time range:
        - ≤ 24 hours: RAW tables (access_logs, geo_events) bucketed by hour
        - > 24 hours, ≤ 30 days: hourly CAGGs
        - > 30 days: daily CAGGs

        Args:
            start: Start datetime.
            end: End datetime.

        Returns:
            List of dicts with timestamp and cumulative values.
        """
        if not isinstance(start, datetime) or not isinstance(end, datetime):
            raise ValueError("start and end must be datetime instances")
        if not start.tzinfo or not end.tzinfo:
            raise ValueError("start and end must be timezone-aware")

        granularity = get_stats_granularity(start, end)

        logger.debug(f"Fetching cumulative time series from {granularity.value} source for range {start} to {end}")

        if granularity == StatsGranularity.RAW:
            # Query raw tables with time_bucket for ≤24h ranges
            stmt = text("""
                WITH hourly_access AS (
                    SELECT
                        time_bucket('1 hour', timestamp) AS bucket,
                        COUNT(*) AS access_logs,
                        COALESCE(SUM(bytes_sent), 0) AS bytes
                    FROM access_logs
                    WHERE timestamp >= :start AND timestamp < :end
                    GROUP BY bucket
                ),
                hourly_geo AS (
                    SELECT
                        time_bucket('1 hour', timestamp) AS bucket,
                        COUNT(*) AS geo_events
                    FROM geo_events
                    WHERE timestamp >= :start AND timestamp < :end
                    GROUP BY bucket
                ),
                combined AS (
                    SELECT
                        COALESCE(a.bucket, g.bucket) AS bucket,
                        COALESCE(a.access_logs, 0) AS access_logs,
                        COALESCE(a.bytes, 0) AS bytes,
                        COALESCE(g.geo_events, 0) AS geo_events
                    FROM hourly_access a
                    FULL OUTER JOIN hourly_geo g ON a.bucket = g.bucket
                )
                SELECT
                    bucket AS timestamp,
                    SUM(geo_events) OVER (ORDER BY bucket) AS cumulative_geo_events,
                    SUM(access_logs) OVER (ORDER BY bucket) AS cumulative_access_logs,
                    SUM(bytes) OVER (ORDER BY bucket) AS cumulative_bytes
                FROM combined
                ORDER BY bucket ASC
            """)
        else:
            # Query CAGGs for longer ranges
            summary_table = f"summary_{granularity.value}_stats"
            geo_table = f"geo_summary_{granularity.value}_stats"
            bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

            stmt = text(f"""
                WITH summary_data AS (
                    SELECT
                        bucket,
                        COALESCE(total_requests, 0) AS access_logs,
                        COALESCE(total_bytes, 0) AS bytes
                    FROM {summary_table}
                    WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                      AND bucket < :end
                ),
                geo_data AS (
                    SELECT
                        bucket,
                        COALESCE(total_events, 0) AS geo_events
                    FROM {geo_table}
                    WHERE bucket >= time_bucket('{bucket_interval}', CAST(:start AS timestamptz))
                      AND bucket < :end
                ),
                combined AS (
                    SELECT
                        COALESCE(s.bucket, g.bucket) AS bucket,
                        COALESCE(s.access_logs, 0) AS access_logs,
                        COALESCE(s.bytes, 0) AS bytes,
                        COALESCE(g.geo_events, 0) AS geo_events
                    FROM summary_data s
                    FULL OUTER JOIN geo_data g ON s.bucket = g.bucket
                )
                SELECT
                    bucket AS timestamp,
                    SUM(geo_events) OVER (ORDER BY bucket) AS cumulative_geo_events,
                    SUM(access_logs) OVER (ORDER BY bucket) AS cumulative_access_logs,
                    SUM(bytes) OVER (ORDER BY bucket) AS cumulative_bytes
                FROM combined
                ORDER BY bucket ASC
            """)

        result = await self.session.execute(stmt, {"start": start, "end": end})
        return [dict(row._mapping) for row in result.fetchall()]

    async def _prepare_stitched_cagg_read(
        self,
        start: datetime,
        end: datetime,
        *,
        cagg_prefix: str,
        filters: AnalyticsFilters,
        allow_hosts: bool = False,
        muted_daily_only: bool = False,
    ) -> tuple[StatsGranularity, str, _StitchWindow, list[str] | None] | None:
        """Resolve CAGG table, stitch bounds, and optional muted host IPs, or None to use raw.

        Returns ``None`` whenever the range is ``RAW``, an unsupported filter is
        active, a muted CIDR subnet is present, or raw chunks do not cover the
        CAGG window (or hourly CAGGs expired before raw retention).
        """
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW:
            return None
        if allow_hosts:
            if not filters.hosts_and_muted_only():
                return None
        elif filters.is_active() and filters.only_muted_host_ips() is None:
            return None

        muted_ips: list[str] | None = None
        if filters.effective_muted_networks:
            if muted_daily_only and granularity != StatsGranularity.DAILY:
                return None
            muted_ips = host_ips_if_all_single(filters.effective_muted_networks)
            if muted_ips is None:
                return None

        table = f"{cagg_prefix}_{granularity.value}_stats"
        stitch = _stitch_params(start, end, granularity)
        if muted_ips is not None:
            step = timedelta(days=1) if granularity == StatsGranularity.DAILY else timedelta(hours=1)
            covered = await cagg_covered_by_raw(
                self.session,
                cagg_table=table,
                raw_table="access_logs",
                a_start=stitch["a_start"],
                a_end=stitch["a_end"],
                step=step,
                require_cagg_covers_raw=(granularity == StatsGranularity.HOURLY),
            )
            if not covered:
                return None
        return granularity, table, stitch, muted_ips

    async def get_top_urls(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopUrlRow]:
        """Top host-and-path pairs by hits: stitched url CAGG read above 24h, raw otherwise.

        The url CAGGs carry a host column, so a filter on hosts alone, include
        or exclude, stays on the stitched read. On daily ranges (> 30d),
        single-host muted lists (alone or combined with hosts) also stay on
        the CAGG path while raw chunks still cover the window, subtracting a
        Bloom-filtered scan of the muted hosts. Hourly ranges (<= 30d) with
        muted IPs stay on raw ``access_logs``, where compressed chunks beat
        unpruned ``url_hourly_stats`` plus a second scan. Country, city, IP,
        ASN and CIDR-subnet muted filters force the raw path. With two or more
        different hosts in the filter, paths are ranked across those hosts and
        every row has a null host.
        """
        filters = filters or AnalyticsFilters()
        prepared = await self._prepare_stitched_cagg_read(
            start,
            end,
            cagg_prefix="url",
            filters=filters,
            allow_hosts=True,
            muted_daily_only=True,
        )
        if prepared is None:
            return await LiveStatsRepository(self.session).get_top_urls(
                start, end, limit, filters=filters
            )
        granularity, table, stitch, muted_ips = prepared
        host_filter_sql, host_filter_params = replace(filters, muted_networks=None).sql_conditions()
        host_select, group_by, order_by = _top_url_grouping(filters)
        await plan_for_wide_scan(self.session)

        query_params: dict[str, object] = {**stitch, "limit": limit, **host_filter_params}
        if muted_ips is not None:
            query_params["muted_ips"] = muted_ips

        bucket_count = (
            math.ceil((stitch["a_end"] - stitch["a_start"]) / timedelta(days=1))
            if granularity == StatsGranularity.DAILY and limit > 0 and not filters.merges_hosts()
            else 0
        )
        pruning_cte = ""
        cagg_url_filter = ""
        raw_url_filter = "AND al.url IS NOT NULL"
        if bucket_count > 0:
            min_hits = _TOP_URL_PRUNE_MIN_BUCKET_HITS
            max_light = min_hits - 1
            pruning_cte = _daily_top_url_pruning_cte(
                table=table,
                filter_sql=host_filter_sql,
                has_muted=(muted_ips is not None),
            )
            cagg_url_filter = (
                "AND (NOT EXISTS (SELECT 1 FROM surviving) "
                "OR s.url = ANY(ARRAY(SELECT url FROM surviving)))"
            )
            raw_url_filter = (
                "AND al.url IS NOT NULL "
                "AND (NOT EXISTS (SELECT 1 FROM surviving) "
                "OR al.url = ANY(ARRAY(SELECT url FROM surviving)))"
            )
            query_params.update(
                {
                    "min_bucket_hits": min_hits,
                    "cutoff_offset": limit - 1,
                    "max_buckets": bucket_count,
                    "max_light_bucket_hits": max_light,
                    "max_unseen_hits": bucket_count * max_light,
                    "max_candidates": _TOP_URL_PRUNE_MAX_CANDIDATES,
                    "max_candidates_plus_one": _TOP_URL_PRUNE_MAX_CANDIDATES + 1,
                }
            )

        muted_leg = (
            f"""
                UNION ALL
                SELECT al.host, al.url, CAST(-1 AS BIGINT),
                       CAST(-((al.request_time IS NOT NULL AND {latency_filter("al.")})::int) AS BIGINT),
                       CAST(-((al.status_code >= 400)::int) AS BIGINT), -al.bytes_sent,
                       CASE WHEN {latency_filter("al.")} THEN -al.request_time END
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :end
                  AND al.ip_address = ANY(CAST(:muted_ips AS inet[]))
                  {raw_url_filter}"""
            if muted_ips is not None
            else ""
        )
        having_sql = "HAVING SUM(hits) > 0" if muted_ips is not None else ""
        # URL_LATENCY_*: the fallback chain reads the older columns when a
        # bucket's latency count is NULL; see latency_col. The host rebuild
        # discarded every URL bucket older than the raw window, so today
        # none is NULL here, and the chain stays for the next in-place
        # column generation.
        stmt = text(f"""
            WITH {pruning_cte}combined AS (
                SELECT s.host, s.url, s.hits, {URL_LATENCY_HITS} AS timed_hits,
                       s.error_hits, s.total_bytes, {URL_LATENCY_TOTAL} AS total_request_time
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                {cagg_url_filter}
                UNION ALL
                SELECT al.host, al.url, CAST(1 AS BIGINT),
                       CAST((al.request_time IS NOT NULL AND {latency_filter("al.")})::int AS BIGINT),
                       CAST((al.status_code >= 400)::int AS BIGINT), al.bytes_sent,
                       CASE WHEN {latency_filter("al.")} THEN al.request_time END
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :a_start
                  {raw_url_filter}
                UNION ALL
                SELECT al.host, al.url, CAST(1 AS BIGINT),
                       CAST((al.request_time IS NOT NULL AND {latency_filter("al.")})::int AS BIGINT),
                       CAST((al.status_code >= 400)::int AS BIGINT), al.bytes_sent,
                       CASE WHEN {latency_filter("al.")} THEN al.request_time END
                FROM access_logs al
                WHERE al.timestamp >= :a_end AND al.timestamp < :end
                  {raw_url_filter}{muted_leg}
            )
            SELECT
                {host_select},
                url,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(GREATEST(0, COALESCE(SUM(timed_hits), 0)) AS BIGINT) AS timed_hits,
                CAST(GREATEST(0, SUM(error_hits)) AS BIGINT) AS error_hits,
                CAST(GREATEST(0, COALESCE(SUM(total_bytes), 0)) AS BIGINT) AS total_bytes,
                CASE
                    WHEN SUM(timed_hits) > 0 AND SUM(total_request_time) IS NOT NULL
                    THEN GREATEST(CAST(0 AS DOUBLE PRECISION), SUM(total_request_time)) / SUM(timed_hits)
                END AS avg_request_time
            FROM combined
            WHERE true {host_filter_sql}
            GROUP BY {group_by}
            {having_sql}
            ORDER BY {order_by}
            LIMIT :limit
        """)
        result = await self.session.execute(stmt, query_params)
        return [
            TopUrlRow(
                host=row.host,
                url=row.url,
                hits=row.hits,
                error_hits=row.error_hits,
                total_bytes=row.total_bytes,
                timed_hits=row.timed_hits,
                avg_request_time=_optional_float(row.avg_request_time),
            )
            for row in result.fetchall()
        ]

    async def get_top_user_agents(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopUserAgentRow]:
        """Top user agents by hits: stitched CAGG read above 24h, raw otherwise.

        Most active filters force the raw path (no dims on the UA CAGGs).
        Single-host muted lists stay on the CAGG path while raw chunks still
        cover the window, subtracting a Bloom-filtered scan of the muted hosts.
        """
        filters = filters or AnalyticsFilters()
        prepared = await self._prepare_stitched_cagg_read(
            start, end, cagg_prefix="user_agent", filters=filters
        )
        if prepared is None:
            return await LiveStatsRepository(self.session).get_top_user_agents(
                start, end, limit, filters=filters
            )
        _, table, stitch, muted_ips = prepared
        if muted_ips is not None:
            await plan_for_wide_scan(self.session)
        muted_leg = (
            """
                UNION ALL
                SELECT al.user_agent, CAST(-1 AS BIGINT)
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :end
                  AND al.user_agent IS NOT NULL
                  AND al.ip_address = ANY(CAST(:muted_ips AS inet[]))"""
            if muted_ips is not None
            else ""
        )
        having_sql = "HAVING SUM(hits) > 0" if muted_ips is not None else ""
        stmt = text(f"""
            WITH combined AS (
                SELECT s.user_agent, s.hits
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                UNION ALL
                SELECT al.user_agent, CAST(1 AS BIGINT)
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :a_start
                  AND al.user_agent IS NOT NULL
                UNION ALL
                SELECT al.user_agent, CAST(1 AS BIGINT)
                FROM access_logs al
                WHERE al.timestamp >= :a_end AND al.timestamp < :end
                  AND al.user_agent IS NOT NULL{muted_leg}
            )
            SELECT user_agent, CAST(SUM(hits) AS BIGINT) AS hits
            FROM combined
            GROUP BY user_agent
            {having_sql}
            ORDER BY hits DESC, user_agent
            LIMIT :limit
        """)
        params: dict[str, object] = {**stitch, "limit": limit}
        if muted_ips is not None:
            params["muted_ips"] = muted_ips
        result = await self.session.execute(stmt, params)
        return [
            TopUserAgentRow(user_agent=row.user_agent, hits=row.hits)
            for row in result.fetchall()
        ]

    async def get_top_asns(
        self, start: datetime, end: datetime, *, filters: AnalyticsFilters | None = None
    ) -> list[TopAsnRow]:
        """All ASNs by hits: stitched CAGG read above 24h, raw otherwise.

        No LIMIT: the endpoint needs every ASN for its category totals, and
        cardinality is a few thousand at most. Most active filters force the
        raw path; single-host muted lists stay on the CAGG path while raw
        chunks still cover the window by subtracting a Bloom-filtered scan of
        the muted hosts.
        """
        filters = filters or AnalyticsFilters()
        prepared = await self._prepare_stitched_cagg_read(
            start, end, cagg_prefix="asn", filters=filters
        )
        if prepared is None:
            return await LiveStatsRepository(self.session).get_top_asns(
                start, end, filters=filters
            )
        _, table, stitch, muted_ips = prepared
        if muted_ips is not None:
            await plan_for_wide_scan(self.session)
        muted_leg = (
            """
                UNION ALL
                SELECT al.autonomous_system_number, CAST(NULL AS TEXT),
                       CAST(-1 AS BIGINT), -COALESCE(al.bytes_sent, 0)
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :end
                  AND al.autonomous_system_number IS NOT NULL
                  AND al.ip_address = ANY(CAST(:muted_ips AS inet[]))"""
            if muted_ips is not None
            else ""
        )
        having_sql = "HAVING SUM(hits) > 0" if muted_ips is not None else ""
        stmt = text(f"""
            WITH combined AS (
                SELECT s.asn, s.as_org, s.hits, s.total_bytes
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                UNION ALL
                SELECT al.autonomous_system_number, al.autonomous_system_organization,
                       CAST(1 AS BIGINT), COALESCE(al.bytes_sent, 0)
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :a_start
                  AND al.autonomous_system_number IS NOT NULL
                UNION ALL
                SELECT al.autonomous_system_number, al.autonomous_system_organization,
                       CAST(1 AS BIGINT), COALESCE(al.bytes_sent, 0)
                FROM access_logs al
                WHERE al.timestamp >= :a_end AND al.timestamp < :end
                  AND al.autonomous_system_number IS NOT NULL{muted_leg}
            )
            SELECT asn,
                   MAX(as_org) AS organization,
                   CAST(SUM(hits) AS BIGINT) AS hits,
                   CAST(GREATEST(0, COALESCE(SUM(total_bytes), 0)) AS BIGINT) AS total_bytes
            FROM combined
            GROUP BY asn
            {having_sql}
            ORDER BY hits DESC, asn
        """)
        params: dict[str, object] = dict(stitch)
        if muted_ips is not None:
            params["muted_ips"] = muted_ips
        result = await self.session.execute(stmt, params)
        return [
            TopAsnRow(
                asn=row.asn,
                organization=row.organization,
                hits=row.hits,
                total_bytes=row.total_bytes,
            )
            for row in result.fetchall()
        ]

    async def get_request_totals(
        self, start: datetime, end: datetime, *, filters: AnalyticsFilters | None = None
    ) -> tuple[int, int]:
        """(total_requests, total_bytes) for the range, with or without ASN data.

        The denominator for /top-asns coverage, since the ASN queries exclude
        rows without ASN data. Stitched exactly like get_top_asns (CAGG for
        whole buckets, raw for the partial edges) so the two sides of the
        division cover the same window; get_summary's bucket-rounded totals
        would report bucket slop as unenriched traffic. Single-host muted lists
        stay on the stitched CAGG path while raw chunks still cover the window;
        other filtered ranges scan raw access_logs.
        """
        filters = filters or AnalyticsFilters()
        prepared = await self._prepare_stitched_cagg_read(
            start, end, cagg_prefix="summary", filters=filters
        )
        if prepared is None:
            filter_sql, filter_params = filters.sql_conditions()
            stmt = text(f"""
                SELECT CAST(COUNT(*) AS BIGINT) AS hits,
                       CAST(COALESCE(SUM(bytes_sent), 0) AS BIGINT) AS total_bytes
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end
                {filter_sql}
            """)
            await plan_for_wide_scan(self.session)
            row = (await self.session.execute(
                stmt, {"start": start, "end": end, **filter_params}
            )).one()
            return row.hits, row.total_bytes
        _, table, stitch, muted_ips = prepared
        if muted_ips is not None:
            await plan_for_wide_scan(self.session)
        muted_leg = (
            """
                UNION ALL
                SELECT -COUNT(*), -COALESCE(SUM(bytes_sent), 0)
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end
                  AND ip_address = ANY(CAST(:muted_ips AS inet[]))"""
            if muted_ips is not None
            else ""
        )
        stmt = text(f"""
            WITH combined AS (
                SELECT s.total_requests AS hits, s.total_bytes
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                UNION ALL
                SELECT COUNT(*), COALESCE(SUM(bytes_sent), 0)
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :a_start
                UNION ALL
                SELECT COUNT(*), COALESCE(SUM(bytes_sent), 0)
                FROM access_logs
                WHERE timestamp >= :a_end AND timestamp < :end{muted_leg}
            )
            SELECT CAST(GREATEST(0, COALESCE(SUM(hits), 0)) AS BIGINT) AS hits,
                   CAST(GREATEST(0, COALESCE(SUM(total_bytes), 0)) AS BIGINT) AS total_bytes
            FROM combined
        """)
        params: dict[str, object] = dict(stitch)
        if muted_ips is not None:
            params["muted_ips"] = muted_ips
        row = (await self.session.execute(stmt, params)).one()
        return row.hits, row.total_bytes

    def _log_ip_combined_cte(self, granularity: StatsGranularity) -> str:
        """WITH clause exposing ``combined`` for a stitched log_ip CAGG read.

        ``combined`` yields (ip_address, country_code, city, country_name,
        hits, error_hits, total_bytes); rows are keyed by IP on all legs, so
        COUNT(DISTINCT ip_address) over it stays exact and the unaliased
        AnalyticsFilters conditions apply to any leg's rows. Callers bind the
        params from ``_stitch_params``.
        """
        table = f"log_ip_{granularity.value}_stats"
        return f"""
            WITH combined AS (
                SELECT s.ip_address, s.country_code, s.city, s.country_name,
                       s.hits, s.error_hits, s.total_bytes
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                UNION ALL
                SELECT al.ip_address, al.country_code, al.city, al.country_name,
                       CAST(1 AS BIGINT), CAST((al.status_code >= 400)::int AS BIGINT),
                       al.bytes_sent
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :a_start
                UNION ALL
                SELECT al.ip_address, al.country_code, al.city, al.country_name,
                       CAST(1 AS BIGINT), CAST((al.status_code >= 400)::int AS BIGINT),
                       al.bytes_sent
                FROM access_logs al
                WHERE al.timestamp >= :a_end AND al.timestamp < :end
            )
        """

    async def get_top_ips(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> TopIps:
        """Top client IPs: stitched log_ip CAGG read above 24h, raw otherwise.

        Country/city/IP filters apply on the CAGG path (its columns carry the
        dimensions), so filtered long ranges stay fast. The CAGG has no ASN
        or host column, so an ASN or host filter reads raw rows at any range.
        """
        filters = filters or AnalyticsFilters()
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.needs_raw_rows():
            return await LiveStatsRepository(self.session).get_top_ips(
                start, end, limit, filters=filters
            )
        filter_sql, filter_params = filters.sql_conditions()
        stmt = text(f"""
            {self._log_ip_combined_cte(granularity)}
            SELECT
                host(ip_address) AS ip_address,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(SUM(error_hits) AS BIGINT) AS error_hits,
                CAST(COALESCE(SUM(total_bytes), 0) AS BIGINT) AS total_bytes,
                MAX(country_code) AS country_code,
                MAX(city) AS city,
                CAST(COUNT(*) OVER () AS BIGINT) AS distinct_ips
            FROM combined
            WHERE TRUE {filter_sql}
            GROUP BY ip_address
            ORDER BY hits DESC, ip_address
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {**_stitch_params(start, end, granularity), "limit": limit, **filter_params}
        )
        top_ips = _top_ips_page(result.fetchall())
        await self._attach_asns(top_ips.rows, start, end, granularity)
        return top_ips

    async def _attach_asns(
        self, top_ips: list[TopIpRow], start: datetime, end: datetime, granularity: StatsGranularity
    ) -> None:
        """Fill each row's ASN, which log_ip_*_stats does not carry.

        The per-IP geo rollup answers most IPs. Only its whole buckets inside
        the window count, since a partial last bucket also aggregates events
        after ``end``. Some IPs have no geo event, because GeoIP gave them an
        ASN but no location. Those, and IPs seen only in a partial bucket,
        take the ASN of their newest access log in the window.
        """
        if not top_ips:
            return
        window = _stitch_params(start, end, granularity)
        geo_rows = await self.session.execute(
            text(f"""
                SELECT DISTINCT ON (ip_address)
                    host(ip_address) AS ip, asn, as_org
                FROM ip_location_{granularity.value}_stats
                WHERE ip_address = ANY(CAST(:ips AS inet[]))
                  AND asn IS NOT NULL
                  AND bucket >= :a_start AND bucket < :a_end
                ORDER BY ip_address, bucket DESC
            """),
            {"ips": [top_ip.ip_address for top_ip in top_ips], **window},
        )
        networks = {row.ip: (int(row.asn), row.as_org) for row in geo_rows.fetchall()}
        unresolved = [top_ip.ip_address for top_ip in top_ips if top_ip.ip_address not in networks]
        if unresolved:
            # LIMIT 1 over rows ordered by time stops at the first chunk that
            # holds the IP, so a busy IP's lines are not all read.
            log_rows = await self.session.execute(
                text("""
                    SELECT host(ips.ip) AS ip, latest.asn, latest.as_org
                    FROM unnest(CAST(:ips AS inet[])) AS ips(ip)
                    CROSS JOIN LATERAL (
                        SELECT autonomous_system_number AS asn,
                               autonomous_system_organization AS as_org
                        FROM access_logs
                        WHERE ip_address = ips.ip
                          AND timestamp >= :start AND timestamp < :end
                          AND autonomous_system_number IS NOT NULL
                        ORDER BY timestamp DESC
                        LIMIT 1
                    ) latest
                """),
                {"ips": unresolved, "start": start, "end": end},
            )
            networks.update({row.ip: (int(row.asn), row.as_org) for row in log_rows.fetchall()})
        for top_ip in top_ips:
            top_ip.asn, top_ip.as_organization = networks.get(top_ip.ip_address, (None, None))

    async def get_top_countries(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopCountryRow]:
        """Top countries with exact unique-IP counts (combined is IP-keyed)."""
        filters = filters or AnalyticsFilters()
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.needs_raw_rows():
            return await LiveStatsRepository(self.session).get_top_countries(
                start, end, limit, filters=filters
            )
        filter_sql, filter_params = filters.sql_conditions()
        # Pre-aggregate by (country_code, ip_address) so Postgres runs a parallel
        # HashAggregate instead of a single-threaded disk-spilling sort for
        # COUNT(DISTINCT ip_address).
        stmt = text(f"""
            {self._log_ip_combined_cte(granularity)},
            per_country_ip AS (
                SELECT
                    country_code,
                    ip_address,
                    MAX(country_name) AS country_name,
                    SUM(hits) AS hits,
                    SUM(error_hits) AS error_hits
                FROM combined
                WHERE country_code IS NOT NULL {filter_sql}
                GROUP BY country_code, ip_address
            )
            SELECT
                country_code,
                MAX(country_name) AS country_name,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(SUM(error_hits) AS BIGINT) AS error_hits,
                CAST(COUNT(*) AS BIGINT) AS unique_ips
            FROM per_country_ip
            GROUP BY country_code
            ORDER BY hits DESC, country_code
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {**_stitch_params(start, end, granularity), "limit": limit, **filter_params}
        )
        return [TopCountryRow(**row._mapping) for row in result.fetchall()]

    async def get_top_cities(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopCityRow]:
        """Top cities with exact unique-IP counts (NULL cities excluded)."""
        filters = filters or AnalyticsFilters()
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.needs_raw_rows():
            return await LiveStatsRepository(self.session).get_top_cities(
                start, end, limit, filters=filters
            )
        filter_sql, filter_params = filters.sql_conditions()
        stmt = text(f"""
            {self._log_ip_combined_cte(granularity)},
            per_city_ip AS (
                SELECT
                    city,
                    ip_address,
                    MAX(country_code) AS country_code,
                    SUM(hits) AS hits
                FROM combined
                WHERE city IS NOT NULL {filter_sql}
                GROUP BY city, ip_address
            )
            SELECT
                city,
                MAX(country_code) AS country_code,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(COUNT(*) AS BIGINT) AS unique_ips
            FROM per_city_ip
            GROUP BY city
            ORDER BY hits DESC, city
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {**_stitch_params(start, end, granularity), "limit": limit, **filter_params}
        )
        return [TopCityRow(**row._mapping) for row in result.fetchall()]


@dataclass
class TopUrlRow:
    """A top-URL aggregate row: one host and path."""

    host: str | None
    url: str
    hits: int
    error_hits: int
    total_bytes: int
    avg_request_time: float | None
    timed_hits: int


@dataclass
class TopUserAgentRow:
    """A top-user-agent aggregate row from raw access_logs."""

    user_agent: str
    hits: int


@dataclass
class TopAsnRow:
    """A top-ASN aggregate row (CAGG or raw access_logs)."""

    asn: int
    organization: str | None
    hits: int
    total_bytes: int


@dataclass
class TopIpRow:
    """A top-IP aggregate row from raw access_logs."""

    ip_address: str
    hits: int
    error_hits: int
    total_bytes: int
    country_code: str | None
    city: str | None
    asn: int | None = None
    as_organization: str | None = None


@dataclass
class TopIps:
    """A page of top IPs and the distinct IP count across all pages."""

    rows: list[TopIpRow]
    distinct_ips: int


def _top_ips_page(result_rows: Sequence[Row]) -> TopIps:
    """Split the per-row ``COUNT(*) OVER ()`` column off the IP rows."""
    return TopIps(
        rows=[
            TopIpRow(**{column: value for column, value in row._mapping.items() if column != "distinct_ips"})
            for row in result_rows
        ],
        distinct_ips=int(result_rows[0].distinct_ips) if result_rows else 0,
    )


@dataclass
class TopCountryRow:
    """A top-country aggregate row from raw access_logs."""

    country_code: str
    country_name: str | None
    hits: int
    error_hits: int
    unique_ips: int


@dataclass
class TopCityRow:
    """A top-city aggregate row from raw access_logs."""

    city: str
    country_code: str | None
    hits: int
    unique_ips: int


@dataclass
class AnalyticsFilters:
    """Optional dimension filters for analytics queries.

    Filtered queries read raw access_logs, because most CAGGs have no
    country, city, IP, ASN or host column; an exclude-only filter on any of
    them counts as active for that reason. Top URLs above 24 hours reads
    url_*_stats for host filters (and daily ranges with single-host muted
    IPs); Top User Agents, Top ASNs and request totals subtract single-host
    muted IPs from their CAGGs while raw chunks cover the window.
    """

    country_codes: Sequence[str] | None = None
    cities: Sequence[str] | None = None
    ip_addresses: Sequence[str] | None = None
    ip_exclude: Sequence[str] | None = None
    asns: Sequence[int] | None = None
    asns_exclude: Sequence[int] | None = None
    hosts: Sequence[str] | None = None
    hosts_exclude: Sequence[str] | None = None
    muted_networks: Sequence[IPv4Network | IPv6Network] | None = None
    country_codes_exclude: Sequence[str] | None = None
    cities_exclude: Sequence[str] | None = None

    @property
    def effective_muted_networks(self) -> Sequence[IPv4Network | IPv6Network] | None:
        """The muted list, unless an IP include filter on the same request overrides it."""
        return None if self.ip_addresses else (self.muted_networks or None)

    def is_active(self) -> bool:
        return bool(
            self.country_codes or self.cities or self.ip_addresses or self.ip_exclude
            or self.asns or self.asns_exclude or self.hosts or self.hosts_exclude
            or self.effective_muted_networks or self.country_codes_exclude or self.cities_exclude
        )

    def needs_raw_rows(self) -> bool:
        """True when a filter has no column on the per-IP log_ip CAGGs.

        The muted list is deliberately absent: it counts in is_active() but the
        per-IP aggregates carry ip_address, so they apply it themselves.
        """
        return bool(self.asns or self.asns_exclude or self.hosts or self.hosts_exclude)

    def only_hosts(self) -> bool:
        """True when host include/exclude are the only active filters."""
        return self.is_active() and not replace(self, hosts=None, hosts_exclude=None).is_active()

    def only_muted_host_ips(self) -> list[str] | None:
        """Host IP strings when single-host muted networks are the only active filter."""
        if not self.effective_muted_networks or replace(self, muted_networks=None).is_active():
            return None
        return host_ips_if_all_single(self.effective_muted_networks)

    def hosts_and_muted_only(self) -> bool:
        """True when no filter outside hosts and muted networks is active."""
        return not replace(self, hosts=None, hosts_exclude=None, muted_networks=None).is_active()

    def merges_hosts(self) -> bool:
        """True when ``hosts`` names two or more different hosts."""
        return self.hosts is not None and len(set(self.hosts)) > 1

    def sql_conditions(self) -> tuple[str, dict]:
        """WHERE-clause fragment (leading ``AND``) plus bound params."""
        clauses: list[str] = []
        params: dict = {}
        if self.country_codes:
            clauses.append("AND country_code = ANY(:filter_countries)")
            params["filter_countries"] = list(self.country_codes)
        if self.cities:
            clauses.append("AND city = ANY(:filter_cities)")
            params["filter_cities"] = list(self.cities)
        if self.country_codes_exclude:
            clauses.append("AND (country_code IS NULL OR NOT (country_code = ANY(:filter_countries_exclude)))")
            params["filter_countries_exclude"] = list(self.country_codes_exclude)
        if self.cities_exclude:
            clauses.append("AND (city IS NULL OR NOT (city = ANY(:filter_cities_exclude)))")
            params["filter_cities_exclude"] = list(self.cities_exclude)
        if self.ip_addresses:
            clause, ip_params = ip_match_sql("ip_address", self.ip_addresses, "filter_ips")
            clauses.append(f"AND {clause}")
            params.update(ip_params)
        if self.ip_exclude:
            clause, ip_params = ip_match_sql("ip_address", self.ip_exclude, "filter_ips_exclude")
            clauses.append(f"AND NOT ({clause})")
            params.update(ip_params)
        if self.asns:
            clauses.append("AND autonomous_system_number = ANY(CAST(:filter_asns AS bigint[]))")
            params["filter_asns"] = [int(asn) for asn in self.asns]
        if self.asns_exclude:
            clauses.append(
                "AND (autonomous_system_number IS NULL "
                "OR NOT (autonomous_system_number = ANY(CAST(:filter_asns_exclude AS bigint[]))))"
            )
            params["filter_asns_exclude"] = [int(asn) for asn in self.asns_exclude]
        if self.hosts:
            clauses.append("AND host = ANY(:filter_hosts)")
            params["filter_hosts"] = list(self.hosts)
        if self.hosts_exclude:
            clauses.append("AND (host IS NULL OR NOT (host = ANY(:filter_hosts_exclude)))")
            params["filter_hosts_exclude"] = list(self.hosts_exclude)
        if self.effective_muted_networks:
            clauses.append("AND NOT (ip_address <<= ANY(CAST(:muted_networks AS cidr[])))")
            params["muted_networks"] = list(self.effective_muted_networks)
        return " ".join(clauses), params


class _StitchWindow(TypedDict):
    start: datetime
    end: datetime
    a_start: datetime
    a_end: datetime


def _stitch_params(
    start: datetime, end: datetime, granularity: StatsGranularity
) -> _StitchWindow:
    """Bind params for a stitched CAGG read: window edges + inward bucket snap.

    a_start/a_end snap the [start, end) window inward to whole buckets (UTC
    aligned, matching time_bucket); the CAGG leg reads [a_start, a_end) and
    the raw head/tail legs read [start, a_start) and [a_end, end), so the
    union is exactly equal to a raw scan of the window. Clamped so a window
    spanning no complete bucket degenerates to a pure raw scan.

    Computed in Python and bound as plain parameters deliberately: routing
    the bounds through a SQL CTE joined into each leg turns the timestamp
    constraints into join predicates, which TimescaleDB cannot use for chunk
    exclusion - the raw legs then decompress and scan the entire hypertable.
    """
    start, end = ensure_utc(start), ensure_utc(end)
    if granularity == StatsGranularity.DAILY:
        floor_start = start.replace(hour=0, minute=0, second=0, microsecond=0)
        floor_end = end.replace(hour=0, minute=0, second=0, microsecond=0)
        step = timedelta(days=1)
    else:
        floor_start = start.replace(minute=0, second=0, microsecond=0)
        floor_end = end.replace(minute=0, second=0, microsecond=0)
        step = timedelta(hours=1)
    a_start = start if floor_start == start else floor_start + step
    a_start = min(a_start, end)
    a_end = max(floor_end, a_start)
    return {"start": start, "end": end, "a_start": a_start, "a_end": a_end}


# Threshold-pruning cutoff for daily top-URL queries. Any (host, url) absent
# from both the raw edges and buckets with >= 4 hits can accumulate at most
# 3 * bucket_count hits; when the limit-th candidate exceeds that ceiling,
# aggregation only scans the surviving candidate URLs. Capped at 128 because
# Postgres scans ARRAY(SELECT ...) linearly inside Parallel Seq Scan.
_TOP_URL_PRUNE_MIN_BUCKET_HITS = 4
_TOP_URL_PRUNE_MAX_CANDIDATES = 128


def _daily_top_url_pruning_cte(*, table: str, filter_sql: str, has_muted: bool) -> str:
    """Leading CTE chain producing ``surviving(url)`` in the same snapshot as ``combined``."""
    muted_leg = (
        f"""
                UNION ALL
                SELECT al.host, al.url, CAST(-1 AS BIGINT) AS net_hits,
                       CAST(0 AS BIGINT) AS heavy_buckets
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :end
                  AND al.url IS NOT NULL
                  AND al.ip_address = ANY(CAST(:muted_ips AS inet[]))
                {filter_sql}"""
        if has_muted
        else ""
    )
    return f"""tagged AS (
                SELECT s.host, s.url, s.hits AS net_hits,
                       CAST(1 AS BIGINT) AS heavy_buckets
                FROM {table} s
                WHERE s.bucket >= :a_start AND s.bucket < :a_end
                  AND s.hits >= :min_bucket_hits
                {filter_sql}
                UNION ALL
                SELECT al.host, al.url, CAST(1 AS BIGINT) AS net_hits,
                       CAST(0 AS BIGINT) AS heavy_buckets
                FROM access_logs al
                WHERE al.timestamp >= :start AND al.timestamp < :a_start
                  AND al.url IS NOT NULL
                {filter_sql}
                UNION ALL
                SELECT al.host, al.url, CAST(1 AS BIGINT) AS net_hits,
                       CAST(0 AS BIGINT) AS heavy_buckets
                FROM access_logs al
                WHERE al.timestamp >= :a_end AND al.timestamp < :end
                  AND al.url IS NOT NULL
                {filter_sql}{muted_leg}
            ),
            cands AS MATERIALIZED (
                SELECT
                    host,
                    url,
                    CAST(SUM(net_hits) AS BIGINT) AS lb_hits,
                    CAST(SUM(heavy_buckets) AS BIGINT) AS heavy_buckets
                FROM tagged
                GROUP BY host, url
            ),
            cutoff_row AS (
                SELECT lb_hits AS cutoff
                FROM cands
                ORDER BY lb_hits DESC
                OFFSET :cutoff_offset LIMIT 1
            ),
            surviving_raw AS (
                SELECT DISTINCT c.url
                FROM cands c
                CROSS JOIN cutoff_row cr
                WHERE cr.cutoff > :max_unseen_hits
                  AND c.lb_hits + GREATEST(0, :max_buckets - c.heavy_buckets) * :max_light_bucket_hits >= cr.cutoff
                LIMIT :max_candidates_plus_one
            ),
            surviving AS MATERIALIZED (
                SELECT url
                FROM surviving_raw
                WHERE (SELECT COUNT(*) FROM surviving_raw) <= :max_candidates
            ),
            """


def _top_url_grouping(filters: AnalyticsFilters) -> tuple[str, str, str]:
    """Top URLs host select, GROUP BY and ORDER BY, merged across hosts when asked."""
    if filters.merges_hosts():
        return "CAST(NULL AS TEXT) AS host", "url", "hits DESC, url"
    return "host", "host, url", "hits DESC, host, url"


class LiveStatsRepository:
    """Repository for querying live statistics directly from raw hypertables.

    Queries AccessLog, GeoEvent, and GeoLocation directly instead of
    using continuous aggregates. Provides real-time accuracy at the cost
    of query performance.

    Note: With TimescaleDB hypertables, these queries benefit from:
    - Chunk exclusion (only scans relevant time chunks)
    - Parallel chunk scanning
    - Compression on older chunks
    """

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get_traffic_flow(
        self, start: datetime, end: datetime, *, filters: AnalyticsFilters,
    ) -> list[dict]:
        """Rank each dimension before folding the joint counts into at most 6**4 * 5 cells."""
        await plan_for_wide_scan(self.session)
        conditions, params = filters.sql_conditions()
        # Ranking the combinations themselves would hide a busy host spread across many networks.
        statement = text(f"""
            WITH counts AS MATERIALIZED (
                SELECT country_code AS country, autonomous_system_number AS asn, host, server,
                       CASE WHEN status_code BETWEEN 200 AND 599 THEN status_code / 100 END AS status_class,
                       MAX(autonomous_system_organization) AS organization, COUNT(*) AS hits
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end {conditions}
                GROUP BY 1, 2, 3, 4, 5
            ), grouped AS (
                SELECT CASE WHEN country IN (
                           SELECT country FROM counts WHERE country IS NOT NULL
                           GROUP BY country ORDER BY SUM(hits) DESC, country LIMIT 5
                       ) THEN country END AS country,
                       CASE WHEN asn IN (
                           SELECT asn FROM counts WHERE asn IS NOT NULL
                           GROUP BY asn ORDER BY SUM(hits) DESC, asn LIMIT 5
                       ) THEN asn END AS asn,
                       CASE WHEN host IN (
                           SELECT host FROM counts WHERE host IS NOT NULL
                           GROUP BY host ORDER BY SUM(hits) DESC, host LIMIT 5
                       ) THEN host END AS host,
                       CASE WHEN server IN (
                           SELECT server FROM counts WHERE server IS NOT NULL
                           GROUP BY server ORDER BY SUM(hits) DESC, server LIMIT 5
                       ) THEN server END AS server,
                       status_class, organization, hits
                FROM counts
            )
            SELECT country, asn, host, server, COALESCE(status_class::text || 'xx', 'other') AS status,
                   SUM(hits)::bigint AS hits,
                   CASE WHEN asn IS NOT NULL THEN MAX(organization) END AS organization
            FROM grouped
            GROUP BY country, asn, host, server, status_class
            ORDER BY hits DESC, country, asn, host, server, status
        """)
        rows = await self.session.execute(statement, {"start": start, "end": end, **params})
        return [dict(row) for row in rows.mappings()]

    async def get_summary(
        self,
        start: datetime,
        end: datetime,
        *,
        include_percentiles: bool = True,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> SummaryStats | None:
        """Get exact summary stats by querying raw hypertables directly.

        Used for live summary endpoints and for SummaryStatsRepository's <= 24h
        raw window. Callers that feed PeriodSummary pass
        ``include_percentiles=False`` to skip three PERCENTILE_CONT sorts and
        keep the access_logs scan on parallel TimescaleDB VectorAgg. Geo
        counts pre-aggregate by (location_id, ip_address) in parallel before
        joining geo_locations so COUNT(DISTINCT ...) runs over unique pairs
        instead of sorting millions of raw events.

        Args:
            start: Start datetime.
            end: End datetime.
            include_percentiles: Compute p50/p95/p99 latency percentiles.
                Callers that discard percentiles pass False to avoid sorting
                raw rows.

        Returns:
            SummaryStats with live values, or None if no data.
        """
        await plan_for_wide_scan(self.session)

        muted_sql, params = muted_ip_sql(muted_networks)
        params.update(start=start, end=end)
        percentile_cols = (
            f""",
                PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY request_time) FILTER (WHERE {LATENCY_FILTER}) AS p50_request_time,
                PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY request_time) FILTER (WHERE {LATENCY_FILTER}) AS p95_request_time,
                PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY request_time) FILTER (WHERE {LATENCY_FILTER}) AS p99_request_time"""
            if include_percentiles
            else ""
        )
        access_stmt = text(f"""
            SELECT
                COUNT(*) AS total_log_records,
                COALESCE(SUM(bytes_sent), 0) AS total_bytes,
                COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS status_2xx,
                COUNT(*) FILTER (WHERE status_code >= 300 AND status_code < 400) AS status_3xx,
                COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS status_4xx,
                COUNT(*) FILTER (WHERE status_code >= 500 AND status_code < 600) AS status_5xx,
                COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS timed_requests,
                AVG(request_time) FILTER (WHERE {LATENCY_FILTER}) AS avg_request_time,
                MAX(request_time) FILTER (WHERE {LATENCY_FILTER}) AS max_request_time{percentile_cols}
            FROM access_logs
            WHERE timestamp >= :start AND timestamp < :end {muted_sql}
        """)
        access_result = await self.session.execute(access_stmt, params)
        access_row = access_result.one_or_none()

        geo_stmt = text(f"""
            WITH per_loc_ip AS (
                SELECT location_id, ip_address, COUNT(*) AS event_count
                FROM geo_events
                WHERE timestamp >= :start AND timestamp < :end {muted_sql}
                GROUP BY location_id, ip_address
            )
            SELECT
                CAST(COALESCE(SUM(p.event_count), 0) AS BIGINT) AS total_geo_records,
                COUNT(DISTINCT p.ip_address) AS unique_ips,
                COUNT(DISTINCT gl.country_code) AS unique_countries,
                COUNT(DISTINCT gl.city) AS unique_cities
            FROM per_loc_ip p
            JOIN geo_locations gl ON p.location_id = gl.id
        """)
        geo_result = await self.session.execute(geo_stmt, params)
        geo_row = geo_result.one_or_none()

        malformed_stmt = text(f"""
            SELECT COUNT(*) AS malformed_requests
            FROM access_log_debug
            WHERE created_at >= :start AND created_at < :end
              AND is_malformed = true {muted_sql}
        """)
        malformed_result = await self.session.execute(malformed_stmt, params)
        malformed_row = malformed_result.one_or_none()

        total_log_records = access_row.total_log_records if access_row else 0
        total_geo_records = geo_row.total_geo_records if geo_row else 0

        malformed_requests = malformed_row.malformed_requests if malformed_row else 0
        if not (total_log_records or total_geo_records or malformed_requests):
            return None

        total_errors = ((access_row.status_4xx or 0) + (access_row.status_5xx or 0)) if access_row else 0
        error_rate = total_errors / total_log_records if total_log_records > 0 else 0.0
        avg_bytes = (
            float(access_row.total_bytes if access_row else 0) / total_log_records
            if total_log_records > 0
            else 0.0
        )

        return SummaryStats(
            total_log_records=total_log_records,
            total_bytes=int(access_row.total_bytes) if access_row else 0,
            avg_bytes_per_request=float(avg_bytes),
            status_2xx=access_row.status_2xx if access_row else 0,
            status_3xx=access_row.status_3xx if access_row else 0,
            status_4xx=access_row.status_4xx if access_row else 0,
            status_5xx=access_row.status_5xx if access_row else 0,
            timed_requests=int(access_row.timed_requests) if access_row else 0,
            avg_request_time=_optional_float(access_row.avg_request_time) if access_row else None,
            max_request_time=_optional_float(access_row.max_request_time) if access_row else None,
            p50_request_time=(
                _optional_float(access_row.p50_request_time) if access_row and include_percentiles else None
            ),
            p95_request_time=(
                _optional_float(access_row.p95_request_time) if access_row and include_percentiles else None
            ),
            p99_request_time=(
                _optional_float(access_row.p99_request_time) if access_row and include_percentiles else None
            ),
            error_rate=error_rate,
            total_geo_records=total_geo_records,
            unique_ips=geo_row.unique_ips if geo_row else 0,
            unique_countries=geo_row.unique_countries if geo_row else 0,
            unique_cities=geo_row.unique_cities if geo_row else 0,
            malformed_requests=malformed_requests,
        )

    async def get_time_series(
        self,
        start: datetime,
        end: datetime,
        *,
        bucket_interval: str,
        filters: AnalyticsFilters | None = None,
        tz: str | None = None,
    ) -> Sequence[SummaryStatsRow]:
        """Bucketed access-log metrics from the raw hypertable.

        Used when dimension filters are active (CAGGs cannot filter).
        bucket_interval is '1 hour' or '1 day' (validated by the caller).
        With a non-UTC ``tz``, daily buckets are local days; raw rows carry
        exact timestamps, so this needs no range restriction.

        The scan groups by UTC quarter hours and rolls those up, because a
        per-row time_bucket with a timezone costs more than the scan itself
        and PERCENTILE_CONT cannot run in parallel. Every zone offset in use
        is a whole number of quarter hours, so no quarter straddles a local
        day.
        Percentiles come from percentile_agg, as on the CAGG path.
        """
        if bucket_interval not in ("1 hour", "1 day"):
            raise ValueError("bucket_interval must be '1 hour' or '1 day'")
        local_tz = postgres_zone_name(tz) if bucket_interval == "1 day" and tz is not None and tz != "UTC" else None
        bucket_expr = (
            "time_bucket('1 day', quarter, CAST(:tz AS TEXT))"
            if local_tz is not None
            else f"time_bucket('{bucket_interval}', quarter)"
        )
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        if local_tz is not None:
            filter_params = {**filter_params, "tz": local_tz}
        stmt = text(f"""
            WITH quarters AS (
                SELECT
                    time_bucket('15 minutes', timestamp) AS quarter,
                    COUNT(*) AS total_requests,
                    SUM(bytes_sent) AS total_bytes,
                    COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS status_2xx,
                    COUNT(*) FILTER (WHERE status_code >= 300 AND status_code < 400) AS status_3xx,
                    COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS status_4xx,
                    COUNT(*) FILTER (WHERE status_code >= 500 AND status_code < 600) AS status_5xx,
                    COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS timed_requests,
                    SUM(request_time) FILTER (WHERE {LATENCY_FILTER}) AS total_request_time,
                    MAX(request_time) FILTER (WHERE {LATENCY_FILTER}) AS max_request_time,
                    percentile_agg(request_time) FILTER (WHERE {LATENCY_FILTER}) AS pct_agg
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end
                {filter_sql}
                GROUP BY quarter
            )
            SELECT
                {bucket_expr} AS bucket,
                CAST(SUM(total_requests) AS BIGINT) AS total_requests,
                CAST(COALESCE(SUM(total_bytes), 0) AS BIGINT) AS total_bytes,
                CAST(SUM(status_2xx) AS BIGINT) AS status_2xx,
                CAST(SUM(status_3xx) AS BIGINT) AS status_3xx,
                CAST(SUM(status_4xx) AS BIGINT) AS status_4xx,
                CAST(SUM(status_5xx) AS BIGINT) AS status_5xx,
                CAST(SUM(timed_requests) AS BIGINT) AS timed_requests,
                SUM(total_request_time) / NULLIF(SUM(timed_requests), 0) AS avg_request_time,
                MAX(max_request_time) AS max_request_time,
                approx_percentile(0.50, rollup(pct_agg)) AS p50_request_time,
                approx_percentile(0.95, rollup(pct_agg)) AS p95_request_time,
                approx_percentile(0.99, rollup(pct_agg)) AS p99_request_time
            FROM quarters
            GROUP BY bucket
            ORDER BY bucket ASC
        """)
        await plan_for_wide_scan(self.session, mode="bucketed")
        try:
            result = await self.session.execute(
                stmt, {"start": start, "end": end, **filter_params}
            )
        finally:
            await reset_bucketed_scan_overrides(self.session)
        return [
            SummaryStatsRow(
                bucket=row.bucket,
                total_requests=row.total_requests or 0,
                total_bytes=int(row.total_bytes or 0),
                status_2xx=row.status_2xx or 0,
                status_3xx=row.status_3xx or 0,
                status_4xx=row.status_4xx or 0,
                status_5xx=row.status_5xx or 0,
                timed_requests=int(row.timed_requests or 0),
                avg_request_time=_optional_float(row.avg_request_time),
                max_request_time=_optional_float(row.max_request_time),
                p50_request_time=_optional_float(row.p50_request_time),
                p95_request_time=_optional_float(row.p95_request_time),
                p99_request_time=_optional_float(row.p99_request_time),
            )
            for row in result.fetchall()
        ]

    async def get_top_urls(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopUrlRow]:
        """Top host-and-path pairs by hit count from raw access_logs (time-bounded).

        Raw-table scan: this path serves ranges of 24h or less, hourly muted
        requests, and any request filtered by country, city, IP, ASN or a
        muted CIDR subnet. Host filters (and daily single-host muted lists
        covered by raw chunks) read the URL CAGGs above 24h. With two or more
        different hosts in the filter, paths are ranked across those hosts and
        every row has a null host.
        """
        filters = filters or AnalyticsFilters()
        filter_sql, filter_params = filters.sql_conditions()
        host_select, group_by, order_by = _top_url_grouping(filters)
        stmt = text(f"""
            SELECT
                {host_select},
                url,
                CAST(COUNT(*) AS BIGINT) AS hits,
                CAST(COUNT(*) FILTER (WHERE status_code >= 400) AS BIGINT) AS error_hits,
                CAST(COALESCE(SUM(bytes_sent), 0) AS BIGINT) AS total_bytes,
                CAST(COUNT(request_time) FILTER (WHERE {LATENCY_FILTER}) AS BIGINT) AS timed_hits,
                AVG(request_time) FILTER (WHERE {LATENCY_FILTER}) AS avg_request_time
            FROM access_logs
            WHERE timestamp >= :start AND timestamp < :end AND url IS NOT NULL
            {filter_sql}
            GROUP BY {group_by}
            ORDER BY {order_by}
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, "limit": limit, **filter_params}
        )
        return [
            TopUrlRow(
                host=row.host,
                url=row.url,
                hits=row.hits,
                error_hits=row.error_hits,
                total_bytes=row.total_bytes,
                timed_hits=row.timed_hits,
                avg_request_time=_optional_float(row.avg_request_time),
            )
            for row in result.fetchall()
        ]

    async def get_top_user_agents(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopUserAgentRow]:
        """Top user agents by hit count from raw access_logs (time-bounded)."""
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        stmt = text(f"""
            SELECT user_agent, CAST(COUNT(*) AS BIGINT) AS hits
            FROM access_logs
            WHERE timestamp >= :start AND timestamp < :end AND user_agent IS NOT NULL
            {filter_sql}
            GROUP BY user_agent
            ORDER BY hits DESC, user_agent
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, "limit": limit, **filter_params}
        )
        return [TopUserAgentRow(user_agent=row.user_agent, hits=row.hits) for row in result.fetchall()]

    async def get_top_asns(
        self, start: datetime, end: datetime, *, filters: AnalyticsFilters | None = None
    ) -> list[TopAsnRow]:
        """All ASNs by hit count from raw access_logs (time-bounded)."""
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        stmt = text(f"""
            SELECT autonomous_system_number AS asn,
                   MAX(autonomous_system_organization) AS organization,
                   CAST(COUNT(*) AS BIGINT) AS hits,
                   CAST(COALESCE(SUM(bytes_sent), 0) AS BIGINT) AS total_bytes
            FROM access_logs
            WHERE timestamp >= :start AND timestamp < :end
              AND autonomous_system_number IS NOT NULL
            {filter_sql}
            GROUP BY autonomous_system_number
            ORDER BY hits DESC, asn
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, **filter_params}
        )
        return [
            TopAsnRow(
                asn=row.asn,
                organization=row.organization,
                hits=row.hits,
                total_bytes=row.total_bytes,
            )
            for row in result.fetchall()
        ]

    async def get_top_ips(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> TopIps:
        """Top client IPs by hit count from raw access_logs (time-bounded)."""
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        stmt = text(f"""
            SELECT
                host(ip_address) AS ip_address,
                CAST(COUNT(*) AS BIGINT) AS hits,
                CAST(COUNT(*) FILTER (WHERE status_code >= 400) AS BIGINT) AS error_hits,
                CAST(COALESCE(SUM(bytes_sent), 0) AS BIGINT) AS total_bytes,
                MAX(country_code) AS country_code,
                MAX(city) AS city,
                MAX(autonomous_system_number) AS asn,
                MAX(autonomous_system_organization) AS as_organization,
                CAST(COUNT(*) OVER () AS BIGINT) AS distinct_ips
            FROM access_logs
            WHERE timestamp >= :start AND timestamp < :end
            {filter_sql}
            GROUP BY ip_address
            ORDER BY hits DESC, ip_address
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, "limit": limit, **filter_params}
        )
        return _top_ips_page(result.fetchall())

    async def get_top_countries(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopCountryRow]:
        """Top countries by hit count from raw access_logs (time-bounded)."""
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        stmt = text(f"""
            WITH per_country_ip AS (
                SELECT
                    country_code,
                    ip_address,
                    MAX(country_name) AS country_name,
                    COUNT(*) AS hits,
                    COUNT(*) FILTER (WHERE status_code >= 400) AS error_hits
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end AND country_code IS NOT NULL
                {filter_sql}
                GROUP BY country_code, ip_address
            )
            SELECT
                country_code,
                MAX(country_name) AS country_name,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(SUM(error_hits) AS BIGINT) AS error_hits,
                CAST(COUNT(*) AS BIGINT) AS unique_ips
            FROM per_country_ip
            GROUP BY country_code
            ORDER BY hits DESC, country_code
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, "limit": limit, **filter_params}
        )
        return [TopCountryRow(**row._mapping) for row in result.fetchall()]

    async def get_top_cities(
        self, start: datetime, end: datetime, limit: int = 25, *, filters: AnalyticsFilters | None = None
    ) -> list[TopCityRow]:
        """Top cities by hit count from raw access_logs (time-bounded)."""
        filter_sql, filter_params = (filters or AnalyticsFilters()).sql_conditions()
        stmt = text(f"""
            WITH per_city_ip AS (
                SELECT
                    city,
                    ip_address,
                    MAX(country_code) AS country_code,
                    COUNT(*) AS hits
                FROM access_logs
                WHERE timestamp >= :start AND timestamp < :end AND city IS NOT NULL
                {filter_sql}
                GROUP BY city, ip_address
            )
            SELECT
                city,
                MAX(country_code) AS country_code,
                CAST(SUM(hits) AS BIGINT) AS hits,
                CAST(COUNT(*) AS BIGINT) AS unique_ips
            FROM per_city_ip
            GROUP BY city
            ORDER BY hits DESC, city
            LIMIT :limit
        """)
        await plan_for_wide_scan(self.session)
        result = await self.session.execute(
            stmt, {"start": start, "end": end, "limit": limit, **filter_params}
        )
        return [TopCityRow(**row._mapping) for row in result.fetchall()]

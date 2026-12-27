"""Services for geo-event data (geo-logs page aggregates).

Query routing follows the repository convention:
- RAW geo_events for ranges ≤ 24h, and whenever a server filter is set
  (per-IP CAGGs store server sets, not per-server counts).
- ip_location_{hourly,daily}_stats for grouped/top-IP queries and for
  country/city/IP-filtered summary/time-series queries on longer ranges
  (keyed by location + IP, so those filters still apply there).
  Whole buckets come from the CAGG and the partial head/tail from raw
  geo_events, so these stay exact against a raw scan of the same window.
- geo_summary_{hourly,daily}_stats (HLL uniques) for unfiltered summary and
  time-series queries on longer ranges.
"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from ipaddress import IPv4Network, IPv6Network

from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from advanced_alchemy.service import SQLAlchemyAsyncRepositoryService
from sqlalchemy import func, select, text

from geometrikks.domain.analytics.asn_classification import classify_asn
from geometrikks.domain.drop.snapshot import DropSnapshot
from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.geo.models import GeoEvent, GeoLocation
from geometrikks.domain.geo.repositories import (
    GeoLocationRepository,
    LocationTopIPs,
    LocationWithEventCount,
    StatsGranularity,
    TrafficOrigins,
    get_stats_granularity,
    stitch_params,
    stitched_ip_location_cte,
    use_local_days,
)
from geometrikks.domain.geo.schemas import (
    GeoAsnFacet,
    GeoCountryFacet,
    GeoEventFacets,
    GeoEventFilters,
    GeoLogEntry,
    GeoLogPeriod,
    GeoLogTimeSeriesPoint,
    TopGeoAsn,
    TopGeoCity,
    TopGeoCountry,
    TopGeoIp,
)
from geometrikks.lib.scan_planning import plan_for_wide_scan
from geometrikks.lib.time import postgres_zone_name
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)

# Sortable columns for the grouped geo-logs list, keyed by API ``orderBy``
# value. Every value is a column of the grouped subquery, so one outer ORDER BY
# serves both the raw and the stitched-CAGG paths. ``ip_address`` maps to
# ``ip_sort``, the INET grouping key, because the displayed ``ip_address`` is
# host() text and would sort lexicographically ("9." after "100."). ``servers``
# is deliberately absent: it is an aggregated array on the raw path and NULL on
# the CAGG path. ``last_seen`` is bucket-granular on the CAGG path, so on
# ranges > 24h it only orders to day precision (raw edge rows stay exact).
# ``as_organization`` is deliberately absent too: it is free-text and
# MAX-aggregated, so it has no stable sort meaning.
GEO_LOG_SORT_COLUMNS = {
    "city": "city",
    "postal_code": "postal_code",
    "state": "state",
    "country_code": "country_code",
    "country_name": "country_name",
    "ip_address": "ip_sort",
    "latitude": "latitude",
    "longitude": "longitude",
    "event_count": "event_count",
    "last_seen": "last_seen",
    "asn": "asn",
}


class GeoEventService(SQLAlchemyAsyncRepositoryService[GeoEvent]):
    """Repository service for GeoEvent: list/pagination plus geo-logs aggregates."""

    class Repo(SQLAlchemyAsyncRepository[GeoEvent]):
        model_type = GeoEvent

    repository_type = Repo

    @property
    def _session(self):
        return self.repository.session

    async def get_grouped_logs(
        self,
        start: datetime,
        end: datetime,
        filters: GeoEventFilters,
        *,
        limit: int,
        offset: int,
        order_by: str = "event_count",
        sort_order: str = "desc",
    ) -> tuple[list[GeoLogEntry], int]:
        """Rows grouped by (location, IP) with counts, plus the total group count.

        Raw path (≤ 24h or server filter): exact counts, last event time and
        distinct servers. CAGG path: per-IP CAGG sums stitched with the raw
        edge buckets: exact counts and servers, bucket-granular last_seen.
        Pre-upgrade buckets have no server history until the CLI backfill;
        buckets outside raw retention cannot recover it.

        NULLs sink on both sort directions, and (location_id, ip_sort) always
        tie-breaks so pagination stays deterministic within equal sort keys.

        Raises:
            DomainValidationError: On an order_by field outside the allowlist
                or a sort_order other than asc/desc.
        """
        if sort_order not in ("asc", "desc"):
            raise DomainValidationError(f"Invalid sort order {sort_order!r}")
        sort_col = GEO_LOG_SORT_COLUMNS.get(order_by)
        if sort_col is None:
            raise DomainValidationError(f"Cannot sort by {order_by!r}")
        granularity = get_stats_granularity(start, end)
        use_raw = granularity == StatsGranularity.RAW or filters.forces_raw

        location_cols = (
            "gl.id AS location_id, gl.city, gl.postal_code, gl.state, gl.state_code, "
            "gl.country_code, gl.country_name, gl.latitude, gl.longitude"
        )
        if use_raw:
            loc_filter_clause, loc_params = filters.location_id_condition("ge.location_id")
            event_sql, event_params = filters.event_sql_conditions("ge")
            filter_params = {**loc_params, **event_params}
            # Collapse raw events by (location_id, ip_address) before joining
            # geo_locations so server-filtered 30d/180d scans join thousands of
            # groups rather than millions of raw rows.
            source = f"""
                WITH per_loc_ip AS (
                    SELECT
                        ge.location_id,
                        ge.ip_address,
                        CAST(COUNT(*) AS BIGINT) AS event_count,
                        MIN(ge.accuracy_radius_km) AS min_accuracy_radius_km,
                        MAX(ge.accuracy_radius_km) AS max_accuracy_radius_km,
                        MAX(ge.timestamp) AS last_seen,
                        MAX(ge.autonomous_system_number) AS asn,
                        MAX(ge.autonomous_system_organization) AS as_organization,
                        array_agg(DISTINCT ge.server) AS servers
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.location_id, ge.ip_address
                )
                SELECT
                    {location_cols},
                    host(p.ip_address) AS ip_address,
                    p.ip_address AS ip_sort,
                    p.event_count,
                    p.last_seen,
                    p.min_accuracy_radius_km,
                    p.max_accuracy_radius_km,
                    p.asn,
                    p.as_organization,
                    p.servers
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
            """
        else:
            loc_filter_clause, loc_params = filters.location_id_condition("c.location_id")
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            filter_params = {**loc_params, **event_params}
            # Collapse hourly/daily buckets by (location_id, ip_address) before
            # joining geo_locations so the join runs on thousands of groups
            # rather than hundreds of thousands of per-bucket rows.
            source = f"""
                {stitched_ip_location_cte(granularity, include_accuracy=True)},
                per_loc_ip AS (
                    SELECT
                        c.location_id,
                        c.ip_address,
                        CAST(SUM(c.event_count) AS BIGINT) AS event_count,
                        MIN(c.min_accuracy_radius_km) AS min_accuracy_radius_km,
                        MAX(c.max_accuracy_radius_km) AS max_accuracy_radius_km,
                        MAX(c.last_seen) AS last_seen,
                        MAX(c.asn) AS asn,
                        MAX(c.as_org) AS as_organization
                    FROM combined c
                    WHERE TRUE
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.location_id, c.ip_address
                )
                SELECT
                    {location_cols},
                    host(p.ip_address) AS ip_address,
                    p.ip_address AS ip_sort,
                    p.event_count,
                    p.last_seen,
                    p.min_accuracy_radius_km,
                    p.max_accuracy_radius_km,
                    p.asn,
                    p.as_organization
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
            """

        if use_raw:
            params = {"start": start, "end": end, **filter_params}
        else:
            params = {**stitch_params(start, end, granularity), **filter_params}
        await plan_for_wide_scan(self._session)
        # COUNT(*) OVER () runs on the already-aggregated groups, eliminating a
        # full duplicate scan for the total count. Only an empty page past
        # offset 0 (or an explicit zero-limit request) falls back to a separate
        # count query.
        stmt = text(
            f"SELECT *, CAST(COUNT(*) OVER () AS BIGINT) AS total_count FROM ({source}) grouped "
            f"ORDER BY {sort_col} {sort_order.upper()} NULLS LAST, location_id, ip_sort "
            "LIMIT :limit OFFSET :offset"
        )
        result = await self._session.execute(stmt, {**params, "limit": limit, "offset": offset})
        rows = result.fetchall()

        if rows:
            total = int(rows[0].total_count)
        elif offset > 0 or limit == 0:
            count_stmt = text(f"SELECT COUNT(*) FROM ({source}) grouped")
            total = (await self._session.execute(count_stmt, params)).scalar_one()
        else:
            total = 0

        servers_by_group: dict[tuple[int, str], list[str]] = {
            (row.location_id, row.ip_address): sorted(row.servers) if row.servers else []
            for row in rows
        } if use_raw else {}
        from geometrikks.server.timescale import server_cagg_available

        if not use_raw and rows and server_cagg_available(f"ip_location_{granularity.value}_stats"):
            server_filter_sql, _ = filters.sql_conditions("c", "gl", asn_column="asn")
            # Expand arrays only for the displayed groups, separately from
            # counts so multiple servers cannot multiply event_count.
            servers_stmt = text(f"""
                {stitched_ip_location_cte(granularity, include_servers=True)}
                SELECT c.location_id, host(c.ip_address) AS ip_address,
                       array_agg(DISTINCT recorded.server ORDER BY recorded.server) AS servers
                FROM combined c
                JOIN unnest(CAST(:location_ids AS bigint[]), CAST(:ip_addresses AS inet[]))
                     AS requested(location_id, ip_address)
                  ON c.location_id = requested.location_id AND c.ip_address = requested.ip_address
                JOIN geo_locations gl ON c.location_id = gl.id
                CROSS JOIN LATERAL unnest(c.servers) AS recorded(server)
                WHERE recorded.server IS NOT NULL
                {server_filter_sql}
                GROUP BY c.location_id, c.ip_address
            """)
            server_rows = await self._session.execute(servers_stmt, {
                **params,
                "location_ids": [row.location_id for row in rows],
                "ip_addresses": [row.ip_address for row in rows],
            })
            servers_by_group = {
                (row.location_id, row.ip_address): list(row.servers)
                for row in server_rows
            }

        return [
            GeoLogEntry(
                location_id=row.location_id,
                city=row.city,
                postal_code=row.postal_code,
                state=row.state,
                state_code=row.state_code,
                country_code=row.country_code,
                country_name=row.country_name,
                ip_address=row.ip_address,
                latitude=row.latitude,
                longitude=row.longitude,
                event_count=row.event_count,
                last_seen=row.last_seen,
                asn=row.asn,
                as_organization=row.as_organization,
                min_accuracy_radius_km=row.min_accuracy_radius_km,
                max_accuracy_radius_km=row.max_accuracy_radius_km,
                servers=servers_by_group.get((row.location_id, row.ip_address), []),
            )
            for row in rows
        ], total

    async def get_summary(
        self, start: datetime, end: datetime, filters: GeoEventFilters
    ) -> GeoLogPeriod:
        """Aggregate totals/uniques for the period.

        Server filters (or <= 24h ranges) scan raw geo_events; country/city/IP
        filters use the stitched per-IP CAGGs with exact uniques; unfiltered
        longer ranges use the HLL geo_summary CAGGs.
        """
        granularity = get_stats_granularity(start, end)
        wide_scan = False
        if granularity == StatsGranularity.RAW or filters.forces_raw:
            wide_scan = True
            loc_filter_clause, loc_params = filters.location_id_condition("ge.location_id")
            event_sql, event_params = filters.event_sql_conditions("ge")
            stmt = text(f"""
                WITH per_loc_ip AS (
                    SELECT ge.location_id, ge.ip_address, COUNT(*) AS event_count
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.location_id, ge.ip_address
                )
                SELECT
                    CAST(COALESCE(SUM(p.event_count), 0) AS BIGINT) AS total_events,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips,
                    CAST(COUNT(DISTINCT gl.country_code) AS BIGINT) AS unique_countries,
                    CAST(COUNT(DISTINCT gl.city) AS BIGINT) AS unique_cities
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
            """)
            params = {"start": start, "end": end, **loc_params, **event_params}
        elif filters.is_active():
            wide_scan = True
            # Country/city/IP filters: stitched per-IP CAGG read collapsed by
            # (location_id, ip_address) before joining geo_locations.
            loc_filter_clause, loc_params = filters.location_id_condition("c.location_id")
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)},
                per_loc_ip AS (
                    SELECT c.location_id, c.ip_address, SUM(c.event_count) AS event_count
                    FROM combined c
                    WHERE TRUE
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.location_id, c.ip_address
                )
                SELECT
                    CAST(COALESCE(SUM(p.event_count), 0) AS BIGINT) AS total_events,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips,
                    CAST(COUNT(DISTINCT gl.country_code) AS BIGINT) AS unique_countries,
                    CAST(COUNT(DISTINCT gl.city) AS BIGINT) AS unique_cities
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
            """)
            params = {**stitch_params(start, end, granularity), **loc_params, **event_params}
        else:
            table = f"geo_summary_{granularity.value}_stats"
            interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"
            stmt = text(f"""
                SELECT
                    CAST(COALESCE(SUM(total_events), 0) AS BIGINT) AS total_events,
                    CAST(COALESCE(distinct_count(rollup(hll_ips)), 0) AS BIGINT) AS unique_ips,
                    CAST(COALESCE(distinct_count(rollup(hll_countries)), 0) AS BIGINT) AS unique_countries,
                    CAST(COALESCE(distinct_count(rollup(hll_cities)), 0) AS BIGINT) AS unique_cities
                FROM {table}
                WHERE bucket >= time_bucket('{interval}', CAST(:start AS timestamptz))
                  AND bucket < :end
            """)
            params = {"start": start, "end": end}

        if wide_scan:
            await plan_for_wide_scan(self._session)
        row = (await self._session.execute(stmt, params)).one()
        return GeoLogPeriod(
            total_events=row.total_events,
            unique_ips=row.unique_ips,
            unique_countries=row.unique_countries,
            unique_cities=row.unique_cities,
        )

    async def get_time_series(
        self,
        start: datetime,
        end: datetime,
        granularity: StatsGranularity,
        filters: GeoEventFilters,
        tz: str | None = None,
    ) -> list[GeoLogTimeSeriesPoint]:
        """Bucketed event totals and unique IPs, countries and cities.

        ``granularity`` must be HOURLY or DAILY (the controller clamps RAW to
        HOURLY, matching the analytics charts) and only picks the bucket size;
        routing is decided separately from the actual ``start``/``end`` span.
        Server filters and <= 24h windows scan raw geo_events. An hourly-
        bucket override on a > 30d window (``granularity`` HOURLY while the
        window itself is DAILY-routed) also scans raw when any filter is
        active, since hourly CAGG retention doesn't cover ranges that long
        and the stitched per-IP CAGGs only carry the daily rollup there.
        Other country/city/IP-filtered ranges use the stitched per-IP CAGGs;
        unfiltered ranges > 24h use the HLL geo_summary CAGGs.

        With a non-UTC ``tz``, daily buckets are local days: the raw path
        re-buckets exact timestamps, the CAGG paths roll up hourly buckets.
        Windows routed to the daily CAGGs (> 30 days) keep UTC days (see
        use_local_days); the raw path honors ``tz`` regardless of span.
        """
        if granularity not in (StatsGranularity.HOURLY, StatsGranularity.DAILY):
            raise ValueError("granularity must be HOURLY or DAILY")
        interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"
        # Routing (raw vs CAGG) tracks the actual span, independent of the
        # requested bucket size above: a <= 24h span must stay on raw even
        # when the caller asks for hourly buckets on it.
        data_granularity = get_stats_granularity(start, end)
        local_tz = postgres_zone_name(tz) if tz is not None and use_local_days(granularity, start, end, tz) else None
        raw_local_tz = (
            postgres_zone_name(tz)
            if granularity == StatsGranularity.DAILY and tz is not None and tz != "UTC"
            else None
        )

        if (
            filters.forces_raw
            or data_granularity == StatsGranularity.RAW
            or (
                filters.is_active()
                and granularity == StatsGranularity.HOURLY
                and data_granularity == StatsGranularity.DAILY
            )
        ):
            bucket_expr = (
                "time_bucket('1 day', ge.timestamp, CAST(:tz AS TEXT))"
                if raw_local_tz is not None
                else f"time_bucket('{interval}', ge.timestamp)"
            )
            filter_sql, filter_params = filters.sql_conditions("ge", "gl")
            stmt = text(f"""
                SELECT
                    {bucket_expr} AS bucket,
                    CAST(COUNT(*) AS BIGINT) AS total_events,
                    CAST(COUNT(DISTINCT ge.ip_address) AS BIGINT) AS unique_ips,
                    CAST(COUNT(DISTINCT gl.country_code) AS BIGINT) AS unique_countries,
                    CAST(COUNT(DISTINCT gl.city) AS BIGINT) AS unique_cities
                FROM geo_events ge
                JOIN geo_locations gl ON ge.location_id = gl.id
                WHERE ge.timestamp >= :start AND ge.timestamp < :end
                {filter_sql}
                GROUP BY bucket
                ORDER BY bucket ASC
            """)
            params = {"start": start, "end": end, **filter_params}
            if raw_local_tz is not None:
                params["tz"] = raw_local_tz
        elif filters.is_active():
            # Country/city/IP filters: stitched per-IP CAGG rows re-bucketed.
            # CAGG-leg rows carry last_seen = bucket; raw edge rows carry the
            # exact timestamp, so partial head/tail buckets fold correctly.
            # Local days stitch on the hourly CAGG (a daily-CAGG leg would fold
            # a whole UTC day into one local day).
            stitch_granularity = (
                StatsGranularity.HOURLY if local_tz is not None else granularity
            )
            bucket_expr = (
                "time_bucket('1 day', c.last_seen, CAST(:tz AS TEXT))"
                if local_tz is not None
                else f"time_bucket('{interval}', c.last_seen)"
            )
            filter_sql, filter_params = filters.sql_conditions("c", "gl", asn_column="asn")
            stmt = text(f"""
                {stitched_ip_location_cte(stitch_granularity)}
                SELECT
                    {bucket_expr} AS bucket,
                    CAST(SUM(c.event_count) AS BIGINT) AS total_events,
                    CAST(COUNT(DISTINCT c.ip_address) AS BIGINT) AS unique_ips,
                    CAST(COUNT(DISTINCT gl.country_code) AS BIGINT) AS unique_countries,
                    CAST(COUNT(DISTINCT gl.city) AS BIGINT) AS unique_cities
                FROM combined c
                JOIN geo_locations gl ON c.location_id = gl.id
                WHERE TRUE
                {filter_sql}
                GROUP BY bucket
                ORDER BY bucket ASC
            """)
            params = {**stitch_params(start, end, stitch_granularity), **filter_params}
            if local_tz is not None:
                params["tz"] = local_tz
        elif local_tz is not None:
            # GROUP BY 1: a bare "bucket" would resolve to the source column.
            stmt = text("""
                SELECT
                    time_bucket('1 day', bucket, CAST(:tz AS TEXT)) AS bucket,
                    CAST(SUM(total_events) AS BIGINT) AS total_events,
                    CAST(distinct_count(rollup(hll_ips)) AS BIGINT) AS unique_ips,
                    CAST(distinct_count(rollup(hll_countries)) AS BIGINT) AS unique_countries,
                    CAST(distinct_count(rollup(hll_cities)) AS BIGINT) AS unique_cities
                FROM geo_summary_hourly_stats
                WHERE bucket >= time_bucket('1 day', CAST(:start AS timestamptz), CAST(:tz AS TEXT))
                  AND bucket < :end
                GROUP BY 1
                ORDER BY 1 ASC
            """)
            params = {"start": start, "end": end, "tz": local_tz}
        else:
            table = f"geo_summary_{granularity.value}_stats"
            stmt = text(f"""
                SELECT
                    bucket,
                    CAST(total_events AS BIGINT) AS total_events,
                    CAST(distinct_count(hll_ips) AS BIGINT) AS unique_ips,
                    CAST(distinct_count(hll_countries) AS BIGINT) AS unique_countries,
                    CAST(distinct_count(hll_cities) AS BIGINT) AS unique_cities
                FROM {table}
                WHERE bucket >= time_bucket('{interval}', CAST(:start AS timestamptz))
                  AND bucket < :end
                ORDER BY bucket ASC
            """)
            params = {"start": start, "end": end}

        result = await self._session.execute(stmt, params)
        return [
            GeoLogTimeSeriesPoint(
                timestamp=row.bucket,
                total_events=row.total_events or 0,
                unique_ips=row.unique_ips or 0,
                unique_countries=row.unique_countries or 0,
                unique_cities=row.unique_cities or 0,
            )
            for row in result.fetchall()
        ]

    async def get_top_ips(
        self, start: datetime, end: datetime, filters: GeoEventFilters, *, limit: int = 10
    ) -> list[TopGeoIp]:
        """Top IPs by event count across all locations."""
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.forces_raw:
            loc_filter_clause, loc_params = filters.location_id_condition("ge.location_id")
            event_sql, event_params = filters.event_sql_conditions("ge")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                WITH per_loc_ip AS (
                    SELECT
                        ge.location_id,
                        ge.ip_address,
                        COUNT(*) AS event_count,
                        MAX(ge.autonomous_system_number) AS asn,
                        MAX(ge.autonomous_system_organization) AS as_org
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.location_id, ge.ip_address
                )
                SELECT
                    host(p.ip_address) AS ip_address,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    MAX(gl.country_code) AS country_code,
                    MAX(gl.city) AS city,
                    MAX(p.asn) AS asn,
                    MAX(p.as_org) AS as_organization
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                GROUP BY p.ip_address
                ORDER BY event_count DESC, ip_address
                LIMIT :limit
            """)
            window_params: dict = {"start": start, "end": end}
        else:
            loc_filter_clause, loc_params = filters.location_id_condition("c.location_id")
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)},
                per_loc_ip AS (
                    SELECT
                        c.location_id,
                        c.ip_address,
                        SUM(c.event_count) AS event_count,
                        MAX(c.asn) AS asn,
                        MAX(c.as_org) AS as_org
                    FROM combined c
                    WHERE TRUE
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.location_id, c.ip_address
                )
                SELECT
                    host(p.ip_address) AS ip_address,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    MAX(gl.country_code) AS country_code,
                    MAX(gl.city) AS city,
                    MAX(p.asn) AS asn,
                    MAX(p.as_org) AS as_organization
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                GROUP BY p.ip_address
                ORDER BY event_count DESC, ip_address
                LIMIT :limit
            """)
            window_params = stitch_params(start, end, granularity)
        await plan_for_wide_scan(self._session)
        result = await self._session.execute(
            stmt, {**window_params, "limit": limit, **filter_params}
        )
        return [
            TopGeoIp(
                ip_address=row.ip_address,
                event_count=row.event_count,
                country_code=row.country_code,
                city=row.city,
                asn=row.asn,
                as_organization=row.as_organization,
            )
            for row in result.fetchall()
        ]

    async def get_top_countries(
        self, start: datetime, end: datetime, filters: GeoEventFilters, *, limit: int = 10
    ) -> list[TopGeoCountry]:
        """Top countries by event count with exact unique-IP counts."""
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.forces_raw:
            loc_filter_clause, loc_params = filters.location_id_condition("ge.location_id")
            event_sql, event_params = filters.event_sql_conditions("ge")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                WITH per_loc_ip AS (
                    SELECT ge.location_id, ge.ip_address, COUNT(*) AS event_count
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.location_id, ge.ip_address
                )
                SELECT
                    gl.country_code,
                    MAX(gl.country_name) AS country_name,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                GROUP BY gl.country_code
                ORDER BY event_count DESC, country_code
                LIMIT :limit
            """)
            window_params: dict = {"start": start, "end": end}
        else:
            # Collapse per-bucket rows to (location_id, ip_address) in parallel
            # before joining geo_locations and counting distinct IPs.
            loc_filter_clause, loc_params = filters.location_id_condition("c.location_id")
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)},
                per_loc_ip AS (
                    SELECT c.location_id, c.ip_address, SUM(c.event_count) AS event_count
                    FROM combined c
                    WHERE TRUE
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.location_id, c.ip_address
                )
                SELECT
                    gl.country_code,
                    MAX(gl.country_name) AS country_name,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                GROUP BY gl.country_code
                ORDER BY event_count DESC, country_code
                LIMIT :limit
            """)
            window_params = stitch_params(start, end, granularity)
        await plan_for_wide_scan(self._session)
        result = await self._session.execute(
            stmt, {**window_params, "limit": limit, **filter_params}
        )
        return [
            TopGeoCountry(
                country_code=row.country_code,
                country_name=row.country_name,
                event_count=row.event_count,
                unique_ips=row.unique_ips,
            )
            for row in result.fetchall()
        ]

    async def get_top_cities(
        self, start: datetime, end: datetime, filters: GeoEventFilters, *, limit: int = 10
    ) -> list[TopGeoCity]:
        """Top cities by event count (NULL cities excluded)."""
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.forces_raw:
            loc_filter_clause, loc_params = filters.location_id_condition(
                "ge.location_id", require_city=True
            )
            event_sql, event_params = filters.event_sql_conditions("ge")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                WITH per_loc_ip AS (
                    SELECT ge.location_id, ge.ip_address, COUNT(*) AS event_count
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.location_id, ge.ip_address
                )
                SELECT
                    gl.city,
                    MAX(gl.country_code) AS country_code,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                WHERE gl.city IS NOT NULL
                GROUP BY gl.city
                ORDER BY event_count DESC, city
                LIMIT :limit
            """)
            window_params: dict = {"start": start, "end": end}
        else:
            loc_filter_clause, loc_params = filters.location_id_condition(
                "c.location_id", require_city=True
            )
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)},
                per_loc_ip AS (
                    SELECT c.location_id, c.ip_address, SUM(c.event_count) AS event_count
                    FROM combined c
                    WHERE TRUE
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.location_id, c.ip_address
                )
                SELECT
                    gl.city,
                    MAX(gl.country_code) AS country_code,
                    CAST(SUM(p.event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(DISTINCT p.ip_address) AS BIGINT) AS unique_ips
                FROM per_loc_ip p
                JOIN geo_locations gl ON p.location_id = gl.id
                WHERE gl.city IS NOT NULL
                GROUP BY gl.city
                ORDER BY event_count DESC, city
                LIMIT :limit
            """)
            window_params = stitch_params(start, end, granularity)
        await plan_for_wide_scan(self._session)
        result = await self._session.execute(
            stmt, {**window_params, "limit": limit, **filter_params}
        )
        return [
            TopGeoCity(
                city=row.city,
                country_code=row.country_code,
                event_count=row.event_count,
                unique_ips=row.unique_ips,
            )
            for row in result.fetchall()
        ]

    async def get_top_asns(
        self,
        start: datetime,
        end: datetime,
        filters: GeoEventFilters,
        *,
        limit: int = 10,
        drop_snapshot: DropSnapshot | None = None,
    ) -> list[TopGeoAsn]:
        """Top autonomous systems by event count; rows without ASN data excluded."""
        granularity = get_stats_granularity(start, end)
        if granularity == StatsGranularity.RAW or filters.forces_raw:
            loc_filter_clause, loc_params = filters.location_id_condition("ge.location_id")
            event_sql, event_params = filters.event_sql_conditions("ge")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                WITH per_asn_ip AS (
                    SELECT
                        ge.autonomous_system_number AS asn,
                        ge.ip_address,
                        MAX(ge.autonomous_system_organization) AS organization,
                        COUNT(*) AS event_count
                    FROM geo_events ge
                    WHERE ge.timestamp >= :start AND ge.timestamp < :end
                      AND ge.autonomous_system_number IS NOT NULL
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY ge.autonomous_system_number, ge.ip_address
                )
                SELECT
                    asn,
                    MAX(organization) AS organization,
                    CAST(SUM(event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(*) AS BIGINT) AS unique_ips
                FROM per_asn_ip
                GROUP BY asn
                ORDER BY event_count DESC, asn
                LIMIT :limit
            """)
            window_params: dict = {"start": start, "end": end}
        else:
            # Collapse per-bucket rows to (asn, ip_address) in parallel so
            # COUNT(*) gives exact unique IPs without sorting the whole CAGG.
            loc_filter_clause, loc_params = filters.location_id_condition("c.location_id")
            event_sql, event_params = filters.event_sql_conditions("c", asn_column="asn")
            filter_params = {**loc_params, **event_params}
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)},
                per_asn_ip AS (
                    SELECT
                        c.asn,
                        c.ip_address,
                        MAX(c.as_org) AS organization,
                        SUM(c.event_count) AS event_count
                    FROM combined c
                    WHERE c.asn IS NOT NULL
                    {event_sql}
                    {loc_filter_clause}
                    GROUP BY c.asn, c.ip_address
                )
                SELECT
                    asn,
                    MAX(organization) AS organization,
                    CAST(SUM(event_count) AS BIGINT) AS event_count,
                    CAST(COUNT(*) AS BIGINT) AS unique_ips
                FROM per_asn_ip
                GROUP BY asn
                ORDER BY event_count DESC, asn
                LIMIT :limit
            """)
            window_params = stitch_params(start, end, granularity)
        await plan_for_wide_scan(self._session)
        result = await self._session.execute(
            stmt, {**window_params, "limit": limit, **filter_params}
        )
        return [
            TopGeoAsn(
                asn=int(row.asn),
                organization=row.organization,
                category=classify_asn(int(row.asn), drop_snapshot),
                event_count=row.event_count,
                unique_ips=row.unique_ips,
            )
            for row in result.fetchall()
        ]

    async def get_facets(self) -> GeoEventFacets:
        """Distinct country/city/server/ASN values, for filter dropdowns.

        Countries are deduped by code (a non-null name wins) and sorted by
        the displayed name, mirroring AccessLogService.get_facets. Servers
        come from server_daily_stats (real-time aggregated) rather than a
        DISTINCT over raw geo_events, whose cost scales with total volume;
        values persist beyond raw retention like the access-log facets. The
        ASN list falls back to the geo per-IP rollup because an install with
        LOGPARSER_SEND_LOGS=false never writes access_logs, leaving the
        primary rollup permanently empty.
        """
        session = self._session
        country_name = func.max(GeoLocation.country_name)
        country_rows = (
            await session.execute(
                select(GeoLocation.country_code, country_name)
                .group_by(GeoLocation.country_code)
                .order_by(func.coalesce(country_name, GeoLocation.country_code))
            )
        ).all()
        cities = (
            await session.execute(
                select(GeoLocation.city)
                .where(GeoLocation.city.is_not(None))
                .distinct()
                .order_by(GeoLocation.city)
            )
        ).scalars().all()
        servers = (
            await session.execute(text(
                "SELECT DISTINCT server FROM server_daily_stats ORDER BY server"
            ))
        ).scalars().all()
        # The access-log ASN rollup already holds every ASN and organization
        # the same log lines produced; a distinct scan over the geo per-IP
        # views would cost far more for the same list.
        asn_rows = (
            await session.execute(text(
                "SELECT asn, MAX(as_org) AS organization FROM asn_daily_stats "
                "GROUP BY asn ORDER BY MAX(as_org) NULLS LAST, asn"
            ))
        ).all()
        if not asn_rows:
            # Geo-only installs (LOGPARSER_SEND_LOGS=false) never populate
            # access_logs, so asn_daily_stats stays empty forever; fall back
            # to the geo per-IP rollup so the filter still has values.
            asn_rows = (
                await session.execute(text(
                    "SELECT asn, MAX(as_org) AS organization FROM ip_location_daily_stats "
                    "WHERE asn IS NOT NULL GROUP BY asn ORDER BY MAX(as_org) NULLS LAST, asn"
                ))
            ).all()
        return GeoEventFacets(
            countries=[GeoCountryFacet(code=code, name=name or code) for code, name in country_rows],
            cities=list(cities),
            servers=list(servers),
            asns=[GeoAsnFacet(asn=int(row.asn), organization=row.organization) for row in asn_rows],
        )


class GeoLocationService(SQLAlchemyAsyncRepositoryService[GeoLocation]):
    """Repository service for GeoLocation: pagination plus map/top-N reads.

    The read methods delegate to the repository's routed queries (raw
    geo_events vs. location CAGGs depending on range); the service is the
    boundary controllers talk to, keeping handlers free of repository access.
    """

    repository_type = GeoLocationRepository
    repository: GeoLocationRepository

    async def get_traffic_origins(
        self, from_timestamp: datetime, to_timestamp: datetime, *,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> TrafficOrigins:
        """The busiest locations and countries for Overview."""
        return await self.repository.get_traffic_origins(from_timestamp, to_timestamp, muted_networks=muted_networks)

    async def get_all_with_event_counts(
        self,
        from_timestamp: datetime,
        to_timestamp: datetime,
        *,
        country_codes: list[str] | None = None,
        cities: list[str] | None = None,
        ip_addresses: list[str] | None = None,
        ip_addresses_exclude: list[str] | None = None,
        servers: list[str] | None = None,
        asns: list[int] | None = None,
        asns_exclude: list[int] | None = None,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
        country_codes_exclude: list[str] | None = None,
        cities_exclude: list[str] | None = None,
        servers_exclude: list[str] | None = None,
    ) -> list[LocationWithEventCount]:
        """Locations with event counts for the GeoJSON map layer."""
        return await self.repository.get_all_with_event_counts(
            from_timestamp,
            to_timestamp,
            country_codes=country_codes,
            cities=cities,
            ip_addresses=ip_addresses,
            ip_addresses_exclude=ip_addresses_exclude,
            servers=servers,
            asns=asns,
            asns_exclude=asns_exclude,
            muted_networks=muted_networks,
            country_codes_exclude=country_codes_exclude,
            cities_exclude=cities_exclude,
            servers_exclude=servers_exclude,
        )

    async def get_global_top_ips(
        self, from_timestamp: datetime, to_timestamp: datetime, *, limit: int = 5
    ) -> list[tuple[str, int, GeoLocation]]:
        """Global top IPs by event count with their primary location."""
        return await self.repository.get_global_top_ips(
            from_timestamp, to_timestamp, limit=limit
        )

    async def get_location_top_ips(
        self,
        location_id: int,
        from_timestamp: datetime,
        to_timestamp: datetime,
        *,
        limit: int = 5,
    ) -> LocationTopIPs:
        """Top IPs by event count for one location, and its distinct IP count."""
        return await self.repository.get_location_top_ips(
            location_id, from_timestamp, to_timestamp, limit=limit
        )

    async def get_top_countries(
        self, from_timestamp: datetime, to_timestamp: datetime, *, limit: int = 10
    ) -> list[tuple[str, str | None, int]]:
        """Top countries by event count."""
        return await self.repository.get_top_countries(
            from_timestamp, to_timestamp, limit=limit
        )

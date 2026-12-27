"""Repositories for geo-location and geo-event data access.

CAGG Routing:
- RAW (geo_events): For time ranges <= 24 hours (exact granularity needed)
- location_hourly_stats: For time ranges > 24 hours and <= 30 days
- location_daily_stats: For time ranges > 30 days
- ip_location_{hourly,daily}_stats: For top IPs queries, stitched with raw edges
  for exact partial-bucket coverage.

Note: We use hourly CAGGs for up to 30 days because they properly support
real-time aggregation. Daily CAGGs have watermark limitations that can cause
staleness for the current day. For sub-hour ranges, we query raw tables
to get exact time range results.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import Enum
from ipaddress import IPv4Network, IPv6Network

from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from sqlalchemy import text

from geometrikks.domain.geo.models import GeoEvent, GeoLocation
from geometrikks.domain.muted_ips.filters import muted_ip_sql
from geometrikks.lib.cagg_coverage import cagg_pair_subtraction_safe
from geometrikks.lib.ip_filters import ip_match_sql
from geometrikks.lib.scan_planning import plan_for_wide_scan
from geometrikks.lib.time import ensure_utc
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)


class StatsGranularity(Enum):
    """Granularity for query routing."""

    RAW = "raw"  # geo_events table (≤ 24 hours) - exact granularity
    HOURLY = "hourly"  # location_hourly_stats (> 24 hours, ≤ 30 days)
    DAILY = "daily"  # location_daily_stats (> 30 days)


def get_stats_granularity(from_timestamp: datetime, to_timestamp: datetime) -> StatsGranularity:
    """Determine the optimal query source based on time range duration.

    Routing logic:
    - ≤ 24 hours: RAW (query geo_events for exact granularity)
    - > 24 hours, ≤ 30 days: HOURLY CAGG (real-time aggregation provides fresh data)
    - > 30 days: DAILY CAGG (some staleness acceptable for long ranges)

    Note: We use hourly CAGG for up to 30 days because daily CAGGs can't
    do real-time aggregation for the current day (watermark is at next day).

    Args:
        from_timestamp: Start of time range.
        to_timestamp: End of time range.

    Returns:
        StatsGranularity indicating which source to query.
    """
    duration = to_timestamp - from_timestamp

    if duration <= timedelta(hours=24):
        return StatsGranularity.RAW
    elif duration <= timedelta(days=30):
        return StatsGranularity.HOURLY
    else:
        return StatsGranularity.DAILY


def resolve_locations_granularity(
    from_timestamp: datetime,
    to_timestamp: datetime,
    *,
    has_ip_filter: bool,
    has_server_filter: bool,
) -> StatsGranularity:
    """Routing with filters: ``has_ip_filter`` covers any filter that needs
    per-event columns (IP or ASN) and always forces RAW; server filters
    force RAW only until the location CAGGs carry the server dimension."""
    from geometrikks.server import timescale

    granularity = get_stats_granularity(from_timestamp, to_timestamp)
    if has_ip_filter:
        return StatsGranularity.RAW
    if has_server_filter and not timescale.location_caggs_have_server():
        return StatsGranularity.RAW
    return granularity


def use_local_days(
    granularity: StatsGranularity,
    start: datetime,
    end: datetime,
    tz: str | None,
) -> bool:
    """True when daily buckets should be local days in ``tz``.

    Mirrors the analytics twin (this domain keeps its own granularity
    routing): non-UTC daily buckets need hourly source data, so windows
    routed to the daily CAGGs (> 30 days) keep UTC days.
    """
    return (
        granularity == StatsGranularity.DAILY
        and tz is not None
        and tz != "UTC"
        and get_stats_granularity(start, end) != StatsGranularity.DAILY
    )


IP_LOCATION_CAGGS = {
    StatsGranularity.HOURLY: ("ip_location_hourly_stats", "1 hour"),
    StatsGranularity.DAILY: ("ip_location_daily_stats", "1 day"),
}


def stitch_params(
    start: datetime, end: datetime, granularity: StatsGranularity
) -> dict:
    """Bind params for a stitched CAGG read: window edges + inward bucket snap.

    a_start/a_end snap the [start, end) window inward to whole buckets (UTC
    aligned, matching time_bucket). Clamped so a window spanning no complete
    bucket degenerates to a pure raw scan (empty CAGG leg, one head slice
    covering the whole window).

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


def stitched_ip_location_cte(
    granularity: StatsGranularity, *, include_servers: bool = False, include_accuracy: bool = False
) -> str:
    """WITH clause exposing ``combined`` for a per-IP CAGG read.

    Reading a CAGG requires whole buckets, so a window that starts mid-bucket
    used to be floored outward - silently pulling in a partial extra bucket and
    over-counting against the equivalent raw scan. The window is snapped
    *inward* to whole buckets (``stitch_params``; callers bind its params) and
    the leftover head/tail slices are read straight from ``geo_events``, so
    the union is exact.

    ``combined`` yields (location_id, ip_address, event_count, last_seen, asn, as_org); it is
    keyed by IP on all legs, so ``COUNT(DISTINCT ip_address)`` over it stays
    exact rather than summing per-bucket counts. ``last_seen`` is bucket-granular
    for CAGG rows and exact for the raw edge rows.

    Server arrays are optional so count-only readers do not fetch them.
    """
    from geometrikks.server.timescale import accuracy_cagg_available

    table, _ = IP_LOCATION_CAGGS[granularity]
    aggregate_accuracy = raw_accuracy = ""
    if include_accuracy:
        aggregate_accuracy = (
            ", s.min_accuracy_radius_km, s.max_accuracy_radius_km"
            if accuracy_cagg_available(table)
            else ", NULL::integer AS min_accuracy_radius_km, NULL::integer AS max_accuracy_radius_km"
        )
        raw_accuracy = ", ge.accuracy_radius_km, ge.accuracy_radius_km"
    return f"""
        WITH combined AS (
            SELECT s.location_id, s.ip_address, s.event_count, s.bucket AS last_seen,
                   s.asn, s.as_org{aggregate_accuracy}{", s.servers" if include_servers else ""}
            FROM {table} s
            WHERE s.bucket >= :a_start AND s.bucket < :a_end
            UNION ALL
            SELECT ge.location_id, ge.ip_address, CAST(1 AS BIGINT), ge.timestamp,
                   ge.autonomous_system_number, ge.autonomous_system_organization{raw_accuracy}
                   {", ARRAY[ge.server] AS servers" if include_servers else ""}
            FROM geo_events ge
            WHERE ge.timestamp >= :start AND ge.timestamp < :a_start
            UNION ALL
            SELECT ge.location_id, ge.ip_address, CAST(1 AS BIGINT), ge.timestamp,
                   ge.autonomous_system_number, ge.autonomous_system_organization{raw_accuracy}
                   {", ARRAY[ge.server] AS servers" if include_servers else ""}
            FROM geo_events ge
            WHERE ge.timestamp >= :a_end AND ge.timestamp < :end
        )
    """


@dataclass
class TopIP:
    """Top IP with event count for a location."""

    ip_address: str
    event_count: int
    asn: int | None = None
    as_organization: str | None = None
    min_accuracy_radius_km: int | None = None
    max_accuracy_radius_km: int | None = None


@dataclass
class LocationTopIPs:
    """A location's busiest IPs, and how many distinct IPs it had in the range."""

    top_ips: list[TopIP]
    unique_ips: int


@dataclass(frozen=True, slots=True)
class LocationSummary:
    """Lightweight GeoLocation projection for GeoJSON and map reads.

    Avoids instantiating thousands of SQLAlchemy ORM objects and transferring
    unused PostGIS geography blobs when building the map FeatureCollection.
    """

    id: int
    latitude: float
    longitude: float
    geohash: str
    country_code: str
    country_name: str
    state: str | None
    state_code: str | None
    city: str | None
    postal_code: str | None
    timezone: str | None
    last_hit: datetime | None


@dataclass(slots=True)
class TrafficOrigins:
    """Country totals and map points ranked over the same locations."""

    events: int
    countries: int
    points: list[tuple[float, float]]
    top_countries: list[tuple[str, str, int]]


@dataclass(slots=True)
class LocationWithEventCount:
    """GeoLocation summary with aggregated event count."""

    location: LocationSummary
    event_count: int


def _location_subquery_sql(alias: str, location_filters_sql: str) -> str:
    if not location_filters_sql:
        return ""
    return f" AND {alias}.location_id IN (SELECT id FROM geo_locations gl WHERE TRUE{location_filters_sql})"


class GeoLocationRepository(SQLAlchemyAsyncRepository[GeoLocation]):
    """Repository for GeoLocation model."""

    model_type = GeoLocation

    async def get_by_geohash(self, geohash: str) -> GeoLocation | None:
        """Find a GeoLocation by its geohash.

        Args:
            geohash: The geohash string to search for.

        Returns:
            GeoLocation if found, None otherwise.
        """
        return await self.get_one_or_none(geohash=geohash)

    async def get_by_country_code(self, country_code: str) -> list[GeoLocation]:
        """Retrieve all GeoLocations for a given country code.

        Args:
            country_code: ISO 3166-1 alpha-2 country code (e.g., 'US', 'DE').

        Returns:
            List of GeoLocation instances matching the country code.
        """
        return await self.get_many(country_code=country_code)

    async def get_all_with_event_counts(
        self,
        from_timestamp: datetime,
        to_timestamp: datetime,
        country_codes: list[str] | None = None,
        cities: list[str] | None = None,
        ip_addresses: list[str] | None = None,
        ip_addresses_exclude: list[str] | None = None,
        servers: list[str] | None = None,
        asns: list[int] | None = None,
        asns_exclude: list[int] | None = None,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
        *,
        country_codes_exclude: list[str] | None = None,
        cities_exclude: list[str] | None = None,
        servers_exclude: list[str] | None = None,
    ) -> list[LocationWithEventCount]:
        """Retrieve all GeoLocations with their associated event counts.

        Routes to optimal source based on time range:
        - ≤ 24 hours: RAW geo_events table (exact granularity)
        - > 24 hours, ≤ 30 days: location_hourly_stats CAGG
        - > 30 days: location_daily_stats CAGG

        An IP or ASN filter always forces the RAW branch regardless of
        range: the location CAGGs carry neither dimension, and such queries
        are bounded by raw retention (default 180d). ``muted_networks`` alone
        (with optional country/city filters) stays on the CAGG path by
        subtracting matching ``ip_location_*_stats`` counts from
        ``location_*_stats``; combining ``muted_networks`` with ``servers`` or
        ``servers_exclude`` falls back to RAW because ``ip_location_*_stats``
        has no per-server counts. A server filter alone forces RAW only until the location CAGGs
        carry the server dimension (see ``timescale.location_caggs_have_server``);
        once they do, server filters read the CAGGs like any other range-only
        query.

        Args:
            from_timestamp: Start datetime for filtering events.
            to_timestamp: End datetime for filtering events.
            country_codes: Optional ISO country codes to filter to.
            cities: Optional city names to filter to.
            ip_addresses: Optional IPs or CIDR ranges to include (caller must validate).
            ip_addresses_exclude: Optional IPs or CIDR ranges to exclude (caller must validate).
            servers: Optional servers to filter to.
            asns: Optional autonomous system numbers to filter to.
            asns_exclude: Optional autonomous system numbers to exclude.
            muted_networks: Networks to leave out, with their IPv4-mapped twins already added; stays on CAGG subtraction unless combined with a server include or exclude, or an IP/ASN filter.
            country_codes_exclude: Optional ISO country codes to leave out.
            cities_exclude: Optional city names to leave out. Locations without a city stay in.
            servers_exclude: Optional servers to leave out. Routes like ``servers``.

        Returns:
            list[LocationWithEventCount]: List containing location and event count.

        Raises:
            ValueError: If from_timestamp or to_timestamp are not timezone-aware datetimes.
        """
        if not isinstance(from_timestamp, datetime) or not isinstance(to_timestamp, datetime):
            raise ValueError("from_timestamp and to_timestamp must be datetime instances")
        if not from_timestamp.tzinfo or not to_timestamp.tzinfo:
            raise ValueError("from_timestamp and to_timestamp must be timezone-aware")

        granularity = resolve_locations_granularity(
            from_timestamp,
            to_timestamp,
            has_ip_filter=bool(
                ip_addresses
                or ip_addresses_exclude
                or asns
                or asns_exclude
                or (muted_networks and (servers or servers_exclude))
            ),
            has_server_filter=bool(servers or servers_exclude),
        )
        if granularity != StatsGranularity.RAW and muted_networks:
            from_utc = ensure_utc(from_timestamp)
            bucket_start = (
                from_utc.replace(hour=0, minute=0, second=0, microsecond=0)
                if granularity == StatsGranularity.DAILY
                else from_utc.replace(minute=0, second=0, microsecond=0)
            )
            if not await cagg_pair_subtraction_safe(
                self.session,
                base_cagg=f"location_{granularity.value}_stats",
                sub_cagg=f"ip_location_{granularity.value}_stats",
                raw_table="geo_events",
                bucket_start=bucket_start,
                to_ts=to_timestamp,
                require_base_covers_raw=(granularity == StatsGranularity.HOURLY),
            ):
                granularity = StatsGranularity.RAW

        logger.debug(
            "get_all_with_event_counts: using %s for range %s to %s",
            granularity.value,
            from_timestamp,
            to_timestamp,
        )

        location_filters_sql = ""
        event_filters_sql = ""
        params: dict[str, object] = {"from_ts": from_timestamp, "to_ts": to_timestamp}
        if country_codes:
            location_filters_sql += " AND gl.country_code = ANY(:country_codes)"
            params["country_codes"] = [c.upper() for c in country_codes]
        if cities:
            location_filters_sql += " AND gl.city = ANY(:cities)"
            params["cities"] = cities
        if country_codes_exclude:
            location_filters_sql += " AND NOT (gl.country_code = ANY(:filter_countries_excl))"
            params["filter_countries_excl"] = [code.upper() for code in country_codes_exclude]
        if cities_exclude:
            location_filters_sql += " AND (gl.city IS NULL OR NOT (gl.city = ANY(:filter_cities_excl)))"
            params["filter_cities_excl"] = list(cities_exclude)
        # ge-aliased IP conditions are safe here: an IP filter always forces
        # the RAW branch above, and only that branch joins geo_events as ge.
        if ip_addresses:
            clause, ip_params = ip_match_sql("ge.ip_address", ip_addresses, "filter_ips")
            event_filters_sql += f" AND {clause}"
            params.update(ip_params)
        if ip_addresses_exclude:
            clause, ip_params = ip_match_sql("ge.ip_address", ip_addresses_exclude, "filter_ips_excl")
            event_filters_sql += f" AND NOT ({clause})"
            params.update(ip_params)
        if muted_networks and granularity == StatsGranularity.RAW:
            params["muted_networks"] = list(muted_networks)
            event_filters_sql += " AND NOT (ge.ip_address <<= ANY(CAST(:muted_networks AS cidr[])))"
        if asns:
            event_filters_sql += " AND ge.autonomous_system_number = ANY(CAST(:filter_asns AS bigint[]))"
            params["filter_asns"] = [int(a) for a in asns]
        if asns_exclude:
            event_filters_sql += (
                " AND (ge.autonomous_system_number IS NULL OR NOT "
                "(ge.autonomous_system_number = ANY(CAST(:filter_asns_excl AS bigint[]))))"
            )
            params["filter_asns_excl"] = [int(a) for a in asns_exclude]

        # Server is aliased per branch: ge in RAW, ls in the CAGGs (only
        # reachable there once the server dimension exists).
        server_sql = ""
        cagg_server_sql = ""
        if servers:
            params["filter_servers"] = list(servers)
            server_sql += " AND ge.server = ANY(:filter_servers)"
            cagg_server_sql += " AND ls.server = ANY(:filter_servers)"
        if servers_exclude:
            params["filter_servers_excl"] = list(servers_exclude)
            server_sql += " AND NOT (ge.server = ANY(:filter_servers_excl))"
            cagg_server_sql += " AND NOT (ls.server = ANY(:filter_servers_excl))"

        location_cols = (
            "gl.id, gl.latitude, gl.longitude, gl.geohash, "
            "gl.country_code, gl.country_name, gl.state, gl.state_code, "
            "gl.city, gl.postal_code, gl.timezone, gl.last_hit"
        )
        if granularity == StatsGranularity.RAW:
            # Query raw geo_events table for exact time range granularity
            stmt = text(f"""
                SELECT
                    {location_cols},
                    CAST(COUNT(ge.id) AS INTEGER) AS event_count
                FROM geo_locations gl
                JOIN geo_events ge ON ge.location_id = gl.id
                WHERE ge.timestamp >= :from_ts AND ge.timestamp < :to_ts{location_filters_sql}{event_filters_sql}{server_sql}
                GROUP BY gl.id
                ORDER BY event_count DESC, gl.id
            """)
        else:
            assert not event_filters_sql, "Event-level filters require the raw geo_events path"
            # Query appropriate CAGG; aggregate per location before joining
            # geo_locations so Postgres joins thousands of groups instead of
            # hundreds of thousands of hourly buckets.
            table = f"location_{granularity.value}_stats"
            bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

            # Floor start time to bucket boundary for CAGG queries
            # Use CAST() instead of :: to avoid SQLAlchemy parameter parsing issues
            cagg_location_sql = _location_subquery_sql("ls", location_filters_sql)
            if muted_networks:
                assert not cagg_server_sql, "Muted + server filters require the raw geo_events path"
                ip_table = f"ip_location_{granularity.value}_stats"
                muted_location_sql = _location_subquery_sql("ip", location_filters_sql)
                muted_ip_sql, muted_ip_params = ip_match_sql(
                    "ip.ip_address", [str(network) for network in muted_networks], "muted_ip"
                )
                params.update(muted_ip_params)
                # Join on (bucket, location_id) so buckets retained in ip_location_*_stats
                # from before a location_*_stats rebuild never over-subtract.
                stmt = text(f"""
                    WITH base AS (
                        SELECT
                            ls.bucket,
                            ls.location_id,
                            SUM(ls.event_count) AS event_count
                        FROM {table} ls
                        WHERE ls.bucket >= time_bucket('{bucket_interval}', CAST(:from_ts AS timestamptz))
                          AND ls.bucket < :to_ts{cagg_location_sql}
                        GROUP BY ls.bucket, ls.location_id
                    ),
                    muted AS (
                        SELECT
                            ip.bucket,
                            ip.location_id,
                            SUM(ip.event_count) AS event_count
                        FROM {ip_table} ip
                        WHERE ip.bucket >= time_bucket('{bucket_interval}', CAST(:from_ts AS timestamptz))
                          AND ip.bucket < :to_ts
                          AND {muted_ip_sql}{muted_location_sql}
                        GROUP BY ip.bucket, ip.location_id
                    ),
                    net AS (
                        SELECT
                            b.location_id,
                            CAST(
                                SUM(GREATEST(0, b.event_count - COALESCE(m.event_count, 0)))
                                AS INTEGER
                            ) AS event_count
                        FROM base b
                        LEFT JOIN muted m
                          ON m.bucket = b.bucket AND m.location_id = b.location_id
                        GROUP BY b.location_id
                        HAVING SUM(GREATEST(0, b.event_count - COALESCE(m.event_count, 0))) > 0
                    )
                    SELECT
                        {location_cols},
                        n.event_count
                    FROM net n
                    JOIN geo_locations gl ON gl.id = n.location_id
                    ORDER BY n.event_count DESC, gl.id
                """)
            else:
                stmt = text(f"""
                    WITH counts AS (
                        SELECT
                            ls.location_id,
                            CAST(COALESCE(SUM(ls.event_count), 0) AS INTEGER) AS event_count
                        FROM {table} ls
                        WHERE ls.bucket >= time_bucket('{bucket_interval}', CAST(:from_ts AS timestamptz))
                          AND ls.bucket < :to_ts{cagg_server_sql}{cagg_location_sql}
                        GROUP BY ls.location_id
                    )
                    SELECT
                        {location_cols},
                        c.event_count
                    FROM counts c
                    JOIN geo_locations gl ON gl.id = c.location_id
                    ORDER BY c.event_count DESC, gl.id
                """)

        result = await self.session.execute(stmt, params)
        rows = result.fetchall()

        if not rows:
            return []

        return [
            LocationWithEventCount(
                location=LocationSummary(
                    id=row.id,
                    latitude=row.latitude,
                    longitude=row.longitude,
                    geohash=row.geohash,
                    country_code=row.country_code,
                    country_name=row.country_name,
                    state=row.state,
                    state_code=row.state_code,
                    city=row.city,
                    postal_code=row.postal_code,
                    timezone=row.timezone,
                    last_hit=row.last_hit,
                ),
                event_count=row.event_count,
            )
            for row in rows
        ]

    async def get_location_top_ips(
        self, location_id: int, from_timestamp: datetime, to_timestamp: datetime, limit: int = 5
    ) -> LocationTopIPs:
        """Get top N IPs for a specific location by event count.

        Routes to optimal source based on time range:
        - <= 24 hours: RAW geo_events table
        - > 24 hours, <= 30 days: ip_location_hourly_stats (stitched-exact)
        - > 30 days: ip_location_daily_stats (stitched-exact)

        Args:
            location_id: The location ID to get top IPs for.
            from_timestamp: Start datetime for filtering events.
            to_timestamp: End datetime for filtering events.
            limit: Maximum number of IPs to return.

        Returns:
            The top IPs and the count of distinct IPs at the location. Each
            IP's network comes from its newest event with an ASN, or on the
            CAGG path from the newest bucket with one. The CAGGs keep the ASN
            and the organization as separate MAX columns, so a bucket in which
            the IP changed networks can pair one network's number with the
            other's name.
        """
        if not isinstance(from_timestamp, datetime) or not isinstance(to_timestamp, datetime):
            raise ValueError("from_timestamp and to_timestamp must be datetime instances")
        if not from_timestamp.tzinfo or not to_timestamp.tzinfo:
            raise ValueError("from_timestamp and to_timestamp must be timezone-aware")

        granularity = get_stats_granularity(from_timestamp, to_timestamp)

        logger.debug(
            "get_location_top_ips: using %s for location %d, range %s to %s",
            granularity.value,
            location_id,
            from_timestamp,
            to_timestamp,
        )

        if granularity == StatsGranularity.RAW:
            stmt = text("""
                SELECT
                    ip_address,
                    CAST(COUNT(*) AS INTEGER) AS event_count,
                    MIN(accuracy_radius_km) AS min_accuracy_radius_km,
                    MAX(accuracy_radius_km) AS max_accuracy_radius_km,
                    (ARRAY_AGG(autonomous_system_number ORDER BY timestamp DESC)
                        FILTER (WHERE autonomous_system_number IS NOT NULL))[1] AS asn,
                    (ARRAY_AGG(autonomous_system_organization ORDER BY timestamp DESC)
                        FILTER (WHERE autonomous_system_number IS NOT NULL))[1] AS as_org,
                    CAST(COUNT(*) OVER () AS INTEGER) AS unique_ips
                FROM geo_events
                WHERE location_id = :location_id
                  AND timestamp >= :start AND timestamp < :end
                GROUP BY ip_address
                ORDER BY event_count DESC, ip_address
                LIMIT :limit
            """)
        else:
            # Stitched read: whole buckets from the hourly/daily per-IP CAGG,
            # partial head/tail from raw geo_events, so the window is exact.
            stmt = text(f"""
                {stitched_ip_location_cte(granularity, include_accuracy=True)}
                SELECT
                    ip_address,
                    CAST(SUM(event_count) AS INTEGER) AS event_count,
                    MIN(min_accuracy_radius_km) AS min_accuracy_radius_km,
                    MAX(max_accuracy_radius_km) AS max_accuracy_radius_km,
                    (ARRAY_AGG(asn ORDER BY last_seen DESC) FILTER (WHERE asn IS NOT NULL))[1] AS asn,
                    (ARRAY_AGG(as_org ORDER BY last_seen DESC) FILTER (WHERE asn IS NOT NULL))[1] AS as_org,
                    CAST(COUNT(*) OVER () AS INTEGER) AS unique_ips
                FROM combined
                WHERE location_id = :location_id
                GROUP BY ip_address
                ORDER BY event_count DESC, ip_address
                LIMIT :limit
            """)

        if granularity == StatsGranularity.RAW:
            params: dict = {"start": from_timestamp, "end": to_timestamp}
        else:
            params = stitch_params(from_timestamp, to_timestamp, granularity)
        result = await self.session.execute(
            stmt, {"location_id": location_id, "limit": limit, **params}
        )
        rows = result.fetchall()

        # COUNT(*) OVER () runs before LIMIT, so every row carries the location's
        # distinct IP count.
        return LocationTopIPs(
            top_ips=[
                TopIP(
                    ip_address=str(row.ip_address),
                    event_count=row.event_count,
                    asn=row.asn,
                    as_organization=row.as_org,
                    min_accuracy_radius_km=row.min_accuracy_radius_km,
                    max_accuracy_radius_km=row.max_accuracy_radius_km,
                )
                for row in rows
            ],
            unique_ips=rows[0].unique_ips if rows else 0,
        )

    async def get_global_top_ips(
        self, from_timestamp: datetime, to_timestamp: datetime, limit: int = 5
    ) -> list[tuple[str, int, GeoLocation]]:
        """Get global top N IPs by event count with their primary location.

        Routes to optimal source based on time range:
        - <= 24 hours: RAW geo_events table
        - > 24 hours, <= 30 days: ip_location_hourly_stats (stitched-exact)
        - > 30 days: ip_location_daily_stats (stitched-exact)

        For IPs that appear in multiple locations, returns the location
        where they have the highest event count.

        Args:
            from_timestamp: Start datetime for filtering events.
            to_timestamp: End datetime for filtering events.
            limit: Maximum number of IPs to return.

        Returns:
            List of tuples containing (ip_address, event_count, GeoLocation).
        """
        granularity = get_stats_granularity(from_timestamp, to_timestamp)

        logger.debug(
            "get_global_top_ips: using %s for range %s to %s",
            granularity.value,
            from_timestamp,
            to_timestamp,
        )

        if granularity == StatsGranularity.RAW:
            stmt = text("""
                SELECT
                    CAST(COUNT(*) AS INTEGER) AS total_count,
                    location_id,
                    ip_address
                FROM geo_events
                WHERE timestamp >= :start AND timestamp < :end
                GROUP BY location_id, ip_address
                ORDER BY total_count DESC, location_id, ip_address
                LIMIT :fetch_limit
            """)
        else:
            stmt = text(f"""
                {stitched_ip_location_cte(granularity)}
                SELECT
                    CAST(SUM(event_count) AS INTEGER) AS total_count,
                    location_id,
                    ip_address
                FROM combined
                GROUP BY location_id, ip_address
                ORDER BY total_count DESC, location_id, ip_address
                LIMIT :fetch_limit
            """)

        if granularity == StatsGranularity.RAW:
            params: dict = {"start": from_timestamp, "end": to_timestamp}
        else:
            params = stitch_params(from_timestamp, to_timestamp, granularity)
        result = await self.session.execute(stmt, {
            **params,
            "fetch_limit": limit * 10,  # Fetch more to account for deduplication
        })

        # Dedupe by IP, keeping highest count location
        seen_ips: set[str] = set()
        top_ips: list[tuple[str, int, GeoLocation]] = []
        for total_count, loc_id, ip in result.all():
            if ip not in seen_ips and len(top_ips) < limit:
                seen_ips.add(ip)
                location = await self.session.get(GeoLocation, loc_id)
                if location:
                    top_ips.append((ip, total_count, location))

        return top_ips

    async def get_traffic_origins(
        self, from_timestamp: datetime, to_timestamp: datetime, *,
        muted_networks: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> TrafficOrigins:
        """Rank map points and countries independently so the point limit cannot change the shares."""
        granularity = get_stats_granularity(from_timestamp, to_timestamp)
        muted_sql, params = muted_ip_sql(muted_networks)
        if muted_networks:
            await plan_for_wide_scan(self.session)
        if granularity == StatsGranularity.RAW or muted_networks:
            counts = f"""
                SELECT location_id, COUNT(*) AS hits
                FROM geo_events
                WHERE timestamp >= :from_ts AND timestamp < :to_ts {muted_sql}
                GROUP BY location_id
            """
        else:
            interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"
            counts = f"""
                SELECT location_id, SUM(event_count) AS hits
                FROM location_{granularity.value}_stats
                WHERE bucket >= time_bucket('{interval}', CAST(:from_ts AS timestamptz))
                  AND bucket < :to_ts
                GROUP BY location_id
            """
        stmt = text(f"""
            WITH counts AS ({counts}),
            places AS (
                SELECT gl.id, gl.longitude, gl.latitude, gl.country_code, gl.country_name, c.hits
                FROM counts c JOIN geo_locations gl ON gl.id = c.location_id
            ),
            countries AS (
                SELECT country_code, MIN(country_name) AS country_name, SUM(hits) AS event_count
                FROM places
                WHERE country_code <> ''
                GROUP BY country_code
            )
            SELECT
                (SELECT COALESCE(SUM(hits), 0) FROM places) AS events,
                (SELECT COUNT(*) FROM countries) AS countries,
                ARRAY(
                    SELECT ARRAY[longitude, latitude] FROM places
                    WHERE longitude BETWEEN -180 AND 180 AND latitude BETWEEN -90 AND 90
                    ORDER BY hits DESC, id LIMIT 16
                ) AS points,
                (SELECT json_agg(ranked ORDER BY event_count DESC, country_code)
                 FROM (
                     SELECT * FROM countries ORDER BY event_count DESC, country_code LIMIT 4
                 ) ranked) AS top_countries
        """)
        result = await self.session.execute(stmt, {"from_ts": from_timestamp, "to_ts": to_timestamp, **params})
        row = result.one()
        return TrafficOrigins(
            events=int(row.events),
            countries=row.countries,
            points=[(lon, lat) for lon, lat in row.points],
            top_countries=[
                (country["country_code"], country["country_name"], country["event_count"])
                for country in row.top_countries or ()
            ],
        )

    async def get_top_countries(
        self, from_timestamp: datetime, to_timestamp: datetime, limit: int = 10
    ) -> list[tuple[str, str | None, int]]:
        """Get top N countries by event count.

        Routes to optimal source based on time range:
        - ≤ 24 hours: RAW geo_events + geo_locations tables
        - > 24 hours, ≤ 30 days: location_hourly_stats CAGG
        - > 30 days: location_daily_stats CAGG

        Args:
            from_timestamp: Start datetime for filtering events.
            to_timestamp: End datetime for filtering events.
            limit: Maximum number of countries to return.

        Returns:
            List of tuples containing (country_code, country_name, event_count).
        """
        if not isinstance(from_timestamp, datetime) or not isinstance(to_timestamp, datetime):
            raise ValueError("from_timestamp and to_timestamp must be datetime instances")
        if not from_timestamp.tzinfo or not to_timestamp.tzinfo:
            raise ValueError("from_timestamp and to_timestamp must be timezone-aware")

        granularity = get_stats_granularity(from_timestamp, to_timestamp)

        logger.debug(
            "get_top_countries: using %s for range %s to %s",
            granularity.value,
            from_timestamp,
            to_timestamp,
        )

        if granularity == StatsGranularity.RAW:
            # Query raw geo_events + geo_locations tables for exact time range granularity
            stmt = text("""
                SELECT
                    gl.country_code,
                    gl.country_name,
                    CAST(COUNT(ge.id) AS INTEGER) AS event_count
                FROM geo_events ge
                JOIN geo_locations gl ON ge.location_id = gl.id
                WHERE ge.timestamp >= :from_ts AND ge.timestamp < :to_ts
                  AND gl.country_code IS NOT NULL
                GROUP BY gl.country_code, gl.country_name
                ORDER BY event_count DESC, gl.country_code
                LIMIT :limit
            """)
        else:
            # Query appropriate CAGG joined with geo_locations
            table = f"location_{granularity.value}_stats"
            bucket_interval = "1 hour" if granularity == StatsGranularity.HOURLY else "1 day"

            stmt = text(f"""
                SELECT
                    gl.country_code,
                    gl.country_name,
                    CAST(COALESCE(SUM(ls.event_count), 0) AS INTEGER) AS event_count
                FROM {table} ls
                JOIN geo_locations gl ON ls.location_id = gl.id
                WHERE ls.bucket >= time_bucket('{bucket_interval}', CAST(:from_ts AS timestamptz))
                  AND ls.bucket < :to_ts
                  AND gl.country_code IS NOT NULL
                GROUP BY gl.country_code, gl.country_name
                ORDER BY event_count DESC, gl.country_code
                LIMIT :limit
            """)

        result = await self.session.execute(
            stmt,
            {
                "from_ts": from_timestamp,
                "to_ts": to_timestamp,
                "limit": limit,
            },
        )
        rows = result.fetchall()

        return [(row.country_code, row.country_name, row.event_count) for row in rows]


class GeoEventRepository(SQLAlchemyAsyncRepository[GeoEvent]):
    """Repository for GeoEvent model."""

    model_type = GeoEvent
    
    
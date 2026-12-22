"""Services for access log data."""
from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import Any

from advanced_alchemy.filters import (
    BeforeAfter,
    FilterTypes,
    LimitOffset,
    OnBeforeAfter,
    StatementFilter,
)
from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from advanced_alchemy.service import SQLAlchemyAsyncRepositoryService
from sqlalchemy import (
    Row,
    Select,
    func,
    or_,
    select,
    text,
)
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.logs.filter_value_search import (
    FilterValueTotals,
    filter_value_totals,
    load_filter_value_totals,
    match_filter_values,
)
from geometrikks.domain.logs.listed import ListedFilter
from geometrikks.domain.logs.models import AccessLog, AccessLogDebug
from geometrikks.domain.logs.raw_line_fields import raw_line_fields
from geometrikks.domain.logs.schemas import (
    AccessLogDebugEntry,
    AccessLogDebugStats,
    AccessLogFacets,
    AsnFacet,
    CountryFacet,
    FilterValueMatches,
    ParseErrorCount,
    TimelineBucket,
)
from geometrikks.domain.logs.sorting import page_from_far_end
from geometrikks.domain.logs.timeline import TimelineGranularity, count_by_bucket
from geometrikks.domain.muted_ips.filters import (
    MutedIpsIncludeFilter,
    MutedNetworksFilter,
)
from geometrikks.domain.muted_ips.networks import host_ips_if_all_single
from geometrikks.lib.ip_filters import ip_match_clause
from geometrikks.lib.scan_planning import (
    plan_for_wide_scan,
    reset_bucketed_scan_overrides,
)
from geometrikks.lib.snapshots import begin_snapshot
from geometrikks.server.logging import get_logger

logger = get_logger(__name__)


class AccessLogService(SQLAlchemyAsyncRepositoryService[AccessLog]):
    """Repository service for AccessLog, providing filtering and pagination."""

    class Repo(SQLAlchemyAsyncRepository[AccessLog]):
        model_type = AccessLog

    repository_type = Repo

    async def get_line(self, log_id: int, timestamp: datetime) -> AccessLog | None:
        """One line by its primary key. The timestamp keeps the read to one chunk."""
        return await self.get_one_or_none(AccessLog.id == log_id, AccessLog.timestamp == timestamp)

    async def get_page(self, *filters: FilterTypes) -> tuple[Sequence[AccessLog], int]:
        """One page of lines and the total, read from the far end of the list when that skips far fewer rows.

        Raises:
            RuntimeError: The session already ran a statement, so the two queries can't share a snapshot.
        """
        # Two queries (page + count(*)) instead of one with count(*) OVER ().
        # The window function forces every row in the filter window through the
        # sort before LIMIT applies: on the compressed hypertable that
        # decompresses all matching chunks (~15s over 365d / 17M rows), while the
        # split queries run in milliseconds. Timescale answers the bare count(*)
        # from compressed-batch metadata without decompressing.
        #
        # An offset from the far end depends on the total, so a line arriving
        # between the two queries would shift the page.
        session = self.repository.session
        await begin_snapshot(session)
        listed = any(isinstance(criterion, ListedFilter) for criterion in filters)
        if listed:
            await plan_for_wide_scan(session)
        total = await self.count(*filters)
        page = next((candidate for candidate in filters if isinstance(candidate, LimitOffset)), None)
        if page is not None and page.offset >= total:
            return [], total
        far_end_filters = page_from_far_end(list(filters), total)
        if listed:
            # LIMIT can favor a nested loop that checks every listed client against
            # every request when the selected hosts have few or no matches.
            await session.execute(text("SET LOCAL enable_nestloop = off"))
        rows = await self.get_many(*(far_end_filters or filters))
        if listed:
            # On failure the request rolls back. A reset in an aborted transaction would hide the query error.
            await session.execute(text("SET LOCAL enable_nestloop = DEFAULT"))
        return (rows[::-1] if far_end_filters is not None else rows), total

    async def get_facets(self) -> AccessLogFacets:
        """Distinct country/city/host/server/log-format/ASN values, for filter dropdowns.

        Countries and cities come from log_ip_daily_stats, hosts from
        host_daily_stats, servers and log formats from
        log_source_daily_stats, and ASNs from asn_daily_stats (all real-time
        aggregated), not the raw
        hypertable: the facet query cost then scales with distinct values per
        day instead of total log volume. Values persist beyond raw retention
        (daily CAGGs keep history), which is the desired behavior for filter
        dropdowns.

        Rows without geo data (NULL columns) are excluded; ``name`` falls back
        to the code when ``country_name`` is missing. Countries are deduped by
        code (a non-null name wins over NULL) and sorted by the displayed name.
        """
        session = self.repository.session
        country_rows = (
            await session.execute(text(
                "SELECT country_code, MAX(country_name) AS name "
                "FROM log_ip_daily_stats "
                "WHERE country_code IS NOT NULL "
                "GROUP BY country_code "
                "ORDER BY COALESCE(MAX(country_name), country_code)"
            ))
        ).all()
        cities = (
            await session.execute(text(
                "SELECT DISTINCT city FROM log_ip_daily_stats "
                "WHERE city IS NOT NULL ORDER BY city"
            ))
        ).scalars().all()
        hosts = (
            await session.execute(text(
                "SELECT DISTINCT host FROM host_daily_stats ORDER BY host"
            ))
        ).scalars().all()
        servers = (
            await session.execute(text(
                "SELECT DISTINCT server FROM log_source_daily_stats "
                "WHERE server IS NOT NULL ORDER BY server"
            ))
        ).scalars().all()
        log_formats = (
            await session.execute(text(
                "SELECT DISTINCT log_format FROM log_source_daily_stats "
                "WHERE log_format IS NOT NULL ORDER BY log_format"
            ))
        ).scalars().all()
        asn_rows = (
            await session.execute(text(
                "SELECT asn, MAX(as_org) AS organization FROM asn_daily_stats "
                "GROUP BY asn ORDER BY MAX(as_org) NULLS LAST, asn"
            ))
        ).all()
        return AccessLogFacets(
            countries=[CountryFacet(code=code, name=name or code) for code, name in country_rows],
            cities=list(cities),
            hosts=list(hosts),
            servers=list(servers),
            log_formats=list(log_formats),
            asns=[AsnFacet(asn=int(row.asn), organization=row.organization) for row in asn_rows],
        )

    async def search_filter_values(self, query: str, limit: int) -> FilterValueMatches:
        """The busiest countries, cities, hosts, servers and ASNs whose name holds ``query``."""
        bind = self.repository.session.bind
        # A reload outlives the request, so it needs the engine, not the request's own connection.
        engine = bind.engine if isinstance(bind, AsyncConnection) else bind

        async def load() -> FilterValueTotals:
            # Its own session: a reload can outlive the request that started it.
            async with AsyncSession(engine) as session:
                return await load_filter_value_totals(session)

        totals = await filter_value_totals.get(load)
        return match_filter_values(totals, query, limit)

    async def count_by_bucket(
        self,
        filters: Sequence[StatementFilter],
        *,
        granularity: TimelineGranularity,
        tz: str,
    ) -> dict[datetime, TimelineBucket]:
        """Lines per bucket by status class, under the same filters a list query takes."""
        status = AccessLog.status_code
        counts = {
            "total": func.count(),
            **{
                f"s{low // 100}xx": func.count().filter(status.between(low, low + 99))
                for low in (200, 300, 400, 500)
            },
        }
        muted_split = _split_time_only_muted_hosts(filters)
        await plan_for_wide_scan(self.repository.session, mode="bucketed")
        try:
            if muted_split is not None:
                # Subtract a Bloom-filtered scan of the muted hosts from the
                # unmuted timeline in one UNION ALL statement so both legs
                # share one snapshot and the main leg never decompresses ip_address.
                base_filters, muted_ips = muted_split
                sums_by_bucket = await count_by_bucket(
                    self.repository.session,
                    AccessLog,
                    counts,
                    base_filters,
                    granularity=granularity,
                    tz=tz,
                    subtract_filters=[*base_filters, MutedIpsIncludeFilter(muted_ips)],
                    having_positive="total",
                )
            else:
                sums_by_bucket = await count_by_bucket(
                    self.repository.session, AccessLog, counts, filters, granularity=granularity, tz=tz
                )
        finally:
            await reset_bucketed_scan_overrides(self.repository.session)
        return {
            bucket: TimelineBucket(
                timestamp=bucket.isoformat(),
                total_requests=sums["total"],
                status_2xx=sums["s2xx"],
                status_3xx=sums["s3xx"],
                status_4xx=sums["s4xx"],
                status_5xx=sums["s5xx"],
            )
            for bucket, sums in sums_by_bucket.items()
        }


def _split_time_only_muted_hosts(
    filters: Sequence[StatementFilter],
) -> tuple[list[StatementFilter], list[str]] | None:
    """Split a time-only muted-host timeline into ``(base_filters, muted_ips)``.

    Only applies when ``filters`` holds one ``MutedNetworksFilter`` on
    ``ip_address``, every muted network is a single host (/32 or /128), and
    every other filter is a ``timestamp`` bound. That lets the main scan skip
    decompressing ``ip_address`` while a Bloom-filtered second scan subtracts
    the muted hosts.
    """
    muted_filter: MutedNetworksFilter | None = None
    base_filters: list[StatementFilter] = []
    for statement_filter in filters:
        if isinstance(statement_filter, MutedNetworksFilter):
            if muted_filter is not None or statement_filter.column != "ip_address":
                return None
            muted_filter = statement_filter
        elif (
            isinstance(statement_filter, (BeforeAfter, OnBeforeAfter))
            and statement_filter.field_name == "timestamp"
        ):
            base_filters.append(statement_filter)
        else:
            return None
    if muted_filter is None:
        return None
    muted_ips = host_ips_if_all_single(muted_filter.networks)
    if muted_ips is None:
        return None
    return base_filters, muted_ips


# Sortable columns for the debug list. All of them live on AccessLogDebug:
# sorting happens before pagination, so a sort key on another table would drag
# the whole access_logs hypertable back into the query. Sorting is not
# delegated to the standard OrderBy filter because the logical "timestamp" key
# maps to the log_timestamp column, which that filter cannot resolve.
DEBUG_SORT_COLUMNS = {
    "created_at": AccessLogDebug.created_at,
    "is_malformed": AccessLogDebug.is_malformed,
    "parse_error": AccessLogDebug.parse_error,
    "log_format": AccessLogDebug.log_format,
    "timestamp": AccessLogDebug.log_timestamp,
    "status_code": AccessLogDebug.status_code,
    "ip_address": AccessLogDebug.ip_address,
    "host": AccessLogDebug.host,
    "country_code": AccessLogDebug.country_code,
    "city": AccessLogDebug.city,
}


def _debug_entry_select() -> Select[Any]:
    """The access_log_debug columns an entry carries, all denormalized at ingestion."""
    return select(
        AccessLogDebug.id,
        AccessLogDebug.access_log_id,
        AccessLogDebug.created_at,
        AccessLogDebug.raw_line,
        AccessLogDebug.is_malformed,
        AccessLogDebug.parse_error,
        AccessLogDebug.log_format,
        AccessLogDebug.log_timestamp,
        AccessLogDebug.ip_address,
        AccessLogDebug.method,
        AccessLogDebug.url,
        AccessLogDebug.host,
        AccessLogDebug.status_code,
        AccessLogDebug.country_code,
        AccessLogDebug.country_name,
        AccessLogDebug.city,
        AccessLogDebug.user_agent,
    )


def _debug_entry(row: Row[Any]) -> AccessLogDebugEntry:
    return AccessLogDebugEntry(
        id=row.id,
        access_log_id=row.access_log_id,
        created_at=row.created_at,
        raw_line=row.raw_line,
        is_malformed=row.is_malformed,
        parse_error=row.parse_error,
        log_format=row.log_format,
        timestamp=row.log_timestamp,
        # INET comes back as an ipaddress object, not str
        ip_address=str(row.ip_address) if row.ip_address is not None else None,
        method=row.method,
        url=row.url,
        host=row.host,
        status_code=row.status_code,
        country_code=row.country_code,
        country_name=row.country_name,
        city=row.city,
        user_agent=row.user_agent,
        raw_fields=raw_line_fields(
            row.raw_line,
            linked=row.access_log_id is not None,
            log_format=row.log_format,
        ),
    )


class AccessLogDebugService(SQLAlchemyAsyncRepositoryService[AccessLogDebug]):
    """Repository service for AccessLogDebug with denormalized log context."""

    class Repo(SQLAlchemyAsyncRepository[AccessLogDebug]):
        model_type = AccessLogDebug

    repository_type = Repo

    async def get_entry(self, line_id: int, created_at: datetime) -> AccessLogDebugEntry | None:
        """One stored line by its primary key. ``created_at`` keeps the read to one chunk."""
        stmt = _debug_entry_select().where(
            AccessLogDebug.id == line_id, AccessLogDebug.created_at == created_at
        )
        row = (await self.repository.session.execute(stmt)).first()
        return _debug_entry(row) if row is not None else None

    async def list_entries(
        self,
        *filters: FilterTypes,
        ip_addresses: list[str] | None = None,
        country_codes: list[str] | None = None,
        cities: list[str] | None = None,
        malformed: bool | None = None,
        order_by: str = "created_at",
        sort_order: str = "desc",
        country_codes_exclude: list[str] | None = None,
        cities_exclude: list[str] | None = None,
    ) -> tuple[list[AccessLogDebugEntry], int]:
        """Debug rows with their denormalized access-log context.

        Every column this filters, sorts or returns lives on access_log_debug
        itself, copied from the linked access_logs row at ingestion. Nothing
        here touches the access_logs hypertable. The ip/country/city include
        filters still drop rows that never linked to an access log, since
        those columns are NULL for unlinked rows. The excludes keep them.

        Standard advanced-alchemy filters (time window on ``created_at``,
        search over ``raw_line``/``parse_error``, LimitOffset) apply as before.

        Raises:
            DomainValidationError: On an order_by field outside the allowlist
                or a sort_order other than asc/desc.
        """
        sort_col = DEBUG_SORT_COLUMNS.get(order_by)
        if sort_col is None:
            raise DomainValidationError(f"Cannot sort by {order_by!r}")
        if sort_order not in ("asc", "desc"):
            raise DomainValidationError(f"Invalid sort order {sort_order!r}")

        stmt = _debug_entry_select()

        if ip_addresses:
            stmt = stmt.where(ip_match_clause(AccessLogDebug.ip_address, ip_addresses))
        if country_codes:
            stmt = stmt.where(AccessLogDebug.country_code.in_(country_codes))
        if cities:
            stmt = stmt.where(AccessLogDebug.city.in_(cities))
        if country_codes_exclude:
            stmt = stmt.where(
                or_(AccessLogDebug.country_code.is_(None), AccessLogDebug.country_code.not_in(country_codes_exclude))
            )
        if cities_exclude:
            stmt = stmt.where(or_(AccessLogDebug.city.is_(None), AccessLogDebug.city.not_in(cities_exclude)))
        if malformed is not None:
            stmt = stmt.where(AccessLogDebug.is_malformed == malformed)

        limit_offset: LimitOffset | None = None
        for f in filters:
            if isinstance(f, LimitOffset):
                limit_offset = f
            else:
                stmt = f.append_to_statement(stmt, AccessLogDebug)

        session = self.repository.session
        total = (
            await session.execute(select(func.count()).select_from(stmt.subquery()))
        ).scalar_one()

        direction = sort_col.desc() if sort_order == "desc" else sort_col.asc()
        # nulls_last so unlinked rows (NULL context columns) sink on both
        # directions; id tiebreak keeps paging stable within one created_at.
        stmt = stmt.order_by(direction.nulls_last(), AccessLogDebug.id.desc())
        if limit_offset is not None:
            stmt = limit_offset.append_to_statement(stmt, AccessLogDebug)

        rows = (await session.execute(stmt)).all()
        logger.debug("access_log_debug_page_fetched", rows=len(rows), total=total)
        return [_debug_entry(row) for row in rows], total

    async def get_stats(
        self,
        on_or_after: datetime | None = None,
        on_or_before: datetime | None = None,
    ) -> AccessLogDebugStats:
        """Aggregates for the stat cards, scoped to the created_at range only.

        Deliberately ignores the list filters: the cards summarize the whole
        window while the table narrows within it.
        """
        session = self.repository.session
        conditions = []
        if on_or_after is not None:
            conditions.append(AccessLogDebug.created_at >= on_or_after)
        if on_or_before is not None:
            conditions.append(AccessLogDebug.created_at <= on_or_before)

        total, malformed = (
            await session.execute(
                select(
                    func.count(),
                    func.count().filter(AccessLogDebug.is_malformed.is_(True)),
                )
                .select_from(AccessLogDebug)
                .where(*conditions)
            )
        ).one()

        top = (
            await session.execute(
                select(AccessLogDebug.parse_error, func.count().label("error_count"))
                .where(AccessLogDebug.parse_error.is_not(None), *conditions)
                .group_by(AccessLogDebug.parse_error)
                .order_by(func.count().desc(), AccessLogDebug.parse_error)
                .limit(1)
            )
        ).first()

        logger.debug("access_log_debug_stats_fetched", total=total, malformed=malformed)
        return AccessLogDebugStats(
            total=total,
            malformed=malformed,
            top_parse_error=(
                ParseErrorCount(error=top.parse_error, count=top.error_count)
                if top is not None
                else None
            ),
        )

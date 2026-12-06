"""Services for error log lines and problems."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from ipaddress import IPv4Network, IPv6Network
from typing import Any, Literal, overload

from advanced_alchemy.filters import CollectionFilter, FilterTypes
from advanced_alchemy.service import SQLAlchemyAsyncRepositoryService
from sqlalchemy import (
    ColumnElement,
    Select,
    func,
    select,
    text,
    true,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from geometrikks.domain.error_logs.matching import (
    MatchedAccess,
    access_for_error_lines,
    error_for_access_row,
)
from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
from geometrikks.domain.error_logs.repositories import (
    ErrorLogRepository,
    ErrorProblemRepository,
)
from geometrikks.domain.error_logs.schemas import (
    ERROR_LEVELS,
    LEVEL_RANK,
    AccessMatchRow,
    AccessStatusMatch,
    ErrorLogFacets,
    ErrorLogLine,
    ErrorMatch,
    ErrorTimelineBucket,
    ErrorTimelineMarker,
    ProblemClient,
    ProblemLabel,
    ProblemOption,
    ProblemOptionList,
    ProblemTop,
)
from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.logs.timeline import (
    TimelineGranularity,
    count_by_bucket,
    count_by_group_and_bucket,
)
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.domain.muted_ips.service import load_muted_networks
from geometrikks.lib.time import ensure_utc

MAX_TIMELINE_MARKERS = 20
NEW_PROBLEM_WINDOW = timedelta(hours=24)
ACCESS_MATCH_SAMPLE = 50
ProblemOrder = Literal["lastSeen", "lines"]
ProblemTopField = Literal["host", "upstream", "url", "server"]


@overload
def is_new(first_seen: datetime, now: datetime) -> bool: ...
@overload
def is_new(first_seen: InstrumentedAttribute[datetime], now: datetime) -> ColumnElement[bool]: ...
def is_new(
    first_seen: datetime | InstrumentedAttribute[datetime], now: datetime
) -> bool | ColumnElement[bool]:
    """Whether a problem first seen then is new at ``now``: first seen within the last 24 hours."""
    return first_seen >= now - NEW_PROBLEM_WINDOW


def line_from_model(error_log: ErrorLog) -> ErrorLogLine:
    """The wire form of one stored line. INET comes back as an address object."""
    return ErrorLogLine(
        id=error_log.id,
        timestamp=ensure_utc(error_log.timestamp),
        level=error_log.level,
        message=error_log.message,
        problem_key=error_log.problem_key,
        client_ip=None if error_log.client_ip is None else str(error_log.client_ip),
        country_code=error_log.country_code,
        country_name=error_log.country_name,
        city=error_log.city,
        autonomous_system_number=error_log.autonomous_system_number,
        autonomous_system_organization=error_log.autonomous_system_organization,
        method=error_log.method,
        url=error_log.url,
        http_version=error_log.http_version,
        host=error_log.host,
        server_name=error_log.server_name,
        upstream=error_log.upstream,
        referrer=error_log.referrer,
        context=error_log.context,
        connection=error_log.connection,
        pid=error_log.pid,
        tid=error_log.tid,
        server=error_log.server,
        log_format=error_log.log_format,
        source_timezone=error_log.source_timezone,
        raw_line=error_log.raw_line,
    )


def _apply(statement: Select[Any], filters: Sequence[FilterTypes]) -> Select[Any]:
    for statement_filter in filters:
        statement = statement_filter.append_to_statement(statement, ErrorLog)
    return statement


def _in_range(column: Any, start: datetime | None, end: datetime | None) -> list[ColumnElement[bool]]:
    clauses: list[ColumnElement[bool]] = []
    if start is not None:
        clauses.append(column >= start)
    if end is not None:
        clauses.append(column <= end)
    return clauses


@dataclass(frozen=True)
class ProblemRow:
    """One problem with its counts over the lines in scope."""

    key: str
    level: str
    log_format: str
    signature: str
    first_seen: datetime
    lines: int
    last_seen: datetime
    is_new: bool


@dataclass(frozen=True)
class ProblemPage:
    """One page of problems, with the totals over every problem in scope."""

    rows: list[ProblemRow]
    total_problems: int
    total_lines: int
    earliest_line: datetime | None


@dataclass(frozen=True)
class ProblemTops:
    """The most common values of one column among a problem's lines, and how many distinct ones there are."""

    top: list[ProblemTop]
    distinct_values: int


@dataclass(frozen=True)
class ProblemScopeCounts:
    """A problem's lines in scope: how many, from how many clients, and the earliest and latest."""

    lines: int
    clients: int
    first_line: datetime | None
    last_line: datetime | None


@dataclass(frozen=True)
class _FacetLeg:
    """One non-overlapping time slice of a stitched error-log facet read."""

    source: Literal["cagg", "raw"]
    start: datetime
    end: datetime | None
    end_inclusive: bool


def _utc_day_floor(value: datetime) -> datetime:
    return value.replace(hour=0, minute=0, second=0, microsecond=0)


def _facet_legs(start: datetime, end: datetime | None) -> tuple[_FacetLeg, ...]:
    """Partition an inclusive ``[start, end]`` (or open-ended ``[start, +inf)``) range
    into disjoint UTC slices for a stitched read over ``error_log_facets_daily_stats``.

    Complete UTC days inside the range read the daily aggregate; the partial
    head ``[start, a_start)`` and inclusive tail ``[a_end, end]`` read raw
    ``error_logs``. A range covering no complete UTC day (such as a 1h or 24h
    window) collapses to one raw leg. Returns an empty tuple for an inverted
    range.

    Computed in Python so bounds bind as plain parameters: putting them in a
    SQL CTE turns the timestamp predicates into join filters and disables
    TimescaleDB chunk exclusion on the raw legs.
    """
    start_utc = ensure_utc(start)
    floor_start = _utc_day_floor(start_utc)
    a_start = start_utc if floor_start == start_utc else floor_start + timedelta(days=1)

    if end is None:
        legs: list[_FacetLeg] = []
        if start_utc < a_start:
            legs.append(_FacetLeg("raw", start_utc, a_start, False))
        legs.append(_FacetLeg("cagg", a_start, None, False))
        return tuple(legs)

    end_utc = ensure_utc(end)
    if end_utc < start_utc:
        return ()

    a_end = _utc_day_floor(end_utc)
    if a_start >= a_end:
        return (_FacetLeg("raw", start_utc, end_utc, True),)

    legs = []
    if start_utc < a_start:
        legs.append(_FacetLeg("raw", start_utc, a_start, False))
    legs.append(_FacetLeg("cagg", a_start, a_end, False))
    legs.append(_FacetLeg("raw", a_end, end_utc, True))
    return tuple(legs)


def _render_facet_query(legs: tuple[_FacetLeg, ...]) -> tuple[str, dict[str, datetime]]:
    """Build the stitched ``ARRAY_AGG`` SQL and bound UTC parameters for ``legs``.

    Each leg runs ``SELECT DISTINCT`` before ``UNION ALL`` so a burst of raw
    lines collapses through a hash aggregate before the single-threaded outer
    ``ARRAY_AGG(DISTINCT ...)``. The legs are mutually disjoint by construction.
    """
    selects: list[str] = []
    params: dict[str, datetime] = {}
    for index, leg in enumerate(legs):
        table, time_column = (
            ("error_log_facets_daily_stats", "bucket")
            if leg.source == "cagg"
            else ("error_logs", "timestamp")
        )
        start_key = f"leg_{index}_start"
        params[start_key] = leg.start
        predicates = [f"{time_column} >= :{start_key}"]
        if leg.end is not None:
            end_key = f"leg_{index}_end"
            params[end_key] = leg.end
            operator = "<=" if leg.end_inclusive else "<"
            predicates.append(f"{time_column} {operator} :{end_key}")
        selects.append(
            f"SELECT DISTINCT level, host, server, upstream FROM {table} WHERE {' AND '.join(predicates)}"
        )

    union_sql = "\n    UNION ALL\n    ".join(selects)
    sql = (
        f"WITH scope AS (\n    {union_sql}\n)\n"
        "SELECT\n"
        "    ARRAY_AGG(DISTINCT level) AS levels,\n"
        "    ARRAY_AGG(DISTINCT host ORDER BY host) FILTER (WHERE host IS NOT NULL) AS hosts,\n"
        "    ARRAY_AGG(DISTINCT server ORDER BY server) FILTER (WHERE server IS NOT NULL) AS servers,\n"
        "    ARRAY_AGG(DISTINCT upstream ORDER BY upstream) FILTER (WHERE upstream IS NOT NULL) AS upstreams\n"
        "FROM scope"
    )
    return sql, params


def _build_facets(
    levels: Sequence[str] | None,
    hosts: Sequence[str] | None,
    servers: Sequence[str] | None,
    upstreams: Sequence[str] | None,
) -> ErrorLogFacets:
    """Coalesce nullable SQL arrays and order levels by nginx severity."""
    level_list = [str(value) for value in (levels or ())]
    return ErrorLogFacets(
        levels=sorted(level_list, key=lambda level: (LEVEL_RANK.get(level, len(LEVEL_RANK)), level)),
        hosts=[str(value) for value in (hosts or ())],
        servers=[str(value) for value in (servers or ())],
        upstreams=[str(value) for value in (upstreams or ())],
    )


def _problem_scope(filters: Sequence[FilterTypes], keys: Sequence[str]) -> list[FilterTypes]:
    return [*filters, CollectionFilter(field_name="problem_key", values=list(keys))]


def _access_match_row(matched: MatchedAccess) -> AccessMatchRow:
    access_log = matched.access_log
    return AccessMatchRow(
        id=access_log.id,
        timestamp=ensure_utc(access_log.timestamp).isoformat(),
        status_code=access_log.status_code,
        server=access_log.server,
        host=access_log.host,
        match_kind=matched.match_kind,
    )


def _status_matches(access_logs: Sequence[AccessLog]) -> list[AccessStatusMatch]:
    """Access rows by status, most rows first, ties by status."""
    by_status: dict[int, list[AccessLog]] = {}
    for access_log in access_logs:
        by_status.setdefault(access_log.status_code, []).append(access_log)
    matches = [
        AccessStatusMatch(
            status=status,
            count=len(status_rows),
            servers=sorted({access_log.server for access_log in status_rows if access_log.server is not None}),
            hosts=(
                None
                if any(access_log.host is None for access_log in status_rows)
                else sorted({access_log.host for access_log in status_rows if access_log.host is not None})
            ),
        )
        for status, status_rows in by_status.items()
    ]
    return sorted(matches, key=lambda match: (-match.count, match.status))


class ErrorLogService(SQLAlchemyAsyncRepositoryService[ErrorLog, ErrorLogRepository]):
    """Reads error lines: the list, one line, buckets, markers, facets, status and the problems they group into."""

    repository_type = ErrorLogRepository
    # Page and count(*) as two queries, as on access logs: the window function
    # would sort every matching row of the compressed hypertable before LIMIT.
    count_with_window_function = False

    async def begin_snapshot(self) -> None:
        """Start the session's transaction at REPEATABLE READ. Call it before the first statement.

        Raises:
            RuntimeError: The session already began a transaction, so the level cannot change.
        """
        # One response's counts, series and tops are separate statements, and they must count the same lines.
        session = self.repository.session
        current = session if isinstance(session, AsyncSession) else session()
        if current.in_transaction():
            # SQLAlchemy would only warn and run the rest at READ COMMITTED.
            raise RuntimeError("begin_snapshot() must run before the session's first statement")
        await self.repository.session.connection(execution_options={"isolation_level": "REPEATABLE READ"})

    async def get_line(self, log_id: int, timestamp: datetime) -> ErrorLog | None:
        """One line by its primary key. The timestamp keeps the read to one chunk."""
        return await self.get_one_or_none(ErrorLog.id == log_id, ErrorLog.timestamp == timestamp)

    async def access_match_for_line(self, error_log: ErrorLog) -> AccessMatchRow | None:
        """The access log request matched to one error line."""
        matched = await access_for_error_lines(self.repository.session, [error_log])
        match = matched.get((error_log.id, error_log.timestamp))
        return None if match is None else _access_match_row(match)

    async def error_match_for_access_row(
        self,
        access_log: AccessLog,
        start: datetime | None,
        end: datetime | None,
        muted: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> ErrorMatch | None:
        """The error line matched to one access row, with its problem and that problem's lines in the range."""
        matched = await error_for_access_row(self.repository.session, access_log)
        if matched is None:
            return None
        error_log = matched.error_log
        problem = await self.repository.session.get(ErrorProblem, error_log.problem_key)
        if problem is None:
            return None
        return ErrorMatch(
            line=line_from_model(error_log),
            problem_key=problem.key,
            level=problem.level,
            signature=problem.signature,
            problem_lines=await self.count_problem_lines(problem.key, start, end, muted),
            match_kind=matched.match_kind,
        )

    async def problem_access_matches(
        self, filters: Sequence[FilterTypes], key: str, start: datetime | None, end: datetime | None
    ) -> list[AccessStatusMatch]:
        """Access rows matched to the problem's latest lines in scope, by status.

        Each line takes at most one access row, and a line without a request takes none. Rows
        matched by several lines count once, and only rows inside [start, end] count.
        """
        statement = _apply(
            select(ErrorLog)
            .order_by(ErrorLog.timestamp.desc(), ErrorLog.id.desc())
            .limit(ACCESS_MATCH_SAMPLE),
            _problem_scope(filters, [key]),
        )
        sampled = list((await self.repository.session.execute(statement)).scalars())
        matched = await access_for_error_lines(self.repository.session, sampled)
        unique = {
            (match.access_log.id, ensure_utc(match.access_log.timestamp)): match.access_log
            for match in matched.values()
        }
        in_range = [
            access_log
            for (_, timestamp), access_log in unique.items()
            if (start is None or timestamp >= start) and (end is None or timestamp <= end)
        ]
        return _status_matches(in_range)

    async def count_problem_lines(
        self,
        key: str,
        start: datetime | None,
        end: datetime | None,
        muted: Sequence[IPv4Network | IPv6Network] | None = None,
    ) -> int:
        """A problem's retained lines, held to the range when one is given, without the muted clients' lines."""
        statement: Select[Any] = select(func.count()).select_from(ErrorLog).where(
            ErrorLog.problem_key == key, *_in_range(ErrorLog.timestamp, start, end)
        )
        if muted:
            statement = MutedNetworksFilter(muted, column="client_ip").append_to_statement(statement, ErrorLog)
        return int((await self.repository.session.execute(statement)).scalar_one())

    async def count_by_bucket(
        self,
        filters: Sequence[FilterTypes],
        *,
        granularity: TimelineGranularity,
        tz: str,
    ) -> dict[datetime, ErrorTimelineBucket]:
        """Lines per bucket by level, under the filters the list takes."""
        counts = {
            "total": func.count(),
            **{level: func.count().filter(ErrorLog.level == level) for level in ERROR_LEVELS},
        }
        sums_by_bucket = await count_by_bucket(
            self.repository.session, ErrorLog, counts, filters, granularity=granularity, tz=tz
        )
        return {
            bucket: ErrorTimelineBucket(timestamp=bucket.isoformat(), **sums)
            for bucket, sums in sums_by_bucket.items()
        }

    async def new_problem_markers(
        self, filters: Sequence[FilterTypes], start: datetime, end: datetime
    ) -> list[ErrorTimelineMarker]:
        """Problems first seen in [start, end] with lines in scope, the busiest first."""
        lines = _apply(
            select(ErrorLog.problem_key, func.count().label("lines")).group_by(ErrorLog.problem_key), filters
        ).subquery("lines")
        statement = (
            select(ErrorProblem.key, ErrorProblem.signature, ErrorProblem.first_seen, lines.c.lines)
            .join(lines, lines.c.problem_key == ErrorProblem.key)
            .where(ErrorProblem.first_seen >= start, ErrorProblem.first_seen <= end)
            .order_by(lines.c.lines.desc(), ErrorProblem.key)
            .limit(MAX_TIMELINE_MARKERS)
        )
        return [
            ErrorTimelineMarker(
                timestamp=ensure_utc(row.first_seen).isoformat(),
                problem_key=row.key,
                signature=row.signature,
                lines=int(row.lines),
            )
            for row in await self.repository.session.execute(statement)
        ]

    async def get_facets(self, start: datetime, end: datetime | None = None) -> ErrorLogFacets:
        """The levels, hosts, servers and upstreams that have lines in the range.

        Complete UTC days inside ``[start, end]`` read the daily aggregate
        ``error_log_facets_daily_stats`` (real-time aggregated); partial head
        and inclusive tail slices read ``error_logs`` directly so sub-day and
        exact-boundary reads match the raw table.
        """
        legs = _facet_legs(start, end)
        if not legs:
            return ErrorLogFacets(levels=[], hosts=[], servers=[], upstreams=[])
        sql, params = _render_facet_query(legs)
        row = (await self.repository.session.execute(text(sql), params)).one()
        return _build_facets(row.levels, row.hosts, row.servers, row.upstreams)

    async def has_lines(self) -> bool:
        """Whether any error line is retained."""
        statement = select(select(ErrorLog.id).limit(1).exists())
        return bool((await self.repository.session.execute(statement)).scalar_one())

    async def muted_networks(self) -> list[IPv4Network | IPv6Network]:
        """The saved muted list with IPv4-mapped twins, whatever the request asks."""
        return await load_muted_networks(self.repository.session)

    async def count_new_problems(self, now: datetime, muted: Sequence[IPv4Network | IPv6Network]) -> int:
        """New problems at ``now`` with a line in the new-problem window that the muted list does not hide."""
        recent_line: Select[Any] = select(ErrorLog.id).where(
            ErrorLog.problem_key == ErrorProblem.key,
            ErrorLog.timestamp >= now - NEW_PROBLEM_WINDOW,
            ErrorLog.timestamp <= now,
        )
        if muted:
            recent_line = MutedNetworksFilter(muted, column="client_ip").append_to_statement(recent_line, ErrorLog)
        statement = (
            select(func.count())
            .select_from(ErrorProblem)
            .where(is_new(ErrorProblem.first_seen, now), recent_line.exists())
        )
        return int((await self.repository.session.execute(statement)).scalar_one())

    async def problem_options(
        self,
        filters: Sequence[FilterTypes],
        *,
        query: str | None = None,
        limit: int,
    ) -> ProblemOptionList:
        """Problems in scope matching an optional literal signature substring, most lines first."""
        grouped_base = select(
            ErrorLog.problem_key.label("key"),
            func.count().label("lines"),
        ).group_by(ErrorLog.problem_key)
        if query:
            matching_keys = select(ErrorProblem.key).where(
                ErrorProblem.signature.icontains(query, autoescape=True)
            )
            grouped_base = grouped_base.where(ErrorLog.problem_key.in_(matching_keys))
        grouped = _apply(grouped_base, filters).cte("grouped")
        statement = (
            select(
                grouped.c.key,
                ErrorProblem.signature,
                grouped.c.lines,
                func.count().over().label("total"),
            )
            .select_from(grouped)
            .join(ErrorProblem, ErrorProblem.key == grouped.c.key)
            .order_by(grouped.c.lines.desc(), grouped.c.key.asc())
            .limit(limit)
        )
        result = list(await self.repository.session.execute(statement))
        if not result:
            return ProblemOptionList(items=[], total=0)
        return ProblemOptionList(
            items=[
                ProblemOption(key=row.key, signature=row.signature, lines=int(row.lines))
                for row in result
            ],
            total=int(result[0].total),
        )

    async def problem_page(
        self,
        filters: Sequence[FilterTypes],
        *,
        order_by: ProblemOrder,
        now: datetime,
        limit: int,
        offset: int,
    ) -> ProblemPage:
        """The problems with lines in scope, one page, with totals that hold on an empty page too."""
        grouped = _apply(
            select(
                ErrorLog.problem_key.label("key"),
                func.count().label("lines"),
                func.min(ErrorLog.timestamp).label("first_line"),
                func.max(ErrorLog.timestamp).label("last_line"),
            ).group_by(ErrorLog.problem_key),
            filters,
        ).cte("grouped")
        totals = select(
            func.count().label("total_problems"),
            func.coalesce(func.sum(grouped.c.lines), 0).label("total_lines"),
            func.min(grouped.c.first_line).label("earliest_line"),
        ).cte("totals")
        new_problem = is_new(ErrorProblem.first_seen, now).label("is_new")

        def ordering(source: Any) -> list[ColumnElement[Any]]:
            if order_by == "lines":
                return [source.c.lines.desc(), source.c.key.asc()]
            return [source.c.is_new.desc(), source.c.last_line.desc(), source.c.key.asc()]

        ranked = (
            select(
                grouped,
                ErrorProblem.level,
                ErrorProblem.log_format,
                ErrorProblem.signature,
                ErrorProblem.first_seen,
                new_problem,
            )
            .select_from(grouped)
            .join(ErrorProblem, ErrorProblem.key == grouped.c.key)
            .subquery("ranked")
        )
        page = select(ranked).order_by(*ordering(ranked)).limit(limit).offset(offset).subquery("page")
        statement = (
            select(totals, page)
            .select_from(totals)
            .outerjoin(page, true())
            .order_by(*ordering(page))
        )
        result = list(await self.repository.session.execute(statement))
        rows = [
            ProblemRow(
                key=row.key,
                level=row.level,
                log_format=row.log_format,
                signature=row.signature,
                first_seen=ensure_utc(row.first_seen),
                lines=int(row.lines),
                last_seen=ensure_utc(row.last_line),
                is_new=bool(row.is_new),
            )
            for row in result
            if row.key is not None
        ]
        totals_row = result[0]
        return ProblemPage(
            rows=rows,
            total_problems=int(totals_row.total_problems),
            total_lines=int(totals_row.total_lines),
            earliest_line=None if totals_row.earliest_line is None else ensure_utc(totals_row.earliest_line),
        )

    async def problem_clients(self, filters: Sequence[FilterTypes], keys: Sequence[str]) -> dict[str, int]:
        """Per problem, how many distinct client addresses its lines in scope come from."""
        if not keys:
            return {}
        pairs = _apply(
            select(ErrorLog.problem_key, ErrorLog.client_ip).distinct(), _problem_scope(filters, keys)
        ).subquery("pairs")
        # count(client_ip), not count(): the pair with a NULL client is lines without one.
        statement = select(pairs.c.problem_key, func.count(pairs.c.client_ip).label("clients")).group_by(
            pairs.c.problem_key
        )
        return {row.problem_key: int(row.clients) for row in await self.repository.session.execute(statement)}

    async def earliest_line(self, filters: Sequence[FilterTypes]) -> datetime | None:
        """The time of the earliest line in scope."""
        statement = _apply(select(func.min(ErrorLog.timestamp)), filters)
        earliest = (await self.repository.session.execute(statement)).scalar_one()
        return None if earliest is None else ensure_utc(earliest)

    async def problem_tops(
        self, filters: Sequence[FilterTypes], keys: Sequence[str], field: ProblemTopField, *, limit: int
    ) -> dict[str, ProblemTops]:
        """Per problem, the ``limit`` values of ``field`` with the most lines, ties by value, and the distinct count."""
        if not keys:
            return {}
        column = getattr(ErrorLog, field)
        counted = _apply(
            select(ErrorLog.problem_key.label("key"), column.label("value"), func.count().label("lines"))
            .where(column.is_not(None))
            .group_by(ErrorLog.problem_key, column),
            _problem_scope(filters, keys),
        ).subquery("counted")
        ranked = select(
            counted,
            func.row_number()
            .over(partition_by=counted.c.key, order_by=(counted.c.lines.desc(), counted.c.value.asc()))
            .label("rank"),
            func.count().over(partition_by=counted.c.key).label("distinct_values"),
        ).subquery("ranked")
        statement = select(ranked).where(ranked.c.rank <= limit).order_by(ranked.c.key, ranked.c.rank)
        tops: dict[str, ProblemTops] = {}
        for row in await self.repository.session.execute(statement):
            entry = tops.setdefault(row.key, ProblemTops(top=[], distinct_values=int(row.distinct_values)))
            entry.top.append(ProblemTop(value=str(row.value), lines=int(row.lines)))
        return tops

    async def problem_series(
        self,
        filters: Sequence[FilterTypes],
        keys: Sequence[str],
        *,
        granularity: TimelineGranularity,
        tz: str,
    ) -> dict[str, dict[datetime, int]]:
        """Per problem, its lines per bucket, in one grouped query."""
        if not keys:
            return {}
        sums_by_key = await count_by_group_and_bucket(
            self.repository.session,
            ErrorLog,
            ErrorLog.problem_key,
            {"lines": func.count()},
            _problem_scope(filters, keys),
            granularity=granularity,
            tz=tz,
        )
        return {
            key: {bucket: sums["lines"] for bucket, sums in sums_by_bucket.items()}
            for key, sums_by_bucket in sums_by_key.items()
        }

    async def problem_scope_counts(self, filters: Sequence[FilterTypes], key: str) -> ProblemScopeCounts:
        """One problem's line and client counts in scope, with its earliest and latest line."""
        per_client = _apply(
            select(
                ErrorLog.client_ip,
                func.count().label("lines"),
                func.min(ErrorLog.timestamp).label("first_line"),
                func.max(ErrorLog.timestamp).label("last_line"),
            ).group_by(ErrorLog.client_ip),
            _problem_scope(filters, [key]),
        ).subquery("per_client")
        statement = select(
            func.coalesce(func.sum(per_client.c.lines), 0).label("lines"),
            # count(client_ip), not count(): the NULL group is lines without a client.
            func.count(per_client.c.client_ip).label("clients"),
            func.min(per_client.c.first_line).label("first_line"),
            func.max(per_client.c.last_line).label("last_line"),
        )
        row = (await self.repository.session.execute(statement)).one()
        return ProblemScopeCounts(
            lines=int(row.lines),
            clients=int(row.clients),
            first_line=None if row.first_line is None else ensure_utc(row.first_line),
            last_line=None if row.last_line is None else ensure_utc(row.last_line),
        )

    async def problem_top_clients(self, filters: Sequence[FilterTypes], key: str, *, limit: int) -> list[ProblemClient]:
        """One problem's clients with the most lines in scope, ties by address, placed by their latest line."""
        lines = func.count()
        picked = _apply(
            select(ErrorLog.client_ip, lines.label("lines"))
            .where(ErrorLog.client_ip.is_not(None))
            .group_by(ErrorLog.client_ip)
            .order_by(lines.desc(), ErrorLog.client_ip.asc())
            .limit(limit),
            _problem_scope(filters, [key]),
        ).subquery("picked")
        latest = _apply(
            select(ErrorLog.country_code, ErrorLog.country_name, ErrorLog.city)
            .where(ErrorLog.client_ip == picked.c.client_ip)
            .order_by(ErrorLog.timestamp.desc(), ErrorLog.id.desc())
            .limit(1),
            _problem_scope(filters, [key]),
        ).lateral("latest")
        statement = (
            select(picked, latest)
            .select_from(picked)
            .outerjoin(latest, true())
            .order_by(picked.c.lines.desc(), picked.c.client_ip.asc())
        )
        return [
            ProblemClient(
                ip=str(row.client_ip),
                lines=int(row.lines),
                country_code=row.country_code,
                country_name=row.country_name,
                city=row.city,
            )
            for row in await self.repository.session.execute(statement)
        ]

    async def problem_latest_raw_line(self, filters: Sequence[FilterTypes], key: str) -> str | None:
        """The raw text of one problem's latest line in scope."""
        statement = _apply(
            select(ErrorLog.raw_line).order_by(ErrorLog.timestamp.desc(), ErrorLog.id.desc()).limit(1),
            _problem_scope(filters, [key]),
        )
        return (await self.repository.session.execute(statement)).scalar_one_or_none()


class ErrorProblemService(SQLAlchemyAsyncRepositoryService[ErrorProblem, ErrorProblemRepository]):
    """Reads the problems error lines group into."""

    repository_type = ErrorProblemRepository
    count_with_window_function = False

    async def get_labels(self, keys: Sequence[str]) -> list[ProblemLabel]:
        """Signatures for the requested problem keys, ordered by key."""
        unique = sorted(set(keys))
        if not unique:
            return []
        statement = (
            select(ErrorProblem.key, ErrorProblem.signature)
            .where(ErrorProblem.key.in_(unique))
            .order_by(ErrorProblem.key.asc())
        )
        return [
            ProblemLabel(key=row.key, signature=row.signature)
            for row in await self.repository.session.execute(statement)
        ]

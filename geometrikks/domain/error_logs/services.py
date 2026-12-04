"""Services for error log lines and problems."""
from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from ipaddress import IPv4Network, IPv6Network, ip_network
from typing import Any
from zoneinfo import ZoneInfo

from advanced_alchemy.filters import FilterTypes
from advanced_alchemy.service import SQLAlchemyAsyncRepositoryService
from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Select,
    cast,
    func,
    literal_column,
    select,
)

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
from geometrikks.domain.error_logs.repositories import (
    ErrorLogRepository,
    ErrorProblemRepository,
)
from geometrikks.domain.error_logs.schemas import (
    ERROR_LEVELS,
    ErrorLogFacets,
    ErrorLogLine,
    ErrorTimelineBucket,
    ErrorTimelineMarker,
)
from geometrikks.domain.logs.timeline import TimelineGranularity, local_day_start
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.domain.muted_ips.models import MutedIp
from geometrikks.domain.muted_ips.networks import with_mapped_twins
from geometrikks.lib.time import ensure_utc

MAX_TIMELINE_MARKERS = 20
_LEVEL_RANK = {level: rank for rank, level in enumerate(ERROR_LEVELS)}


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


class ErrorLogService(SQLAlchemyAsyncRepositoryService[ErrorLog, ErrorLogRepository]):
    """Reads error lines: the list, one line, buckets, markers, facets and status."""

    repository_type = ErrorLogRepository
    # Page and count(*) as two queries, as on access logs: the window function
    # would sort every matching row of the compressed hypertable before LIMIT.
    count_with_window_function = False

    async def get_line(self, log_id: int, timestamp: datetime) -> ErrorLog | None:
        """One line by its primary key. The timestamp keeps the read to one chunk."""
        return await self.get_one_or_none(ErrorLog.id == log_id, ErrorLog.timestamp == timestamp)

    async def count_problem_lines(self, key: str, start: datetime | None, end: datetime | None) -> int:
        """A problem's retained lines, held to the range when one is given."""
        statement = select(func.count()).select_from(ErrorLog).where(
            ErrorLog.problem_key == key, *_in_range(ErrorLog.timestamp, start, end)
        )
        return int((await self.repository.session.execute(statement)).scalar_one())

    async def count_by_bucket(
        self,
        filters: Sequence[FilterTypes],
        *,
        granularity: TimelineGranularity,
        tz: str,
    ) -> dict[datetime, ErrorTimelineBucket]:
        """Lines per bucket by level, under the filters the list takes.

        Rows group into UTC quarter hours in SQL, then into hours or local days
        here, on the same day rule as the access log timeline.
        """
        quarter = func.time_bucket(literal_column("INTERVAL '15 minutes'"), ErrorLog.timestamp)
        statement = _apply(
            select(
                quarter.label("quarter"),
                func.count().label("total"),
                *(func.count().filter(ErrorLog.level == level).label(level) for level in ERROR_LEVELS),
            ).group_by(quarter),
            filters,
        )
        if granularity == "hourly":
            quarters = statement.subquery("quarters")
            statement = select(
                func.time_bucket(literal_column("INTERVAL '1 hour'"), quarters.c.quarter).label("quarter"),
                *(cast(func.sum(quarters.c[key]), BigInteger).label(key) for key in ("total", *ERROR_LEVELS)),
            ).group_by(literal_column("1"))
        zone = ZoneInfo(tz)
        counts: dict[datetime, dict[str, int]] = {}
        for row in await self.repository.session.execute(statement):
            at = ensure_utc(row.quarter)
            bucket = at if granularity == "hourly" else local_day_start(at, zone)
            sums = counts.setdefault(bucket, dict.fromkeys(("total", *ERROR_LEVELS), 0))
            for key in sums:
                sums[key] += int(getattr(row, key))
        return {
            bucket: ErrorTimelineBucket(timestamp=bucket.isoformat(), **sums) for bucket, sums in counts.items()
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

    async def get_facets(self, start: datetime | None, end: datetime | None) -> ErrorLogFacets:
        """The levels, hosts, servers and upstreams that have lines in the range."""
        session = self.repository.session
        in_range = _in_range(ErrorLog.timestamp, start, end)

        async def distinct(column: Any) -> list[str]:
            statement = select(column).where(column.is_not(None), *in_range).distinct().order_by(column)
            return [str(value) for value in (await session.execute(statement)).scalars()]

        levels = await distinct(ErrorLog.level)
        return ErrorLogFacets(
            levels=sorted(levels, key=lambda level: (_LEVEL_RANK.get(level, len(_LEVEL_RANK)), level)),
            hosts=await distinct(ErrorLog.host),
            servers=await distinct(ErrorLog.server),
            upstreams=await distinct(ErrorLog.upstream),
        )

    async def has_lines(self) -> bool:
        """Whether any error line is retained."""
        statement = select(select(ErrorLog.id).limit(1).exists())
        return bool((await self.repository.session.execute(statement)).scalar_one())

    async def muted_networks(self) -> list[IPv4Network | IPv6Network]:
        """The saved muted list with IPv4-mapped twins, whatever the request asks."""
        values = (await self.repository.session.execute(select(MutedIp.network))).scalars().all()
        return with_mapped_twins([ip_network(str(value)) for value in values])

    async def count_new_problems(self, since: datetime, muted: Sequence[IPv4Network | IPv6Network]) -> int:
        """Problems first seen since ``since`` with a line since then that the muted list does not hide."""
        recent_line: Select[Any] = select(ErrorLog.id).where(
            ErrorLog.problem_key == ErrorProblem.key, ErrorLog.timestamp >= since
        )
        if muted:
            recent_line = MutedNetworksFilter(muted, column="client_ip").append_to_statement(recent_line, ErrorLog)
        statement = (
            select(func.count())
            .select_from(ErrorProblem)
            .where(ErrorProblem.first_seen >= since, recent_line.exists())
        )
        return int((await self.repository.session.execute(statement)).scalar_one())


class ErrorProblemService(SQLAlchemyAsyncRepositoryService[ErrorProblem, ErrorProblemRepository]):
    """Reads the problems error lines group into."""

    repository_type = ErrorProblemRepository
    count_with_window_function = False

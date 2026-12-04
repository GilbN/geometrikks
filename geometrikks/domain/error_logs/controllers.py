"""Error log API endpoints."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, cast

from advanced_alchemy.filters import FilterTypes, LimitOffset, OrderBy
from advanced_alchemy.service import OffsetPagination
from litestar import Controller, get
from litestar.datastructures import ResponseHeader
from litestar.di import NamedDependency, Provide
from litestar.exceptions import NotFoundException
from litestar.openapi.datastructures import ResponseSpec
from litestar.openapi.spec import Example
from litestar.params import PathParameter, QueryParameter, SkipValidation
from litestar.status_codes import HTTP_404_NOT_FOUND
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.config.settings import Settings
from geometrikks.domain.error_logs.filters import (
    ERROR_LOG_SORT_FIELDS,
    LevelSeverityOrderBy,
    provide_error_log_filters,
)
from geometrikks.domain.error_logs.schemas import (
    ERROR_LEVELS,
    ErrorLogFacets,
    ErrorLogLine,
    ErrorLogRecord,
    ErrorLogRecordProblem,
    ErrorLogStatus,
    ErrorLogTimeline,
    ErrorTimelineBucket,
)
from geometrikks.domain.error_logs.services import (
    ErrorLogService,
    ErrorProblemService,
    line_from_model,
)
from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.logs.sorting import NullsLastOrderBy
from geometrikks.domain.logs.timeline import (
    bucket_grid,
    fill_buckets,
    timeline_granularity,
)
from geometrikks.domain.muted_ips.dependencies import provide_muted_networks
from geometrikks.lib.pagination import (
    LIMIT_OFFSET_KEY,
    MAX_LOG_PAGE_SIZE,
    ORDER_BY_KEY,
    limit_offset_provider,
    order_by_provider,
)
from geometrikks.lib.parameters import BIGINT_MAX
from geometrikks.lib.time import ensure_utc
from geometrikks.lib.time_ranges import LogTimeWindow, provide_log_time_window
from geometrikks.lib.validation import validate_timezone
from geometrikks.server.exceptions import ErrorEnvelope

NULLABLE_SORT_FIELDS = frozenset({"host", "client_ip", "upstream", "server"})
NEW_PROBLEM_WINDOW = timedelta(hours=24)
RANGE_REQUIRED_NOTE = (
    "It needs a start: `fromTimestamp` or `window`. A `window` ends at the time of the request. Without "
    "`toTimestamp` or `window` the range also ends then, and lines stamped later still count."
)


async def provide_error_log_service(db_session: NamedDependency[AsyncSession]) -> ErrorLogService:
    return ErrorLogService(session=db_session, wrap_exceptions=False)


async def provide_error_problem_service(db_session: NamedDependency[AsyncSession]) -> ErrorProblemService:
    return ErrorProblemService(session=db_session, wrap_exceptions=False)


def _sort(order_by: OrderBy) -> list[FilterTypes]:
    """The requested order, then ``id`` the same way so tied rows page in one fixed order.

    Lines without the sorted field go last either way, as Postgres puts NULLs first on DESC.
    """
    tie_breaker = OrderBy(field_name="id", sort_order=order_by.sort_order)
    if order_by.field_name == "level":
        return [cast("FilterTypes", LevelSeverityOrderBy(order_by.sort_order)), tie_breaker]
    if isinstance(order_by.field_name, str) and order_by.field_name in NULLABLE_SORT_FIELDS:
        return [cast("FilterTypes", NullsLastOrderBy(order_by.field_name, order_by.sort_order)), tie_breaker]
    return [order_by, tie_breaker]


def _empty_bucket(at: datetime) -> ErrorTimelineBucket:
    return ErrorTimelineBucket(timestamp=at.isoformat(), total=0, **dict.fromkeys(ERROR_LEVELS, 0))


class ErrorLogController(Controller):
    """Proxy error log lines, their timeline, filter values and status."""

    path = "/error-logs"
    tags = ["Error Logs"]
    dependencies = {
        "error_log_service": Provide(provide_error_log_service),
        "error_problem_service": Provide(provide_error_problem_service),
        LIMIT_OFFSET_KEY: limit_offset_provider(default_size=50, max_size=MAX_LOG_PAGE_SIZE),
        ORDER_BY_KEY: order_by_provider(
            fields=ERROR_LOG_SORT_FIELDS,
            default="timestamp",
            note=(
                "`level` sorts by severity, so `desc` puts `emerg` first. A sort by `host`, `client_ip`, "
                "`upstream` or `server` puts lines without one last."
            ),
        ),
        "error_log_range": Provide(provide_log_time_window, sync_to_thread=False),
        "error_log_scope": Provide(provide_error_log_filters, sync_to_thread=False),
        "muted_networks": Provide(provide_muted_networks),
    }

    @get(
        "/",
        summary="List error log lines",
        description=(
            "Returns parsed proxy error log lines, newest first, paged with `currentPage` and `pageSize` and "
            "sorted with `orderBy` and `sortOrder`. Every filter is optional. Lines go back "
            "ANALYTICS_RAW_RETENTION_DAYS days, 180 by default."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def list_error_logs(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        limit_offset_filter: NamedDependency[SkipValidation[LimitOffset]],
        order_by_filter: NamedDependency[SkipValidation[OrderBy]],
    ) -> OffsetPagination[ErrorLogLine]:
        """Error lines under the shared filters, one page."""
        results, total = await error_log_service.get_many_and_count(
            *error_log_scope.filters, *_sort(order_by_filter), limit_offset_filter
        )
        return OffsetPagination(
            items=[line_from_model(error_log) for error_log in results],
            limit=limit_offset_filter.limit,
            offset=limit_offset_filter.offset,
            total=total,
        )

    @get(
        "/timeline",
        summary="Count error log lines per hour or day",
        description=(
            "Returns how many lines each hour or day of the range holds, split by nginx level, under the same "
            f"filters as the list, so the buckets add up to its total. {RANGE_REQUIRED_NOTE} Ranges up to 7 days "
            "and 1 hour get hours, longer ones get days that start at midnight in `tz`. `markers` lists the "
            "problems first seen inside the range that have lines in scope, the 20 with the most lines."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_error_log_timeline(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        settings: NamedDependency[SkipValidation[Settings]],
        tz: Annotated[
            str | None,
            QueryParameter(
                description=(
                    "An IANA timezone such as `Europe/Oslo`, where daily buckets start at midnight. Hourly buckets "
                    "ignore it. An unknown zone gets a 400. Defaults to UTC."
                ),
                examples=[Example(value="Europe/Oslo")],
                required=False,
            ),
        ] = None,
    ) -> ErrorLogTimeline:
        """Lines per bucket and new problems, for the timeline above the Error Logs rows."""
        if error_log_scope.start is None:
            raise DomainValidationError("Supply fromTimestamp or window.", code="invalid_range")
        zone = validate_timezone(tz) if tz is not None else "UTC"
        now = datetime.now(UTC)
        start, end = ensure_utc(error_log_scope.start), ensure_utc(error_log_scope.end or now)
        if end < start:
            raise DomainValidationError("fromTimestamp must not be after toTimestamp.", code="invalid_range")
        granularity = timeline_granularity(start, end)
        counted = await error_log_service.count_by_bucket(error_log_scope.filters, granularity=granularity, tz=zone)
        markers = await error_log_service.new_problem_markers(error_log_scope.filters, start, end)
        grid = bucket_grid(
            start,
            end,
            granularity,
            zone,
            now=now,
            kept_since=now - timedelta(days=settings.analytics.raw_retention_days),
            first_with_lines=min(counted, default=None),
        )
        return ErrorLogTimeline(
            granularity=granularity,
            start_date=start.isoformat(),
            end_date=end.isoformat(),
            buckets=fill_buckets(counted, grid, _empty_bucket),
            markers=markers,
        )

    @get(
        "/facets",
        summary="List the filter values in the error logs",
        description=(
            "Returns the levels, hosts, server names and upstreams that have error lines in the range, to fill "
            f"the filter bar. {RANGE_REQUIRED_NOTE}"
        ),
    )
    async def get_error_log_facets(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_range: NamedDependency[SkipValidation[LogTimeWindow]],
    ) -> ErrorLogFacets:
        """Distinct filter values in the range."""
        if error_log_range.start is None:
            raise DomainValidationError("Supply fromTimestamp or window.", code="invalid_range")
        if error_log_range.end is not None and ensure_utc(error_log_range.end) < ensure_utc(error_log_range.start):
            raise DomainValidationError("fromTimestamp must not be after toTimestamp.", code="invalid_range")
        return await error_log_service.get_facets(error_log_range.start, error_log_range.end)

    @get(
        "/status",
        summary="Get the error logs status",
        description=(
            "Returns whether this instance reads error logs, whether any error line is stored, and how many "
            "problems are new: first seen in the last 24 hours, with a line in the last 24 hours that muted IPs "
            "do not hide."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_error_log_status(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> ErrorLogStatus:
        """Whether to show the Error Logs page, and its new problem count."""
        now = datetime.now(UTC)
        muted = await error_log_service.muted_networks()
        return ErrorLogStatus(
            enabled=settings.logparser.error_logs_enabled,
            has_lines=await error_log_service.has_lines(),
            new_count=await error_log_service.count_new_problems(now - NEW_PROBLEM_WINDOW, now, muted),
        )

    @get(
        "/{log_id:int}",
        summary="Get one error log line",
        description=(
            "Returns one error line by its `id` and its `timestamp`, as the list returns them, with its problem "
            "and the access log request that probably wrote it. The problem's `lines` counts its lines from "
            "`fromTimestamp` to `toTimestamp`, or every retained line without them. Muted IPs are not hidden here."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(
                data_container=ErrorEnvelope,
                description="No line has this id at this time, or retention removed it.",
            ),
        },
    )
    async def get_error_log(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_problem_service: NamedDependency[ErrorProblemService],
        log_id: Annotated[int, PathParameter(description="The line's `id`.", ge=1, le=BIGINT_MAX)],
        at: Annotated[
            datetime,
            QueryParameter(description="The line's `timestamp`, as ISO 8601. A time without a timezone is UTC."),
        ],
        from_timestamp: Annotated[
            datetime | None,
            QueryParameter(
                name="fromTimestamp",
                description="Count the problem's lines from this time, as ISO 8601 with a timezone.",
                required=False,
            ),
        ] = None,
        to_timestamp: Annotated[
            datetime | None,
            QueryParameter(
                name="toTimestamp",
                description="Count the problem's lines up to this time, as ISO 8601 with a timezone.",
                required=False,
            ),
        ] = None,
    ) -> ErrorLogRecord:
        """One line with its problem, for a link to its record."""
        error_log = await error_log_service.get_line(log_id, ensure_utc(at))
        if error_log is None:
            raise NotFoundException(detail=f"No error log line {log_id} at {at.isoformat()}")
        problem = await error_problem_service.get_one_or_none(key=error_log.problem_key)
        if problem is None:
            raise NotFoundException(detail=f"No problem {error_log.problem_key} for error log line {log_id}")
        lines = await error_log_service.count_problem_lines(
            problem.key,
            None if from_timestamp is None else ensure_utc(from_timestamp),
            None if to_timestamp is None else ensure_utc(to_timestamp),
        )
        return ErrorLogRecord(
            line=line_from_model(error_log),
            problem=ErrorLogRecordProblem(
                key=problem.key,
                level=problem.level,
                signature=problem.signature,
                first_seen=ensure_utc(problem.first_seen),
                lines=lines,
            ),
            access_match=None,
        )

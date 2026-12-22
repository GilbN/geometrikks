"""Error log API endpoints."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, cast

from advanced_alchemy.extensions.litestar.providers import create_service_dependencies
from advanced_alchemy.filters import FilterTypes, LimitOffset, OrderBy
from advanced_alchemy.service import OffsetPagination
from litestar import Controller, get, put
from litestar.datastructures import ResponseHeader
from litestar.di import NamedDependency, Provide
from litestar.exceptions import NotFoundException
from litestar.openapi.datastructures import ResponseSpec
from litestar.openapi.spec import Example
from litestar.params import JSONBody, PathParameter, QueryParameter, SkipValidation
from litestar.status_codes import (
    HTTP_404_NOT_FOUND,
    HTTP_409_CONFLICT,
    HTTP_415_UNSUPPORTED_MEDIA_TYPE,
)
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.config.settings import Settings
from geometrikks.domain.auth.api_key_controllers import requires_json_body
from geometrikks.domain.error_logs.dependencies import (
    provide_error_log_service,
    provide_error_problem_service,
)
from geometrikks.domain.error_logs.filters import (
    ERROR_LOG_SORT_FIELDS,
    LevelSeverityOrderBy,
    provide_error_log_filters,
)
from geometrikks.domain.error_logs.schemas import (
    ERROR_LEVELS,
    ErrorLogFacets,
    ErrorLogLine,
    ErrorLogOverview,
    ErrorLogRecord,
    ErrorLogRecordProblem,
    ErrorLogStatus,
    ErrorLogTimeline,
    ErrorMatchResponse,
    ErrorTimelineBucket,
    ProblemAcknowledgement,
    ProblemClient,
    ProblemDetail,
    ProblemLabelList,
    ProblemList,
    ProblemOptionList,
    ProblemSummary,
    ProblemTop,
    SetAcknowledgement,
)
from geometrikks.domain.error_logs.services import (
    ErrorLogService,
    ErrorProblemService,
    ProblemOrder,
    ProblemTopField,
    is_new,
    line_from_model,
)
from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.instances.services import has_checking_in_agent_error_sources
from geometrikks.domain.logs.services import AccessLogService
from geometrikks.domain.logs.timeline import (
    TimelineGranularity,
    bucket_grid,
    fill_buckets,
    timeline_granularity,
)
from geometrikks.domain.muted_ips.dependencies import (
    provide_muted_networks,
    provide_muted_networks_for_count,
)
from geometrikks.lib.pagination import (
    LIMIT_OFFSET_KEY,
    MAX_LOG_PAGE_SIZE,
    ORDER_BY_KEY,
    limit_offset_provider,
    order_by_provider,
)
from geometrikks.lib.parameters import BIGINT_MAX, REPEAT_NOTE, LogTimelineGranularity
from geometrikks.lib.time import ensure_utc
from geometrikks.lib.time_ranges import (
    LogTimeWindow,
    provide_log_time_window,
    reject_inverted_range,
)
from geometrikks.lib.validation import validate_timezone
from geometrikks.server.exceptions import ErrorEnvelope

NULLABLE_SORT_FIELDS = frozenset({"method", "url", "host", "client_ip", "upstream", "server"})
RANGE_REQUIRED_NOTE = (
    "It needs a start: `fromTimestamp` or `window`. A `window` ends at the time of the request. Without "
    "`toTimestamp` or `window` the range also ends then, and lines stamped later still count."
)
MAX_PROBLEM_PAGE_SIZE = 100
MAX_PROBLEM_QUERY_LENGTH = 512
MAX_PROBLEM_LABEL_KEYS = 100
PROBLEM_KEY_PATTERN = re.compile(r"^[0-9a-f]{32}$")
LIST_TOP_VALUES = 3
DETAIL_TOP_VALUES = 10

Timezone = Annotated[
    str | None,
    QueryParameter(
        description=(
            "An IANA timezone such as `Europe/Oslo`, where daily buckets start at midnight. Hourly buckets "
            "ignore it. An unknown zone gets a 400. Defaults to UTC."
        ),
        examples=[Example(value="Europe/Oslo")],
        required=False,
    ),
]


def _sort(order_by: OrderBy) -> list[FilterTypes]:
    """The requested order, then ``id`` the same way so tied rows page in one fixed order.

    Lines without the sorted field go last either way, as Postgres puts NULLs first on DESC.
    """
    tie_breaker = OrderBy(field_name="id", sort_order=order_by.sort_order)
    if order_by.field_name == "level":
        return [cast("FilterTypes", LevelSeverityOrderBy(order_by.sort_order)), tie_breaker]
    if isinstance(order_by.field_name, str) and order_by.field_name in NULLABLE_SORT_FIELDS:
        return [
            OrderBy(field_name=order_by.field_name, sort_order=order_by.sort_order, nulls="last"),
            tie_breaker,
        ]
    return [order_by, tie_breaker]


def _empty_bucket(at: datetime) -> ErrorTimelineBucket:
    return ErrorTimelineBucket(timestamp=at.isoformat(), total=0, **dict.fromkeys(ERROR_LEVELS, 0))


def _no_lines(_: datetime) -> int:
    return 0


def _required_start(scope: LogTimeWindow) -> datetime:
    if scope.start is None:
        raise DomainValidationError("Supply fromTimestamp or window.", code="invalid_range")
    return ensure_utc(scope.start)


@dataclass(frozen=True)
class _BucketedRange:
    """A required range resolved against one reading of the clock, with its bucket size and zone."""

    start: datetime
    end: datetime
    now: datetime
    zone: str
    granularity: TimelineGranularity

    @classmethod
    def resolve(
        cls, scope: LogTimeWindow, tz: str | None, granularity: TimelineGranularity | None = None
    ) -> _BucketedRange:
        start = _required_start(scope)
        zone = validate_timezone(tz) if tz is not None else "UTC"
        now = datetime.now(UTC)
        end = ensure_utc(scope.end or now)
        reject_inverted_range(start, end)
        return cls(start, end, now, zone, granularity or timeline_granularity(start, end))

    def kept_since(self, settings: Settings) -> datetime:
        return self.now - timedelta(days=settings.analytics.raw_retention_days)

    def grid(self, settings: Settings, first_with_lines: datetime | None) -> list[datetime]:
        return bucket_grid(
            self.start,
            self.end,
            self.granularity,
            self.zone,
            now=self.now,
            kept_since=self.kept_since(settings),
            first_with_lines=first_with_lines,
        )


@dataclass(frozen=True)
class _ProblemLines:
    """What a problem's lines in scope add to its detail. Empty when it has none."""

    counted: dict[datetime, int] = field(default_factory=dict)
    top_paths: list[ProblemTop] = field(default_factory=list)
    top_clients: list[ProblemClient] = field(default_factory=list)
    hosts: list[ProblemTop] = field(default_factory=list)
    upstreams: list[ProblemTop] = field(default_factory=list)
    servers: list[ProblemTop] = field(default_factory=list)
    latest_raw_line: str | None = None


async def _problem_lines(
    error_log_service: ErrorLogService, filters: list[FilterTypes], key: str, bucketed: _BucketedRange
) -> _ProblemLines:
    series = await error_log_service.problem_series(
        filters, [key], granularity=bucketed.granularity, tz=bucketed.zone
    )

    async def top(column: ProblemTopField) -> list[ProblemTop]:
        tops = await error_log_service.problem_tops(filters, [key], column, limit=DETAIL_TOP_VALUES)
        return tops[key].top if key in tops else []

    return _ProblemLines(
        counted=series.get(key, {}),
        top_paths=await top("url"),
        top_clients=await error_log_service.problem_top_clients(filters, key, limit=DETAIL_TOP_VALUES),
        hosts=await top("host"),
        upstreams=await top("upstream"),
        servers=await top("server"),
        latest_raw_line=await error_log_service.problem_latest_raw_line(filters, key),
    )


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
                "`level` sorts by severity, so `desc` puts `emerg` first. A sort by `method`, `url`, `host`, "
                "`client_ip`, `upstream` or `server` puts lines without one last."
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
        "/overview",
        summary="Count error log lines for Overview",
        description=(
            f"Counts retained lines under the same filters as the list. {RANGE_REQUIRED_NOTE} "
            "Set `distinct` for problem and client counts across the range. Set `granularity` for counts "
            "by level per UTC hour or local day. Without either option only the total and retention cutoff apply."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_error_log_overview(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        settings: NamedDependency[SkipValidation[Settings]],
        granularity: Annotated[
            TimelineGranularity | None,
            QueryParameter(description="Return hourly or daily buckets. Omit to skip the series.", required=False),
        ] = None,
        distinct: Annotated[
            bool, QueryParameter(description="Also count distinct problems and known client IPs.", required=False),
        ] = False,
        tz: Timezone = None,
    ) -> ErrorLogOverview:
        bucketed = _BucketedRange.resolve(error_log_scope, tz, granularity)
        filters = error_log_scope.filters
        if distinct and granularity:
            await error_log_service.begin_snapshot()
        buckets: list[ErrorTimelineBucket] = []
        sparse = False
        if granularity:
            counted = await error_log_service.count_by_bucket(filters, granularity=granularity, tz=bucketed.zone)
            grid = bucketed.grid(settings, min(counted, default=None))
            sparse = bool(counted) and not grid
            buckets = fill_buckets(counted, grid, _empty_bucket)
        problems = clients = None
        if distinct:
            total, problems, clients = await error_log_service.overview_counts(filters)
        elif granularity:
            total = sum(bucket.total for bucket in buckets)
        else:
            total = await error_log_service.count(*filters)
        return ErrorLogOverview(
            total=total,
            clients=clients,
            problems=problems,
            buckets=buckets,
            sparse=sparse,
            kept_since=bucketed.kept_since(settings),
        )

    @get(
        "/timeline",
        summary="Count error log lines per hour or day",
        description=(
            "Returns how many lines each hour or day of the range holds, split by error level, under the same "
            f"filters as the list, so the buckets add up to its total. {RANGE_REQUIRED_NOTE} "
            "Daily buckets start at midnight in `tz`. `markers` lists the "
            "problems first seen inside the range that have lines in scope, the 20 with the most lines."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_error_log_timeline(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        settings: NamedDependency[SkipValidation[Settings]],
        tz: Timezone = None,
        granularity: LogTimelineGranularity = None,
    ) -> ErrorLogTimeline:
        """Lines per bucket and new problems, for the timeline above the Error Logs rows."""
        bucketed = _BucketedRange.resolve(error_log_scope, tz, granularity)
        await error_log_service.begin_snapshot()
        counted = await error_log_service.count_by_bucket(
            error_log_scope.filters, granularity=bucketed.granularity, tz=bucketed.zone
        )
        markers = await error_log_service.new_problem_markers(error_log_scope.filters, bucketed.start, bucketed.end)
        return ErrorLogTimeline(
            granularity=bucketed.granularity,
            start_date=bucketed.start.isoformat(),
            end_date=bucketed.end.isoformat(),
            buckets=fill_buckets(counted, bucketed.grid(settings, min(counted, default=None)), _empty_bucket),
            markers=markers,
        )

    @get(
        "/facets",
        summary="List the filter values in the error logs",
        description=(
            "Returns the levels, hosts, server blocks (`serverNames`), GeoMetrikks servers (`servers`), "
            "upstreams, log formats, contexts, countries, cities and ASNs that have error lines in the range, "
            f"muted IPs included, to fill the filter bar. {RANGE_REQUIRED_NOTE}"
        ),
    )
    async def get_error_log_facets(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_range: NamedDependency[SkipValidation[LogTimeWindow]],
    ) -> ErrorLogFacets:
        """Distinct filter values in the range."""
        start = _required_start(error_log_range)
        if error_log_range.end is not None:
            reject_inverted_range(start, ensure_utc(error_log_range.end))
        return await error_log_service.get_facets(start, error_log_range.end)

    @get(
        "/status",
        summary="Get the error logs status",
        description=(
            "Returns whether this instance or a checking-in agent reads error logs, whether any error line is "
            "stored, and how many problems are new: first seen in the last 24 hours, with a line in the last "
            "24 hours that muted IPs do not hide. The attention count includes unacknowledged new and returned problems."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_error_log_status(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        db_session: NamedDependency[AsyncSession],
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> ErrorLogStatus:
        """Whether to show the Error Logs page, and its new problem count."""
        now = datetime.now(UTC)
        muted = await error_log_service.muted_networks()
        enabled = (
            settings.error_logs_enabled
            or await has_checking_in_agent_error_sources(db_session)
        )
        new_count, attention_count = await error_log_service.problem_counts(now, muted)
        return ErrorLogStatus(
            enabled=enabled,
            has_lines=await error_log_service.has_lines(),
            new_count=new_count,
            attention_count=attention_count,
        )

    @get(
        "/{log_id:int}",
        summary="Get one error log line",
        description=(
            "Returns one error line by its `id` and its `timestamp`, as the list returns them, with its problem "
            "and its matched access log request (`matchKind` is `exact` when matched on nginx's connection number, "
            "or `probable` when matched on shared request fields and time alone; rows with conflicting connection "
            "numbers do not match). The line shows even when its client is muted. The problem's line count under "
            "a range and filters comes from `GET /api/v1/error-logs/problems/{key}`."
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
    ) -> ErrorLogRecord:
        """One line with its problem, for a link to its record."""
        error_log = await error_log_service.get_line(log_id, ensure_utc(at))
        if error_log is None:
            raise NotFoundException(detail=f"No error log line {log_id} at {at.isoformat()}")
        problem = await error_problem_service.get_one_or_none(key=error_log.problem_key)
        if problem is None:
            raise NotFoundException(detail=f"No problem {error_log.problem_key} for error log line {log_id}")
        return ErrorLogRecord(
            line=line_from_model(error_log),
            problem=ErrorLogRecordProblem(
                key=problem.key,
                level=problem.level,
                signature=problem.signature,
                first_seen=ensure_utc(problem.first_seen),
            ),
            access_match=await error_log_service.access_match_for_line(error_log),
        )

    @get(
        "/problems",
        summary="List error log problems",
        description=(
            "Returns the problems that have lines in scope, one page, with their line and client counts, top "
            "hosts and upstreams, and lines per hour or day for a sparkline. Takes the same filters as the list. "
            f"{RANGE_REQUIRED_NOTE} `orderBy=lastSeen` puts problems first seen in the last 24 hours first, then "
            "the latest line. `orderBy=lines` puts the most lines first. Ties go by key."
        ),
        dependencies={
            LIMIT_OFFSET_KEY: limit_offset_provider(default_size=50, max_size=MAX_PROBLEM_PAGE_SIZE),
        },
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def list_problems(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        limit_offset_filter: NamedDependency[SkipValidation[LimitOffset]],
        settings: NamedDependency[SkipValidation[Settings]],
        tz: Timezone = None,
        attention_only: Annotated[
            bool,
            QueryParameter(
                name="attentionOnly",
                description="Only unacknowledged problems first seen or returned in the last day with a line in scope "
                "since the latest return. Filter before paging and sort lastSeen by latest line across both kinds.",
                required=False,
            ),
        ] = False,
        order_by: Annotated[
            ProblemOrder,
            QueryParameter(
                name="orderBy",
                description=(
                    "`lastSeen` for new problems first, then the latest line, or `lines` for the most lines "
                    "first. Defaults to `lastSeen`."
                ),
                required=False,
            ),
        ] = "lastSeen",
    ) -> ProblemList:
        """Problems in scope, one page, for the Problems table."""
        bucketed = _BucketedRange.resolve(error_log_scope, tz)
        await error_log_service.begin_snapshot()
        filters = error_log_scope.filters
        page = await error_log_service.problem_page(
            filters,
            order_by=order_by,
            attention_only=attention_only,
            now=bucketed.now,
            limit=limit_offset_filter.limit,
            offset=limit_offset_filter.offset,
        )
        keys = [row.key for row in page.rows]
        clients = await error_log_service.problem_clients(filters, keys)
        hosts = await error_log_service.problem_tops(filters, keys, "host", limit=LIST_TOP_VALUES)
        upstreams = await error_log_service.problem_tops(filters, keys, "upstream", limit=LIST_TOP_VALUES)
        series = await error_log_service.problem_series(
            filters, keys, granularity=bucketed.granularity, tz=bucketed.zone
        )
        grid = bucketed.grid(settings, page.earliest_line)
        buckets = sorted({*grid, *(bucket for counted in series.values() for bucket in counted)})
        items = []
        for row in page.rows:
            problem_hosts = hosts.get(row.key)
            problem_upstreams = upstreams.get(row.key)
            items.append(
                ProblemSummary(
                    key=row.key,
                    level=row.level,
                    log_format=row.log_format,
                    signature=row.signature,
                    lines=row.lines,
                    clients=clients.get(row.key, 0),
                    top_hosts=problem_hosts.top if problem_hosts else [],
                    host_count=problem_hosts.distinct_values if problem_hosts else 0,
                    top_upstreams=problem_upstreams.top if problem_upstreams else [],
                    upstream_count=problem_upstreams.distinct_values if problem_upstreams else 0,
                    first_seen=row.first_seen,
                    last_seen=row.last_seen,
                    is_new=row.is_new,
                    acknowledged_at=row.acknowledged_at,
                    returned_at=row.returned_at,
                    ack_revision=row.ack_revision,
                    counts=fill_buckets(series.get(row.key, {}), buckets, _no_lines),
                )
            )
        return ProblemList(
            granularity=bucketed.granularity,
            buckets=[bucket.isoformat() for bucket in buckets],
            items=items,
            total_problems=page.total_problems,
            total_lines=page.total_lines,
            limit=limit_offset_filter.limit,
            offset=limit_offset_filter.offset,
        )

    @get(
        "/problems/options",
        summary="Search error log problem options",
        description=(
            "Returns problems with lines in scope for the Problem filter picker, most lines first, ties by key. "
            "Takes the same filters as the list, without pagination or sparklines; omit `problemKeyIn` and "
            "`problemKeyNotIn` when populating a picker. "
            f"{RANGE_REQUIRED_NOTE} When `q` is set, matches masked signatures (`<n>`, `<ip>`, `<url>`) that "
            "hold `q` literally, ignoring case (`%`, `_` and `\\` are not wildcards, unlike `searchString`)."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def list_problem_options(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        q: Annotated[
            str | None,
            QueryParameter(
                max_length=MAX_PROBLEM_QUERY_LENGTH,
                required=False,
                description=(
                    "Literal case-insensitive substring to match against masked problem signatures (`<n>`, "
                    "`<ip>`, `<url>`), up to 512 characters. Leading and trailing whitespace is trimmed; "
                    "blank text leaves signatures unfiltered."
                ),
            ),
        ] = None,
        limit: Annotated[
            int,
            QueryParameter(
                ge=1,
                le=MAX_PROBLEM_PAGE_SIZE,
                required=False,
                description="Maximum number of problems to return, from 1 to 100. Defaults to 100.",
            ),
        ] = MAX_PROBLEM_PAGE_SIZE,
    ) -> ProblemOptionList:
        """Problems in scope matching an optional signature substring, for the Problem filter picker."""
        start = _required_start(error_log_scope)
        end = ensure_utc(error_log_scope.end or datetime.now(UTC))
        reject_inverted_range(start, end)
        if q is not None and "\x00" in q:
            raise DomainValidationError("q must not contain NUL characters.")
        search = q.strip() if q else ""
        return await error_log_service.problem_options(
            error_log_scope.filters,
            query=search or None,
            limit=limit,
        )

    @get(
        "/problems/labels",
        summary="Look up error log problem signatures",
        description=(
            "Returns signatures for up to 100 problem keys from the problem catalog, ordered by key, "
            "regardless of the active time range or filters. Unknown keys are omitted."
        ),
    )
    async def list_problem_labels(
        self,
        error_problem_service: NamedDependency[ErrorProblemService],
        key: Annotated[
            list[str],
            QueryParameter(
                min_items=1,
                max_items=MAX_PROBLEM_LABEL_KEYS,
                description=(
                    f"Problem keys to look up, each 32 lowercase hex characters, up to {MAX_PROBLEM_LABEL_KEYS}. "
                    f"{REPEAT_NOTE}"
                ),
            ),
        ],
    ) -> ProblemLabelList:
        """Signatures for selected problem keys, so filter chips show names outside the current range."""
        if any(not PROBLEM_KEY_PATTERN.fullmatch(value) for value in key):
            raise DomainValidationError("Each problem key must be 32 lowercase hex characters.")
        return ProblemLabelList(items=await error_problem_service.get_labels(key))

    @put(
        "/problems/{key:str}/acknowledgement",
        guards=[requires_json_body],
        summary="Acknowledge a problem or undo an acknowledgement",
        description=(
            "Send acknowledged and the ackRevision from the list or detail as JSON. This changes the Overview "
            "alert for all hosts and devices. A new line after 24 quiet hours brings the alert back. "
            "The original error lines and first-seen time stay intact."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(data_container=ErrorEnvelope, description="No problem has this key."),
            HTTP_409_CONFLICT: ResponseSpec(data_container=ErrorEnvelope, description="Stale revision (conflict)."),
            HTTP_415_UNSUPPORTED_MEDIA_TYPE: ResponseSpec(data_container=ErrorEnvelope, description="Expected JSON."),
        },
    )
    async def set_problem_acknowledgement(
        self,
        error_problem_service: NamedDependency[ErrorProblemService],
        key: Annotated[str, PathParameter(description="The problem's key.", max_length=32)],
        data: JSONBody[SetAcknowledgement],
    ) -> ProblemAcknowledgement:
        if not PROBLEM_KEY_PATTERN.fullmatch(key):
            raise DomainValidationError("The problem key must be 32 lowercase hex characters.")
        return await error_problem_service.acknowledge(
            key, acknowledged=data.acknowledged, revision=data.ack_revision
        )

    @get(
        "/problems/{key:str}",
        summary="Get one error log problem",
        description=(
            "Returns one problem under the same scope as the problem list: its counts, lines per hour or day, "
            "top paths, clients, hosts, upstreams and servers (10 each), its latest line in scope, and the "
            "access log requests matched to up to 50 of its latest lines, counting only requests in the range. "
            f"{RANGE_REQUIRED_NOTE} A problem with no lines in scope still answers, with zero counts and "
            "empty lists."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(
                data_container=ErrorEnvelope,
                description="No problem has this key.",
            ),
        },
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_problem(
        self,
        error_log_service: NamedDependency[ErrorLogService],
        error_problem_service: NamedDependency[ErrorProblemService],
        error_log_scope: NamedDependency[SkipValidation[LogTimeWindow]],
        settings: NamedDependency[SkipValidation[Settings]],
        key: Annotated[str, PathParameter(description="The problem's `key`.", max_length=32)],
        tz: Timezone = None,
    ) -> ProblemDetail:
        """One problem in scope, for its dock."""
        bucketed = _BucketedRange.resolve(error_log_scope, tz)
        await error_log_service.begin_snapshot()
        problem = await error_problem_service.get_one_or_none(key=key)
        if problem is None:
            raise NotFoundException(detail=f"No problem {key}")
        filters = error_log_scope.filters
        counts = await error_log_service.problem_scope_counts(filters, key)
        first_with_lines = (
            await error_log_service.earliest_line(filters)
            if bucketed.start < bucketed.kept_since(settings)
            else None
        )
        in_scope = (
            await _problem_lines(error_log_service, filters, key, bucketed) if counts.lines else _ProblemLines()
        )
        buckets = sorted({*bucketed.grid(settings, first_with_lines), *in_scope.counted})
        access_matches = (
            await error_log_service.problem_access_matches(
                filters,
                key,
                bucketed.start,
                None if error_log_scope.end is None else ensure_utc(error_log_scope.end),
            )
            if counts.lines
            else []
        )
        first_seen = ensure_utc(problem.first_seen)
        return ProblemDetail(
            key=problem.key,
            level=problem.level,
            log_format=problem.log_format,
            signature=problem.signature,
            is_new=is_new(first_seen, bucketed.now),
            acknowledged_at=problem.acknowledged_at,
            returned_at=problem.returned_at,
            ack_revision=problem.ack_revision,
            first_seen=first_seen,
            alert_in_scope=(
                counts.last_line is not None
                and is_new(problem.returned_at or first_seen, bucketed.now)
                and (problem.returned_at is None or counts.last_line >= problem.returned_at)
            ),
            first_seen_in_scope=counts.first_line,
            last_seen_in_scope=counts.last_line,
            lines=counts.lines,
            clients=counts.clients,
            granularity=bucketed.granularity,
            buckets=[bucket.isoformat() for bucket in buckets],
            counts=fill_buckets(in_scope.counted, buckets, _no_lines),
            top_paths=in_scope.top_paths,
            top_clients=in_scope.top_clients,
            hosts=in_scope.hosts,
            upstreams=in_scope.upstreams,
            servers=in_scope.servers,
            latest_raw_line=in_scope.latest_raw_line,
            access_matches=access_matches,
        )


class AccessLogErrorMatchController(Controller):
    """The error line behind an access log line, served on the access log path."""

    path = "/access-logs"
    tags = ["Access Logs"]
    dependencies = create_service_dependencies(AccessLogService, key="access_log_service") | {
        "error_log_service": Provide(provide_error_log_service),
        "muted_networks": Provide(provide_muted_networks_for_count),
    }

    @get(
        "/{log_id:int}/error-match",
        return_dto=None,
        summary="Get the error line behind an access log line",
        description=(
            "Returns the proxy error line matched to the access log line with this `id` and `timestamp`, or null. "
            "A line matches when it has the same server, client address, method and URL, and the same host when "
            "both have one. Its time falls between 1 second before the request started and 1 second after the "
            "access time, where the request started its request time before the access time, counting at most "
            "300 seconds; a missing or negative request time counts as 0. When both rows carry nginx's connection "
            "number, equal numbers produce an `exact` match and differing numbers are rejected. When either side "
            "lacks a connection number, matching falls back to `probable`. An `exact` match beats any `probable` "
            "candidate within the window, even when the probable line is closer in time. An IPv4 client also "
            "matches its IPv4-mapped IPv6 form, and hosts compare without ASCII case, port or trailing dot. Within a "
            "match kind, the closest line wins, then the most severe, then the earliest, then the lowest `id`. "
            "Muted IPs are not hidden from the match. "
            "`problemLines` counts the problem's lines from `fromTimestamp` to `toTimestamp`, or every retained "
            "line without them, and `excludeMutedIps` leaves the muted clients' lines out of it."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(
                data_container=ErrorEnvelope,
                description="No access log line has this id at this time, or retention removed it.",
            ),
        },
    )
    async def get_access_log_error_match(
        self,
        access_log_service: NamedDependency[AccessLogService],
        error_log_service: NamedDependency[ErrorLogService],
        muted_networks: NamedDependency[SkipValidation[list[IPv4Network | IPv6Network] | None]],
        log_id: Annotated[int, PathParameter(description="The access log line's `id`.", ge=1, le=BIGINT_MAX)],
        at: Annotated[
            datetime,
            QueryParameter(
                description="The access log line's `timestamp`, as ISO 8601. A time without a timezone is UTC."
            ),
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
    ) -> ErrorMatchResponse:
        """The error line matched to one access log line, for its record."""
        start = None if from_timestamp is None else ensure_utc(from_timestamp)
        end = None if to_timestamp is None else ensure_utc(to_timestamp)
        if start is not None and end is not None:
            reject_inverted_range(start, end)
        line = await access_log_service.get_line(log_id, ensure_utc(at))
        if line is None:
            raise NotFoundException(detail=f"No access log line {log_id} at {at.isoformat()}")
        return ErrorMatchResponse(
            match=await error_log_service.error_match_for_access_row(line, start, end, muted_networks)
        )

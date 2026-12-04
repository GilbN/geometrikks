"""AccessLog API endpoints."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, cast

from advanced_alchemy.extensions.litestar.providers import create_service_dependencies
from advanced_alchemy.filters import (
    CollectionFilter,
    FilterGroup,
    FilterTypes,
    NotInCollectionFilter,
    NullFilter,
    SearchFilter,
)
from advanced_alchemy.service import OffsetPagination
from litestar import Controller, Request, get
from litestar.datastructures import ResponseHeader
from litestar.di import NamedDependency, Provide
from litestar.exceptions import NotFoundException
from litestar.openapi.datastructures import ResponseSpec
from litestar.openapi.spec import Example
from litestar.params import PathParameter, QueryParameter, SkipValidation
from litestar.status_codes import HTTP_404_NOT_FOUND
from sqlalchemy import or_

from geometrikks.config.settings import Settings
from geometrikks.domain.error_logs.dependencies import provide_error_log_service
from geometrikks.domain.error_logs.schemas import ErrorMatchResponse
from geometrikks.domain.error_logs.services import ErrorLogService
from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.logs.dtos import AccessLogDTO
from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.logs.schemas import (
    AccessLogFacets,
    AccessLogTimeline,
    FilterValueMatches,
    TimelineBucket,
)
from geometrikks.domain.logs.services import AccessLogService
from geometrikks.domain.logs.sorting import nulls_last_for_timings
from geometrikks.domain.logs.timeline import (
    bucket_grid,
    fill_buckets,
    timeline_granularity,
)
from geometrikks.domain.logs.window_headers import (
    RANGE_HEADERS_STATE_KEY,
    AccessLogRangeHeaders,
)
from geometrikks.domain.muted_ips.dependencies import (
    provide_muted_networks,
    provide_muted_networks_for_count,
)
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.lib.ip_filters import (
    IpMatchFilter,
    ip_match_filter,
    validate_ip_filter,
)
from geometrikks.lib.pagination import (
    LIMIT_OFFSET_KEY,
    MAX_LOG_PAGE_SIZE,
    ORDER_BY_KEY,
    limit_offset_provider,
    order_by_provider,
)
from geometrikks.lib.parameters import (
    BIGINT_MAX,
    CITY_FILTER_DESCRIPTION,
    COUNTRY_FILTER_DESCRIPTION,
    REPEAT_NOTE,
    AsnIn,
    AsnNotIn,
    IpAddressIn,
    IpAddressNotIn,
    ServerIn,
    ServerNotIn,
)
from geometrikks.lib.time import ensure_utc
from geometrikks.lib.time_ranges import (
    LogTimeWindow,
    provide_log_time_window,
    reject_inverted_range,
)
from geometrikks.lib.validation import validate_timezone
from geometrikks.server.exceptions import ErrorEnvelope

ACCESS_LOG_SORT_FIELDS = (
    "timestamp",
    "id",
    "ip_address",
    "remote_user",
    "method",
    "url",
    "http_version",
    "status_code",
    "bytes_sent",
    "referrer",
    "user_agent",
    "request_time",
    "upstream_response_time",
    "host",
    "country_code",
    "country_name",
    "city",
    "autonomous_system_number",
    "autonomous_system_organization",
    "server",
    "log_format",
)


def provide_access_log_in_filters(
    method_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="methodIn",
            description=f"Keep only these HTTP methods, matched exactly, such as `GET`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    ip_address_in: IpAddressIn = None,
    city_in: Annotated[
        list[str] | None, QueryParameter(name="cityIn", description=CITY_FILTER_DESCRIPTION, required=False)
    ] = None,
    country_code_in: Annotated[
        list[str] | None,
        QueryParameter(name="countryCodeIn", description=COUNTRY_FILTER_DESCRIPTION, required=False),
    ] = None,
    status_in: Annotated[
        list[int] | None,
        QueryParameter(
            name="statusIn",
            description=f"Keep only these HTTP status codes, such as `404`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    ip_address_not_in: IpAddressNotIn = None,
    host_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="hostIn",
            description=f"Keep only these Host header values, matched exactly, such as `example.com`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    host_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="hostNotIn",
            description=(
                f"Leave out these Host header values, matched exactly. {REPEAT_NOTE} Lines without a host stay in."
            ),
            required=False,
        ),
    ] = None,
    server_in: ServerIn = None,
    server_not_in: ServerNotIn = None,
    log_format_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="logFormatIn",
            description=(
                f"Keep only lines read with these log formats, as `/facets` lists them, such as `nginx`. {REPEAT_NOTE}"
            ),
            required=False,
        ),
    ] = None,
    asn_in: AsnIn = None,
    asn_not_in: AsnNotIn = None,
) -> list[FilterTypes]:
    """Include/exclude matches on method / IP / city / country / status / host / server / log format / ASN.

    Provided here rather than via the built-in ``in_fields`` config, whose
    generated providers yield ``None`` when the param is absent and fail the
    aggregating ``filters`` dependency's object validation.

    Host matching is exact on both sides. The filter bar's include control
    picks from the ``/facets`` host list; exclude is free text, still matched
    exactly (a typo excludes nothing). ``hostNotIn`` is OR'd
    with ``host IS NULL`` because ``host`` is nullable and SQL evaluates
    ``NULL NOT IN (...)`` as NULL rather than TRUE - a bare NOT IN would
    silently drop every row whose host never parsed. ``ip_address`` is
    NOT NULL, so ``ipAddressNotIn`` needs no such treatment. ``server`` is
    nullable for the same reason ``host`` is (older rows predate the
    column), so ``serverNotIn`` gets the same NULL-OR treatment, and so does
    ``asnNotIn``: rows ingested without the ASN database carry no ASN.

    Raises:
        DomainValidationError: If an ``ipAddressIn``/``ipAddressNotIn`` value
            is not an IP or a CIDR range starting on its network address.
    """
    result: list[FilterTypes] = []
    if method_in:
        result.append(CollectionFilter(field_name="method", values=method_in))
    if ip_address_in:
        validate_ip_filter(ip_address_in)
        result.append(ip_match_filter(ip_address_in))
    if city_in:
        result.append(CollectionFilter(field_name="city", values=city_in))
    if country_code_in:
        result.append(CollectionFilter(field_name="country_code", values=country_code_in))
    if status_in:
        result.append(CollectionFilter(field_name="status_code", values=status_in))
    if ip_address_not_in:
        validate_ip_filter(ip_address_not_in)
        result.append(ip_match_filter(ip_address_not_in, exclude=True))
    if host_in:
        result.append(CollectionFilter(field_name="host", values=host_in))
    if host_not_in:
        result.append(
            FilterGroup(
                logical_operator=or_,
                filters=[
                    NotInCollectionFilter(field_name="host", values=host_not_in),
                    NullFilter(field_name="host"),
                ],
            )
        )
    if server_in:
        result.append(CollectionFilter(field_name="server", values=server_in))
    if server_not_in:
        result.append(
            FilterGroup(
                logical_operator=or_,
                filters=[
                    NotInCollectionFilter(field_name="server", values=server_not_in),
                    NullFilter(field_name="server"),
                ],
            )
        )
    if log_format_in:
        result.append(CollectionFilter(field_name="log_format", values=log_format_in))
    if asn_in:
        result.append(CollectionFilter(field_name="autonomous_system_number", values=asn_in))
    if asn_not_in:
        result.append(
            FilterGroup(
                logical_operator=or_,
                filters=[
                    NotInCollectionFilter(field_name="autonomous_system_number", values=asn_not_in),
                    NullFilter(field_name="autonomous_system_number"),
                ],
            )
        )
    return result


async def provide_in_filters(
    base_in_filters: NamedDependency[SkipValidation[list[FilterTypes]]],
    muted_networks: NamedDependency[SkipValidation[list[IPv4Network | IPv6Network] | None]],
) -> list[FilterTypes]:
    """Adds the muted list to the IN filters, unless the request names an IP to include."""
    if muted_networks is None or any(
        isinstance(item, IpMatchFilter) and not item.exclude for item in base_in_filters
    ):
        return base_in_filters
    return cast(list[FilterTypes], [*base_in_filters, MutedNetworksFilter(muted_networks)])


def _empty_bucket(at: datetime) -> TimelineBucket:
    return TimelineBucket(
        timestamp=at.isoformat(), total_requests=0, status_2xx=0, status_3xx=0, status_4xx=0, status_5xx=0
    )


class AccessLogController(Controller):
    """Access log endpoints

    Handles read operations for access logs with filtering, search, sorting,
    and pagination.
    """
    path = "/access-logs"
    return_dto = AccessLogDTO
    tags = ["Access Logs"]

    dependencies = create_service_dependencies(
        AccessLogService,
        key="access_log_service",
        # No config here: constructing it needs Settings(), which must not run
        # at import time. The service provider falls back to the request-scoped
        # ``db_session`` dependency registered by SQLAlchemyInitPlugin.
        # pagination_type and sort_field are kept so the aggregate ``filters``
        # asks for the two providers replaced below, which cap pageSize and
        # check orderBy.
        filters={
            "pagination_type": "limit_offset",
            "search": "url,referrer,user_agent",  # -> ?searchString
            "search_ignore_case": True,
            "sort_field": "timestamp",
        },
    ) | {
        LIMIT_OFFSET_KEY: limit_offset_provider(default_size=50, max_size=MAX_LOG_PAGE_SIZE),
        ORDER_BY_KEY: order_by_provider(
            fields=ACCESS_LOG_SORT_FIELDS,
            default="timestamp",
            note="A sort by `request_time` or `upstream_response_time` puts lines without a timing last.",
        ),
        "time_window": Provide(provide_log_time_window, sync_to_thread=False),
        "base_in_filters": Provide(provide_access_log_in_filters, sync_to_thread=False),
        "in_filters": Provide(provide_in_filters),
        "muted_networks": Provide(provide_muted_networks),
    }

    @get(
        "/",
        summary="List access log lines",
        middleware=[AccessLogRangeHeaders()],
        description=(
            "Returns parsed access log lines, newest first, paged with `currentPage` and `pageSize` and sorted "
            "with `orderBy` and `sortOrder`. `searchString` matches part of the URL, referrer or user agent, "
            "ignoring case unless `searchIgnoreCase` is false. Timings are in seconds, and lines go back "
            "ANALYTICS_RAW_RETENTION_DAYS days, 180 by default."
            " For recent polling, use window=10m and deduplicate by id. X-Range-Start and X-Range-End "
            "echo inclusive bounds; reuse them as fromTimestamp and toTimestamp on later pages. "
            "Do not send window with explicit bounds. Pagination is not a snapshot; overlapping polls "
            "can repeat records and do not guarantee late imports or backfills."
        ),
        response_headers=[
            ResponseHeader(name="Cache-Control", value="no-store"),
            ResponseHeader(
                name="X-Range-Start", documentation_only=True,
                description="Inclusive resolved lower bound, when supplied, as ISO 8601.",
            ),
            ResponseHeader(
                name="X-Range-End", documentation_only=True,
                description="Inclusive resolved upper bound, when supplied, as ISO 8601.",
            ),
        ],
    )
    async def list_access_logs(
        self,
        request: Request,
        access_log_service: NamedDependency[AccessLogService],
        filters: NamedDependency[SkipValidation[list[FilterTypes]]],
        time_window: NamedDependency[SkipValidation[LogTimeWindow]],
        in_filters: NamedDependency[SkipValidation[list[FilterTypes]]],
    ) -> OffsetPagination[AccessLog]:
        """List access logs newest-first, with optional search/filter/sort."""
        all_filters = nulls_last_for_timings([*filters, *time_window.filters, *in_filters])
        results, total = await access_log_service.get_many_and_count(*all_filters)
        headers = {}
        if time_window.start is not None:
            headers["X-Range-Start"] = time_window.start.isoformat().replace("+00:00", "Z")
        if time_window.end is not None:
            headers["X-Range-End"] = time_window.end.isoformat().replace("+00:00", "Z")
        request.state[RANGE_HEADERS_STATE_KEY] = headers
        return access_log_service.to_schema(results, total, filters=all_filters)

    @get(
        "/timeline",
        return_dto=None,
        summary="Count access log lines per hour or day",
        description=(
            "Returns how many lines each hour or day of the range holds, split by status class, under the same "
            "parameters and the same meaning as the list, so the buckets add up to its total. It needs a start: "
            "`fromTimestamp` or `window`, and without `toTimestamp` it runs to now. Ranges up to 7 days and 1 "
            "hour get hours, longer ones get days that start at midnight in `tz`. Lines go back "
            "ANALYTICS_RAW_RETENTION_DAYS days, 180 by default."
        ),
        response_headers=[ResponseHeader(name="Cache-Control", value="no-store")],
    )
    async def get_access_log_timeline(
        self,
        access_log_service: NamedDependency[AccessLogService],
        search_filter: NamedDependency[SkipValidation[SearchFilter]],
        time_window: NamedDependency[SkipValidation[LogTimeWindow]],
        in_filters: NamedDependency[SkipValidation[list[FilterTypes]]],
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
    ) -> AccessLogTimeline:
        """Lines per bucket, for the timeline above the Access Logs rows."""
        if time_window.start is None:
            raise DomainValidationError("Supply fromTimestamp or window.", code="invalid_range")
        zone = validate_timezone(tz) if tz is not None else "UTC"
        now = datetime.now(UTC)
        start, end = ensure_utc(time_window.start), ensure_utc(time_window.end or now)
        reject_inverted_range(start, end)
        # The list's aggregate `filters` would bring paging and sorting; a filter added to the service
        # config's search or sort keys has to be added here too.
        filters: list[FilterTypes] = [*time_window.filters, *in_filters]
        if search_filter.value is not None:
            filters.append(search_filter)
        granularity = timeline_granularity(start, end)
        counted = await access_log_service.count_by_bucket(filters, granularity=granularity, tz=zone)
        grid = bucket_grid(
            start,
            end,
            granularity,
            zone,
            now=now,
            kept_since=now - timedelta(days=settings.analytics.raw_retention_days),
            first_with_lines=min(counted, default=None),
        )
        return AccessLogTimeline(
            granularity=granularity,
            start_date=ensure_utc(start).isoformat(),
            end_date=ensure_utc(end).isoformat(),
            buckets=fill_buckets(counted, grid, _empty_bucket),
        )

    @get(
        "/{log_id:int}",
        summary="Get one access log line",
        description=(
            "Returns one parsed access log line by its `id` and its `timestamp`, as the list returns them. "
            "Lines are stored by time, so the timestamp is part of the line's key. Muted IPs are not hidden here."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(
                data_container=ErrorEnvelope,
                description="No line has this id at this time, or retention removed it.",
            ),
        },
    )
    async def get_access_log(
        self,
        access_log_service: NamedDependency[AccessLogService],
        log_id: Annotated[int, PathParameter(description="The line's `id`.", ge=1, le=BIGINT_MAX)],
        at: Annotated[
            datetime,
            QueryParameter(description="The line's `timestamp`, as ISO 8601. A time without a timezone is UTC."),
        ],
    ) -> AccessLog:
        """One line by id and time, for a link to its record."""
        line = await access_log_service.get_line(log_id, ensure_utc(at))
        if line is None:
            raise NotFoundException(detail=f"No access log line {log_id} at {at.isoformat()}")
        return line

    @get(
        "/{log_id:int}/error-match",
        return_dto=None,
        summary="Get the error line behind an access log line",
        description=(
            "Returns the proxy error line that the access log line with this `id` and `timestamp` probably "
            "wrote, or null. A line matches when it has the same server, client address, method and URL, and "
            "the same host when both have one. Its time falls between 1 second before the request started and 1 "
            "second after the access time, where the request started its request time before the access time, "
            "counting at most 300 seconds; a missing or negative request time counts as 0. An IPv4 client also "
            "matches its IPv4-mapped IPv6 form, and hosts compare without ASCII case, port or trailing dot. The closest "
            "line wins, then the most severe, then the earliest, then the lowest `id`. Muted IPs are not hidden "
            "from the match. `problemLines` counts the problem's lines from `fromTimestamp` to `toTimestamp`, or "
            "every retained line without them, and `excludeMutedIps` leaves the muted clients' lines out of it."
        ),
        dependencies={
            "error_log_service": Provide(provide_error_log_service),
            "muted_networks": Provide(provide_muted_networks_for_count),
        },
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
        """The probable error line behind one access log line, for its record."""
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

    @get(
        "/facets",
        return_dto=None,
        summary="List the filter values in the access logs",
        description=(
            "Returns every country, city, host, server name, log format and ASN the access logs hold, to fill the "
            "list filters. It reads the daily aggregates, so values stay listed after their raw lines are gone."
        ),
    )
    async def get_access_log_facets(
        self,
        access_log_service: NamedDependency[AccessLogService],
    ) -> AccessLogFacets:
        """Distinct country/city/host/server/log-format values, for filter dropdowns.

        ``return_dto=None`` opts out of the controller-level ``AccessLogDTO``
        (bound to the AccessLog model); Litestar serializes the structs
        directly, and ``AccessLogFacets`` carries its own ``rename="camel"``
        (``log_formats`` goes out as ``logFormats``).
        """
        return await access_log_service.get_facets()

    @get(
        "/facets/search",
        return_dto=None,
        summary="Search the filter values by name",
        description=(
            "Returns the countries, cities, hosts, server names and ASNs whose name holds `q`, ignoring case "
            "and accents, busiest first, up to `limit` of each. A country also matches its two-letter code, and "
            "an ASN matches its number with or without `AS`, from the first digits. Totals cover everything the "
            "daily aggregates keep, muted IPs included, and can trail new requests by up to five minutes."
        ),
    )
    async def search_access_log_facets(
        self,
        access_log_service: NamedDependency[AccessLogService],
        q: Annotated[
            str,
            QueryParameter(description="The text to look for, 2 to 100 characters.", min_length=2, max_length=100),
        ],
        limit: Annotated[
            int,
            QueryParameter(description="How many values of each kind to return, from 1 to 20. Defaults to 4.", ge=1, le=20),
        ] = 4,
    ) -> FilterValueMatches:
        """Name search over the filter values, for the command palette."""
        return await access_log_service.search_filter_values(q, limit)

"""Query parameters and statement filters shared by the error logs endpoints."""
from __future__ import annotations

from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, Literal, cast

import msgspec
from advanced_alchemy.filters import (
    CollectionFilter,
    FilterTypes,
    ModelT,
    NotInCollectionFilter,
    SearchFilter,
    StatementFilter,
    StatementTypeT,
)
from litestar.di import NamedDependency
from litestar.params import QueryParameter, SkipValidation
from sqlalchemy import Select, case

from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.error_logs.schemas import LEVEL_RANK
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.lib.ip_filters import (
    IpMatchFilter,
    ip_match_filter,
    validate_ip_filter,
)
from geometrikks.lib.parameters import (
    BIGINT_MAX,
    IP_FILTER_NOTE,
    REPEAT_NOTE,
    AsnIn,
    AsnNotIn,
    CityIn,
    CityNotIn,
    CountryCodeIn,
    CountryCodeNotIn,
    LogFormatIn,
    MethodIn,
    MethodNotIn,
    ServerIn,
    ServerNotIn,
)
from geometrikks.lib.query_filters import exclude_nullable_filter
from geometrikks.lib.time_ranges import LogTimeWindow

ERROR_LOG_SORT_FIELDS = ("timestamp", "level", "method", "url", "host", "client_ip", "upstream", "server")
SEARCH_FIELDS = {"message", "url", "upstream", "referrer"}
ConnectionNumber = Annotated[int, msgspec.Meta(ge=0, le=BIGINT_MAX)]


@dataclass
class LevelSeverityOrderBy(StatementFilter):
    """ORDER BY the error level's severity, so `desc` puts `emerg` first, not the level's spelling."""

    sort_order: Literal["asc", "desc"] = "desc"

    def append_to_statement(self, statement: StatementTypeT, model: type[ModelT]) -> StatementTypeT:
        if not isinstance(statement, Select):
            return statement
        rank = case(LEVEL_RANK, value=ErrorLog.level)
        direction = rank.asc() if self.sort_order == "desc" else rank.desc()
        return statement.order_by(direction.nulls_last())  # type: ignore[return-value]


def provide_error_log_filters(
    error_log_range: NamedDependency[SkipValidation[LogTimeWindow]],
    muted_networks: NamedDependency[SkipValidation[list[IPv4Network | IPv6Network] | None]],
    problem_key_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="problemKeyIn",
            description=f"Keep only lines of these problems, by `problemKey`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    level_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="levelIn",
            description=f"Keep only these error levels, such as `error` or `crit`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    level_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="levelNotIn",
            description=f"Leave out these error levels, such as `info` or `debug`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    log_format_in: LogFormatIn = None,
    log_format_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="logFormatNotIn",
            description=(
                f"Leave out lines read with these log formats, as `/facets` lists them, such as `nginx`. {REPEAT_NOTE}"
            ),
            required=False,
        ),
    ] = None,
    context_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="contextIn",
            description=(
                "Keep only lines with one of these proxy contexts, such as `tls.obtain` or `ngx.timer`. "
                f"{REPEAT_NOTE} Lines without a context are left out."
            ),
            required=False,
        ),
    ] = None,
    context_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="contextNotIn",
            description=(
                "Leave out lines with one of these proxy contexts. "
                f"{REPEAT_NOTE} Lines without a context stay in."
            ),
            required=False,
        ),
    ] = None,
    method_in: MethodIn = None,
    http_version_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="httpVersionIn",
            description=(
                "Keep only lines with one of these HTTP versions, such as `HTTP/1.0`, `HTTP/1.1`, `HTTP/2.0` "
                f"or `HTTP/3.0`. {REPEAT_NOTE} Lines without an HTTP version are left out."
            ),
            required=False,
        ),
    ] = None,
    host_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="hostIn",
            description=(
                f"Keep only lines whose host is one of these, matched exactly. {REPEAT_NOTE} "
                "Lines without a host are left out."
            ),
            required=False,
        ),
    ] = None,
    host_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="hostNotIn",
            description=(
                f"Leave out lines whose host is one of these, matched exactly. {REPEAT_NOTE} "
                "Lines without a host stay in."
            ),
            required=False,
        ),
    ] = None,
    server_name_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="serverNameIn",
            description=(
                "Keep only lines matching one of these server block or router names, matched exactly. "
                f"{REPEAT_NOTE} Lines without a server block are left out."
            ),
            required=False,
        ),
    ] = None,
    server_name_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="serverNameNotIn",
            description=(
                "Leave out lines matching one of these server block or router names, matched exactly. "
                f"{REPEAT_NOTE} Lines without a server block stay in."
            ),
            required=False,
        ),
    ] = None,
    server_in: ServerIn = None,
    server_not_in: ServerNotIn = None,
    client_ip_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="clientIpIn",
            description=(
                f"Keep only lines from these client IPs or ranges. {REPEAT_NOTE} {IP_FILTER_NOTE} "
                "Lines without a client are left out."
            ),
            required=False,
        ),
    ] = None,
    client_ip_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="clientIpNotIn",
            description=(
                f"Leave out lines from these client IPs or ranges. {REPEAT_NOTE} {IP_FILTER_NOTE} "
                "Lines without a client stay in."
            ),
            required=False,
        ),
    ] = None,
    country_code_in: CountryCodeIn = None,
    city_in: CityIn = None,
    asn_in: AsnIn = None,
    asn_not_in: AsnNotIn = None,
    upstream_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="upstreamIn",
            description=(
                "Keep only lines whose upstream origin or service name is one of these, such as "
                f"`http://127.0.0.1:8051` or `app-svc@docker`. {REPEAT_NOTE} Lines without an upstream are left out."
            ),
            required=False,
        ),
    ] = None,
    upstream_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="upstreamNotIn",
            description=(
                "Leave out lines whose upstream origin or service name is one of these. "
                f"{REPEAT_NOTE} Lines without an upstream stay in."
            ),
            required=False,
        ),
    ] = None,
    connection_in: Annotated[
        list[ConnectionNumber] | None,
        QueryParameter(
            name="connectionIn",
            description=(
                f"Keep only lines recorded under these proxy connection numbers (0 to {BIGINT_MAX}). "
                f"{REPEAT_NOTE} Lines without a connection number are left out."
            ),
            required=False,
        ),
    ] = None,
    search_string: Annotated[
        str | None,
        QueryParameter(
            name="searchString",
            description=(
                "Keep only lines whose message, URL, upstream or referrer holds this text, ignoring case. "
                "`%` matches any run of characters and `_` any one character."
            ),
            required=False,
        ),
    ] = None,
    problem_key_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="problemKeyNotIn",
            description=f"Leave out lines of these problems, by `problemKey`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    method_not_in: MethodNotIn = None,
    http_version_not_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="httpVersionNotIn",
            description=(
                "Leave out lines with one of these HTTP versions, such as `HTTP/1.0`, `HTTP/1.1`, `HTTP/2.0` "
                f"or `HTTP/3.0`. {REPEAT_NOTE} Lines without one stay in."
            ),
            required=False,
        ),
    ] = None,
    connection_not_in: Annotated[
        list[ConnectionNumber] | None,
        QueryParameter(
            name="connectionNotIn",
            description=(
                f"Leave out lines recorded under these proxy connection numbers (0 to {BIGINT_MAX}). "
                f"{REPEAT_NOTE} Lines without one stay in."
            ),
            required=False,
        ),
    ] = None,
    country_code_not_in: CountryCodeNotIn = None,
    city_not_in: CityNotIn = None,
) -> LogTimeWindow:
    """The range plus the include, exclude and search filters, with the muted list.

    Muted networks join like on Access Logs: dropped when the request names a
    client to include. A line with no client passes every exclusion and the
    muted list, and never matches an inclusion.

    Raises:
        DomainValidationError: If a ``clientIpIn``/``clientIpNotIn`` value is
            not an IP or a CIDR range starting on its network address.
    """
    filters: list[FilterTypes] = [*error_log_range.filters]
    if problem_key_in:
        filters.append(CollectionFilter(field_name="problem_key", values=problem_key_in))
    if level_in:
        filters.append(CollectionFilter(field_name="level", values=level_in))
    if level_not_in:
        filters.append(NotInCollectionFilter(field_name="level", values=level_not_in))
    if log_format_in:
        filters.append(CollectionFilter(field_name="log_format", values=log_format_in))
    if log_format_not_in:
        filters.append(NotInCollectionFilter(field_name="log_format", values=log_format_not_in))
    if context_in:
        filters.append(CollectionFilter(field_name="context", values=context_in))
    if context_not_in:
        filters.append(exclude_nullable_filter("context", context_not_in))
    if method_in:
        filters.append(CollectionFilter(field_name="method", values=method_in))
    if http_version_in:
        filters.append(CollectionFilter(field_name="http_version", values=http_version_in))
    if host_in:
        filters.append(CollectionFilter(field_name="host", values=host_in))
    if host_not_in:
        filters.append(exclude_nullable_filter("host", host_not_in))
    if server_name_in:
        filters.append(CollectionFilter(field_name="server_name", values=server_name_in))
    if server_name_not_in:
        filters.append(exclude_nullable_filter("server_name", server_name_not_in))
    if server_in:
        filters.append(CollectionFilter(field_name="server", values=server_in))
    if server_not_in:
        filters.append(exclude_nullable_filter("server", server_not_in))
    if client_ip_in:
        validate_ip_filter(client_ip_in)
        filters.append(ip_match_filter(client_ip_in, column="client_ip"))
    if client_ip_not_in:
        validate_ip_filter(client_ip_not_in)
        filters.append(ip_match_filter(client_ip_not_in, exclude=True, column="client_ip"))
    if country_code_in:
        filters.append(CollectionFilter(field_name="country_code", values=country_code_in))
    if city_in:
        filters.append(CollectionFilter(field_name="city", values=city_in))
    if asn_in:
        filters.append(CollectionFilter(field_name="autonomous_system_number", values=asn_in))
    if asn_not_in:
        filters.append(exclude_nullable_filter("autonomous_system_number", asn_not_in))
    if upstream_in:
        filters.append(CollectionFilter(field_name="upstream", values=upstream_in))
    if upstream_not_in:
        filters.append(exclude_nullable_filter("upstream", upstream_not_in))
    if connection_in:
        filters.append(CollectionFilter(field_name="connection", values=connection_in))
    if search_string:
        filters.append(SearchFilter(field_name=SEARCH_FIELDS, value=search_string, ignore_case=True))
    if problem_key_not_in:
        filters.append(NotInCollectionFilter(field_name="problem_key", values=problem_key_not_in))
    if method_not_in:
        filters.append(exclude_nullable_filter("method", method_not_in))
    if http_version_not_in:
        filters.append(exclude_nullable_filter("http_version", http_version_not_in))
    if connection_not_in:
        filters.append(exclude_nullable_filter("connection", connection_not_in))
    if country_code_not_in:
        filters.append(exclude_nullable_filter("country_code", country_code_not_in))
    if city_not_in:
        filters.append(exclude_nullable_filter("city", city_not_in))
    includes_client = any(
        isinstance(statement_filter, IpMatchFilter) and not statement_filter.exclude for statement_filter in filters
    )
    if muted_networks is not None and not includes_client:
        filters.append(cast("FilterTypes", MutedNetworksFilter(muted_networks, column="client_ip")))
    return LogTimeWindow(filters, error_log_range.start, error_log_range.end)

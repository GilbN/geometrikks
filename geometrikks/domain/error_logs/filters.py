"""Query parameters and statement filters shared by the error logs endpoints."""
from __future__ import annotations

from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, Literal, cast

from advanced_alchemy.filters import (
    CollectionFilter,
    FilterTypes,
    ModelT,
    SearchFilter,
    StatementFilter,
    StatementTypeT,
)
from litestar.di import NamedDependency
from litestar.params import QueryParameter, SkipValidation
from sqlalchemy import Select, case

from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.error_logs.schemas import ERROR_LEVELS
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.lib.ip_filters import (
    IpMatchFilter,
    ip_match_filter,
    validate_ip_filter,
)
from geometrikks.lib.parameters import (
    IP_FILTER_NOTE,
    REPEAT_NOTE,
    ServerIn,
)
from geometrikks.lib.time_ranges import LogTimeWindow

ERROR_LOG_SORT_FIELDS = ("timestamp", "level", "host", "client_ip", "upstream", "server")
SEARCH_FIELDS = {"message", "url", "upstream"}
_SEVERITY = {level: len(ERROR_LEVELS) - rank for rank, level in enumerate(ERROR_LEVELS)}


@dataclass
class LevelSeverityOrderBy(StatementFilter):
    """ORDER BY the nginx level's severity, so `desc` puts `emerg` first, not the level's spelling."""

    sort_order: Literal["asc", "desc"] = "desc"

    def append_to_statement(self, statement: StatementTypeT, model: type[ModelT]) -> StatementTypeT:
        if not isinstance(statement, Select):
            return statement
        severity = case(_SEVERITY, value=ErrorLog.level)
        direction = severity.desc() if self.sort_order == "desc" else severity.asc()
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
            description=f"Keep only these nginx levels, such as `error` or `crit`. {REPEAT_NOTE}",
            required=False,
        ),
    ] = None,
    host_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="hostIn",
            description=(
                f"Keep only lines whose `host:` is one of these, matched exactly. {REPEAT_NOTE} "
                "Lines without a host are left out."
            ),
            required=False,
        ),
    ] = None,
    server_in: ServerIn = None,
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
    upstream_in: Annotated[
        list[str] | None,
        QueryParameter(
            name="upstreamIn",
            description=(
                f"Keep only lines whose upstream origin is one of these, such as `http://127.0.0.1:8051`. "
                f"{REPEAT_NOTE} Lines without an upstream are left out."
            ),
            required=False,
        ),
    ] = None,
    search_string: Annotated[
        str | None,
        QueryParameter(
            name="searchString",
            description=(
                "Keep only lines whose message, URL or upstream holds this text, ignoring case. "
                "`%` matches any run of characters and `_` any one character."
            ),
            required=False,
        ),
    ] = None,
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
    if host_in:
        filters.append(CollectionFilter(field_name="host", values=host_in))
    if server_in:
        filters.append(CollectionFilter(field_name="server", values=server_in))
    if client_ip_in:
        validate_ip_filter(client_ip_in)
        filters.append(ip_match_filter(client_ip_in, column="client_ip"))
    if client_ip_not_in:
        validate_ip_filter(client_ip_not_in)
        filters.append(ip_match_filter(client_ip_not_in, exclude=True, column="client_ip"))
    if upstream_in:
        filters.append(CollectionFilter(field_name="upstream", values=upstream_in))
    if search_string:
        filters.append(SearchFilter(field_name=SEARCH_FIELDS, value=search_string, ignore_case=True))
    includes_client = any(
        isinstance(statement_filter, IpMatchFilter) and not statement_filter.exclude for statement_filter in filters
    )
    if muted_networks is not None and not includes_client:
        filters.append(cast("FilterTypes", MutedNetworksFilter(muted_networks, column="client_ip")))
    return LogTimeWindow(filters, error_log_range.start, error_log_range.end)

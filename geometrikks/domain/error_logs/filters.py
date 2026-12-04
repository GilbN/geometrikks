"""Query parameters and statement filters shared by the error logs endpoints."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, cast

from advanced_alchemy.filters import (
    CollectionFilter,
    FilterTypes,
    OnBeforeAfter,
    SearchFilter,
)
from litestar.di import NamedDependency
from litestar.params import QueryParameter, SkipValidation

from geometrikks.domain.exceptions import DomainValidationError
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
    range_end_examples,
    range_start_examples,
)
from geometrikks.lib.time_ranges import Window, relative_range

ERROR_LOG_SORT_FIELDS = ("timestamp", "level", "host", "client_ip", "upstream", "server")
SEARCH_FIELDS = {"message", "url", "upstream"}


@dataclass(frozen=True)
class ErrorLogRange:
    """The resolved inclusive bounds and the filter that holds lines to them."""

    filters: list[FilterTypes]
    start: datetime | None
    end: datetime | None


@dataclass(frozen=True)
class ErrorLogScope:
    """Every filter a request puts on error lines, with the range they sit in."""

    filters: list[FilterTypes]
    start: datetime | None
    end: datetime | None


def provide_error_log_range(
    from_timestamp: Annotated[
        datetime | None,
        QueryParameter(
            name="fromTimestamp",
            description="Keep only lines logged at or after this time, as ISO 8601 with a timezone.",
            required=False,
            examples=range_start_examples(),
        ),
    ] = None,
    to_timestamp: Annotated[
        datetime | None,
        QueryParameter(
            name="toTimestamp",
            description="Keep only lines logged at or before this time, as ISO 8601 with a timezone.",
            required=False,
            examples=range_end_examples(),
        ),
    ] = None,
    window: Window = None,
) -> ErrorLogRange:
    """An optional inclusive window on ``timestamp``, from explicit bounds or a rolling window."""
    if window is not None:
        if from_timestamp is not None or to_timestamp is not None:
            raise DomainValidationError("Use window or explicit timestamp bounds, not both.", code="invalid_range")
        resolved = relative_range(window)
        from_timestamp, to_timestamp = resolved.start, resolved.end
    if from_timestamp is None and to_timestamp is None:
        return ErrorLogRange([], None, None)
    return ErrorLogRange(
        [OnBeforeAfter(field_name="timestamp", on_or_after=from_timestamp, on_or_before=to_timestamp)],
        from_timestamp,
        to_timestamp,
    )


def provide_error_log_filters(
    error_log_range: NamedDependency[SkipValidation[ErrorLogRange]],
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
            description="Keep only lines whose message, URL or upstream holds this text, ignoring case.",
            required=False,
        ),
    ] = None,
) -> ErrorLogScope:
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
    return ErrorLogScope(filters, error_log_range.start, error_log_range.end)

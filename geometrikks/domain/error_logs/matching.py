"""Matches between access log rows and error lines, in both directions."""
from __future__ import annotations

import string
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    DateTime,
    Interval,
    Select,
    Text,
    and_,
    bindparam,
    case,
    cast,
    column,
    extract,
    func,
    literal,
    or_,
    select,
    true,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession, async_scoped_session
from sqlalchemy.orm import InstrumentedAttribute, aliased

from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.error_logs.schemas import LEVEL_RANK, MatchKind
from geometrikks.domain.logs.models import AccessLog
from geometrikks.lib.ip_filters import parse_ip_filter
from geometrikks.services.logparser.formats.base import ascii_lower, host_from_addr

__all__ = (
    "LEVEL_RANK",
    "MatchKind",
    "MatchedAccess",
    "MatchedError",
    "access_for_error_lines",
    "error_for_access_row",
    "ip_twins",
    "match_host",
    "match_host_sql",
)

MAX_REACH = timedelta(seconds=300)
SLACK = timedelta(seconds=1)


@dataclass(frozen=True)
class MatchedError:
    """An error line matched to an access log row, with how it matched."""

    error_log: ErrorLog
    match_kind: MatchKind


@dataclass(frozen=True)
class MatchedAccess:
    """An access log row matched to an error line, with how it matched."""

    access_log: AccessLog
    match_kind: MatchKind


def match_host(value: str | None) -> str | None:
    """The host with A-Z lowercased, without a port (only from ``[v6]:port`` or a single colon) and one trailing dot."""
    if value is None:
        return None
    return host_from_addr(ascii_lower(value)).removesuffix(".")


def match_host_sql(host: ColumnElement[str | None] | InstrumentedAttribute[str | None]) -> ColumnElement[str]:
    """:func:`match_host` in SQL."""
    lowered = func.translate(host, string.ascii_uppercase, string.ascii_lowercase)
    closing_bracket = func.strpos(lowered, "]")
    colons = func.length(lowered) - func.length(func.replace(lowered, ":", ""))
    without_port = case(
        (and_(func.left(lowered, 1) == "[", closing_bracket > 0), func.substr(lowered, 2, closing_bracket - 2)),
        (and_(func.left(lowered, 1) != "[", colons == 1), func.split_part(lowered, ":", 1)),
        else_=lowered,
    )
    return func.regexp_replace(without_port, r"\.$", "")


def ip_twins(ip: str) -> list[str]:
    """The address and its IPv4-mapped twin, either way round. A native IPv6 address has none."""
    return list(parse_ip_filter([ip]).addresses)


def _reach(request_time: InstrumentedAttribute[float | None]) -> ColumnElement[float]:
    """How far before the access time its error lines can be: the request time, 0 when null, at most 300 s."""
    return func.least(func.greatest(func.coalesce(request_time, 0.0), 0.0), MAX_REACH.total_seconds())


def _interval(delta: timedelta) -> ColumnElement[timedelta]:
    return literal(delta, type_=Interval())


def _seconds_apart(
    first: ColumnElement[datetime] | InstrumentedAttribute[datetime], second: ColumnElement[datetime] | datetime
) -> ColumnElement[float]:
    return func.abs(extract("epoch", first - second))


async def error_for_access_row(
    session: AsyncSession | async_scoped_session[AsyncSession], row: AccessLog
) -> MatchedError | None:
    """The error line matched to this access row: exact connection first, then closest, most severe, earliest, lowest id."""
    if row.server is None or row.method is None or row.url is None:
        return None
    reach = timedelta(seconds=min(max(row.request_time or 0.0, 0.0), MAX_REACH.total_seconds()))
    access_host = match_host(row.host)
    host_matches: ColumnElement[bool] = true()
    if access_host is not None:
        host_matches = or_(ErrorLog.host.is_(None), match_host_sql(ErrorLog.host) == access_host)
    predicates: list[ColumnElement[bool]] = [
        ErrorLog.server == row.server,
        ErrorLog.client_ip.in_(ip_twins(str(row.ip_address))),
        ErrorLog.method == row.method,
        ErrorLog.url == row.url,
        host_matches,
        ErrorLog.timestamp >= row.timestamp - reach - SLACK,
        ErrorLog.timestamp <= row.timestamp + SLACK,
    ]
    ordering: list[Any] = [
        _seconds_apart(ErrorLog.timestamp, row.timestamp),
        case(LEVEL_RANK, value=ErrorLog.level, else_=len(LEVEL_RANK)),
        ErrorLog.timestamp,
        ErrorLog.id,
    ]
    if row.connection is not None:
        # Equal connection wins; differing non-null connections are rejected; NULL falls back as probable.
        predicates.append(or_(ErrorLog.connection == row.connection, ErrorLog.connection.is_(None)))
        ordering.insert(0, ErrorLog.connection.is_(None))
    statement = select(ErrorLog).where(*predicates).order_by(*ordering).limit(1)
    error_log = (await session.execute(statement)).scalar_one_or_none()
    if error_log is None:
        return None
    match_kind: MatchKind = (
        "exact" if row.connection is not None and error_log.connection == row.connection else "probable"
    )
    return MatchedError(error_log=error_log, match_kind=match_kind)


def _array(name: str, values: list[Any], item_type: Any) -> Any:
    return bindparam(name, values, type_=postgresql.ARRAY(item_type))


async def access_for_error_lines(
    session: AsyncSession | async_scoped_session[AsyncSession], lines: Sequence[ErrorLog]
) -> dict[tuple[int, datetime], MatchedAccess]:
    """Per error line, keyed by (id, timestamp), the matched access row, in one query.

    Each line looks up an exact (server, connection) match first via the partial
    connection index and falls back to a probable match only when no exact match
    exists and at least one side lacks a connection number. Constant outer time
    bounds keep chunks between the lines out of the plan. Lines without a client,
    method, URL or server get no match.
    """
    matchable = [
        error_line
        for error_line in lines
        if error_line.client_ip is not None
        and error_line.method is not None
        and error_line.url is not None
        and error_line.server is not None
    ]
    if not matchable:
        return {}
    matches: dict[tuple[int, datetime], MatchedAccess] = {}
    for row in await session.execute(_closest_access_statement(matchable)):
        if row[2] is not None:
            matches[(int(row.id), row.ts)] = MatchedAccess(access_log=row[2], match_kind="exact")
        elif row[3] is not None:
            matches[(int(row.id), row.ts)] = MatchedAccess(access_log=row[3], match_kind="probable")
    return matches


def _shared_access_predicates(
    sampled: Any, window_start: Any, window_end: Any
) -> tuple[ColumnElement[bool], ...]:
    reach_seconds = _reach(AccessLog.request_time)
    return (
        AccessLog.server == sampled.c.server,
        or_(AccessLog.ip_address == sampled.c.ip, AccessLog.ip_address == sampled.c.twin),
        AccessLog.method == sampled.c.method,
        AccessLog.url == sampled.c.url,
        or_(sampled.c.host.is_(None), AccessLog.host.is_(None), match_host_sql(AccessLog.host) == sampled.c.host),
        AccessLog.timestamp >= window_start,
        AccessLog.timestamp <= window_end,
        AccessLog.timestamp >= sampled.c.ts - _interval(SLACK),
        AccessLog.timestamp <= sampled.c.ts + _interval(MAX_REACH + SLACK),
        sampled.c.ts
        >= AccessLog.timestamp - func.make_interval(0, 0, 0, 0, 0, 0, reach_seconds) - _interval(SLACK),
    )


def _closest_access_statement(
    matchable: Sequence[ErrorLog],
) -> Select[tuple[int, datetime, AccessLog, AccessLog]]:
    line_times = [error_line.timestamp for error_line in matchable]
    # Constant bounds keep chunks outside the lines' span out of the plan; the per-line bounds only
    # exclude them at run time, once per line. Reused across both lateral branches as one pair of params.
    window_start = bindparam("window_start", min(line_times) - SLACK, type_=DateTime(timezone=True))
    window_end = bindparam("window_end", max(line_times) + MAX_REACH + SLACK, type_=DateTime(timezone=True))
    twins = [ip_twins(str(error_line.client_ip)) for error_line in matchable]
    # One flat array per field, unnested together: a nested inet[][] fails on rows of unequal
    # length (native IPv6 has no twin), and unnest would flatten it into one address per row.
    sampled = (
        func.unnest(
            _array("line_ids", [error_line.id for error_line in matchable], BigInteger),
            _array("line_times", line_times, DateTime(timezone=True)),
            cast(_array("line_ips", [addresses[0] for addresses in twins], Text), postgresql.ARRAY(postgresql.INET)),
            cast(
                _array("line_twins", [addresses[1] if len(addresses) > 1 else None for addresses in twins], Text),
                postgresql.ARRAY(postgresql.INET),
            ),
            _array("line_methods", [error_line.method for error_line in matchable], Text),
            _array("line_urls", [error_line.url for error_line in matchable], Text),
            _array("line_hosts", [match_host(error_line.host) for error_line in matchable], Text),
            _array("line_servers", [error_line.server for error_line in matchable], Text),
            _array("line_connections", [error_line.connection for error_line in matchable], BigInteger),
        )
        .table_valued(
            column("id", BigInteger),
            column("ts", DateTime(timezone=True)),
            column("ip", postgresql.INET),
            column("twin", postgresql.INET),
            column("method", Text),
            column("url", Text),
            column("host", Text),
            column("server", Text),
            column("connection", BigInteger),
        )
        .render_derived(name="sampled")
    )
    shared = _shared_access_predicates(sampled, window_start, window_end)
    ordering = (_seconds_apart(AccessLog.timestamp, sampled.c.ts), AccessLog.timestamp, AccessLog.id)
    exact = (
        select(AccessLog)
        .where(
            sampled.c.connection.is_not(None),
            AccessLog.connection.is_not(None),
            AccessLog.connection == sampled.c.connection,
            *shared,
        )
        .correlate(sampled)
        .order_by(*ordering)
        .limit(1)
        .lateral("exact")
    )
    probable = (
        select(AccessLog)
        .where(
            exact.c.id.is_(None),
            or_(sampled.c.connection.is_(None), AccessLog.connection.is_(None)),
            *shared,
        )
        .correlate(sampled, exact)
        .order_by(*ordering)
        .limit(1)
        .lateral("probable")
    )
    exact_access = aliased(AccessLog, exact)
    probable_access = aliased(AccessLog, probable)
    return (
        select(sampled.c.id, sampled.c.ts, exact_access, probable_access)
        .select_from(sampled)
        .outerjoin(exact, true())
        .outerjoin(probable, true())
        .where(or_(exact.c.id.is_not(None), probable.c.id.is_not(None)))
    )

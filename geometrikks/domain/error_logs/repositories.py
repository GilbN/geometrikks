"""Repositories for error log lines and problems."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from advanced_alchemy.filters import FilterTypes
from advanced_alchemy.repository import SQLAlchemyAsyncRepository
from sqlalchemy import Row, func, select, text, update

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
from geometrikks.lib.time import ensure_utc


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
    into disjoint UTC slices for a stitched read over the daily error-log facet CAGGs.

    Complete UTC days inside the range read the daily aggregates; the partial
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
    """Build the stitched facet SQL and bound UTC parameters for ``legs``.

    Reads both ``error_log_facets_daily_stats`` (level, host, server_name,
    server, upstream, log_format, context) and
    ``error_log_client_facets_daily_stats`` (geo/ASN) in a single statement so
    every list reflects one snapshot. Each leg collapses before ``UNION ALL``
    and binds plain timestamp parameters so TimescaleDB excludes out-of-range
    chunks.
    """
    scope_selects: list[str] = []
    client_selects: list[str] = []
    params: dict[str, datetime] = {}
    for index, leg in enumerate(legs):
        start_key = f"leg_{index}_start"
        params[start_key] = leg.start
        if leg.source == "cagg":
            facet_table, client_table, time_column = (
                "error_log_facets_daily_stats",
                "error_log_client_facets_daily_stats",
                "bucket",
            )
        else:
            facet_table, client_table, time_column = ("error_logs", "error_logs", "timestamp")
        predicates = [f"{time_column} >= :{start_key}"]
        if leg.end is not None:
            end_key = f"leg_{index}_end"
            params[end_key] = leg.end
            operator = "<=" if leg.end_inclusive else "<"
            predicates.append(f"{time_column} {operator} :{end_key}")
        where = " AND ".join(predicates)
        scope_selects.append(
            f"SELECT DISTINCT level, host, server_name, server, upstream, log_format, context "
            f"FROM {facet_table} WHERE {where}"
        )
        client_selects.append(
            "SELECT country_code, MAX(country_name) AS country_name, city, "
            "autonomous_system_number, MAX(autonomous_system_organization) AS autonomous_system_organization "
            f"FROM {client_table} WHERE {where} "
            "AND (country_code IS NOT NULL OR city IS NOT NULL OR autonomous_system_number IS NOT NULL) "
            "GROUP BY country_code, city, autonomous_system_number"
        )

    scope_union = "\n    UNION ALL\n    ".join(scope_selects)
    client_union = "\n    UNION ALL\n    ".join(client_selects)
    sql = (
        f"WITH scope AS (\n    {scope_union}\n),\n"
        "scope_agg AS (\n"
        "    SELECT\n"
        "        ARRAY_AGG(DISTINCT level) AS levels,\n"
        "        ARRAY_AGG(DISTINCT host ORDER BY host) FILTER (WHERE host IS NOT NULL) AS hosts,\n"
        "        ARRAY_AGG(DISTINCT server_name ORDER BY server_name) "
        "FILTER (WHERE server_name IS NOT NULL) AS server_names,\n"
        "        ARRAY_AGG(DISTINCT server ORDER BY server) FILTER (WHERE server IS NOT NULL) AS servers,\n"
        "        ARRAY_AGG(DISTINCT upstream ORDER BY upstream) FILTER (WHERE upstream IS NOT NULL) AS upstreams,\n"
        "        ARRAY_AGG(DISTINCT log_format ORDER BY log_format) AS log_formats,\n"
        "        ARRAY_AGG(DISTINCT context ORDER BY context) FILTER (WHERE context IS NOT NULL) AS contexts\n"
        "    FROM scope\n"
        "),\n"
        f"client_scope AS MATERIALIZED (\n    {client_union}\n)\n"
        "SELECT\n"
        "    scope_agg.levels,\n"
        "    scope_agg.hosts,\n"
        "    scope_agg.server_names,\n"
        "    scope_agg.servers,\n"
        "    scope_agg.upstreams,\n"
        "    scope_agg.log_formats,\n"
        "    scope_agg.contexts,\n"
        "    (\n"
        "        SELECT JSONB_AGG(\n"
        "            JSONB_BUILD_OBJECT('code', country_code, 'name', COALESCE(NULLIF(name, ''), country_code))\n"
        "            ORDER BY COALESCE(NULLIF(name, ''), country_code), country_code\n"
        "        )\n"
        "        FROM (\n"
        "            SELECT country_code, MAX(country_name) AS name\n"
        "            FROM client_scope\n"
        "            WHERE country_code IS NOT NULL\n"
        "            GROUP BY country_code\n"
        "        ) countries_grouped\n"
        "    ) AS countries,\n"
        "    (\n"
        "        SELECT ARRAY_AGG(DISTINCT city ORDER BY city)\n"
        "        FROM client_scope\n"
        "        WHERE city IS NOT NULL\n"
        "    ) AS cities,\n"
        "    (\n"
        "        SELECT JSONB_AGG(\n"
        "            JSONB_BUILD_OBJECT('asn', autonomous_system_number, 'organization', organization)\n"
        "            ORDER BY organization NULLS LAST, autonomous_system_number\n"
        "        )\n"
        "        FROM (\n"
        "            SELECT autonomous_system_number, NULLIF(MAX(autonomous_system_organization), '') AS organization\n"
        "            FROM client_scope\n"
        "            WHERE autonomous_system_number IS NOT NULL\n"
        "            GROUP BY autonomous_system_number\n"
        "        ) asns_grouped\n"
        "    ) AS asns\n"
        "FROM scope_agg"
    )
    return sql, params


class ErrorLogRepository(SQLAlchemyAsyncRepository[ErrorLog]):
    model_type = ErrorLog

    async def overview_counts(self, filters: Sequence[FilterTypes]) -> tuple[int, int, int]:
        statement = select(
            func.count(),
            func.count(ErrorLog.problem_key.distinct()),
            func.count(ErrorLog.client_ip.distinct()),
        )
        for statement_filter in filters:
            statement = statement_filter.append_to_statement(statement, ErrorLog)
        total, problems, clients = (await self.session.execute(statement)).one()
        return total, problems, clients

    async def fetch_facets(self, start: datetime, end: datetime | None = None) -> Row[Any] | None:
        """Run the stitched facet aggregate query over ``[start, end]``, or None for an inverted range."""
        legs = _facet_legs(start, end)
        if not legs:
            return None
        sql, params = _render_facet_query(legs)
        return (await self.session.execute(text(sql), params)).one()


class ErrorProblemRepository(SQLAlchemyAsyncRepository[ErrorProblem]):
    model_type = ErrorProblem
    id_attribute = "key"

    async def set_acknowledgement(
        self, key: str, *, revision: int, acknowledged_at: datetime | None
    ) -> ErrorProblem | None:
        statement = (
            update(ErrorProblem)
            .where(
                ErrorProblem.key == key,
                ErrorProblem.ack_revision == revision,
                ErrorProblem.acknowledged_at.is_not(None) if acknowledged_at is None else ErrorProblem.acknowledged_at.is_(None),
            )
            .values(
                acknowledged_at=acknowledged_at,
                quiet_since=acknowledged_at,
                ack_revision=ErrorProblem.ack_revision + 1,
            )
            .returning(ErrorProblem)
        )
        return (await self.session.execute(statement)).scalar_one_or_none()

    async def acknowledged_problems(self, keys: list[str]) -> list[ErrorProblem]:
        statement = (
            select(ErrorProblem)
            .where(ErrorProblem.key.in_(keys), ErrorProblem.acknowledged_at.is_not(None))
            .order_by(ErrorProblem.key)
            .with_for_update()
        )
        return list(await self.session.scalars(statement))

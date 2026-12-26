"""Catalog checks for safe CAGG subtraction against raw or sibling hypertables."""
from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_scoped_session

from geometrikks.lib.time import ensure_utc


def _floor_bucket(at: datetime, step: timedelta) -> datetime:
    at = ensure_utc(at)
    if step >= timedelta(days=1):
        return at.replace(hour=0, minute=0, second=0, microsecond=0)
    return at.replace(minute=0, second=0, microsecond=0)


def _ceil_bucket(at: datetime, step: timedelta) -> datetime:
    floored = _floor_bucket(at, step)
    return floored if floored == ensure_utc(at) else floored + step


def covered_bucket_ranges(
    a_start: datetime,
    a_end: datetime,
    step: timedelta,
    chunks: Sequence[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """Return sub-intervals of ``[a_start, a_end)`` wholly covered by ``chunks``.

    Adjacent or overlapping chunk intervals are merged first, then snapped
    inward to whole ``step`` buckets so a chunk that covers only part of a
    bucket does not mark that bucket as covered.
    """
    a_start, a_end = ensure_utc(a_start), ensure_utc(a_end)
    merged: list[tuple[datetime, datetime]] = []
    for start, end in sorted((ensure_utc(start), ensure_utc(end)) for start, end in chunks):
        if end <= a_start or start >= a_end:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))

    covered: list[tuple[datetime, datetime]] = []
    for start, end in merged:
        snapped_start = max(a_start, _ceil_bucket(start, step))
        snapped_end = min(a_end, _floor_bucket(end, step))
        if snapped_start < snapped_end:
            covered.append((snapped_start, snapped_end))
    return covered


def uncovered_bucket_gaps(
    a_start: datetime,
    a_end: datetime,
    step: timedelta,
    chunks: Sequence[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """Return sub-intervals of ``[a_start, a_end)`` that ``covered_bucket_ranges`` leaves out."""
    a_start, a_end = ensure_utc(a_start), ensure_utc(a_end)
    gaps: list[tuple[datetime, datetime]] = []
    cursor = a_start
    for start, end in covered_bucket_ranges(a_start, a_end, step, chunks):
        if cursor < start:
            gaps.append((cursor, start))
        cursor = max(cursor, end)
    if cursor < a_end:
        gaps.append((cursor, a_end))
    return gaps


async def _exists_bucket_in_gaps(
    session: AsyncSession | async_scoped_session[AsyncSession],
    table_ref: str,
    gaps: Sequence[tuple[datetime, datetime]],
) -> bool:
    """True if ``table_ref`` (a CAGG materialization hypertable) holds any bucket in ``gaps``."""
    if not gaps:
        return False
    clauses: list[str] = []
    params: dict[str, datetime] = {}
    for index, (gap_start, gap_end) in enumerate(gaps):
        clauses.append(f"(bucket >= :g_start_{index} AND bucket < :g_end_{index})")
        params[f"g_start_{index}"] = gap_start
        params[f"g_end_{index}"] = gap_end
    stmt = text(f"SELECT EXISTS (SELECT 1 FROM {table_ref} WHERE {' OR '.join(clauses)} LIMIT 1)")
    return bool((await session.execute(stmt, params)).scalar_one())


_ALLOWED_RAW_TABLES = frozenset({"access_logs", "geo_events"})


async def _exists_raw_before(
    session: AsyncSession | async_scoped_session[AsyncSession],
    raw_table: str,
    start: datetime,
    cutoff: datetime,
) -> bool:
    if raw_table not in _ALLOWED_RAW_TABLES:
        raise ValueError(f"Unsupported raw table: {raw_table!r}")
    stmt = text(
        f"SELECT EXISTS (SELECT 1 FROM {raw_table} "
        "WHERE timestamp >= :start AND timestamp < :cutoff LIMIT 1)"
    )
    return bool((await session.execute(stmt, {"start": start, "cutoff": cutoff})).scalar_one())


async def cagg_covered_by_raw(
    session: AsyncSession | async_scoped_session[AsyncSession],
    *,
    cagg_table: str,
    raw_table: str,
    a_start: datetime,
    a_end: datetime,
    step: timedelta,
    require_cagg_covers_raw: bool = False,
) -> bool:
    """True when ``raw_table`` chunks cover every materialized bucket of ``cagg_table`` in ``[a_start, a_end)``.

    Uses ``timescaledb_information.chunks`` resolved through ``to_regclass`` so
    daily fully-covered windows short-circuit without reading ``cagg_table``.
    Any gap probe reads the CAGG's materialization hypertable directly so
    stalled refreshes never trigger a real-time raw scan.

    When ``require_cagg_covers_raw`` is True (used for hourly CAGGs whose
    retention can be shorter than raw retention), compares the actual earliest
    materialized ``bucket`` (not the 10-day materialization chunk start) against
    ``raw_table`` so expired or partially backfilled hourly CAGGs fall back to
    raw instead of hiding retained rows.

    Note: assumes ``cagg_table`` is refreshed for past buckets (standard
    ingestion); rows imported out of order or delivered by an agent catching up
    past the refresh window (3h hourly / 3d daily) are not yet reflected in
    ``cagg_table``.
    """
    a_start, a_end = ensure_utc(a_start), ensure_utc(a_end)
    if a_start >= a_end:
        return True

    meta_stmt = text("""
        WITH raw_chunks AS (
            SELECT c.range_start, c.range_end
            FROM timescaledb_information.chunks c
            JOIN pg_namespace ns ON ns.nspname = c.hypertable_schema
            JOIN pg_class cl ON cl.relnamespace = ns.oid AND cl.relname = c.hypertable_name
            WHERE cl.oid = to_regclass(:raw_table)
              AND c.range_end > :a_start
              AND c.range_start < :a_end
        ),
        cagg_mat AS (
            SELECT format(
                '%I.%I',
                ca.materialization_hypertable_schema,
                ca.materialization_hypertable_name
            ) AS mat_table
            FROM timescaledb_information.continuous_aggregates ca
            JOIN pg_namespace ns ON ns.nspname = ca.view_schema
            JOIN pg_class cl ON cl.relnamespace = ns.oid AND cl.relname = ca.view_name
            WHERE cl.oid = to_regclass(:cagg_table)
        )
        SELECT r.range_start, r.range_end, cm.mat_table
        FROM cagg_mat cm
        LEFT JOIN raw_chunks r ON TRUE
        ORDER BY r.range_start
    """)
    rows = (
        await session.execute(
            meta_stmt,
            {"raw_table": raw_table, "cagg_table": cagg_table, "a_start": a_start, "a_end": a_end},
        )
    ).fetchall()

    mat_table: str | None = rows[0].mat_table if rows else None
    if mat_table is None:
        return False
    raw_chunks = [
        (row.range_start, row.range_end)
        for row in rows
        if row.range_start is not None and row.range_end is not None
    ]

    if require_cagg_covers_raw and raw_chunks:
        cagg_min_raw = (await session.execute(text(f"SELECT MIN(bucket) FROM {mat_table}"))).scalar_one()
        if cagg_min_raw is None:
            return False
        cagg_min = ensure_utc(cagg_min_raw)
        earliest_raw = max(a_start, ensure_utc(raw_chunks[0][0]))
        if cagg_min > earliest_raw and await _exists_raw_before(
            session, raw_table, earliest_raw, min(a_end, cagg_min)
        ):
            return False

    gaps = uncovered_bucket_gaps(a_start, a_end, step, raw_chunks)
    if not gaps:
        return True
    return not await _exists_bucket_in_gaps(session, mat_table, gaps)


async def cagg_pair_subtraction_safe(
    session: AsyncSession | async_scoped_session[AsyncSession],
    *,
    base_cagg: str,
    sub_cagg: str,
    raw_table: str,
    bucket_start: datetime,
    to_ts: datetime,
    require_base_covers_raw: bool = False,
) -> bool:
    """True when ``sub_cagg`` has history covering every bucket of ``base_cagg`` in ``[bucket_start, to_ts)``.

    Compares actual earliest materialized ``bucket`` timestamps (not 10-day
    materialization chunk boundaries) to prevent leaking muted traffic on
    upgraded installs where ``base_cagg`` holds buckets older than ``sub_cagg``
    even inside the same physical chunk. Over-subtraction in the reverse
    direction (``sub_cagg`` older than ``base_cagg``) is prevented by joining
    on ``(bucket, location_id)`` in the caller's query. When
    ``require_base_covers_raw`` is True (hourly CAGGs), also falls back to raw
    if the hourly CAGG expired while ``raw_table`` still retains the window.
    """
    bucket_start, to_ts = ensure_utc(bucket_start), ensure_utc(to_ts)
    if bucket_start >= to_ts:
        return True

    meta_stmt = text("""
        WITH cagg_mats AS (
            SELECT
                cl.oid,
                format(
                    '%I.%I',
                    ca.materialization_hypertable_schema,
                    ca.materialization_hypertable_name
                ) AS mat_table
            FROM timescaledb_information.continuous_aggregates ca
            JOIN pg_namespace ns ON ns.nspname = ca.view_schema
            JOIN pg_class cl ON cl.relnamespace = ns.oid AND cl.relname = ca.view_name
            WHERE cl.oid IN (to_regclass(:base_cagg), to_regclass(:sub_cagg))
        ),
        raw_min AS (
            SELECT MIN(c.range_start) AS first_start
            FROM timescaledb_information.chunks c
            JOIN pg_namespace ns ON ns.nspname = c.hypertable_schema
            JOIN pg_class cl ON cl.relnamespace = ns.oid AND cl.relname = c.hypertable_name
            WHERE cl.oid = to_regclass(:raw_table)
              AND c.range_end > :bucket_start
              AND c.range_start < :to_ts
        )
        SELECT
            (SELECT mat_table FROM cagg_mats WHERE oid = to_regclass(:base_cagg)) AS base_mat,
            (SELECT mat_table FROM cagg_mats WHERE oid = to_regclass(:sub_cagg)) AS sub_mat,
            (SELECT first_start FROM raw_min) AS raw_first
    """)
    meta_row = (
        await session.execute(
            meta_stmt,
            {
                "base_cagg": base_cagg,
                "sub_cagg": sub_cagg,
                "raw_table": raw_table,
                "bucket_start": bucket_start,
                "to_ts": to_ts,
            },
        )
    ).one()

    base_mat: str | None = meta_row.base_mat
    sub_mat: str | None = meta_row.sub_mat
    raw_first = ensure_utc(meta_row.raw_first) if meta_row.raw_first is not None else None
    if base_mat is None or sub_mat is None:
        return False

    bounds_row = (
        await session.execute(
            text(
                f"SELECT (SELECT MIN(bucket) FROM {base_mat}) AS base_min, "
                f"(SELECT MIN(bucket) FROM {sub_mat}) AS sub_min"
            )
        )
    ).one()
    base_min = ensure_utc(bounds_row.base_min) if bounds_row.base_min is not None else None
    sub_min = ensure_utc(bounds_row.sub_min) if bounds_row.sub_min is not None else None

    if require_base_covers_raw and raw_first is not None:
        if base_min is None:
            return False
        earliest_raw = max(bucket_start, raw_first)
        if base_min > earliest_raw and await _exists_raw_before(
            session, raw_table, earliest_raw, min(to_ts, base_min)
        ):
            return False

    if base_min is None or sub_min is None:
        # Unmaterialized base with materialized sub (or vice versa) falls back to raw.
        return base_min is None and sub_min is None

    if sub_min > base_min and bucket_start < sub_min:
        cutoff = min(to_ts, sub_min)
        return not await _exists_bucket_in_gaps(session, base_mat, [(bucket_start, cutoff)])

    return True

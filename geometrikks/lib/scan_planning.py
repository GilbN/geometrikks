"""Transaction-local PostgreSQL planner hints for wide TimescaleDB scans."""
from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from sqlalchemy import text

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession, async_scoped_session

ScanMode = Literal["default", "bucketed"]

# TimescaleDB costs a compressed-chunk scan far below what decompressing it
# takes, so Postgres keeps wide scans on one core. Zero worker costs restore
# the parallel plans. The Analytics page sends its wide scans together, and
# without a cap the first one took every worker and left the chart serial,
# so each takes a quarter of the pool. 64MB keeps the parallel sorts and
# hashes in memory; 128MB measured slower on a 12M-row install. asyncpg
# reuses prepared statements. After five runs on one connection Postgres may
# switch to a cached generic plan, made without the request's range and
# maybe before these settings applied, so each run is planned fresh. The
# settings end with the transaction.
_BASE_SETTINGS = """
    set_config('plan_cache_mode', 'force_custom_plan', true),
    set_config('parallel_setup_cost', '0', true),
    set_config('parallel_tuple_cost', '0', true),
    set_config('max_parallel_workers_per_gather', LEAST(
        current_setting('max_parallel_workers_per_gather')::int,
        GREATEST(1, current_setting('max_parallel_workers')::int / 4)
    )::text, true),
    set_config('work_mem', CASE
        WHEN pg_size_bytes(current_setting('work_mem')) < pg_size_bytes('64MB') THEN '64MB'
        ELSE current_setting('work_mem')
    END, true)
"""

# Reset enable_indexscan and hash_mem_multiplier back to session defaults so a
# prior bucketed scan in the same transaction cannot carry its overrides into
# a later statement.
_WIDE_SCAN_PLANNER_SQL = text(f"""
    SELECT {_BASE_SETTINGS},
           set_config('enable_indexscan', NULL, true),
           set_config('hash_mem_multiplier', NULL, true)
""")

# Postgres has no expression statistics on time_bucket('15 minutes', timestamp)
# and estimates millions of distinct buckets instead of ~17k max over 180d.
# That overestimate causes it to reject Parallel HashAggregate in favor of a
# serial MergeAppend over Index Scan Backward on uncompressed chunks. Raising
# hash_mem_multiplier (capped at 512MB per hash node per worker so it does not
# stack unboundedly on an operator-tuned work_mem) and disabling plain Index
# Scan restores Parallel HashAggregate while Bitmap Index Scan stays enabled
# for selective filters. Only use on queries whose GROUP BY keys have bounded
# cardinality, and call reset_bucketed_scan_overrides() in a finally block so
# enable_indexscan='off' cannot affect a later statement in the transaction.
_BUCKETED_SCAN_PLANNER_SQL = text(f"""
    SELECT {_BASE_SETTINGS},
           set_config('enable_indexscan', 'off', true),
           set_config('hash_mem_multiplier', GREATEST(
               current_setting('hash_mem_multiplier')::float,
               LEAST(
                   8.0,
                   pg_size_bytes('512MB')::float / GREATEST(
                       pg_size_bytes(current_setting('work_mem')),
                       pg_size_bytes('64MB')
                   )
               )
           )::text, true)
""")

_RESET_BUCKETED_OVERRIDES_SQL = text("""
    SELECT set_config('enable_indexscan', NULL, true),
           set_config('hash_mem_multiplier', NULL, true)
""")


async def plan_for_wide_scan(
    session: AsyncSession | async_scoped_session[AsyncSession],
    *,
    mode: ScanMode = "default",
) -> None:
    """Configure the current transaction so the next wide scan runs in parallel.

    Args:
        session: Active SQLAlchemy async session.
        mode: Planner preset. ``"default"`` enables parallel workers, raises
            ``work_mem`` to at least 64MB, and resets ``enable_indexscan`` and
            ``hash_mem_multiplier`` to their session defaults. ``"bucketed"``
            is for bounded ``time_bucket()`` group-by scans where Postgres
            otherwise chooses a serial MergeAppend over Index Scan Backward;
            callers must pair it with ``reset_bucketed_scan_overrides``.
    """
    stmt = _BUCKETED_SCAN_PLANNER_SQL if mode == "bucketed" else _WIDE_SCAN_PLANNER_SQL
    await session.execute(stmt)


async def reset_bucketed_scan_overrides(session: AsyncSession) -> None:
    """Restore ``enable_indexscan`` and ``hash_mem_multiplier`` to session defaults."""
    await session.execute(_RESET_BUCKETED_OVERRIDES_SQL)

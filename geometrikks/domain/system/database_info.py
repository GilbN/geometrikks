"""Versions, sizes and table stats read from the database catalog for About and the Status page."""

from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from geometrikks.domain.system.schemas import DatabaseVersionsView, HypertableStatsView
from geometrikks.server.logging import get_logger
from geometrikks.server.schema_wait import bundled_head_revision, bundled_revision_doc

logger = get_logger(__name__)


async def database_versions(engine: AsyncEngine) -> DatabaseVersionsView:
    """Server, extension and migration versions; nulls when the DB is unreachable."""
    head = bundled_head_revision()
    try:
        async with engine.connect() as conn:
            pg = (await conn.execute(text("SHOW server_version"))).scalar_one()
            rows = (
                await conn.execute(
                    text(
                        "SELECT extname, extversion FROM pg_extension "
                        "WHERE extname IN ('timescaledb', 'postgis')"
                    )
                )
            ).all()
            revision = await _migration_revision(conn)
        ext = {name: ver for name, ver in rows}
        return DatabaseVersionsView(
            postgres_version=pg,
            timescaledb_version=ext.get("timescaledb"),
            postgis_version=ext.get("postgis"),
            migration_revision=revision,
            migration_name=bundled_revision_doc(revision) if revision else None,
            migration_head=head,
        )
    except Exception:
        # About must render in DB-degraded mode
        return DatabaseVersionsView(
            postgres_version=None,
            timescaledb_version=None,
            postgis_version=None,
            migration_revision=None,
            migration_name=None,
            migration_head=head,
        )


async def _migration_revision(conn: AsyncConnection) -> str | None:
    """``alembic_versions`` row, or None before the first migration ran."""
    exists = (
        await conn.execute(text("SELECT to_regclass('alembic_versions') IS NOT NULL"))
    ).scalar_one()
    if not exists:
        return None
    return (await conn.execute(text("SELECT version_num FROM alembic_versions"))).scalar_one_or_none()


HYPERTABLE_NAMES = ("geo_events", "access_logs", "access_log_debug", "error_logs")


async def database_stats(engine: AsyncEngine) -> tuple[int | None, list[HypertableStatsView]]:
    """Database size and per-hypertable stats; (None, []) when unreachable.

    Uses TimescaleDB catalog-backed functions (approximate_row_count,
    hypertable_size, hypertable_compression_stats), so this stays fast at
    tens of millions of rows.
    """
    try:
        async with engine.connect() as conn:
            size = (
                await conn.execute(text("SELECT pg_database_size(current_database())"))
            ).scalar_one()
            tables: list[HypertableStatsView] = []
            for name in HYPERTABLE_NAMES:
                try:
                    approx = (
                        await conn.execute(
                            text("SELECT approximate_row_count(CAST(:t AS regclass))"),
                            {"t": name},
                        )
                    ).scalar()
                    total = (
                        await conn.execute(
                            text("SELECT hypertable_size(CAST(:t AS regclass))"),
                            {"t": name},
                        )
                    ).scalar()
                    compression = (
                        await conn.execute(
                            text(
                                "SELECT before_compression_total_bytes, "
                                "after_compression_total_bytes "
                                "FROM hypertable_compression_stats(CAST(:t AS regclass))"
                            ),
                            {"t": name},
                        )
                    ).first()
                    tables.append(
                        HypertableStatsView(
                            name=name,
                            approx_rows=approx,
                            total_bytes=total,
                            before_compression_bytes=compression[0] if compression else None,
                            after_compression_bytes=compression[1] if compression else None,
                        )
                    )
                except Exception:
                    logger.warning("Hypertable stats unavailable for %s", name)
            return size, tables
    except Exception:
        # The Status page must render in DB-degraded mode
        return None, []

"""Helpers for integration tests that change continuous aggregates."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine


async def drop_view(conn: AsyncConnection, view: str) -> None:
    await conn.execute(text(f"DROP MATERIALIZED VIEW IF EXISTS {view} CASCADE"))


async def view_columns(engine: AsyncEngine, view: str) -> set[str]:
    async with engine.connect() as conn:
        rows = await conn.execute(text(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :view"
        ), {"view": view})
        return {row.column_name for row in rows}

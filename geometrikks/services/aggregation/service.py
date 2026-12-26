"""Aggregation service for analytics - simplified for TimescaleDB.

TimescaleDB continuous aggregates handle:
- Real-time aggregation with automatic refresh policies
- HyperLogLog sketches for unique counts
- Retention policies

This service handles tasks that require application logic:
- GeoLocation.last_hit refresh (updates regular table from hypertable data)
"""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import CursorResult, text

from geometrikks.server.logging import get_logger

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = get_logger(__name__)


class AggregationService:
    """Service for analytics operations not handled by TimescaleDB.

    TimescaleDB continuous aggregates automatically handle hourly/daily
    aggregations with HyperLogLog for unique counts. This service provides:
    1. GeoLocation.last_hit refresh (updates regular table)

    Example:
        service = AggregationService(session=session)
        await service.refresh_location_last_hits()
    """

    def __init__(self, session: AsyncSession) -> None:
        """Initialize the aggregation service.

        Args:
            session: SQLAlchemy async session.
        """
        self.session = session

        # Statistics
        self.total_location_refreshes: int = 0
        self.last_refresh_date: date | None = None

    async def refresh_location_last_hits(self) -> int:
        """Update GeoLocation.last_hit from actual GeoEvent timestamps.

        This derives the accurate last_hit timestamp by finding MAX(timestamp)
        from geo_events for each location. Only updates locations where the
        computed max is greater than the current last_hit (or last_hit is NULL).

        Returns:
            Number of locations updated.
        """
        try:
            # Use raw SQL for efficient bulk update with subquery
            stmt = text("""
                UPDATE geo_locations gl
                SET last_hit = subq.max_ts
                FROM (
                    SELECT location_id, MAX(timestamp) as max_ts
                    FROM geo_events
                    GROUP BY location_id
                ) subq
                WHERE gl.id = subq.location_id
                  AND (gl.last_hit IS NULL OR gl.last_hit < subq.max_ts)
            """)
            result = await self.session.execute(stmt)
            # A textual UPDATE always yields a CursorResult; Result[Any] lacks rowcount
            updated = cast("CursorResult[Any]", result).rowcount or 0
            if updated > 0:
                self.total_location_refreshes += updated
                logger.info("Refreshed last_hit for %d locations", updated)
            return updated
        except Exception as exc:
            logger.exception("location_last_hits_refresh_failed", error=str(exc))
            raise

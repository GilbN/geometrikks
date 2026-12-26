"""Per-IP CAGGs gain the ASN columns in place; old-shape views upgrade without a drop."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from structlog.testing import capture_logs

from geometrikks.config.settings import get_settings
from geometrikks.server import timescale
from geometrikks.server.timescale import refresh_caggs_range, setup_timescaledb
from tests.integration.cagg_support import drop_view
from tests.integration.geo_support import insert_location

pytestmark = pytest.mark.anyio

NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
RETENTION_DAYS = get_settings().analytics.raw_retention_days

OLD_SHAPE = {
    "ip_location_hourly_stats": """
        CREATE MATERIALIZED VIEW ip_location_hourly_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 hour', timestamp) AS bucket,
            location_id,
            ip_address,
            COUNT(*) AS event_count
        FROM geo_events
        GROUP BY bucket, location_id, ip_address
        WITH NO DATA
    """,
    "ip_location_daily_stats": """
        CREATE MATERIALIZED VIEW ip_location_daily_stats
        WITH (timescaledb.continuous) AS
        SELECT
            time_bucket('1 day', timestamp) AS bucket,
            location_id,
            ip_address,
            COUNT(*) AS event_count
        FROM geo_events
        GROUP BY bucket, location_id, ip_address
        WITH NO DATA
    """,
}


async def _seed(session_maker) -> int:
    """One location; 1.1.1.1 has three ASN-stamped events, 2.2.2.2 two without.

    Seeded a day back so both the hourly and the daily bucket are complete.
    A refresh only materializes buckets that lie whole inside its window, and
    production never materializes the current day; a seed inside today would
    make the daily case either skip materialization (and pass without testing
    the in-place fill) or, in the last UTC hour of the day, materialize the
    old shape where the forced refresh at now() cannot recount it.
    """
    ts = NOW - timedelta(days=1, hours=3)
    async with session_maker() as session:
        loc = await insert_location(
            session, geohash="asn01", latitude=59.91, longitude=10.75,
            country_code="NO", country_name="Norway", city="Oslo",
        )
        for _ in range(3):
            await session.execute(text(
                "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
                " autonomous_system_number, autonomous_system_organization) "
                "VALUES (:ts, '1.1.1.1', 'web1', :loc, 1221, 'Telstra Pty Ltd')"
            ), {"ts": ts, "loc": loc})
        for _ in range(2):
            await session.execute(text(
                "INSERT INTO geo_events (timestamp, ip_address, server, location_id) "
                "VALUES (:ts, '2.2.2.2', 'web1', :loc)"
            ), {"ts": ts, "loc": loc})
        await session.commit()
    return loc


@pytest.mark.parametrize("view", list(OLD_SHAPE))
async def test_old_shape_view_upgrades_in_place(pg_engine, pg_session_maker, clean_tables, view) -> None:
    """The gate: setup must take the in-place ALTER path (cagg_column_added
    logged, never cagg_views_recreated), and the forced refresh must fill
    asn/asn_hits for buckets inside retention."""
    loc = await _seed(pg_session_maker)
    async with pg_engine.begin() as conn:
        await drop_view(conn, view)
        await conn.execute(text(OLD_SHAPE[view]))
    # From midnight three days back: before 03:00 UTC the seed sits on the
    # day before yesterday, and a refresh only materializes whole buckets.
    assert not await refresh_caggs_range(
        pg_engine, start=(NOW - timedelta(days=3)).replace(hour=0), end=NOW, caggs=[view],
    )
    async with pg_engine.begin() as conn:
        needs = await timescale._cagg_columns_need_upgrade(conn, raw_retention_days=RETENTION_DAYS)
    assert view in needs

    with capture_logs() as logs:
        await setup_timescaledb(pg_engine, get_settings().analytics)

    events = [(entry["event"], entry.get("view"), entry.get("views")) for entry in logs]
    assert ("cagg_views_recreated", None, [view]) not in events, "in-place ALTER was rejected; setup fell back to drop and recreate"
    assert ("cagg_column_added", view, None) in events

    async with pg_engine.connect() as conn:
        rows = (await conn.execute(text(
            f"SELECT host(ip_address) AS ip, event_count, asn, as_org, asn_hits "
            f"FROM {view} WHERE location_id = :loc ORDER BY ip"
        ), {"loc": loc})).all()
        needs_after = await timescale._cagg_columns_need_upgrade(conn, raw_retention_days=RETENTION_DAYS)

    assert [(r.ip, r.event_count, r.asn, r.as_org, r.asn_hits) for r in rows] == [
        ("1.1.1.1", 3, 1221, "Telstra Pty Ltd", 3),
        ("2.2.2.2", 2, None, None, 0),
    ]
    assert view not in needs_after

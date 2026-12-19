"""Window pagination and DTO responses against real TimescaleDB."""
from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta

import pytest
from litestar import Litestar
from litestar.di import Provide
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from geometrikks.domain.logs import sorting
from geometrikks.domain.logs.controllers.access_logs import AccessLogController
from geometrikks.server.dependencies import create_settings_provider
from geometrikks.server.exceptions import EXCEPTION_HANDLERS
from geometrikks.server.routes import create_api_v1_router
from tests.integration.test_drop_snapshot_pg import build_settings

pytestmark = pytest.mark.anyio


@pytest.fixture
async def access_logs_client(
    migrated_database_url: str,
    clean_tables: None,
) -> AsyncGenerator[AsyncTestClient[Litestar]]:
    engine = create_async_engine(migrated_database_url, poolclass=NullPool)
    session_maker = async_sessionmaker(engine, expire_on_commit=False)

    async def provide_session() -> AsyncGenerator[AsyncSession]:
        async with session_maker() as session:
            yield session

    app = Litestar(
        route_handlers=[create_api_v1_router([AccessLogController])],
        dependencies={
            "db_session": Provide(provide_session),
            "db_engine": Provide(lambda: engine, sync_to_thread=False),
            "settings": create_settings_provider(build_settings(migrated_database_url)),
        },
        exception_handlers=EXCEPTION_HANDLERS,
        # Match the SQLAlchemy plugin namespace used by generated service providers.
        signature_namespace={"AsyncSession": AsyncSession},
    )
    try:
        async with AsyncTestClient(app=app) as client:
            yield client
    finally:
        await engine.dispose()


async def _allocate_ids(session: AsyncSession, count: int) -> list[int]:
    rows = await session.execute(
        text(
            "SELECT nextval(pg_get_serial_sequence('access_logs', 'id')) "
            "FROM generate_series(1, :count)"
        ),
        {"count": count},
    )
    return sorted(rows.scalars().all())


async def test_window_bounds_can_be_reused_across_pages_and_polls(
    access_logs_client: AsyncTestClient[Litestar],
    pg_session_maker,
) -> None:
    now = datetime.now(UTC)
    async with pg_session_maker() as session:
        ids = []
        for minutes in (11, 9, 8, 8, -1):
            result = await session.execute(
                text(
                    "INSERT INTO access_logs (timestamp, ip_address, status_code, bytes_sent) "
                    "VALUES (:at, '192.0.2.1', 200, 10) RETURNING id"
                ),
                {"at": now - timedelta(minutes=minutes)},
            )
            ids.append(result.scalar_one())
        await session.commit()

    options = {"pageSize": 2, "orderBy": "id", "sortOrder": "asc"}
    first = await access_logs_client.get("/api/v1/access-logs", params={**options, "window": "10m"})
    assert first.status_code == 200, first.text
    assert first.headers["Cache-Control"] == "no-store"
    start, end = first.headers["X-Range-Start"], first.headers["X-Range-End"]
    assert datetime.fromisoformat(end) - datetime.fromisoformat(start) == timedelta(minutes=10)
    assert first.json()["total"] == 3
    assert [item["id"] for item in first.json()["items"]] == ids[1:3]
    assert first.json()["items"][0]["bytesSent"] == 10
    assert "bytes_sent" not in first.json()["items"][0]

    async with pg_session_maker() as session:
        result = await session.execute(
            text(
                "INSERT INTO access_logs (timestamp, ip_address, status_code, bytes_sent) "
                "VALUES (:at, '192.0.2.2', 200, 20) RETURNING id"
            ),
            {"at": datetime.fromisoformat(end) + timedelta(microseconds=1)},
        )
        new_id = result.scalar_one()
        await session.commit()

    second = await access_logs_client.get(
        "/api/v1/access-logs",
        params={**options, "currentPage": 2, "fromTimestamp": start, "toTimestamp": end},
    )
    assert second.status_code == 200
    assert second.json()["total"] == 3
    assert [item["id"] for item in second.json()["items"]] == [ids[3]]
    assert second.headers["X-Range-Start"] == start and second.headers["X-Range-End"] == end

    repeated = await access_logs_client.get(
        "/api/v1/access-logs",
        params={"window": "10m", "pageSize": 1000, "orderBy": "id", "sortOrder": "asc"},
    )
    assert repeated.status_code == 200
    previous_ids = set(ids[1:4])
    assert {item["id"] for item in repeated.json()["items"]} - previous_ids == {new_id}


@pytest.mark.parametrize("order_by", ["timestamp", "status_code"])
@pytest.mark.parametrize("sort_order", ["asc", "desc"])
async def test_list_pages_tied_rows_once_by_id(
    access_logs_client: AsyncTestClient[Litestar],
    pg_session_maker,
    monkeypatch: pytest.MonkeyPatch,
    order_by: str,
    sort_order: str,
) -> None:
    monkeypatch.setattr(sorting, "MIN_SKIPPED_ROWS_SAVED", 1)
    ts = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=5)
    async with pg_session_maker() as session:
        ids = await _allocate_ids(session, 7)
        # Fixed out-of-order inserts so heap order matches neither asc nor desc.
        for index in (3, 0, 6, 2, 5, 1, 4):
            await session.execute(
                text(
                    "INSERT INTO access_logs (id, timestamp, ip_address, status_code, bytes_sent) "
                    "VALUES (:id, :ts, '192.0.2.1', 200, 10)"
                ),
                {"id": ids[index], "ts": ts},
            )
        await session.commit()

    paged_ids: list[int] = []
    for page in (1, 2, 3):
        resp = await access_logs_client.get(
            "/api/v1/access-logs",
            params={"orderBy": order_by, "sortOrder": sort_order, "pageSize": 3, "currentPage": page},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert (body["total"], body["limit"], body["offset"]) == (7, 3, 3 * (page - 1))
        paged_ids.extend(item["id"] for item in body["items"])

    assert len(paged_ids) == len(set(paged_ids)) == 7
    assert paged_ids == sorted(ids, reverse=sort_order == "desc")


@pytest.mark.parametrize("sort_order", ["asc", "desc"])
async def test_list_pages_timing_nulls_last_with_id_tiebreak(
    access_logs_client: AsyncTestClient[Litestar],
    pg_session_maker,
    sort_order: str,
) -> None:
    ts = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=5)
    async with pg_session_maker() as session:
        ids = await _allocate_ids(session, 7)
        # Out-of-order inserts inside both the 0.5 and NULL tie groups.
        rows = [
            (ids[2], 0.5),
            (ids[5], None),
            (ids[0], 0.1),
            (ids[1], 0.5),
            (ids[4], None),
            (ids[3], 0.5),
            (ids[6], None),
        ]
        for row_id, request_time in rows:
            await session.execute(
                text(
                    "INSERT INTO access_logs (id, timestamp, ip_address, status_code, bytes_sent, request_time) "
                    "VALUES (:id, :ts, '192.0.2.1', 200, 10, :request_time)"
                ),
                {"id": row_id, "ts": ts, "request_time": request_time},
            )
        await session.commit()

    paged_ids: list[int] = []
    for page in (1, 2, 3, 4):
        resp = await access_logs_client.get(
            "/api/v1/access-logs",
            params={"orderBy": "request_time", "sortOrder": sort_order, "pageSize": 2, "currentPage": page},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 7
        paged_ids.extend(item["id"] for item in body["items"])

    tied_half = [ids[1], ids[2], ids[3]]
    tied_null = [ids[4], ids[5], ids[6]]
    if sort_order == "asc":
        expected = [ids[0], *tied_half, *tied_null]
    else:
        expected = [*reversed(tied_half), ids[0], *reversed(tied_null)]

    assert paged_ids == expected

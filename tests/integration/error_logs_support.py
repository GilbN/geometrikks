"""Helpers for the error logs API integration tests."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from litestar.testing import AsyncTestClient
from sqlalchemy.ext.asyncio import async_sessionmaker

from geometrikks.domain.error_logs.services import ErrorLogService
from geometrikks.services.ingestion.error_service import ErrorLogIngestionService
from geometrikks.services.logparser.error_lines import ErrorLine

NOW = datetime.now(UTC).replace(microsecond=0)


def ago(**delta: float) -> datetime:
    return NOW - timedelta(**delta)


async def get_json(client: AsyncTestClient, path: str, params: dict | None = None) -> dict:
    response = await client.get(f"/api/v1/error-logs{path}", params=params or {})
    assert response.status_code == 200, response.text
    return response.json()


async def mute(client: AsyncTestClient, network: str) -> None:
    assert (await client.post("/api/v1/muted-ips/", json={"network": network})).status_code == 201


async def commit_on_another_connection(service: ErrorLogService, error_line: ErrorLine) -> None:
    """Writes a line through the app's own engine, which lives on the app's event loop."""
    session_maker = async_sessionmaker(service.repository.session.bind, expire_on_commit=False)
    await ErrorLogIngestionService([], session_maker, "does-not-exist.mmdb").flush_lines([error_line])

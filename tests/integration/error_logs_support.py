"""Helpers for the error logs API integration tests."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from litestar.testing import AsyncTestClient

NOW = datetime.now(UTC).replace(microsecond=0)


def ago(**delta: float) -> datetime:
    return NOW - timedelta(**delta)


async def get_json(client: AsyncTestClient, path: str, params: dict | None = None) -> dict:
    response = await client.get(f"/api/v1/error-logs{path}", params=params or {})
    assert response.status_code == 200, response.text
    return response.json()


async def mute(client: AsyncTestClient, network: str) -> None:
    assert (await client.post("/api/v1/muted-ips/", json={"network": network})).status_code == 201

"""AsyncPg channels round trip against the real integration database."""
from __future__ import annotations

import asyncio

import pytest
from litestar.channels import ChannelsPlugin
from msgspec import json as msgspec_json

from geometrikks.domain.realtime.events import LIVE_EVENTS_CHANNEL
from geometrikks.server.plugins import DegradedTolerantAsyncPgBackend

pytestmark = pytest.mark.anyio


async def test_two_writers_one_subscriber(it_asyncpg_dsn) -> None:
    """The subscriber receives its own notifications and those of another writer."""
    writer_a = ChannelsPlugin(
        backend=DegradedTolerantAsyncPgBackend(dsn=it_asyncpg_dsn),
        channels=[LIVE_EVENTS_CHANNEL],
    )
    writer_b = ChannelsPlugin(
        backend=DegradedTolerantAsyncPgBackend(dsn=it_asyncpg_dsn),
        channels=[LIVE_EVENTS_CHANNEL],
    )
    async with writer_a, writer_b:
        async with writer_a.start_subscription(LIVE_EVENTS_CHANNEL) as subscriber:
            writer_a.publish({"type": "geo_event", "data": {"server": "vps-1"}}, LIVE_EVENTS_CHANNEL)
            writer_b.publish({"type": "geo_event", "data": {"server": "vps-2"}}, LIVE_EVENTS_CHANNEL)

            async def _collect_both() -> set[str]:
                seen: set[str] = set()
                async for raw in subscriber.iter_events():
                    seen.add(msgspec_json.decode(raw)["data"]["server"])
                    if seen == {"vps-1", "vps-2"}:
                        return seen
                return seen

            seen = await asyncio.wait_for(_collect_both(), timeout=10)
    assert seen == {"vps-1", "vps-2"}

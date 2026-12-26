"""proxy_scan_job excludes the servers this instance tails itself."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

import pytest

from geometrikks.server import runtime, scheduler

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize(("server", "expected"), [("web-01", "web-01"), ("", "edge")])
async def test_proxy_scan_job_excludes_the_source_servers(monkeypatch, server, expected) -> None:
    from geometrikks.domain.system import proxy_scan

    service = SimpleNamespace(
        server="edge",
        server_for=lambda log_input: log_input.source.server or "edge",
        inputs=[
            SimpleNamespace(source=SimpleNamespace(server=server)),
            SimpleNamespace(source=SimpleNamespace(server="web-02")),
        ],
    )
    monkeypatch.setattr(runtime, "get_ingestion_service", lambda app: service)
    seen: dict[str, Any] = {}

    async def fake_scan(session_factory, exclude):
        seen["exclude"] = exclude

    monkeypatch.setattr(proxy_scan, "run_proxy_scan", fake_scan)

    await scheduler.proxy_scan_job(cast(Any, None), cast(Any, SimpleNamespace()))

    assert seen["exclude"] == {expected, "web-02"}

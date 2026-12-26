"""Page size caps and sort field checks on the paged list endpoints."""
from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Iterator
from logging.handlers import QueueHandler
from typing import Any
from unittest.mock import patch

import pytest
import structlog
from advanced_alchemy.filters import FilterTypes, LimitOffset, OrderBy, SearchFilter
from litestar import Litestar, get
from litestar.di import NamedDependency
from litestar.params import SkipValidation
from litestar.testing import AsyncTestClient
from sqlalchemy.orm import class_mapper

from geometrikks.config.settings import DatabaseSettings, Settings
from geometrikks.domain.geo.controllers.events import GEO_EVENT_SORT_FIELDS
from geometrikks.domain.geo.models import GeoEvent
from geometrikks.domain.geo.services import GeoEventService
from geometrikks.domain.instances.heartbeat import HeartbeatWriter
from geometrikks.domain.logs.controllers.access_logs import ACCESS_LOG_SORT_FIELDS
from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.logs.services import AccessLogService
from geometrikks.lib.pagination import (
    MAX_LOG_PAGE_SIZE,
    MAX_PAGE_SIZE,
    limit_offset_provider,
    order_by_provider,
)
from geometrikks.server.core import create_app
from geometrikks.server.exceptions import EXCEPTION_HANDLERS

pytestmark = pytest.mark.anyio


def _helper_app() -> Litestar:
    @get(
        "/rows",
        dependencies={
            "limit_offset": limit_offset_provider(default_size=20, max_size=30),
            "order_by": order_by_provider(fields=("timestamp", "status_code"), default="timestamp"),
        },
    )
    async def rows(
        limit_offset: NamedDependency[SkipValidation[LimitOffset]],
        order_by: NamedDependency[SkipValidation[OrderBy]],
    ) -> dict[str, Any]:
        return {
            "limit": limit_offset.limit,
            "offset": limit_offset.offset,
            "field": order_by.field_name,
            "order": order_by.sort_order,
        }

    return Litestar(route_handlers=[rows], exception_handlers=EXCEPTION_HANDLERS, logging_config=None)


async def test_helper_defaults_to_the_first_page_and_the_default_sort():
    async with AsyncTestClient(app=_helper_app()) as client:
        resp = await client.get("/rows")
    assert resp.json() == {"limit": 20, "offset": 0, "field": "timestamp", "order": "desc"}


async def test_helper_takes_the_largest_page_and_an_allowed_field():
    async with AsyncTestClient(app=_helper_app()) as client:
        resp = await client.get(
            "/rows", params={"pageSize": 30, "currentPage": 3, "orderBy": "status_code", "sortOrder": "asc"}
        )
    assert resp.json() == {"limit": 30, "offset": 60, "field": "status_code", "order": "asc"}


async def test_helper_rejects_a_page_over_the_cap():
    async with AsyncTestClient(app=_helper_app()) as client:
        resp = await client.get("/rows", params={"pageSize": 31})
    assert resp.status_code == 400
    assert resp.json()["status_code"] == 400


async def test_helper_rejects_an_unknown_sort_order():
    async with AsyncTestClient(app=_helper_app()) as client:
        resp = await client.get("/rows", params={"sortOrder": "up"})
    assert resp.status_code == 400
    assert resp.json()["status_code"] == 400


async def test_helper_rejects_an_unknown_sort_field():
    async with AsyncTestClient(app=_helper_app()) as client:
        resp = await client.get("/rows", params={"orderBy": "nope"})
    assert resp.status_code == 400
    assert resp.json() == {"status_code": 400, "detail": "Cannot sort by 'nope'", "code": "invalid_request"}


@pytest.fixture(scope="module")
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture(scope="module")
def list_app() -> Iterator[tuple[Litestar, dict[str, Any]]]:
    previous_config = structlog.get_config()
    app = create_app(
        settings=Settings(auth_disabled=True, database=DatabaseSettings(host="127.0.0.1", port=59999))
    )
    handlers = [handler for handler in logging.getLogger().handlers if isinstance(handler, QueueHandler)]
    yield app, structlog.get_config()
    # Flush request logs before pytest closes its capture stream.
    for handler in handlers:
        if handler.listener is not None:
            logging.getLogger().removeHandler(handler)
            logging.getLogger("litestar").removeHandler(handler)
            handler.listener.stop()
    structlog.configure(**previous_config)


@pytest.fixture(scope="module")
async def running_client(list_app) -> AsyncIterator[AsyncTestClient[Litestar]]:
    # These GETs use no sessions. The module starts before the per-test heartbeat patch.
    app, log_config = list_app
    structlog.configure(**log_config)
    with patch.object(HeartbeatWriter, "start"), patch.object(HeartbeatWriter, "beat", return_value=True):
        async with AsyncTestClient(app=app) as list_client:
            yield list_client
            # The last test resets structlog before the app shuts down.
            structlog.configure(**log_config)


@pytest.fixture
def client(list_app, running_client: AsyncTestClient[Litestar]) -> AsyncTestClient[Litestar]:
    # reset_structlog restores the default traceback renderer after each test.
    _, log_config = list_app
    structlog.configure(**log_config)
    return running_client


@pytest.mark.parametrize("path", ["/api/v1/geo-events/", "/api/v1/access-logs/"])
@pytest.mark.parametrize("field", ["nope", "location", "__table__"])
async def test_unknown_sort_field_is_a_400(client: AsyncTestClient, path: str, field: str):
    resp = await client.get(path, params={"orderBy": field})
    assert resp.status_code == 400
    assert resp.json() == {"status_code": 400, "detail": f"Cannot sort by {field!r}", "code": "invalid_request"}


@pytest.fixture
def captured_filters(monkeypatch: pytest.MonkeyPatch) -> list[FilterTypes]:
    captured: list[FilterTypes] = []

    async def capture_page(_service: object, *filters: FilterTypes, **_kwargs: object) -> tuple[list, int]:
        captured.extend(filters)
        return [], 0

    monkeypatch.setattr(AccessLogService, "get_page", capture_page)
    monkeypatch.setattr(GeoEventService, "get_many_and_count", capture_page)
    return captured


async def test_access_logs_pass_the_page_sort_and_search_to_the_service(
    client: AsyncTestClient, captured_filters: list[FilterTypes],
):
    resp = await client.get(
        "/api/v1/access-logs/",
        params={
            "currentPage": 3,
            "pageSize": MAX_LOG_PAGE_SIZE,
            "orderBy": "request_time",
            "sortOrder": "asc",
            "searchString": "hello",
        },
    )
    assert resp.status_code == 200
    assert LimitOffset(MAX_LOG_PAGE_SIZE, 2 * MAX_LOG_PAGE_SIZE) in captured_filters
    assert [f for f in captured_filters if isinstance(f, OrderBy)] == [
        OrderBy("request_time", "asc", nulls="last"),
        OrderBy("id", "asc"),
    ]
    assert any(isinstance(f, SearchFilter) and f.value == "hello" for f in captured_filters)


async def test_access_logs_default_sort_adds_id_tiebreak(client: AsyncTestClient, captured_filters: list[FilterTypes]):
    resp = await client.get("/api/v1/access-logs/")
    assert resp.status_code == 200
    assert [f for f in captured_filters if isinstance(f, OrderBy)] == [
        OrderBy("timestamp", "desc"),
        OrderBy("id", "desc"),
    ]


async def test_access_logs_id_sort_does_not_duplicate_tiebreak(
    client: AsyncTestClient, captured_filters: list[FilterTypes],
):
    resp = await client.get("/api/v1/access-logs/", params={"orderBy": "id", "sortOrder": "asc"})
    assert resp.status_code == 200
    assert [f for f in captured_filters if isinstance(f, OrderBy)] == [OrderBy("id", "asc")]


async def test_access_log_range_headers_are_optional_and_request_local(client: AsyncTestClient, captured_filters):
    import asyncio

    bounds = [
        {"fromTimestamp": "2026-11-01T00:00:00+00:00", "toTimestamp": "2026-11-02T00:00:00+00:00"},
        {"fromTimestamp": "2026-10-01T02:00:00+02:00", "toTimestamp": "2026-10-02T02:00:00+02:00"},
    ]
    responses = await asyncio.gather(*[client.get("/api/v1/access-logs", params=value) for value in bounds])
    unbounded = await client.get("/api/v1/access-logs")
    start_only = await client.get("/api/v1/access-logs", params={"fromTimestamp": bounds[0]["fromTimestamp"]})
    for response, expected in zip(responses, bounds, strict=True):
        assert response.status_code == 200
        assert response.headers["X-Range-Start"] == expected["fromTimestamp"].replace("+00:00", "Z")
        assert response.headers["X-Range-End"] == expected["toTimestamp"].replace("+00:00", "Z")
    assert "X-Range-Start" not in unbounded.headers and "X-Range-End" not in unbounded.headers
    assert start_only.headers["X-Range-Start"] == bounds[0]["fromTimestamp"].replace("+00:00", "Z")
    assert "X-Range-End" not in start_only.headers


async def test_resolved_utc_headers_can_be_used_directly_in_a_query_string(client: AsyncTestClient, captured_filters):
    first = await client.get("/api/v1/access-logs", params={"window": "10m"})
    start, end = first.headers["X-Range-Start"], first.headers["X-Range-End"]
    assert start.endswith("Z") and end.endswith("Z")
    second = await client.get(f"/api/v1/access-logs?fromTimestamp={start}&toTimestamp={end}")
    assert second.status_code == 200
    assert second.headers["X-Range-Start"] == start and second.headers["X-Range-End"] == end


async def test_access_log_window_conflicts_return_a_coded_400(client: AsyncTestClient, captured_filters):
    response = await client.get("/api/v1/access-logs", params={
        "window": "10m", "fromTimestamp": "2026-11-01T00:00:00Z",
    })
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_range"
    assert "X-Range-Start" not in response.headers


async def test_geo_events_default_to_50_rows_newest_first(client: AsyncTestClient, captured_filters: list[FilterTypes]):
    resp = await client.get("/api/v1/geo-events/")
    assert resp.status_code == 200
    assert LimitOffset(50, 0) in captured_filters
    assert OrderBy("timestamp", "desc") in captured_filters


@pytest.mark.parametrize(
    ("path", "cap"),
    [
        ("/api/v1/geo-events/", MAX_PAGE_SIZE),
        ("/api/v1/geo-locations/", MAX_PAGE_SIZE),
        ("/api/v1/access-logs/", MAX_LOG_PAGE_SIZE),
        ("/api/v1/access-log-debug/", MAX_LOG_PAGE_SIZE),
    ],
)
async def test_page_over_the_cap_is_a_400(client: AsyncTestClient, path: str, cap: int):
    resp = await client.get(path, params={"pageSize": cap + 1})
    assert resp.status_code == 400
    assert resp.json()["status_code"] == 400


@pytest.fixture(scope="module")
def list_parameters(list_app) -> dict[str, dict[str, dict[str, Any]]]:
    app, _ = list_app
    document = app.openapi_schema.to_schema()
    return {
        path: {parameter["name"]: parameter for parameter in document["paths"][path]["get"]["parameters"]}
        for path in (
            "/api/v1/geo-events",
            "/api/v1/geo-locations",
            "/api/v1/access-logs",
            "/api/v1/access-log-debug",
            "/api/v1/crowdsec/decisions",
        )
    }


@pytest.mark.parametrize(
    ("path", "cap", "default"),
    [
        ("/api/v1/geo-events", MAX_PAGE_SIZE, 50),
        ("/api/v1/geo-locations", MAX_PAGE_SIZE, 10),
        ("/api/v1/crowdsec/decisions", MAX_PAGE_SIZE, 10),
        ("/api/v1/access-logs", MAX_LOG_PAGE_SIZE, 50),
        ("/api/v1/access-log-debug", MAX_LOG_PAGE_SIZE, 50),
    ],
)
def test_page_size_cap_and_default_are_in_the_schema(
    list_parameters: dict[str, dict[str, dict[str, Any]]], path: str, cap: int, default: int
):
    page_size = list_parameters[path]["pageSize"]
    assert page_size["schema"]["maximum"] == cap
    assert page_size["schema"]["default"] == default
    assert f"from 1 to {cap}. Defaults to {default}." in page_size["description"]


@pytest.mark.parametrize(
    ("path", "fields"),
    [("/api/v1/geo-events", GEO_EVENT_SORT_FIELDS), ("/api/v1/access-logs", ACCESS_LOG_SORT_FIELDS)],
)
def test_order_by_lists_every_allowed_field(
    list_parameters: dict[str, dict[str, dict[str, Any]]], path: str, fields: tuple[str, ...]
):
    description = list_parameters[path]["orderBy"]["description"]
    assert all(f"`{field}`" in description for field in fields)


@pytest.mark.parametrize(
    ("model", "fields"), [(GeoEvent, GEO_EVENT_SORT_FIELDS), (AccessLog, ACCESS_LOG_SORT_FIELDS)]
)
def test_every_model_column_is_sortable(model: type, fields: tuple[str, ...]):
    assert set(fields) == {column.key for column in class_mapper(model).column_attrs}

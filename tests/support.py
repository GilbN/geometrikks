"""Shared helpers for hand-built test apps."""
from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import fields
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from litestar.di import Provide

from geometrikks.config.settings import get_settings
from geometrikks.services.logparser.error_formats import parse_error_line
from geometrikks.services.logparser.error_lines import ErrorFields, ErrorLine
from geometrikks.services.logparser.error_signature import error_signature, problem_key

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Callable


def ambient_settings_dependency() -> dict[str, Provide]:
    """App-level ``settings`` dependency for hand-built test apps.

    Resolves ``get_settings()`` per request so tests that monkeypatch env
    vars (with the autouse cache-clear fixture) keep seeing fresh values,
    exactly as handlers did when they called ``get_settings()`` inline.
    Full-app tests should prefer ``create_app(settings=...)`` instead.
    """
    return {"settings": Provide(get_settings, sync_to_thread=False)}


@asynccontextmanager
async def enter_lifespan(app) -> AsyncGenerator[None]:
    """Enter every lifecycle manager in order and exit in reverse.

    Mirrors how Litestar runs ``LIFESPAN`` on its ``AsyncExitStack``, for
    lifecycle tests that drive a bare stand-in app instead of a real
    Litestar instance.
    """
    from geometrikks.server import lifecycle

    async with AsyncExitStack() as stack:
        for manager in lifecycle.LIFESPAN:
            await stack.enter_async_context(manager(app))
        yield


_ERROR_FIELD_NAMES = frozenset(field.name for field in fields(ErrorFields))


def make_error_line(**overrides: Any) -> ErrorLine:
    """A parsed nginx error line from a documentation address, an hour old.

    Any ErrorLine attribute or ErrorFields field (client_ip, host, ...) can be
    overridden. A new message gets its own signature and a new level or
    signature its own problem key, unless those are overridden too.
    raw_line stays the base line's when timestamp, client_ip or message change.
    """
    logged_at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    raw = (
        f"{logged_at:%Y/%m/%d %H:%M:%S} [error] 31#31: *1052 connect() failed "
        "(111: Connection refused) while connecting to upstream, client: 192.0.2.10, "
        'server: example.com, request: "GET /api/health HTTP/1.1", '
        'upstream: "http://127.0.0.1:8051/api/health", host: "example.com"'
    )
    error_line = parse_error_line(raw, ZoneInfo("UTC"))
    assert error_line is not None
    error_line.server = "localhost"
    for name, value in overrides.items():
        if name in _ERROR_FIELD_NAMES:
            setattr(error_line.fields, name, value)
        else:
            setattr(error_line, name, value)
    if "message" in overrides and "signature" not in overrides:
        error_line.signature = error_signature(error_line.message)
    if "problem_key" not in overrides and overrides.keys() & {"message", "signature", "level", "log_format"}:
        error_line.problem_key = problem_key(
            error_line.log_format, error_line.level, error_line.signature
        )
    return error_line


async def wait_until(predicate: Callable[[], object], timeout: float = 10.0) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        assert loop.time() < deadline, "condition not met in time"
        await asyncio.sleep(0.005)


def fake_city() -> SimpleNamespace:
    return SimpleNamespace(
        country=SimpleNamespace(iso_code="AU", name="Australia"),
        city=SimpleNamespace(name=None),
        location=SimpleNamespace(latitude=-33.5, longitude=143.2, accuracy_radius=50, time_zone="Australia/Sydney"),
        subdivisions=SimpleNamespace(most_specific=SimpleNamespace(name=None, iso_code=None)),
        postal=SimpleNamespace(code=None),
    )

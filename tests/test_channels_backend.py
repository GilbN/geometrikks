"""Channels backend must degrade, not crash, when Postgres is unreachable."""
from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from unittest.mock import ANY, AsyncMock

import pytest

from geometrikks.server.plugins import DegradedTolerantAsyncPgBackend

pytestmark = pytest.mark.anyio


async def test_startup_failure_degrades_instead_of_raising() -> None:
    backend = DegradedTolerantAsyncPgBackend(
        dsn="postgresql://nobody:wrong@127.0.0.1:1/void"
    )
    await backend.on_startup()  # must not raise
    assert backend.degraded is True


async def test_degraded_backend_is_inert() -> None:
    backend = DegradedTolerantAsyncPgBackend(
        dsn="postgresql://nobody:wrong@127.0.0.1:1/void"
    )
    await backend.on_startup()
    await backend.publish(b"{}", ["live_events"])  # no-op, must not raise
    await backend.subscribe(["live_events"])
    await backend.unsubscribe(["live_events"])

    async def first_event():
        async for _ in backend.stream_events():
            return True
        return False

    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(first_event(), timeout=0.2)
    await backend.on_shutdown()  # no-op, must not raise


async def test_publish_survives_transient_failure_when_not_degraded() -> None:
    failing_connect = AsyncMock(side_effect=OSError("connection refused"))

    backend = DegradedTolerantAsyncPgBackend(make_connection=failing_connect)

    await backend.publish(b"{}", ["live_events"])  # must not raise

    failing_connect.assert_awaited_once()
    assert backend.degraded is False


class FakeConnection:
    """asyncpg fires termination listeners even on a graceful close."""

    def __init__(self) -> None:
        self._listeners: set = set()
        self._listened_channels: set = set()
        self.close_called = False

    def add_termination_listener(self, callback) -> None:
        self._listeners.add(callback)

    def remove_termination_listener(self, callback) -> None:
        self._listeners.discard(callback)

    async def add_listener(self, channel, callback) -> None:
        self._listened_channels.add(channel)

    async def remove_listener(self, channel, callback) -> None:
        self._listened_channels.discard(channel)

    def _call_termination_listeners(self) -> None:
        for cb in list(self._listeners):
            cb(self)

    def is_closed(self) -> bool:
        return self.close_called

    async def close(self) -> None:
        self.close_called = True
        self._call_termination_listeners()
        self._listeners.clear()


async def test_unexpected_termination_still_logs_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake_conn = FakeConnection()

    backend = DegradedTolerantAsyncPgBackend(make_connection=AsyncMock(return_value=fake_conn))
    await backend.on_startup()

    with caplog.at_level("ERROR"):
        await fake_conn.close()  # simulates asyncpg firing listeners on drop

    assert any("listener connection lost" in r.getMessage() for r in caplog.records)


async def test_graceful_shutdown_does_not_log_false_listener_lost(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake_conn = FakeConnection()

    backend = DegradedTolerantAsyncPgBackend(make_connection=AsyncMock(return_value=fake_conn))
    await backend.on_startup()
    assert backend._on_listener_terminated in fake_conn._listeners

    with caplog.at_level("ERROR"):
        await backend.on_shutdown()

    assert fake_conn.close_called is True
    assert backend._reconnect_task is None
    assert not any("listener connection lost" in r.getMessage() for r in caplog.records)


class FakePublishConnection:
    def __init__(self, *, fail: bool = False):
        self.closed = False
        self.execute = AsyncMock(side_effect=OSError("connection lost") if fail else None)

    async def close(self) -> None:
        self.closed = True

    def is_closed(self) -> bool:
        return self.closed


async def test_on_shutdown_closes_publish_connection() -> None:
    pub_conn = FakePublishConnection()
    connect = AsyncMock(side_effect=[FakeConnection(), pub_conn])
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.publish(b"{}", ["live_events"])  # populates self._pub_conn
    assert backend._pub_conn is pub_conn

    await backend.on_shutdown()

    assert pub_conn.closed is True
    assert backend._pub_conn is None


async def test_publish_reuses_one_connection() -> None:
    conn = FakePublishConnection()
    connect = AsyncMock(return_value=conn)
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.publish(b"{}", ["live_events"])
    await backend.publish(b"{}", ["live_events"])
    connect.assert_awaited_once()
    assert conn.execute.await_count == 2


async def test_unexpected_termination_schedules_reconnect() -> None:
    fake_conn = FakeConnection()
    new_conn = FakeConnection()
    connect = AsyncMock(side_effect=[fake_conn, new_conn])
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.subscribe(["live_events"])
    assert backend._subscribed_channels == {"live_events"}

    # Simulate asyncpg firing termination listeners on an unexpected drop.
    fake_conn._call_termination_listeners()
    assert backend._reconnect_task is not None

    await backend._reconnect_task

    assert backend._listener_conn is new_conn
    assert backend._on_listener_terminated in new_conn._listeners
    assert new_conn._listened_channels == {"live_events"}


async def test_reconnect_backs_off_and_stops_on_shutdown(monkeypatch) -> None:
    fake_conn = FakeConnection()
    connect = AsyncMock(return_value=fake_conn)
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    connect.side_effect = OSError("connection refused")

    delays: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        delays.append(seconds)
        if len(delays) >= 5:
            # Stop the infinite retry loop once we have enough samples;
            # on_shutdown below is what a real caller would do to stop it.
            raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    fake_conn._call_termination_listeners()
    assert backend._reconnect_task is not None

    with contextlib.suppress(asyncio.CancelledError):
        await backend._reconnect_task

    assert delays[:4] == [1, 2, 4, 8]
    assert all(d <= 30 for d in delays)

    await backend.on_shutdown()
    assert backend._reconnect_task is None or backend._reconnect_task.cancelled()


async def test_reconnect_closes_connection_on_partial_setup_failure(
    monkeypatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A failed LISTEN can leak a socket or report a false disconnect when the socket closes."""
    fake_conn = FakeConnection()

    class BadListenerConn(FakeConnection):
        async def add_listener(self, channel, callback) -> None:
            raise OSError("listen failed")

    bad_conn = BadListenerConn()
    connect = AsyncMock(side_effect=[fake_conn, bad_conn])
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.subscribe(["live_events"])

    async def fake_sleep(seconds: float) -> None:
        raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    # Exclude the real disconnect from the cleanup log check.
    fake_conn._call_termination_listeners()
    assert backend._reconnect_task is not None
    caplog.clear()

    with caplog.at_level("ERROR"), contextlib.suppress(asyncio.CancelledError):
        await backend._reconnect_task

    assert bad_conn.close_called is True
    assert not any("listener connection lost" in r.getMessage() for r in caplog.records)


async def test_reconnect_survives_concurrent_subscribe(monkeypatch) -> None:
    """A new subscription can change the tracked channels during LISTEN replay."""
    class RacingConnection(FakeConnection):
        race: Callable[[], None] | None = None
        _raced = False

        async def add_listener(self, channel, callback) -> None:
            if not self._raced and self.race is not None:
                self._raced = True
                self.race()
            await super().add_listener(channel, callback)

    startup_conn = FakeConnection()
    new_conn = RacingConnection()
    connect = AsyncMock(side_effect=[startup_conn, new_conn])
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.subscribe(["chan-a"])
    await backend.subscribe(["chan-b"])

    new_conn.race = lambda: backend._subscribed_channels.add("chan-late")

    async def fail_fast_sleep(seconds: float) -> None:
        # Fail on the first retry so a broken replay cannot loop forever.
        raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", fail_fast_sleep)

    startup_conn._call_termination_listeners()
    assert backend._reconnect_task is not None
    with contextlib.suppress(asyncio.CancelledError):
        await backend._reconnect_task

    assert backend._listener_conn is new_conn
    assert {"chan-a", "chan-b"} <= new_conn._listened_channels


async def test_publish_failure_drops_event_and_reconnects_next_time() -> None:
    broken = FakePublishConnection(fail=True)
    replacement = FakePublishConnection()
    connect = AsyncMock(side_effect=[broken, replacement])
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.publish(b"lost", ["live_events"])
    await backend.publish(b"next", ["live_events"])
    assert connect.await_count == 2
    assert broken.closed
    replacement.execute.assert_awaited_once_with(ANY, "live_events", "next")


class DeadListenerConn(FakeConnection):

    async def add_listener(self, channel, callback) -> None:
        raise OSError("connection is closed")

    async def remove_listener(self, channel, callback) -> None:
        raise OSError("connection is closed")


async def test_subscribe_against_dead_listener_conn_does_not_raise(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backend = DegradedTolerantAsyncPgBackend(make_connection=lambda: None)
    backend._listener_conn = DeadListenerConn()  # ty: ignore[invalid-assignment]

    with caplog.at_level("WARNING"):
        await backend.subscribe(["live_events"])  # must not raise

    assert "live_events" in backend._subscribed_channels
    assert any("subscribe" in r.getMessage().lower() for r in caplog.records)


async def test_unsubscribe_is_a_persistent_listen_noop() -> None:
    """LISTEN lasts for the process lifetime, even if the last client disconnects."""
    backend = DegradedTolerantAsyncPgBackend(make_connection=lambda: None)
    backend._listener_conn = DeadListenerConn()  # ty: ignore[invalid-assignment]
    backend._subscribed_channels = {"live_events"}

    await backend.unsubscribe(["live_events"])  # must not raise

    assert "live_events" in backend._subscribed_channels


async def test_stale_unsubscribe_after_winning_subscribe_keeps_listening() -> None:
    """On refresh, the old client can unsubscribe after the new client subscribes."""
    conn = FakeConnection()

    backend = DegradedTolerantAsyncPgBackend(make_connection=AsyncMock(return_value=conn))
    await backend.on_startup()
    await backend.subscribe(["live_events"])
    await backend.subscribe(["live_events"])  # new client wins the race: no-op
    await backend.unsubscribe(["live_events"])  # stale departing-client decision

    assert "live_events" in conn._listened_channels
    assert "live_events" in backend._subscribed_channels


@pytest.fixture(autouse=True)
async def shutdown_backends(monkeypatch):
    backends = []
    original_init = DegradedTolerantAsyncPgBackend.__init__

    def tracked_init(self, *args, **kwargs):
        original_init(self, *args, **kwargs)
        backends.append(self)

    monkeypatch.setattr(DegradedTolerantAsyncPgBackend, "__init__", tracked_init)
    yield
    for backend in backends:
        await backend.on_shutdown()


async def test_state_reflects_degraded_and_reconnecting() -> None:
    conn = FakeConnection()

    backend = DegradedTolerantAsyncPgBackend(make_connection=AsyncMock(return_value=conn))
    await backend.on_startup()
    assert backend.state == "ok"
    conn._call_termination_listeners()
    assert backend.state == "reconnecting"


async def test_degraded_state_and_recover_relistens_tracked_channels() -> None:
    conn = FakeConnection()
    connect = AsyncMock(side_effect=[OSError("connection refused"), conn])

    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    assert backend.state == "degraded"
    await backend.subscribe(["live_events"])
    queue = backend._queue
    stream = backend.stream_events()
    waiter = asyncio.create_task(anext(stream))
    try:
        await asyncio.sleep(0)
        await backend.recover()
        assert backend.state == "ok"
        assert conn._listened_channels == {"live_events"}
        assert backend._on_listener_terminated in conn._listeners
        assert backend._queue is queue
        backend._listener(conn, 1, "live_events", "{}")
        assert await asyncio.wait_for(waiter, 10) == ("live_events", b"{}")
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter
        await stream.aclose()


async def test_recover_failure_keeps_backend_degraded() -> None:
    connect = AsyncMock(side_effect=OSError("connection refused"))

    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    with pytest.raises(OSError, match="connection refused"):
        await backend.recover()
    assert backend.state == "degraded"
    assert backend._reconnect_task is not None
    assert not backend._reconnect_task.done()


async def test_recover_is_a_no_op_when_not_degraded() -> None:
    conn = FakeConnection()
    connect = AsyncMock(return_value=conn)

    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.recover()
    assert backend._listener_conn is conn
    connect.assert_awaited_once()


@pytest.mark.parametrize("explicit_failure", [False, True])
async def test_backend_retries_without_database_recovery(explicit_failure, monkeypatch) -> None:
    conn = FakeConnection()
    retry_waiting = asyncio.Event()
    retry_allowed = asyncio.Event()

    async def gated_sleep(delay):
        retry_waiting.set()
        await retry_allowed.wait()

    failures = [OSError("connection refused") for _ in range(2 if explicit_failure else 1)]
    connect = AsyncMock(side_effect=[*failures, conn])

    monkeypatch.setattr(asyncio, "sleep", gated_sleep)
    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.subscribe(["live_events"])
    assert backend._reconnect_task is not None
    await asyncio.wait_for(retry_waiting.wait(), 10)
    if explicit_failure:
        with pytest.raises(OSError):
            await backend.recover()
    retry_allowed.set()
    await asyncio.wait_for(backend._reconnect_task, 10)
    assert backend.state == "ok"
    assert conn._listened_channels == {"live_events"}


class GatedListenerConnection(FakeConnection):
    def __init__(self):
        super().__init__()
        self.registering = asyncio.Event()
        self.release = asyncio.Event()
        self.registrations = []

    async def add_listener(self, channel, callback):
        self.registrations.append(channel)
        self.registering.set()
        await self.release.wait()
        await super().add_listener(channel, callback)


async def degraded_with_candidate(candidate):
    connect = AsyncMock(side_effect=[OSError("connection refused"), candidate])

    backend = DegradedTolerantAsyncPgBackend(make_connection=connect)
    await backend.on_startup()
    await backend.subscribe(["existing"])
    return backend


async def test_concurrent_recover_and_subscribe_install_once() -> None:
    conn = GatedListenerConnection()
    backend = await degraded_with_candidate(conn)
    recover = asyncio.create_task(backend.recover())
    await asyncio.wait_for(conn.registering.wait(), 10)
    second_recover = asyncio.create_task(backend.recover())
    subscribe = asyncio.create_task(backend.subscribe(["late"]))
    await asyncio.sleep(0)
    assert not subscribe.done()
    conn.release.set()
    await asyncio.wait_for(asyncio.gather(recover, second_recover, subscribe), 10)
    assert backend.state == "ok"
    assert conn._listened_channels == {"existing", "late"}
    assert conn.registrations == ["existing", "late"]
    assert not conn.close_called


@pytest.mark.parametrize("shutdown", [False, True])
async def test_recover_cancellation_closes_unpublished_candidate(shutdown) -> None:
    conn = GatedListenerConnection()
    backend = await degraded_with_candidate(conn)
    recover = asyncio.create_task(backend.recover())
    await asyncio.wait_for(conn.registering.wait(), 10)
    if shutdown:
        await asyncio.wait_for(backend.on_shutdown(), 10)
    else:
        recover.cancel()
    with pytest.raises(asyncio.CancelledError):
        await recover
    assert conn.close_called
    assert not conn._listeners
    assert getattr(backend, "_listener_conn", None) is not conn
    assert backend.state == "degraded"
    if shutdown:
        assert backend._reconnect_task is None
        with pytest.raises(RuntimeError, match="shutting down"):
            await backend.recover()


async def test_shutdown_cancels_retry_during_listener_registration(monkeypatch) -> None:
    conn = GatedListenerConnection()
    backend = await degraded_with_candidate(conn)
    monkeypatch.setattr(backend, "_RECONNECT_INITIAL_DELAY", 0)
    assert backend._reconnect_task is not None
    retry = backend._reconnect_task
    await asyncio.wait_for(conn.registering.wait(), 10)
    await asyncio.wait_for(backend.on_shutdown(), 10)
    assert retry.cancelled()
    assert conn.close_called
    assert not conn._listeners
    assert getattr(backend, "_listener_conn", None) is not conn


async def test_channels_backend_app_state_wiring() -> None:
    from litestar import Litestar

    from geometrikks.config.settings import Settings
    from geometrikks.server.lifecycle import LifecyclePlugin
    from geometrikks.server.plugins import create_channels_plugin
    from geometrikks.server.runtime import get_channels_backend

    backend = DegradedTolerantAsyncPgBackend(make_connection=lambda: None)
    channels = create_channels_plugin(Settings(), backend)
    app = Litestar(plugins=[channels, LifecyclePlugin(channels_backend=backend)])
    assert get_channels_backend(app) is backend
    assert channels._backend is backend
    assert get_channels_backend(Litestar()) is None


async def test_shutdown_awaits_cleanup_already_started_by_cancellation() -> None:
    class SlowCloseConnection(GatedListenerConnection):
        def __init__(self):
            super().__init__()
            self.closing = asyncio.Event()
            self.close_allowed = asyncio.Event()

        async def close(self):
            self.closing.set()
            await self.close_allowed.wait()
            await super().close()

    conn = SlowCloseConnection()
    backend = await degraded_with_candidate(conn)
    recover = asyncio.create_task(backend.recover())
    await asyncio.wait_for(conn.registering.wait(), 10)
    recover.cancel()
    await asyncio.wait_for(conn.closing.wait(), 10)
    shutdown = asyncio.create_task(backend.on_shutdown())
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    conn.close_allowed.set()
    await asyncio.wait_for(shutdown, 10)
    with pytest.raises(asyncio.CancelledError):
        await recover
    assert conn.close_called
    assert backend._reconnect_task is None


async def test_recover_rejects_candidate_that_dies_during_registration() -> None:
    class DyingConnection(FakeConnection):
        async def add_listener(self, channel, callback):
            await super().add_listener(channel, callback)
            self._call_termination_listeners()

        def is_closed(self):
            return True

    conn = DyingConnection()
    backend = await degraded_with_candidate(conn)
    with pytest.raises(OSError, match="closed during registration"):
        await backend.recover()
    assert backend.state == "degraded"
    assert conn.close_called
    assert not conn._listeners
    assert getattr(backend, "_listener_conn", None) is not conn

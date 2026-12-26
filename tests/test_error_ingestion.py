"""ErrorLogIngestionService: tailing, multi-line entries, sealing, GeoIP and batching."""
from __future__ import annotations

import asyncio
import gc
import os
import shutil
import time
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from structlog.testing import capture_logs

from geometrikks.services.ingestion.error_service import (
    ErrorLineSource,
    ErrorLogIngestionService,
    ErrorLogInput,
    ErrorSourceStats,
)
from geometrikks.services.ingestion.lookups import GeoLookups
from geometrikks.services.logparser.error_formats.nginx import (
    LINE_CAP_BYTES,
    is_at_cap,
)
from geometrikks.services.logparser.error_lines import ErrorLine
from geometrikks.services.logparser.error_signature import error_signature
from geometrikks.services.logsources import FileSource
from geometrikks.services.logsources.base import SourceStatus

pytestmark = pytest.mark.anyio

CITY_DB = Path("tests/GeoLite2-City-Test.mmdb")
ASN_DB = Path("tests/GeoLite2-ASN-Test.mmdb")
UTC_ZONE = ZoneInfo("UTC")
HEAD = "2026/12/04 10:00:00 [error] 12#12: *5 "
LUA_HEAD = HEAD + "lua entry thread aborted: runtime error: /etc/nginx/lua/check.lua:3: boom"
TRACEBACK = "stack traceback:"
LUA_TAIL = "\t[C]: in function 'error', client: 192.0.2.9, server: _, request: \"GET / HTTP/1.1\""


def head_line(client: str = "198.51.100.7", message: str = "upstream timed out") -> str:
    return f'{HEAD}{message}, client: {client}, server: _, request: "GET / HTTP/1.1"'


def no_session():
    raise AssertionError("flush_lines is faked in unit tests")


def make_service(
    inputs: list[ErrorLogInput], **overrides: Any
) -> tuple[ErrorLogIngestionService, list[list[ErrorLine]]]:
    options: dict[str, Any] = {"geoip_path": "does-not-exist.mmdb", **overrides}
    geoip_path = options.pop("geoip_path")
    service = ErrorLogIngestionService(inputs, cast(Any, no_session), geoip_path, **options)
    flushed: list[list[ErrorLine]] = []

    async def capture(lines: list[ErrorLine]) -> None:
        flushed.append(list(lines))

    service.flush_lines = capture  # type: ignore[method-assign]
    return service, flushed


def file_input(path: Path, *, server: str = "edge") -> ErrorLogInput:
    source = FileSource(path, poll_interval=0.02, start_at_end=False)
    return ErrorLogInput(source=source, zone=UTC_ZONE, log_format="nginx", server=server)


def write_lines(path: Path, *lines: str) -> None:
    with open(path, "a", encoding="utf-8") as log_file:
        log_file.writelines(line + "\n" for line in lines)


async def wait_until(predicate, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition not met within timeout")


def all_lines(flushed: list[list[ErrorLine]]) -> list[ErrorLine]:
    return [error_line for batch in flushed for error_line in batch]


class MemorySource:
    """An in-memory error log: yields its lines with no await between them, then waits for stop."""

    kind = "memory"

    def __init__(self, lines: list[str], label: str = "memory#0") -> None:
        self.label = label
        self.generation = 1
        self._lines = lines
        self.exhausted = asyncio.Event()
        self.available = True

    def status(self) -> SourceStatus:
        return SourceStatus(self.available, None if self.available else "missing")

    async def wait_ready(self, stop: asyncio.Event) -> bool:
        return True

    async def lines(self, stop: asyncio.Event) -> AsyncIterator[str]:
        for line in self._lines:
            if stop.is_set():
                return
            yield line
        self.exhausted.set()
        await stop.wait()


class RotatingMemorySource(MemorySource):
    """Bumps its generation inside the iterator, just before yielding the rotated file's first line."""

    def __init__(self, before: list[str], after: list[str]) -> None:
        super().__init__(before)
        self._after = after

    async def lines(self, stop: asyncio.Event) -> AsyncIterator[str]:
        for line in self._lines:
            yield line
        self.generation += 1
        for line in self._after:
            yield line
        self.exhausted.set()
        await stop.wait()


def memory_input(source: MemorySource, server: str = "edge") -> ErrorLogInput:
    return ErrorLogInput(source=source, zone=UTC_ZONE, log_format="nginx", server=server)


def test_file_source_satisfies_the_protocol(tmp_path: Path) -> None:
    source: ErrorLineSource = FileSource(tmp_path / "error.log")
    assert source.generation == 0


async def test_head_and_continuation_join(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, LUA_HEAD, TRACEBACK, LUA_TAIL)
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 3)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"
    assert record.fields.client_ip == "192.0.2.9"
    assert record.fields.method == "GET"
    assert record.message == LUA_HEAD.removeprefix(HEAD)
    assert record.signature == error_signature(record.message)
    assert record.server == "edge"
    assert record.sealed
    assert error_input.skipped == 0


async def test_continuation_fields_clipped(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    long_host = "a" * 290 + ".example.com"
    write_lines(path, LUA_HEAD, f'\t[C]: in ?, client: 192.0.2.9, host: "{long_host}"')
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.fields.host == long_host[:255]


@pytest.mark.parametrize(
    ("cut_tail", "method", "url"),
    [
        (', request: "GET /very/long/pa', "GET", "/very/long/pa"),
        (', request: "', None, None),
        (", requ", None, None),
    ],
)
async def test_capped_multi_line_record_keeps_its_request_fields(cut_tail: str, method, url) -> None:
    head = LUA_HEAD
    tail_prefix = "\t[C]: in ?"
    fields = ", client: 192.0.2.9, server: _" + cut_tail
    # nginx caps the whole record, newlines included, so only the last line runs short.
    padding = LINE_CAP_BYTES - len(f"{head}\n{tail_prefix}{fields}".encode())
    continuation = tail_prefix + "x" * padding + fields
    assert not is_at_cap(continuation)
    source = MemorySource([head + "\n", continuation + "\n"])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert (record.fields.client_ip, record.fields.server_name) == ("192.0.2.9", "_")
    assert (record.fields.method, record.fields.url) == (method, url)


async def test_short_multi_line_record_rejects_a_cut_quote() -> None:
    source = MemorySource([LUA_HEAD + "\n", '\t[C]: in ?, client: 192.0.2.9, server: _, request: "GET /pa\n'])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.fields.client_ip is None


async def test_continuation_after_seal_is_skipped(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, LUA_HEAD)
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=1, commit_interval=0.2)

    await service.start()
    await wait_until(lambda: len(flushed) == 1)
    assert error_input.last_record is None
    write_lines(path, TRACEBACK)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == LUA_HEAD
    assert error_input.skipped == 1


async def test_size_flush_holds_the_open_record_for_its_continuation() -> None:
    source = MemorySource([LUA_HEAD, TRACEBACK, LUA_TAIL, head_line(message="next entry")])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=1, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: len(all_lines(flushed)) == 1)

    [record] = all_lines(flushed)
    assert record.raw_line == f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"
    assert record.fields.client_ip == "192.0.2.9"
    assert (record.fields.method, record.fields.url) == ("GET", "/")
    assert error_input.skipped == 0

    await service.stop(timeout=5.0)
    assert [held.message for held in all_lines(flushed)[1:]] == ["next entry"]


async def test_stop_flushes_a_held_record_with_its_continuation() -> None:
    source = MemorySource([LUA_HEAD, TRACEBACK, LUA_TAIL])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=1, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 3)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"
    assert record.fields.client_ip == "192.0.2.9"
    assert (record.fields.method, record.fields.url) == ("GET", "/")
    assert record.sealed


async def test_size_flush_holds_one_record_per_input() -> None:
    first = MemorySource([LUA_HEAD, TRACEBACK, LUA_TAIL], label="memory#0")
    second = MemorySource([head_line(client="203.0.113.4", message="second source")], label="memory#1")
    service, flushed = make_service(
        [memory_input(first), memory_input(second, server="other")], batch_size=1, commit_interval=3600
    )

    await service.start()
    await asyncio.wait_for(first.exhausted.wait(), 5.0)
    await asyncio.wait_for(second.exhausted.wait(), 5.0)
    await asyncio.sleep(0.1)
    assert all_lines(flushed) == []
    await service.stop(timeout=5.0)

    records = {record.server: record for record in all_lines(flushed)}
    assert set(records) == {"edge", "other"}
    assert records["edge"].raw_line == f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"


async def test_held_record_is_sealed_once_older_than_the_commit_interval() -> None:
    source = MemorySource([LUA_HEAD])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=1, commit_interval=0.2)

    await service.start()
    await wait_until(lambda: len(all_lines(flushed)) == 1, timeout=5.0)
    assert error_input.last_record is None
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == LUA_HEAD


async def test_continuation_after_rotation_is_skipped(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, LUA_HEAD)
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    os.rename(path, tmp_path / "error.log.1")
    write_lines(path, LUA_TAIL)
    await wait_until(lambda: error_input.lines_read == 2)
    assert error_input.last_record is None
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == LUA_HEAD
    assert record.fields.client_ip is None
    assert error_input.skipped == 1
    assert error_input.generation == 2


async def test_generation_is_read_after_the_line_arrives() -> None:
    """The rotated file's first line must not join a record when the source bumps
    its generation inside the iterator, after the tail already asked for the line."""
    source = RotatingMemorySource([LUA_HEAD], [LUA_TAIL])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == LUA_HEAD
    assert error_input.skipped == 1


async def test_bad_head_clears_the_open_record(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, LUA_HEAD, "2026/13/45 10:00:00 [error] 12#12: not a date", LUA_TAIL)
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 3)
    source_stats = service.source_stats()
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == LUA_HEAD
    assert error_input.skipped == 2
    assert source_stats == [
        ErrorSourceStats(
            name=str(path),
            available=True,
            reason=None,
            lines_read=3,
            skipped_lines=2,
            size_bytes=path.stat().st_size,
        )
    ]


async def test_ignored_ip_dropped_at_seal(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, LUA_HEAD, LUA_TAIL, head_line(client="198.51.100.7"))
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], batch_size=10_000, commit_interval=3600, ignore_ips=["192.0.2.0/24"]
    )

    await service.start()
    await wait_until(lambda: error_input.lines_read == 3)
    await service.stop(timeout=5.0)

    assert [record.fields.client_ip for record in all_lines(flushed)] == ["198.51.100.7"]
    assert service.ignored_lines == 1


async def test_a_mapped_client_is_stored_as_ipv4(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line(client="::ffff:198.51.100.7"))
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    assert [record.fields.client_ip for record in all_lines(flushed)] == ["198.51.100.7"]


async def test_private_clients_kept(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line(client="10.0.0.5"))
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=CITY_DB, batch_size=10_000, commit_interval=3600
    )

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.fields.client_ip == "10.0.0.5"
    assert record.country_code is None
    assert record.city is None


async def test_geoip_fills_geo_fields(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line(client="81.2.69.142"))
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=CITY_DB, batch_size=10_000, commit_interval=3600
    )

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.country_code == "GB"
    assert record.city == "London"


async def test_runs_without_geoip(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line())
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=tmp_path / "missing.mmdb", batch_size=10_000, commit_interval=3600
    )

    await service.start()
    assert service.is_running
    assert not service.readers_stale()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.fields.client_ip == "198.51.100.7"
    assert record.country_code is None


async def test_reload_swaps_lookups_without_restart(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "error.log"
    path.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=city_path, batch_size=1, commit_interval=3600
    )

    def stub_city(ip: str) -> Any:
        if ip != "192.0.2.9":
            return None
        return SimpleNamespace(
            country=SimpleNamespace(iso_code="NO", name="Norway"),
            city=SimpleNamespace(name="Oslo"),
        )

    def stub_build(cls, reader, asn_reader) -> GeoLookups:
        return GeoLookups(reader=reader, asn_reader=asn_reader, city=stub_city, asn=None)

    await service.start()
    tails_before = list(service._tail_tasks)
    shutil.copy(CITY_DB, city_path)
    monkeypatch.setattr(GeoLookups, "build", classmethod(stub_build))
    assert service.readers_stale()

    await service.reload_readers()

    assert not service.readers_stale()
    assert not service.reload_failed
    assert service._tail_tasks == tails_before
    assert all(not task.done() for task in service._tail_tasks)
    write_lines(path, head_line(client="192.0.2.9"))
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert (record.country_code, record.country_name, record.city) == ("NO", "Norway", "Oslo")


async def test_reload_unreadable_city_sets_failed(tmp_path: Path, monkeypatch) -> None:
    from geometrikks.services.ingestion import service as ingestion_service

    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_service([file_input(path)], geoip_path=CITY_DB)
    await service.start()
    old_lookups = service._lookups
    assert old_lookups is not None

    monkeypatch.setattr(ingestion_service, "create_reader", lambda *_args, **_kwargs: None)
    with capture_logs() as logs:
        await service.reload_readers()
    assert service.reload_failed
    assert service._lookups is old_lookups
    assert any(log["event"] == "error_log_geoip_reload_failed" for log in logs)

    monkeypatch.undo()
    await service.reload_readers()
    assert not service.reload_failed
    assert service._lookups is not old_lookups
    await service.stop(timeout=5.0)


async def test_reload_that_raises_sets_failed_and_reraises(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_service([file_input(path)], geoip_path=CITY_DB)
    await service.start()
    old_lookups = service._lookups

    def broken_build(cls, reader, asn_reader) -> GeoLookups:
        raise RuntimeError("bad database")

    monkeypatch.setattr(GeoLookups, "build", classmethod(broken_build))
    with capture_logs() as logs, pytest.raises(RuntimeError, match="bad database"):
        await service.reload_readers()
    assert service.reload_failed
    assert service._lookups is old_lookups
    # The caller logs the raised exception, so the event appears once per failure.
    assert [log for log in logs if log["event"] == "error_log_geoip_reload_failed"] == []
    await service.stop(timeout=5.0)


async def test_error_flood_does_not_starve_access_tail() -> None:
    source = MemorySource([head_line(message=f"flood {index}") for index in range(5_000)])
    service, _flushed = make_service([memory_input(source)])
    turns = 0

    async def access_tail() -> None:
        nonlocal turns
        while not source.exhausted.is_set():
            turns += 1
            await asyncio.sleep(0)

    await service.start()
    await asyncio.wait_for(access_tail(), 30.0)
    await service.stop(timeout=5.0)

    assert turns >= 4_000


async def test_error_flood_parks_on_full_queue() -> None:
    source = MemorySource([head_line(message=f"flood {index}") for index in range(5_000)])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], queue_maxsize=100, batch_size=100)
    release = asyncio.Event()

    async def stalled_flush(lines: list[ErrorLine]) -> None:
        await release.wait()
        flushed.append(list(lines))

    service.flush_lines = stalled_flush  # type: ignore[method-assign]

    await service.start()
    for _turn in range(500):
        await asyncio.sleep(0)

    assert error_input.lines_read <= 100 + 100 + 1
    assert not source.exhausted.is_set()
    release.set()
    await service.stop(timeout=5.0)
    assert not service.is_running
    assert not service.unexpected_stop
    assert service.dropped_lines == 0


async def test_failed_flush_drops_batch() -> None:
    lines = [head_line(message=f"batch {index}") for index in range(6)]
    source = MemorySource(lines)
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=3, commit_interval=3600)
    calls = 0

    async def failing_once(lines: list[ErrorLine]) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("db down")
        flushed.append(list(lines))

    service.flush_lines = failing_once  # type: ignore[method-assign]

    with capture_logs() as logs:
        await service.start()
        await asyncio.wait_for(source.exhausted.wait(), 5.0)
        await wait_until(lambda: calls == 2)
        await service.stop(timeout=5.0)

    assert service.failed_batches == 1
    [failure] = [log for log in logs if log["event"] == "error_log_flush_failed"]
    # The first size flush may hold the last record back for its continuation.
    assert failure["dropped"] in (2, 3)
    assert service.dropped_lines == failure["dropped"]
    expected = [f"batch {index}" for index in range(failure["dropped"], 6)]
    assert [record.message for record in all_lines(flushed)] == expected


async def test_stop_when_not_started_is_noop() -> None:
    service, flushed = make_service([memory_input(MemorySource([]))])
    with capture_logs() as logs:
        await service.stop()
    assert flushed == []
    assert logs == []
    assert not service.is_running


async def test_stop_flushes_queued_lines() -> None:
    source = MemorySource([head_line(message=f"queued {index}") for index in range(50)])
    service, flushed = make_service(
        [memory_input(source)], batch_size=10_000, commit_interval=3600
    )

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    with capture_logs() as logs:
        await service.stop(timeout=5.0)

    assert len(all_lines(flushed)) == 50
    assert not service.unexpected_stop
    assert len([log for log in logs if log["event"] == "error_ingestion_stopped"]) == 1
    assert [log for log in logs if log["event"] == "error_ingestion_stopped_unexpectedly"] == []


async def test_consumer_exit_without_stop_is_unexpected() -> None:
    class EndingSource(MemorySource):
        async def lines(self, stop: asyncio.Event) -> AsyncIterator[str]:
            for line in self._lines:
                yield line

    service, flushed = make_service(
        [memory_input(EndingSource([head_line()]))], batch_size=10_000, commit_interval=3600
    )
    with capture_logs() as logs:
        await service.start()
        await wait_until(lambda: not service.is_running)
        assert service.unexpected_stop
        assert len(all_lines(flushed)) == 1
        await service.stop(timeout=5.0)

    [unexpected] = [log for log in logs if log["event"] == "error_ingestion_stopped_unexpectedly"]
    assert unexpected["log_level"] == "error"
    assert (unexpected["written_lines"], unexpected["dropped_lines"]) == (service.written_lines, 0)
    stopped = [log for log in logs if log["event"] == "error_ingestion_stopped"]
    assert len(stopped) == 1
    assert "unexpected" not in stopped[0]


async def test_unavailable_source_is_reported_once() -> None:
    source = MemorySource([])
    source.available = False
    service, _flushed = make_service([memory_input(source)])

    with capture_logs() as logs:
        await service.start()
        await asyncio.sleep(0.6)
        stats = service.source_stats()
        await service.stop(timeout=5.0)

    events = [log for log in logs if log["event"] == "error_log_source_unavailable"]
    assert len(events) == 1
    assert events[0]["source"] == "memory#0"
    assert events[0]["reason"] == "missing"
    assert stats == [
        ErrorSourceStats(
            name="memory#0", available=False, reason="missing", lines_read=0, skipped_lines=0, kind="memory"
        )
    ]


async def test_source_stats_count_lines(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line(), TRACEBACK)
    error_input = file_input(path)
    service, _flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 2)
    stats = service.source_stats()
    await service.stop(timeout=5.0)

    assert stats == [
        ErrorSourceStats(
            name=str(path),
            available=True,
            reason=None,
            lines_read=2,
            skipped_lines=0,
            size_bytes=path.stat().st_size,
        )
    ]


async def test_empty_server_is_kept_empty_on_the_record(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line())
    error_input = file_input(path, server="")
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.server == ""
    assert record.source_timezone == "UTC"


async def test_geoip_open_error_does_not_fail_start(tmp_path: Path, monkeypatch) -> None:
    def broken_build(cls, reader, asn_reader) -> GeoLookups:
        raise RuntimeError("bad database")

    monkeypatch.setattr(GeoLookups, "build", classmethod(broken_build))
    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_service([file_input(path)], geoip_path=CITY_DB)

    with capture_logs() as logs:
        await service.start()
    assert service.is_running
    assert service._lookups is None
    assert service.readers_stale()
    assert any(log["event"] == "error_log_geoip_open_failed" for log in logs)
    await service.stop(timeout=5.0)


async def test_idle_period_does_not_seal_the_next_entry_early(tmp_path: Path) -> None:
    """The commit interval counts from a batch's first record, not from the last flush."""
    path = tmp_path / "error.log"
    path.touch()
    error_input = file_input(path)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=0.2)

    await service.start()
    await asyncio.sleep(0.5)
    tail = "\t[C]: in function 'error', client: 192.0.2.7, server: _, request: \"GET / HTTP/1.1\""
    write_lines(path, LUA_HEAD, TRACEBACK, tail)
    await wait_until(lambda: len(flushed) == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == f"{LUA_HEAD}\n{TRACEBACK}\n{tail}"
    assert record.fields.client_ip == "192.0.2.7"
    assert error_input.skipped == 0


async def test_consumer_crash_is_logged_and_marks_unexpected_stop() -> None:
    class BrokenStatusSource(MemorySource):
        def status(self) -> SourceStatus:
            raise RuntimeError("status broke")

    service, _flushed = make_service([memory_input(BrokenStatusSource([]))])

    with capture_logs() as logs:
        await service.start()
        await wait_until(lambda: not service.is_running)
        with pytest.raises(RuntimeError, match="status broke"):
            await service.stop(timeout=5.0)

    assert service.unexpected_stop
    failures = [log for log in logs if log["event"] == "error_ingestion_consumer_failed"]
    assert len(failures) == 1
    assert failures[0]["log_level"] == "error"
    assert failures[0].get("exc_info")
    assert len([log for log in logs if log["event"] == "error_ingestion_stopped_unexpectedly"]) == 1


async def test_failed_final_flush_still_clears_running(monkeypatch) -> None:
    class EndingSource(MemorySource):
        async def lines(self, stop: asyncio.Event) -> AsyncIterator[str]:
            for line in self._lines:
                yield line

    service, _flushed = make_service(
        [memory_input(EndingSource([head_line()]))], batch_size=10_000, commit_interval=3600
    )

    def broken_seal(batch: list[ErrorLine]) -> list[ErrorLine]:
        raise RuntimeError("seal broke")

    monkeypatch.setattr(service, "_seal", broken_seal)

    with capture_logs() as logs:
        await service.start()
        await wait_until(lambda: not service.is_running)
        await service.stop(timeout=5.0)

    assert service.unexpected_stop
    [failure] = [log for log in logs if log["event"] == "error_ingestion_final_flush_failed"]
    assert failure["log_level"] == "error"
    assert failure.get("exc_info")
    assert len([log for log in logs if log["event"] == "error_ingestion_stopped_unexpectedly"]) == 1


async def test_stop_retrieves_a_failed_tail_exception() -> None:
    class FailingSource(MemorySource):
        async def lines(self, stop: asyncio.Event) -> AsyncIterator[str]:
            raise RuntimeError("tail broke")
            yield ""

    loop = asyncio.get_running_loop()
    unhandled: list[dict[str, Any]] = []
    previous_handler = loop.get_exception_handler()
    loop.set_exception_handler(lambda _loop, context: unhandled.append(context))
    try:
        service, _flushed = make_service([memory_input(FailingSource([]))])
        await service.start()
        await wait_until(lambda: all(task.done() for task in service._tail_tasks))
        await service.stop(timeout=5.0)
        gc.collect()
        await asyncio.sleep(0)
    finally:
        loop.set_exception_handler(previous_handler)

    assert [context["message"] for context in unhandled] == []


async def test_empty_continuation_is_appended_to_an_open_record() -> None:
    source = MemorySource([LUA_HEAD + "\n", "\x00\r\n", LUA_TAIL + "\n"])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 3)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == f"{LUA_HEAD}\n\n{LUA_TAIL}"
    assert record.fields.client_ip == "192.0.2.9"
    assert error_input.skipped == 0


async def test_a_head_with_a_leading_nul_starts_a_new_record() -> None:
    source = MemorySource([head_line(message="first") + "\n", "\x00" + head_line(message="second") + "\n"])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    assert [record.message for record in all_lines(flushed)] == ["first", "second"]


async def test_empty_line_without_an_open_record_is_skipped() -> None:
    source = MemorySource(["\n", head_line() + "\n"])
    error_input = memory_input(source)
    service, flushed = make_service([error_input], batch_size=10_000, commit_interval=3600)

    await service.start()
    await asyncio.wait_for(source.exhausted.wait(), 5.0)
    await wait_until(lambda: error_input.lines_read == 2)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.raw_line == head_line()
    assert error_input.skipped == 1


async def test_disabled_reloads_leave_the_readers_alone(tmp_path: Path, monkeypatch) -> None:
    from geometrikks.services.ingestion import service as ingestion_service

    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_service([file_input(path)], geoip_path=CITY_DB)
    await service.start()
    old_lookups = service._lookups
    opened: list[object] = []
    monkeypatch.setattr(ingestion_service, "create_reader", lambda *args, **_kwargs: opened.append(args))

    service.disable_reloads()
    await service.reload_readers()

    assert opened == []
    assert service._lookups is old_lookups
    assert not service.reload_failed
    await service.stop(timeout=5.0)


async def test_failed_reload_stays_stale(tmp_path: Path, monkeypatch) -> None:
    from geometrikks.services.ingestion import service as ingestion_service

    path = tmp_path / "error.log"
    path.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    shutil.copy(CITY_DB, city_path)
    service, _flushed = make_service([file_input(path)], geoip_path=city_path)
    await service.start()
    assert not service.readers_stale()

    stat = city_path.stat()
    os.utime(city_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    monkeypatch.setattr(ingestion_service, "create_reader", lambda *_args, **_kwargs: None)
    await service.reload_readers()

    assert service.reload_failed
    assert service.readers_stale()
    await service.stop(timeout=5.0)


async def test_restoring_the_same_city_file_retries_and_clears_the_failure(tmp_path: Path, monkeypatch) -> None:
    from geometrikks.services.ingestion import service as ingestion_service

    path = tmp_path / "error.log"
    path.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    shutil.copy(CITY_DB, city_path)
    service, _flushed = make_service([file_input(path)], geoip_path=city_path)
    await service.start()
    original = city_path.stat()

    os.utime(city_path, ns=(original.st_atime_ns, original.st_mtime_ns + 1_000_000_000))
    monkeypatch.setattr(ingestion_service, "create_reader", lambda *_args, **_kwargs: None)
    await service.reload_readers()
    assert service.reload_failed

    monkeypatch.undo()
    os.utime(city_path, ns=(original.st_atime_ns, original.st_mtime_ns))
    assert service.readers_stale()
    await service.reload_readers()

    assert not service.reload_failed
    assert not service.readers_stale()
    await service.stop(timeout=5.0)


async def test_asn_fields_filled_from_the_asn_database(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    write_lines(path, head_line(client="1.128.0.0"))
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=CITY_DB, asn_db_path=ASN_DB, batch_size=10_000, commit_interval=3600
    )

    await service.start()
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.autonomous_system_number == 1221
    assert record.autonomous_system_organization == "Telstra Pty Ltd"


async def test_failed_asn_replacement_keeps_the_working_readers(tmp_path: Path, monkeypatch) -> None:
    from geometrikks.services.ingestion import service as ingestion_service

    path = tmp_path / "error.log"
    path.touch()
    asn_path = tmp_path / "GeoLite2-ASN.mmdb"
    shutil.copy(ASN_DB, asn_path)
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=CITY_DB, asn_db_path=asn_path, batch_size=10_000, commit_interval=3600
    )
    await service.start()
    old_lookups = service._lookups
    assert old_lookups is not None and old_lookups.asn_reader is not None
    asn_fingerprint = service._asn_fingerprint

    stat = asn_path.stat()
    os.utime(asn_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    real_create_reader = ingestion_service.create_reader

    def broken_asn(path: Path | str, locales: list[str] | None = None) -> Any:
        return None if Path(path) == asn_path else real_create_reader(path, locales)

    monkeypatch.setattr(ingestion_service, "create_reader", broken_asn)
    with capture_logs() as logs:
        await service.reload_readers()

    assert service.reload_failed
    assert service.readers_stale()
    assert service._lookups is old_lookups
    assert service._asn_fingerprint == asn_fingerprint
    assert any(log["event"] == "error_log_geoip_reload_failed" for log in logs)
    write_lines(path, head_line(client="1.128.0.0"))
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.autonomous_system_number == 1221


async def test_city_database_at_the_asn_path_keeps_the_working_readers(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    path.touch()
    asn_path = tmp_path / "GeoLite2-ASN.mmdb"
    shutil.copy(ASN_DB, asn_path)
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=CITY_DB, asn_db_path=asn_path, batch_size=10_000, commit_interval=3600
    )
    await service.start()
    old_lookups = service._lookups
    assert old_lookups is not None and old_lookups.asn_reader is not None
    asn_fingerprint = service._asn_fingerprint

    asn_path.unlink()
    shutil.copy(CITY_DB, asn_path)
    with capture_logs() as logs:
        await service.reload_readers()

    assert service.reload_failed
    assert service.readers_stale()
    assert service._lookups is old_lookups
    assert service._asn_fingerprint == asn_fingerprint
    assert [log["path"] for log in logs if log["event"] == "error_log_geoip_reload_failed"] == [str(asn_path)]
    write_lines(path, head_line(client="1.128.0.0"))
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.autonomous_system_number == 1221


async def test_city_database_at_the_asn_path_starts_without_asn(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    path.touch()
    asn_path = tmp_path / "GeoLite2-ASN.mmdb"
    shutil.copy(CITY_DB, asn_path)
    service, _flushed = make_service([file_input(path)], geoip_path=CITY_DB, asn_db_path=asn_path)

    with capture_logs() as logs:
        await service.start()

    [wrong_type] = [log for log in logs if log["event"] == "error_log_asn_database_wrong_type"]
    assert wrong_type["database_type"] == "GeoLite2-City"
    assert service._lookups is not None
    assert service._lookups.asn_reader is None
    assert service._lookups.asn is None
    await service.stop(timeout=5.0)


async def test_asn_database_at_the_city_path_starts_like_a_missing_city_file(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    path.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    shutil.copy(ASN_DB, city_path)
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=city_path, asn_db_path=ASN_DB, batch_size=10_000, commit_interval=3600
    )

    with capture_logs() as logs:
        await service.start()

    [wrong_type] = [log for log in logs if log["event"] == "error_log_city_database_wrong_type"]
    assert wrong_type["path"] == str(city_path)
    assert wrong_type["database_type"] == "GeoLite2-ASN"
    assert service._lookups is None
    assert service._city_fingerprint is None
    write_lines(path, head_line(client="81.2.69.142"))
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.country_code is None


async def test_asn_database_at_the_city_path_keeps_the_working_readers(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    path.touch()
    city_path = tmp_path / "GeoLite2-City.mmdb"
    shutil.copy(CITY_DB, city_path)
    error_input = file_input(path)
    service, flushed = make_service(
        [error_input], geoip_path=city_path, asn_db_path=ASN_DB, batch_size=10_000, commit_interval=3600
    )
    await service.start()
    old_lookups = service._lookups
    assert old_lookups is not None
    city_fingerprint = service._city_fingerprint
    asn_fingerprint = service._asn_fingerprint

    city_path.unlink()
    shutil.copy(ASN_DB, city_path)
    with capture_logs() as logs:
        await service.reload_readers()

    assert service.reload_failed
    assert service.readers_stale()
    assert service._lookups is old_lookups
    assert service._city_fingerprint == city_fingerprint
    assert service._asn_fingerprint == asn_fingerprint
    assert [log["path"] for log in logs if log["event"] == "error_log_geoip_reload_failed"] == [str(city_path)]
    assert [log["database_type"] for log in logs if log["event"] == "error_log_city_database_wrong_type"] == [
        "GeoLite2-ASN"
    ]
    write_lines(path, head_line(client="81.2.69.142"))
    await wait_until(lambda: error_input.lines_read == 1)
    await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.country_code == "GB"


async def test_reload_without_an_asn_file_succeeds(tmp_path: Path) -> None:
    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_service(
        [file_input(path)], geoip_path=CITY_DB, asn_db_path=tmp_path / "missing-asn.mmdb"
    )
    await service.start()
    assert service._lookups is not None and service._lookups.asn_reader is None

    await service.reload_readers()

    assert not service.reload_failed
    assert service._lookups is not None and service._lookups.asn_reader is None
    await service.stop(timeout=5.0)


async def test_json_error_sources_flush_immediately_without_holding_last_record() -> None:
    caddy_line = (
        '{"level":"error","ts":1796552130.5,"logger":"http.log.error",'
        '"msg":"dial tcp 192.0.2.5:8080: connect: connection refused",'
        '"err_trace":"reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",'
        '"request":{"client_ip":"203.0.113.9","method":"GET","uri":"/api","host":"app.example.com"}}'
    )
    source = MemorySource([caddy_line])
    error_input = ErrorLogInput(source=source, log_format="caddy-json", server="edge")
    service, flushed = make_service([error_input], batch_size=1, commit_interval=60.0)
    await service.start()
    try:
        await wait_until(lambda: len(all_lines(flushed)) == 1)
        assert error_input.last_record is None
    finally:
        await service.stop(timeout=5.0)
    [record] = all_lines(flushed)
    assert record.log_format == "caddy-json"
    assert record.source_timezone is None
    assert record.pid is None
    assert record.tid is None
    assert record.server == "edge"
    assert record.fields.upstream == "192.0.2.5:8080"


async def test_multiline_embedded_newline_entry_stitches_and_counts_sublines() -> None:
    collapsed = f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"
    source = MemorySource([collapsed])
    error_input = ErrorLogInput(source=source, log_format="nginx", server="edge")
    service, flushed = make_service([error_input], batch_size=10, commit_interval=0.05)
    await service.start()
    try:
        await wait_until(lambda: len(all_lines(flushed)) == 1)
    finally:
        await service.stop(timeout=5.0)
    assert error_input.lines_read == 3
    assert error_input.skipped == 0
    [record] = all_lines(flushed)
    assert record.fields.client_ip == "192.0.2.9"
    assert "stack traceback:" in record.raw_line


async def test_format_mismatch_warns_once_and_ignores_orphaned_lua_continuations() -> None:
    json_lines = [
        '{"level":"error","ts":1796552130.0,"logger":"http.log.error","msg":"boom"}'
        for _ in range(12)
    ]
    json_source = MemorySource(json_lines, label="/logs/caddy-error.log")
    json_input = ErrorLogInput(source=json_source, log_format="nginx", server="edge")
    service, _flushed = make_service([json_input], batch_size=10, commit_interval=0.05)
    with capture_logs() as logs:
        await service.start()
        try:
            await wait_until(lambda: json_input.skipped == 12)
        finally:
            await service.stop(timeout=5.0)
    warnings = [log for log in logs if log["event"] == "error_log_source_lines_skipped"]
    assert len(warnings) == 1
    assert warnings[0]["format"] == "nginx"
    assert "caddy-json" in warnings[0]["hint"]

    # Orphaned nginx Lua continuations (not JSON) do not trigger a format-mismatch warning.
    lua_orphans = [f"\t[C]: in function 'step_{idx}'" for idx in range(12)]
    orphan_source = MemorySource(lua_orphans, label="/logs/nginx-error.log")
    orphan_input = ErrorLogInput(source=orphan_source, log_format="nginx", server="edge")
    orphan_service, _flushed2 = make_service([orphan_input], batch_size=10, commit_interval=0.05)
    with capture_logs() as orphan_logs:
        await orphan_service.start()
        try:
            await wait_until(lambda: orphan_input.skipped == 12)
        finally:
            await orphan_service.stop(timeout=5.0)
    assert [log for log in orphan_logs if log["event"] == "error_log_source_lines_skipped"] == []


def test_loki_source_satisfies_error_line_source_protocol() -> None:
    from geometrikks.services.logsources import LokiSource

    source_a = LokiSource(url="http://loki:3100", query='{job="caddy"}', label="loki:1", server="edge")
    source_b = LokiSource(url="http://loki:3100", query='{job="traefik"}', label="loki:2", server="edge")
    error_input = ErrorLogInput(source=source_a, log_format="caddy-json", server="edge")
    assert error_input.source is source_a
    assert error_input.source.generation == 0
    source_a.generation = 1
    assert source_b.generation == 0


async def test_loki_source_ingests_nginx_multiline_and_isolates_separate_entries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx2

    from geometrikks.services.logsources import loki as loki_module
    from geometrikks.services.logsources.loki import LokiSource

    now_ns = 1_765_000_000_000_000_000
    monkeypatch.setattr(loki_module, "_now_ns", lambda: now_ns)
    delivered = False

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal delivered
        if delivered:
            return httpx2.Response(
                200, request=request, json={"status": "success", "data": {"resultType": "streams", "result": []}}
            )
        delivered = True
        multiline_entry = f"{LUA_HEAD}\n{TRACEBACK}\n{LUA_TAIL}"
        stray_access_line = '198.51.100.1 - - [04/Dec/2026:10:00:01 +0000] "GET / HTTP/1.1" 200 12 "-" "-"'
        return httpx2.Response(
            200,
            request=request,
            json={
                "status": "success",
                "data": {
                    "resultType": "streams",
                    "result": [
                        {
                            "stream": {"job": "nginx", "stream": "stderr"},
                            "values": [
                                [str(now_ns + 1), multiline_entry],
                                [str(now_ns + 2), stray_access_line],
                            ],
                        }
                    ],
                },
            },
        )

    source = LokiSource(
        url="http://loki:3100",
        query='{job="nginx", stream="stderr"}',
        label="loki-error:1",
        server="edge-loki",
        poll_interval=0.02,
        queries_env="LOKI_ERROR_LOG_QUERIES",
        unavailable_log_level="warning",
        transport=httpx2.MockTransport(handler),
    )
    error_input = ErrorLogInput(
        source=source,
        log_format="nginx",
        server="edge-loki",
        display_name=source.query,
    )
    service, flushed = make_service([error_input], batch_size=10, commit_interval=0.05)

    await service.start()
    try:
        await wait_until(lambda: len(all_lines(flushed)) == 1 and error_input.skipped == 1)
        stats = service.source_stats()
    finally:
        await service.stop(timeout=5.0)

    [record] = all_lines(flushed)
    assert record.server == "edge-loki"
    assert record.fields.client_ip == "192.0.2.9"
    assert "stack traceback:" in record.raw_line
    # Stray line arriving as a separate Loki entry must not attach to the earlier record.
    assert "198.51.100.1" not in record.raw_line
    assert stats == [
        ErrorSourceStats(
            name='{job="nginx", stream="stderr"}',
            available=True,
            reason=None,
            lines_read=4,
            skipped_lines=1,
            kind="loki",
            size_bytes=None,
        )
    ]


async def test_loki_source_ingests_caddy_and_traefik_json_and_tracks_outage_recovery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx2

    from geometrikks.services.logsources import loki as loki_module
    from geometrikks.services.logsources.loki import LokiSource

    now_ns = 1_765_000_000_000_000_000
    monkeypatch.setattr(loki_module, "_now_ns", lambda: now_ns)
    phase = {"step": 0}
    caddy_line = (
        '{"level":"error","ts":1796552130.0,"logger":"http.log.error","msg":"dial tcp 10.0.0.5:8080: '
        'connect: connection refused","err_trace":"reverseproxy.statusError","request":{"remote_ip":"198.51.100.9",'
        '"method":"GET","host":"app.example.com","uri":"/api"}}'
    )
    traefik_line = (
        '{"level":"error","time":"2026-12-04T10:00:00Z","message":"Unable to obtain ACME certificate",'
        '"routerName":"web@docker","serviceName":"backend@docker"}'
    )

    def handler(request: httpx2.Request) -> httpx2.Response:
        query = request.url.params["query"]
        if phase["step"] == 0:
            return httpx2.Response(503, request=request)
        if phase["step"] == 1:
            return httpx2.Response(400, request=request)
        if phase["step"] == 2:
            line = caddy_line if "caddy" in query else traefik_line
            return httpx2.Response(
                200,
                request=request,
                json={
                    "status": "success",
                    "data": {
                        "resultType": "streams",
                        "result": [{"stream": {"job": query}, "values": [[str(now_ns + 1), line]]}],
                    },
                },
            )
        return httpx2.Response(
            200, request=request, json={"status": "success", "data": {"resultType": "streams", "result": []}}
        )

    transport = httpx2.MockTransport(handler)
    caddy_source = LokiSource(
        url="http://loki:3100",
        query='{job="caddy"}',
        label="loki-error:1",
        server="edge-caddy",
        poll_interval=0.02,
        queries_env="LOKI_ERROR_LOG_QUERIES",
        unavailable_log_level="warning",
        transport=transport,
    )
    traefik_source = LokiSource(
        url="http://loki:3100",
        query='{job="traefik"}',
        label="loki-error:2",
        server="edge-traefik",
        poll_interval=0.02,
        queries_env="LOKI_ERROR_LOG_QUERIES",
        unavailable_log_level="warning",
        transport=transport,
    )
    service, flushed = make_service(
        [
            ErrorLogInput(source=caddy_source, log_format="caddy-json", server="edge-caddy", display_name=caddy_source.query),
            ErrorLogInput(source=traefik_source, log_format="traefik-json", server="edge-traefik", display_name=traefik_source.query),
        ],
        batch_size=10,
        commit_interval=0.05,
    )

    await service.start()
    try:
        await wait_until(lambda: all(s.reason == "unreachable" for s in service.source_stats()))
        phase["step"] = 1
        await wait_until(lambda: all(s.reason == "rejected" for s in service.source_stats()))
        phase["step"] = 2
        await wait_until(lambda: len(all_lines(flushed)) == 2)
        phase["step"] = 3
        stats = service.source_stats()
    finally:
        await service.stop(timeout=5.0)

    assert [(s.name, s.kind, s.available, s.reason, s.size_bytes) for s in stats] == [
        ('{job="caddy"}', "loki", True, None, None),
        ('{job="traefik"}', "loki", True, None, None),
    ]
    by_format = {record.log_format: record for record in all_lines(flushed)}
    assert by_format["caddy-json"].fields.client_ip == "198.51.100.9"
    assert by_format["traefik-json"].fields.context == "web@docker"


async def test_loki_skip_hints_name_loki_env_vars_and_line_filters() -> None:
    class FakeLokiSource(MemorySource):
        kind = "loki"

    # 1. Wrong shape (JSON fed into nginx): names LOKI_ERROR_LOG_FORMATS and includes query.
    wrong_shape_source = FakeLokiSource(
        ['{"level":"error","ts":1796552130.0,"logger":"http.log.error","msg":"boom"}' for _ in range(10)],
        label="loki-error:1",
    )
    wrong_shape_input = ErrorLogInput(
        source=wrong_shape_source, log_format="nginx", server="edge", display_name='{job="caddy"}'
    )
    # 2. Access lines fed into caddy-json: suggests LogQL line filter != "http.log.access".
    caddy_access_source = FakeLokiSource(
        ['{"level":"info","ts":1796552130.0,"logger":"http.log.access.log0","msg":"handled request"}' for _ in range(10)],
        label="loki-error:2",
    )
    caddy_access_input = ErrorLogInput(
        source=caddy_access_source, log_format="caddy-json", server="edge", display_name='{container="caddy"}'
    )
    # 3. Orphaned nginx continuations over Loki: warns about multiline shipper stage.
    orphan_source = FakeLokiSource([f"\t[C]: in function 'step_{idx}'" for idx in range(10)], label="loki-error:3")
    orphan_input = ErrorLogInput(
        source=orphan_source, log_format="nginx", server="edge", display_name='{job="nginx"}'
    )

    service, _flushed = make_service(
        [wrong_shape_input, caddy_access_input, orphan_input], batch_size=10, commit_interval=0.05
    )
    with capture_logs() as logs:
        await service.start()
        try:
            await wait_until(
                lambda: (
                    wrong_shape_input.skipped == 10
                    and caddy_access_input.skipped == 10
                    and orphan_input.skipped == 10
                )
            )
        finally:
            await service.stop(timeout=5.0)

    by_source = {
        log["source"]: log for log in logs if log["event"] == "error_log_source_lines_skipped"
    }
    assert set(by_source) == {"loki-error:1", "loki-error:2", "loki-error:3"}
    assert "LOKI_ERROR_LOG_FORMATS" in by_source["loki-error:1"]["hint"]
    assert by_source["loki-error:1"]["query"] == '{job="caddy"}'
    assert '!= "http.log.access"' in by_source["loki-error:2"]["hint"]
    assert "LOKI_ERROR_LOG_QUERIES" in by_source["loki-error:2"]["hint"]
    assert by_source["loki-error:2"]["query"] == '{container="caddy"}'
    assert "multiline" in by_source["loki-error:3"]["hint"]
    assert by_source["loki-error:3"]["query"] == '{job="nginx"}'

"""Unit tests for LogIngestionService — no database, fake repositories."""
from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Self, cast

import pytest
from geohash2 import encode
from geoip2.database import Reader

from geometrikks.domain.geo.models import GeoEvent, GeoLocation
from geometrikks.domain.logs.models import AccessLog, AccessLogDebug
from geometrikks.services.ingestion.lookups import GeoLookups
from geometrikks.services.ingestion.minute_counter import MinuteCounter
from geometrikks.services.ingestion.service import (
    ASN_DATABASE_TYPE,
    CITY_DATABASE_TYPE,
    FlushResult,
    FormatValidation,
    LogIngestionService,
    LogInput,
    UnavailableSource,
    open_reader_of_type,
)
from geometrikks.services.logparser.formats import FORMATS
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logparser.rejection import FormatRejection
from geometrikks.services.logparser.schemas import (
    ParsedAccessLog,
    ParsedGeoData,
    ParsedLogRecord,
)
from geometrikks.services.logsources import FileSource, SourceStatus
from tests.test_format_rejection import TRAEFIK_NUMERIC_CLIENT_HOST
from tests.test_logparser_formats import gjson

pytestmark = pytest.mark.anyio

GEOIP_DB_PATH = "tests/GeoLite2-City-Test.mmdb"
ASN_DB_PATH = "tests/GeoLite2-ASN-Test.mmdb"

# IPs present in the redistributable MaxMind test database (both resolve with lat/long)
TEST_DB_IPS = ["2.125.160.216", "81.2.69.142"]


def make_log_line(ip: str) -> str:
    """A line in the project's custom nginx log format (mirrors tests/valid_ipv4_log.txt)."""
    return (
        f'{ip} - - [03/Aug/2024:13:14:17 +0200]"GET /index.php HTTP/2.0" 200 1024"-" '
        f'example.com "-""0.002" "0.001""City" "CC"'
    )


class FakeExecuteResult:
    """Stands in for the Result of the ON CONFLICT DO NOTHING ... RETURNING execute()."""

    def __init__(self, value: int | None) -> None:
        self._value = value

    def scalar_one_or_none(self) -> int | None:
        return self._value


class FakeSession:
    """Models deferred-insert semantics: session.add() buffers, flush assigns
    ids, commit routes objects to the per-model `added` lists, rollback
    discards pending. Failure injection lives on FakeRepos (fail_next_commits,
    fail_flush_calls) since real integrity errors surface at flush/commit."""

    def __init__(self, repos: FakeRepos) -> None:
        self.repos = repos
        self.pending: list[Any] = []
        self.commits = 0
        self.rollbacks = 0
        self.flushes = 0
        self.closed = False

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *exc_info) -> None:
        self.closed = True

    def add(self, obj) -> None:
        self.pending.append(obj)

    def _assign_ids(self) -> None:
        for obj in self.pending:
            if getattr(obj, "id", None) is None:
                obj.id = FakeRepos.next_id()

    async def commit(self) -> None:
        if self.repos.fail_next_commits:
            self.repos.fail_next_commits -= 1
            raise RuntimeError(self.repos.commit_error_text)
        self.commits += 1
        self._assign_ids()
        for obj in self.pending:
            self.repos.route(obj)
        self.pending.clear()

    async def rollback(self) -> None:
        self.rollbacks += 1
        if self.repos.fail_next_rollbacks:
            self.repos.fail_next_rollbacks -= 1
            raise RuntimeError("simulated rollback error")
        self.pending.clear()

    async def flush(self) -> None:
        self.flushes += 1
        self.repos.flush_calls += 1
        if self.repos.flush_calls in self.repos.fail_flush_calls:
            raise RuntimeError("simulated integrity error at flush")
        self._assign_ids()

    async def execute(self, stmt: object) -> FakeExecuteResult:
        """Models the GeoLocation ON CONFLICT DO NOTHING insert.

        Conflict resolution itself is DB behaviour and is covered by the
        integration test; here the insert always "wins", reusing the same
        fail-injection counter as flush() since both represent the
        flush-time write that can raise an integrity error.
        """
        self.repos.flush_calls += 1
        if self.repos.flush_calls in self.repos.fail_flush_calls:
            raise RuntimeError("simulated integrity error at insert")
        location = GeoLocation(id=FakeRepos.next_id())
        self.pending.append(location)
        return FakeExecuteResult(location.id)


class FakeRepo:
    def __init__(self, session: FakeSession | None) -> None:
        self.session = session
        self.added: list[object] = []  # committed objects of this repo's model


class FakeGeoLocationRepo(FakeRepo):
    async def get_by_geohash(self, geohash: str):
        return None


class FakeRepos:
    """Stands in for IngestionRepos; shared `added` lists survive across flush sessions."""

    _id_counter = 0

    def __init__(self) -> None:
        self.sessions: list[FakeSession] = []
        self.geo_location = FakeGeoLocationRepo(None)
        self.geo_event = FakeRepo(None)
        self.access_log = FakeRepo(None)
        self.access_log_debug = FakeRepo(None)
        # failure injection: consumed by FakeSession
        self.fail_next_commits = 0
        self.commit_error_text = "simulated integrity error at commit"
        self.fail_next_rollbacks = 0
        self.fail_flush_calls: set[int] = set()  # 1-based flush call numbers
        self.flush_calls = 0

    @classmethod
    def next_id(cls) -> int:
        cls._id_counter += 1
        return cls._id_counter

    def route(self, obj) -> None:
        if isinstance(obj, GeoLocation):
            self.geo_location.added.append(obj)
        elif isinstance(obj, GeoEvent):
            self.geo_event.added.append(obj)
        elif isinstance(obj, AccessLog):
            self.access_log.added.append(obj)
        elif isinstance(obj, AccessLogDebug):
            self.access_log_debug.added.append(obj)

    def factory(self, session: FakeSession) -> FakeRepos:
        self.sessions.append(session)
        for repo in (self.geo_location, self.geo_event, self.access_log, self.access_log_debug):
            repo.session = session
        return self


def make_service(inputs: list[LogInput], **overrides) -> tuple[LogIngestionService, FakeRepos, list[FakeSession]]:
    repos = FakeRepos()
    sessions: list[FakeSession] = []

    def session_maker() -> FakeSession:
        session = FakeSession(repos)
        sessions.append(session)
        return session

    kwargs: dict[str, Any] = {
        "inputs": inputs,
        "session_maker": session_maker,
        "geoip_path": GEOIP_DB_PATH,
        "repos_factory": repos.factory,
        "server": "test-host",
        "batch_size": 100,
        "commit_interval": 0.2,
    }
    kwargs.update(overrides)
    return LogIngestionService(**kwargs), repos, sessions


def added_geo_events(repos: FakeRepos) -> list[GeoEvent]:
    return [cast(GeoEvent, geo_event) for geo_event in repos.geo_event.added]


def added_access_logs(repos: FakeRepos) -> list[AccessLog]:
    return [cast(AccessLog, access_log) for access_log in repos.access_log.added]


def added_debug_rows(repos: FakeRepos) -> list[AccessLogDebug]:
    return [cast(AccessLogDebug, debug_row) for debug_row in repos.access_log_debug.added]


async def wait_until(predicate, timeout: float = 30.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("condition not met within timeout")


class TailingFileSource(FileSource):
    """A FileSource that says when its start position is fixed.

    Once wait_ready has returned True, a line appended to the file is read,
    so a test that appends after ``wait_tailing`` cannot lose the line to a
    tail task that has not started yet.
    """

    def __init__(self, path: Path, poll_interval: float = 0.02) -> None:
        super().__init__(path, poll_interval=poll_interval)
        self.ready = asyncio.Event()

    async def wait_ready(self, stop: asyncio.Event) -> bool:
        is_ready = await super().wait_ready(stop)
        if is_ready:
            self.ready.set()
        return is_ready


async def wait_tailing(*log_inputs: LogInput, timeout: float = 30.0) -> None:
    for log_input in log_inputs:
        source = log_input.source
        assert isinstance(source, TailingFileSource)
        await asyncio.wait_for(source.ready.wait(), timeout)


def make_input(path: Path) -> LogInput:
    return LogInput(
        source=TailingFileSource(path),
        parser=LogParser(source_label=str(path), send_logs=True),
    )


def append_line(path: Path, line: str) -> None:
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


async def test_multi_file_tailing_ingests_from_all_sources(tmp_path: Path) -> None:
    """One tail task per file; records from every file reach the repositories.

    Tailers use production behavior (start_at_end=True), so files are created
    empty before start and lines are appended once each source's wait_ready has returned."""
    files = [tmp_path / "a.log", tmp_path / "b.log"]
    for f in files:
        f.write_text("", encoding="utf-8")

    inputs = [make_input(f) for f in files]
    service, _repos, sessions = make_service(inputs)

    await service.start(skip_validation=True)
    try:
        await wait_tailing(*inputs)
        for f, ip in zip(files, TEST_DB_IPS):
            append_line(f, make_log_line(ip))
        await wait_until(lambda: service.total_processed >= 2)
    finally:
        await service.stop(timeout=5.0)

    assert service.total_geo_records == 2
    assert service.total_log_records == 2
    # each parser handled exactly its own file
    assert [log_input.parser.parsed_lines for log_input in inputs] == [1, 1]
    assert any(s.commits for s in sessions)


async def test_stop_drains_queue_before_exit(tmp_path: Path) -> None:
    """Records already parsed are persisted on stop, not dropped."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    log_input = make_input(log_file)
    service, _repos, sessions = make_service([log_input], batch_size=1000, commit_interval=60.0)

    await service.start(skip_validation=True)
    await wait_tailing(log_input)
    for _ in range(20):
        append_line(log_file, make_log_line(TEST_DB_IPS[0]))
    # wait for the tailer to parse everything, then stop before any interval commit
    await wait_until(lambda: service.parsed_lines >= 20)
    await service.stop(timeout=5.0)

    assert service.total_processed == 20
    assert any(s.commits for s in sessions)  # final flush on stop


def _stop_failure_service() -> tuple[LogIngestionService, Any, Any]:
    from unittest.mock import MagicMock

    service, _repos, _sessions = make_service([])
    city_reader = MagicMock()
    asn_reader = MagicMock()
    service._stop_event = asyncio.Event()
    service._lookups = GeoLookups(
        reader=city_reader, asn_reader=asn_reader, city=lambda ip: None, asn=None
    )
    service.is_running = True
    return service, city_reader, asn_reader


@pytest.mark.parametrize("failure_type", [OSError, asyncio.CancelledError])
@pytest.mark.parametrize("shutting_down", [False, True])
async def test_reload_cleanup_failure_marks_stopped_ingestion_unless_shutting_down(
    failure_type, shutting_down: bool,
) -> None:
    service, city_reader, _ = _stop_failure_service()
    service.is_running = False
    stop_event = service._stop_event
    assert stop_event is not None
    async def consume_until_stopped() -> None:
        await stop_event.wait()

    service._ingestion_task = asyncio.create_task(consume_until_stopped())

    def fail_close() -> None:
        if shutting_down:
            service.disable_reloads()
        raise failure_type("reader cleanup failed")

    city_reader.close.side_effect = fail_close
    with pytest.raises(failure_type):
        await service.reload_readers()

    assert service.is_running is False
    assert service._ingestion_task is None
    assert service.unexpected_stop is (not shutting_down)


async def test_reload_restart_failure_marks_stopped_ingestion(monkeypatch) -> None:
    from unittest.mock import AsyncMock

    service, _, _ = _stop_failure_service()
    service.is_running = False
    stop_event = service._stop_event
    assert stop_event is not None
    async def consume_until_stopped() -> None:
        await stop_event.wait()

    service._ingestion_task = asyncio.create_task(consume_until_stopped())
    monkeypatch.setattr(service, "start", AsyncMock(side_effect=RuntimeError("restart failed")))

    with pytest.raises(RuntimeError, match="restart failed"):
        await service.reload_readers()

    assert service.is_running is False
    assert service.unexpected_stop is True


async def test_stop_cleans_up_before_propagating_completed_consumer_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    service, city_reader, asn_reader = _stop_failure_service()
    failure = RuntimeError("consumer failed")

    async def fail() -> None:
        raise failure

    task = asyncio.create_task(fail(), name="failed-consumer")
    service._ingestion_task = task
    await asyncio.sleep(0)
    assert task.done()

    with pytest.raises(RuntimeError) as caught:
        await service.stop(timeout=10.0)

    assert caught.value is failure
    city_reader.close.assert_called_once_with()
    asn_reader.close.assert_called_once_with()
    assert service._lookups is None
    assert service._ingestion_task is None
    assert service.is_running is False
    assert any(
        "ingestion_consumer_failed_during_stop" in record.getMessage()
        for record in caplog.records
    )
    await service.stop(timeout=1.0)


async def test_stop_distinguishes_consumer_timeout_error_from_shutdown_timeout(
    caplog: pytest.LogCaptureFixture,
) -> None:
    service, city_reader, asn_reader = _stop_failure_service()
    stop_event = service._stop_event
    assert stop_event is not None
    failure = TimeoutError("consumer timed out")

    async def fail_when_stopped() -> None:
        await stop_event.wait()
        raise failure

    task = asyncio.create_task(fail_when_stopped(), name="timed-out-consumer")
    service._ingestion_task = task

    with pytest.raises(asyncio.TimeoutError) as caught:
        await service.stop(timeout=10.0)

    assert caught.value is failure
    city_reader.close.assert_called_once_with()
    asn_reader.close.assert_called_once_with()
    assert service._lookups is None
    assert service._ingestion_task is None
    assert service.is_running is False
    assert not any(
        "did not stop gracefully" in record.getMessage()
        for record in caplog.records
    )
    assert any(
        "ingestion_consumer_failed_during_stop" in record.getMessage()
        for record in caplog.records
    )
    await service.stop(timeout=1.0)


async def test_stop_cancels_consumer_after_actual_shutdown_timeout() -> None:
    service, city_reader, asn_reader = _stop_failure_service()

    async def wait_forever() -> None:
        await asyncio.Event().wait()

    task = asyncio.create_task(wait_forever(), name="stuck-consumer")
    service._ingestion_task = task

    await service.stop(timeout=0.01)  # expected to expire: the consumer never returns

    assert task.cancelled()
    city_reader.close.assert_called_once_with()
    asn_reader.close.assert_called_once_with()
    assert service._lookups is None
    assert service._ingestion_task is None
    assert service.is_running is False


async def test_missing_file_does_not_block_other_tails(tmp_path: Path) -> None:
    """Waiting for a nonexistent log path does not block another file.

    DISABLE_WAIT=true (conftest) makes wait_for_path return immediately."""
    good = tmp_path / "good.log"
    good.write_text("", encoding="utf-8")
    missing = tmp_path / "missing.log"

    inputs = [make_input(missing), make_input(good)]
    service, _repos, _sessions = make_service(inputs)

    await service.start(skip_validation=True)
    try:
        await wait_tailing(inputs[1])
        append_line(good, make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: service.total_processed >= 1)
    finally:
        await service.stop(timeout=5.0)

    assert service.total_geo_records == 1


async def test_stop_ends_the_wait_for_a_missing_log_file(
    tmp_path: Path, monkeypatch
) -> None:
    """Shutdown does not wait out the missing-file timeout.

    With retries enabled the tail task sits in wait_for_path; before the stop
    event was threaded through, stop() waited its full timeout and then
    resorted to cancelling the task.
    """
    import geometrikks.services.logsources.file as file_module

    monkeypatch.setenv("DISABLE_WAIT", "false")
    missing = tmp_path / "missing.log"
    service, _repos, _sessions = make_service([make_input(missing)])
    waiting = asyncio.Event()
    real_wait_for_path = file_module.wait_for_path

    async def signalling_wait_for_path(*args, **kwargs) -> bool:
        waiting.set()
        return await real_wait_for_path(*args, **kwargs)

    monkeypatch.setattr(file_module, "wait_for_path", signalling_wait_for_path)

    await service.start(skip_validation=True)
    await asyncio.wait_for(waiting.wait(), timeout=30.0)

    started = time.monotonic()
    await service.stop(timeout=30.0)
    elapsed = time.monotonic() - started

    assert elapsed < 20.0, f"stop() took {elapsed:.1f}s waiting for a missing file"
    assert all(task.done() and not task.cancelled() for task in service._tail_tasks)


async def test_never_appeared_file_is_reported_missing_and_tailed_once_it_appears(
    tmp_path: Path,
) -> None:
    """A path absent at start stays in the tail loop and begins tailing later.

    DISABLE_WAIT=true (conftest) makes the grace wait return immediately.
    """
    missing = tmp_path / "missing.log"
    log_input = make_input(missing)
    service, _repos, _sessions = make_service([log_input])

    await service.start(skip_validation=True)
    try:
        await wait_until(lambda: not log_input.source.status().available)
        assert service.is_running
        assert service.missing_files == [str(missing)]

        missing.write_text("", encoding="utf-8")
        await wait_until(lambda: log_input.source.status().available)
        await wait_tailing(log_input)
        append_line(missing, make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: service.total_processed >= 1)
    finally:
        await service.stop(timeout=5.0)


async def test_failed_tail_task_stops_service_and_clears_is_running(
    tmp_path: Path, monkeypatch
) -> None:
    """The consumer stops when its only tail task fails."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")
    service, _repos, _sessions = make_service([make_input(log_file)])

    async def fail_tail(*_args: object) -> None:
        raise RuntimeError("simulated tail failure")

    monkeypatch.setattr(service, "_run_input", fail_tail)

    await service.start(skip_validation=True)
    try:
        await wait_until(lambda: not service.is_running)
        assert not service.is_task_running
        assert service.unexpected_stop is True
        with pytest.raises(RuntimeError, match="simulated tail failure"):
            await service._tail_tasks[0]
    finally:
        await service.stop(timeout=5.0)


async def test_graceful_stop_does_not_mark_ingestion_as_unexpectedly_stopped(
    tmp_path: Path,
) -> None:
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")
    service, _repos, _sessions = make_service([make_input(log_file)])

    await service.start(skip_validation=True)
    await service.stop(timeout=5.0)

    assert service.is_running is False
    assert service.unexpected_stop is False
    assert service.start_failure is None


async def test_missing_city_database_is_recorded_as_start_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import geometrikks.services.ingestion.service as service_module

    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: None)
    service, _repos, _sessions = make_service([])

    await service.start(skip_validation=True)

    assert service.is_running is False
    assert service.unexpected_stop is False
    assert service.start_failure == "geoip"


def test_open_reader_of_type_opens_a_database_of_the_expected_type() -> None:
    city_reader = open_reader_of_type(GEOIP_DB_PATH, CITY_DATABASE_TYPE, wrong_type_event="wrong_city")
    asn_reader = open_reader_of_type(ASN_DB_PATH, ASN_DATABASE_TYPE, wrong_type_event="wrong_asn")
    assert city_reader is not None and asn_reader is not None
    assert city_reader.city("81.2.69.142").country.iso_code == "GB"
    assert asn_reader.asn("1.128.0.0").autonomous_system_number == 1221
    city_reader.close()
    asn_reader.close()


def test_open_reader_of_type_rejects_another_database_type(monkeypatch: pytest.MonkeyPatch) -> None:
    from structlog.testing import capture_logs

    import geometrikks.services.ingestion.service as service_module

    closed: list[str] = []
    real_create_reader = service_module.create_reader

    def tracked_reader(path: Path | str, locales: list[str] | None = None) -> Reader | None:
        reader = real_create_reader(path, locales)
        assert reader is not None
        real_close = reader.close
        monkeypatch.setattr(reader, "close", lambda: (closed.append(str(path)), real_close())[1])
        return reader

    monkeypatch.setattr(service_module, "create_reader", tracked_reader)
    with capture_logs() as logs:
        reader = open_reader_of_type(ASN_DB_PATH, CITY_DATABASE_TYPE, wrong_type_event="wrong_city")

    assert reader is None
    assert closed == [ASN_DB_PATH]
    [wrong_type] = [log for log in logs if log["event"] == "wrong_city"]
    assert wrong_type["path"] == ASN_DB_PATH
    assert wrong_type["database_type"] == "GeoLite2-ASN"
    assert wrong_type["log_level"] == "warning"


def test_open_reader_of_type_returns_none_for_an_unreadable_file(tmp_path: Path) -> None:
    from structlog.testing import capture_logs

    with capture_logs() as logs:
        reader = open_reader_of_type(tmp_path / "missing.mmdb", CITY_DATABASE_TYPE, wrong_type_event="wrong_city")

    assert reader is None
    assert not [log for log in logs if log["event"] == "wrong_city"]


def test_open_reader_of_type_rejects_non_string_database_type(monkeypatch: pytest.MonkeyPatch) -> None:
    from unittest.mock import MagicMock

    from structlog.testing import capture_logs

    import geometrikks.services.ingestion.service as service_module

    fake_reader = MagicMock()
    fake_reader.metadata.return_value.database_type = None
    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: fake_reader)

    with capture_logs() as logs:
        reader = open_reader_of_type("fake.mmdb", CITY_DATABASE_TYPE, wrong_type_event="wrong_city")

    assert reader is None
    fake_reader.close.assert_called_once_with()
    [wrong_type] = [log for log in logs if log["event"] == "wrong_city"]
    assert wrong_type["database_type"] is None


def test_open_reader_of_type_closes_reader_when_metadata_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    from unittest.mock import MagicMock

    import geometrikks.services.ingestion.service as service_module

    fake_reader = MagicMock()
    fake_reader.metadata.side_effect = RuntimeError("bad metadata")
    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: fake_reader)

    with pytest.raises(RuntimeError, match="bad metadata"):
        open_reader_of_type("fake.mmdb", CITY_DATABASE_TYPE, wrong_type_event="wrong_city")

    fake_reader.close.assert_called_once_with()


async def test_wrong_type_city_database_is_recorded_as_start_failure() -> None:
    from structlog.testing import capture_logs

    service, _repos, _sessions = make_service([], geoip_path=ASN_DB_PATH, asn_db_path=ASN_DB_PATH)

    with capture_logs() as logs:
        await service.start(skip_validation=True)

    assert service.is_running is False
    assert service.unexpected_stop is False
    assert service.start_failure == "geoip"
    assert service._city_fingerprint is None
    assert service._asn_fingerprint is None
    assert service.readers_stale() is True
    [wrong_type] = [log for log in logs if log["event"] == "geoip_city_database_wrong_type"]
    assert wrong_type["path"] == ASN_DB_PATH
    assert wrong_type["database_type"] == "GeoLite2-ASN"
    assert wrong_type["expected"] == CITY_DATABASE_TYPE


async def test_wrong_type_asn_database_starts_without_asn_enrichment() -> None:
    from structlog.testing import capture_logs

    service, _repos, _sessions = make_service([], geoip_path=GEOIP_DB_PATH, asn_db_path=GEOIP_DB_PATH)

    with capture_logs() as logs:
        await service.start(skip_validation=True)
    try:
        assert service.is_running is True
        assert service.start_failure is None
        assert service._lookups is not None
        assert service._lookups.asn is None
        assert service._lookups.asn_reader is None
        assert service._asn_fingerprint is None
        assert service._lookups.city("81.2.69.142") is not None
        [wrong_type] = [log for log in logs if log["event"] == "geoip_asn_database_wrong_type"]
        assert wrong_type["path"] == GEOIP_DB_PATH
        assert wrong_type["database_type"] == "GeoLite2-City"
        assert wrong_type["expected"] == ASN_DATABASE_TYPE
    finally:
        await service.stop(timeout=5.0)


async def test_install_lookups_closes_both_readers_when_build_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import MagicMock

    import geometrikks.services.ingestion.service as service_module

    service, _repos, _sessions = make_service([], geoip_path=GEOIP_DB_PATH, asn_db_path=ASN_DB_PATH)
    city_reader = MagicMock()
    asn_reader = MagicMock()
    asn_reader.metadata.return_value.database_type = "GeoLite2-ASN"
    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: asn_reader)

    def fail_build(cls, *_args, **_kwargs):
        raise RuntimeError("build failed")

    monkeypatch.setattr(service_module.GeoLookups, "build", classmethod(fail_build))

    with pytest.raises(RuntimeError, match="build failed"):
        service._install_lookups(city_reader)

    city_reader.close.assert_called_once_with()
    asn_reader.close.assert_called_once_with()
    assert service._lookups is None
    assert service._city_fingerprint is None
    assert service._asn_fingerprint is None


async def test_last_record_at_tracks_ingestion_activity(tmp_path: Path) -> None:
    """last_record_at is None until a record is consumed, then a recent UTC
    timestamp (surfaced in /health as the last-event-ingested signal)."""
    from datetime import datetime

    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")
    log_input = make_input(log_file)
    service, _repos, _sessions = make_service([log_input])

    assert service.last_record_at is None
    await service.start(skip_validation=True)
    try:
        await wait_tailing(log_input)
        before = datetime.now(UTC)
        append_line(log_file, make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: service.total_processed >= 1)
        assert service.last_record_at is not None
        assert service.last_record_at >= before
        assert service.last_record_at.tzinfo is not None
    finally:
        await service.stop(timeout=5.0)


async def test_source_activity_is_independent_and_uses_processing_time(tmp_path: Path) -> None:
    paths = [tmp_path / name for name in ("a.log", "b.log")]
    for path in paths:
        path.write_text("", encoding="utf-8")
    first, second = [make_input(path) for path in paths]
    first.parser = LogParser(
        source_label=str(paths[0]), send_logs=True, ignore_ips=[TEST_DB_IPS[1]],
    )
    service, _repos, _sessions = make_service([first, second], commit_interval=60)
    assert first.last_read_at is None and first.last_parsed_at is None
    assert second.last_read_at is None and second.last_parsed_at is None

    await service.start(skip_validation=True)
    try:
        await wait_tailing(first, second)
        before = datetime.now(UTC)
        append_line(paths[0], make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: first.last_parsed_at is not None)
        parsed_at = first.last_parsed_at
        assert parsed_at is not None and parsed_at >= before
        assert first.last_read_at == parsed_at
        assert second.last_read_at is None and second.last_parsed_at is None
        assert service.written_records == 0

        append_line(paths[1], make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: second.last_parsed_at is not None)
        assert first.last_read_at == parsed_at
        assert first.last_parsed_at == parsed_at

        append_line(paths[0], "unmatched line")
        await wait_until(lambda: first.parser.skipped_lines == 1)
        unmatched_at = first.last_read_at
        assert unmatched_at is not None and unmatched_at > parsed_at
        assert first.last_parsed_at == parsed_at

        append_line(paths[0], make_log_line(TEST_DB_IPS[1]))
        await wait_until(lambda: first.parser.ignored_lines == 1)
        assert first.last_read_at is not None and first.last_read_at > unmatched_at
        assert first.last_parsed_at == parsed_at
    finally:
        await service.stop(timeout=5.0)


async def test_format_samples_do_not_count_as_source_activity(tmp_path: Path) -> None:
    path = tmp_path / "existing.log"
    path.write_text(make_log_line(TEST_DB_IPS[0]) + "\n", encoding="utf-8")
    log_input = make_input(path)
    service, _repos, _sessions = make_service([log_input])
    service._stop_event = asyncio.Event()

    assert (await service._format_validates(log_input)).outcome is FormatValidation.VALID
    assert log_input.last_read_at is None and log_input.last_parsed_at is None


async def test_mid_flight_file_deletion_flags_missing_and_recovers(tmp_path: Path, caplog) -> None:
    """Deleting a tailed file mid-flight must not spam warnings or kill the
    tailer: the source reports itself unavailable (surfaced as service.missing_files
    for /health), logs the disappearance once, keeps waiting, and resumes
    when the file reappears (new inode -> rotation reopen path)."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")
    log_input = make_input(log_file)
    service, _repos, _sessions = make_service([log_input])

    await service.start(skip_validation=True)
    try:
        await wait_tailing(log_input)
        append_line(log_file, make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: service.total_processed >= 1)

        log_file.unlink()
        await wait_until(lambda: not log_input.source.status().available)
        assert service.missing_files == [str(log_file)]
        assert service.is_running  # waiting for the file, not dead

        # Many poll intervals later the disappearance is still logged once.
        await asyncio.sleep(0.3)
        missing_logs = [
            r for r in caplog.records if "no longer exists" in r.getMessage()
        ]
        assert len(missing_logs) == 1

        # Reappearing file (new inode) resumes tailing and clears the flag.
        log_file.write_text("", encoding="utf-8")
        await wait_until(lambda: log_input.source.status().available)
        assert service.missing_files == []
        append_line(log_file, make_log_line(TEST_DB_IPS[1]))
        await wait_until(lambda: service.total_processed >= 2)
    finally:
        await service.stop(timeout=5.0)


class ListSource:
    """A source the service has never heard of: a fixed list of lines."""

    kind = "stub"

    def __init__(self, lines: list[str], label: str = "stub#0", server: str = "test-host") -> None:
        self.label = label
        self.server = server
        self._lines = lines
        self.available = True

    def status(self) -> SourceStatus:
        return SourceStatus(self.available, None if self.available else "down")

    async def wait_ready(self, stop: asyncio.Event) -> bool:
        return True

    async def recent_lines(self, count: int) -> list[str] | None:
        return self._lines[-count:]

    async def lines(self, stop: asyncio.Event):
        for line in self._lines:
            yield line
        await stop.wait()


def stub_input(lines: list[str], label: str = "stub#0", server: str = "test-host") -> LogInput:
    return LogInput(
        source=ListSource(lines, label, server),
        parser=LogParser(source_label=label, send_logs=True),
    )


def signal_first_sample(log_input: LogInput) -> asyncio.Event:
    """Set once format validation has sampled the source for the first time."""
    sampled = asyncio.Event()
    recent_lines = log_input.source.recent_lines

    async def recent_lines_then_signal(count: int) -> list[str] | None:
        lines = await recent_lines(count)
        sampled.set()
        return lines

    cast("Any", log_input.source).recent_lines = recent_lines_then_signal
    return sampled


async def test_records_carry_the_source_server() -> None:
    log_input = stub_input([make_log_line(TEST_DB_IPS[0])], server="vps-1")
    service, repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.total_processed >= 1)
    finally:
        await service.stop(timeout=5.0)

    assert {geo_event.server for geo_event in added_geo_events(repos)} == {"vps-1"}


async def test_an_empty_source_server_falls_back_to_the_service_default() -> None:
    log_input = stub_input([make_log_line(TEST_DB_IPS[0])], server="")
    service, repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.total_processed >= 1)
    finally:
        await service.stop(timeout=5.0)

    assert {geo_event.server for geo_event in added_geo_events(repos)} == {service.server}


async def test_live_events_carry_the_service_server_when_the_source_has_none() -> None:
    channels = _channels_stub()
    log_input = stub_input([make_log_line(TEST_DB_IPS[0])], server="")
    service, _repos, _sessions = make_service([log_input], channels=channels)

    await service.start()
    try:
        await wait_until(lambda: channels.publish.call_count >= 1)
    finally:
        await service.stop(timeout=5.0)

    event, _channel = channels.publish.call_args.args
    assert event["geo"]["server"] == service.server
    assert event["log"]["server"] == service.server


async def test_a_malformed_line_carries_the_source_server() -> None:
    log_input = stub_input(["total garbage\n"], server="vps-1")
    records: list[ParsedLogRecord] = []
    parse_line = log_input.parser.parse_line

    def capturing_parse_line(*args, **kwargs):
        record = parse_line(*args, **kwargs)
        if record is not None:
            records.append(record)
        return record

    cast("Any", log_input.parser).parse_line = capturing_parse_line
    service, _repos, _sessions = make_service([log_input])

    await service.start(skip_validation=True)
    try:
        await wait_until(lambda: len(records) >= 1)
    finally:
        await service.stop(timeout=5.0)

    assert {record.server for record in records} == {"vps-1"}


async def test_an_unknown_source_type_is_ingested() -> None:
    log_input = stub_input([make_log_line(ip) for ip in TEST_DB_IPS[:2]])
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.total_processed >= 2)
        assert log_input.parser.format is not None and log_input.parser.format.name == "nginx"
    finally:
        await service.stop(timeout=5.0)


class WritesDuringFormatCheck(FileSource):
    """Appends one line just before the first format sample, the way a
    web server writes its first request while the check is running."""

    def __init__(self, path: Path, line: str) -> None:
        super().__init__(path, poll_interval=0.01)
        self._line: str | None = line

    async def recent_lines(self, count: int) -> list[str]:
        if self._line is not None:
            with open(self.path, "a", encoding="utf-8") as fh:
                fh.write(self._line)
            self._line = None
        return await super().recent_lines(count)


async def test_the_line_that_ends_the_format_wait_is_ingested(tmp_path: Path) -> None:
    log_file = tmp_path / "access.log"
    log_file.write_text("", encoding="utf-8")
    source = WritesDuringFormatCheck(log_file, make_log_line(TEST_DB_IPS[0]) + "\n")
    log_input = LogInput(
        source=source,
        parser=LogParser(source_label=str(log_file), send_logs=True),
    )
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.total_processed >= 1)
    finally:
        await service.stop(timeout=5.0)


async def test_missing_files_lists_unavailable_source_labels() -> None:
    up, down = stub_input([], "stub#up"), stub_input([], "stub#down")
    cast(ListSource, down.source).available = False
    service, _repos, _sessions = make_service([up, down])

    assert service.missing_files == ["stub#down"]
    assert service.parsers == [up.parser, down.parser]


async def test_unavailable_sources_carry_kind_label_and_reason() -> None:
    up = stub_input([], label="stub#up")
    down = stub_input([], label="stub#down")
    cast(ListSource, down.source).available = False
    service, _repos, _sessions = make_service([up, down])

    assert service.unavailable_sources == [
        UnavailableSource(kind="stub", label="stub#down", reason="down")
    ]
    assert service.missing_files == ["stub#down"]


async def test_missing_file_is_reported_before_format_validation(tmp_path: Path) -> None:
    """Validation on (the production default): the file is still flagged."""
    missing = tmp_path / "missing.log"
    log_input = make_input(missing)
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.missing_files == [str(missing)])
        missing.write_text("", encoding="utf-8")
        await wait_until(lambda: service.missing_files == [])
    finally:
        await service.stop(timeout=5.0)


async def test_format_validation_returns_when_stop_requested(monkeypatch) -> None:
    """A stop ends the retry loop instead of blocking for the whole timeout.

    The empty source never validates, so with retries enabled the old blocking
    loop would have occupied a worker thread for the full timeout regardless
    of the stop event.
    """
    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = stub_input([])
    service, _repos, _sessions = make_service([log_input])
    service._stop_event = asyncio.Event()
    service._stop_event.set()

    started = time.monotonic()
    check = await service._format_validates(
        log_input, timeout_seconds=60.0, check_interval=30.0
    )
    assert check.outcome is FormatValidation.STOPPED
    assert time.monotonic() - started < 20.0  # well short of the 30 s interval


async def test_format_validation_wakes_on_stop_between_attempts(monkeypatch) -> None:
    """A stop arriving mid-wait ends the loop without sitting out the interval."""
    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = stub_input([])
    sampled = signal_first_sample(log_input)
    service, _repos, _sessions = make_service([log_input])
    stop_event = service._stop_event = asyncio.Event()

    async def stop_after_first_attempt() -> None:
        await sampled.wait()
        stop_event.set()

    started = time.monotonic()
    result, _ = await asyncio.gather(
        service._format_validates(log_input, timeout_seconds=60.0, check_interval=30.0),
        stop_after_first_attempt(),
    )
    assert result.outcome is FormatValidation.STOPPED
    assert time.monotonic() - started < 20.0  # well short of the 30 s interval


async def test_format_validation_retries_until_a_line_parses(monkeypatch) -> None:
    """A source with no lines that gains a valid one mid-wait still validates."""
    monkeypatch.setenv("DISABLE_WAIT", "false")
    lines: list[str] = []
    log_input = stub_input(lines)
    sampled = signal_first_sample(log_input)
    service, _repos, _sessions = make_service([log_input])
    service._stop_event = asyncio.Event()

    async def append_valid_line() -> None:
        await sampled.wait()
        lines.append(make_log_line(TEST_DB_IPS[0]))

    result, _ = await asyncio.gather(
        service._format_validates(log_input, timeout_seconds=30.0, check_interval=0.02),
        append_valid_line(),
    )
    assert result.outcome is FormatValidation.VALID


async def test_pinned_format_that_fails_validation_drops_access_logs() -> None:
    log_input = LogInput(
        source=ListSource(["not a log line\n"]),
        parser=LogParser(source_label="stub", send_logs=True, log_format="nginx"),
    )
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: log_input.parser.send_logs is False)
    finally:
        await service.stop(timeout=5.0)


async def test_source_that_cannot_sample_keeps_access_logs_with_a_pinned_format(monkeypatch) -> None:
    """A source with no way to show recent lines says nothing about the
    format: validation is skipped at once and the pinned format is kept."""

    class NoSampleSource(ListSource):
        async def recent_lines(self, count: int) -> None:
            return None

    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = LogInput(
        source=NoSampleSource([make_log_line(TEST_DB_IPS[0])], "stub#nosample"),
        parser=LogParser(
            source_label="stub#nosample", send_logs=True, log_format="nginx"
        ),
    )
    service, repos, _sessions = make_service([log_input])

    started = time.monotonic()
    await service.start()
    try:
        await wait_until(lambda: len(repos.access_log.added) == 1)
        assert time.monotonic() - started < 30.0  # not after the 60 s validation timeout
        assert log_input.parser.send_logs is True
    finally:
        await service.stop(timeout=5.0)


async def test_format_validation_with_no_lines_is_not_a_verdict(monkeypatch) -> None:
    """A source that stays empty for the whole wait has shown nothing to judge."""
    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = stub_input([])
    service, _repos, _sessions = make_service([log_input])
    service._stop_event = asyncio.Event()

    check = await service._format_validates(log_input, timeout_seconds=0.1, check_interval=0.02)

    assert check.outcome is FormatValidation.NO_LINES


async def test_format_validation_with_unparseable_lines_is_invalid(monkeypatch) -> None:
    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = stub_input(["not a log line\n"])
    service, _repos, _sessions = make_service([log_input])
    service._stop_event = asyncio.Event()

    check = await service._format_validates(log_input, timeout_seconds=0.1, check_interval=0.02)

    assert check.outcome is FormatValidation.INVALID


async def test_empty_source_with_a_pinned_format_keeps_access_logs() -> None:
    """A fresh install has an empty log file. Pinning the format must not
    cost it its access logs once the first line arrives."""

    class EmptyThenBusySource(ListSource):
        async def recent_lines(self, count: int) -> list[str] | None:
            return []

    log_input = LogInput(
        source=EmptyThenBusySource([make_log_line(TEST_DB_IPS[0])], "stub#fresh"),
        parser=LogParser(
            source_label="stub#fresh", send_logs=True, log_format="nginx"
        ),
    )
    service, repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: len(repos.access_log.added) == 1)
        assert log_input.parser.send_logs is True
    finally:
        await service.stop(timeout=5.0)


async def test_auto_format_that_is_not_detected_keeps_access_logs() -> None:
    """Auto mode with no parseable sample keeps sniffing; send_logs stays on."""
    log_input = stub_input(["not a log line\n"])
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: log_input.parser.skipped_lines >= 1)
        assert log_input.parser.send_logs is True
        assert log_input.parser.format is None
    finally:
        await service.stop(timeout=5.0)


async def test_unreadable_file_with_pinned_format_keeps_access_logs(tmp_path: Path, monkeypatch) -> None:
    """A file that cannot be read at startup shows on /health at once and
    does not cost the install its access logs once it becomes readable."""
    import aiofiles

    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")
    source = FileSource(log_file, poll_interval=0.02)
    parser = LogParser(source_label=str(log_file), send_logs=True, log_format="nginx")
    readable = {"yes": False}
    real_read_recent = source._read_recent
    real_open = aiofiles.open

    def read_recent(count: int) -> list[str]:
        if not readable["yes"]:
            raise PermissionError("not readable")
        return real_read_recent(count)

    def guarded_open(*args, **kwargs):
        if not readable["yes"]:
            raise PermissionError("not readable")
        return real_open(*args, **kwargs)

    monkeypatch.setattr(source, "_read_recent", read_recent)
    monkeypatch.setattr(aiofiles, "open", guarded_open)
    service, repos, _sessions = make_service([LogInput(source=source, parser=parser)])

    started = time.monotonic()
    await service.start()
    try:
        await wait_until(lambda: service.missing_files == [str(log_file)])
        assert time.monotonic() - started < 30.0  # not after the 60 s validation timeout
        assert parser.send_logs is True

        readable["yes"] = True
        await wait_until(lambda: service.missing_files == [])
        append_line(log_file, make_log_line(TEST_DB_IPS[0]))
        await wait_until(lambda: len(repos.access_log.added) == 1)
    finally:
        await service.stop(timeout=5.0)


def pinned_input(lines: list[str], log_format: str, label: str = "stub#0") -> LogInput:
    return LogInput(
        source=ListSource(lines, label),
        parser=LogParser(source_label=label, send_logs=True, log_format=log_format),
    )


def format_checked_service(log_inputs: list[LogInput]) -> LogIngestionService:
    service, _repos, _sessions = make_service(log_inputs)
    service._stop_event = asyncio.Event()
    return service


def only_rejection(service: LogIngestionService) -> FormatRejection:
    [rejected] = service.format_rejected_sources
    return rejected.rejection


async def test_pinned_format_mismatch_records_rejection_and_keeps_tailing(tmp_path: Path) -> None:
    path = tmp_path / "access.log"
    path.write_text(gjson(), encoding="utf-8")
    log_input = LogInput(
        source=TailingFileSource(path),
        parser=LogParser(source_label=str(path), send_logs=True, log_format="traefik-json"),
    )
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_tailing(log_input)
        await wait_until(lambda: service.format_rejected_sources != [])
        [rejected] = service.format_rejected_sources
        assert rejected.kind == "file"
        assert rejected.label == str(path)
        assert rejected.rejection.detected == "geometrikks-json"
        assert log_input.parser.send_logs is False

        before = log_input.last_read_at
        append_line(path, gjson().rstrip("\n"))
        await wait_until(
            lambda: log_input.last_read_at is not None and log_input.last_read_at != before
        )
        await asyncio.sleep(0.05)
        assert not any(task.done() for task in service._tail_tasks)
    finally:
        await service.stop(timeout=5.0)


async def test_locked_auto_parser_rejection_on_reload() -> None:
    log_input = stub_input([gjson()])
    log_input.parser.format = FORMATS["traefik-json"]
    service = format_checked_service([log_input])

    await service._await_format(log_input)

    rejection = only_rejection(service)
    assert rejection.auto is True
    assert rejection.format == "traefik-json"
    assert rejection.detected == "geometrikks-json"
    assert log_input.parser.send_logs is False


class SwappableSource(ListSource):
    """A ListSource whose lines can be replaced and whose samples are counted."""

    def __init__(self, lines: list[str], label: str = "stub#0") -> None:
        super().__init__(lines, label)
        self.samples = 0

    def replace_lines(self, lines: list[str]) -> None:
        self._lines = lines

    async def recent_lines(self, count: int) -> list[str] | None:
        self.samples += 1
        return await super().recent_lines(count)


async def test_reload_keeps_first_rejection() -> None:
    source = SwappableSource([gjson()])
    log_input = LogInput(
        source=source,
        parser=LogParser(source_label="stub#0", send_logs=True, log_format="traefik-json"),
    )
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_until(lambda: service.format_rejected_sources != [])
        first = only_rejection(service)

        source.replace_lines(["not a log line\n"])
        log_input.last_read_at = None
        await service._restart_for_reload()
        await wait_until(lambda: log_input.last_read_at is not None)

        assert source.samples == 2
        assert only_rejection(service) == first
        assert log_input.parser.send_logs is False
    finally:
        await service.stop(timeout=5.0)


async def test_last_non_empty_sample_is_used(monkeypatch) -> None:
    calls = 0

    async def lines_then_empty(count: int) -> list[str]:
        nonlocal calls
        calls += 1
        return [gjson()] if calls == 1 else [[], [" \n"]][calls % 2]

    monkeypatch.setenv("DISABLE_WAIT", "false")
    log_input = pinned_input([], "traefik-json")
    cast("Any", log_input.source).recent_lines = lines_then_empty
    service = format_checked_service([log_input])
    real_validates = service._format_validates

    async def short_validates(log_input: LogInput) -> Any:
        return await real_validates(log_input, timeout_seconds=0.1, check_interval=0.02)

    monkeypatch.setattr(service, "_format_validates", short_validates)

    await service._await_format(log_input)

    assert calls >= 2
    assert only_rejection(service).detected == "geometrikks-json"


@pytest.mark.parametrize("case", ["valid", "no_lines", "stopped"])
async def test_valid_no_lines_and_stopped_record_nothing(case: str, monkeypatch) -> None:
    lines = {
        "valid": [make_log_line(TEST_DB_IPS[0])],
        "no_lines": [],
        "stopped": ["not a log line\n"],
    }[case]
    log_input = pinned_input(lines, "nginx")
    service = format_checked_service([log_input])
    if case == "stopped":
        monkeypatch.setenv("DISABLE_WAIT", "false")
        assert service._stop_event is not None
        service._stop_event.set()

    await service._await_format(log_input)

    assert service.format_rejected_sources == []
    assert log_input.parser.format_rejection is None
    assert log_input.parser.send_logs is True


async def test_two_sources_one_rejected() -> None:
    matching = pinned_input([make_log_line(TEST_DB_IPS[0])], "nginx", label="stub#ok")
    mismatched = pinned_input([gjson()], "traefik-json", label="stub#bad")
    service = format_checked_service([matching, mismatched])

    await service._await_format(matching)
    await service._await_format(mismatched)

    [rejected] = service.format_rejected_sources
    assert (rejected.kind, rejected.label) == ("stub", "stub#bad")
    assert rejected.rejection.format == "traefik-json"
    assert rejected.rejection.detected == "geometrikks-json"
    assert rejected.rejection is mismatched.parser.format_rejection
    assert matching.parser.send_logs is True


async def test_odd_line_keeps_tailer_running(tmp_path: Path) -> None:
    path = tmp_path / "access.log"
    path.write_text(TRAEFIK_NUMERIC_CLIENT_HOST + "\n", encoding="utf-8")
    log_input = LogInput(
        source=TailingFileSource(path),
        parser=LogParser(source_label=str(path), send_logs=True, log_format="traefik-json"),
    )
    service, _repos, _sessions = make_service([log_input])

    await service.start()
    try:
        await wait_tailing(log_input)
        await wait_until(lambda: service.format_rejected_sources != [])

        before = log_input.last_read_at
        append_line(path, TRAEFIK_NUMERIC_CLIENT_HOST)
        await wait_until(
            lambda: log_input.last_read_at is not None and log_input.last_read_at != before
        )
        await asyncio.sleep(0.05)
        assert not any(task.done() for task in service._tail_tasks)
    finally:
        await service.stop(timeout=5.0)


async def test_loki_rejection_uses_source_label() -> None:
    class LokiLikeSource(ListSource):
        kind = "loki"

    log_input = LogInput(
        source=LokiLikeSource([gjson()], "loki:1"),
        parser=LogParser(
            source_label='loki:{job="x"}', send_logs=True, log_format="traefik-json"
        ),
    )
    service = format_checked_service([log_input])

    await service._await_format(log_input)

    [rejected] = service.format_rejected_sources
    assert rejected.kind == "loki"
    assert rejected.label == "loki:1"


async def test_rejection_is_logged_once() -> None:
    from structlog.testing import capture_logs

    log_input = pinned_input([gjson()], "traefik-json")
    service = format_checked_service([log_input])

    with capture_logs() as logs:
        await service._await_format(log_input)
        await service._await_format(log_input)

    rejected = [e for e in logs if e["event"] == "log_format_rejected"]
    assert len(rejected) == 1
    assert rejected[0]["source"] == "stub#0"


async def test_failed_input_is_logged_with_its_source() -> None:
    from structlog.testing import capture_logs

    class ExplodingSource(ListSource):
        async def lines(self, stop: asyncio.Event):
            raise RuntimeError("source broke")
            yield ""  # generator marker

    log_input = LogInput(
        source=ExplodingSource([], "stub#broken"),
        parser=LogParser(source_label="stub#broken", send_logs=True),
    )
    service, _repos, _sessions = make_service([log_input])

    with capture_logs() as logs:
        await service.start(skip_validation=True)
        await wait_until(lambda: not service.is_running)

    failures = [e for e in logs if e["event"] == "ingestion_input_failed"]
    assert len(failures) == 1 and failures[0]["source"] == "stub#broken"
    await service.stop(timeout=5.0)


async def test_each_flush_uses_a_fresh_session(tmp_path: Path) -> None:
    """Two flush cycles → two distinct sessions, each committed and closed."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, _repos, sessions = make_service(
        [make_input(log_file)], batch_size=1, commit_interval=60.0
    )
    await service.start(skip_validation=True)
    try:
        await wait_tailing(*service.inputs)
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: len(sessions) >= 1 and sessions[0].commits == 1)

        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[1]) + "\n")
        await wait_until(lambda: len(sessions) >= 2 and sessions[1].commits == 1)
    finally:
        await service.stop(timeout=5.0)

    assert all(s.closed for s in sessions[:2])
    assert sessions[0] is not sessions[1]


async def test_no_session_opened_while_idle(tmp_path: Path) -> None:
    """Idle service (no records) never opens a database session."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, _repos, sessions = make_service([make_input(log_file)], commit_interval=0.05)
    await service.start(skip_validation=True)
    await asyncio.sleep(0.3)  # several commit intervals with nothing to write
    await service.stop(timeout=5.0)

    assert sessions == []


async def test_start_twice_spawns_no_duplicate_tasks(tmp_path: Path) -> None:
    """Two back-to-back start() calls (no await in between) must not spawn a
    second set of tail tasks + consumer; the second call is a no-op."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, _repos, _sessions = make_service([make_input(log_file)])

    await service.start(skip_validation=True)
    await service.start(skip_validation=True)  # immediately again, no sleep in between

    # Check the actual running tasks, not just the service's own bookkeeping:
    # a buggy second start() reassigns service._tail_tasks to a fresh list,
    # which would make a len() check on it pass even though the first
    # generation of tasks is still alive and orphaned (untracked).
    all_task_names = [t.get_name() for t in asyncio.all_tasks() if not t.done()]
    tail_tasks = [n for n in all_task_names if n.startswith("log-tail:")]
    ingestion_tasks = [n for n in all_task_names if n == "log-ingestion"]
    assert len(tail_tasks) == 1, f"expected 1 tail task, found {tail_tasks}"
    assert len(ingestion_tasks) == 1, f"expected 1 ingestion task, found {ingestion_tasks}"
    assert len(service._tail_tasks) == 1

    await service.stop(timeout=5.0)


async def test_poison_record_evicts_uncommitted_location_from_cache(tmp_path: Path) -> None:
    """A failed batch commit evicts locations cached during that flush, so the
    next occurrence of the same geohash re-creates the row instead of
    poison-looping. (Inserts are deferred, so an FK/integrity error surfaces
    at commit.)"""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, repos, sessions = make_service(
        [make_input(log_file)], batch_size=1, commit_interval=60.0
    )

    # First batch commit fails (simulates FK/integrity error); later ones succeed
    repos.fail_next_commits = 1

    await service.start(skip_validation=True)
    try:
        await wait_tailing(*service.inputs)
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: any(s.rollbacks for s in sessions))

        # cache must NOT contain the geohash whose insert was rolled back
        assert service._location_cache == {}
        assert service._uncommitted_geohashes == set()

        # same IP again: location is re-created and the geo event lands this time
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: len(repos.geo_event.added) == 1)
    finally:
        await service.stop(timeout=5.0)

    # only the second attempt committed (first location+event were rolled back)
    assert len(repos.geo_location.added) == 1


async def test_rollback_evicts_all_uncommitted_geohashes_in_batch(tmp_path: Path) -> None:
    """Within one flush of a multi-record batch, a later record's failure must
    evict ALL uncommitted locations cached during that flush - not just its own.

    Record A (processed first) creates+caches a new location (uncommitted).
    Record B (same batch, different geohash) fails while flushing its own new
    location. The per-record rollback must also evict A's entry, or the next
    occurrence of A's geohash poison-loops on a location id that never made it
    to the database.
    """
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, repos, sessions = make_service(
        [make_input(log_file)], batch_size=2, commit_interval=60.0
    )

    # Location flushes: record A's succeeds (call 1), record B's fails
    # (call 2), the recovered record's succeeds again (call 3).
    repos.fail_flush_calls = {2}

    await service.start(skip_validation=True)
    try:
        await wait_tailing(*service.inputs)
        # Two different IPs -> two new geohashes, and both lines are appended
        # before batch_size(2) can be reached, so they land in ONE flush.
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
            fh.write(make_log_line(TEST_DB_IPS[1]) + "\n")
        await wait_until(lambda: any(s.rollbacks for s in sessions))

        # record A's cached-but-uncommitted location must be evicted too,
        # not just record B's.
        assert service._location_cache == {}
        assert service._uncommitted_geohashes == set()

        # a fresh occurrence of A's IP: location is re-created and the
        # event lands, proving no poison loop from a leftover cache entry.
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: service.parsed_lines >= 3)
    finally:
        await service.stop(timeout=5.0)

    assert sum(s.rollbacks for s in sessions) == 1
    # only the recovered record committed: A's event was discarded by the
    # rollback (deferred inserts), B's never landed at all
    assert len(repos.geo_event.added) == 1
    assert len(repos.geo_location.added) == 1


async def test_committed_locations_survive_in_cache_as_ids(tmp_path: Path) -> None:
    """After a successful commit the cache holds plain ids, and a repeat of the
    same geohash creates no second GeoLocation row."""
    log_file = tmp_path / "a.log"
    log_file.write_text("", encoding="utf-8")

    service, repos, sessions = make_service(
        [make_input(log_file)], batch_size=1, commit_interval=60.0
    )
    await service.start(skip_validation=True)
    try:
        await wait_tailing(*service.inputs)
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: any(s.commits for s in sessions))

        assert list(service._location_cache.values()) and all(
            isinstance(v, int) for v in service._location_cache.values()
        )
        assert service._uncommitted_geohashes == set()

        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(make_log_line(TEST_DB_IPS[0]) + "\n")
        await wait_until(lambda: len(repos.geo_event.added) == 2)
    finally:
        await service.stop(timeout=5.0)

    assert len(repos.geo_location.added) == 1  # second event reused the cached id


async def test_flush_records_writes_through_batch_machinery() -> None:
    """flush_records must reuse _flush_batch (cache + rollback semantics)."""
    service, _repos, sessions = make_service([])

    # Build ParsedLogRecord objects for TEST_DB_IPS
    # Using realistic geo data from the test database
    ts = datetime.now(UTC)
    records = [
        ParsedLogRecord(
            ip_address=TEST_DB_IPS[0],
            geo_data=ParsedGeoData(
                latitude=51.5142,
                longitude=-0.0931,
                geohash=encode(51.5142, -0.0931),
                country_code="GB",
                country_name="United Kingdom",
                state="England",
                state_code="ENG",
                city="London",
                postal_code="EC1A",
                timezone="Europe/London",
                timestamp=ts,
            ),
            access_log=ParsedAccessLog(
                timestamp=ts,
                ip_address=TEST_DB_IPS[0],
                remote_user=None,
                method="GET",
                url="/",
                http_version="HTTP/1.1",
                status_code=200,
                bytes_sent=1024,
                referrer=None,
                user_agent="test-agent",
                request_time=0.002,
                upstream_response_time=0.001,
                host="example.com",
                country_code="GB",
                country_name="United Kingdom",
                city="London",
            ),
            raw_line=make_log_line(TEST_DB_IPS[0]),
            is_malformed=False,
        ),
        ParsedLogRecord(
            ip_address=TEST_DB_IPS[1],
            geo_data=ParsedGeoData(
                latitude=51.4545,
                longitude=5.8520,
                geohash=encode(51.4545, 5.8520),
                country_code="NL",
                country_name="Netherlands",
                state="North Holland",
                state_code="NH",
                city="Amsterdam",
                postal_code="1000",
                timezone="Europe/Amsterdam",
                timestamp=ts,
            ),
            access_log=ParsedAccessLog(
                timestamp=ts,
                ip_address=TEST_DB_IPS[1],
                remote_user=None,
                method="POST",
                url="/api",
                http_version="HTTP/1.1",
                status_code=201,
                bytes_sent=512,
                referrer="https://example.com",
                user_agent="test-agent-2",
                request_time=0.003,
                upstream_response_time=0.002,
                host="api.example.com",
                country_code="NL",
                country_name="Netherlands",
                city="Amsterdam",
            ),
            raw_line=make_log_line(TEST_DB_IPS[1]),
            is_malformed=False,
        ),
    ]

    await service.flush_records(records)

    assert service.pending_records == 0
    assert len(sessions) == 1 and sessions[0].commits == 1
    assert service.total_processed == len(records)


def make_parsed_record(ip: str) -> ParsedLogRecord:
    """Minimal geo+log record (same field shape as the flush_records test data)."""
    ts = datetime.now(UTC)
    return ParsedLogRecord(
        ip_address=ip,
        geo_data=ParsedGeoData(
            latitude=51.5142, longitude=-0.0931, geohash=encode(51.5142, -0.0931),
            country_code="GB", country_name="United Kingdom", city="London",
            timestamp=ts,
        ),
        access_log=ParsedAccessLog(
            timestamp=ts, ip_address=ip, remote_user=None, method="GET",
            url="/", http_version="HTTP/1.1", status_code=200, bytes_sent=1024,
            referrer=None, user_agent="test-agent", request_time=0.002,
            upstream_response_time=None, host="example.com",
            country_code="GB", country_name="United Kingdom", city="London",
        ),
        raw_line=make_log_line(ip),
    )


def _geo_record(ip: str, longitude: float) -> ParsedLogRecord:
    geo = ParsedGeoData(
        latitude=51.5,
        longitude=longitude,
        geohash=encode(51.5, longitude, precision=5),
        country_code="GB",
        country_name="UK",
        timestamp=datetime.now(UTC),
        city="London",
    )
    return ParsedLogRecord(
        ip_address=ip,
        geo_data=geo,
        access_log=None,
        raw_line="x",
    )


async def test_commit_failure_counts_lost_records_once_and_success_does_not_increment(
    caplog: pytest.LogCaptureFixture,
) -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1

    with caplog.at_level("ERROR"):
        await service.flush_records([
            _geo_record(TEST_DB_IPS[0], -0.09),
            _geo_record(TEST_DB_IPS[1], -0.19),
        ])

    assert service.failed_batches == 1
    assert service.failed_records == 2
    assert any(
        "ingestion_batch_failed" in record.getMessage()
        for record in caplog.records
    )

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.29)])

    assert service.failed_batches == 1
    assert service.failed_records == 2


async def test_flush_records_returns_only_stored_records() -> None:
    service, repos, _sessions = make_service([])
    records = [_geo_record(TEST_DB_IPS[index % 2], -0.09 - index / 10) for index in range(3)]
    private = ParsedLogRecord(ip_address="192.168.1.5", geo_data=None, access_log=None, raw_line="x")

    repos.fail_next_commits = 1
    assert await service.flush_records([private, *records]) == FlushResult(stored=[], lost=3)

    repos.fail_flush_calls = {repos.flush_calls + 2}
    assert await service.flush_records([private, *records, private]) == FlushResult(stored=[records[2]], lost=2)

    repos.fail_flush_calls = {repos.flush_calls + 2}
    repos.fail_next_rollbacks = 1
    assert await service.flush_records(records) == FlushResult(stored=[], lost=3)


async def test_successful_commit_counts_written_records() -> None:
    service, _repos, _sessions = make_service([])
    before = datetime.now(UTC)

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
    ])

    assert service.written_records == 2
    assert service.last_written_at is not None
    assert before <= service.last_written_at <= datetime.now(UTC)


def _fixed_minute_counter(service: LogIngestionService, now: datetime) -> MinuteCounter:
    counter = MinuteCounter(clock=lambda: now)
    counter.start()
    service.minute_counter = counter
    return counter


async def test_committed_batch_adds_to_the_minute_counter() -> None:
    service, _repos, _sessions = make_service([])
    minute = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
    counter = _fixed_minute_counter(service, minute)

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
    ])

    assert counter.series(minute + timedelta(minutes=1)) == ([2], minute + timedelta(minutes=1))


async def test_failed_commit_adds_nothing_to_the_minute_counter() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1
    minute = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
    counter = _fixed_minute_counter(service, minute)

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert counter.series(minute + timedelta(minutes=1)) == ([0], minute + timedelta(minutes=1))


async def test_minute_counter_waits_for_a_start_that_opens_geoip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import geometrikks.services.ingestion.service as service_module

    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: None)
    service, _repos, _sessions = make_service([])
    later = datetime.now(UTC) + timedelta(minutes=5)

    await service.start(skip_validation=True)
    assert service.minute_counter.series(later) == ([], None)

    await service._restart_for_reload()
    assert service.is_running is False
    assert service.minute_counter.series(later) == ([], None)


async def test_minute_counter_starts_when_geoip_recovers(monkeypatch: pytest.MonkeyPatch) -> None:
    import geometrikks.services.ingestion.service as service_module

    real_create_reader = service_module.create_reader
    monkeypatch.setattr(service_module, "create_reader", lambda *_args, **_kwargs: None)
    service, _repos, _sessions = make_service([])
    await service.start(skip_validation=True)

    monkeypatch.setattr(service_module, "create_reader", real_create_reader)
    await service._restart_for_reload()
    # With no inputs the consumer task ends, and stops the counter, the first
    # time it runs, so read the series before anything awaits.
    try:
        assert service.is_running is True
        counts, until = service.minute_counter.series(datetime.now(UTC) + timedelta(minutes=2))
        assert counts
        assert until is not None
    finally:
        await service.stop()
    assert service.minute_counter.series(datetime.now(UTC) + timedelta(minutes=2)) == ([], None)


async def test_failed_commit_writes_nothing() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert (service.written_records, service.last_written_at) == (0, None)


async def test_batch_whose_every_record_failed_writes_nothing() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {1}

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert (service.written_records, service.last_written_at) == (0, None)


async def test_partly_failed_batch_counts_the_records_it_wrote() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {2}

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
        _geo_record(TEST_DB_IPS[0], -0.29),
    ])

    assert service.failed_records == 2
    assert service.written_records == 1


async def test_record_that_adds_no_row_is_not_written() -> None:
    service, _repos, _sessions = make_service([])
    record_without_rows = ParsedLogRecord(ip_address="10.0.0.5", geo_data=None, access_log=None, raw_line="x")

    await service.flush_records([record_without_rows])

    assert (service.written_records, service.last_written_at) == (0, None)


async def test_failed_batch_records_when_it_failed() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 2
    before = datetime.now(UTC)

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])
    await service.flush_records([_geo_record(TEST_DB_IPS[1], -0.19)])

    assert len(service.last_failed_batch_times) == 2
    assert all(before <= failed_at <= datetime.now(UTC) for failed_at in service.last_failed_batch_times)


async def test_failed_batch_records_last_error() -> None:
    service, repos, _sessions = make_service([])
    assert service.last_batch_error is None
    repos.fail_next_commits = 1
    before = datetime.now(UTC)

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert service.last_batch_error is not None
    assert "simulated" in service.last_batch_error.message
    assert len(service.last_batch_error.message) <= 500
    assert before <= service.last_batch_error.at <= datetime.now(UTC)


async def test_record_failure_records_last_error() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {1}

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert service.last_batch_error is not None
    assert "simulated integrity error" in service.last_batch_error.message


async def test_last_batch_error_names_the_type_when_the_message_is_empty() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1
    repos.commit_error_text = ""

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert service.last_batch_error is not None
    assert service.last_batch_error.message == "RuntimeError"


async def test_last_batch_error_is_truncated() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1
    repos.commit_error_text = "simulated " + "x" * 2000

    await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert service.last_batch_error is not None
    assert service.last_batch_error.message.startswith("simulated xxx")
    assert len(service.last_batch_error.message) == 500


async def test_later_record_failure_counts_earlier_rolled_back_candidates() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {2}

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
        _geo_record(TEST_DB_IPS[0], -0.29),
    ])

    assert service.failed_batches == 1
    assert service.failed_records == 2
    assert len(repos.geo_event.added) == 1


async def test_record_and_commit_failures_do_not_double_count_records() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {2}
    repos.fail_next_commits = 1

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
        _geo_record(TEST_DB_IPS[0], -0.29),
    ])

    assert service.failed_batches == 1
    assert service.failed_records == 3


async def test_multiple_record_failures_count_each_lost_record_once() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_flush_calls = {2, 4}

    await service.flush_records([
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
        _geo_record(TEST_DB_IPS[0], -0.29),
        _geo_record(TEST_DB_IPS[1], -0.39),
        _geo_record(TEST_DB_IPS[0], -0.49),
    ])

    assert service.failed_batches == 1
    assert service.failed_records == 4
    assert len(repos.geo_event.added) == 1


async def test_counters_finalize_when_commit_rollback_raises() -> None:
    service, repos, _sessions = make_service([])
    repos.fail_next_commits = 1
    repos.fail_next_rollbacks = 1

    with pytest.raises(RuntimeError, match="simulated rollback error"):
        await service.flush_records([_geo_record(TEST_DB_IPS[0], -0.09)])

    assert service.failed_batches == 1
    assert service.failed_records == 1
    assert service._location_cache == {}
    assert service._uncommitted_geohashes == set()


async def test_record_rollback_failure_drops_remainder_and_stops_session() -> None:
    channels = _channels_stub()
    service, repos, sessions = make_service([], channels=channels)
    repos.fail_flush_calls = {2}
    repos.fail_next_rollbacks = 1
    records = [
        _geo_record(TEST_DB_IPS[0], -0.09),
        _geo_record(TEST_DB_IPS[1], -0.19),
        _geo_record(TEST_DB_IPS[0], -0.29),
    ]

    await service.flush_records(records)

    assert service.failed_batches == 1
    assert service.failed_records == len(records)
    assert repos.flush_calls == 2
    assert sessions[0].commits == 0
    assert repos.geo_event.added == []
    assert len(repos.geo_event.added) + service.failed_records == len(records)
    assert sessions[0].closed is True
    channels.publish.assert_not_called()
    assert service._location_cache == {}
    assert service._uncommitted_geohashes == set()


def test_service_has_no_inprocess_subscriber_api() -> None:
    """The in-process fan-out (subscribe/unsubscribe/_subscribers) is gone;
    /ws/live now subscribes to the live_events channel instead. Post-commit
    delivery is covered by the channel-publish tests below."""
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused", server="myserver",
    )
    assert not hasattr(service, "subscribe")
    assert not hasattr(service, "unsubscribe")


def make_full_record(server: str) -> ParsedLogRecord:
    """A record with both geo_data and access_log (field values mirror
    tests/test_realtime_events.py's `_record`), stamped with `server`."""
    ts = datetime.now(UTC)
    return ParsedLogRecord(
        ip_address="203.0.113.7",
        geo_data=ParsedGeoData(
            latitude=51.5, longitude=-0.1, geohash="gcpvj0", country_code="GB",
            country_name="United Kingdom", timestamp=ts,
        ),
        access_log=ParsedAccessLog(
            timestamp=ts, ip_address="203.0.113.7", remote_user=None, method="GET",
            url="/index", http_version="HTTP/2.0", status_code=200, bytes_sent=10,
            referrer=None, user_agent=None, request_time=0.1,
            upstream_response_time=None, host="example.com",
            country_code="GB", country_name="United Kingdom", city="London",
        ),
        raw_line="raw",
        server=server,
    )

async def test_flush_records_stamps_the_service_server_on_a_bare_parser_record() -> None:
    """The import path: a LogParser with no source, flushed straight into the service."""
    parser = LogParser(source_label="import.log", send_logs=True)
    service, repos, _sessions = make_service([], server="import-host")
    reader = Reader(GEOIP_DB_PATH)
    try:
        lookups = GeoLookups.build(reader, None)
        record = parser.parse_line(make_log_line(TEST_DB_IPS[0]), lookups.city, lookups.asn)
    finally:
        reader.close()
    assert record is not None and record.server == ""

    await service.flush_records([record])

    assert {geo_event.server for geo_event in added_geo_events(repos)} == {"import-host"}
    assert {access_log.server for access_log in added_access_logs(repos)} == {"import-host"}


def _channels_stub():
    from unittest.mock import MagicMock
    return MagicMock()


def test_publish_sends_events_to_channel() -> None:
    from geometrikks.domain.realtime.events import LIVE_EVENTS_CHANNEL

    channels = _channels_stub()
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused",
        server="myserver", channels=channels,
    )
    record = make_full_record(server="vps-1")
    service._publish([record])
    assert channels.publish.call_count == 1  # one envelope per record
    event, channel = channels.publish.call_args.args
    assert channel == LIVE_EVENTS_CHANNEL
    assert event["type"] == "request"
    assert event["geo"]["server"] == "vps-1"
    assert event["log"]["server"] == "vps-1"


def test_publish_without_channels_is_silent_and_safe() -> None:
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused", server="myserver",
    )
    service._publish([make_full_record(server="vps-1")])  # must not raise


def test_publish_never_raises_into_ingestion() -> None:
    channels = _channels_stub()
    channels.publish.side_effect = RuntimeError("backend down")
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused",
        server="myserver", channels=channels,
    )
    service._publish([make_full_record(server="vps-1")])  # must not raise


async def test_channel_publish_only_after_successful_commit() -> None:
    """post-commit publish only — a rolled-back batch must not reach the channel
    (the same invariant the deleted in-process pubsub tests covered)."""
    channels = _channels_stub()
    service, repos, _sessions = make_service([], channels=channels)
    repos.fail_next_commits = 1
    await service.flush_records([make_parsed_record(TEST_DB_IPS[0])])
    assert channels.publish.call_count == 0


async def test_publish_blowup_after_commit_does_not_look_like_commit_failure(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """A record_to_event explosion happens strictly after `await
    session.commit()` succeeds, so it must not be caught by the
    commit-failure handler: no rollback, no cache eviction, and no
    misleading "Batch commit failed" log. `_publish` must swallow it instead."""
    import geometrikks.services.ingestion.service as service_module

    def boom(record: object) -> None:
        raise RuntimeError("record_to_event blew up")

    monkeypatch.setattr(service_module, "record_to_event", boom)

    channels = _channels_stub()
    service, _repos, sessions = make_service([], channels=channels)
    with caplog.at_level("ERROR"):
        await service.flush_records([make_parsed_record(TEST_DB_IPS[0])])

    assert sessions[0].commits == 1
    assert sessions[0].rollbacks == 0
    assert service._location_cache  # committed location must still be cached
    assert not any("Batch commit failed" in r.getMessage() for r in caplog.records)
    assert any("live publish failed; batch already committed" in r.getMessage() for r in caplog.records)


class TestAsnWiring:
    async def test_start_without_asn_db_still_starts(self, tmp_path):
        """A missing/broken ASN db must not stop ingestion from starting."""
        service = LogIngestionService(
            inputs=[],
            session_maker=cast(Any, lambda: None),
            geoip_path=GEOIP_DB_PATH,
            asn_db_path=tmp_path / "missing-asn.mmdb",
        )
        await service.start(skip_validation=True)
        try:
            assert service.is_running is True
        finally:
            await service.stop(timeout=1.0)

    async def test_input_task_hands_an_asn_lookup_to_the_parser(self):
        """start() must open an ASN reader and parse lines with its lookup."""
        captured: dict[str, Any] = {}

        class FakeParser:
            def parse_line(self, line, lookup, asn_lookup=None):
                captured["asn_lookup"] = asn_lookup

        service = LogIngestionService(
            inputs=[LogInput(source=ListSource(["x\n"]), parser=cast(Any, FakeParser()))],
            session_maker=cast(Any, lambda: None),
            geoip_path=GEOIP_DB_PATH,
            asn_db_path="tests/GeoLite2-ASN-Test.mmdb",
        )
        await service.start(skip_validation=True)
        try:
            await wait_until(lambda: "asn_lookup" in captured)
            assert captured["asn_lookup"] is not None
        finally:
            await service.stop(timeout=1.0)

    async def test_stop_closes_readers(self):
        service = LogIngestionService(
            inputs=[],
            session_maker=cast(Any, lambda: None),
            geoip_path=GEOIP_DB_PATH,
            asn_db_path="tests/GeoLite2-ASN-Test.mmdb",
        )
        await service.start(skip_validation=True)
        assert service._lookups is not None and service._lookups.asn_reader is not None
        await service.stop(timeout=1.0)
        assert service._lookups is None


async def test_debug_rows_record_the_format_that_parsed_the_line() -> None:
    log_input = stub_input([make_log_line(TEST_DB_IPS[0])])
    service, repos, _sessions = make_service([log_input], store_debug_lines=True)

    await service.start()
    try:
        await wait_until(lambda: len(repos.access_log_debug.added) >= 1)
    finally:
        await service.stop(timeout=5.0)

    assert {debug_row.log_format for debug_row in added_debug_rows(repos)} == {"nginx"}


async def test_create_debug_entry_copies_context_from_access_log() -> None:
    service, repos, _ = make_service([])
    record = make_parsed_record("203.0.113.7")
    record.is_malformed = True
    record.log_format = "traefik-json"
    await service.flush_records([record])

    (access_log,) = added_access_logs(repos)
    (entry,) = added_debug_rows(repos)
    assert access_log.id is not None
    assert entry.access_log_id == access_log.id
    assert entry.log_timestamp == access_log.timestamp
    assert entry.ip_address == "203.0.113.7"
    assert entry.method == "GET"
    assert entry.url == "/"
    assert entry.host == "example.com"
    assert entry.status_code == 200
    assert entry.country_code == "GB"
    assert entry.country_name == "United Kingdom"
    assert entry.city == "London"
    assert entry.user_agent == "test-agent"
    assert entry.log_format == "traefik-json"


async def test_create_debug_entry_leaves_context_null_when_unlinked() -> None:
    service, repos, _ = make_service([])
    record = ParsedLogRecord(ip_address=None, geo_data=None, access_log=None, raw_line="junk", is_malformed=True)
    await service.flush_records([record])

    (entry,) = added_debug_rows(repos)
    assert entry.access_log_id is None
    assert entry.log_timestamp is None
    assert entry.ip_address is None
    assert entry.status_code is None

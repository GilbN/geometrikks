"""Log ingestion service - handles persistence via repositories.

This service orchestrates:
- Log parsing via LogParser
- Geographic data persistence via GeoLocationRepository and GeoEventRepository
- Access log persistence via AccessLogRepository
- Debug log persistence via AccessLogDebugRepository

All database operations go through repositories for consistency and testability.
Analytics aggregation is handled automatically by TimescaleDB continuous aggregates,

"""
from __future__ import annotations

import asyncio
import enum
import os
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

from geoip2.database import Reader
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.domain.geo.models import GeoEvent, GeoLocation
from geometrikks.domain.geo.repositories import (
    GeoEventRepository,
    GeoLocationRepository,
)
from geometrikks.domain.geo.utils import make_point
from geometrikks.domain.instances.schemas import ERROR_MESSAGE_MAX_CHARS
from geometrikks.domain.logs.models import AccessLog, AccessLogDebug
from geometrikks.domain.logs.repositories import (
    AccessLogDebugRepository,
    AccessLogRepository,
)
from geometrikks.domain.realtime.events import (
    LIVE_EVENTS_CHANNEL,
    encode_guard,
    record_to_event,
)
from geometrikks.lib.advisories import ONGOING_FAILED_BATCHES
from geometrikks.lib.geoip import (
    ALLOWED_GEOIP_LOCALES,
    ASN_DATABASE_TYPE,
    CITY_DATABASE_TYPE,
    GEOIP_LOCALES_DEFAULT,
    Provider,
    reader_matches,
)
from geometrikks.lib.utils import retries_disabled, sleep_unless_stopped
from geometrikks.server.logging import get_logger
from geometrikks.services.ingestion.minute_counter import MinuteCounter
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logparser.rejection import FormatRejection
from geometrikks.services.logparser.schemas import (
    ParsedAccessLog,
    ParsedGeoData,
    ParsedLogRecord,
)
from geometrikks.services.logsources import LogSource

from .lookups import GeoLookups

if TYPE_CHECKING:
    from litestar.channels import ChannelsPlugin


logger = get_logger(__name__)


class FormatValidation(enum.Enum):
    """What sampling a source said about its log format."""

    VALID = "valid"
    INVALID = "invalid"
    STOPPED = "stopped"
    # The three below mean there was nothing to judge. Their values are the
    # ``reason`` on the log_format_validation_skipped event.
    NO_LINES = "no_lines"
    SAMPLING_UNSUPPORTED = "sampling_unsupported"
    SOURCE_UNAVAILABLE = "source_unavailable"


@dataclass(frozen=True, slots=True)
class FormatCheck:
    """A format check's outcome and the last non-empty sample it saw."""

    outcome: FormatValidation
    sample: list[str]


@dataclass(slots=True)
class LogInput:
    """One source of raw lines and the parser that interprets them."""

    source: LogSource
    parser: LogParser
    last_read_at: datetime | None = None
    last_parsed_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class UnavailableSource:
    kind: str
    label: str
    reason: str | None


@dataclass(frozen=True, slots=True)
class FormatRejectedSource:
    kind: str
    label: str
    rejection: FormatRejection


@dataclass(frozen=True, slots=True)
class FlushResult:
    """What one flush did with its records.

    A record that adds no row on purpose, such as an ignored private IP, is
    in neither.
    """

    stored: list[ParsedLogRecord]
    lost: int


@dataclass(frozen=True, slots=True)
class BatchError:
    """The most recent write failure, kept for the heartbeat payload."""

    message: str
    at: datetime


@dataclass
class IngestionRepos:
    """The four repositories used by one flush cycle, all bound to the same session."""

    geo_location: GeoLocationRepository
    geo_event: GeoEventRepository
    access_log: AccessLogRepository
    access_log_debug: AccessLogDebugRepository

    @classmethod
    def from_session(cls, session: AsyncSession) -> IngestionRepos:
        return cls(
            geo_location=GeoLocationRepository(session=session),
            geo_event=GeoEventRepository(session=session),
            access_log=AccessLogRepository(session=session),
            access_log_debug=AccessLogDebugRepository(session=session),
        )


type FileFingerprint = tuple[int, int, int, int]


def stat_fingerprint(path: Path | str | None) -> FileFingerprint | None:
    """(st_dev, st_ino, st_mtime_ns, st_size) of path; None when absent or unreadable.

    The downloader replaces the mmdb atomically (tmp.replace), so a refreshed
    file always carries a new inode; an out-of-band replacement does too.
    """
    if not path:
        return None
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_size)


def create_reader(path: Path|str, locales: list[str] | None = None) -> Reader|None:
    """Create a GeoIP2 Reader instance."""
    if any(loc not in ALLOWED_GEOIP_LOCALES for loc in locales or []):
        logger.warning(
            "Unmatched GeoIp2 locale found. Allowed are '%s', defaulting to 'en'",
            ALLOWED_GEOIP_LOCALES,
        )
        locales: list[str] = GEOIP_LOCALES_DEFAULT
    try:
        return Reader(path, locales=locales)
    except Exception:
        logger.exception("Failed to create GeoIP2 Reader for path: %s", path)
        return None


def open_reader_of_type(
    path: Path | str,
    expected: str,
    locales: list[str] | None = None,
    *,
    wrong_type_event: str,
    provider: Provider = "maxmind",
) -> Reader | None:
    """Open a GeoIP2 database, or None when it does not open or holds another database type.

    Any MaxMind database opens fine as a Reader, and only its lookups fail, so a
    database whose type does not contain ``expected`` is closed and logged as
    ``wrong_type_event``.
    """
    reader = create_reader(path, locales)
    if reader is None:
        return None
    try:
        matches = reader_matches(reader, expected, provider)
        database_type = reader.metadata().database_type
    except BaseException:
        reader.close()
        raise
    if matches:
        return reader
    reader.close()
    logger.warning(wrong_type_event, path=str(path), database_type=database_type, expected=expected)
    return None


def open_asn_reader(path: Path | str, *, wrong_type_event: str, provider: Provider = "maxmind") -> Reader | None:
    """Open the optional ASN database, or None when it is missing or unusable. Never raises an Exception."""
    if stat_fingerprint(path) is None:
        return None
    try:
        return open_reader_of_type(path, ASN_DATABASE_TYPE, wrong_type_event=wrong_type_event, provider=provider)
    except Exception:
        logger.exception("geoip_asn_database_unreadable", path=str(path))
        return None


def refresh_asn_reader(
    path: Path | str,
    current: Reader | None,
    fingerprint: FileFingerprint | None,
    *,
    wrong_type_event: str,
    provider: Provider = "maxmind",
) -> tuple[Reader | None, FileFingerprint | None]:
    """The ASN reader to use from now on, and the fingerprint of the file it has open.

    ``current`` comes back when its file is unchanged or the new file is unusable. The fingerprint
    then still differs from the file on disk, so the next refresh tries again.
    """
    # Before the open: a file swapped in while it opens must still read as stale.
    on_disk = stat_fingerprint(path)
    if current is not None and on_disk == fingerprint:
        return current, fingerprint
    reader = open_asn_reader(path, wrong_type_event=wrong_type_event, provider=provider)
    if reader is not None:
        return reader, on_disk
    if current is None:
        return None, None
    if on_disk is not None and fingerprint is not None and on_disk[:2] == fingerprint[:2]:
        # Overwritten in place: the open reader maps these same broken bytes.
        logger.warning("geoip_asn_reader_dropped", path=str(path))
        return None, None
    logger.warning("geoip_asn_reader_kept", path=str(path))
    return current, fingerprint


class LogIngestionService:
    """Orchestrates log parsing and persistence.

    Uses repositories for all database operations.
    Handles batching, caching, and background task lifecycle.

    Example:
        service = LogIngestionService(
            inputs=inputs,
            session_maker=session_maker,
        )
        await service.start()
        # ... later ...
        await service.stop()
    """

    def __init__(
        self,
        inputs: list[LogInput],
        session_maker: Callable[[], AsyncSession],
        geoip_path: Path|str,
        locales: list[str] | None = None,
        asn_db_path: Path | str | None = None,
        *,
        provider: Provider = "maxmind",
        repos_factory: Callable[[AsyncSession], IngestionRepos] = IngestionRepos.from_session,
        server: str = "localhost",
        batch_size: int = 100,
        commit_interval: float = 5.0,
        store_debug_lines: bool = False,
        queue_maxsize: int = 10_000,
        channels: ChannelsPlugin | None = None,
    ) -> None:
        """Initialize the log ingestion service.

        Args:
            inputs: One LogInput per log source.
            session_maker: Callable producing a fresh AsyncSession per flush.
            geoip_path: Path|str, GeoIP2 database file path.
            locales: GeoIP2 locales to use for lookups.
            asn_db_path: Optional GeoLite2-ASN database path; None or an
                unreadable file means requests ingest without ASN enrichment.
            repos_factory: Builds the IngestionRepos bundle from a session.
            server: Fallback server name for records whose source has none.
                Records read from a source carry the source's server name,
                and imported records get this one when they are stored.
            batch_size: Maximum records before forced commit.
            commit_interval: Maximum seconds between commits.
            store_debug_lines: If True, store all raw lines in debug table.
            queue_maxsize: Maximum size of the shared record queue.
            channels: When set, committed records are additionally published
                to the live_events channel. None (the importer path) publishes
                nothing.
        """
        self.inputs: list[LogInput] = inputs
        self.server: str = server
        self._session_maker = session_maker
        self._repos_factory = repos_factory
        self._batch: list[ParsedLogRecord] = []
        self.geoip_path: Path|str = geoip_path
        self.provider = provider
        self.locales: list[str] | None = locales
        self.asn_db_path: Path | str | None = asn_db_path
        self.batch_size: int = batch_size
        self.commit_interval: int | float = commit_interval
        self.store_debug_lines: bool = store_debug_lines
        self._queue_maxsize: int = queue_maxsize
        self._channels: ChannelsPlugin | None = channels
        self.publish_dropped: int = 0
        self.failed_batches: int = 0
        self.failed_records: int = 0
        self.last_batch_error: BatchError | None = None
        self.written_records: int = 0
        self.last_written_at: datetime | None = None
        self.minute_counter = MinuteCounter()
        self.last_failed_batch_times: deque[datetime] = deque(maxlen=ONGOING_FAILED_BATCHES)

        # In-memory cache: geohash -> committed (or pending-commit) GeoLocation id.
        # Ids cached since the last successful commit are tracked so a rollback
        # can evict them (their rows never landed -> FK poison otherwise).
        self._location_cache: dict[str, int] = {}
        self._uncommitted_geohashes: set[str] = set()
        self._cache_maxsize = 10_000

        # Background task management. The readers are stored so stop() can
        # release their mmaps; reload_readers() swaps in fresh ones for a
        # refreshed database file.
        self._lookups: GeoLookups | None = None
        # What the open readers actually have mmapped; readers_stale() compares
        # these against the files on disk. None means "no reader open".
        self._city_fingerprint: FileFingerprint | None = None
        self._asn_fingerprint: FileFingerprint | None = None
        self._skip_validation: bool = False
        self._reloads_enabled: bool = True
        self._stop_event: asyncio.Event | None = None
        self._ingestion_task: asyncio.Task[None] | None = None
        self._queue: asyncio.Queue[ParsedLogRecord] | None = None
        self._tail_tasks: list[asyncio.Task[None]] = []
        self.is_running: bool = False
        # A service can be constructed successfully while its asynchronous
        # consumer later stops because every tailer exited or a persistence
        # error escaped. Keep that signal separate from ``is_running`` so
        # health can distinguish an unexpected runtime stop from a deliberate
        # disabled/DB-degraded startup or normal teardown.
        self.unexpected_stop: bool = False
        self.start_failure: str | None = None

        # Statistics
        self.total_processed: int = 0
        self.total_geo_records: int = 0
        self.total_log_records: int = 0
        self.total_debug_records: int = 0
        # Wall-clock of the most recent consumed record (live tail or import);
        # /health surfaces it as the "is data actually flowing" signal.
        self.last_record_at: datetime | None = None

    @property
    def pending_records(self) -> int:
        """Records buffered in memory awaiting the next flush."""
        return len(self._batch)

    @property
    def is_task_running(self) -> bool:
        """Return True if ingestion task is running."""
        return self._ingestion_task is not None and not self._ingestion_task.done()

    async def start(self, *, skip_validation: bool = False) -> None:
        """Start one task per log source and the ingestion consumer."""
        if self.is_running:
            logger.warning("Ingestion already running")
            return

        self._skip_validation = skip_validation
        self.unexpected_stop = False
        self.start_failure = None

        if not (reader := self._open_city_reader()):
            self.start_failure = "geoip"
            logger.error(
                "Cannot start ingestion: no usable GeoIP2 City database at %s",
                self.geoip_path,
            )
            # No reader open: readers_stale() reads a usable file appearing
            # later as stale, so the geoip-refresh job can start ingestion
            # without a process restart (geo-degraded recovery).
            self._city_fingerprint = None
            self._asn_fingerprint = None
            return

        self._install_lookups(reader)
        self.minute_counter.start()

        # Set synchronously (before any `await`/task scheduling) so a second
        # start() called back-to-back sees is_running=True immediately; it
        # otherwise only flips inside _run_ingestion's task body, which hasn't
        # been scheduled yet when this call returns, letting two rapid start()
        # calls both pass the guard and spawn duplicate tail tasks + consumer.
        self.is_running = True

        self._stop_event = asyncio.Event()
        self._queue = asyncio.Queue(maxsize=self._queue_maxsize)

        self._tail_tasks = []
        for log_input in self.inputs:
            self._tail_tasks.append(
                asyncio.create_task(
                    self._run_input(log_input, skip_validation),
                    name=f"log-tail:{log_input.source.label}",
                )
            )

        self._ingestion_task = asyncio.create_task(
            self._run_ingestion(), name="log-ingestion"
        )
        logger.info(
            "Started log ingestion service (%d sources, batch_size=%d, commit_interval=%.1fs)",
            len(self.inputs),
            self.batch_size,
            self.commit_interval,
        )

    def server_for(self, log_input: LogInput) -> str:
        """Server name stamped on this input's records, falling back to the service default."""
        return log_input.source.server or self.server

    async def _run_input(self, log_input: LogInput, skip_validation: bool) -> None:
        """Read one source, pushing parsed records onto the shared queue."""
        assert self._queue is not None and self._stop_event is not None
        stop = self._stop_event
        try:
            if not await log_input.source.wait_ready(stop):
                return
            if not skip_validation:
                await self._await_format(log_input)
                if stop.is_set():
                    # Stopped while waiting for a parseable line; say nothing about
                    # the format, the loop below would exit immediately anyway.
                    return
            async for line in log_input.source.lines(stop):
                log_input.last_read_at = datetime.now(UTC)
                lookups = self._lookups
                if lookups is None:
                    break  # stop() released the readers; this task is on its way out
                record = log_input.parser.parse_line(line, lookups.city, lookups.asn)
                if record is None:
                    continue  # ignored IP
                if record.ip_address is not None:
                    log_input.last_parsed_at = log_input.last_read_at
                record.server = self.server_for(log_input)
                await self._queue.put(record)
        except Exception:
            logger.exception("ingestion_input_failed", source=log_input.source.label)
            raise

    async def _await_format(self, log_input: LogInput) -> None:
        """Lock the parser's format from the source's newest lines, or degrade."""
        assert self._stop_event is not None
        logger.debug("Validating log format of %s", log_input.source.label)
        check = await self._format_validates(log_input)
        outcome = check.outcome
        if outcome is FormatValidation.VALID or self._stop_event.is_set():
            return
        if outcome is not FormatValidation.INVALID:
            # Nothing was sampled, so there is nothing to hold against the
            # configured format: an empty file on a fresh install would
            # otherwise lose its access logs for the life of the process.
            logger.info(
                "log_format_validation_skipped",
                source=log_input.source.label,
                reason=outcome.value,
            )
            return
        parser = log_input.parser
        if parser.log_format_setting == "auto" and parser.format is None:
            logger.warning(
                "Log format not detected yet for %s; will sniff incoming lines",
                log_input.source.label,
            )
        else:
            parser.reject_format(check.sample)

    async def _format_validates(
        self,
        log_input: LogInput,
        timeout_seconds: float = 60.0,
        check_interval: float = 1.0,
    ) -> FormatCheck:
        """Retry the format check until it passes, times out, the source
        reports itself unavailable, or a stop is requested.

        For a ``FileSource`` each attempt offloads the blocking read to a
        worker thread (``source.recent_lines``), but the waiting between
        attempts happens here on the event loop. A thread handed to
        ``asyncio.to_thread`` cannot be cancelled, so retrying inside the
        thread (the previous behaviour) kept the process busy for the full
        timeout after shutdown had been requested: the awaiting task raised
        ``CancelledError`` immediately while the thread kept sleeping, and the
        interpreter could not finish exiting until it returned. This is
        reachable whenever a tailed file exists but is empty or in an
        unrecognised format, which is the normal state of a fresh install
        before the web server writes its first line.

        Args:
            log_input: The source to sample and the parser to lock.
            timeout_seconds: Maximum seconds to keep retrying.
            check_interval: Seconds between attempts.

        Returns:
            The outcome and the last non-empty sample. The outcome is VALID
            once a sampled line parses, INVALID when the wait ran out and
            lines were sampled but none parsed, STOPPED on a stop request, and
            NO_LINES, SAMPLING_UNSUPPORTED or SOURCE_UNAVAILABLE when there
            was nothing to judge.
        """
        assert self._stop_event is not None
        stop = self._stop_event
        sample: list[str] = []

        def checked(outcome: FormatValidation) -> FormatCheck:
            return FormatCheck(outcome=outcome, sample=sample)

        async def attempt() -> FormatValidation:
            nonlocal sample
            lines = await log_input.source.recent_lines(3)
            if lines and any(line.strip() for line in lines):
                sample = lines
            if lines is None:
                return FormatValidation.SAMPLING_UNSUPPORTED
            if log_input.parser.lock_format_from(lines):
                return FormatValidation.VALID
            if not log_input.source.status().available:
                return FormatValidation.SOURCE_UNAVAILABLE
            return FormatValidation.INVALID if lines else FormatValidation.NO_LINES

        if retries_disabled():
            return checked(await attempt())

        deadline = time.monotonic() + timeout_seconds
        saw_lines = False
        while True:
            if stop.is_set():
                return checked(FormatValidation.STOPPED)
            outcome = await attempt()
            if outcome not in (FormatValidation.INVALID, FormatValidation.NO_LINES):
                return checked(outcome)
            saw_lines = saw_lines or outcome is FormatValidation.INVALID
            if time.monotonic() >= deadline:
                if not saw_lines:
                    return checked(FormatValidation.NO_LINES)
                logger.error(
                    "Timeout of %.0f seconds reached validating the log format of %s",
                    timeout_seconds,
                    log_input.source.label,
                )
                return checked(FormatValidation.INVALID)
            if await sleep_unless_stopped(check_interval, stop):
                return checked(FormatValidation.STOPPED)

    def _close_readers(self, lookups: GeoLookups) -> BaseException | None:
        """Close the readers that the current lookups do not use and log each failure.

        Returns the failure to raise: a cancellation or interpreter exit wins
        over an ordinary error, otherwise the first one.
        """
        failure: BaseException | None = None
        current = self._lookups if self._lookups is not lookups else None
        in_use = (current.reader, current.asn_reader) if current is not None else ()
        for reader, reader_name in (
            (lookups.reader, "city"),
            (lookups.asn_reader, "asn"),
        ):
            if reader is None or any(reader is used for used in in_use):
                continue
            try:
                reader.close()
            except BaseException as e:
                if failure is None or (
                    isinstance(failure, Exception) and not isinstance(e, Exception)
                ):
                    failure = e
                logger.exception(
                    "ingestion_reader_close_failed",
                    reader=reader_name,
                    error=str(e),
                )
        return failure

    async def stop(self, timeout: float = 10.0) -> None:
        """Stop the ingestion gracefully.

        Args:
            timeout: Seconds to wait before force-cancelling.
        """
        if not self._stop_event or not self._ingestion_task:
            return

        self._stop_event.set()

        if self._tail_tasks:
            _done, pending = await asyncio.wait(self._tail_tasks, timeout=timeout)
            for task in pending:
                logger.warning("Tail task %s did not stop gracefully, cancelling", task.get_name())
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

        consumer_task = self._ingestion_task
        _done, pending = await asyncio.wait({consumer_task}, timeout=timeout)
        if pending:
            logger.warning("Ingestion did not stop gracefully, cancelling")
            consumer_task.cancel()

        consumer_failure: BaseException | None = None
        try:
            await consumer_task
        except asyncio.CancelledError:
            pass
        except BaseException as e:
            consumer_failure = e
            logger.error(
                "ingestion_consumer_failed_during_stop",
                error=str(e),
                error_type=type(e).__name__,
            )
        finally:
            self.is_running = False
            self.minute_counter.stop()

        # Every task that used the readers is done; release their mmaps.
        cleanup_failure: BaseException | None = None
        if self._lookups is not None:
            cleanup_failure = self._close_readers(self._lookups)
            self._lookups = None

        self._ingestion_task = None

        logger.info(
            "Stopped log ingestion service. Total processed: %d", self.total_processed
        )
        if consumer_failure is not None:
            raise consumer_failure
        if cleanup_failure is not None:
            raise cleanup_failure

    def readers_stale(self) -> bool:
        """True when a database file on disk differs from what the readers opened.

        Covers this process's own download, an out-of-band replacement (e.g.
        an external geoipupdate), and the recovery case where a reader failed
        to open but a usable file has since appeared.
        """
        if stat_fingerprint(self.geoip_path) != self._city_fingerprint:
            return True
        if self.asn_db_path is None:
            return False
        return stat_fingerprint(self.asn_db_path) != self._asn_fingerprint

    def disable_reloads(self) -> None:
        """Called by lifecycle teardown before stop(): a mid-flight
        geoip-refresh job must not restart the tail tasks during shutdown."""
        self._reloads_enabled = False

    async def reload_readers(self) -> None:
        """Open fresh readers (and lookup caches) for a replaced database
        file and swap them in. The sources keep running.

        City and ASN are independent: a file that does not open leaves the
        reader it would have replaced."""
        if not self._reloads_enabled:
            return
        if not self.is_running or self._lookups is None:
            await self._restart_for_reload()
            return

        reader = self._open_city_reader()
        if reader is None:
            # The City fingerprint stays as it is, so the next refresh run retries.
            logger.error("geoip_reader_reload_failed", path=str(self.geoip_path))
        old = self._install_lookups(reader)
        if old is None:
            return
        # No await may sit between _install_lookups() and this close.
        # parse_line is synchronous, so with none, no input task can be
        # inside a lookup on the old readers.
        close_failure = self._close_readers(old)
        if close_failure is not None and not isinstance(close_failure, Exception):
            raise close_failure  # cancellation or interpreter exit: not ours to swallow
        self._log_readers_reloaded(old)

    def _open_city_reader(self) -> Reader | None:
        return open_reader_of_type(
            self.geoip_path,
            CITY_DATABASE_TYPE,
            self.locales,
            provider=self.provider,
            wrong_type_event="geoip_city_database_wrong_type",
        )

    def _install_lookups(self, new_city_reader: Reader | None) -> GeoLookups | None:
        """Refresh the optional ASN reader, make the bundle current and record
        what is now open. Returns the bundle it replaced, or None.

        ``new_city_reader`` is None when the City file did not open on a
        reload; the current City reader stays then.
        """
        old = self._lookups
        old_asn_reader = old.asn_reader if old is not None else None
        city_reader = new_city_reader or (old.reader if old is not None else None)
        assert city_reader is not None
        asn_reader, asn_fingerprint = old_asn_reader, self._asn_fingerprint
        try:
            if self.asn_db_path:
                asn_reader, asn_fingerprint = refresh_asn_reader(
                    self.asn_db_path,
                    old_asn_reader,
                    self._asn_fingerprint,
                    provider=self.provider,
                    wrong_type_event="geoip_asn_database_wrong_type",
                )
                if asn_reader is None:
                    logger.warning(
                        "ASN enrichment unavailable: no usable GeoLite2-ASN database at %s",
                        self.asn_db_path,
                    )
            if new_city_reader is None and asn_reader is old_asn_reader:
                return None
            lookups = GeoLookups.build(city_reader, asn_reader)
        except BaseException:
            try:
                if new_city_reader is not None:
                    new_city_reader.close()
            finally:
                if asn_reader is not None and asn_reader is not old_asn_reader:
                    asn_reader.close()
            raise
        self._lookups = lookups
        if new_city_reader is not None:
            self._city_fingerprint = stat_fingerprint(self.geoip_path)
        self._asn_fingerprint = asn_fingerprint
        return old

    @property
    def city_loaded(self) -> bool:
        return self.is_running and self._lookups is not None

    @property
    def city_replacement_failed(self) -> bool:
        return self.city_loaded and self._city_fingerprint != stat_fingerprint(self.geoip_path)

    @property
    def reader_builds(self) -> tuple[int, int | None] | None:
        return self._lookups.builds if self.is_running and self._lookups else None

    @property
    def asn_loaded(self) -> bool:
        """Whether new records get ASN data."""
        return self.is_running and self._lookups is not None and self._lookups.asn_reader is not None

    def _log_readers_reloaded(self, old: GeoLookups | None = None) -> None:
        current = self._lookups
        if current is None:
            return
        city_reloaded = old is None or current.reader is not old.reader
        asn_reloaded = current.asn_reader is not None and (old is None or current.asn_reader is not old.asn_reader)
        if city_reloaded or asn_reloaded:
            logger.info("geoip_readers_reloaded", city_reloaded=city_reloaded, asn_reloaded=asn_reloaded)

    async def _restart_for_reload(self) -> None:
        """Ingestion is not running (no reader ever opened, or the consumer
        died): bring the whole pipeline up on the current files."""
        try:
            await self.stop()
            if not self._reloads_enabled:  # shutdown began while draining
                return
            await self.start(skip_validation=self._skip_validation)
        except (Exception, asyncio.CancelledError):
            # Reload stops the consumer intentionally, but a failed reload can
            # leave ingestion stopped for the rest of this process's lifetime.
            if self._reloads_enabled and not self.is_running:
                self.unexpected_stop = True
            raise
        if self._lookups is not None:  # start() logs its own failure path
            self._log_readers_reloaded()

    async def _run_ingestion(self) -> None:
        """Consume parsed records from the shared queue, flushing batches to fresh sessions."""
        assert self._queue is not None and self._stop_event is not None
        last_commit: float = time.monotonic()
        try:
            while True:
                # Exit once every producer is done and the queue is drained.
                # This covers graceful stop() and the case where all tail
                # tasks died on their own after unexpected failures;
                # without the latter, is_running would stay True forever and
                # /health would keep reporting a healthy ingestion.
                if self._queue.empty() and all(
                    task.done() for task in self._tail_tasks
                ):
                    if not self._stop_event.is_set():
                        logger.error(
                            "All log source tasks have exited; stopping ingestion "
                            "(no sources are being read)"
                        )
                    break

                # Cap the wait so the loop re-checks the stop condition promptly;
                # otherwise stop() would block up to commit_interval or force-cancel.
                timeout = max(0.05, self.commit_interval - (time.monotonic() - last_commit))
                timeout = min(timeout, 0.25)
                try:
                    record = await asyncio.wait_for(self._queue.get(), timeout=timeout)
                except TimeoutError:
                    record = None

                if record is not None:
                    self._batch.append(record)
                    self.last_record_at = datetime.now(UTC)

                now = time.monotonic()
                if len(self._batch) >= self.batch_size or (
                    self._batch and (now - last_commit) >= self.commit_interval
                ):
                    await self._flush_batch()
                    last_commit = now

        except asyncio.CancelledError:
            logger.info("Ingestion cancelled")
            raise
        except Exception:
            logger.exception("Ingestion loop error")
            raise
        finally:
            if self._batch:
                try:
                    await self._flush_batch()
                except Exception:
                    logger.exception("Final flush failed")
            # ``stop()`` sets the event before waiting for this task. If the
            # consumer reaches this point without that signal, the service
            # died on its own and health should expose an operator advisory.
            if not self._stop_event.is_set():
                self.unexpected_stop = True
            self.is_running = False
            self.minute_counter.stop()

    async def _process_record(self, record: ParsedLogRecord, repos: IngestionRepos, flushed: dict[str, int]) -> bool:
        """Process a single parsed record within the current flush session.

        Returns whether the record added a row: an ignored private IP without
        access logs adds none.
        """
        access_log_model: AccessLog | None = None
        added_row = False

        if record.geo_data and record.ip_address:
            location_id: int | None = await self._get_or_create_location(record.geo_data, repos)
            if location_id is not None:
                geo_event = GeoEvent(
                    timestamp=record.geo_data.timestamp,
                    ip_address=record.ip_address,
                    server=record.server or self.server,
                    location_id=location_id,
                    accuracy_radius_km=record.geo_data.accuracy_radius_km,
                    autonomous_system_number=record.geo_data.autonomous_system_number,
                    autonomous_system_organization=record.geo_data.autonomous_system_organization,
                )
                # Plain session.add: repo.add() flushes + refreshes per call
                # (2 DB round trips per record), which caps throughput at a few
                # hundred records/s. Deferring to the batch commit lets
                # SQLAlchemy bulk-insert the whole batch (insertmanyvalues).
                repos.geo_event.session.add(geo_event)
                added_row = True
                self.total_geo_records += 1
                flushed["geo"] += 1

        if record.access_log:
            access_log_model = self._to_access_log_model(
                record.access_log,
                log_format=record.log_format,
                server=record.server or self.server,
            )
            repos.access_log.session.add(access_log_model)
            added_row = True
            self.total_log_records += 1
            flushed["log"] += 1

        if self.store_debug_lines or record.is_malformed:
            if await self._create_debug_entry(record, access_log_model, repos):
                added_row = True
            self.total_debug_records += 1
            flushed["debug"] += 1

        self.total_processed += 1
        return added_row

    async def _get_or_create_location(self, geo_data: ParsedGeoData, repos: IngestionRepos) -> int | None:
        """Return the GeoLocation id for this geohash, creating the row if needed."""
        if (cached_id := self._location_cache.get(geo_data.geohash)) is not None:
            return cached_id

        if len(self._location_cache) >= self._cache_maxsize:
            evicted = next(iter(self._location_cache))
            self._location_cache.pop(evicted)
            self._uncommitted_geohashes.discard(evicted)

        if existing := await repos.geo_location.get_by_geohash(geo_data.geohash):
            self._location_cache[geo_data.geohash] = existing.id
            return existing.id

        # Two instances sharing a DB can race this insert; ON CONFLICT
        # DO NOTHING + re-select resolves the loser to the winner's row
        # instead of poisoning the whole batch with a unique violation.
        # Postgres blocks a conflicting insert until the concurrent
        # transaction resolves, so the re-select sees the winner's row.
        stmt = (
            pg_insert(GeoLocation)
            .values(
                geohash=geo_data.geohash,
                latitude=geo_data.latitude,
                longitude=geo_data.longitude,
                country_code=geo_data.country_code,
                country_name=geo_data.country_name,
                state=geo_data.state,
                state_code=geo_data.state_code,
                city=geo_data.city,
                postal_code=geo_data.postal_code,
                timezone=geo_data.timezone,
                geographic_point=make_point(geo_data.latitude, geo_data.longitude),
            )
            .on_conflict_do_nothing(index_elements=["geohash"])
            .returning(GeoLocation.id)
        )
        new_id: int | None = (await repos.geo_location.session.execute(stmt)).scalar_one_or_none()

        if new_id is not None:
            self._location_cache[geo_data.geohash] = new_id
            self._uncommitted_geohashes.add(geo_data.geohash)
            return new_id

        # Lost the race: the row exists (committed by the other writer).
        raced = await repos.geo_location.get_by_geohash(geo_data.geohash)
        if raced is None:
            raise RuntimeError(
                f"geo_locations insert conflicted but row not found: {geo_data.geohash}"
            )
        self._location_cache[geo_data.geohash] = raced.id
        return raced.id

    def _evict_uncommitted_locations(self) -> None:
        """Drop cache entries whose inserts were rolled back before committing."""
        for geohash in self._uncommitted_geohashes:
            self._location_cache.pop(geohash, None)
        self._uncommitted_geohashes.clear()

    def _evict_batch_locations(self, batch: list[ParsedLogRecord]) -> None:
        """Drop all cached locations associated with a failed transaction."""
        self._evict_uncommitted_locations()
        for record in batch:
            if record.geo_data:
                self._location_cache.pop(record.geo_data.geohash, None)

    async def _create_debug_entry(self, record: ParsedLogRecord, access_log: AccessLog | None, repos: IngestionRepos) -> bool:
        """Create AccessLogDebug entry for debugging/malformed requests; False when there is no raw line."""
        if not record.raw_line:
            return False

        # Flush to get access_log.id if we have one
        if access_log:
            await repos.access_log.session.flush()

        debug_entry = AccessLogDebug(
            access_log_id=access_log.id if access_log else None,
            raw_line=record.raw_line,
            is_malformed=record.is_malformed,
            parse_error=record.parse_error,
            log_format=record.log_format,
            # Denormalized so the debug list never joins the access_logs
            # hypertable. Every value is already on the object we were handed.
            log_timestamp=access_log.timestamp if access_log else None,
            ip_address=str(access_log.ip_address) if access_log else None,
            method=access_log.method if access_log else None,
            url=access_log.url if access_log else None,
            host=access_log.host if access_log else None,
            status_code=access_log.status_code if access_log else None,
            country_code=access_log.country_code if access_log else None,
            country_name=access_log.country_name if access_log else None,
            city=access_log.city if access_log else None,
            user_agent=access_log.user_agent if access_log else None,
        )
        repos.access_log_debug.session.add(debug_entry)
        return True

    async def _flush_batch(self) -> FlushResult:
        """Write the buffered batch in one fresh session: open -> repos -> flush -> commit -> close.

        Inserts are deferred to the commit (bulk INSERT via insertmanyvalues),
        so row-level DB errors surface there and discard the whole batch via
        the commit-failure path. The per-record path still catches errors from
        location get-or-create (which flushes) and record conversion; such a
        failure rolls back the session (discarding earlier records in this
        batch) and processing continues.
        """
        if not self._batch:
            return FlushResult(stored=[], lost=0)
        batch, self._batch = self._batch, []
        flushed = {"geo": 0, "log": 0, "debug": 0}
        # Records that processed without raising; only these are published
        # post-commit. A per-record failure rolls back earlier records of this
        # batch (matching existing semantics), so reset the list on failure too.
        committed_candidates: list[ParsedLogRecord] = []
        # Candidates that added a row. An ignored private IP adds none.
        stored: list[ParsedLogRecord] = []
        batch_failed = False
        lost_records = 0

        try:
            async with self._session_maker() as session:
                repos = self._repos_factory(session)
                for record in batch:
                    try:
                        if await self._process_record(record, repos, flushed):
                            stored.append(record)
                        committed_candidates.append(record)
                    except Exception as e:
                        rolled_back_records = len(stored) + 1
                        logger.error(
                            "ingestion_batch_failed",
                            records=rolled_back_records,
                            error=str(e),
                            raw_line=(record.raw_line or "")[:100],
                        )
                        batch_failed = True
                        self._record_batch_error(e)
                        lost_records += rolled_back_records
                        committed_candidates = []
                        stored = []
                        try:
                            await session.rollback()
                        except Exception as rollback_err:
                            logger.error(
                                "ingestion_batch_rollback_failed",
                                records=len(batch),
                                error=str(rollback_err),
                            )
                            lost_records = len(batch)
                            self._evict_batch_locations(batch)
                            return FlushResult(stored=[], lost=lost_records)
                        self._evict_uncommitted_locations()
                        # The failing record may have hit a poisoned cache entry
                        # (an id cached before this service run whose row does not
                        # exist, e.g. after a crashed commit). Uncommitted-tracking
                        # can't see those, so drop the record's own geohash too.
                        if record.geo_data:
                            self._location_cache.pop(record.geo_data.geohash, None)

                try:
                    await session.commit()
                except Exception as e:
                    commit_lost_records = len(stored)
                    logger.error(
                        "ingestion_batch_failed",
                        records=commit_lost_records,
                        error=str(e),
                    )
                    batch_failed = True
                    self._record_batch_error(e)
                    lost_records += commit_lost_records
                    stored = []
                    try:
                        await session.rollback()
                    finally:
                        # The failed commit does not identify which cached
                        # location poisoned the transaction.
                        self._evict_batch_locations(batch)
                else:
                    self._uncommitted_geohashes.clear()
                    if stored:
                        self.written_records += len(stored)
                        self.minute_counter.add(len(stored))
                        self.last_written_at = datetime.now(UTC)
                    self._publish(committed_candidates)
        finally:
            if batch_failed:
                self.failed_batches += 1
                self.failed_records += lost_records
                self.last_failed_batch_times.append(datetime.now(UTC))

        logger.debug(
            "Committed batch of %d records. (Geo: %d | Log: %d | Debug: %d)",
            len(batch),
            flushed["geo"],
            flushed["log"],
            flushed["debug"],
        )
        return FlushResult(stored=stored, lost=lost_records)

    def _record_batch_error(self, error: Exception) -> None:
        self.last_batch_error = BatchError(
            message=(str(error) or type(error).__name__)[:ERROR_MESSAGE_MAX_CHARS],
            at=datetime.now(UTC),
        )

    async def flush_records(self, records: list[ParsedLogRecord]) -> FlushResult:
        """Ingest externally produced records through the batch machinery.

        Used by the batch importer. Runs the same _flush_batch path as live
        tailing: fresh session, location cache, rollback-and-evict recovery.
        """
        self._batch.extend(records)
        if records:
            self.last_record_at = datetime.now(UTC)
        return await self._flush_batch()

    def _publish(self, records: list[ParsedLogRecord]) -> None:
        """Publish committed records to the live_events channel.

        Never raises: called after commit, so a publish failure (including
        one from record_to_event) must not backpressure or break ingestion,
        and must never be mistaken for a commit failure by the caller.
        """
        try:
            if self._channels is not None:
                for record in records:
                    event = record_to_event(record)
                    if event is None:
                        continue
                    if not encode_guard(event):
                        self.publish_dropped += 1
                        logger.warning(
                            "live event dropped: encoded payload over budget (ip=%s)",
                            record.ip_address,
                        )
                        continue
                    try:
                        self._channels.publish(event, LIVE_EVENTS_CHANNEL)
                    except Exception:
                        logger.exception("live event publish failed; continuing")
        except Exception:
            logger.exception("live publish failed; batch already committed")

    def _to_access_log_model(
        self, parsed: ParsedAccessLog, log_format: str | None = None,
        server: str | None = None,
    ) -> AccessLog:
        """Convert ParsedAccessLog schema to ORM model, stamping source info.

        Args:
            parsed: The parsed access log fields.
            log_format: The format adapter that produced this record (e.g.
                'nginx', 'traefik-json'), stamped onto the row alongside the
                server name.
            server: Server name for the row; empty/None falls back to the service default.

        Returns:
            An unpersisted AccessLog ORM instance ready to be added to a
            session.
        """
        return AccessLog(
            timestamp=parsed.timestamp,
            ip_address=parsed.ip_address,
            remote_user=parsed.remote_user,
            method=parsed.method,
            url=parsed.url,
            http_version=parsed.http_version,
            status_code=parsed.status_code,
            bytes_sent=parsed.bytes_sent,
            referrer=parsed.referrer,
            user_agent=parsed.user_agent,
            request_time=parsed.request_time,
            upstream_response_time=parsed.upstream_response_time,
            host=parsed.host,
            country_code=parsed.country_code,
            country_name=parsed.country_name,
            city=parsed.city,
            autonomous_system_number=parsed.autonomous_system_number,
            autonomous_system_organization=parsed.autonomous_system_organization,
            server=server or self.server,
            log_format=log_format,
            connection=parsed.connection,
        )

    # Statistics properties for API endpoints
    @property
    def parsed_lines(self) -> int:
        """Total parsed lines across all sources."""
        return sum(parser.parsed_lines for parser in self.parsers)

    @property
    def skipped_lines(self) -> int:
        """Total skipped lines across all sources."""
        return sum(parser.skipped_lines for parser in self.parsers)

    @property
    def ignored_lines(self) -> int:
        """Total ignore-list dropped lines across all sources."""
        return sum(parser.ignored_lines for parser in self.parsers)

    @property
    def parsers(self) -> list[LogParser]:
        """The parser of every input, in input order."""
        return [log_input.parser for log_input in self.inputs]

    @property
    def unavailable_sources(self) -> list[UnavailableSource]:
        """The sources currently unavailable, since startup or after removal."""
        unavailable: list[UnavailableSource] = []
        for log_input in self.inputs:
            source = log_input.source
            status = source.status()
            if not status.available:
                unavailable.append(
                    UnavailableSource(kind=source.kind, label=source.label, reason=status.reason)
                )
        return unavailable

    @property
    def format_rejected_sources(self) -> list[FormatRejectedSource]:
        """The sources whose log format was rejected, in input order."""
        rejected: list[FormatRejectedSource] = []
        for log_input in self.inputs:
            rejection = log_input.parser.format_rejection
            if rejection is not None:
                source = log_input.source
                rejected.append(
                    FormatRejectedSource(kind=source.kind, label=source.label, rejection=rejection)
                )
        return rejected

    @property
    def missing_files(self) -> list[str]:
        """Labels of the unavailable sources. Kept for the /health field of the same name."""
        return [source.label for source in self.unavailable_sources]

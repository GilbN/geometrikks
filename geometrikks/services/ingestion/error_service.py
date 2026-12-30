"""Error log ingestion: tail proxy error logs into error_logs and error_problems.

Runs beside LogIngestionService with its own queue, GeoIP lookups and tasks,
so a flood of error lines never slows access ingestion and a failure here
never stops it.
"""
from __future__ import annotations

import asyncio
import itertools
import time
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from geoip2.database import Reader
from sqlalchemy import DateTime, func, insert, literal, literal_column
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.dml import ReturningInsert

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
from geometrikks.domain.error_logs.repositories import ErrorProblemRepository
from geometrikks.lib.error_problems import NEW_PROBLEM_WINDOW
from geometrikks.lib.geoip import CITY_DATABASE_TYPE, Provider, country_code, geo_text
from geometrikks.lib.validation import unwrap_mapped_ip
from geometrikks.server.logging import get_logger
from geometrikks.services.logparser.error_formats import (
    get_error_format,
    parse_with_adapter,
)
from geometrikks.services.logparser.error_lines import (
    ErrorLine,
    ErrorLogFormat,
    MultilineErrorLogFormat,
    SkipReason,
)
from geometrikks.services.logparser.error_signature import RULES_VERSION
from geometrikks.services.logparser.logparser import make_cached_ignore_check
from geometrikks.services.logparser.schemas import ASN_ORGANIZATION_WIDTH
from geometrikks.services.logsources import FileSource
from geometrikks.services.logsources.base import SourceStatus

from .lookups import GeoLookups
from .service import (
    FileFingerprint,
    open_reader_of_type,
    refresh_asn_reader,
    stat_fingerprint,
)

logger = get_logger(__name__)

_STATUS_CHECK_INTERVAL = 0.25
SKIP_WARNING_THRESHOLD = 10
UTC_ZONE = ZoneInfo("UTC")

# asyncpg refuses a statement with more bind parameters than this, and the
# problem upsert is one multi-row VALUES statement.
BIND_PARAMETER_LIMIT = 32_767
_BIND_PARAMETER_BUDGET = 30_000
_PROBLEM_UPSERT_BINDS_PER_ROW = 6


def problem_rows_per_statement() -> int:
    """How many problems one upsert statement may carry under the bind budget."""
    return max(1, _BIND_PARAMETER_BUDGET // _PROBLEM_UPSERT_BINDS_PER_ROW)


def problem_upsert_statement(earliest: dict[str, ErrorLine], keys: Sequence[str]) -> ReturningInsert[Any]:
    """Insert the keys' problems, or move an existing first_seen back.

    Returns each key with whether its row was inserted.
    """
    rows = [
        {
            "key": key,
            "log_format": earliest[key].log_format,
            "level": earliest[key].level,
            "signature": earliest[key].signature,
            "rules_version": RULES_VERSION,
            "first_seen": func.least(literal(earliest[key].timestamp, DateTime(timezone=True)), func.now()),
        }
        for key in keys
    ]
    statement = pg_insert(ErrorProblem).values(rows)
    return statement.on_conflict_do_update(
        index_elements=[ErrorProblem.key],
        set_={"first_seen": func.least(ErrorProblem.first_seen, statement.excluded.first_seen)},
        where=statement.excluded.first_seen < ErrorProblem.first_seen,
    ).returning(ErrorProblem.key, literal_column("xmax = 0").label("inserted"))


class ErrorLineSource(Protocol):
    """Where an error log's raw lines come from. FileSource and LokiSource satisfy it."""

    kind: str
    label: str
    # Goes up each time the source opens a new file, before that file's first
    # line is yielded. Read it after a line arrives, never before asking for one.
    generation: int

    def status(self) -> SourceStatus: ...

    async def wait_ready(self, stop: asyncio.Event) -> bool: ...

    def lines(self, stop: asyncio.Event) -> AsyncIterator[str]: ...


@dataclass(slots=True, kw_only=True)
class ErrorLogInput:
    """One error log source and how to read its lines."""

    source: ErrorLineSource
    log_format: str
    server: str
    zone: ZoneInfo = UTC_ZONE
    # Path or LogQL query shown on authenticated Status and Agents views; defaults to source.label.
    display_name: str = ""
    adapter: ErrorLogFormat = field(init=False)
    multiline_adapter: MultilineErrorLogFormat | None = field(init=False)
    last_record: ErrorLine | None = None
    # nginx caps a whole record, newlines included, so a cut record's last line
    # can be short. Counts the open record's bytes so far.
    record_bytes: int = 0
    generation: int = 0
    lines_read: int = 0
    parsed_lines: int = 0
    skipped: int = 0
    shape_mismatch_skipped: int = 0
    access_skipped: int = 0
    skip_warning_logged: bool = False

    def __post_init__(self) -> None:
        if not self.display_name:
            self.display_name = self.source.label
        self.adapter = get_error_format(self.log_format)
        self.multiline_adapter = (
            self.adapter if isinstance(self.adapter, MultilineErrorLogFormat) else None
        )


@dataclass(frozen=True, slots=True)
class ErrorSourceStats:
    name: str
    available: bool
    reason: str | None
    lines_read: int
    skipped_lines: int
    kind: str = "file"
    size_bytes: int | None = None


class ErrorLogIngestionService:
    """Tails error logs, assembles multi-line entries and writes them in batches."""

    def __init__(
        self,
        inputs: list[ErrorLogInput],
        session_maker: Callable[[], AsyncSession],
        geoip_path: Path | str,
        locales: list[str] | None = None,
        asn_db_path: Path | str | None = None,
        *,
        provider: Provider = "maxmind",
        ignore_ips: list[str] | None = None,
        batch_size: int = 100,
        commit_interval: float = 5.0,
        queue_maxsize: int = 10_000,
    ) -> None:
        """Initialize the service.

        Args:
            inputs: One ErrorLogInput per error log source.
            session_maker: Callable producing a fresh AsyncSession per flush.
            geoip_path: GeoLite2-City database path. A missing or unreadable
                file means lines are stored without geo fields.
            locales: GeoIP2 locales to use for lookups.
            asn_db_path: Optional GeoLite2-ASN database path.
            ignore_ips: IPs and CIDRs whose lines are dropped when sealed.
            batch_size: Maximum lines before a flush.
            commit_interval: Maximum seconds between flushes.
            queue_maxsize: Maximum lines waiting between the tails and the consumer.
        """
        self.inputs: list[ErrorLogInput] = inputs
        self._session_maker = session_maker
        self.geoip_path: Path | str = geoip_path
        self.provider = provider
        self.locales: list[str] | None = locales
        self.asn_db_path: Path | str | None = asn_db_path
        self.batch_size: int = batch_size
        self.commit_interval: float = commit_interval
        self._queue_maxsize: int = queue_maxsize
        self._is_ignored: Callable[[str], bool] = make_cached_ignore_check(ignore_ips or [])

        self._lookups: GeoLookups | None = None
        self._city_fingerprint: FileFingerprint | None = None
        self._asn_fingerprint: FileFingerprint | None = None
        self._reloads_enabled: bool = True
        self.reload_failed: bool = False

        self._stop_event: asyncio.Event | None = None
        self._queue: asyncio.Queue[ErrorLine] | None = None
        self._tail_tasks: list[asyncio.Task[None]] = []
        self._consumer_task: asyncio.Task[None] | None = None
        self._pending: list[tuple[float, ErrorLine]] = []
        self._held: int = 0
        self._reported_unavailable: dict[int, str | None] = {}

        self.is_running: bool = False
        self.unexpected_stop: bool = False
        self.failed_batches: int = 0
        self.dropped_lines: int = 0
        self.ignored_lines: int = 0
        self.written_lines: int = 0

    async def start(self) -> None:
        """Start one tail task per source and the consumer. GeoIP is optional."""
        if self.is_running:
            logger.warning("error_ingestion_already_running")
            return
        self.unexpected_stop = False
        self.reload_failed = False
        self._reloads_enabled = True
        try:
            lookups, asn_fingerprint = self._open_lookups()
        except Exception:
            # Lines are stored without geo fields; the refresh job retries the open.
            logger.exception("error_log_geoip_open_failed", path=str(self.geoip_path))
            lookups, asn_fingerprint = None, None
        self._install_lookups(lookups, asn_fingerprint)

        self.is_running = True
        self._stop_event = asyncio.Event()
        self._queue = asyncio.Queue(maxsize=self._queue_maxsize)
        self._reported_unavailable = {}
        self._tail_tasks = [
            asyncio.create_task(
                self._run_input(error_input), name=f"error-log-tail:{error_input.source.label}"
            )
            for error_input in self.inputs
        ]
        self._consumer_task = asyncio.create_task(self._run_consumer(), name="error-log-ingestion")

    def _open_lookups(self) -> tuple[GeoLookups | None, FileFingerprint | None]:
        """Open the City reader and the optional ASN reader, or None without a City database that opens."""
        if stat_fingerprint(self.geoip_path) is None:
            return None, None
        reader = self._open_city_reader()
        if reader is None:
            return None, None
        return self._build_lookups(reader)

    def _open_city_reader(self) -> Reader | None:
        return open_reader_of_type(
            self.geoip_path,
            CITY_DATABASE_TYPE,
            self.locales,
            provider=self.provider,
            wrong_type_event="error_log_city_database_wrong_type",
        )

    def _build_lookups(self, reader: Reader) -> tuple[GeoLookups, FileFingerprint | None]:
        """Refresh the optional ASN reader and build lookups on both, with the ASN fingerprint.

        Closes the readers opened for this call on failure.
        """
        current_city = self._lookups.reader if self._lookups is not None else None
        current_asn = self._lookups.asn_reader if self._lookups is not None else None
        asn_reader, asn_fingerprint = current_asn, self._asn_fingerprint
        try:
            if self.asn_db_path:
                asn_reader, asn_fingerprint = refresh_asn_reader(
                    self.asn_db_path,
                    current_asn,
                    self._asn_fingerprint,
                    provider=self.provider,
                    wrong_type_event="error_log_asn_database_wrong_type",
                )
            return GeoLookups.build(reader, asn_reader), asn_fingerprint
        except BaseException:
            try:
                if reader is not current_city:
                    reader.close()
            finally:
                if asn_reader is not None and asn_reader is not current_asn:
                    asn_reader.close()
            raise

    def _install_lookups(
        self,
        lookups: GeoLookups | None,
        asn_fingerprint: FileFingerprint | None = None,
        *,
        city_reopened: bool = True,
    ) -> GeoLookups | None:
        """Make the lookups current and record what they have open. Returns the old ones."""
        old = self._lookups
        self._lookups = lookups
        if city_reopened:
            self._city_fingerprint = stat_fingerprint(self.geoip_path) if lookups is not None else None
        self._asn_fingerprint = asn_fingerprint
        return old

    @property
    def city_loaded(self) -> bool:
        return self.is_running and self._lookups is not None

    @property
    def reader_builds(self) -> tuple[int, int | None] | None:
        return self._lookups.builds if self.is_running and self._lookups else None

    @property
    def asn_loaded(self) -> bool:
        """Whether new lines get ASN data."""
        return self.is_running and self._lookups is not None and self._lookups.asn_reader is not None

    async def _run_input(self, error_input: ErrorLogInput) -> None:
        """Read one source, putting each head line's record on the queue."""
        assert self._queue is not None and self._stop_event is not None
        stop = self._stop_event
        source = error_input.source
        is_multiline = error_input.multiline_adapter is not None
        try:
            if not await source.wait_ready(stop):
                return
            async for raw in source.lines(stop):
                if source.generation != error_input.generation:
                    error_input.last_record = None
                    error_input.generation = source.generation
                trimmed = raw.rstrip("\r\n")
                sublines: Sequence[str] = (
                    trimmed.split("\n") if (is_multiline and "\n" in trimmed) else (raw,)
                )
                for line in sublines:
                    error_input.lines_read += 1
                    record = self._read_line(error_input, line)
                    if record is not None:
                        await self._queue.put(record)
                # Loki merges streams by timestamp and polls in batches, so one
                # Loki entry is one record: continuations come only from embedded
                # newlines within that entry, never from a later entry.
                if source.kind == "loki":
                    error_input.last_record = None
                # Lets access ingestion's tasks run between error lines during a flood.
                await asyncio.sleep(0)
                if stop.is_set():
                    break
        except Exception:
            logger.exception(
                "error_log_source_unavailable",
                source=source.label,
                **({"query": error_input.display_name} if source.kind == "loki" else {}),
                reason="failed",
            )
            raise

    def _read_line(self, error_input: ErrorLogInput, line: str) -> ErrorLine | None:
        """A new record for a head line; None for a continuation or a skipped line."""
        multiline = error_input.multiline_adapter
        if multiline is None:
            record, reason = parse_with_adapter(error_input.adapter, line, error_input.zone)
            if record is None:
                self._record_skip(error_input, reason)
                return None
            error_input.parsed_lines += 1
            record.server = error_input.server
            return record

        if multiline.looks_like_head(line):
            record, reason = parse_with_adapter(multiline, line, error_input.zone)
            if record is None:
                error_input.last_record = None
                self._record_skip(error_input, reason)
                return None
            error_input.parsed_lines += 1
            record.server = error_input.server
            error_input.last_record = record
            error_input.record_bytes = multiline.written_bytes(line)
            return record

        record = error_input.last_record
        if record is None or record.sealed:
            self._record_skip(error_input, multiline.classify_orphan(line))
            return None
        error_input.record_bytes = multiline.continue_record(record, line, error_input.record_bytes)
        return None

    @staticmethod
    def _record_skip(error_input: ErrorLogInput, reason: SkipReason | None) -> None:
        error_input.skipped += 1
        if reason == SkipReason.WRONG_SHAPE:
            error_input.shape_mismatch_skipped += 1
        elif reason == SkipReason.ACCESS_LINE:
            error_input.access_skipped += 1
        if error_input.parsed_lines > 0 or error_input.skip_warning_logged:
            return
        is_loki = error_input.source.kind == "loki"
        formats_env = "LOKI_ERROR_LOG_FORMATS" if is_loki else "LOGPARSER_ERROR_LOG_FORMATS"
        hint: str | None = None
        if error_input.shape_mismatch_skipped >= SKIP_WARNING_THRESHOLD:
            hint = error_input.adapter.wrong_shape_hint(formats_env)
        elif error_input.access_skipped >= SKIP_WARNING_THRESHOLD:
            if is_loki:
                marker = error_input.adapter.access_line_marker
                filter_tip = (
                    f' with a LogQL line filter such as `!= "{marker}"`'
                    if marker is not None
                    else ""
                )
                hint = (
                    f"Lines look like access logs for {error_input.log_format}; narrow "
                    f"LOKI_ERROR_LOG_QUERIES{filter_tip} to exclude access logs."
                )
            else:
                hint = (
                    f"Lines look like access logs for {error_input.log_format}; point "
                    "LOGPARSER_ERROR_LOG_PATHS at the error log or exclude access logs."
                )
        elif (
            error_input.skipped >= SKIP_WARNING_THRESHOLD
            and error_input.multiline_adapter is None
        ):
            if is_loki:
                hint = (
                    f"No lines parsed as {error_input.log_format}; check "
                    "LOKI_ERROR_LOG_FORMATS and confirm LOKI_ERROR_LOG_QUERIES selects an error log."
                )
            else:
                hint = (
                    f"No lines parsed as {error_input.log_format}; check "
                    "LOGPARSER_ERROR_LOG_FORMATS and confirm this file is an error log."
                )
        elif is_loki and error_input.skipped >= SKIP_WARNING_THRESHOLD:
            hint = (
                f"No lines parsed as {error_input.log_format}; check LOKI_ERROR_LOG_FORMATS "
                "and LOKI_ERROR_LOG_QUERIES, and configure a multiline stage in the shipper "
                "if multi-line error entries are split across Loki lines."
            )
        if hint is not None:
            error_input.skip_warning_logged = True
            logger.warning(
                "error_log_source_lines_skipped",
                source=error_input.source.label,
                **({"query": error_input.display_name} if is_loki else {}),
                format=error_input.log_format,
                skipped=error_input.skipped,
                hint=hint,
            )

    async def _run_consumer(self) -> None:
        """Batch records from the queue and flush them."""
        assert self._queue is not None and self._stop_event is not None
        queue = self._queue
        last_status_check = time.monotonic()
        # Counts from the batch's first record. Counting from the last flush would
        # seal a record that arrives after an idle spell as soon as it arrives,
        # before the tail reads its continuation lines.
        batch_started = last_status_check
        try:
            while True:
                if queue.empty() and all(task.done() for task in self._tail_tasks):
                    break
                if time.monotonic() - last_status_check >= _STATUS_CHECK_INTERVAL:
                    self._report_unavailable_sources()
                    last_status_check = time.monotonic()
                timeout = _STATUS_CHECK_INTERVAL
                if self._pending:
                    remaining = self.commit_interval - (time.monotonic() - batch_started)
                    timeout = max(0.05, min(remaining, timeout))
                try:
                    record = await asyncio.wait_for(queue.get(), timeout=timeout)
                except TimeoutError:
                    record = None
                if record is not None:
                    arrived = time.monotonic()
                    if not self._pending:
                        batch_started = arrived
                    self._pending.append((arrived, record))
                if len(self._pending) - self._held >= self.batch_size or (
                    self._pending and time.monotonic() - batch_started >= self.commit_interval
                ):
                    await self._flush_pending(hold_open=True)
                    if self._pending:
                        batch_started = self._pending[0][0]
        except Exception:
            logger.exception("error_ingestion_consumer_failed")
            raise
        finally:
            if self._pending:
                try:
                    await self._flush_pending()
                except Exception:
                    logger.exception("error_ingestion_final_flush_failed")
            if not self._stop_event.is_set():
                self.unexpected_stop = True
                logger.error(
                    "error_ingestion_stopped_unexpectedly",
                    written_lines=self.written_lines,
                    dropped_lines=self.dropped_lines,
                )
            self.is_running = False

    def _report_unavailable_sources(self) -> None:
        for index, error_input in enumerate(self.inputs):
            status = error_input.source.status()
            reason = None if status.available else status.reason or "unavailable"
            if reason == self._reported_unavailable.get(index):
                continue
            self._reported_unavailable[index] = reason
            if reason is not None:
                logger.warning(
                    "error_log_source_unavailable",
                    source=error_input.source.label,
                    **({"query": error_input.display_name} if error_input.source.kind == "loki" else {}),
                    reason=reason,
                )

    async def _flush_pending(self, *, hold_open: bool = False) -> None:
        """Seal the pending batch and write it; a failed write drops the batch.

        With hold_open, a record that is still its input's open record and younger
        than the commit interval stays pending: the tail may not have read its
        continuation lines yet. At most one record per input is held.
        """
        batch: list[ErrorLine] = []
        held: list[tuple[float, ErrorLine]] = []
        if hold_open:
            open_records = {
                id(error_input.last_record)
                for error_input in self.inputs
                if error_input.last_record is not None
            }
            now = time.monotonic()
            for arrived, record in self._pending:
                if id(record) in open_records and now - arrived < self.commit_interval:
                    held.append((arrived, record))
                else:
                    batch.append(record)
        else:
            batch = [record for _arrived, record in self._pending]
        self._pending, self._held = held, len(held)
        lines = self._seal(batch)
        if not lines:
            return
        try:
            await self.flush_lines(lines)
        except Exception as e:
            self.failed_batches += 1
            self.dropped_lines += len(lines)
            logger.error("error_log_flush_failed", dropped=len(lines), error=str(e) or type(e).__name__)

    def _seal(self, batch: list[ErrorLine]) -> list[ErrorLine]:
        """Seal the records, drop ignored clients and add geo fields.

        Synchronous on purpose: a reader reload swaps and closes readers between
        awaits, so no lookup may span one.
        """
        for record in batch:
            record.sealed = True
        for error_input in self.inputs:
            if error_input.last_record is not None and error_input.last_record.sealed:
                error_input.last_record = None
        lookups = self._lookups
        kept: list[ErrorLine] = []
        for record in batch:
            client_ip = record.fields.client_ip
            if client_ip is not None and self._is_ignored(client_ip):
                self.ignored_lines += 1
                continue
            if client_ip is not None:
                client_ip = record.fields.client_ip = unwrap_mapped_ip(client_ip)
            if client_ip is not None and lookups is not None:
                self._add_geo(record, client_ip, lookups)
            kept.append(record)
        return kept

    @staticmethod
    def _add_geo(record: ErrorLine, client_ip: str, lookups: GeoLookups) -> None:
        if (city := lookups.city(client_ip)) is not None:
            record.country_code = country_code(city.country.iso_code)
            record.country_name = geo_text(city.country.name, 100)
            record.city = geo_text(city.city.name, 100)
        if lookups.asn is not None and (asn := lookups.asn(client_ip)) is not None:
            record.autonomous_system_number = asn.autonomous_system_number
            record.autonomous_system_organization = geo_text(asn.autonomous_system_organization, ASN_ORGANIZATION_WIDTH)

    async def flush_lines(self, lines: list[ErrorLine]) -> None:
        """Upsert the lines' problems and insert the lines in one transaction.

        Raises on failure; nothing is written then.
        """
        if not lines:
            return
        earliest: dict[str, ErrorLine] = {}
        for error_line in lines:
            current = earliest.get(error_line.problem_key)
            if current is None or error_line.timestamp < current.timestamp:
                earliest[error_line.problem_key] = error_line

        async with self._session_maker() as session:
            inserted_keys = await self._upsert_problems(session, earliest)
            returned_keys = await self._check_returns(session, lines, sorted(earliest))
            await session.execute(insert(ErrorLog), [_error_log_row(error_line) for error_line in lines])
            await session.commit()

        self.written_lines += len(lines)
        for key in returned_keys:
            logger.info("error_problem_returned", key=key)
        for key in inserted_keys:
            problem = earliest[key]
            logger.info("error_problem_new", key=key, level=problem.level, signature=problem.signature)

    @staticmethod
    async def _check_returns(session: AsyncSession, lines: list[ErrorLine], keys: list[str]) -> list[str]:
        # The upsert locks conflicting keys even when its WHERE clause skips the update.
        returned: list[str] = []
        repo = ErrorProblemRepository(session=session, wrap_exceptions=False)
        now = datetime.now(UTC)
        for batch in itertools.batched(keys, problem_rows_per_statement()):
            watched = await repo.acknowledged_problems(list(batch))
            if not watched:
                continue
            timestamps: dict[str, list[datetime]] = {problem.key: [] for problem in watched}
            for line in lines:
                if line.problem_key in timestamps:
                    timestamps[line.problem_key].append(min(line.timestamp, now))
            for problem in watched:
                quiet = problem.quiet_since or problem.acknowledged_at
                if quiet is None:
                    continue
                for timestamp in sorted(timestamps[problem.key]):
                    if timestamp <= quiet:
                        continue
                    if timestamp - quiet >= NEW_PROBLEM_WINDOW and timestamp >= now - NEW_PROBLEM_WINDOW:
                        problem.acknowledged_at = None
                        problem.quiet_since = None
                        problem.returned_at = timestamp
                        problem.ack_revision += 1
                        returned.append(problem.key)
                        break
                    quiet = timestamp
                    problem.quiet_since = quiet
        return returned

    @staticmethod
    async def _upsert_problems(session: AsyncSession, earliest: dict[str, ErrorLine]) -> list[str]:
        """Insert new problems and move first_seen back; returns the inserted keys."""
        inserted: list[str] = []
        # Sorted keys make two writers lock the same rows in the same order.
        for keys in itertools.batched(sorted(earliest), problem_rows_per_statement()):
            result = await session.execute(problem_upsert_statement(earliest, keys))
            inserted.extend(key for key, was_inserted in result.all() if was_inserted)
        return inserted

    async def stop(self, timeout: float = 10.0) -> None:
        """Stop the tails, let the consumer drain the queue and flush, then close the readers.

        Args:
            timeout: Seconds to wait for each stage before cancelling it.
        """
        if self._stop_event is None or self._consumer_task is None:
            return
        self._stop_event.set()

        if self._tail_tasks:
            _done, pending = await asyncio.wait(self._tail_tasks, timeout=timeout)
            for task in pending:
                logger.warning("error_log_tail_cancelled", task=task.get_name())
                task.cancel()
            # Gathers the tails that died earlier too, so asyncio never reports
            # their exceptions as unretrieved once the list is dropped.
            await asyncio.gather(*self._tail_tasks, return_exceptions=True)

        consumer_task = self._consumer_task
        _done, pending = await asyncio.wait({consumer_task}, timeout=timeout)
        if pending:
            logger.warning("error_ingestion_consumer_cancelled")
            consumer_task.cancel()
        consumer_failure: BaseException | None = None
        try:
            await consumer_task
        except asyncio.CancelledError:
            pass
        except BaseException as e:
            consumer_failure = e
        finally:
            self.is_running = False
            self._consumer_task = None
            self._tail_tasks = []

        old = self._install_lookups(None)
        if old is not None:
            _close_lookups(old)
        logger.info(
            "error_ingestion_stopped",
            written_lines=self.written_lines,
            dropped_lines=self.dropped_lines,
        )
        if consumer_failure is not None:
            raise consumer_failure

    def readers_stale(self) -> bool:
        """True when a database file on disk differs from what the readers opened, or the last reload failed.

        After a failed reload the file can go back to what the readers already
        opened, and only a retried reload clears ``reload_failed``.
        """
        if self.reload_failed or stat_fingerprint(self.geoip_path) != self._city_fingerprint:
            return True
        if self._lookups is None or self.asn_db_path is None:
            return False
        return stat_fingerprint(self.asn_db_path) != self._asn_fingerprint

    def disable_reloads(self) -> None:
        """Called by teardown before stop(), so a running refresh job swaps nothing in."""
        self._reloads_enabled = False

    async def reload_readers(self) -> None:
        """Open fresh readers and swap them in. The tails keep running.

        City and ASN are independent: a file that does not open leaves the reader
        it would have replaced. Only a City failure sets ``reload_failed``.
        """
        if not self._reloads_enabled or not self.is_running:
            return
        old = self._lookups
        try:
            new_city_reader = self._open_city_reader()
            city_failed = new_city_reader is None
            if city_failed:
                self.reload_failed = True
                logger.error("error_log_geoip_reload_failed", path=str(self.geoip_path))
            city_reader = new_city_reader or (old.reader if old is not None else None)
            if city_reader is None:
                return
            lookups, asn_fingerprint = self._build_lookups(city_reader)
        except Exception:
            # Not logged here: the refresh job logs the exception it catches.
            self.reload_failed = True
            raise
        if old is not None and city_failed and lookups.asn_reader is old.asn_reader:
            return
        # No await between the swap and the close: the seal step is synchronous,
        # so no lookup can be running on the old readers here.
        self._install_lookups(lookups, asn_fingerprint, city_reopened=not city_failed)
        if old is not None:
            _close_lookups(old, in_use=lookups)
        self.reload_failed = city_failed
        asn_reloaded = lookups.asn_reader is not None and (old is None or lookups.asn_reader is not old.asn_reader)
        if asn_reloaded or not city_failed:
            logger.info("error_log_geoip_readers_reloaded", city_reloaded=not city_failed, asn_reloaded=asn_reloaded)

    def source_stats(self) -> list[ErrorSourceStats]:
        """Availability, lines read and skipped lines for each source, in input order.

        Every source reads ``failed`` after the service stopped on its own or
        its last reader reload failed, and ``paused`` while it is not running.
        """
        stats: list[ErrorSourceStats] = []
        for index, error_input in enumerate(self.inputs):
            if self.unexpected_stop or self.reload_failed:
                available, reason = False, "failed"
            elif not self.is_running:
                available, reason = False, "paused"
            else:
                status = error_input.source.status()
                available, reason = status.available, status.reason
                tail = self._tail_tasks[index] if index < len(self._tail_tasks) else None
                if tail is not None and tail.done() and not tail.cancelled() and tail.exception() is not None:
                    available, reason = False, "failed"
            size_bytes = error_input.source.size_bytes if available and isinstance(error_input.source, FileSource) else None
            stats.append(
                ErrorSourceStats(
                    name=error_input.display_name,
                    available=available,
                    reason=reason,
                    lines_read=error_input.lines_read,
                    skipped_lines=error_input.skipped,
                    kind=error_input.source.kind,
                    size_bytes=size_bytes,
                )
            )
        return stats


def _close_lookups(lookups: GeoLookups, *, in_use: GeoLookups | None = None) -> None:
    """Close the readers, except the ones ``in_use`` carried over."""
    for reader in (lookups.reader, lookups.asn_reader):
        if reader is None or (in_use is not None and (reader is in_use.reader or reader is in_use.asn_reader)):
            continue
        try:
            reader.close()
        except Exception:
            logger.exception("error_log_reader_close_failed")


def _error_log_row(error_line: ErrorLine) -> dict[str, Any]:
    error_fields = error_line.fields
    return {
        "timestamp": error_line.timestamp,
        "level": error_line.level,
        "message": error_line.message,
        "problem_key": error_line.problem_key,
        "rules_version": RULES_VERSION,
        "client_ip": error_fields.client_ip,
        "country_code": error_line.country_code,
        "country_name": error_line.country_name,
        "city": error_line.city,
        "autonomous_system_number": error_line.autonomous_system_number,
        "autonomous_system_organization": error_line.autonomous_system_organization,
        "method": error_fields.method,
        "url": error_fields.url,
        "http_version": error_fields.http_version,
        "host": error_fields.host,
        "server_name": error_fields.server_name,
        "upstream": error_fields.upstream,
        "referrer": error_fields.referrer,
        "context": error_fields.context,
        "connection": error_line.connection,
        "pid": error_line.pid,
        "tid": error_line.tid,
        # An empty server would never match an access row.
        "server": error_line.server or None,
        "log_format": error_line.log_format,
        "source_timezone": error_line.source_timezone,
        "raw_line": error_line.raw_line,
    }

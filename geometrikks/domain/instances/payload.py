"""Builds the health report an instance writes into its heartbeat row."""
from collections import deque
from datetime import datetime

import msgspec
from litestar import Litestar

from geometrikks.config.settings import Settings
from geometrikks.domain.instances.schemas import (
    ERROR_MESSAGE_MAX_CHARS,
    DatabaseLinkReport,
    ErrorSourceReport,
    HeartbeatPayload,
    JobReport,
    LastErrorReport,
    SourceReport,
)
from geometrikks.domain.system.health_report import build_health_response
from geometrikks.server import runtime
from geometrikks.services.logsources import FileSource, LokiSource


class RollingCounter:
    """Increase of a monotonic total over a trailing window.

    Keeps the newest sample at least window_seconds old as the baseline and
    everything after it, so memory stays bounded by the sample rate.
    """

    def __init__(self, window_seconds: float = 300.0) -> None:
        self._window_seconds = window_seconds
        self._samples: deque[tuple[float, int]] = deque()

    def restarted(self, total: int) -> bool:
        """Whether total is below the last reading, as after an ingestion service rebuild."""
        return bool(self._samples) and total < self._samples[-1][1]

    def reset(self) -> None:
        self._samples.clear()

    def sample(self, at_monotonic: float, total: int) -> int | None:
        """Record a reading; None until a sample a full window old exists."""
        if self.restarted(total):
            # The total restarted (the ingestion service was rebuilt), so the
            # old samples no longer describe this counter.
            self._samples.clear()
        self._samples.append((at_monotonic, total))
        while (
            len(self._samples) >= 2
            and at_monotonic - self._samples[1][0] >= self._window_seconds
        ):
            self._samples.popleft()
        baseline_at, baseline_total = self._samples[0]
        if at_monotonic - baseline_at < self._window_seconds:
            return None
        return total - baseline_total


def _build_error_sources(app: Litestar, settings: Settings) -> tuple[list[ErrorSourceReport], int, int]:
    """Error log source reports and service-wide ignored/dropped counts for this process."""
    if not settings.logparser.error_log_paths:
        return [], 0, 0
    error_ingestion_service = runtime.get_error_ingestion_service(app)
    if error_ingestion_service is not None:
        sources = [
            ErrorSourceReport(
                path=stat.name,
                log_format=error_input.log_format,
                server_name=error_input.server,
                available=stat.available,
                reason=stat.reason,
                lines_read=stat.lines_read,
                skipped_lines=stat.skipped_lines,
                size_bytes=stat.size_bytes,
            )
            for error_input, stat in zip(
                error_ingestion_service.inputs,
                error_ingestion_service.source_stats(),
                strict=True,
            )
        ]
        return sources, error_ingestion_service.ignored_lines, error_ingestion_service.dropped_lines
    reason = runtime.error_ingestion_fallback_reason(app)
    sources = [
        ErrorSourceReport(
            path=str(path),
            log_format=log_format,
            server_name=server_name,
            available=False,
            reason=reason,
            lines_read=0,
            skipped_lines=0,
        )
        for path, log_format, server_name in zip(
            settings.logparser.error_log_paths,
            settings.logparser.resolved_error_log_formats(),
            settings.logparser.resolved_error_log_server_names(),
            strict=True,
        )
    ]
    return sources, 0, 0


def build_payload(
    app: Litestar,
    settings: Settings,
    *,
    lines_5m: int | None,
    failed_5m: int | None,
    written_5m: int | None,
    failed_batches_5m: int | None,
    recent_starts: list[datetime],
    name_conflict_at: datetime | None,
    database_link: DatabaseLinkReport | None = None,
) -> HeartbeatPayload:
    ingestion_service = runtime.get_ingestion_service(app)
    health_response = build_health_response(
        app, settings, ingestion_service, db_reachable=True
    )

    jobs: list[JobReport] = []
    scheduler = runtime.get_scheduler(app)
    if scheduler is not None:
        tracker = runtime.get_scheduler_tracker(app)
        for job in scheduler.get_jobs():
            run_info = tracker.get(job.id)
            jobs.append(
                JobReport(
                    id=job.id,
                    name=job.name,
                    # A job added to a scheduler that has not started has no next_run_time yet.
                    next_run_time=getattr(job, "next_run_time", None),
                    last_start=run_info.last_start,
                    last_status=run_info.last_status,
                    last_error=(
                        run_info.last_error[:ERROR_MESSAGE_MAX_CHARS]
                        if run_info.last_error
                        else None
                    ),
                )
            )

    sources: list[SourceReport] = []
    last_error: LastErrorReport | None = None
    written_per_minute: list[int] | None = None
    written_per_minute_until: datetime | None = None
    processed_records: int | None = 0 if settings.logparser.enabled else None
    skipped_lines: int | None = 0 if settings.logparser.enabled else None
    ignored_lines: int | None = 0 if settings.logparser.enabled else None
    if ingestion_service is not None:
        processed_records = ingestion_service.total_processed
        skipped_lines = ingestion_service.skipped_lines
        ignored_lines = ingestion_service.ignored_lines
        minute_counts, minutes_until = ingestion_service.minute_counter.series()
        if minute_counts:
            written_per_minute, written_per_minute_until = minute_counts, minutes_until
        for log_input in ingestion_service.inputs:
            source = log_input.source
            source_status = source.status()
            log_format = log_input.parser.format
            rejection = log_input.parser.format_rejection
            is_available_file = isinstance(source, FileSource) and source_status.available
            sources.append(
                SourceReport(
                    kind=source.kind,
                    label=source.query if isinstance(source, LokiSource) else source.label,
                    server_name=ingestion_service.server_for(log_input),
                    log_format=log_format.name if log_format else None,
                    available=source_status.available,
                    reason=source_status.reason,
                    parsed_lines=log_input.parser.parsed_lines,
                    last_read_at=log_input.last_read_at,
                    last_parsed_at=log_input.last_parsed_at,
                    format_rejection=rejection.reason if rejection else None,
                    detected_format=rejection.detected if rejection else None,
                    size_bytes=source.size_bytes if is_available_file else None,
                    modified_at=source.modified_at if is_available_file else None,
                )
            )
        batch_error = ingestion_service.last_batch_error
        if batch_error is not None:
            last_error = LastErrorReport(message=batch_error.message, at=batch_error.at)

    error_sources, error_ignored_lines, error_dropped_lines = _build_error_sources(app, settings)

    return HeartbeatPayload(
        health=msgspec.to_builtins(health_response),
        jobs=jobs,
        last_error=last_error,
        lines_5m=lines_5m,
        failed_5m=failed_5m,
        written_5m=written_5m,
        written_per_minute=written_per_minute,
        written_per_minute_until=written_per_minute_until,
        failed_batches_5m=failed_batches_5m,
        processed_records=processed_records,
        skipped_lines=skipped_lines,
        ignored_lines=ignored_lines,
        recent_starts=recent_starts,
        name_conflict_at=name_conflict_at,
        server_names=settings.ingest_server_names(),
        sources=sources,
        error_sources=error_sources,
        error_ignored_lines=error_ignored_lines,
        error_dropped_lines=error_dropped_lines,
        instance_name_source=settings.instance_name_source,
        database_link=database_link,
    )

"""Stats API endpoint for log parser statistics."""
from __future__ import annotations

from litestar import Request, get
from litestar.di import NamedDependency, Provide
from litestar.params import SkipValidation

from geometrikks.config.settings import Settings
from geometrikks.domain.system.dependencies import (
    provide_error_ingestion_service,
    provide_ingestion_service,
)
from geometrikks.domain.system.schemas import (
    ErrorSourceStatsView,
    IngestionStatsResponse,
    LokiSourceStats,
)
from geometrikks.server import runtime
from geometrikks.services.ingestion import LogIngestionService
from geometrikks.services.ingestion.error_service import ErrorLogIngestionService
from geometrikks.services.logsources import LokiSource


def _loki_sources(service: LogIngestionService) -> list[LokiSourceStats]:
    sources: list[LokiSourceStats] = []
    for log_input in service.inputs:
        source = log_input.source
        if not isinstance(source, LokiSource):
            continue
        status = source.status()
        parser = log_input.parser
        sources.append(
            LokiSourceStats(
                query=source.query,
                label=source.label,
                server=service.server_for(log_input),
                available=status.available,
                reason=status.reason,
                log_format=parser.format.name if parser.format else None,
                parsed_lines=parser.parsed_lines,
            )
        )
    return sources


def _unavailable_error_reason(request: Request, service: ErrorLogIngestionService | None) -> str:
    if service is not None and (service.unexpected_stop or service.reload_failed):
        return "failed"
    if not runtime.is_db_available(request.app):
        return "paused"
    if runtime.is_error_ingestion_failed(request.app):
        return "failed"
    return "paused"


def _error_sources(
    request: Request, settings: Settings, service: ErrorLogIngestionService | None
) -> list[ErrorSourceStatsView]:
    if not settings.logparser.error_log_paths:
        return []
    if service is not None and service.is_running and not service.reload_failed:
        return [
            ErrorSourceStatsView(
                name=source.name, available=source.available, reason=source.reason, lines_read=source.lines_read
            )
            for source in service.source_stats()
        ]
    reason = _unavailable_error_reason(request, service)
    if service is not None:
        return [
            ErrorSourceStatsView(
                name=error_input.source.label, available=False, reason=reason, lines_read=error_input.lines_read
            )
            for error_input in service.inputs
        ]
    return [
        ErrorSourceStatsView(name=str(path), available=False, reason=reason, lines_read=0)
        for path in settings.logparser.error_log_paths
    ]


@get(
    "/stats",
    tags=["Analytics"],
    summary="Get the log ingestion counters",
    description=(
        "Returns the line and record counters of this process, and the state of each Loki query in "
        "LOKI_QUERIES. The counters start at zero when the process starts. Without an ingestion service, "
        "as with LOGPARSER_ENABLED=false, every counter is 0, `isRunning` is false and `lokiSources` is empty. "
        "`errorSources` lists each path in LOGPARSER_ERROR_LOG_PATHS whether or not access ingestion runs, "
        "and is empty when none are set."
    ),
    dependencies={
        "ingestion_service": Provide(provide_ingestion_service, sync_to_thread=False),
        "error_ingestion_service": Provide(provide_error_ingestion_service, sync_to_thread=False),
    },
)
async def stats(
    request: Request,
    settings: NamedDependency[SkipValidation[Settings]],
    ingestion_service: NamedDependency[LogIngestionService | None],
    error_ingestion_service: NamedDependency[ErrorLogIngestionService | None],
) -> IngestionStatsResponse:
    """Get log parser and ingestion statistics.

    Returns zeros if the ingestion service is not available (degraded mode).
    """
    error_sources = _error_sources(request, settings, error_ingestion_service)
    if ingestion_service is None:
        return IngestionStatsResponse(
            total_parsed_lines=0,
            total_skipped_lines=0,
            total_pending_records=0,
            total_ignored_lines=0,
            total_processed=0,
            is_running=False,
            error_sources=error_sources,
        )

    return IngestionStatsResponse(
        total_parsed_lines=ingestion_service.parsed_lines,
        total_skipped_lines=ingestion_service.skipped_lines,
        total_pending_records=ingestion_service.pending_records,
        total_ignored_lines=ingestion_service.ignored_lines,
        total_processed=ingestion_service.total_processed,
        is_running=ingestion_service.is_running,
        loki_sources=_loki_sources(ingestion_service),
        error_sources=error_sources,
    )

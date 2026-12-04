"""Dependency providers for the system (operational) domain."""
from __future__ import annotations

from litestar import Request

from geometrikks.server import runtime
from geometrikks.services.ingestion import LogIngestionService
from geometrikks.services.ingestion.error_service import ErrorLogIngestionService


def provide_ingestion_service(request: Request) -> LogIngestionService | None:
    """Provide the LogIngestionService from app state.

    Returns None if the service is not available (degraded mode).
    """
    return runtime.get_ingestion_service(request.app)


def provide_error_ingestion_service(request: Request) -> ErrorLogIngestionService | None:
    """Provide the ErrorLogIngestionService from app state, or None when none is attached."""
    return runtime.get_error_ingestion_service(request.app)

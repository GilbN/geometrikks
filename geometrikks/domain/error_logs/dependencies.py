"""Dependency providers for the error logs domain."""
from __future__ import annotations

from litestar.di import NamedDependency
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.domain.error_logs.services import ErrorLogService, ErrorProblemService
from geometrikks.domain.logs.services import AccessLogService


async def provide_error_log_service(db_session: NamedDependency[AsyncSession]) -> ErrorLogService:
    """Provide ErrorLogService on the request session."""
    return ErrorLogService(session=db_session, wrap_exceptions=False)


async def provide_error_problem_service(db_session: NamedDependency[AsyncSession]) -> ErrorProblemService:
    """Provide ErrorProblemService on the request session."""
    return ErrorProblemService(session=db_session, wrap_exceptions=False)


async def provide_access_log_service(db_session: NamedDependency[AsyncSession]) -> AccessLogService:
    """Provide AccessLogService on the request session, for the access log routes this domain serves."""
    return AccessLogService(session=db_session, wrap_exceptions=False)

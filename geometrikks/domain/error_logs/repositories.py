"""Repositories for error log lines and problems."""

from __future__ import annotations

from advanced_alchemy.repository import SQLAlchemyAsyncRepository

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem


class ErrorLogRepository(SQLAlchemyAsyncRepository[ErrorLog]):
    model_type = ErrorLog


class ErrorProblemRepository(SQLAlchemyAsyncRepository[ErrorProblem]):
    model_type = ErrorProblem
    id_attribute = "key"

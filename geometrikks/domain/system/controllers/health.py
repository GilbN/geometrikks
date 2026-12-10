"""Health (liveness) and readiness endpoints.

/health is safe for container HEALTHCHECK / LB probes: it returns 200 as
long as the app process serves requests; component states live in the
payload and never flip the status code. /health/ready returns 503 until
the database answers (and, in agent mode, until the startup schema gate
has passed), for orchestrators that want a real readiness gate.
"""
from __future__ import annotations

from litestar import Litestar, Request, Response, get
from litestar.di import NamedDependency, Provide
from litestar.openapi.datastructures import ResponseSpec
from litestar.params import SkipValidation
from litestar.status_codes import HTTP_200_OK, HTTP_503_SERVICE_UNAVAILABLE
from sqlalchemy import text

from geometrikks.config.settings import Settings
from geometrikks.domain.system.dependencies import provide_ingestion_service as pis
from geometrikks.domain.system.health_report import build_health_response
from geometrikks.domain.system.schemas import HealthResponse, ReadinessResponse
from geometrikks.server.api_key_auth import NO_CREDENTIALS_SECURITY
from geometrikks.services.ingestion import LogIngestionService


async def _database_reachable(app: Litestar, timeout: float = 2.0) -> bool:
    """SELECT 1 against the app's database with a short timeout; False on any failure."""
    import asyncio

    from geometrikks.server.plugins import get_app_db_config

    try:
        async def _probe() -> None:
            async with get_app_db_config(app).get_engine().connect() as conn:
                await conn.execute(text("SELECT 1"))

        await asyncio.wait_for(_probe(), timeout=timeout)
        return True
    except Exception:
        return False


@get(
    "/health",
    tags=["Health"],
    security=NO_CREDENTIALS_SECURITY,
    summary="Check that the app is up and how its parts are doing",
    description=(
        "Answers 200 whenever the process serves requests, so Docker and load balancers can use it as a "
        "liveness probe. Read `status` and the component objects to find a problem, and `advisories` for what "
        "needs fixing. No credentials needed."
    ),
    dependencies={"ingestion_service": Provide(pis, sync_to_thread=False)},
)
async def health(
    request: Request,
    ingestion_service: NamedDependency[LogIngestionService | None],
    settings: NamedDependency[SkipValidation[Settings]],
) -> HealthResponse:
    """Liveness + component detail. Always 200 while the app is up."""
    db_reachable = await _database_reachable(request.app)
    return build_health_response(
        request.app, settings, ingestion_service, db_reachable=db_reachable
    )


@get(
    "/health/ready",
    tags=["Health"],
    security=NO_CREDENTIALS_SECURITY,
    summary="Check that the app is ready for traffic",
    description=(
        "Answers 200 with `ready` true when `SELECT 1` against the database returns within two seconds, and "
        "503 with `ready` false otherwise. The head runs the query on every request, so a ready app goes back "
        "to 503 when the database drops. An agent answers 503 without querying until its startup schema check "
        "passes. After that it queries like the head, and an agent whose check timed out stays at 503 until "
        "it restarts. "
        "No credentials needed."
    ),
    responses={
        HTTP_503_SERVICE_UNAVAILABLE: ResponseSpec(
            data_container=ReadinessResponse,
            description=(
                "Database unreachable, or an agent whose schema gate has not "
                "passed; the app is not ready for traffic."
            ),
        )
    },
)
async def health_ready(
    request: Request,
    settings: NamedDependency[SkipValidation[Settings]],
) -> Response[ReadinessResponse]:
    """Readiness: the database answers and, in agent mode, the startup schema
    gate passed. A schema-timeout agent never starts ingestion, so it stays
    503 and an orchestrator restart re-runs the wait."""
    schema_gate_passed = (
        not settings.is_agent
        or getattr(request.app.state, "schema_wait_result", None) in ("ready", "newer")
    )
    if schema_gate_passed and await _database_reachable(request.app):
        return Response(ReadinessResponse(ready=True), status_code=HTTP_200_OK)
    return Response(ReadinessResponse(ready=False), status_code=HTTP_503_SERVICE_UNAVAILABLE)

"""The small, authenticated dashboard overview."""

from __future__ import annotations

from litestar import Controller, Request, get
from litestar.di import NamedDependency, Provide
from litestar.params import SkipValidation
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.config.settings import Settings
from geometrikks.domain.analytics.dependencies import provide_summary_stats_repo
from geometrikks.domain.analytics.repositories import SummaryStatsRepository
from geometrikks.domain.instances import services as instance_services
from geometrikks.domain.instances.views import InstancesResponse
from geometrikks.domain.integrations.schemas import IntegrationSummary
from geometrikks.domain.integrations.services import IntegrationSummaryService
from geometrikks.lib.time_ranges import Window, relative_range


def provide_summary_service(
    request: Request, db_session: NamedDependency[AsyncSession],
    settings: NamedDependency[SkipValidation[Settings]],
    summary_stats_repo: NamedDependency[SummaryStatsRepository],
) -> IntegrationSummaryService:
    """Share the request session with traffic and existing instance evaluation."""
    async def instances() -> InstancesResponse:
        return await instance_services.list_instances(
            db_session, instance_services.head_identity(request.app, settings),
        )

    return IntegrationSummaryService(
        app=request.app, settings=settings, session=db_session,
        traffic_repo=summary_stats_repo, instance_reader=instances,
    )


class IntegrationController(Controller):
    path = "/integration"
    tags = ["Integrations"]
    dependencies = {
        "summary_stats_repo": Provide(provide_summary_stats_repo),
        "summary_service": Provide(provide_summary_service, sync_to_thread=False),
    }

    @get(
        "/summary",
        summary="Get a compact dashboard overview",
        description=(
            "Get traffic totals, instance health, local ingestion status and active CrowdSec decision counts. "
            "The default window is 24h. The maximum is 365 days. Traffic totals match analytics/summary "
            "and use whole aggregate buckets for ranges over 24 hours. latestEventAt is the latest retained "
            "log timestamp. Agent activity comes from heartbeats. Local ingestion covers only this process. "
            "Each section includes available, reason and data. If a section is unavailable, data is null. "
            "The server reads the sections in sequence. Each database section has a three-second deadline. "
            "The CrowdSec count uses the poller's decision list when available. Otherwise, the server "
            "queries the LAPI with a two-second deadline."
        ),
        response_headers={"Cache-Control": "no-store"},
    )
    async def summary(
        self, summary_service: NamedDependency[SkipValidation[IntegrationSummaryService]], window: Window = "24h",
    ) -> IntegrationSummary:
        return await summary_service.summary(relative_range(window if window is not None else "24h"))

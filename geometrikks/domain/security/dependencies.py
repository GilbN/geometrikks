"""Dependency providers for the security (CrowdSec) domain."""
from __future__ import annotations

from litestar import Request
from litestar.di import NamedDependency
from litestar.params import SkipValidation
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.config.settings import Settings
from geometrikks.domain.security.repositories import (
    DropTrafficRepository,
    SecurityEnrichmentRepository,
)
from geometrikks.server import runtime
from geometrikks.services.crowdsec import CrowdSecService
from geometrikks.services.crowdsec.stream import CrowdSecStreamPoller
from geometrikks.services.geoip.locator import GeoIpLocator


def provide_crowdsec_service(request: Request) -> CrowdSecService | None:
    """Provide the CrowdSecService from app state.

    Returns None when the integration is not enabled (no LAPI URL/bouncer key).
    """
    return runtime.get_crowdsec_service(request.app)


def provide_crowdsec_poller(request: Request) -> CrowdSecStreamPoller | None:
    """Provide the CrowdSec decision-stream poller from app state.

    Returns None when CrowdSec is disabled or the app is DB-degraded.
    """
    return runtime.get_crowdsec_poller(request.app)


async def provide_security_enrichment_repo(
    db_session: NamedDependency[AsyncSession],
) -> SecurityEnrichmentRepository:
    """Provide SecurityEnrichmentRepository for decision enrichment."""
    return SecurityEnrichmentRepository(session=db_session)


async def provide_drop_traffic_repo(
    db_session: NamedDependency[AsyncSession],
) -> DropTrafficRepository:
    """Provide DropTrafficRepository for the DROP network traffic views."""
    return DropTrafficRepository(session=db_session)


def provide_geoip_locator(
    request: Request, settings: NamedDependency[SkipValidation[Settings]]
) -> GeoIpLocator | None:
    """Provide GeoLite2 lookups for IPs without stored traffic.

    Returns None in geo-degraded mode.
    """
    if not runtime.is_geoip_available(request.app):
        return None
    return GeoIpLocator(settings.geoip.db_path, settings.geoip.locales, settings.geoip.provider)

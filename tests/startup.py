from unittest.mock import AsyncMock, MagicMock

import pytest

from geometrikks.server import lifecycle as lc
from geometrikks.services.geoip import downloader


def patch_startup(
    monkeypatch: pytest.MonkeyPatch, *, db_available: bool = True,
    ensure: AsyncMock | None = None,
    ensure_asn: AsyncMock | None = None,
) -> tuple[MagicMock, AsyncMock]:
    sqlalchemy_config = MagicMock()

    ingestion = MagicMock()
    ingestion.start = AsyncMock()
    ingestion.stop = AsyncMock()

    monkeypatch.setattr(lc, "_db_available", AsyncMock(return_value=db_available))
    monkeypatch.setattr(lc, "get_app_db_config", lambda app: sqlalchemy_config)
    monkeypatch.setattr(lc, "migrate_database", AsyncMock())
    monkeypatch.setattr(lc, "setup_timescaledb", AsyncMock())
    monkeypatch.setattr(lc, "revoke_sessions_if_auth_changed", AsyncMock(return_value=False))
    monkeypatch.setattr(downloader, "ensure_geoip_database", ensure or AsyncMock(return_value=True))
    monkeypatch.setattr(downloader, "ensure_asn_database", ensure_asn or AsyncMock(return_value=False))
    resolve_self_location = AsyncMock(return_value=None)
    monkeypatch.setattr(lc, "resolve_self_location", resolve_self_location)
    monkeypatch.setattr(lc, "create_scheduler", AsyncMock(return_value=MagicMock()))
    monkeypatch.setattr(lc, "LogParser", MagicMock())
    monkeypatch.setattr(lc, "LogIngestionService", MagicMock(return_value=ingestion))
    return ingestion, resolve_self_location

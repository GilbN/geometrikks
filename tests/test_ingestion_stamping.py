"""Ingestion stamps the server name and source format onto AccessLog rows."""
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import MagicMock

import pytest

from geometrikks.services.ingestion.service import LogIngestionService
from geometrikks.services.logparser.schemas import (
    ParsedAccessLog,
    ParsedGeoData,
    ParsedLogRecord,
)


def _parsed(ts: datetime, *, connection: int | None = None) -> ParsedAccessLog:
    return ParsedAccessLog(
        timestamp=ts, ip_address="203.0.113.7", remote_user=None, method="GET",
        url="/admin", http_version="HTTP/2.0", status_code=200, bytes_sent=10,
        referrer=None, user_agent=None, request_time=0.1,
        upstream_response_time=None, host="example.com",
        country_code="GB", country_name="United Kingdom", city="London",
        connection=connection,
    )


def test_to_access_log_model_stamps_server_and_format() -> None:
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused", server="myserver",
    )
    model = service._to_access_log_model(
        _parsed(datetime.now(UTC), connection=8563), log_format="geometrikks-json"
    )
    assert model.server == "myserver"
    assert model.log_format == "geometrikks-json"
    assert model.url == "/admin"
    assert model.connection == 8563


@pytest.mark.anyio
async def test_process_record_stamps_asn_on_geo_event() -> None:
    service = LogIngestionService(
        inputs=[], session_maker=cast("Any", None), geoip_path="unused", server="myserver",
    )
    geo = ParsedGeoData(
        latitude=51.5, longitude=-0.1, geohash="gcpvj0", country_code="GB",
        country_name="United Kingdom", timestamp=datetime.now(UTC),
        autonomous_system_number=1221, autonomous_system_organization="Telstra Pty Ltd",
    )
    record = ParsedLogRecord(ip_address="1.128.0.0", geo_data=geo, access_log=None, raw_line="raw")
    service._location_cache[geo.geohash] = 42
    repos = MagicMock()

    await service._process_record(record, repos, {"geo": 0, "log": 0, "debug": 0})

    added = repos.geo_event.session.add.call_args[0][0]
    assert added.location_id == 42
    assert added.autonomous_system_number == 1221
    assert added.autonomous_system_organization == "Telstra Pty Ltd"

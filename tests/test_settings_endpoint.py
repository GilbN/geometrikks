"""The settings endpoint exposes only the fields the browser needs."""
from __future__ import annotations

import pytest
from litestar import Litestar
from litestar.testing import TestClient

from geometrikks.domain.system.controllers.settings import read_settings
from geometrikks.server.routes import create_api_v1_router
from geometrikks.services.geoip.self_location import SelfLocation
from tests.support import ambient_settings_dependency


def make_app() -> Litestar:
    app = Litestar(
        route_handlers=[create_api_v1_router([read_settings])],
        dependencies=ambient_settings_dependency(),
    )
    app.state.self_location = SelfLocation(40.7128, -74.006, "external_ip")
    return app


def test_settings_response_is_whitelisted():
    with TestClient(app=make_app()) as client:
        response = client.get("/api/v1/settings")

    assert response.status_code == 200
    body = response.json()
    assert body["name"]
    assert body["version"]
    assert body["environment"]
    assert body["runtime"] == {"container": False, "imageTag": None}
    assert "logPaths" in body["logparser"]
    assert "rawRetentionDays" in body["analytics"]
    assert body["map"] == {
        "serverLatitude": 40.7128,
        "serverLongitude": -74.006,
        "serverLocationSource": "external_ip",
        "cartoApiKey": None,
        "esriApiKey": None,
        "defaultView": None,
    }

    # Credential material absent anywhere in the payload
    flat = str(body).lower()
    for forbidden in ("password", "geopass", "database", "db_", "admin"):
        assert forbidden not in flat, f"leaked: {forbidden}"


def test_settings_reports_container_build_metadata(monkeypatch):
    monkeypatch.setenv("APP_RUNTIME", "container")
    monkeypatch.setenv("APP_IMAGE_TAG", "v0.2.2-dev.4")

    with TestClient(app=make_app()) as client:
        body = client.get("/api/v1/settings").json()

    assert body["runtime"] == {
        "container": True,
        "imageTag": "v0.2.2-dev.4",
    }


@pytest.mark.parametrize(
    ("setting", "value", "field", "expected"),
    [
        ("MAP_CARTO_API_KEY", "carto-public-key", "cartoApiKey", "carto-public-key"),
        ("MAP_ESRI_API_KEY", "esri-public-key", "esriApiKey", "esri-public-key"),
        (
            "MAP_DEFAULT_VIEW", "71.129982,27.653369,15", "defaultView",
            {"latitude": 71.129982, "longitude": 27.653369, "zoom": 15.0},
        ),
    ],
)
def test_settings_exposes_map_keys_and_default_view(monkeypatch, setting, value, field, expected):
    """MapLibre sends each provider's public key in tile requests."""
    monkeypatch.setenv(setting, value)

    with TestClient(app=make_app()) as client:
        body = client.get("/api/v1/settings").json()

    assert body["map"][field] == expected

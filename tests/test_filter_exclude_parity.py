"""Every list filter that keeps values has a twin that leaves them out."""

from __future__ import annotations

from typing import Any

import pytest
from litestar.dto._backend import DTOBackend

PAIRS = {
    "methodIn": "methodNotIn",
    "statusIn": "statusNotIn",
    "logFormatIn": "logFormatNotIn",
    "countryCodeIn": "countryCodeNotIn",
    "countryCode": "countryCodeNotIn",
    "cityIn": "cityNotIn",
    "city": "cityNotIn",
    "problemKeyIn": "problemKeyNotIn",
    "httpVersionIn": "httpVersionNotIn",
    "connectionIn": "connectionNotIn",
    "serverIn": "serverNotIn",
}
OUT_OF_SCOPE = {"/api/v1/abuseipdb/reports/history", "/api/v1/crowdsec/banned-locations"}
COVERED_PREFIXES = (
    "/api/v1/access-log-debug",
    "/api/v1/access-logs",
    "/api/v1/analytics",
    "/api/v1/error-logs",
    "/api/v1/geo-events",
    "/api/v1/geo-locations/geojson",
)

EXPECTED_PATHS = {
    "/api/v1/access-log-debug", "/api/v1/access-logs", "/api/v1/access-logs/timeline",
    "/api/v1/analytics/time-series", "/api/v1/analytics/top-asns", "/api/v1/analytics/top-cities",
    "/api/v1/analytics/top-countries", "/api/v1/analytics/top-ips", "/api/v1/analytics/top-urls",
    "/api/v1/analytics/top-user-agents",
    "/api/v1/error-logs", "/api/v1/error-logs/problems", "/api/v1/error-logs/problems/options",
    "/api/v1/error-logs/problems/{key}", "/api/v1/error-logs/timeline",
    "/api/v1/geo-events", "/api/v1/geo-events/logs", "/api/v1/geo-events/summary",
    "/api/v1/geo-events/time-series", "/api/v1/geo-events/top-asns", "/api/v1/geo-events/top-cities",
    "/api/v1/geo-events/top-countries", "/api/v1/geo-events/top-ips", "/api/v1/geo-locations/geojson",
}


@pytest.fixture
def openapi_document(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "openapi-docs-test")
    # Litestar remembers every DTO model name per process and qualifies repeats, so a fresh
    # registry gives each build the names the running app and /schema use.
    monkeypatch.setattr(DTOBackend, "_seen_model_names", set())
    from geometrikks.server.core import create_app

    return create_app().openapi_schema.to_schema()


def test_every_include_parameter_has_its_exclude(openapi_document: dict[str, Any]) -> None:
    missing: list[tuple[str, str]] = []
    for path, path_item in openapi_document["paths"].items():
        if not path.startswith(COVERED_PREFIXES) or path in OUT_OF_SCOPE or "get" not in path_item:
            continue
        parameters = [*path_item.get("parameters", []), *path_item["get"].get("parameters", [])]
        query_names = {parameter["name"] for parameter in parameters if parameter["in"] == "query"}
        missing.extend(
            (path, exclude_name)
            for include_name, exclude_name in PAIRS.items()
            if include_name in query_names and exclude_name not in query_names
        )
    assert sorted(set(missing)) == []


def test_the_covered_endpoints_are_the_expected_ones(openapi_document: dict[str, Any]) -> None:
    filtered_paths = set()
    for path, path_item in openapi_document["paths"].items():
        if path in OUT_OF_SCOPE or "get" not in path_item:
            continue
        parameters = [*path_item.get("parameters", []), *path_item["get"].get("parameters", [])]
        if any(parameter["in"] == "query" and parameter["name"] in PAIRS for parameter in parameters):
            filtered_paths.add(path)
    assert filtered_paths == EXPECTED_PATHS
    assert all(path.startswith(COVERED_PREFIXES) for path in filtered_paths)

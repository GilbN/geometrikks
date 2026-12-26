"""Every list filter that keeps values has a twin that leaves them out."""

from __future__ import annotations

from typing import Any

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


def test_every_include_parameter_has_its_exclude(openapi_document: dict[str, Any]) -> None:
    queries: dict[str, set[str]] = {}
    missing: list[tuple[str, str]] = []
    for path, path_item in openapi_document["paths"].items():
        if path in OUT_OF_SCOPE or "get" not in path_item:
            continue
        parameters = [*path_item.get("parameters", []), *path_item["get"].get("parameters", [])]
        query_names = {parameter["name"] for parameter in parameters if parameter["in"] == "query"}
        queries[path] = query_names
        missing.extend(
            (path, exclude_name)
            for include_name, exclude_name in PAIRS.items()
            if include_name in query_names and exclude_name not in query_names
        )
    assert {
        "asnIn", "asnNotIn", "methodNotIn", "statusNotIn", "logFormatNotIn", "countryCodeNotIn", "cityNotIn",
    } <= queries["/api/v1/access-logs"]
    assert queries["/api/v1/geo-events"].isdisjoint({"countryCodeNotIn", "cityNotIn"})
    assert PAIRS.keys() <= set().union(*queries.values())
    assert sorted(set(missing)) == []

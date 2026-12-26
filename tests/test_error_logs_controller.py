"""The error logs routes and their OpenAPI shape, without a database."""
from __future__ import annotations

from typing import Any

from litestar import Router
from litestar.di import Provide
from litestar.testing import TestClient

from geometrikks.domain.error_logs.controllers import ErrorLogController
from geometrikks.server.routes import API_V1_PREFIX
from tests.test_auth_endpoints import make_app

ERROR_LOG_OPERATIONS = {
    "/api/v1/error-logs",
    "/api/v1/error-logs/timeline",
    "/api/v1/error-logs/overview",
    "/api/v1/error-logs/facets",
    "/api/v1/error-logs/status",
    "/api/v1/error-logs/{log_id}",
    "/api/v1/error-logs/problems",
    "/api/v1/error-logs/problems/options",
    "/api/v1/error-logs/problems/labels",
    "/api/v1/error-logs/problems/{key}",
}


def _parameters(document: dict[str, Any], path: str) -> dict[str, dict[str, Any]]:
    return {parameter["name"]: parameter for parameter in document["paths"][path]["get"].get("parameters", [])}


def test_error_log_routes_carry_the_tag(openapi_document: dict[str, Any]) -> None:
    for path in ERROR_LOG_OPERATIONS:
        assert openapi_document["paths"][path]["get"]["tags"] == ["Error Logs"], path


SHARED_SCOPE_PARAMETERS = {
    "fromTimestamp", "toTimestamp", "window", "problemKeyIn",
    "levelIn", "levelNotIn", "logFormatIn", "logFormatNotIn",
    "contextIn", "contextNotIn", "methodIn", "httpVersionIn",
    "hostIn", "hostNotIn", "serverNameIn", "serverNameNotIn", "serverIn", "serverNotIn",
    "clientIpIn", "clientIpNotIn", "countryCodeIn", "cityIn", "asnIn", "asnNotIn",
    "upstreamIn", "upstreamNotIn", "connectionIn", "searchString", "excludeMutedIps",
    "problemKeyNotIn", "methodNotIn", "httpVersionNotIn", "connectionNotIn", "countryCodeNotIn", "cityNotIn",
}


def test_list_declares_the_shared_filters(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs")
    expected = SHARED_SCOPE_PARAMETERS | {"currentPage", "pageSize", "orderBy", "sortOrder"}
    assert expected <= set(parameters)
    assert parameters["searchString"]["description"]
    assert parameters["pageSize"]["schema"]["maximum"] == 1000
    assert "column" not in {name.lower() for name in parameters}


def test_connection_not_in_has_the_connection_schema(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs")

    def schema_without_description(name: str) -> dict[str, Any]:
        # Litestar copies each parameter's description into its schema, and the two descriptions differ.
        return {key: value for key, value in parameters[name]["schema"].items() if key != "description"}

    assert schema_without_description("connectionNotIn") == schema_without_description("connectionIn")


def test_facets_take_only_the_range(openapi_document: dict[str, Any]) -> None:
    assert set(_parameters(openapi_document, "/api/v1/error-logs/facets")) == {
        "fromTimestamp", "toTimestamp", "window",
    }


def test_problems_take_the_scope_tz_order_and_100_rows(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems")
    expected = SHARED_SCOPE_PARAMETERS | {"tz", "orderBy", "currentPage", "pageSize", "attentionOnly"}
    assert set(parameters) == expected
    assert parameters["pageSize"]["schema"]["maximum"] == 100
    assert parameters["orderBy"]["schema"]["enum"] == ["lastSeen", "lines"]


def test_problem_detail_takes_the_scope_and_tz(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems/{key}")
    assert {"key", "fromTimestamp", "window", "excludeMutedIps", "tz"} <= set(parameters)
    assert not {"orderBy", "pageSize", "currentPage"} & set(parameters)
    assert "404" in openapi_document["paths"]["/api/v1/error-logs/problems/{key}"]["get"]["responses"]


def test_problem_options_take_the_scope_q_and_limit(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems/options")
    expected = SHARED_SCOPE_PARAMETERS | {"q", "limit"}
    assert set(parameters) == expected
    assert parameters["q"]["schema"]["maxLength"] == 512
    assert parameters["limit"]["schema"]["minimum"] == 1
    assert parameters["limit"]["schema"]["maximum"] == 100


def test_problem_labels_take_only_keys(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems/labels")
    assert set(parameters) == {"key"}
    assert parameters["key"]["required"] is True
    assert parameters["key"]["schema"]["minItems"] == 1
    assert parameters["key"]["schema"]["maxItems"] == 100


def test_status_takes_no_parameters(openapi_document: dict[str, Any]) -> None:
    assert _parameters(openapi_document, "/api/v1/error-logs/status") == {}


def test_record_always_carries_access_match(openapi_document: dict[str, Any]) -> None:
    assert "accessMatch" in openapi_document["components"]["schemas"]["ErrorLogRecord"]["required"]


def test_record_takes_only_at_and_carries_no_problem_count(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/{log_id}")
    assert set(parameters) == {"log_id", "at"}
    assert parameters["at"]["required"] is True
    problem = openapi_document["components"]["schemas"]["ErrorLogRecordProblem"]
    assert "lines" not in problem["properties"]


def test_error_logs_need_a_session_or_key() -> None:
    def no_session() -> None:
        raise AssertionError("auth must reject the request before dependencies resolve")

    def no_engine() -> None:
        raise AssertionError("auth must reject the request before dependencies resolve")

    stubs = {
        "db_session": Provide(no_session, sync_to_thread=False),
        "db_engine": Provide(no_engine, sync_to_thread=False),
    }
    app = make_app(extra_handlers=[Router(path=API_V1_PREFIX, route_handlers=[ErrorLogController], dependencies=stubs)])
    with TestClient(app=app) as client:
        assert client.get("/api/v1/error-logs").status_code == 401


def test_error_match_lives_on_access_logs(openapi_document: dict[str, Any]) -> None:
    operation = openapi_document["paths"]["/api/v1/access-logs/{log_id}/error-match"]["get"]
    assert operation["tags"] == ["Access Logs"]
    assert operation["operationId"] == "ApiV1AccessLogsLogIdErrorMatchGetAccessLogErrorMatch"
    assert set(_parameters(openapi_document, "/api/v1/access-logs/{log_id}/error-match")) == {
        "log_id",
        "at",
        "fromTimestamp",
        "toTimestamp",
        "excludeMutedIps",
    }
    exclude_muted = _parameters(openapi_document, "/api/v1/access-logs/{log_id}/error-match")["excludeMutedIps"]
    assert "IP include" not in exclude_muted["description"]
    assert "line count" in exclude_muted["description"]
    schemas = openapi_document["components"]["schemas"]
    assert schemas["ErrorMatchResponse"]["required"] == ["match"]
    assert set(schemas["ErrorMatch"]["required"]) == {
        "line",
        "problemKey",
        "level",
        "signature",
        "problemLines",
        "matchKind",
    }
    assert schemas["ErrorMatch"]["properties"]["matchKind"]["enum"] == ["exact", "probable"]
    assert "matchKind" in schemas["AccessMatchRow"]["required"]
    assert schemas["AccessMatchRow"]["properties"]["matchKind"]["enum"] == ["exact", "probable"]
    assert "connection" in schemas["GetAccessLogAccessLogResponseBody"]["properties"]


def test_logs_domain_does_not_import_error_logs() -> None:
    import ast
    from pathlib import Path

    importers = []
    for module_path in sorted(Path("geometrikks/domain/logs").rglob("*.py")):
        for node in ast.walk(ast.parse(module_path.read_text())):
            if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("geometrikks.domain.error_logs"):
                importers.append(str(module_path))
    assert importers == []

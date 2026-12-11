"""The error logs routes and their OpenAPI shape, without a database."""
from __future__ import annotations

from typing import Any

import pytest
from litestar import Router
from litestar.di import Provide
from litestar.dto._backend import DTOBackend
from litestar.testing import TestClient

from geometrikks.domain.error_logs.controllers import ErrorLogController
from geometrikks.server.openapi_docs import API_TAGS
from geometrikks.server.routes import API_V1_PREFIX
from tests.test_auth_endpoints import make_app

ERROR_LOG_OPERATIONS = {
    "/api/v1/error-logs",
    "/api/v1/error-logs/timeline",
    "/api/v1/error-logs/facets",
    "/api/v1/error-logs/status",
    "/api/v1/error-logs/{log_id}",
    "/api/v1/error-logs/problems",
    "/api/v1/error-logs/problems/options",
    "/api/v1/error-logs/problems/labels",
    "/api/v1/error-logs/problems/{key}",
}


@pytest.fixture()
def openapi_document(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setenv("APP_ADMIN_PASSWORD", "openapi-docs-test")
    monkeypatch.setattr(DTOBackend, "_seen_model_names", set())
    from geometrikks.server.core import create_app

    return create_app().openapi_schema.to_schema()


def _parameters(document: dict[str, Any], path: str) -> dict[str, dict[str, Any]]:
    return {parameter["name"]: parameter for parameter in document["paths"][path]["get"].get("parameters", [])}


def test_error_logs_tag_in_api_tags() -> None:
    assert "Error Logs" in {tag.name for tag in API_TAGS}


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


def test_connection_not_in_shares_the_connection_bounds(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs")
    # Litestar copies each parameter's description into its schema, and the two descriptions differ.
    exclude_schema = {key: value for key, value in parameters["connectionNotIn"]["schema"].items() if key != "description"}
    include_schema = {key: value for key, value in parameters["connectionIn"]["schema"].items() if key != "description"}
    assert exclude_schema == include_schema


def test_facets_take_only_the_range(openapi_document: dict[str, Any]) -> None:
    assert set(_parameters(openapi_document, "/api/v1/error-logs/facets")) == {
        "fromTimestamp", "toTimestamp", "window",
    }


def test_problems_take_the_scope_tz_order_and_100_rows(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems")
    expected = SHARED_SCOPE_PARAMETERS | {"tz", "orderBy", "currentPage", "pageSize"}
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
    assert not {"tz", "orderBy", "pageSize", "currentPage"} & set(parameters)


def test_problem_labels_take_only_keys(openapi_document: dict[str, Any]) -> None:
    parameters = _parameters(openapi_document, "/api/v1/error-logs/problems/labels")
    assert set(parameters) == {"key"}
    assert parameters["key"]["required"] is True
    assert parameters["key"]["schema"]["minItems"] == 1
    assert parameters["key"]["schema"]["maxItems"] == 100


def test_static_problem_routes_precede_key_route() -> None:
    from litestar import Litestar

    from geometrikks.domain.error_logs.schemas import (
        ProblemLabel,
        ProblemOption,
        ProblemOptionList,
    )
    from geometrikks.domain.error_logs.services import (
        ErrorLogService,
        ErrorProblemService,
    )
    from geometrikks.server.exceptions import EXCEPTION_HANDLERS

    class StubErrorLogService(ErrorLogService):
        def __init__(self) -> None:
            pass

        async def problem_options(
            self, filters: Any, *, query: str | None = None, limit: int = 100
        ) -> ProblemOptionList:
            return ProblemOptionList(
                items=[ProblemOption(key="a" * 32, signature="stub signature", lines=3)],
                total=1,
            )

    class StubErrorProblemService(ErrorProblemService):
        def __init__(self) -> None:
            pass

        async def get_labels(self, keys: Any) -> list[ProblemLabel]:
            return [ProblemLabel(key="a" * 32, signature="stub signature")]

        async def get_one_or_none(self, *args: Any, **kwargs: Any) -> Any:
            raise AssertionError("static route must not reach get_problem")

    def provide_log_service() -> Any:
        return StubErrorLogService()

    def provide_problem_service() -> Any:
        return StubErrorProblemService()

    class StubController(ErrorLogController):
        dependencies = {
            **(ErrorLogController.dependencies or {}),
            "error_log_service": Provide(provide_log_service, sync_to_thread=False),
            "error_problem_service": Provide(provide_problem_service, sync_to_thread=False),
            "muted_networks": Provide(lambda: None, sync_to_thread=False),
            "db_session": Provide(lambda: None, sync_to_thread=False),
            "settings": Provide(lambda: None, sync_to_thread=False),
        }

    app = Litestar(
        route_handlers=[Router(path=API_V1_PREFIX, route_handlers=[StubController])],
        exception_handlers=EXCEPTION_HANDLERS,
    )
    with TestClient(app=app) as client:
        options = client.get("/api/v1/error-logs/problems/options", params={"window": "24h"})
        assert options.status_code == 200
        assert options.json() == {"items": [{"key": "a" * 32, "signature": "stub signature", "lines": 3}], "total": 1}

        bad_q = client.get("/api/v1/error-logs/problems/options", params={"window": "24h", "q": "bad\x00query"})
        assert bad_q.status_code == 400

        labels = client.get("/api/v1/error-logs/problems/labels", params={"key": "a" * 32})
        assert labels.status_code == 200
        assert labels.json() == {"items": [{"key": "a" * 32, "signature": "stub signature"}]}

        bad_key = client.get("/api/v1/error-logs/problems/labels", params={"key": "not-a-valid-key"})
        assert bad_key.status_code == 400


def test_status_takes_no_parameters(openapi_document: dict[str, Any]) -> None:
    assert _parameters(openapi_document, "/api/v1/error-logs/status") == {}


def test_record_always_carries_access_match(openapi_document: dict[str, Any]) -> None:
    assert "accessMatch" in openapi_document["components"]["schemas"]["ErrorLogRecord"]["required"]


def test_range_note_limits_later_lines_to_an_open_end(openapi_document: dict[str, Any]) -> None:
    description = openapi_document["paths"]["/api/v1/error-logs/facets"]["get"]["description"]
    assert "Without `toTimestamp` or `window`" in description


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


def test_error_match_keeps_its_operation_id(openapi_document: dict[str, Any]) -> None:
    operation = openapi_document["paths"]["/api/v1/access-logs/{log_id}/error-match"]["get"]
    assert operation["operationId"] == "ApiV1AccessLogsLogIdErrorMatchGetAccessLogErrorMatch"


def test_logs_domain_does_not_import_error_logs() -> None:
    import ast
    from pathlib import Path

    importers = []
    for module_path in sorted(Path("geometrikks/domain/logs").rglob("*.py")):
        for node in ast.walk(ast.parse(module_path.read_text())):
            if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("geometrikks.domain.error_logs"):
                importers.append(str(module_path))
    assert importers == []

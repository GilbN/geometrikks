"""LOKI_* settings and the rule that a Loki-only install tails no file."""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from geometrikks.config.introspection import build_settings_overview
from geometrikks.config.settings import LogParserSettings, LokiSettings, Settings

URL = "http://loki:3100"
QUERY_A = '{job="nginx"}'
QUERY_B = '{job="traefik"}'


def loki(**kwargs) -> LokiSettings:
    return LokiSettings(_env_file=None, **kwargs)


def test_defaults_mean_no_loki_source() -> None:
    settings = loki()
    assert settings.url is None
    assert settings.queries == []
    assert settings.formats == ["auto"]
    assert settings.server_names == []
    assert settings.poll_interval == 5.0
    assert settings.lookback == 60.0


def test_single_values_fan_out_over_queries() -> None:
    settings = loki(url=URL, queries=[QUERY_A, QUERY_B], formats=["nginx"], server_names=["edge"])
    assert settings.resolved_formats() == ["nginx", "nginx"]
    assert settings.resolved_server_names("fallback") == ["edge", "edge"]


def test_lists_map_by_position_and_empty_server_names_use_the_default() -> None:
    settings = loki(
        url=URL, queries=[QUERY_A, QUERY_B], formats=["nginx", "traefik-json"]
    )
    assert settings.resolved_formats() == ["nginx", "traefik-json"]
    assert settings.resolved_server_names("fallback") == ["fallback", "fallback"]


def test_env_accepts_a_single_selector_or_a_json_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOKI_URL", URL)
    monkeypatch.setenv("LOKI_QUERIES", '{job="nginx", env="prod"}')
    assert LokiSettings().queries == ['{job="nginx", env="prod"}']

    monkeypatch.setenv("LOKI_QUERIES", '["{job=\\"nginx\\"}", "{job=\\"traefik\\"}"]')
    monkeypatch.setenv("LOKI_SERVER_NAMES", '["edge-01", "edge-02"]')
    settings = LokiSettings()
    assert settings.queries == [QUERY_A, QUERY_B]
    assert settings.server_names == ["edge-01", "edge-02"]


def test_trailing_slash_is_stripped_from_the_url() -> None:
    assert loki(url="http://loki:3100/", queries=[QUERY_A]).url == "http://loki:3100"


@pytest.mark.parametrize(
    "kwargs, message",
    [
        pytest.param({"queries": [QUERY_A]}, "LOKI_QUERIES needs LOKI_URL", id="queries-without-url"),
        pytest.param({"url": URL}, "LOKI_URL needs at least one LOKI_QUERIES", id="url-without-queries"),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "username": "reader"},
            "LOKI_USERNAME and LOKI_PASSWORD must be set together",
            id="username-only",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "password": "s3cret"},
            "LOKI_USERNAME and LOKI_PASSWORD must be set together",
            id="password-only",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "formats": ["syslog"]},
            "Unknown Loki log format",
            id="unknown-format",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A, QUERY_B], "formats": ["nginx", "nginx", "nginx"]},
            "LOKI_FORMATS must be one value or match LOKI_QUERIES in length (2)",
            id="formats-length",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "server_names": ["a", "b"]},
            "LOKI_SERVER_NAMES must be one value or match LOKI_QUERIES in length (1)",
            id="server-names-length",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "server_names": [" "]},
            "LOKI_SERVER_NAMES entries must be non-empty",
            id="blank-server-name",
        ),
        pytest.param(
            {"url": URL, "queries": [" "]},
            "LOKI_QUERIES entries must be non-empty",
            id="blank-query",
        ),
        pytest.param(
            {"url": "loki:3100", "queries": [QUERY_A]},
            "LOKI_URL must be an absolute http(s) URL",
            id="url-without-scheme",
        ),
        pytest.param(
            {"url": "http://loki:bad", "queries": [QUERY_A]},
            "LOKI_URL has an invalid port",
            id="url-invalid-port",
        ),
        pytest.param(
            {"url": "http://reader:s3cret@loki:3100", "queries": [QUERY_A]},
            "LOKI_URL must not contain credentials",
            id="url-with-credentials",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "tenant_id": "café"},
            "LOKI_TENANT_ID must be ASCII",
            id="non-ascii-tenant-id",
        ),
        pytest.param(
            {"url": URL, "queries": [QUERY_A], "poll_interval": 0},
            "greater than 0",
            id="zero-poll-interval",
        ),
    ],
)
def test_rejections(kwargs: dict, message: str) -> None:
    with pytest.raises(ValidationError, match=re.escape(message)):
        loki(**kwargs)


def test_empty_tenant_id_means_no_tenant() -> None:
    assert loki(url=URL, queries=[QUERY_A], tenant_id="").tenant_id is None
    assert loki(url=URL, queries=[QUERY_A], tenant_id=" team-a ").tenant_id == "team-a"


def test_loki_only_install_tails_no_file(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")  # the suite's baseline pins it
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None),
        loki=loki(url=URL, queries=[QUERY_A]),
    )
    assert settings.logparser.log_paths == []


def test_explicit_log_paths_are_kept_next_to_loki() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, log_paths=[Path("/var/log/access/a.log")]),
        loki=loki(url=URL, queries=[QUERY_A]),
    )
    assert settings.logparser.log_paths == [Path("/var/log/access/a.log")]


def test_without_loki_the_default_file_stays(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")
    settings = Settings(_env_file=None, logparser=LogParserSettings(_env_file=None), loki=loki())
    assert settings.logparser.log_paths == [Path("/var/log/access/access.log")]


def test_env_log_paths_count_as_explicit(monkeypatch: pytest.MonkeyPatch) -> None:
    """The baseline env sets LOGPARSER_LOG_PATHS; that is an explicit choice and is kept."""
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None),
        loki=loki(url=URL, queries=[QUERY_A]),
    )
    assert settings.logparser.log_paths == [Path("/var/log/access/access.log")]


def test_ingest_server_names_is_files_then_loki_without_duplicates() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            log_paths=[Path("/a.log"), Path("/b.log")],
            server_name=["edge-01", "edge-02"],
        ),
        loki=loki(url=URL, queries=[QUERY_A, QUERY_B], server_names=["edge-02", "edge-03"]),
    )
    assert settings.ingest_server_names() == ["edge-01", "edge-02", "edge-03"]


def test_loki_only_ingest_server_names_fall_back_to_the_first_server_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(url=URL, queries=[QUERY_A]),
    )
    assert settings.ingest_server_names() == ["head"]


def test_without_queries_no_server_names_or_formats_resolve() -> None:
    settings = loki(server_names=["unused"], formats=["nginx"])
    assert settings.resolved_server_names("head") == []
    assert settings.resolved_formats() == []


def test_unused_loki_server_names_do_not_reach_ingest_server_names() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(server_names=["unused"]),
    )
    assert settings.ingest_server_names() == ["head"]


def test_password_is_a_secret_and_never_in_the_overview() -> None:
    settings = Settings(
        _env_file=None,
        loki=loki(url=URL, queries=[QUERY_A], username="reader", password="hunter2"),
    )
    assert isinstance(settings.loki.password, SecretStr)
    overview = build_settings_overview(settings)
    assert "hunter2" not in str(overview)


def test_loki_only_first_ingest_server_name_is_the_first_loki_server_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """import-logs stamps access_server_names()[0], so imports match live Loki rows."""
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(url=URL, queries=[QUERY_A], server_names=["edge-01"]),
    )
    assert settings.access_server_names()[0] == "edge-01"
    assert settings.ingest_server_names()[0] == "edge-01"


def test_ingest_server_names_includes_error_logs_while_access_server_names_excludes_them() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            log_paths=[Path("/a.log")],
            server_name=["edge-01"],
            error_log_paths=[Path("/e1.log"), Path("/e2.log")],
            error_log_server_names=["edge-01", "edge-err"],
        ),
        loki=loki(url=URL, queries=[QUERY_A], server_names=["edge-loki"]),
    )
    assert settings.access_server_names() == ["edge-01", "edge-loki"]
    assert settings.ingest_server_names() == ["edge-01", "edge-loki", "edge-err"]


def test_disabled_logparser_ingest_server_names_reports_only_error_log_servers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")
    error_only = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            enabled=False,
            server_name=["unused-host"],
            error_log_paths=[Path("/e.log")],
            error_log_server_names=["edge-err"],
        ),
        loki=loki(url=URL, queries=[QUERY_A], server_names=["unused-loki"]),
    )
    assert error_only.ingest_server_names() == ["edge-err"]
    assert error_only.access_server_names() == ["unused-loki"]

    no_sources = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, enabled=False, server_name=["head"]),
    )
    assert no_sources.ingest_server_names() == []
    assert no_sources.access_server_names() == ["head"]


def test_loki_error_log_only_install_keeps_default_access_file(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("LOGPARSER_LOG_PATHS")
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(
            url=URL,
            error_log_queries=['{job="nginx", stream="stderr"}'],
            error_log_formats=["nginx"],
        ),
    )
    assert settings.logparser.log_paths == [Path("/var/log/access/access.log")]
    assert settings.error_logs_enabled is True
    assert settings.loki.error_logs_enabled is True
    configs = settings.error_log_source_configs()
    assert len(configs) == 1
    assert configs[0].kind == "loki"
    assert configs[0].name == '{job="nginx", stream="stderr"}'
    assert configs[0].log_format == "nginx"
    assert configs[0].server_name == "head"


def test_loki_error_log_env_parsing_and_fan_out(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TZ", raising=False)
    monkeypatch.setenv("LOKI_URL", URL)
    monkeypatch.setenv("LOKI_ERROR_LOG_QUERIES", '["{job=\\"nginx\\"}", "{job=\\"caddy\\"}"]')
    monkeypatch.setenv("LOKI_ERROR_LOG_FORMATS", '["nginx", "caddy-json"]')
    monkeypatch.setenv("LOKI_ERROR_LOG_TIMEZONES", "Europe/Oslo")
    monkeypatch.setenv("LOKI_ERROR_LOG_SERVER_NAMES", '["edge-01", "edge-02"]')
    settings = Settings(_env_file=None)
    configs = settings.error_log_source_configs()
    assert [(c.kind, c.name, c.log_format, c.zone_name, c.server_name) for c in configs] == [
        ("loki", '{job="nginx"}', "nginx", "Europe/Oslo", "edge-01"),
        ("loki", '{job="caddy"}', "caddy-json", "Europe/Oslo", "edge-02"),
    ]


def test_loki_error_log_same_selector_as_access_is_allowed() -> None:
    selector = '{container="caddy"}'
    settings = Settings(
        _env_file=None,
        loki=loki(
            url=URL,
            queries=[selector],
            formats=["caddy-json"],
            error_log_queries=[selector],
            error_log_formats=["caddy-json"],
        ),
    )
    assert settings.loki.queries == [selector]
    assert settings.loki.error_log_queries == [selector]


def test_loki_error_log_server_name_fallback_uses_single_loki_server_name() -> None:
    single = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(
            url=URL,
            queries=[QUERY_A],
            server_names=["edge-loki"],
            error_log_queries=['{job="nginx-err"}'],
        ),
    )
    assert [c.server_name for c in single.error_log_source_configs()] == ["edge-loki"]

    multi = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(
            url=URL,
            queries=[QUERY_A, QUERY_B],
            server_names=["edge-01", "edge-02"],
            error_log_queries=['{job="nginx-err"}'],
        ),
    )
    assert [c.server_name for c in multi.error_log_source_configs()] == ["head"]

    error_only = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, server_name=["head"]),
        loki=loki(
            url=URL,
            server_names=["unused-access-server"],
            error_log_queries=['{job="nginx-err"}'],
        ),
    )
    assert [c.server_name for c in error_only.error_log_source_configs()] == ["head"]


@pytest.mark.parametrize(
    "kwargs, message",
    [
        pytest.param(
            {"error_log_queries": [QUERY_A]},
            "LOKI_ERROR_LOG_QUERIES needs LOKI_URL",
            id="error-queries-without-url",
        ),
        pytest.param(
            {"url": URL},
            "LOKI_URL needs at least one LOKI_QUERIES or LOKI_ERROR_LOG_QUERIES entry",
            id="url-without-any-queries",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": ["  "]},
            "LOKI_ERROR_LOG_QUERIES entries must be non-empty",
            id="blank-error-query",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A, f" {QUERY_A} "]},
            "LOKI_ERROR_LOG_QUERIES lists",
            id="duplicate-error-query",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A], "error_log_formats": ["auto"]},
            "LOKI_ERROR_LOG_FORMATS has unknown format",
            id="auto-not-allowed-for-error-format",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A], "error_log_timezones": ["Mars/Base"]},
            "LOKI_ERROR_LOG_TIMEZONES entry 'Mars/Base' is not an IANA time zone",
            id="invalid-error-timezone",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A], "error_log_timezones": ["Europe/" + "X" * 300]},
            "LOKI_ERROR_LOG_TIMEZONES",
            id="overlong-error-timezone-oserror",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A], "error_log_server_names": [" "]},
            "LOKI_ERROR_LOG_SERVER_NAMES entries must be non-empty",
            id="blank-error-server-name",
        ),
        pytest.param(
            {
                "url": URL,
                "error_log_queries": [QUERY_A, QUERY_B],
                "error_log_formats": ["nginx", "caddy-json", "traefik-json"],
            },
            "LOKI_ERROR_LOG_FORMATS must be one value or match LOKI_ERROR_LOG_QUERIES in length (2)",
            id="error-formats-length-mismatch",
        ),
        pytest.param(
            {
                "url": URL,
                "error_log_queries": [QUERY_A, QUERY_B],
                "error_log_timezones": ["UTC", "Europe/Oslo", "Asia/Tokyo"],
            },
            "LOKI_ERROR_LOG_TIMEZONES must be one value or match LOKI_ERROR_LOG_QUERIES in length (2)",
            id="error-timezones-length-mismatch",
        ),
        pytest.param(
            {
                "url": URL,
                "error_log_queries": [QUERY_A, QUERY_B],
                "error_log_server_names": ["a", "b", "c"],
            },
            "LOKI_ERROR_LOG_SERVER_NAMES must be one value or match LOKI_ERROR_LOG_QUERIES in length (2)",
            id="error-server-names-length-mismatch",
        ),
        pytest.param(
            {"url": URL, "error_log_queries": [QUERY_A], "username": "reader"},
            "LOKI_USERNAME and LOKI_PASSWORD must be set together",
            id="error-only-unpaired-auth",
        ),
    ],
)
def test_loki_error_log_rejections(kwargs: dict, message: str) -> None:
    with pytest.raises(ValidationError, match=re.escape(message)):
        loki(**kwargs)


def test_loki_error_log_server_name_max_length_validation() -> None:
    too_long = "e" * 256
    with pytest.raises(ValidationError, match="LOKI_ERROR_LOG_SERVER_NAMES"):
        loki(url=URL, error_log_queries=[QUERY_A], error_log_server_names=[too_long])
    with pytest.raises(ValidationError, match="LOKI_SERVER_NAMES"):
        Settings(
            _env_file=None,
            loki=loki(url=URL, queries=[QUERY_A], server_names=[too_long], error_log_queries=[QUERY_B]),
        )
    with pytest.raises(ValidationError, match="LOGPARSER_SERVER_NAME"):
        Settings(
            _env_file=None,
            logparser=LogParserSettings(_env_file=None, server_name=[too_long]),
            loki=loki(url=URL, error_log_queries=[QUERY_A]),
        )


def test_agent_with_logparser_disabled_and_loki_error_queries_is_valid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_MODE", "agent")
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOKI_URL", URL)
    monkeypatch.setenv("LOKI_ERROR_LOG_QUERIES", '{job="caddy-err"}')
    monkeypatch.setenv("LOKI_ERROR_LOG_FORMATS", "caddy-json")
    monkeypatch.setenv("LOKI_ERROR_LOG_SERVER_NAMES", "edge-caddy")
    settings = Settings(_env_file=None)
    assert settings.is_agent is True
    assert settings.error_logs_enabled is True
    assert settings.ingest_server_names() == ["edge-caddy"]


def test_error_log_timezone_warnings_combine_file_and_loki_independently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("TZ", raising=False)
    # Explicit file timezone must not suppress missing TZ warning for nginx Loki query.
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            error_log_paths=[Path("/logs/file-error.log")],
            error_log_timezones=["Europe/Oslo"],
        ),
        loki=loki(url=URL, error_log_queries=['{job="nginx-err"}']),
    )
    assert settings.error_log_timezone_unset() is True

    monkeypatch.setenv("TZ", "CET-1CEST")
    zone, warning = settings.error_log_timezone_default()
    assert zone == "UTC"
    assert warning is not None

    # JSON Loki error format with explicit file zone needs no TZ warning.
    json_loki = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            error_log_paths=[Path("/logs/file-error.log")],
            error_log_timezones=["Europe/Oslo"],
        ),
        loki=loki(url=URL, error_log_queries=['{job="caddy-err"}'], error_log_formats=["caddy-json"]),
    )
    assert json_loki.error_log_timezone_unset() is False
    assert json_loki.error_log_timezone_default() == ("UTC", None)

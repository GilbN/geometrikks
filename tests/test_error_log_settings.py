"""LOGPARSER_ERROR_LOG_* settings: parsing, defaults and validation."""

from pathlib import Path

import pytest
from pydantic import ValidationError

from geometrikks.config.settings import (
    ERROR_LOG_FORMATS,
    ERROR_LOG_SERVER_NAME_MAX_LENGTH,
    LOCAL_TIME_ERROR_LOG_FORMATS,
    LogParserSettings,
    Settings,
    default_error_log_timezone,
)
from geometrikks.services.logparser.error_formats import ERROR_FORMAT_ADAPTERS


@pytest.fixture(autouse=True)
def _no_tz(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TZ", raising=False)


def test_error_log_paths_single_and_json_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    assert LogParserSettings().error_log_paths == [Path("/logs/error.log")]

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    assert LogParserSettings().error_log_paths == [Path("/a.log"), Path("/b.log")]


def test_error_logs_off_by_default() -> None:
    settings = LogParserSettings()
    assert settings.error_log_paths == []
    assert settings.error_logs_enabled is False


def test_blank_error_log_paths_disable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "")
    settings = LogParserSettings()
    assert settings.error_log_paths == []
    assert settings.error_logs_enabled is False


def test_error_logs_enabled_with_a_path(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    assert LogParserSettings().error_logs_enabled is True


@pytest.mark.parametrize("paths", ['["/a.log",""]', '["/a.log","  "]'])
def test_blank_entry_in_paths_list_fails(monkeypatch: pytest.MonkeyPatch, paths: str) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", paths)
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_PATHS"):
        LogParserSettings()


def test_formats_default_nginx(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    assert LogParserSettings().resolved_error_log_formats() == ["nginx", "nginx"]


def test_blank_formats_and_zones_fall_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", "")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "")
    settings = LogParserSettings()
    assert settings.error_log_formats == []
    assert settings.error_log_timezones == []
    assert settings.resolved_error_log_formats() == ["nginx"]
    assert settings.resolved_error_log_timezones() == ["UTC"]

    monkeypatch.setenv("TZ", "Europe/Oslo")
    assert LogParserSettings().resolved_error_log_timezones() == ["Europe/Oslo"]


def test_single_values_fan_out_and_lists_map_by_position(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", "nginx")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", '["Europe/Oslo","America/New_York"]')
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_SERVER_NAMES", "edge")
    settings = LogParserSettings()
    assert settings.resolved_error_log_formats() == ["nginx", "nginx"]
    assert settings.resolved_error_log_timezones() == ["Europe/Oslo", "America/New_York"]
    assert settings.resolved_error_log_server_names() == ["edge", "edge"]


def test_unknown_format_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", "traefik")
    with pytest.raises(ValidationError, match="traefik"):
        LogParserSettings()


def test_length_mismatch_fails_only_with_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    zones = '["UTC","Europe/Oslo","Asia/Tokyo"]'
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", zones)
    without_paths = LogParserSettings()
    assert without_paths.error_log_timezones == ["UTC", "Europe/Oslo", "Asia/Tokyo"]
    assert without_paths.resolved_error_log_timezones() == []

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_TIMEZONES"):
        LogParserSettings()


@pytest.mark.parametrize(
    ("env_name", "value"),
    [
        ("LOGPARSER_ERROR_LOG_FORMATS", '["nginx","nginx","nginx"]'),
        ("LOGPARSER_ERROR_LOG_SERVER_NAMES", '["a","b","c"]'),
    ],
)
def test_other_length_mismatches_fail(monkeypatch: pytest.MonkeyPatch, env_name: str, value: str) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    monkeypatch.setenv(env_name, value)
    with pytest.raises(ValidationError, match=env_name):
        LogParserSettings()


@pytest.mark.parametrize(
    ("tz_env", "expected_zone", "warns"),
    [
        (":Europe/Oslo", "Europe/Oslo", False),
        ("Europe/Oslo", "Europe/Oslo", False),
        ("CET-1CEST", "UTC", True),
        ("/etc/localtime", "UTC", True),
        ("Europe/" + "X" * 300, "UTC", True),
        (None, "UTC", False),
    ],
)
def test_timezone_default_from_tz(
    monkeypatch: pytest.MonkeyPatch, tz_env: str | None, expected_zone: str, warns: bool
) -> None:
    zone, warning = default_error_log_timezone(tz_env)
    assert zone == expected_zone
    assert (warning is not None) is warns

    if tz_env is not None:
        monkeypatch.setenv("TZ", tz_env)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    assert LogParserSettings().resolved_error_log_timezones() == [expected_zone]


def test_unknown_timezone_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", "Mars/Base")
    with pytest.raises(ValidationError, match="Mars/Base"):
        LogParserSettings()


def test_server_names_fallback_after_legacy_merge(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_HOST_NAME", "edge")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    assert LogParserSettings().resolved_error_log_server_names() == ["edge"]


def test_blank_entry_in_server_names_list_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_SERVER_NAME", "web")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a.log","/b.log"]')
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_SERVER_NAMES", '["edge"," "]')
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_SERVER_NAMES"):
        LogParserSettings()

    monkeypatch.setenv("LOGPARSER_ERROR_LOG_SERVER_NAMES", " ")
    assert LogParserSettings().resolved_error_log_server_names() == ["web", "web"]


def test_agent_with_only_error_logs_is_valid(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_MODE", "agent")
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    settings = Settings()
    assert settings.is_agent is True
    assert settings.logparser.error_logs_enabled is True


def test_agent_with_no_sources_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_MODE", "agent")
    monkeypatch.setenv("LOGPARSER_ENABLED", "false")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "")
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_PATHS"):
        Settings()


def test_duplicate_error_log_paths_fail(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    error_log = tmp_path / "error.log"
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", f'["{error_log}", "./error.log"]')
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_PATHS"):
        LogParserSettings()


def test_distinct_error_log_paths_pass(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/a/error.log", "/b/error.log"]')
    assert len(LogParserSettings().error_log_paths) == 2


def test_unknown_tilde_user_path_does_not_break_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "~no-such-user-geometrikks/error.log")
    assert LogParserSettings().error_log_paths == [Path("~no-such-user-geometrikks/error.log")]


def test_tilde_and_home_paths_are_two_files_as_the_tail_opens_them(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # The tail opens a path as written, so "~/error.log" is a folder named "~" under the working directory.
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", f'["~/error.log", "{tmp_path / "error.log"}"]')
    assert len(LogParserSettings().error_log_paths) == 2


def test_server_name_length_matches_the_error_log_columns() -> None:
    from sqlalchemy import String

    from geometrikks.domain.error_logs.models import ErrorLog

    column_type = ErrorLog.__table__.c.server.type
    assert isinstance(column_type, String)
    assert column_type.length == ERROR_LOG_SERVER_NAME_MAX_LENGTH


def test_error_log_server_name_too_long_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_SERVER_NAMES", "e" * (ERROR_LOG_SERVER_NAME_MAX_LENGTH + 1))
    with pytest.raises(ValidationError, match="LOGPARSER_ERROR_LOG_SERVER_NAMES"):
        LogParserSettings()


def test_default_error_log_server_name_too_long_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_SERVER_NAME", "e" * (ERROR_LOG_SERVER_NAME_MAX_LENGTH + 1))
    with pytest.raises(ValidationError, match="LOGPARSER_SERVER_NAME"):
        LogParserSettings()


def test_long_server_name_passes_without_error_logs(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_SERVER_NAME", "e" * (ERROR_LOG_SERVER_NAME_MAX_LENGTH + 1))
    assert LogParserSettings().error_log_paths == []


def test_error_log_server_name_at_the_limit_passes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_SERVER_NAMES", "e" * ERROR_LOG_SERVER_NAME_MAX_LENGTH)
    assert LogParserSettings().resolved_error_log_server_names() == ["e" * ERROR_LOG_SERVER_NAME_MAX_LENGTH]


@pytest.mark.parametrize(
    ("tz_env", "zones", "expected"),
    [
        ("CET-1CEST", None, ("UTC", True)),
        ("CET-1CEST", "Europe/Oslo", ("UTC", False)),
        (":Europe/Oslo", None, ("Europe/Oslo", False)),
        (None, None, ("UTC", False)),
    ],
)
def test_error_log_timezone_default_returns_the_tz_warning(
    monkeypatch: pytest.MonkeyPatch, tz_env: str | None, zones: str | None, expected: tuple[str, bool]
) -> None:
    if tz_env is not None:
        monkeypatch.setenv("TZ", tz_env)
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    if zones is not None:
        monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", zones)
    zone, warning = LogParserSettings().error_log_timezone_default()
    assert (zone, warning is not None) == expected
    if warning is not None:
        assert "CET-1CEST" in warning


@pytest.mark.parametrize(
    ("tz_env", "paths", "zones", "expected"),
    [
        (None, "/logs/error.log", None, True),
        ("  ", "/logs/error.log", None, True),
        ("Europe/Oslo", "/logs/error.log", None, False),
        ("CET-1CEST", "/logs/error.log", None, False),
        (None, "/logs/error.log", "Europe/Oslo", False),
        (None, None, None, False),
    ],
)
def test_error_log_timezone_unset_only_when_error_logs_fall_back_to_utc_without_tz(
    monkeypatch: pytest.MonkeyPatch, tz_env: str | None, paths: str | None, zones: str | None, expected: bool
) -> None:
    monkeypatch.delenv("TZ", raising=False)
    if tz_env is not None:
        monkeypatch.setenv("TZ", tz_env)
    if paths is not None:
        monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", paths)
    if zones is not None:
        monkeypatch.setenv("LOGPARSER_ERROR_LOG_TIMEZONES", zones)
    assert LogParserSettings().error_log_timezone_unset() is expected


def test_error_log_format_constants_match_adapter_registry() -> None:
    assert set(ERROR_FORMAT_ADAPTERS) == set(ERROR_LOG_FORMATS)
    assert {
        name for name, adapter in ERROR_FORMAT_ADAPTERS.items() if adapter.uses_source_timezone
    } == LOCAL_TIME_ERROR_LOG_FORMATS


@pytest.mark.parametrize("log_format", ["caddy-json", "traefik-json"])
def test_json_error_formats_suppress_timezone_warnings(
    monkeypatch: pytest.MonkeyPatch, log_format: str
) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", "/logs/error.log")
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", log_format)
    settings = Settings()
    assert settings.logparser.resolved_error_log_formats() == [log_format]
    assert settings.error_log_timezone_unset() is False
    zone, warning = settings.error_log_timezone_default()
    assert zone == "UTC"
    assert warning is None

    monkeypatch.setenv("TZ", "CET-1CEST")
    settings_bad_tz = Settings()
    zone, warning = settings_bad_tz.error_log_timezone_default()
    assert zone == "UTC"
    assert warning is None
    assert settings_bad_tz.error_log_timezone_unset() is False


def test_mixed_nginx_and_json_formats_still_warn_on_missing_timezone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_PATHS", '["/logs/nginx.log","/logs/caddy.log"]')
    monkeypatch.setenv("LOGPARSER_ERROR_LOG_FORMATS", '["nginx","caddy-json"]')
    settings = Settings()
    assert settings.error_log_timezone_unset() is True
    assert [src.log_format for src in settings.error_log_source_configs()] == ["nginx", "caddy-json"]

    monkeypatch.setenv("TZ", "CET-1CEST")
    _zone, warning = Settings().error_log_timezone_default()
    assert warning is not None

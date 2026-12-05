"""The log-format-rejected advisory's wording, one case per remedy rule."""
from __future__ import annotations

from pathlib import Path
from typing import Literal

from geometrikks.config.settings import (
    AppSettings,
    LogParserSettings,
    LokiSettings,
    Settings,
)
from geometrikks.domain.system.format_rejection_advisory import format_rejected_advisory
from geometrikks.lib.advisories import LOG_FORMAT_REJECTED_ID, Advisory
from geometrikks.services.ingestion import FormatRejectedSource
from geometrikks.services.logparser.rejection import FormatRejection

USER_PATH = "/var/log/access/access_geometrikks_json.log"


def _settings(
    *,
    log_paths: list[str] | None = None,
    log_formats: list[str] | None = None,
    loki_queries: list[str] | None = None,
    mode: Literal["full", "agent"] = "full",
) -> Settings:
    loki = (
        LokiSettings(_env_file=None, url="http://loki:3100", queries=loki_queries, formats=["nginx"])
        if loki_queries
        else LokiSettings(_env_file=None)
    )
    return Settings(
        _env_file=None,
        app=AppSettings(_env_file=None, mode=mode),
        logparser=LogParserSettings(
            _env_file=None,
            log_paths=[Path(path) for path in log_paths or [USER_PATH]],
            log_formats=log_formats or ["auto"],
        ),
        loki=loki,
    )


def _source(
    *,
    label: str = USER_PATH,
    kind: str = "file",
    reason: str = "no-match",
    fmt: str = "traefik-json",
    detected: str | None = "geometrikks-json",
    auto: bool = False,
    adapter_raised: bool = False,
) -> FormatRejectedSource:
    return FormatRejectedSource(
        kind=kind,
        label=label,
        rejection=FormatRejection(
            reason=reason, format=fmt, detected=detected, auto=auto, adapter_raised=adapter_raised
        ),
    )


def _text(advisory: Advisory) -> str:
    return " ".join(part for part in (advisory.summary, advisory.detail, advisory.remedy) if part)


def test_single_file_no_match_with_detection() -> None:
    advisory = format_rejected_advisory([_source()], _settings(log_formats=["traefik-json"]))

    assert advisory.id == LOG_FORMAT_REJECTED_ID
    assert advisory.severity == "warning"
    assert USER_PATH in advisory.summary
    assert "traefik-json" in advisory.summary
    assert advisory.detail is not None
    assert "geometrikks-json" in advisory.detail
    assert "Debug Logs" in advisory.detail
    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_FORMATS" in advisory.remedy
    assert "geometrikks-json" in advisory.remedy
    assert "auto" in advisory.remedy
    assert advisory.remedy.endswith("restart GeoMetrikks.")


def test_auto_source_never_suggests_auto() -> None:
    advisory = format_rejected_advisory([_source(auto=True)], _settings())

    assert advisory.remedy is not None
    assert "or to auto" not in advisory.remedy


def test_adapter_raised_never_suggests_auto() -> None:
    advisory = format_rejected_advisory(
        [_source(adapter_raised=True)], _settings(log_formats=["traefik-json"])
    )

    assert advisory.remedy is not None
    assert "or to auto" not in advisory.remedy


def test_loki_names_loki_formats() -> None:
    advisory = format_rejected_advisory(
        [_source(kind="loki", label="loki:1", fmt="nginx")],
        _settings(loki_queries=['{job="nginx"}']),
    )

    assert "loki:1" in advisory.summary
    assert advisory.remedy is not None
    assert "LOKI_FORMATS" in advisory.remedy
    assert "LOGPARSER_LOG_FORMATS" not in advisory.remedy


def test_several_paths_ask_for_positional_entry() -> None:
    advisory = format_rejected_advisory(
        [_source()],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json", "nginx"]),
    )

    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_PATHS" in advisory.remedy
    assert "by position" in advisory.remedy
    assert "this source's entry" in advisory.remedy
    assert advisory.remedy.endswith("restart GeoMetrikks.")


def test_several_loki_queries_name_loki_queries() -> None:
    advisory = format_rejected_advisory(
        [_source(kind="loki", label="loki:1", fmt="nginx")],
        _settings(loki_queries=['{job="a"}', '{job="b"}']),
    )

    assert advisory.remedy is not None
    assert "LOKI_QUERIES" in advisory.remedy
    assert "LOGPARSER_LOG_PATHS" not in advisory.remedy


def test_geo_only_without_detection_names_proxy_fields_and_send_logs() -> None:
    advisory = format_rejected_advisory(
        [_source(reason="geo-only", detected=None)], _settings(log_formats=["traefik-json"])
    )

    assert "relaxed" in advisory.summary
    assert advisory.detail is not None
    assert "map" in advisory.detail
    assert advisory.remedy is not None
    assert "fields" in advisory.remedy
    assert "LOGPARSER_SEND_LOGS=false" in advisory.remedy
    assert "every source on this instance" in advisory.remedy
    assert "LOGPARSER_LOG_FORMATS" not in advisory.remedy
    assert advisory.remedy.endswith("restart GeoMetrikks.")


def test_geo_only_with_detection_uses_format_fix() -> None:
    advisory = format_rejected_advisory(
        [_source(reason="geo-only", detected="geometrikks-json")], _settings(log_formats=["traefik-json"])
    )

    assert advisory.remedy is not None
    assert "Set LOGPARSER_LOG_FORMATS to geometrikks-json" in advisory.remedy
    assert "LOGPARSER_SEND_LOGS" not in advisory.remedy


def test_no_match_without_detection_compares_with_the_proxy() -> None:
    advisory = format_rejected_advisory([_source(detected=None)], _settings(log_formats=["traefik-json"]))

    assert advisory.detail is not None
    assert "None of the formats" in advisory.detail
    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_FORMATS" in advisory.remedy
    assert "proxy writes" in advisory.remedy
    assert advisory.remedy.endswith("restart GeoMetrikks.")


def test_several_paths_single_value_says_write_a_list() -> None:
    advisory = format_rejected_advisory(
        [_source()],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json"]),
    )

    assert advisory.remedy is not None
    assert "applies to every source" in advisory.remedy
    assert "JSON list" in advisory.remedy
    assert "LOGPARSER_LOG_PATHS" in advisory.remedy


def test_several_paths_list_says_set_entry() -> None:
    advisory = format_rejected_advisory(
        [_source()],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json", "nginx"]),
    )

    assert advisory.remedy is not None
    assert "applies to every source" not in advisory.remedy
    assert "Set this source's entry to geometrikks-json, or to auto" in advisory.remedy


def _four_sources() -> list[FormatRejectedSource]:
    return [
        _source(label="/logs/a.log"),
        _source(label="/logs/b.log", reason="geo-only", detected=None),
        _source(label="/logs/c.log", detected=None),
        _source(label="/logs/d.log", reason="geo-only", detected=None),
    ]


def test_several_sources_summary_and_mixed_remedy() -> None:
    settings = _settings(
        log_paths=["/logs/a.log", "/logs/b.log", "/logs/c.log", "/logs/d.log"],
        log_formats=["traefik-json"],
    )
    advisory = format_rejected_advisory(_four_sources(), settings)

    assert "/logs/a.log" in advisory.summary
    assert "/logs/b.log" in advisory.summary
    assert "/logs/c.log" in advisory.summary
    assert "/logs/d.log" not in advisory.summary
    assert "and 1 more" in advisory.summary
    assert advisory.detail is not None
    assert "Settings > Status" in advisory.detail
    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_FORMATS" in advisory.remedy
    assert "LOGPARSER_SEND_LOGS=false" in advisory.remedy
    assert advisory.remedy.endswith("restart GeoMetrikks.")


def test_several_sources_on_an_agent_point_to_settings_agents() -> None:
    settings = _settings(
        log_paths=["/logs/a.log", "/logs/b.log", "/logs/c.log", "/logs/d.log"],
        log_formats=["traefik-json"],
        mode="agent",
    )
    advisory = format_rejected_advisory(_four_sources(), settings)

    assert advisory.detail is not None
    assert "Settings > Agents" in advisory.detail
    assert "Settings > Status" not in advisory.detail


def test_two_sources_summary_names_both_without_more() -> None:
    advisory = format_rejected_advisory(
        [_source(label="/logs/a.log"), _source(label="/logs/b.log")],
        _settings(log_paths=["/logs/a.log", "/logs/b.log"], log_formats=["traefik-json"]),
    )

    assert "/logs/a.log and /logs/b.log" in advisory.summary
    assert "more" not in advisory.summary


def test_wording_has_no_em_dashes() -> None:
    advisory = format_rejected_advisory(_four_sources(), _settings(log_formats=["traefik-json"]))

    assert "\N{EM DASH}" not in _text(advisory)

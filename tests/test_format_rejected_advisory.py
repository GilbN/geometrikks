"""The log-format-rejected advisory's wording, one case per remedy rule."""
from __future__ import annotations

from pathlib import Path
from typing import Literal

import pytest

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
    send_logs: bool = True,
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
            send_logs=send_logs,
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
    assert advisory.summary == f"{USER_PATH} doesn't match the traefik-json format."
    assert advisory.detail == (
        "Its newest lines look like geometrikks-json and fail even the relaxed traefik-json "
        "pattern, so lines like these don't reach the map and GeoMetrikks stores them on Debug "
        "Logs. "
        "Access log rows from it stay off until GeoMetrikks restarts."
    )
    assert advisory.remedy == (
        "Set LOGPARSER_LOG_FORMATS to geometrikks-json, or to auto, then restart GeoMetrikks."
    )


def test_send_logs_off_detail_leaves_out_access_log_rows() -> None:
    advisory = format_rejected_advisory(
        [_source()], _settings(log_formats=["traefik-json"], send_logs=False)
    )

    assert advisory.detail is not None
    assert "don't reach the map" in advisory.detail
    assert "Access log rows" not in advisory.detail


def test_several_sources_with_send_logs_off_leave_out_access_log_rows() -> None:
    advisory = format_rejected_advisory(
        [_source(label="/logs/a.log"), _source(label="/logs/b.log")],
        _settings(
            log_paths=["/logs/a.log", "/logs/b.log"], log_formats=["traefik-json"], send_logs=False
        ),
    )

    assert advisory.detail is not None
    assert "don't reach the map" in advisory.detail
    assert "Access log rows" not in advisory.detail


def test_no_detection_with_several_paths_makes_the_list_conditional() -> None:
    advisory = format_rejected_advisory(
        [_source(detected=None)],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json"]),
    )

    assert advisory.remedy == (
        "Compare LOGPARSER_LOG_FORMATS with the format your proxy writes and correct whichever is "
        "wrong. If you change LOGPARSER_LOG_FORMATS, write it as a JSON list that matches "
        "LOGPARSER_LOG_PATHS by position, since its one value, traefik-json, applies to every "
        "path. Then restart GeoMetrikks."
    )


def test_loki_position_note_counts_queries_from_one() -> None:
    advisory = format_rejected_advisory(
        [_source(kind="loki", label="loki:2", fmt="nginx")],
        _settings(loki_queries=['{job="a"}', '{job="b"}']),
    )

    assert advisory.remedy is not None
    assert "Loki sources count from 1, so loki:2 is the 2nd query." in advisory.remedy


def test_kind_needing_only_proxy_fields_gets_no_position_note() -> None:
    advisory = format_rejected_advisory(
        [
            _source(label="/a.log", reason="geo-only", detected=None),
            _source(kind="loki", label="loki:1", fmt="nginx"),
        ],
        _settings(
            log_paths=["/a.log", "/b.log"], log_formats=["traefik-json"], loki_queries=['{job="a"}']
        ),
    )

    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_PATHS" not in advisory.remedy
    assert "by position" not in advisory.remedy


def test_empty_sources_raise() -> None:
    with pytest.raises(ValueError):
        format_rejected_advisory([], _settings())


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


def test_no_detection_with_a_format_list_names_the_entry() -> None:
    advisory = format_rejected_advisory(
        [_source(detected=None)],
        _settings(
            log_paths=[USER_PATH, "/var/log/access/other.log"],
            log_formats=["traefik-json", "nginx"],
        ),
    )

    assert advisory.remedy == (
        "Compare this source's entry in LOGPARSER_LOG_FORMATS with the format your proxy writes "
        "and correct whichever is wrong. LOGPARSER_LOG_FORMATS is a JSON list that matches "
        "LOGPARSER_LOG_PATHS by position. Then restart GeoMetrikks."
    )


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
    assert advisory.remedy == (
        "Compare LOGPARSER_LOG_FORMATS with the format your proxy writes and correct whichever "
        "is wrong, then restart GeoMetrikks."
    )


def test_several_paths_single_value_says_write_a_list() -> None:
    advisory = format_rejected_advisory(
        [_source()],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json"]),
    )

    assert advisory.remedy is not None
    assert "LOGPARSER_LOG_FORMATS has one value, traefik-json, which applies to every path." in advisory.remedy
    assert "JSON list" in advisory.remedy
    assert "LOGPARSER_LOG_PATHS" in advisory.remedy


def test_several_paths_list_says_set_entry() -> None:
    advisory = format_rejected_advisory(
        [_source()],
        _settings(log_paths=[USER_PATH, "/var/log/access/other.log"], log_formats=["traefik-json", "nginx"]),
    )

    assert advisory.remedy is not None
    assert "applies to every path" not in advisory.remedy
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
    assert advisory.remedy == (
        "LOGPARSER_LOG_FORMATS has one value, traefik-json, which applies to every path. "
        "Write it as a JSON list that matches LOGPARSER_LOG_PATHS by position. "
        "Set the LOGPARSER_LOG_FORMATS entry for /logs/a.log to geometrikks-json, or to auto. "
        "Compare the LOGPARSER_LOG_FORMATS entry for /logs/c.log with the format its proxy "
        "writes and correct whichever is wrong. "
        "For each of /logs/b.log and /logs/d.log, make its proxy log the fields the "
        "traefik-json format needs, listed on the docs page for that proxy. "
        "If you only want the map, set LOGPARSER_SEND_LOGS=false instead. It turns access log "
        "rows off for every source on this instance and stops the warning for /logs/b.log and "
        "/logs/d.log. Then restart GeoMetrikks."
    )


def test_several_sources_offer_auto_per_source() -> None:
    advisory = format_rejected_advisory(
        [
            _source(label="/logs/a.log"),
            _source(label="/logs/b.log", auto=True),
            _source(label="/logs/c.log", adapter_raised=True),
            _source(label="/logs/d.log", detected=None),
        ],
        _settings(
            log_paths=["/logs/a.log", "/logs/b.log", "/logs/c.log", "/logs/d.log"],
            log_formats=["traefik-json", "auto", "traefik-json", "traefik-json"],
        ),
    )

    assert advisory.remedy is not None
    assert (
        "Set the LOGPARSER_LOG_FORMATS entry for /logs/a.log to geometrikks-json, or to auto."
        in advisory.remedy
    )
    assert (
        "Set the LOGPARSER_LOG_FORMATS entries for /logs/b.log and /logs/c.log to "
        "geometrikks-json." in advisory.remedy
    )
    assert advisory.remedy.count("or to auto") == 1


def test_file_and_loki_sources_name_each_setting() -> None:
    advisory = format_rejected_advisory(
        [_source(), _source(kind="loki", label="loki:1", fmt="nginx", detected="traefik-json")],
        _settings(log_formats=["traefik-json"], loki_queries=['{job="a"}']),
    )

    assert advisory.remedy is not None
    assert (
        f"Set LOGPARSER_LOG_FORMATS, which {USER_PATH} reads, to geometrikks-json, or to auto."
        in advisory.remedy
    )
    assert "Set LOKI_FORMATS, which loki:1 reads, to traefik-json, or to auto." in advisory.remedy
    assert "by position" not in advisory.remedy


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

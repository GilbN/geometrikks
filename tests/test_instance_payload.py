"""The heartbeat payload: schemas, lenient decoding, rolling counters and the builder."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from zoneinfo import ZoneInfo

import httpx2
import msgspec
import pytest
from litestar import Litestar

from geometrikks.config.settings import (
    AppSettings,
    GeoIPSettings,
    LogParserSettings,
    Settings,
)
from geometrikks.domain.instances.evaluation import evaluate_instance
from geometrikks.domain.instances.payload import RollingCounter, build_payload
from geometrikks.domain.instances.schemas import (
    DatabaseLinkReport,
    ErrorSourceReport,
    HeartbeatPayload,
    decode_payload,
    payload_advisories,
)
from geometrikks.lib.advisories import LOG_FORMAT_REJECTED_ID
from geometrikks.services.ingestion import LogIngestionService, LogInput
from geometrikks.services.ingestion.error_service import (
    ErrorLogIngestionService,
    ErrorLogInput,
)
from geometrikks.services.ingestion.minute_counter import MinuteCounter
from geometrikks.services.logparser.logparser import LogParser
from geometrikks.services.logsources import FileSource, LokiSource
from tests.test_instance_evaluation import HEAD, NOW, make_row
from tests.test_logparser_formats import gjson

AGENT_LOG_PATH = "/var/log/access/access_geometrikks_json.log"


@pytest.fixture(autouse=True)
def isolate_computed_advisories(monkeypatch: pytest.MonkeyPatch) -> None:
    from geometrikks.server import timescale

    monkeypatch.setattr(timescale, "_policy_failures", [], raising=False)


def _settings(**app_overrides: Any) -> Settings:
    return Settings(_env_file=None, app=AppSettings(_env_file=None, **app_overrides))


def _service_with_two_sources() -> LogIngestionService:
    file_source = FileSource(Path("nginx_logs/access.log"), server="web-01")
    loki_source = LokiSource(
        url="http://loki:3100",
        query='{job="nginx"}',
        label="loki:1",
        server="edge-01",
        transport=httpx2.MockTransport(lambda request: httpx2.Response(500, request=request)),
    )
    loki_source._unavailable_reason = "rejected"
    loki_parser = LogParser(source_label="loki:1", log_format="nginx")
    loki_parser.parsed_lines = 3
    service = LogIngestionService(
        inputs=[
            LogInput(source=file_source, parser=LogParser(source_label="file")),
            LogInput(source=loki_source, parser=loki_parser),
        ],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    return service


def test_decode_ignores_unknown_keys() -> None:
    raw = {
        "futureKey": 1,
        "sources": [{"kind": "file", "label": "a", "serverName": "s", "futureKey": True}],
    }
    payload = decode_payload(raw)
    assert payload is not None
    assert payload.sources[0].server_name == "s"


def test_decode_tolerates_unknown_advisory_severity() -> None:
    raw = {"health": {"advisories": [{"id": "x", "severity": "info", "summary": "s"}]}}
    payload = decode_payload(raw)
    assert payload is not None
    advisories = payload_advisories(payload)
    assert [(advisory.id, advisory.severity) for advisory in advisories] == [("x", "info")]


def test_payload_advisories_skips_malformed_entries() -> None:
    raw = {"health": {"advisories": [{"severity": "info"}, "junk", {"id": "ok"}]}}
    payload = decode_payload(raw)
    assert payload is not None
    assert [advisory.id for advisory in payload_advisories(payload)] == ["ok"]


def test_decode_of_garbage_returns_none() -> None:
    assert decode_payload({"jobs": "not-a-list"}) is None


def test_decode_parses_iso_datetimes() -> None:
    payload = decode_payload({"nameConflictAt": "2026-10-17T10:00:00+00:00"})
    assert payload is not None
    assert payload.name_conflict_at == datetime(2026, 10, 17, 10, tzinfo=UTC)


def test_rolling_counter_reports_none_until_window_filled() -> None:
    counter = RollingCounter()
    assert counter.sample(0, 100) is None
    assert counter.sample(150, 150) is None


def test_rolling_counter_reports_increase_over_window() -> None:
    counter = RollingCounter()
    counter.sample(0, 100)
    counter.sample(150, 150)
    assert counter.sample(300, 400) == 300


def test_rolling_counter_slides_and_stays_bounded() -> None:
    counter = RollingCounter()
    for second in range(0, 3000, 30):
        counter.sample(second, second * 2)
    assert counter.sample(3000, 6000) == 600
    assert len(counter._samples) <= 12


def test_rolling_counter_restarts_after_a_total_reset() -> None:
    counter = RollingCounter()
    counter.sample(0, 1000)
    assert counter.sample(300, 1400) == 400
    assert counter.sample(330, 5) is None
    assert counter.sample(630, 305) == 300


def _decoded_with_health(extra: dict[str, Any]) -> Any:
    raw = {"health": {"status": "healthy"}, **extra}
    payload = decode_payload(raw)
    assert payload is not None
    assert payload.health == {"status": "healthy"}
    return payload


def test_source_without_server_name_still_decodes() -> None:
    payload = _decoded_with_health({"sources": [{"kind": "file"}]})
    assert payload.sources[0].server_name == ""
    assert payload.sources[0].last_read_at is None
    assert payload.sources[0].last_parsed_at is None


def test_source_activity_survives_heartbeat_serialization() -> None:
    service = _service_with_two_sources()
    read_at = datetime(2026, 11, 3, 12, tzinfo=UTC)
    parsed_at = datetime(2026, 11, 3, 11, tzinfo=UTC)
    service.inputs[0].last_read_at = read_at
    service.inputs[0].last_parsed_at = parsed_at
    service.inputs[1].last_read_at = parsed_at
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = service

    raw = msgspec.to_builtins(_build(app))
    assert raw["sources"][0]["lastReadAt"] == "2026-11-03T12:00:00Z"
    assert raw["sources"][0]["lastParsedAt"] == "2026-11-03T11:00:00Z"
    assert raw["sources"][1]["lastReadAt"] == "2026-11-03T11:00:00Z"
    assert raw["sources"][1]["lastParsedAt"] is None
    decoded = decode_payload(raw)
    assert decoded is not None
    assert decoded.sources[0].last_read_at == read_at
    assert decoded.sources[0].last_parsed_at == parsed_at


def test_job_with_only_an_id_still_decodes() -> None:
    payload = _decoded_with_health({"jobs": [{"id": "geoip-refresh"}]})
    assert (payload.jobs[0].id, payload.jobs[0].name) == ("geoip-refresh", "")


def test_last_error_without_a_time_still_decodes() -> None:
    payload = _decoded_with_health({"lastError": {"message": "boom"}})
    assert payload.last_error is not None
    assert payload.last_error.at is None


def _build(app: Litestar) -> Any:
    return build_payload(
        app,
        _settings(),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )


def test_build_payload_survives_a_scheduler_that_has_not_started() -> None:
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    scheduler = AsyncIOScheduler()
    scheduler.add_job(lambda: None, "interval", minutes=1, id="pending-job", name="Pending")
    app = Litestar(route_handlers=[])
    app.state.scheduler = scheduler

    payload = _build(app)

    assert [(job_report.id, job_report.next_run_time) for job_report in payload.jobs] == [
        ("pending-job", None)
    ]


@pytest.mark.anyio
async def test_build_payload_reports_each_job_of_a_running_scheduler() -> None:
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    from geometrikks.server.scheduler_tracking import JobRunTracker

    scheduler = AsyncIOScheduler()
    scheduler.start()
    try:
        scheduler.add_job(lambda: None, "interval", minutes=1, id="geoip-refresh", name="GeoIP refresh")
        tracker = JobRunTracker()
        run_info = tracker.get("geoip-refresh")
        run_info.last_status = "error"
        run_info.last_error = "e" * 900
        tracker._runs["geoip-refresh"] = run_info
        app = Litestar(route_handlers=[])
        app.state.scheduler = scheduler
        app.state.scheduler_tracker = tracker

        payload = _build(app)
    finally:
        scheduler.shutdown(wait=False)

    (job_report,) = payload.jobs
    assert (job_report.id, job_report.name) == ("geoip-refresh", "GeoIP refresh")
    assert job_report.next_run_time is not None
    assert job_report.last_status == "error"
    assert job_report.last_error == "e" * 500


def test_build_payload_without_ingestion_or_scheduler() -> None:
    payload = build_payload(
        Litestar(route_handlers=[]),
        _settings(),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert payload.sources == []
    assert payload.jobs == []
    assert payload.last_error is None
    assert payload.health["ingestion"]["running"] is False
    assert payload.instance_name_source == "fallback"
    assert payload.written_per_minute is None
    assert payload.written_per_minute_until is None


def test_build_payload_sends_the_minute_series() -> None:
    started = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
    clock_now = [started]
    counter = MinuteCounter(clock=lambda: clock_now[0])
    counter.start()
    clock_now[0] = started + timedelta(seconds=10)
    counter.add(3)
    clock_now[0] = started + timedelta(minutes=1, seconds=10)
    counter.add(4)
    clock_now[0] = started + timedelta(minutes=2, seconds=5)
    service = _service_with_two_sources()
    service.minute_counter = counter
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = service

    payload = _build(app)

    assert payload.written_per_minute == [3, 4]
    assert payload.written_per_minute_until == started + timedelta(minutes=2)


def test_build_payload_sends_null_for_an_empty_series() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_two_sources()

    payload = _build(app)

    assert payload.written_per_minute is None
    assert payload.written_per_minute_until is None


def test_decode_payload_without_the_minute_fields() -> None:
    payload = decode_payload({})
    assert payload is not None
    assert payload.written_per_minute is None
    assert payload.written_per_minute_until is None

    until = datetime(2026, 12, 5, 12, 30, tzinfo=UTC)
    raw = msgspec.json.decode(
        msgspec.json.encode(HeartbeatPayload(written_per_minute=[0, 5], written_per_minute_until=until))
    )
    assert raw["writtenPerMinute"] == [0, 5]
    round_trip = decode_payload(raw)
    assert round_trip is not None
    assert round_trip.written_per_minute == [0, 5]
    assert round_trip.written_per_minute_until is not None
    assert round_trip.written_per_minute_until == until
    assert round_trip.written_per_minute_until.tzinfo is not None


def test_build_payload_lists_every_source() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_two_sources()
    payload = build_payload(
        app,
        _settings(),
        lines_5m=7,
        failed_5m=0,
        written_5m=5,
        failed_batches_5m=1,
        recent_starts=[],
        name_conflict_at=None,
    )
    by_kind = {source.kind: source for source in payload.sources}
    assert by_kind["file"].server_name == "web-01"
    assert by_kind["file"].available is True
    assert by_kind["loki"].server_name == "edge-01"
    assert by_kind["loki"].available is False
    assert by_kind["loki"].reason == "rejected"
    assert by_kind["loki"].log_format == "nginx"
    assert by_kind["loki"].parsed_lines == 3
    assert (payload.lines_5m, payload.failed_5m, payload.written_5m, payload.failed_batches_5m) == (7, 0, 5, 1)


def test_build_payload_labels_loki_by_query_and_files_by_path() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_two_sources()
    payload = build_payload(
        app,
        _settings(),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    by_kind = {source.kind: source for source in payload.sources}
    assert by_kind["loki"].label == '{job="nginx"}'
    assert by_kind["file"].label == "nginx_logs/access.log"


def test_build_payload_round_trips_through_decode() -> None:
    import msgspec

    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_two_sources()
    payload = build_payload(
        app,
        _settings(),
        lines_5m=1,
        failed_5m=0,
        written_5m=5,
        failed_batches_5m=1,
        recent_starts=[datetime(2026, 10, 17, tzinfo=UTC)],
        name_conflict_at=None,
    )
    decoded = decode_payload(msgspec.to_builtins(payload))
    assert decoded == payload


def test_build_payload_carries_the_database_link() -> None:
    database_link = DatabaseLinkReport(encrypted=True, server_verified=False)
    payload = build_payload(
        Litestar(route_handlers=[]),
        _settings(),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
        database_link=database_link,
    )
    assert payload.database_link == database_link


def test_agent_schema_wait_reports_waiting_before_result() -> None:
    payload = build_payload(
        Litestar(route_handlers=[]),
        _settings(mode="agent"),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert payload.health["schemaWait"] == "waiting"


def test_payload_without_a_database_link_decodes_to_none() -> None:
    payload = decode_payload({})
    assert payload is not None
    assert payload.database_link is None


def test_database_link_with_one_flag_defaults_the_other() -> None:
    payload = decode_payload({"databaseLink": {"encrypted": True}})
    assert payload is not None
    assert payload.database_link == DatabaseLinkReport(encrypted=True, server_verified=False)


def test_database_link_ignores_keys_from_a_newer_release() -> None:
    payload = decode_payload({"databaseLink": {"encrypted": True, "serverVerified": True, "tlsVersion": "TLSv1.3"}})
    assert payload is not None
    assert payload.database_link == DatabaseLinkReport(encrypted=True, server_verified=True)


def test_database_link_serializes_with_camel_case_keys() -> None:
    payload = HeartbeatPayload(database_link=DatabaseLinkReport(encrypted=True, server_verified=True))
    assert msgspec.to_builtins(payload)["databaseLink"] == {"encrypted": True, "serverVerified": True}


def _service_with_rejected_source() -> LogIngestionService:
    parser = LogParser(source_label=AGENT_LOG_PATH, log_format="traefik-json")
    parser.reject_format([gjson()])
    service = LogIngestionService(
        inputs=[LogInput(source=FileSource(Path(AGENT_LOG_PATH), server="edge-01"), parser=parser)],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    return service


def test_source_report_carries_rejection() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_rejected_source()

    (source,) = _build(app).sources

    assert source.format_rejection == "no-match"
    assert source.detected_format == "geometrikks-json"


def test_source_report_without_rejection_leaves_fields_empty() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_two_sources()

    sources = _build(app).sources

    assert [(source.format_rejection, source.detected_format) for source in sources] == [
        (None, None),
        (None, None),
    ]


def test_source_report_rejection_uses_camel_case_keys() -> None:
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_rejected_source()

    (raw_source,) = msgspec.to_builtins(_build(app))["sources"]

    assert raw_source["formatRejection"] == "no-match"
    assert raw_source["detectedFormat"] == "geometrikks-json"


def test_old_payload_decodes_with_defaults() -> None:
    payload = decode_payload(
        {"sources": [{"kind": "file", "label": "/var/log/access.log", "logFormat": "traefik-json"}]}
    )

    assert payload is not None
    (source,) = payload.sources
    assert source.format_rejection is None
    assert source.detected_format is None


def test_unknown_rejection_reason_still_decodes() -> None:
    payload = decode_payload(
        {
            "sources": [
                {
                    "kind": "file",
                    "label": "/var/log/access.log",
                    "formatRejection": "a-reason-from-a-newer-agent",
                    "detectedFormat": None,
                }
            ]
        }
    )

    assert payload is not None
    (source,) = payload.sources
    assert source.format_rejection == "a-reason-from-a-newer-agent"


def test_rejected_agent_payload_evaluates_to_warning(tmp_path: Path) -> None:
    """An agent pinned to traefik-json tailing geometrikks-json lines turns amber on the head.

    The head's own LOGPARSER_ENABLED=false never enters evaluation: the head
    judges the agent only from the payload the agent wrote.
    """
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = _service_with_rejected_source()
    agent_settings = Settings(
        _env_file=None,
        app=AppSettings(_env_file=None, mode="agent", instance_name="edge-01"),
        # A missing GeoLite2 file raises no stale-database warning, so the rejection stays the only problem.
        geoip=GeoIPSettings(_env_file=None, db_path=tmp_path / "missing.mmdb", asn_enabled=False),
        logparser=LogParserSettings(
            _env_file=None, log_paths=[Path(AGENT_LOG_PATH)], log_formats=["traefik-json"]
        ),
    )
    payload = build_payload(
        app,
        agent_settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert LOG_FORMAT_REJECTED_ID in [advisory["id"] for advisory in payload.health["advisories"]]

    evaluation = evaluate_instance(make_row(payload=msgspec.to_builtins(payload)), HEAD, NOW)

    assert evaluation.status == "warning"
    assert [problem.id for problem in evaluation.problems] == [LOG_FORMAT_REJECTED_ID]


def test_decode_payload_without_error_source_fields_uses_defaults() -> None:
    payload = decode_payload({})
    assert payload is not None
    assert payload.error_sources == []
    assert payload.error_ignored_lines == 0
    assert payload.error_dropped_lines == 0


def test_decode_error_source_tolerates_partial_and_future_keys() -> None:
    payload = decode_payload(
        {
            "errorSources": [{"path": "/var/log/nginx/error.log", "futureKey": True}],
            "errorIgnoredLines": 4,
            "errorDroppedLines": 1,
        }
    )
    assert payload is not None
    assert payload.error_sources == [
        ErrorSourceReport(
            path="/var/log/nginx/error.log",
            log_format=None,
            server_name="",
            available=True,
            reason=None,
            lines_read=0,
            skipped_lines=0,
        )
    ]
    assert payload.error_ignored_lines == 4
    assert payload.error_dropped_lines == 1


def _error_service_with_two_sources() -> ErrorLogIngestionService:
    first = FileSource(Path("/var/log/nginx/error.log"), server="edge-01")
    first.size_bytes = 4096
    second = FileSource(Path("/var/log/nginx/other-error.log"), server="edge-02")
    second.size_bytes = 512
    second._unavailable_reason = "missing"
    inputs = [
        ErrorLogInput(source=first, zone=ZoneInfo("UTC"), log_format="nginx", server="edge-01"),
        ErrorLogInput(source=second, zone=ZoneInfo("UTC"), log_format="nginx", server="edge-02"),
    ]
    inputs[0].lines_read = 12
    inputs[0].skipped = 3
    service = ErrorLogIngestionService(inputs, cast("Any", None), "does-not-exist.mmdb")
    service.is_running = True
    service.ignored_lines = 5
    service.dropped_lines = 2
    return service


def test_build_payload_reports_running_error_sources_and_round_trips() -> None:
    app = Litestar(route_handlers=[])
    app.state.error_ingestion_service = _error_service_with_two_sources()
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            error_log_paths=[Path("/var/log/nginx/error.log"), Path("/var/log/nginx/other-error.log")],
            error_log_server_names=["edge-01", "edge-02"],
        ),
    )

    payload = build_payload(
        app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )

    assert payload.error_sources == [
        ErrorSourceReport(
            path="/var/log/nginx/error.log",
            log_format="nginx",
            server_name="edge-01",
            available=True,
            reason=None,
            lines_read=12,
            skipped_lines=3,
            size_bytes=4096,
        ),
        ErrorSourceReport(
            path="/var/log/nginx/other-error.log",
            log_format="nginx",
            server_name="edge-02",
            available=False,
            reason="missing",
            lines_read=0,
            skipped_lines=0,
            size_bytes=None,
        ),
    ]
    assert payload.error_ignored_lines == 5
    assert payload.error_dropped_lines == 2
    raw = msgspec.to_builtins(payload)
    assert raw["errorSources"][0]["linesRead"] == 12
    assert raw["errorSources"][0]["skippedLines"] == 3
    assert raw["errorSources"][0]["sizeBytes"] == 4096
    assert raw["errorSources"][1]["sizeBytes"] is None
    assert raw["errorIgnoredLines"] == 5
    assert raw["errorDroppedLines"] == 2
    assert decode_payload(raw) == payload


def test_build_payload_error_sources_paused_and_failed_fallbacks() -> None:
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(
            _env_file=None,
            enabled=False,
            error_log_paths=[Path("/var/log/nginx/error.log")],
            error_log_formats=["nginx"],
            error_log_server_names=["edge-err"],
        ),
    )

    paused_app = Litestar(route_handlers=[])
    paused_app.state.db_available = False
    paused_app.state.error_ingestion_failed = True
    paused = build_payload(
        paused_app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert paused.error_sources == [
        ErrorSourceReport(
            path="/var/log/nginx/error.log",
            log_format="nginx",
            server_name="edge-err",
            available=False,
            reason="paused",
            lines_read=0,
            skipped_lines=0,
        )
    ]
    assert paused.error_ignored_lines == 0
    assert paused.error_dropped_lines == 0
    assert paused.server_names == ["edge-err"]

    starting_app = Litestar(route_handlers=[])
    starting_app.state.db_available = True
    starting_app.state.error_ingestion_failed = False
    starting = build_payload(
        starting_app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert starting.error_sources == paused.error_sources

    failed_app = Litestar(route_handlers=[])
    failed_app.state.db_available = True
    failed_app.state.error_ingestion_failed = True
    failed = build_payload(
        failed_app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert failed.error_sources == [
        ErrorSourceReport(
            path="/var/log/nginx/error.log",
            log_format="nginx",
            server_name="edge-err",
            available=False,
            reason="failed",
            lines_read=0,
            skipped_lines=0,
        )
    ]


def test_error_only_agent_with_missing_error_log_evaluates_healthy(tmp_path: Path) -> None:
    app = Litestar(route_handlers=[])
    missing_source = FileSource(Path("/var/log/nginx/missing-error.log"), server="edge-err")
    missing_source._unavailable_reason = "missing"
    service = ErrorLogIngestionService(
        [ErrorLogInput(source=missing_source, zone=ZoneInfo("UTC"), log_format="nginx", server="edge-err")],
        cast("Any", None),
        "does-not-exist.mmdb",
    )
    service.is_running = True
    app.state.error_ingestion_service = service
    agent_settings = Settings(
        _env_file=None,
        app=AppSettings(_env_file=None, mode="agent", instance_name="edge-err-agent"),
        geoip=GeoIPSettings(_env_file=None, db_path=tmp_path / "missing.mmdb", asn_enabled=False),
        logparser=LogParserSettings(
            _env_file=None,
            enabled=False,
            error_log_paths=[Path("/var/log/nginx/missing-error.log")],
            error_log_timezones=["UTC"],
            error_log_server_names=["edge-err"],
        ),
    )

    payload = build_payload(
        app,
        agent_settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    evaluation = evaluate_instance(
        make_row(name="edge-err-agent", payload=msgspec.to_builtins(payload)), HEAD, NOW
    )

    assert payload.server_names == ["edge-err"]
    assert payload.sources == []
    assert len(payload.error_sources) == 1
    assert payload.error_sources[0].available is False
    assert payload.error_sources[0].reason == "missing"
    assert evaluation.status == "ok"
    assert evaluation.problems == []


def test_build_payload_reports_access_counters_and_cached_file_stats_without_stat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    file_source = FileSource(tmp_path / "access.log", server="web-01")
    file_source.size_bytes = 4096
    file_source._mtime = 1_760_000_000.0
    unavailable_file = FileSource(tmp_path / "missing.log", server="web-01")
    unavailable_file.size_bytes = 123
    unavailable_file._mtime = 1_760_000_000.0
    unavailable_file._unavailable_reason = "missing"
    loki_source = LokiSource(
        url="http://loki:3100",
        query='{job="nginx"}',
        label="loki:1",
        server="edge-01",
        transport=httpx2.MockTransport(lambda request: httpx2.Response(200, request=request)),
    )
    file_parser = LogParser(source_label="file")
    file_parser.parsed_lines = 12
    file_parser.skipped_lines = 3
    file_parser.ignored_lines = 4
    service = LogIngestionService(
        inputs=[
            LogInput(source=file_source, parser=file_parser),
            LogInput(source=unavailable_file, parser=LogParser(source_label="missing")),
            LogInput(source=loki_source, parser=LogParser(source_label="loki:1")),
        ],
        session_maker=cast("Any", None),
        geoip_path="unused",
    )
    service.is_running = True
    service.total_processed = 10
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = service

    # build_payload runs inside the heartbeat DB transaction and must never stat the filesystem.
    import os

    def _fail_stat(*_args: object, **_kwargs: object) -> object:
        raise AssertionError("build_payload must not call stat")

    monkeypatch.setattr(Path, "stat", _fail_stat)
    monkeypatch.setattr(os, "stat", _fail_stat)

    payload = _build(app)

    assert payload.processed_records == 10
    assert payload.skipped_lines == 3
    assert payload.ignored_lines == 4
    assert payload.sources[0].size_bytes == 4096
    assert payload.sources[0].modified_at == datetime.fromtimestamp(1_760_000_000.0, tz=UTC)
    assert payload.sources[1].size_bytes is None
    assert payload.sources[1].modified_at is None
    assert payload.sources[2].size_bytes is None
    assert payload.sources[2].modified_at is None


def test_build_payload_counter_defaults_distinguish_enabled_from_disabled() -> None:
    app = Litestar(route_handlers=[])
    enabled_payload = build_payload(
        app,
        Settings(_env_file=None, logparser=LogParserSettings(_env_file=None, enabled=True)),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    disabled_payload = build_payload(
        app,
        Settings(_env_file=None, logparser=LogParserSettings(_env_file=None, enabled=False)),
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )

    assert (
        enabled_payload.processed_records,
        enabled_payload.skipped_lines,
        enabled_payload.ignored_lines,
    ) == (0, 0, 0)
    assert (
        disabled_payload.processed_records,
        disabled_payload.skipped_lines,
        disabled_payload.ignored_lines,
    ) == (None, None, None)


def test_decode_legacy_payload_leaves_new_access_and_file_fields_none() -> None:
    payload = _decoded_with_health({"sources": [{"kind": "file", "label": "/var/log/access.log"}]})
    assert payload.processed_records is None
    assert payload.skipped_lines is None
    assert payload.ignored_lines is None
    assert payload.sources[0].size_bytes is None
    assert payload.sources[0].modified_at is None


def test_build_payload_reports_loki_error_sources_running_and_fallback() -> None:
    from geometrikks.config.settings import LokiSettings

    loki_query = '{job="traefik"} != "RequestMethod"'
    settings = Settings(
        _env_file=None,
        logparser=LogParserSettings(_env_file=None, enabled=False),
        loki=LokiSettings(
            _env_file=None,
            url="http://loki:3100",
            error_log_queries=[loki_query],
            error_log_formats=["traefik-json"],
            error_log_server_names=["edge-traefik"],
        ),
    )
    source = LokiSource(
        url="http://loki:3100",
        query=loki_query,
        label="loki-error:1",
        server="edge-traefik",
    )
    source._unavailable_reason = "unreachable"
    error_input = ErrorLogInput(
        source=source,
        zone=ZoneInfo("UTC"),
        log_format="traefik-json",
        server="edge-traefik",
        display_name=loki_query,
    )
    error_input.lines_read = 9
    error_input.skipped = 1
    service = ErrorLogIngestionService([error_input], cast("Any", None), "does-not-exist.mmdb")
    service.is_running = True

    app = Litestar(route_handlers=[])
    app.state.error_ingestion_service = service
    payload = build_payload(
        app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert payload.error_sources == [
        ErrorSourceReport(
            path=loki_query,
            kind="loki",
            log_format="traefik-json",
            server_name="edge-traefik",
            available=False,
            reason="unreachable",
            lines_read=9,
            skipped_lines=1,
            size_bytes=None,
        )
    ]
    raw = msgspec.to_builtins(payload)
    assert raw["errorSources"][0]["kind"] == "loki"
    assert decode_payload(raw) == payload

    # Fallback before service attaches still reports kind="loki" and query text.
    paused_app = Litestar(route_handlers=[])
    paused_app.state.db_available = False
    paused = build_payload(
        paused_app,
        settings,
        lines_5m=None,
        failed_5m=None,
        written_5m=None,
        failed_batches_5m=None,
        recent_starts=[],
        name_conflict_at=None,
    )
    assert paused.error_sources == [
        ErrorSourceReport(
            path=loki_query,
            kind="loki",
            log_format="traefik-json",
            server_name="edge-traefik",
            available=False,
            reason="paused",
            lines_read=0,
            skipped_lines=0,
            size_bytes=None,
        )
    ]

    # Legacy heartbeat without kind decodes as kind="file".
    legacy = _decoded_with_health(
        {"errorSources": [{"path": "/var/log/nginx/error.log", "available": True}]}
    )
    assert legacy.error_sources[0].kind == "file"

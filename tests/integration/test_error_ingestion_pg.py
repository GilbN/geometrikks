"""ErrorLogIngestionService.flush_lines against TimescaleDB: lines, problems and first_seen."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from structlog.testing import capture_logs

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
from geometrikks.services.ingestion import error_service
from geometrikks.services.ingestion.error_service import ErrorLogIngestionService
from geometrikks.services.logparser.error_signature import RULES_VERSION
from tests.support import make_error_line

pytestmark = pytest.mark.anyio


def make_service(session_maker) -> ErrorLogIngestionService:
    return ErrorLogIngestionService([], session_maker, "does-not-exist.mmdb")


async def problems_by_key(session_maker) -> dict[str, ErrorProblem]:
    async with session_maker() as session:
        problems = (await session.execute(select(ErrorProblem))).scalars().all()
    return {problem.key: problem for problem in problems}


async def test_flush_writes_lines_and_problems(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    refused = make_error_line(
        client_ip="198.51.100.7",
        country_code="GB",
        country_name="United Kingdom",
        city="London",
        autonomous_system_number=64500,
        autonomous_system_organization="Example Net",
    )
    lines = [refused, make_error_line(), make_error_line(message="upstream timed out", server="")]

    with capture_logs() as logs:
        await service.flush_lines(lines)

    async with pg_session_maker() as session:
        rows = (await session.execute(select(ErrorLog).order_by(ErrorLog.id))).scalars().all()
    assert len(rows) == 3
    first = rows[0]
    assert str(first.client_ip) == "198.51.100.7"
    assert (first.country_code, first.country_name, first.city) == ("GB", "United Kingdom", "London")
    assert (first.autonomous_system_number, first.autonomous_system_organization) == (64500, "Example Net")
    assert (first.method, first.url, first.http_version) == ("GET", "/api/health", "HTTP/1.1")
    assert (first.host, first.server_name, first.upstream) == (
        "example.com", "example.com", "http://127.0.0.1:8051"
    )
    assert (first.connection, first.pid, first.tid) == (1052, 31, 31)
    assert first.server == "localhost"
    assert first.timestamp == refused.timestamp
    assert first.raw_line == refused.raw_line
    assert first.problem_key == refused.problem_key
    assert first.rules_version == RULES_VERSION
    assert (first.log_format, first.source_timezone, first.level) == ("nginx", "UTC", "error")
    assert rows[2].server is None

    problems = await problems_by_key(pg_session_maker)
    assert set(problems) == {refused.problem_key, lines[2].problem_key}
    assert problems[lines[2].problem_key].signature == "upstream timed out"

    new_events = [log for log in logs if log["event"] == "error_problem_new"]
    assert sorted(event["key"] for event in new_events) == sorted(problems)
    assert {event["signature"] for event in new_events} == {refused.signature, "upstream timed out"}
    assert all(event["level"] == "error" for event in new_events)


async def test_first_seen_takes_least_and_caps_at_now(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    seen_at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    first = make_error_line(timestamp=seen_at)
    await service.flush_lines([first])
    await service.flush_lines([make_error_line(timestamp=seen_at - timedelta(hours=1))])
    await service.flush_lines([make_error_line(timestamp=seen_at + timedelta(minutes=30))])

    tomorrow = make_error_line(message="future line", timestamp=datetime.now(UTC) + timedelta(days=1))
    await service.flush_lines([tomorrow])

    problems = await problems_by_key(pg_session_maker)
    assert problems[first.problem_key].first_seen == seen_at - timedelta(hours=1)
    async with pg_session_maker() as session:
        db_now = (await session.execute(text("SELECT now()"))).scalar_one()
    assert problems[tomorrow.problem_key].first_seen <= db_now


async def test_second_flush_same_key_no_event(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    await service.flush_lines([make_error_line()])

    with capture_logs() as logs:
        await service.flush_lines([make_error_line(), make_error_line()])

    assert [log for log in logs if log["event"] == "error_problem_new"] == []
    async with pg_session_maker() as session:
        count = (await session.execute(text("SELECT count(*) FROM error_logs"))).scalar_one()
    assert count == 3


async def test_flush_groups_one_key_in_a_batch(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    seen_at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    later = make_error_line(timestamp=seen_at)
    earlier = make_error_line(timestamp=seen_at - timedelta(minutes=10))

    with capture_logs() as logs:
        await service.flush_lines([later, earlier])

    problems = await problems_by_key(pg_session_maker)
    assert problems[later.problem_key].first_seen == earlier.timestamp
    assert len([log for log in logs if log["event"] == "error_problem_new"]) == 1


async def test_unchanged_problem_row_is_not_rewritten(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    seen_at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    first = make_error_line(timestamp=seen_at)
    xmin_sql = text("SELECT xmin::text FROM error_problems WHERE key = :key")

    await service.flush_lines([first])
    async with pg_session_maker() as session:
        xmin_before = (await session.execute(xmin_sql, {"key": first.problem_key})).scalar_one()
    await service.flush_lines([make_error_line(timestamp=seen_at + timedelta(minutes=30))])
    async with pg_session_maker() as session:
        xmin_after = (await session.execute(xmin_sql, {"key": first.problem_key})).scalar_one()

    assert xmin_after == xmin_before


async def test_failed_line_insert_rolls_back_and_logs_nothing(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)

    with capture_logs() as logs, pytest.raises(DBAPIError):
        await service.flush_lines([make_error_line(client_ip="not-an-ip")])

    assert [log for log in logs if log["event"] == "error_problem_new"] == []
    async with pg_session_maker() as session:
        problems = (await session.execute(select(func.count()).select_from(ErrorProblem))).scalar_one()
        lines = (await session.execute(select(func.count()).select_from(ErrorLog))).scalar_one()
    assert (problems, lines) == (0, 0)
    assert service.written_lines == 0


async def test_earlier_first_seen_logs_no_new_problem(pg_session_maker, clean_tables) -> None:
    service = make_service(pg_session_maker)
    seen_at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    first = make_error_line(timestamp=seen_at)
    await service.flush_lines([first])

    with capture_logs() as logs:
        await service.flush_lines([make_error_line(timestamp=seen_at - timedelta(hours=1))])

    problems = await problems_by_key(pg_session_maker)
    assert problems[first.problem_key].first_seen == seen_at - timedelta(hours=1)
    assert [log for log in logs if log["event"] == "error_problem_new"] == []


async def test_flush_splits_a_large_problem_upsert(pg_session_maker, clean_tables, monkeypatch) -> None:
    monkeypatch.setattr(error_service, "problem_rows_per_statement", lambda: 2)
    service = make_service(pg_session_maker)
    existing = make_error_line(signature="upstream timed out <n> #0")
    await service.flush_lines([existing])
    lines = [make_error_line(signature=f"upstream timed out <n> #{index}") for index in range(7)]
    lines.append(make_error_line(signature="upstream timed out <n> #3"))

    statements: list[str] = []
    real_upsert = error_service.problem_upsert_statement

    def counting_upsert(earliest, keys):
        statements.append(",".join(keys))
        return real_upsert(earliest, keys)

    monkeypatch.setattr(error_service, "problem_upsert_statement", counting_upsert)
    with capture_logs() as logs:
        await service.flush_lines(lines)

    expected_keys = {line.problem_key for line in lines}
    assert len(statements) == 4
    assert ",".join(statements).split(",") == sorted(expected_keys)
    problems = await problems_by_key(pg_session_maker)
    assert set(problems) == expected_keys
    async with pg_session_maker() as session:
        line_count = (await session.execute(select(func.count()).select_from(ErrorLog))).scalar_one()
    assert line_count == 9
    new_keys = sorted(log["key"] for log in logs if log["event"] == "error_problem_new")
    assert new_keys == sorted(expected_keys - {existing.problem_key})


async def test_failed_late_chunk_rolls_back_the_earlier_chunks(
    pg_session_maker, clean_tables, monkeypatch
) -> None:
    monkeypatch.setattr(error_service, "problem_rows_per_statement", lambda: 2)
    service = make_service(pg_session_maker)
    lines = [make_error_line(signature=f"upstream timed out <n> #{index}") for index in range(4)]
    lines.append(make_error_line(signature="too long", level="x" * 40, problem_key="f" * 32))
    statements: list[list[str]] = []
    real_upsert = error_service.problem_upsert_statement

    def counting_upsert(earliest, keys):
        statements.append(list(keys))
        return real_upsert(earliest, keys)

    monkeypatch.setattr(error_service, "problem_upsert_statement", counting_upsert)

    with capture_logs() as logs, pytest.raises(DBAPIError):
        await service.flush_lines(lines)

    assert [log for log in logs if log["event"] == "error_problem_new"] == []
    async with pg_session_maker() as session:
        problems = (await session.execute(select(func.count()).select_from(ErrorProblem))).scalar_one()
    assert problems == 0
    assert len(statements) == 3
    assert statements[-1] == ["f" * 32]


async def test_flush_writes_caddy_and_traefik_lines_with_null_pid_tid_timezone(
    pg_session_maker, clean_tables
) -> None:
    import json
    from zoneinfo import ZoneInfo

    from geometrikks.services.logparser.error_formats import parse_error_line

    service = make_service(pg_session_maker)
    caddy_raw = json.dumps({
        "level": "error",
        "ts": 1796552130.5,
        "logger": "http.log.error",
        "msg": "dial tcp 192.0.2.50:8080: connect: connection refused",
        "error": "dial tcp 192.0.2.50:8080: connect: connection refused",
        "err_trace": "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
        "request": {
            "client_ip": "203.0.113.10",
            "method": "GET",
            "uri": "/api/items",
            "proto": "HTTP/2.0",
            "host": "app.example.com",
        },
    })
    traefik_raw = json.dumps({
        "level": "error",
        "time": "2026-12-06T10:15:30Z",
        "routerName": "api@docker",
        "serviceName": "api-svc@docker",
        "message": "500 Internal Server Error",
        "error": "x509: certificate has expired",
    })
    caddy_line = parse_error_line(caddy_raw, ZoneInfo("UTC"), log_format="caddy-json")
    traefik_line = parse_error_line(traefik_raw, ZoneInfo("UTC"), log_format="traefik-json")
    assert caddy_line is not None and traefik_line is not None
    caddy_line.server = "edge-caddy"
    traefik_line.server = "edge-traefik"

    await service.flush_lines([caddy_line, traefik_line])

    async with pg_session_maker() as session:
        rows = (await session.execute(select(ErrorLog).order_by(ErrorLog.id))).scalars().all()
    assert len(rows) == 2
    assert (rows[0].log_format, rows[0].pid, rows[0].tid, rows[0].source_timezone) == (
        "caddy-json", None, None, None
    )
    assert (rows[0].upstream, rows[0].context) == ("192.0.2.50:8080", "http.log.error")
    assert (rows[1].log_format, rows[1].pid, rows[1].tid, rows[1].source_timezone) == (
        "traefik-json", None, None, None
    )
    assert (rows[1].upstream, rows[1].context, rows[1].client_ip) == (
        "api-svc@docker", "api@docker", None
    )

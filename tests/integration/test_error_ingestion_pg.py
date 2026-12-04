"""ErrorLogIngestionService.flush_lines against TimescaleDB: lines, problems and first_seen."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from structlog.testing import capture_logs

from geometrikks.domain.error_logs.models import ErrorLog, ErrorProblem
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

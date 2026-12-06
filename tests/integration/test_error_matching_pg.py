"""Matching access log rows and error lines in both directions, on real TimescaleDB."""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import literal, select, text

from geometrikks.domain.error_logs.matching import (
    access_for_error_lines,
    error_for_access_row,
    match_host,
    match_host_sql,
)
from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.logs.models import AccessLog
from tests.integration.error_logs_support import ago, get_json, mute
from tests.support import make_error_line
from tests.test_error_matching import MATCH_HOST_CASES

pytestmark = pytest.mark.anyio

ERROR_AT = ago(minutes=30)


async def insert_access(
    pg_session_maker,
    *,
    at: datetime,
    ip: str = "192.0.2.10",
    method: str | None = "GET",
    url: str | None = "/api/health",
    host: str | None = "example.com",
    status: int = 502,
    server: str | None = "localhost",
    request_time: float | None = None,
    connection: int | None = None,
) -> int:
    async with pg_session_maker() as session:
        access_id = (
            await session.execute(
                text(
                    "INSERT INTO access_logs (timestamp, ip_address, method, url, host, status_code, bytes_sent, "
                    "user_agent, server, log_format, request_time, connection) VALUES (:at, :ip, :method, :url, "
                    ":host, :status, 100, 'ua/1.0', :server, 'nginx', :request_time, :connection) RETURNING id"
                ),
                {
                    "at": at, "ip": ip, "method": method, "url": url, "host": host, "status": status,
                    "server": server, "request_time": request_time, "connection": connection,
                },
            )
        ).scalar_one()
        await session.commit()
    return int(access_id)


async def stored_error_lines(pg_session_maker) -> list[ErrorLog]:
    async with pg_session_maker() as session:
        statement = select(ErrorLog).order_by(ErrorLog.timestamp, ErrorLog.id)
        return list((await session.execute(statement)).scalars())


async def access_error_match(client, access_id: int, at: datetime, params: dict | None = None) -> dict | None:
    response = await client.get(
        f"/api/v1/access-logs/{access_id}/error-match", params={"at": at.isoformat(), **(params or {})}
    )
    assert response.status_code == 200, response.text
    return response.json()["match"]


async def record_match(client, error_line: ErrorLog) -> dict | None:
    record = await get_json(client, f"/{error_line.id}", {"at": error_line.timestamp.isoformat()})
    return record["accessMatch"]


async def matched_error(client, access_id: int, at: datetime, params: dict | None = None) -> dict:
    match = await access_error_match(client, access_id, at, params)
    assert match is not None, access_id
    return match


async def matched_access_id(client, error_line: ErrorLog) -> int:
    match = await record_match(client, error_line)
    assert match is not None, error_line.url
    return match["id"]


async def test_error_match_window_uses_request_time(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    access_at = ERROR_AT + timedelta(seconds=4)
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/reach-5"),
        make_error_line(timestamp=ERROR_AT, url="/reach-2"),
    )
    reach_5 = await insert_access(pg_session_maker, at=access_at, url="/reach-5", request_time=5)
    reach_2 = await insert_access(pg_session_maker, at=access_at, url="/reach-2", request_time=2)

    matched = await matched_error(error_logs_client, reach_5, access_at)
    assert matched["line"]["url"] == "/reach-5"
    assert await access_error_match(error_logs_client, reach_2, access_at) is None
    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    assert await matched_access_id(error_logs_client, by_url["/reach-5"]) == reach_5
    assert await record_match(error_logs_client, by_url["/reach-2"]) is None


async def test_error_match_caps_reach_at_300s(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    access_at = ERROR_AT + timedelta(seconds=300)
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/at-300"),
        make_error_line(timestamp=ERROR_AT - timedelta(seconds=2), url="/at-302"),
    )
    inside = await insert_access(pg_session_maker, at=access_at, url="/at-300", request_time=1000)
    beyond = await insert_access(pg_session_maker, at=access_at, url="/at-302", request_time=1000)

    assert (await matched_error(error_logs_client, inside, access_at))["line"]["url"] == "/at-300"
    assert await access_error_match(error_logs_client, beyond, access_at) is None
    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    assert await matched_access_id(error_logs_client, by_url["/at-300"]) == inside
    assert await record_match(error_logs_client, by_url["/at-302"]) is None


async def test_error_match_null_request_time_is_zero(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    offsets = {"/minus-1": -1, "/minus-2": -2, "/plus-1": 1, "/plus-2": 2}
    await seed_error_lines(
        *(make_error_line(timestamp=ERROR_AT + timedelta(seconds=offset), url=url) for url, offset in offsets.items())
    )
    access_ids = {url: await insert_access(pg_session_maker, at=ERROR_AT, url=url) for url in offsets}

    matched = {
        url: await access_error_match(error_logs_client, access_id, ERROR_AT) for url, access_id in access_ids.items()
    }
    assert {url for url, match in matched.items() if match is not None} == {"/minus-1", "/plus-1"}
    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    from_error_side = {url: await record_match(error_logs_client, by_url[url]) for url in offsets}
    assert {url for url, match in from_error_side.items() if match is not None} == {"/minus-1", "/plus-1"}


async def test_error_match_negative_request_time_is_zero(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/one-before"),
        make_error_line(timestamp=ERROR_AT, url="/two-before"),
    )
    one_before = await insert_access(
        pg_session_maker, at=ERROR_AT + timedelta(seconds=1), url="/one-before", request_time=-5
    )
    two_before = await insert_access(
        pg_session_maker, at=ERROR_AT + timedelta(seconds=2), url="/two-before", request_time=-5
    )

    assert await access_error_match(error_logs_client, one_before, ERROR_AT + timedelta(seconds=1)) is not None
    assert await access_error_match(error_logs_client, two_before, ERROR_AT + timedelta(seconds=2)) is None
    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    assert await matched_access_id(error_logs_client, by_url["/one-before"]) == one_before
    assert await record_match(error_logs_client, by_url["/two-before"]) is None


async def test_error_match_requires_same_server_method_url(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(make_error_line(timestamp=ERROR_AT))
    other_server = await insert_access(pg_session_maker, at=ERROR_AT, server="web2")
    other_method = await insert_access(pg_session_maker, at=ERROR_AT, method="POST")
    other_url = await insert_access(pg_session_maker, at=ERROR_AT, url="/api/other")
    no_server = await insert_access(pg_session_maker, at=ERROR_AT, server=None)
    same = await insert_access(pg_session_maker, at=ERROR_AT + timedelta(seconds=1))

    for access_id in (other_server, other_method, other_url, no_server):
        assert await access_error_match(error_logs_client, access_id, ERROR_AT) is None, access_id
    assert await access_error_match(error_logs_client, same, ERROR_AT + timedelta(seconds=1)) is not None
    [error_line] = await stored_error_lines(pg_session_maker)
    assert await matched_access_id(error_logs_client, error_line) == same


async def test_error_match_host_compared_normalized(seed_error_lines, pg_session_maker, clean_tables) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, host="example.com.", url="/dotted"),
        make_error_line(timestamp=ERROR_AT, host="other.example", url="/other-host"),
    )
    dotted = await insert_access(pg_session_maker, at=ERROR_AT, host="Example.com:443", url="/dotted")
    await insert_access(pg_session_maker, at=ERROR_AT, host="Example.com:443", url="/other-host")
    error_lines = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}

    async with pg_session_maker() as session:
        matched = await access_for_error_lines(session, list(error_lines.values()))
        dotted_line = error_lines["/dotted"]
        assert matched[(dotted_line.id, dotted_line.timestamp)].access_log.id == dotted
        assert matched[(dotted_line.id, dotted_line.timestamp)].match_kind == "probable"
        other_line = error_lines["/other-host"]
        assert (other_line.id, other_line.timestamp) not in matched

        access_rows = {
            access_row.url: access_row
            for access_row in (await session.execute(select(AccessLog))).scalars()
        }
        found = await error_for_access_row(session, access_rows["/dotted"])
        assert found is not None
        assert found.error_log.id == dotted_line.id
        assert found.match_kind == "probable"
        assert await error_for_access_row(session, access_rows["/other-host"]) is None


async def test_error_match_host_null_on_one_side_ok(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, host=None, url="/no-error-host"),
        make_error_line(timestamp=ERROR_AT, host="example.com", url="/no-access-host"),
    )
    no_error_host = await insert_access(pg_session_maker, at=ERROR_AT, host="example.com", url="/no-error-host")
    no_access_host = await insert_access(pg_session_maker, at=ERROR_AT, host=None, url="/no-access-host")

    assert await access_error_match(error_logs_client, no_error_host, ERROR_AT) is not None
    assert await access_error_match(error_logs_client, no_access_host, ERROR_AT) is not None
    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    assert await matched_access_id(error_logs_client, by_url["/no-error-host"]) == no_error_host
    assert await matched_access_id(error_logs_client, by_url["/no-access-host"]) == no_access_host


async def test_error_match_ipv4_mapped_twin(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, client_ip="192.0.2.10", url="/plain-error"),
        make_error_line(timestamp=ERROR_AT, client_ip="::ffff:198.51.100.7", url="/mapped-error"),
        make_error_line(timestamp=ERROR_AT, client_ip="2001:db8::5", url="/native-v6"),
    )
    mapped_access = await insert_access(pg_session_maker, at=ERROR_AT, ip="::ffff:192.0.2.10", url="/plain-error")
    plain_access = await insert_access(pg_session_maker, at=ERROR_AT, ip="198.51.100.7", url="/mapped-error")
    native_access = await insert_access(pg_session_maker, at=ERROR_AT, ip="2001:db8::5", url="/native-v6")

    assert (await matched_error(error_logs_client, mapped_access, ERROR_AT))["line"]["url"] == "/plain-error"
    assert (await matched_error(error_logs_client, plain_access, ERROR_AT))["line"]["url"] == "/mapped-error"
    error_lines = await stored_error_lines(pg_session_maker)
    async with pg_session_maker() as session:
        matched = await access_for_error_lines(session, error_lines)
    assert {
        error_line.url: matched[(error_line.id, error_line.timestamp)].access_log.id for error_line in error_lines
    } == {
        "/plain-error": mapped_access,
        "/mapped-error": plain_access,
        "/native-v6": native_access,
    }


async def test_error_match_tie_prefers_severity_then_time_then_id(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    access_at = ERROR_AT
    await seed_error_lines(
        # Closer beats more severe.
        make_error_line(timestamp=access_at - timedelta(seconds=1), level="warn", url="/closest"),
        make_error_line(timestamp=access_at - timedelta(seconds=3), level="crit", url="/closest"),
        # Equally close: more severe beats earlier.
        make_error_line(timestamp=access_at - timedelta(seconds=1), level="warn", url="/severity"),
        make_error_line(timestamp=access_at + timedelta(seconds=1), level="crit", url="/severity"),
        # Equally close and severe: earlier wins.
        make_error_line(timestamp=access_at + timedelta(seconds=1), url="/earlier"),
        make_error_line(timestamp=access_at - timedelta(seconds=1), url="/earlier"),
        # Same time and level: the lower id wins.
        make_error_line(timestamp=access_at, url="/lower-id"),
        make_error_line(timestamp=access_at, url="/lower-id"),
    )
    access_ids = {
        url: await insert_access(pg_session_maker, at=access_at, url=url, request_time=10)
        for url in ("/closest", "/severity", "/earlier", "/lower-id")
    }
    matched = {
        url: await matched_error(error_logs_client, access_id, access_at) for url, access_id in access_ids.items()
    }
    stored = await stored_error_lines(pg_session_maker)
    lower_id = min(error_line.id for error_line in stored if error_line.url == "/lower-id")

    assert matched["/closest"]["level"] == "warn"
    assert matched["/severity"]["level"] == "crit"
    assert datetime.fromisoformat(matched["/earlier"]["line"]["timestamp"]) == access_at - timedelta(seconds=1)
    assert matched["/lower-id"]["line"]["id"] == lower_id


async def test_error_match_access_tie_prefers_earlier_then_lower_id(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/earlier"),
        make_error_line(timestamp=ERROR_AT, url="/lower-id"),
    )
    await insert_access(pg_session_maker, at=ERROR_AT + timedelta(seconds=1), url="/earlier", request_time=5)
    earlier = await insert_access(pg_session_maker, at=ERROR_AT - timedelta(seconds=1), url="/earlier")
    lower_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/lower-id")
    await insert_access(pg_session_maker, at=ERROR_AT, url="/lower-id")

    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}
    assert await matched_access_id(error_logs_client, by_url["/earlier"]) == earlier
    assert await matched_access_id(error_logs_client, by_url["/lower-id"]) == lower_id


async def test_error_match_null_client_never_matches(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, client_ip=None),
        make_error_line(timestamp=ERROR_AT, method=None, url=None),
    )
    access_id = await insert_access(pg_session_maker, at=ERROR_AT)
    await insert_access(pg_session_maker, at=ERROR_AT, method=None, url=None)

    assert await access_error_match(error_logs_client, access_id, ERROR_AT) is None
    for error_line in await stored_error_lines(pg_session_maker):
        assert await record_match(error_logs_client, error_line) is None


async def test_access_row_without_method_or_url_never_matches(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(make_error_line(timestamp=ERROR_AT))
    no_method = await insert_access(pg_session_maker, at=ERROR_AT, method=None)
    no_url = await insert_access(pg_session_maker, at=ERROR_AT, url=None)

    assert await access_error_match(error_logs_client, no_method, ERROR_AT) is None
    assert await access_error_match(error_logs_client, no_url, ERROR_AT) is None


async def test_problem_detail_one_access_row_per_line(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    error_line = make_error_line(timestamp=ERROR_AT)
    await seed_error_lines(error_line)
    access_ids = [
        await insert_access(pg_session_maker, at=ERROR_AT + timedelta(seconds=second), request_time=10)
        for second in range(10)
    ]

    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", {"window": "24h"})
    assert detail["accessMatches"] == [{"status": 502, "count": 1, "servers": ["localhost"], "hosts": ["example.com"]}]
    [stored] = await stored_error_lines(pg_session_maker)
    assert await matched_access_id(error_logs_client, stored) == access_ids[0]


async def test_problem_detail_dedupes_access_rows_and_hosts_null(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    error_line = make_error_line(timestamp=ERROR_AT)
    await seed_error_lines(
        error_line,
        make_error_line(timestamp=ERROR_AT + timedelta(seconds=1)),
        make_error_line(timestamp=ERROR_AT, url="/hostless", host=None),
        make_error_line(timestamp=ERROR_AT, url="/hosted", host=None, server="web2"),
        make_error_line(timestamp=ERROR_AT, url="/unmatched"),
    )
    await insert_access(pg_session_maker, at=ERROR_AT + timedelta(seconds=1), request_time=5)
    await insert_access(pg_session_maker, at=ERROR_AT, url="/hostless", host=None, status=504)
    await insert_access(pg_session_maker, at=ERROR_AT, url="/hosted", host="b.example", status=504, server="web2")

    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", {"window": "24h"})
    assert detail["accessMatches"] == [
        {"status": 504, "count": 2, "servers": ["localhost", "web2"], "hosts": None},
        {"status": 502, "count": 1, "servers": ["localhost"], "hosts": ["example.com"]},
    ]


async def test_problem_detail_counts_only_in_range_access_rows(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    range_end = ago(minutes=1)
    error_line = make_error_line(timestamp=ERROR_AT, url="/before-range")
    await seed_error_lines(
        error_line,
        make_error_line(timestamp=ERROR_AT + timedelta(seconds=10), url="/in-range"),
        make_error_line(timestamp=range_end - timedelta(seconds=1), url="/after-range"),
    )
    await insert_access(pg_session_maker, at=ERROR_AT - timedelta(seconds=1), url="/before-range", status=503)
    await insert_access(pg_session_maker, at=ERROR_AT + timedelta(seconds=10), url="/in-range")
    await insert_access(
        pg_session_maker, at=range_end + timedelta(seconds=1), url="/after-range", status=504, request_time=5
    )

    detail = await get_json(
        error_logs_client,
        f"/problems/{error_line.problem_key}",
        {"fromTimestamp": ERROR_AT.isoformat(), "toTimestamp": range_end.isoformat()},
    )
    assert detail["lines"] == 3
    assert detail["accessMatches"] == [{"status": 502, "count": 1, "servers": ["localhost"], "hosts": ["example.com"]}]


async def test_problem_detail_samples_the_latest_lines_of_any_kind(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    older = make_error_line(timestamp=ERROR_AT - timedelta(minutes=5))
    await seed_error_lines(
        older,
        *(make_error_line(timestamp=ERROR_AT + timedelta(seconds=second), client_ip=None) for second in range(50)),
    )
    await insert_access(pg_session_maker, at=older.timestamp)

    detail = await get_json(error_logs_client, f"/problems/{older.problem_key}", {"window": "24h"})
    assert detail["lines"] == 51
    assert detail["accessMatches"] == []


async def test_record_access_match(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    await seed_error_lines(make_error_line(timestamp=ERROR_AT))
    access_id = await insert_access(pg_session_maker, at=ERROR_AT, host="Example.com:443", status=504, request_time=0.2)
    [error_line] = await stored_error_lines(pg_session_maker)

    assert await record_match(error_logs_client, error_line) == {
        "id": access_id,
        "timestamp": ERROR_AT.isoformat(),
        "statusCode": 504,
        "server": "localhost",
        "host": "Example.com:443",
        "matchKind": "probable",
    }


async def test_access_error_match_carries_problem(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    error_line = make_error_line(timestamp=ERROR_AT)
    await seed_error_lines(error_line, make_error_line(timestamp=ago(hours=3)), make_error_line(timestamp=ago(days=2)))
    access_id = await insert_access(pg_session_maker, at=ERROR_AT)

    missing = await error_logs_client.get(
        f"/api/v1/access-logs/{access_id + 1000}/error-match", params={"at": ERROR_AT.isoformat()}
    )
    assert missing.status_code == 404
    everything = await matched_error(error_logs_client, access_id, ERROR_AT)
    assert everything["problemKey"] == error_line.problem_key
    assert everything["level"] == "error"
    assert everything["signature"] == error_line.signature
    assert everything["problemLines"] == 3
    assert datetime.fromisoformat(everything["line"]["timestamp"]) == ERROR_AT
    last_day = {"fromTimestamp": ago(hours=24).isoformat(), "toTimestamp": ago(minutes=1).isoformat()}
    in_range = await matched_error(error_logs_client, access_id, ERROR_AT, last_day)
    assert in_range["problemLines"] == 2


async def test_access_error_match_rejects_an_inverted_range(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(make_error_line(timestamp=ERROR_AT))
    access_id = await insert_access(pg_session_maker, at=ERROR_AT)

    response = await error_logs_client.get(
        f"/api/v1/access-logs/{access_id}/error-match",
        params={
            "at": ERROR_AT.isoformat(),
            "fromTimestamp": ago(minutes=1).isoformat(),
            "toTimestamp": ago(hours=24).replace(tzinfo=None).isoformat(),
        },
    )
    assert response.status_code == 400, response.text
    assert response.json()["code"] == "invalid_range"


@pytest.mark.parametrize(
    "value", [value for value, _ in MATCH_HOST_CASES] + ["APP.example.com", "example.com:8080", "[2001:db8::1]"]
)
async def test_match_host_sql_agrees_with_python(pg_session_maker, value: str) -> None:
    async with pg_session_maker() as session:
        normalized = (await session.execute(select(match_host_sql(literal(value))))).scalar_one()
    assert normalized == match_host(value)


async def test_card_problem_count_drops_muted_lines_like_the_dock(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    error_line = make_error_line(timestamp=ERROR_AT)
    await seed_error_lines(
        error_line,
        make_error_line(timestamp=ago(hours=2)),
        make_error_line(timestamp=ago(hours=3), client_ip="203.0.113.7"),
    )
    access_id = await insert_access(pg_session_maker, at=ERROR_AT)
    await mute(error_logs_client, "203.0.113.0/24")
    window = {"fromTimestamp": ago(hours=24).isoformat(), "toTimestamp": ago(minutes=1).isoformat()}
    hiding = {**window, "excludeMutedIps": "true"}

    dock = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", hiding)
    card = await matched_error(error_logs_client, access_id, ERROR_AT, hiding)
    assert dock["lines"] == 2
    assert card["problemLines"] == 2
    assert (await matched_error(error_logs_client, access_id, ERROR_AT, window))["problemLines"] == 3


async def test_connection_match_four_states_in_both_directions(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/equal", connection=8563),
        make_error_line(timestamp=ERROR_AT, url="/zero", connection=0),
        make_error_line(timestamp=ERROR_AT, url="/mismatch", connection=8563),
        make_error_line(timestamp=ERROR_AT, url="/access-null", connection=8563),
        make_error_line(timestamp=ERROR_AT, url="/error-null", connection=None),
        make_error_line(timestamp=ERROR_AT, url="/both-null", connection=None),
        make_error_line(timestamp=ERROR_AT, url="/no-access", connection=9999),
    )
    equal_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/equal", connection=8563)
    zero_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/zero", connection=0)
    mismatch_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/mismatch", connection=8564)
    access_null_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/access-null", connection=None)
    error_null_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/error-null", connection=8563)
    both_null_id = await insert_access(pg_session_maker, at=ERROR_AT, url="/both-null", connection=None)

    by_url = {error_line.url: error_line for error_line in await stored_error_lines(pg_session_maker)}

    # Equal non-null (including connection=0): exact in both directions.
    equal_record = await record_match(error_logs_client, by_url["/equal"])
    assert equal_record is not None and equal_record["id"] == equal_id and equal_record["matchKind"] == "exact"
    equal_card = await matched_error(error_logs_client, equal_id, ERROR_AT)
    assert equal_card["line"]["id"] == by_url["/equal"].id and equal_card["matchKind"] == "exact"

    zero_record = await record_match(error_logs_client, by_url["/zero"])
    assert zero_record is not None and zero_record["id"] == zero_id and zero_record["matchKind"] == "exact"
    zero_card = await matched_error(error_logs_client, zero_id, ERROR_AT)
    assert zero_card["line"]["id"] == by_url["/zero"].id and zero_card["matchKind"] == "exact"

    # Unequal non-null: rejected in both directions, never falls back to probable.
    assert await record_match(error_logs_client, by_url["/mismatch"]) is None
    assert await access_error_match(error_logs_client, mismatch_id, ERROR_AT) is None

    # No candidate at all: omitted from batch result (never returns None entity).
    assert await record_match(error_logs_client, by_url["/no-access"]) is None

    # Null on either or both sides: probable in both directions.
    for url, access_id in (
        ("/access-null", access_null_id),
        ("/error-null", error_null_id),
        ("/both-null", both_null_id),
    ):
        rec = await record_match(error_logs_client, by_url[url])
        assert rec is not None and rec["id"] == access_id and rec["matchKind"] == "probable", url
        card = await matched_error(error_logs_client, access_id, ERROR_AT)
        assert card["line"]["id"] == by_url[url].id and card["matchKind"] == "probable", url


async def test_exact_connection_beats_closer_probable_and_301_502_ambiguity(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    # 1. Exact beats a closer probable row (connection IS NULL) in both directions.
    await seed_error_lines(
        make_error_line(timestamp=ERROR_AT, url="/exact-wins-access", connection=501),
        make_error_line(timestamp=ERROR_AT, url="/exact-wins-error", connection=None),
        make_error_line(timestamp=ERROR_AT - timedelta(seconds=1), url="/exact-wins-error", connection=502),
    )
    await insert_access(pg_session_maker, at=ERROR_AT, url="/exact-wins-access", connection=None, status=500)
    exact_access = await insert_access(
        pg_session_maker, at=ERROR_AT + timedelta(seconds=1), url="/exact-wins-access", connection=501, status=502
    )
    access_for_err = await insert_access(
        pg_session_maker, at=ERROR_AT, url="/exact-wins-error", connection=502, request_time=5
    )

    by_url_and_conn = {
        (line.url, line.connection): line for line in await stored_error_lines(pg_session_maker)
    }
    rec = await record_match(error_logs_client, by_url_and_conn[("/exact-wins-access", 501)])
    assert rec is not None and rec["id"] == exact_access and rec["matchKind"] == "exact"

    card = await matched_error(error_logs_client, access_for_err, ERROR_AT)
    assert card["line"]["id"] == by_url_and_conn[("/exact-wins-error", 502)].id
    assert card["matchKind"] == "exact"

    # 2. HTTP 301 redirect on conn 8051 at t and HTTPS 502 on conn 8052 at t+1s:
    #    error line on conn 8052 matches the 502, and problem summary reports 502 (not 301).
    err_301_502 = make_error_line(timestamp=ERROR_AT, url="/redirect-target", connection=8052)
    await seed_error_lines(err_301_502)
    access_301 = await insert_access(
        pg_session_maker, at=ERROR_AT, url="/redirect-target", status=301, connection=8051
    )
    access_502 = await insert_access(
        pg_session_maker,
        at=ERROR_AT + timedelta(seconds=1),
        url="/redirect-target",
        status=502,
        request_time=2,
        connection=8052,
    )

    stored = [line for line in await stored_error_lines(pg_session_maker) if line.url == "/redirect-target"]
    assert len(stored) == 1
    rec_502 = await record_match(error_logs_client, stored[0])
    assert rec_502 is not None and rec_502["id"] == access_502 and rec_502["statusCode"] == 502
    assert rec_502["matchKind"] == "exact"
    assert await access_error_match(error_logs_client, access_301, ERROR_AT) is None

    detail = await get_json(
        error_logs_client,
        f"/problems/{err_301_502.problem_key}",
        {"window": "24h", "searchString": "/redirect-target"},
    )
    assert detail["accessMatches"] == [{"status": 502, "count": 1, "servers": ["localhost"], "hosts": ["example.com"]}]


async def test_same_connection_keepalive_keeps_request_fields_isolated(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    # Keep-alive / HTTP/2 shares one $connection across requests; /b's error must not match /a.
    await seed_error_lines(make_error_line(timestamp=ERROR_AT, url="/b", connection=777))
    req_a = await insert_access(pg_session_maker, at=ERROR_AT, url="/a", status=404, connection=777)
    req_b = await insert_access(
        pg_session_maker, at=ERROR_AT + timedelta(seconds=1), url="/b", status=502, request_time=2, connection=777
    )

    [err_b] = await stored_error_lines(pg_session_maker)
    rec = await record_match(error_logs_client, err_b)
    assert rec is not None and rec["id"] == req_b and rec["matchKind"] == "exact"
    assert await access_error_match(error_logs_client, req_a, ERROR_AT) is None
    card_b = await matched_error(error_logs_client, req_b, ERROR_AT + timedelta(seconds=1))
    assert card_b["line"]["id"] == err_b.id and card_b["matchKind"] == "exact"


async def test_exact_lateral_plan_uses_partial_connection_index(
    seed_error_lines, pg_session_maker, clean_tables
) -> None:
    from sqlalchemy.ext.compiler import compiles
    from sqlalchemy.sql.expression import ClauseElement, Executable

    from geometrikks.domain.error_logs.matching import _closest_access_statement

    class _Explain(Executable, ClauseElement):
        inherit_cache = False

        def __init__(self, statement) -> None:
            self.statement = statement

    @compiles(_Explain, "postgresql")
    def _compile_explain(element: _Explain, compiler, **kw) -> str:
        return "EXPLAIN " + compiler.process(element.statement, **kw)

    await seed_error_lines(make_error_line(timestamp=ERROR_AT, url="/indexed", connection=4242))
    # Populate one chunk with enough GET rows (same IP/server, varying connections) and ANALYZE
    # so the planner chooses the selective (server, connection, timestamp) partial index.
    async with pg_session_maker() as session:
        await session.execute(
            text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, host, status_code, bytes_sent, "
                "user_agent, server, log_format, connection) "
                "SELECT CAST(:at AS timestamptz) + make_interval(secs => g), '192.0.2.10', 'GET', '/indexed', 'example.com', 502, "
                "100, 'ua/1.0', 'localhost', 'geometrikks-json', g "
                "FROM generate_series(1, 500) AS g"
            ),
            {"at": ERROR_AT},
        )
        await session.commit()
    await insert_access(pg_session_maker, at=ERROR_AT, url="/indexed", connection=4242)
    [line] = await stored_error_lines(pg_session_maker)

    async with pg_session_maker() as session:
        await session.execute(text("ANALYZE access_logs"))
        plan_lines = list((await session.execute(_Explain(_closest_access_statement([line])))).scalars())
    plan = "\n".join(plan_lines)
    assert "ix_access_logs_server_connection_ts" in plan, plan
    assert "One-Time Filter: (access_logs.id IS NULL)" in plan, plan


async def test_caddy_error_line_matches_access_log_probabilistically(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    import json
    from zoneinfo import ZoneInfo

    from geometrikks.services.logparser.error_formats import parse_error_line

    caddy_raw = json.dumps({
        "level": "error",
        "ts": ERROR_AT.timestamp(),
        "logger": "http.log.error",
        "msg": "dial tcp 192.0.2.50:8080: connect: connection refused",
        "error": "dial tcp 192.0.2.50:8080: connect: connection refused",
        "err_trace": "reverseproxy.(*Handler).ServeHTTP (reverseproxy.go:648)",
        "request": {
            "client_ip": "192.0.2.10",
            "method": "GET",
            "uri": "/caddy-502",
            "proto": "HTTP/2.0",
            "host": "example.com",
        },
    })
    caddy_line = parse_error_line(caddy_raw, ZoneInfo("UTC"), log_format="caddy-json")
    assert caddy_line is not None
    caddy_line.server = "localhost"
    await seed_error_lines(caddy_line)

    access_at = ERROR_AT + timedelta(milliseconds=250)
    access_id = await insert_access(
        pg_session_maker, at=access_at, ip="192.0.2.10", url="/caddy-502", host="example.com", status=502
    )

    match = await matched_error(error_logs_client, access_id, access_at)
    assert match["matchKind"] == "probable"
    assert match["line"]["logFormat"] == "caddy-json"
    assert match["line"]["sourceTimezone"] is None
    assert match["line"]["pid"] is None
    assert match["line"]["tid"] is None
    assert match["line"]["context"] == "http.log.error"
    assert match["line"]["upstream"] == "192.0.2.50:8080"

    [stored] = await stored_error_lines(pg_session_maker)
    record = await get_json(error_logs_client, f"/{stored.id}", {"at": stored.timestamp.isoformat()})
    assert record["accessMatch"] is not None
    assert record["accessMatch"]["id"] == access_id
    assert record["accessMatch"]["matchKind"] == "probable"

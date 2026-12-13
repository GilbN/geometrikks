"""The error problems API on real TimescaleDB: the Problems list and one problem for the dock."""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from geometrikks.domain.error_logs.services import ErrorLogService
from tests.integration.error_logs_support import (
    NOW,
    ago,
    commit_on_another_connection,
    get_json,
    mute,
)
from tests.support import make_error_line

pytestmark = pytest.mark.anyio

DAY = {"window": "24h"}


async def problems(error_logs_client, params: dict | None = None) -> dict:
    return await get_json(error_logs_client, "/problems", {**DAY, **(params or {})})


async def test_problem_dock_counts_under_the_lines_filters(error_logs_client, seed_error_lines) -> None:
    error_line = make_error_line(timestamp=ago(hours=1), client_ip="192.0.2.10")
    await seed_error_lines(error_line, make_error_line(timestamp=ago(hours=2), client_ip="198.51.100.20"))
    one_client = {**DAY, "clientIpIn": "192.0.2.10"}

    lines = await get_json(error_logs_client, "/", one_client)
    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", one_client)
    assert [line["problemKey"] for line in lines["items"]] == [error_line.problem_key]
    assert detail["lines"] == 1
    assert (await get_json(error_logs_client, f"/problems/{error_line.problem_key}", DAY))["lines"] == 2


async def test_problems_requires_range(error_logs_client, seed_error_lines) -> None:
    error_line = make_error_line()
    await seed_error_lines(error_line)

    for path in ("/problems", f"/problems/{error_line.problem_key}"):
        response = await error_logs_client.get(f"/api/v1/error-logs{path}")
        assert response.status_code == 400, path
        assert response.json()["code"] == "invalid_range"
        inverted = await error_logs_client.get(
            f"/api/v1/error-logs{path}",
            params={"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(hours=2).isoformat()},
        )
        assert inverted.status_code == 400, path
        assert inverted.json()["code"] == "invalid_range"


async def test_problems_counts_and_tops(error_logs_client, seed_error_lines) -> None:
    hosts = ["a.example"] * 3 + ["b.example"] * 2 + ["d.example", "c.example", None]
    upstreams = ["http://192.0.2.80:9000"] * 4 + ["http://192.0.2.81:9000"] * 2 + [None, "http://192.0.2.82:9000"]
    clients = ["192.0.2.10", "192.0.2.10", "192.0.2.11", "198.51.100.4", None, None, "192.0.2.11", "192.0.2.10"]
    await seed_error_lines(
        *(
            make_error_line(timestamp=ago(minutes=60 - index), host=host, upstream=upstream, client_ip=client_ip)
            for index, (host, upstream, client_ip) in enumerate(zip(hosts, upstreams, clients, strict=True))
        ),
        make_error_line(timestamp=ago(minutes=5), message="another failure"),
    )

    listed = await problems(error_logs_client)
    assert (listed["totalProblems"], listed["totalLines"]) == (2, 9)
    problem = next(item for item in listed["items"] if item["lines"] == 8)
    assert problem["level"] == "error"
    assert problem["logFormat"] == "nginx"
    assert problem["signature"].startswith("connect() failed")
    assert problem["clients"] == 3
    assert problem["topHosts"] == [
        {"value": "a.example", "lines": 3},
        {"value": "b.example", "lines": 2},
        {"value": "c.example", "lines": 1},
    ]
    assert problem["hostCount"] == 4
    assert problem["topUpstreams"] == [
        {"value": "http://192.0.2.80:9000", "lines": 4},
        {"value": "http://192.0.2.81:9000", "lines": 2},
        {"value": "http://192.0.2.82:9000", "lines": 1},
    ]
    assert problem["upstreamCount"] == 3
    assert datetime.fromisoformat(problem["lastSeen"]) == ago(minutes=53)


async def test_problems_sparkline_parallel_to_buckets(error_logs_client, seed_error_lines) -> None:
    hour_start = NOW.replace(minute=0, second=0) - timedelta(hours=20)
    await seed_error_lines(
        make_error_line(timestamp=hour_start + timedelta(minutes=10)),
        make_error_line(timestamp=hour_start + timedelta(minutes=20)),
        make_error_line(timestamp=ago(hours=3)),
        make_error_line(timestamp=ago(minutes=10), message="another failure"),
    )
    params = {"fromTimestamp": ago(hours=24).isoformat(), "toTimestamp": NOW.isoformat()}

    listed = await get_json(error_logs_client, "/problems", params)
    timeline = await get_json(error_logs_client, "/timeline", params)
    assert listed["buckets"] == [bucket["timestamp"] for bucket in timeline["buckets"]]
    assert listed["granularity"] == "hourly"
    for item in listed["items"]:
        assert len(item["counts"]) == len(listed["buckets"])
        assert sum(item["counts"]) == item["lines"]
    busiest = next(item for item in listed["items"] if item["lines"] == 3)
    assert sorted(count for count in busiest["counts"] if count) == [1, 2]

    detail = await get_json(error_logs_client, f"/problems/{busiest['key']}", params)
    assert detail["buckets"] == listed["buckets"]
    assert detail["counts"] == busiest["counts"]


async def test_problems_sort_last_seen_new_first_then_latest_then_key(error_logs_client, seed_error_lines) -> None:
    old = make_error_line(timestamp=ago(days=3), message="an old failure")
    tied_one = make_error_line(timestamp=ago(minutes=30), message="tied failure one")
    tied_two = make_error_line(timestamp=ago(minutes=30), message="tied failure two")
    latest = make_error_line(timestamp=ago(minutes=20), message="latest failure")
    await seed_error_lines(old, make_error_line(timestamp=ago(minutes=5), message="an old failure"), tied_one, tied_two, latest)

    listed = await problems(error_logs_client)
    keys = [item["key"] for item in listed["items"]]
    assert keys == [latest.problem_key, *sorted([tied_one.problem_key, tied_two.problem_key]), old.problem_key]
    assert [item["isNew"] for item in listed["items"]] == [True, True, True, False]
    explicit = await problems(error_logs_client, {"orderBy": "lastSeen"})
    assert [item["key"] for item in explicit["items"]] == keys


async def test_problems_sort_lines_then_key(error_logs_client, seed_error_lines) -> None:
    busy = make_error_line(timestamp=ago(minutes=40), message="busy failure")
    tied_one = make_error_line(timestamp=ago(minutes=30), message="tied failure one")
    tied_two = make_error_line(timestamp=ago(minutes=20), message="tied failure two")
    await seed_error_lines(busy, busy, busy, tied_one, tied_one, tied_two, tied_two)

    listed = await problems(error_logs_client, {"orderBy": "lines"})
    assert [item["key"] for item in listed["items"]] == [
        busy.problem_key,
        *sorted([tied_one.problem_key, tied_two.problem_key]),
    ]
    assert [item["lines"] for item in listed["items"]] == [3, 2, 2]
    bad = await error_logs_client.get("/api/v1/error-logs/problems", params={**DAY, "orderBy": "timestamp"})
    assert bad.status_code == 400


async def test_problems_page_size_cap_100(error_logs_client, seed_error_lines) -> None:
    assert (await error_logs_client.get("/api/v1/error-logs/problems", params={**DAY, "pageSize": 100})).status_code == 200
    assert (await error_logs_client.get("/api/v1/error-logs/problems", params={**DAY, "pageSize": 101})).status_code == 400

    await seed_error_lines(*(make_error_line(timestamp=ago(minutes=10), message=f"failure {chr(ord('a') + index) * 3}") for index in range(7)))
    paged_keys: list[str] = []
    for page in (1, 2, 3):
        listed = await problems(error_logs_client, {"pageSize": 3, "currentPage": page})
        assert (listed["limit"], listed["offset"], listed["totalProblems"]) == (3, 3 * (page - 1), 7)
        paged_keys.extend(item["key"] for item in listed["items"])
    assert len(paged_keys) == len(set(paged_keys)) == 7
    past_the_end = await problems(error_logs_client, {"pageSize": 3, "currentPage": 9})
    assert (past_the_end["items"], past_the_end["totalProblems"], past_the_end["totalLines"]) == ([], 7, 7)


async def test_problems_first_seen_before_range(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line(timestamp=ago(days=3)), make_error_line(timestamp=ago(hours=1)))

    item = (await problems(error_logs_client))["items"][0]
    assert datetime.fromisoformat(item["firstSeen"]) == ago(days=3)
    assert datetime.fromisoformat(item["lastSeen"]) == ago(hours=1)
    assert item["lines"] == 1
    assert item["isNew"] is False


async def test_is_new_within_24h(error_logs_client, seed_error_lines) -> None:
    fresh = make_error_line(timestamp=ago(hours=23), message="fresh failure")
    stale = make_error_line(timestamp=ago(hours=25), message="stale failure")
    await seed_error_lines(fresh, stale, make_error_line(timestamp=ago(hours=1), message="stale failure"))

    listed = await get_json(error_logs_client, "/problems", {"window": "2d"})
    is_new = {item["key"]: item["isNew"] for item in listed["items"]}
    assert is_new == {fresh.problem_key: True, stale.problem_key: False}
    detail = await get_json(error_logs_client, f"/problems/{fresh.problem_key}", {"window": "2d"})
    assert detail["isNew"] is True


async def test_problems_respect_muted_ips(error_logs_client, seed_error_lines) -> None:
    muted_only = make_error_line(timestamp=ago(minutes=30), message="muted failure", client_ip="203.0.113.7")
    await seed_error_lines(
        muted_only,
        make_error_line(timestamp=ago(minutes=20), client_ip="203.0.113.8"),
        make_error_line(timestamp=ago(minutes=10), client_ip=None),
    )
    await mute(error_logs_client, "203.0.113.0/24")

    hidden = await problems(error_logs_client, {"excludeMutedIps": "true"})
    assert [(item["lines"], item["clients"]) for item in hidden["items"]] == [(1, 0)]
    assert hidden["totalLines"] == 1
    included = await problems(error_logs_client, {"excludeMutedIps": "true", "clientIpIn": "203.0.113.7"})
    assert [item["key"] for item in included["items"]] == [muted_only.problem_key]
    assert (await problems(error_logs_client))["totalLines"] == 3


async def test_problem_detail_known_key_no_lines_200_zeros(error_logs_client, seed_error_lines) -> None:
    error_line = make_error_line(timestamp=ago(days=3))
    await seed_error_lines(error_line)

    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", DAY)
    assert (detail["key"], detail["level"], detail["logFormat"]) == (error_line.problem_key, "error", "nginx")
    assert detail["signature"] == error_line.signature
    assert datetime.fromisoformat(detail["firstSeen"]) == ago(days=3)
    assert (detail["firstSeenInScope"], detail["lastSeenInScope"], detail["latestRawLine"]) == (None, None, None)
    assert (detail["lines"], detail["clients"]) == (0, 0)
    assert len(detail["counts"]) == len(detail["buckets"]) > 0
    assert set(detail["counts"]) == {0}
    for list_field in ("topPaths", "topClients", "hosts", "upstreams", "servers", "accessMatches"):
        assert detail[list_field] == [], list_field


async def test_problem_clients_leave_out_lines_without_a_client(error_logs_client, seed_error_lines) -> None:
    clients = ["192.0.2.10", None, "198.51.100.4", None, "192.0.2.10"]
    error_lines = [
        make_error_line(timestamp=ago(minutes=30 - index), client_ip=client_ip)
        for index, client_ip in enumerate(clients)
    ]
    no_client = make_error_line(timestamp=ago(minutes=5), message="worker process exited", client_ip=None)
    await seed_error_lines(*error_lines, no_client)

    listed = {item["key"]: (item["lines"], item["clients"]) for item in (await problems(error_logs_client))["items"]}
    assert listed == {error_lines[0].problem_key: (5, 2), no_client.problem_key: (1, 0)}
    for key, expected in listed.items():
        detail = await get_json(error_logs_client, f"/problems/{key}", DAY)
        assert (detail["lines"], detail["clients"]) == expected, key


async def test_problem_detail_unknown_key_404(error_logs_client) -> None:
    response = await error_logs_client.get("/api/v1/error-logs/problems/0123456789abcdef", params=DAY)
    assert response.status_code == 404


async def test_problem_detail_tops_capped_at_10(error_logs_client, seed_error_lines) -> None:
    lines = [
        make_error_line(
            timestamp=ago(minutes=60 - index),
            url=f"/path/{index}",
            client_ip=f"192.0.2.{index + 1}",
            host=f"h{index:02}.example",
            upstream=f"http://198.51.100.{index + 1}:9000",
            server=f"web{index:02}",
        )
        for index in range(12)
    ]
    repeated = make_error_line(timestamp=ago(minutes=1), url="/path/11", client_ip="192.0.2.12")
    await seed_error_lines(*lines, repeated)

    detail = await get_json(error_logs_client, f"/problems/{repeated.problem_key}", DAY)
    assert (detail["lines"], detail["clients"]) == (13, 12)
    for list_field in ("topPaths", "topClients", "hosts", "upstreams", "servers"):
        assert len(detail[list_field]) == 10, list_field
    assert detail["topPaths"][0] == {"value": "/path/11", "lines": 2}
    assert [path["value"] for path in detail["topPaths"][1:4]] == ["/path/0", "/path/1", "/path/10"]
    assert detail["topClients"][0] == {
        "ip": "192.0.2.12",
        "lines": 2,
        "countryCode": None,
        "countryName": None,
        "city": None,
    }
    assert detail["hosts"][0] == {"value": "example.com", "lines": 1}
    assert detail["servers"][0] == {"value": "localhost", "lines": 1}
    assert datetime.fromisoformat(detail["firstSeenInScope"]) == ago(minutes=60)
    assert datetime.fromisoformat(detail["lastSeenInScope"]) == ago(minutes=1)
    assert detail["accessMatches"] == []


async def test_problem_detail_latest_raw_line(error_logs_client, seed_error_lines) -> None:
    earlier = make_error_line(timestamp=ago(minutes=30))
    earlier.raw_line = "earlier line"
    latest = make_error_line(timestamp=ago(minutes=20))
    latest.raw_line = "latest line in scope"
    after_range = make_error_line(timestamp=ago(minutes=5))
    after_range.raw_line = "after the range"
    await seed_error_lines(earlier, latest, after_range)

    params = {"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(minutes=10).isoformat()}
    detail = await get_json(error_logs_client, f"/problems/{latest.problem_key}", params)
    assert detail["latestRawLine"] == "latest line in scope"
    assert detail["lines"] == 2
    unbounded = await get_json(error_logs_client, f"/problems/{latest.problem_key}", DAY)
    assert unbounded["latestRawLine"] == "after the range"


async def test_problem_detail_no_lines_skips_the_detail_queries(error_logs_client, seed_error_lines, monkeypatch) -> None:
    error_line = make_error_line(timestamp=ago(days=3))
    await seed_error_lines(error_line)

    async def must_not_run(*args, **kwargs):
        raise AssertionError("queried the lines of a problem with none in scope")

    for name in ("problem_series", "problem_tops", "problem_top_clients", "problem_latest_raw_line"):
        monkeypatch.setattr(ErrorLogService, name, must_not_run)
    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", DAY)
    assert (detail["lines"], detail["topClients"], detail["latestRawLine"]) == (0, [], None)


async def test_problem_detail_client_geo_from_latest_line_in_scope(error_logs_client, seed_error_lines) -> None:
    def from_client(minutes: int, client_ip: str, country_code: str, country_name: str, city: str):
        return make_error_line(
            timestamp=ago(minutes=minutes),
            client_ip=client_ip,
            country_code=country_code,
            country_name=country_name,
            city=city,
        )

    await seed_error_lines(from_client(30, "192.0.2.10", "SE", "Sweden", "Stockholm"))
    await seed_error_lines(from_client(20, "192.0.2.10", "NO", "Norway", "Oslo"))
    await seed_error_lines(from_client(2, "192.0.2.10", "IS", "Iceland", "Reykjavik"))
    await seed_error_lines(from_client(10, "198.51.100.4", "DK", "Denmark", "Copenhagen"))
    tied = from_client(10, "198.51.100.4", "FI", "Finland", "Helsinki")
    await seed_error_lines(tied)

    params = {"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(minutes=5).isoformat()}
    detail = await get_json(error_logs_client, f"/problems/{tied.problem_key}", params)
    assert detail["topClients"] == [
        {"ip": "192.0.2.10", "lines": 2, "countryCode": "NO", "countryName": "Norway", "city": "Oslo"},
        {"ip": "198.51.100.4", "lines": 2, "countryCode": "FI", "countryName": "Finland", "city": "Helsinki"},
    ]


async def test_problem_detail_axis_matches_list_before_retention(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line(timestamp=ago(days=190), message="a failure older than retention"))
    recent = make_error_line(timestamp=ago(hours=1))
    await seed_error_lines(recent)

    params = {"fromTimestamp": ago(days=200).isoformat(), "toTimestamp": NOW.isoformat()}
    listed = await get_json(error_logs_client, "/problems", params)
    detail = await get_json(error_logs_client, f"/problems/{recent.problem_key}", params)
    assert datetime.fromisoformat(listed["buckets"][0]) <= ago(days=190)
    assert detail["buckets"] == listed["buckets"]
    assert detail["counts"] == next(item for item in listed["items"] if item["key"] == recent.problem_key)["counts"]


async def test_problems_read_one_snapshot(error_logs_client, seed_error_lines, monkeypatch) -> None:
    error_line = make_error_line(timestamp=ago(minutes=30))
    await seed_error_lines(error_line)
    page_query = ErrorLogService.problem_page
    count_query = ErrorLogService.problem_scope_counts

    async def page_then_commit_a_line(self, *args, **kwargs):
        page = await page_query(self, *args, **kwargs)
        await commit_on_another_connection(self, make_error_line(timestamp=ago(minutes=20)))
        return page

    async def count_then_commit_a_line(self, *args, **kwargs):
        counts = await count_query(self, *args, **kwargs)
        await commit_on_another_connection(self, make_error_line(timestamp=ago(minutes=10)))
        return counts

    monkeypatch.setattr(ErrorLogService, "problem_page", page_then_commit_a_line)
    item = (await problems(error_logs_client))["items"][0]
    assert (item["lines"], sum(item["counts"])) == (1, 1)
    assert item["topHosts"] == [{"value": "example.com", "lines": 1}]

    monkeypatch.setattr(ErrorLogService, "problem_scope_counts", count_then_commit_a_line)
    detail = await get_json(error_logs_client, f"/problems/{error_line.problem_key}", DAY)
    assert (detail["lines"], sum(detail["counts"])) == (2, 2)
    assert detail["hosts"] == [{"value": "example.com", "lines": 2}]
    assert detail["topPaths"] == [{"value": "/api/health", "lines": 2}]


async def test_snapshot_level_does_not_outlive_the_session(migrated_database_url: str) -> None:
    engine = create_async_engine(migrated_database_url, pool_size=1, max_overflow=0)
    state = text("SELECT pg_backend_pid(), current_setting('transaction_isolation')")
    try:
        async with AsyncSession(engine) as session:
            await ErrorLogService(session=session, wrap_exceptions=False).begin_snapshot()
            pid, level = (await session.execute(state)).one()
            assert level == "repeatable read"
        async with AsyncSession(engine) as session:
            assert tuple((await session.execute(state)).one()) == (pid, "read committed")
    finally:
        await engine.dispose()


async def test_snapshot_after_a_statement_raises(migrated_database_url: str) -> None:
    engine = create_async_engine(migrated_database_url, pool_size=1, max_overflow=0)
    try:
        async with AsyncSession(engine) as session:
            await session.execute(text("SELECT 1"))
            with pytest.raises(RuntimeError, match="before the session's first statement"):
                await ErrorLogService(session=session, wrap_exceptions=False).begin_snapshot()
    finally:
        await engine.dispose()


async def test_problem_options_requires_range(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line())
    missing = await error_logs_client.get("/api/v1/error-logs/problems/options")
    assert missing.status_code == 400
    assert missing.json()["code"] == "invalid_range"
    inverted = await error_logs_client.get(
        "/api/v1/error-logs/problems/options",
        params={"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(hours=2).isoformat()},
    )
    assert inverted.status_code == 400
    assert inverted.json()["code"] == "invalid_range"


async def test_problem_options_order_limit_and_total(error_logs_client, seed_error_lines) -> None:
    busy = make_error_line(timestamp=ago(minutes=40), message="busy failure")
    tied_one = make_error_line(timestamp=ago(minutes=30), message="tied failure one")
    tied_two = make_error_line(timestamp=ago(minutes=20), message="tied failure two")
    quiet = make_error_line(timestamp=ago(minutes=10), message="quiet failure")
    await seed_error_lines(busy, busy, busy, tied_one, tied_one, tied_two, tied_two, quiet)

    full = await get_json(error_logs_client, "/problems/options", DAY)
    assert full["total"] == 4
    assert [item["key"] for item in full["items"]] == [
        busy.problem_key,
        *sorted([tied_one.problem_key, tied_two.problem_key]),
        quiet.problem_key,
    ]
    assert [item["lines"] for item in full["items"]] == [3, 2, 2, 1]

    capped = await get_json(error_logs_client, "/problems/options", {**DAY, "limit": 2})
    assert capped["total"] == 4
    assert [item["key"] for item in capped["items"]] == [
        busy.problem_key,
        min(tied_one.problem_key, tied_two.problem_key),
    ]


async def test_problem_options_search_finds_quiet_problem_and_escapes_wildcards(
    error_logs_client, seed_error_lines
) -> None:
    noisy = [
        make_error_line(timestamp=ago(minutes=30), message=f"noisy failure {chr(ord('a') + i) * 3}")
        for i in range(4)
    ]
    quiet_lua = make_error_line(
        timestamp=ago(minutes=15),
        message=r"rewrite_by_lua_block failed at 100% /etc/app C:\var\run\app",
    )
    similar = make_error_line(
        timestamp=ago(minutes=14),
        message="rewriteXbyXluaXblock failed at 100X other",
    )
    out_of_range = make_error_line(
        timestamp=ago(days=10),
        message="expired_only_signature",
    )
    await seed_error_lines(*(noisy * 2), quiet_lua, similar, out_of_range)

    # Without search, limit=2 hides quiet_lua.
    top_two = await get_json(error_logs_client, "/problems/options", {**DAY, "limit": 2})
    assert top_two["total"] == 6
    assert quiet_lua.problem_key not in {item["key"] for item in top_two["items"]}

    # Literal underscore, percent, slash, and backslash match only quiet_lua (case-insensitive, trimmed).
    # Masking turns "100%" into "<n>%" and "100X" into "<n>X", so "<n>%" proves % is literal.
    for needle in ("  REWRITE_BY_LUA  ", "<n>%", "/etc/app", r"\var\run"):
        found = await get_json(error_logs_client, "/problems/options", {**DAY, "limit": 2, "q": needle})
        assert found["total"] == 1, needle
        assert [item["key"] for item in found["items"]] == [quiet_lua.problem_key], needle

    # Unmatched q and signatures with lines only outside the range return empty results with total 0.
    for empty_q in ("no-such-signature", "expired_only_signature"):
        empty = await get_json(error_logs_client, "/problems/options", {**DAY, "q": empty_q})
        assert empty == {"items": [], "total": 0}, empty_q

    # Blank q leaves signatures unfiltered.
    blank = await get_json(error_logs_client, "/problems/options", {**DAY, "q": "   "})
    assert blank["total"] == 6

    # Invalid q and limit values return 400.
    for bad_params in (
        {**DAY, "q": "a\x00b"},
        {**DAY, "q": "x" * 513},
        {**DAY, "limit": 0},
        {**DAY, "limit": 101},
    ):
        bad = await error_logs_client.get("/api/v1/error-logs/problems/options", params=bad_params)
        assert bad.status_code == 400, bad_params


async def test_problem_options_respects_scope_filters_and_muted_ips(
    error_logs_client, seed_error_lines
) -> None:
    muted_only = make_error_line(
        timestamp=ago(minutes=30),
        message="muted upstream failure",
        client_ip="203.0.113.7",
        host="muted.example",
    )
    kept = make_error_line(
        timestamp=ago(minutes=20),
        message="kept upstream failure",
        client_ip="198.51.100.8",
        host="kept.example",
        url="/api/kept",
    )
    await seed_error_lines(muted_only, kept)
    await mute(error_logs_client, "203.0.113.0/24")

    hidden = await get_json(
        error_logs_client, "/problems/options", {**DAY, "q": "upstream", "excludeMutedIps": "true"}
    )
    assert hidden["total"] == 1
    assert [item["key"] for item in hidden["items"]] == [kept.problem_key]

    by_host = await get_json(
        error_logs_client, "/problems/options", {**DAY, "hostIn": "muted.example"}
    )
    assert [item["key"] for item in by_host["items"]] == [muted_only.problem_key]

    by_search_and_q = await get_json(
        error_logs_client, "/problems/options", {**DAY, "searchString": "/api/kept", "q": "upstream"}
    )
    assert by_search_and_q["total"] == 1
    assert [item["key"] for item in by_search_and_q["items"]] == [kept.problem_key]


async def test_problem_labels_lookup_ignores_range_and_omits_unknown(
    error_logs_client, seed_error_lines
) -> None:
    old = make_error_line(timestamp=ago(days=10), message="older than current range")
    recent = make_error_line(timestamp=ago(minutes=10), message="recent failure")
    await seed_error_lines(old, recent)

    unknown = "0" * 32
    found = await get_json(
        error_logs_client,
        "/problems/labels",
        {"key": [recent.problem_key, old.problem_key, unknown, old.problem_key]},
    )
    expected = sorted(
        [
            {"key": old.problem_key, "signature": old.signature},
            {"key": recent.problem_key, "signature": recent.signature},
        ],
        key=lambda item: item["key"],
    )
    assert found == {"items": expected}

    too_many = [f"{i:032x}" for i in range(101)]
    for params in (
        {},
        {"key": ""},
        {"key": "too-short"},
        {"key": "A" * 32},
        {"key": "a" * 31 + "\x00"},
        {"key": too_many},
    ):
        bad = await error_logs_client.get("/api/v1/error-logs/problems/labels", params=params)
        assert bad.status_code == 400, params


async def test_acknowledgement_advances_overview_and_undo_rejects_stale_writes(error_logs_client, seed_error_lines) -> None:
    client = error_logs_client
    newest = make_error_line(timestamp=ago(minutes=1))
    other = make_error_line(timestamp=ago(minutes=2), message="another failure")
    await seed_error_lines(newest, other)
    path = f"/api/v1/error-logs/problems/{newest.problem_key}/acknowledgement"
    query = {"pageSize": 1, "attentionOnly": True}
    assert (await problems(client, query))["items"][0]["key"] == newest.problem_key
    body = {"acknowledged": True, "ackRevision": 0}
    assert (await client.put(path, content="{}")).status_code == 415
    assert (await client.put(path.replace(newest.problem_key, "invalid"), json=body)).status_code == 400
    assert (await client.put(path.replace(newest.problem_key, "0" * 32), json=body)).status_code == 404
    response = await client.put(path, json=body)
    assert response.status_code == 200, response.text
    state = response.json()
    assert state["acknowledgedAt"] and state["ackRevision"] == 1
    listed = await problems(client, query)
    assert listed["totalProblems"] == listed["totalLines"] == 1
    assert listed["items"][0]["key"] == other.problem_key
    assert (await problems(client))["totalProblems"] == 2
    detail = await get_json(client, f"/problems/{newest.problem_key}", DAY)
    assert detail["acknowledgedAt"] == state["acknowledgedAt"]
    assert detail["alertInScope"] is True
    status = await get_json(client, "/status")
    assert (status["newCount"], status["attentionCount"]) == (2, 1)
    assert (await client.put(path, json={"acknowledged": False, "ackRevision": 1})).status_code == 200
    assert (await client.put(path, json=body)).status_code == 409
    assert (await problems(client, query))["items"][0]["key"] == newest.problem_key


async def test_return_after_a_quiet_day_survives_replays_and_keeps_first_seen(
    error_logs_client, seed_error_lines, pg_session_maker
) -> None:
    first = make_error_line(timestamp=ago(days=5))
    await seed_error_lines(first)
    async with pg_session_maker() as session:
        await session.execute(
            text("UPDATE error_problems SET acknowledged_at=:at, quiet_since=:at, ack_revision=1 WHERE key=:key"),
            {"at": ago(hours=74), "key": first.problem_key},
        )
        await session.commit()

    query = {"attentionOnly": True}
    await seed_error_lines(make_error_line(timestamp=ago(hours=49)), make_error_line(timestamp=ago(hours=75)))
    await seed_error_lines(make_error_line(timestamp=ago(hours=26)))
    assert (await problems(error_logs_client, {**query, "window": "7d"}))["totalProblems"] == 0
    await seed_error_lines(
        make_error_line(timestamp=ago(minutes=10)), make_error_line(timestamp=ago(hours=2)),
        make_error_line(timestamp=ago(hours=1), message="another failure"),
    )
    listed = await problems(error_logs_client, query)
    returned = listed["items"][0]
    assert returned["key"] == first.problem_key
    assert returned["acknowledgedAt"] is None and returned["ackRevision"] == 2
    assert datetime.fromisoformat(returned["returnedAt"]) == ago(hours=2)
    assert datetime.fromisoformat(returned["firstSeen"]) == ago(days=5)
    assert returned["isNew"] is False
    status = await get_json(error_logs_client, "/status")
    assert (status["newCount"], status["attentionCount"]) == (1, 2)
    earlier = {"fromTimestamp": ago(days=6).isoformat(), "toTimestamp": ago(hours=3).isoformat()}
    assert (await get_json(error_logs_client, "/problems", {**query, **earlier}))["totalProblems"] == 0

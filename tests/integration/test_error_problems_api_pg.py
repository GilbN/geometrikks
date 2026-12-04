"""The error problems API on real TimescaleDB: the Problems list and one problem for the dock."""
# ruff: noqa: F811  (the fixtures below are imported by name)
from __future__ import annotations

from datetime import datetime

import pytest

from tests.integration.test_error_logs_api_pg import (  # noqa: F401
    NOW,
    _reset_structlog_after_app,
    ago,
    client,
    get_json,
    mute,
    seed,
)
from tests.support import make_error_line

pytestmark = pytest.mark.anyio

DAY = {"window": "24h"}


async def problems(client, params: dict | None = None) -> dict:
    return await get_json(client, "/problems", {**DAY, **(params or {})})


async def test_problems_requires_range(client, seed) -> None:
    error_line = make_error_line()
    await seed(error_line)

    for path in ("/problems", f"/problems/{error_line.problem_key}"):
        response = await client.get(f"/api/v1/error-logs{path}")
        assert response.status_code == 400, path
        assert response.json()["code"] == "invalid_range"
        inverted = await client.get(
            f"/api/v1/error-logs{path}",
            params={"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(hours=2).isoformat()},
        )
        assert inverted.status_code == 400, path
        assert inverted.json()["code"] == "invalid_range"


async def test_problems_counts_and_tops(client, seed) -> None:
    hosts = ["a.example"] * 3 + ["b.example"] * 2 + ["d.example", "c.example", None]
    upstreams = ["http://192.0.2.80:9000"] * 4 + ["http://192.0.2.81:9000"] * 2 + [None, "http://192.0.2.82:9000"]
    clients = ["192.0.2.10", "192.0.2.10", "192.0.2.11", "198.51.100.4", None, None, "192.0.2.11", "192.0.2.10"]
    await seed(
        *(
            make_error_line(timestamp=ago(minutes=60 - index), host=host, upstream=upstream, client_ip=client_ip)
            for index, (host, upstream, client_ip) in enumerate(zip(hosts, upstreams, clients, strict=True))
        ),
        make_error_line(timestamp=ago(minutes=5), message="another failure"),
    )

    listed = await problems(client)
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


async def test_problems_sparkline_parallel_to_buckets(client, seed) -> None:
    await seed(
        make_error_line(timestamp=ago(hours=20)),
        make_error_line(timestamp=ago(hours=20, minutes=5)),
        make_error_line(timestamp=ago(hours=3)),
        make_error_line(timestamp=ago(minutes=10), message="another failure"),
    )
    params = {"fromTimestamp": ago(hours=24).isoformat(), "toTimestamp": NOW.isoformat()}

    listed = await get_json(client, "/problems", params)
    timeline = await get_json(client, "/timeline", params)
    assert listed["buckets"] == [bucket["timestamp"] for bucket in timeline["buckets"]]
    assert listed["granularity"] == "hourly"
    for item in listed["items"]:
        assert len(item["counts"]) == len(listed["buckets"])
        assert sum(item["counts"]) == item["lines"]
    busiest = next(item for item in listed["items"] if item["lines"] == 3)
    assert sorted(count for count in busiest["counts"] if count) == [1, 2]

    detail = await get_json(client, f"/problems/{busiest['key']}", params)
    assert detail["buckets"] == listed["buckets"]
    assert detail["counts"] == busiest["counts"]


async def test_problems_sort_last_seen_new_first_then_latest_then_key(client, seed) -> None:
    old = make_error_line(timestamp=ago(days=3), message="an old failure")
    tied_one = make_error_line(timestamp=ago(minutes=30), message="tied failure one")
    tied_two = make_error_line(timestamp=ago(minutes=30), message="tied failure two")
    latest = make_error_line(timestamp=ago(minutes=20), message="latest failure")
    await seed(old, make_error_line(timestamp=ago(minutes=5), message="an old failure"), tied_one, tied_two, latest)

    listed = await problems(client)
    keys = [item["key"] for item in listed["items"]]
    assert keys == [latest.problem_key, *sorted([tied_one.problem_key, tied_two.problem_key]), old.problem_key]
    assert [item["isNew"] for item in listed["items"]] == [True, True, True, False]
    explicit = await problems(client, {"orderBy": "lastSeen"})
    assert [item["key"] for item in explicit["items"]] == keys


async def test_problems_sort_lines_then_key(client, seed) -> None:
    busy = make_error_line(timestamp=ago(minutes=40), message="busy failure")
    tied_one = make_error_line(timestamp=ago(minutes=30), message="tied failure one")
    tied_two = make_error_line(timestamp=ago(minutes=20), message="tied failure two")
    await seed(busy, busy, busy, tied_one, tied_one, tied_two, tied_two)

    listed = await problems(client, {"orderBy": "lines"})
    assert [item["key"] for item in listed["items"]] == [
        busy.problem_key,
        *sorted([tied_one.problem_key, tied_two.problem_key]),
    ]
    assert [item["lines"] for item in listed["items"]] == [3, 2, 2]
    bad = await client.get("/api/v1/error-logs/problems", params={**DAY, "orderBy": "timestamp"})
    assert bad.status_code == 400


async def test_problems_page_size_cap_100(client, seed) -> None:
    assert (await client.get("/api/v1/error-logs/problems", params={**DAY, "pageSize": 100})).status_code == 200
    assert (await client.get("/api/v1/error-logs/problems", params={**DAY, "pageSize": 101})).status_code == 400

    await seed(*(make_error_line(timestamp=ago(minutes=10), message=f"failure {chr(ord('a') + index) * 3}") for index in range(7)))
    paged_keys: list[str] = []
    for page in (1, 2, 3):
        listed = await problems(client, {"pageSize": 3, "currentPage": page})
        assert (listed["limit"], listed["offset"], listed["totalProblems"]) == (3, 3 * (page - 1), 7)
        paged_keys.extend(item["key"] for item in listed["items"])
    assert len(paged_keys) == len(set(paged_keys)) == 7
    past_the_end = await problems(client, {"pageSize": 3, "currentPage": 9})
    assert (past_the_end["items"], past_the_end["totalProblems"], past_the_end["totalLines"]) == ([], 7, 7)


async def test_problems_first_seen_before_range(client, seed) -> None:
    await seed(make_error_line(timestamp=ago(days=3)), make_error_line(timestamp=ago(hours=1)))

    item = (await problems(client))["items"][0]
    assert datetime.fromisoformat(item["firstSeen"]) == ago(days=3)
    assert datetime.fromisoformat(item["lastSeen"]) == ago(hours=1)
    assert item["lines"] == 1
    assert item["isNew"] is False


async def test_is_new_within_24h(client, seed) -> None:
    fresh = make_error_line(timestamp=ago(hours=23), message="fresh failure")
    stale = make_error_line(timestamp=ago(hours=25), message="stale failure")
    await seed(fresh, stale, make_error_line(timestamp=ago(hours=1), message="stale failure"))

    listed = await get_json(client, "/problems", {"window": "2d"})
    is_new = {item["key"]: item["isNew"] for item in listed["items"]}
    assert is_new == {fresh.problem_key: True, stale.problem_key: False}
    detail = await get_json(client, f"/problems/{fresh.problem_key}", {"window": "2d"})
    assert detail["isNew"] is True


async def test_problems_respect_muted_ips(client, seed) -> None:
    muted_only = make_error_line(timestamp=ago(minutes=30), message="muted failure", client_ip="203.0.113.7")
    await seed(
        muted_only,
        make_error_line(timestamp=ago(minutes=20), client_ip="203.0.113.8"),
        make_error_line(timestamp=ago(minutes=10), client_ip=None),
    )
    await mute(client, "203.0.113.0/24")

    hidden = await problems(client, {"excludeMutedIps": "true"})
    assert [(item["lines"], item["clients"]) for item in hidden["items"]] == [(1, 0)]
    assert hidden["totalLines"] == 1
    included = await problems(client, {"excludeMutedIps": "true", "clientIpIn": "203.0.113.7"})
    assert [item["key"] for item in included["items"]] == [muted_only.problem_key]
    assert (await problems(client))["totalLines"] == 3


async def test_problem_detail_known_key_no_lines_200_zeros(client, seed) -> None:
    error_line = make_error_line(timestamp=ago(days=3))
    await seed(error_line)

    detail = await get_json(client, f"/problems/{error_line.problem_key}", DAY)
    assert (detail["key"], detail["level"], detail["logFormat"]) == (error_line.problem_key, "error", "nginx")
    assert detail["signature"] == error_line.signature
    assert datetime.fromisoformat(detail["firstSeen"]) == ago(days=3)
    assert (detail["firstSeenInScope"], detail["lastSeenInScope"], detail["latestRawLine"]) == (None, None, None)
    assert (detail["lines"], detail["clients"]) == (0, 0)
    assert len(detail["counts"]) == len(detail["buckets"]) > 0
    assert set(detail["counts"]) == {0}
    for list_field in ("topPaths", "topClients", "hosts", "upstreams", "servers", "accessMatches"):
        assert detail[list_field] == [], list_field


async def test_problem_detail_unknown_key_404(client) -> None:
    response = await client.get("/api/v1/error-logs/problems/0123456789abcdef", params=DAY)
    assert response.status_code == 404


async def test_problem_detail_tops_capped_at_10(client, seed) -> None:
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
    await seed(*lines, repeated)

    detail = await get_json(client, f"/problems/{repeated.problem_key}", DAY)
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


async def test_problem_detail_latest_raw_line(client, seed) -> None:
    earlier = make_error_line(timestamp=ago(minutes=30))
    earlier.raw_line = "earlier line"
    latest = make_error_line(timestamp=ago(minutes=20))
    latest.raw_line = "latest line in scope"
    after_range = make_error_line(timestamp=ago(minutes=5))
    after_range.raw_line = "after the range"
    await seed(earlier, latest, after_range)

    params = {"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(minutes=10).isoformat()}
    detail = await get_json(client, f"/problems/{latest.problem_key}", params)
    assert detail["latestRawLine"] == "latest line in scope"
    assert detail["lines"] == 2
    unbounded = await get_json(client, f"/problems/{latest.problem_key}", DAY)
    assert unbounded["latestRawLine"] == "after the range"


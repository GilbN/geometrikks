"""The error logs API on real TimescaleDB: lines, timeline, record, facets and status."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text

from geometrikks.config.settings import LogParserSettings
from geometrikks.domain.error_logs.services import ErrorLogService
from geometrikks.server.core import create_app
from tests.integration.error_logs_support import (
    NOW,
    ago,
    commit_on_another_connection,
    get_json,
    mute,
)
from tests.integration.test_drop_snapshot_pg import build_settings
from tests.support import make_error_line

pytestmark = pytest.mark.anyio

DAY_RANGE = {"fromTimestamp": (NOW - timedelta(days=1)).isoformat(), "toTimestamp": NOW.isoformat()}


async def test_list_filters_level_host_server_upstream_search(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(minutes=50)),
        make_error_line(timestamp=ago(minutes=40), level="crit", host="b.example"),
        make_error_line(timestamp=ago(minutes=30), server="web2", upstream="http://192.0.2.80:9000"),
        make_error_line(timestamp=ago(minutes=20), message="upstream timed out (110: Connection timed out)"),
        # `window` counts back from the clock, and a full run reaches this test minutes after NOW was set.
        make_error_line(timestamp=datetime.now(UTC) - timedelta(minutes=10), url="/Login/Form"),
    )

    listed = await get_json(error_logs_client, "/")
    assert listed["total"] == 5
    assert [item["timestamp"] for item in listed["items"]] == sorted(
        (item["timestamp"] for item in listed["items"]), reverse=True
    )
    first = listed["items"][-1]
    assert (first["level"], first["host"], first["server"], first["upstream"]) == (
        "error", "example.com", "localhost", "http://127.0.0.1:8051"
    )
    assert (first["clientIp"], first["method"], first["url"]) == ("192.0.2.10", "GET", "/api/health")
    assert first["rawLine"].endswith('host: "example.com"')
    assert first["logFormat"] == "nginx"

    async def total(params: dict) -> int:
        return (await get_json(error_logs_client, "/", params))["total"]

    assert await total({"levelIn": "crit"}) == 1
    assert await total({"levelIn": ["crit", "error"]}) == 5
    assert await total({"hostIn": "b.example"}) == 1
    assert await total({"serverIn": "web2"}) == 1
    assert await total({"upstreamIn": "http://192.0.2.80:9000"}) == 1
    assert await total({"searchString": "TIMED OUT"}) == 1
    assert await total({"searchString": "login/form"}) == 1
    assert await total({"searchString": "192.0.2.80"}) == 1
    problem_key = listed["items"][0]["problemKey"]
    assert await total({"problemKeyIn": problem_key}) == 3
    assert await total({"fromTimestamp": ago(minutes=35).isoformat()}) == 3
    assert await total({"window": "15m"}) == 1


async def test_list_client_filter_cidr_and_mapped_twin(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(minutes=30), client_ip="::ffff:192.0.2.5"),
        make_error_line(timestamp=ago(minutes=20), client_ip="198.51.100.9"),
    )

    included = await get_json(error_logs_client, "/", {"clientIpIn": "192.0.2.0/24"})
    assert [item["clientIp"] for item in included["items"]] == ["::ffff:192.0.2.5"]
    excluded = await get_json(error_logs_client, "/", {"clientIpNotIn": "192.0.2.5"})
    assert [item["clientIp"] for item in excluded["items"]] == ["198.51.100.9"]
    response = await error_logs_client.get("/api/v1/error-logs/", params={"clientIpIn": "192.0.2.1/24"})
    assert response.status_code == 400


async def test_null_client_passes_exclusions_and_mutes(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(minutes=30), client_ip=None),
        make_error_line(timestamp=ago(minutes=20), client_ip="203.0.113.7"),
    )
    await mute(error_logs_client, "203.0.113.0/24")

    async def clients(params: dict) -> list[str | None]:
        return [item["clientIp"] for item in (await get_json(error_logs_client, "/", params))["items"]]

    assert await clients({"clientIpNotIn": "203.0.113.7"}) == [None]
    assert await clients({"excludeMutedIps": "true"}) == [None]
    assert await clients({"clientIpIn": "203.0.113.0/24"}) == ["203.0.113.7"]
    assert await clients({"clientIpIn": "203.0.113.0/24", "excludeMutedIps": "true"}) == ["203.0.113.7"]


async def test_list_page_size_cap_1000(error_logs_client) -> None:
    assert (await error_logs_client.get("/api/v1/error-logs/", params={"pageSize": 1000})).status_code == 200
    assert (await error_logs_client.get("/api/v1/error-logs/", params={"pageSize": 1001})).status_code == 400


async def test_list_sort_fields(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(minutes=30), client_ip="198.51.100.9", upstream=None),
        make_error_line(timestamp=ago(minutes=20), client_ip="192.0.2.5"),
    )

    by_client = await get_json(error_logs_client, "/", {"orderBy": "client_ip", "sortOrder": "asc"})
    assert [item["clientIp"] for item in by_client["items"]] == ["192.0.2.5", "198.51.100.9"]
    by_upstream = await get_json(error_logs_client, "/", {"orderBy": "upstream", "sortOrder": "desc"})
    assert by_upstream["items"][-1]["upstream"] is None
    response = await error_logs_client.get("/api/v1/error-logs/", params={"orderBy": "lastSeen"})
    assert response.status_code == 400

    await seed_error_lines(*(make_error_line(timestamp=ago(minutes=10), level=level) for level in ("warn", "debug", "crit")))
    by_level_desc = await get_json(error_logs_client, "/", {"orderBy": "level", "sortOrder": "desc"})
    assert [item["level"] for item in by_level_desc["items"]] == ["crit", "error", "error", "warn", "debug"]
    by_level_asc = await get_json(error_logs_client, "/", {"orderBy": "level", "sortOrder": "asc"})
    assert [item["level"] for item in by_level_asc["items"]] == ["debug", "warn", "error", "error", "crit"]


async def test_extended_filters_and_null_safe_exclusions(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(
            timestamp=ago(minutes=40),
            level="error",
            log_format="nginx",
            context="ngx.timer",
            method="POST",
            url="/api/one",
            http_version="HTTP/2.0",
            host="a.example",
            server_name="a-block.example",
            server="edge-1",
            upstream="http://127.0.0.1:8001",
            referrer="https://portal.example/checkout",
            connection=77001,
            country_code="NO",
            country_name="Norway",
            city="Oslo",
            autonomous_system_number=64496,
            autonomous_system_organization="Example Net",
        ),
        make_error_line(
            timestamp=ago(minutes=30),
            level="warn",
            log_format="caddy-json",
            context="tls.obtain",
            method="GET",
            url="/health",
            http_version="HTTP/1.1",
            host="b.example",
            server_name="b-block.example",
            server="edge-2",
            upstream="http://127.0.0.1:8002",
            referrer="https://docs.example/status",
            connection=77002,
            country_code="SE",
            country_name="Sweden",
            city="Stockholm",
            autonomous_system_number=64497,
            autonomous_system_organization="Other Net",
        ),
        make_error_line(
            timestamp=ago(minutes=20),
            level="crit",
            log_format="traefik-json",
            context=None,
            method=None,
            url=None,
            http_version=None,
            host=None,
            server_name=None,
            server=None,
            upstream=None,
            referrer=None,
            connection=None,
            client_ip=None,
            country_code=None,
            country_name=None,
            city=None,
            autonomous_system_number=None,
            autonomous_system_organization=None,
        ),
    )

    async def formats(params: dict) -> list[str]:
        return [item["logFormat"] for item in (await get_json(error_logs_client, "/", params))["items"]]

    assert await formats({"logFormatIn": "caddy-json"}) == ["caddy-json"]
    assert await formats({"logFormatNotIn": "nginx"}) == ["traefik-json", "caddy-json"]
    assert await formats({"levelNotIn": "error"}) == ["traefik-json", "caddy-json"]
    assert await formats({"contextIn": "tls.obtain"}) == ["caddy-json"]
    assert await formats({"contextNotIn": "ngx.timer"}) == ["traefik-json", "caddy-json"]
    assert await formats({"methodIn": "POST"}) == ["nginx"]
    assert await formats({"httpVersionIn": "HTTP/2.0"}) == ["nginx"]
    assert await formats({"hostNotIn": "a.example"}) == ["traefik-json", "caddy-json"]
    assert await formats({"serverNameIn": "b-block.example"}) == ["caddy-json"]
    assert await formats({"serverNameNotIn": "a-block.example"}) == ["traefik-json", "caddy-json"]
    assert await formats({"serverNotIn": "edge-1"}) == ["traefik-json", "caddy-json"]
    assert await formats({"upstreamNotIn": "http://127.0.0.1:8001"}) == ["traefik-json", "caddy-json"]
    assert await formats({"connectionIn": "77001"}) == ["nginx"]
    assert (await error_logs_client.get("/api/v1/error-logs/", params={"connectionIn": "-1"})).status_code == 400
    assert (await error_logs_client.get("/api/v1/error-logs/", params={"connectionIn": str(2**63)})).status_code == 400
    assert await formats({"searchString": "portal.example/checkout"}) == ["nginx"]
    assert await formats({"countryCodeIn": "NO"}) == ["nginx"]
    assert await formats({"cityIn": "Stockholm"}) == ["caddy-json"]
    assert await formats({"asnIn": "64496"}) == ["nginx"]
    assert await formats({"asnNotIn": "64496"}) == ["traefik-json", "caddy-json"]

    # Sort by method and url puts NULL lines last in both directions.
    for order_by, field in (("method", "method"), ("url", "url")):
        for sort_order in ("asc", "desc"):
            rows = (await get_json(error_logs_client, "/", {"orderBy": order_by, "sortOrder": sort_order}))["items"]
            assert rows[-1][field] is None
            non_null = [row[field] for row in rows[:-1]]
            assert non_null == sorted(non_null, reverse=sort_order == "desc")


async def test_new_excludes_drop_named_values_and_keep_nulls(error_logs_client, seed_error_lines) -> None:
    first_key, second_key = "a" * 32, "b" * 32
    await seed_error_lines(
        make_error_line(
            timestamp=ago(minutes=40),
            url="/line-a",
            method="GET",
            http_version="HTTP/1.1",
            connection=91402,
            country_code="NO",
            country_name="Norway",
            city="Oslo",
            problem_key=first_key,
        ),
        make_error_line(
            timestamp=ago(minutes=30),
            url="/line-b",
            method=None,
            http_version=None,
            connection=None,
            country_code=None,
            country_name=None,
            city=None,
            problem_key=second_key,
        ),
        make_error_line(
            timestamp=ago(minutes=20),
            url="/line-c",
            method="POST",
            http_version="HTTP/2.0",
            connection=7,
            country_code="SE",
            country_name="Sweden",
            city="Stockholm",
            problem_key=second_key,
        ),
    )

    async def urls(params: dict) -> list[str]:
        return [row["url"] for row in (await get_json(error_logs_client, "/", params))["items"]]

    for params in (
        {"methodNotIn": "GET"},
        {"httpVersionNotIn": "HTTP/1.1"},
        {"connectionNotIn": "91402"},
        {"countryCodeNotIn": "NO"},
        {"cityNotIn": "Oslo"},
        {"problemKeyNotIn": first_key},
    ):
        assert await urls(params) == ["/line-c", "/line-b"], params
    assert await urls({"problemKeyIn": first_key, "problemKeyNotIn": first_key}) == []

    timeline = await get_json(error_logs_client, "/timeline", {**DAY_RANGE, "methodNotIn": "GET"})
    assert sum(bucket["total"] for bucket in timeline["buckets"]) == 2

    problems = await get_json(error_logs_client, "/problems", {**DAY_RANGE, "problemKeyNotIn": first_key})
    assert [problem["key"] for problem in problems["items"]] == [second_key]

    without_get = {**DAY_RANGE, "methodNotIn": "GET"}
    options = await get_json(error_logs_client, "/problems/options", without_get)
    assert [option["key"] for option in options["items"]] == [second_key]
    assert (await get_json(error_logs_client, f"/problems/{first_key}", without_get))["lines"] == 0
    assert (await get_json(error_logs_client, f"/problems/{second_key}", without_get))["lines"] == 2

    for out_of_range in ("-1", str(2**63)):
        response = await error_logs_client.get("/api/v1/error-logs/", params={"connectionNotIn": out_of_range})
        assert response.status_code == 400


@pytest.mark.parametrize("order_by", ["timestamp", "level"])
@pytest.mark.parametrize("sort_order", ["asc", "desc"])
async def test_list_pages_tied_rows_once_by_id(error_logs_client, seed_error_lines, order_by: str, sort_order: str) -> None:
    await seed_error_lines(*(make_error_line(timestamp=ago(minutes=10)) for _ in range(7)))

    paged_ids: list[int] = []
    for page in (1, 2, 3):
        listed = await get_json(
            error_logs_client, "/", {"orderBy": order_by, "sortOrder": sort_order, "pageSize": 3, "currentPage": page}
        )
        paged_ids.extend(item["id"] for item in listed["items"])
    assert len(paged_ids) == len(set(paged_ids)) == 7
    assert paged_ids == sorted(paged_ids, reverse=sort_order == "desc")


async def test_offset_free_timestamps_are_utc(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line(timestamp=ago(minutes=50)), make_error_line(timestamp=ago(minutes=10)))
    start = ago(minutes=30)
    offset_free = {"fromTimestamp": start.replace(tzinfo=None).isoformat()}
    with_z = {"fromTimestamp": start.isoformat().replace("+00:00", "Z")}

    for path in ("/", "/timeline"):
        bare = await get_json(error_logs_client, path, {**offset_free, "toTimestamp": NOW.isoformat()})
        zulu = await get_json(error_logs_client, path, {**with_z, "toTimestamp": NOW.isoformat()})
        assert bare == zulu, path
    assert (await get_json(error_logs_client, "/", offset_free))["total"] == 1


async def test_overview_counts_clients_once_across_problems_and_keeps_lines_without_ips(
    error_logs_client, seed_error_lines
) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(hours=25)),
        make_error_line(timestamp=ago(hours=24)),
        make_error_line(timestamp=ago(hours=14), level="warn"),
        make_error_line(timestamp=ago(hours=9), client_ip=None),
        make_error_line(timestamp=NOW, client_ip="198.51.100.9"),
    )
    count = await get_json(error_logs_client, "/overview", DAY_RANGE)
    assert count["total"] == 4
    assert count["problems"] is count["clients"] is None
    assert count["buckets"] == []
    params = {**DAY_RANGE, "distinct": True, "granularity": "daily", "tz": "Europe/Oslo"}
    data = await get_json(error_logs_client, "/overview", params)
    assert (data["total"], data["problems"], data["clients"]) == (4, 2, 2)
    assert data["sparse"] is False
    for bucket in data["buckets"]:
        local = datetime.fromisoformat(bucket["timestamp"]).astimezone(ZoneInfo("Europe/Oslo"))
        assert (local.hour, local.minute) == (0, 0)
    assert sum(bucket["warn"] for bucket in data["buckets"]) == 1
    assert sum(bucket["error"] for bucket in data["buckets"]) == 3

    await mute(error_logs_client, "192.0.2.10")
    filtered = {**params, "fromTimestamp": ago(days=400).isoformat(), "excludeMutedIps": True}
    data = await get_json(error_logs_client, "/overview", filtered)
    assert datetime.fromisoformat(data["keptSince"]) > ago(days=400)
    assert (data["total"], data["problems"], data["clients"]) == (2, 1, 1)
    assert sum(bucket["total"] for bucket in data["buckets"]) == 2


async def test_overview_marks_a_single_hour_in_a_sparse_range(error_logs_client, seed_error_lines, monkeypatch) -> None:
    monkeypatch.setattr("geometrikks.domain.logs.timeline.MAX_FILLED_BUCKETS", 12)
    await seed_error_lines(make_error_line(timestamp=ago(hours=2)))
    data = await get_json(error_logs_client, "/overview", {**DAY_RANGE, "granularity": "hourly"})
    assert data["sparse"] is True
    assert len(data["buckets"]) == data["total"] == 1


async def test_timeline_requires_range(error_logs_client) -> None:
    response = await error_logs_client.get("/api/v1/error-logs/timeline")
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_range"


async def test_timeline_levels_and_tz_days(error_logs_client, seed_error_lines) -> None:
    oslo = ZoneInfo("Europe/Oslo")
    start = datetime.combine(NOW.astimezone(oslo).date() - timedelta(days=8), datetime.min.time(), oslo)
    await seed_error_lines(
        make_error_line(timestamp=(start + timedelta(days=1, hours=2)).astimezone(UTC), level="alert"),
        make_error_line(timestamp=(start + timedelta(days=1, hours=3)).astimezone(UTC)),
        make_error_line(timestamp=(start + timedelta(days=2, hours=1)).astimezone(UTC), level="warn"),
    )

    timeline = await get_json(
        error_logs_client,
        "/timeline",
        {"fromTimestamp": start.isoformat(), "toTimestamp": NOW.isoformat(), "tz": "Europe/Oslo"},
    )
    assert timeline["granularity"] == "daily"
    buckets = timeline["buckets"]
    for bucket in buckets:
        local = datetime.fromisoformat(bucket["timestamp"]).astimezone(oslo)
        assert (local.hour, local.minute) == (0, 0)
    busy = {bucket["timestamp"]: bucket for bucket in buckets if bucket["total"]}
    first_day = busy[(start + timedelta(days=1)).astimezone(UTC).isoformat()]
    assert (first_day["total"], first_day["alert"], first_day["error"]) == (2, 1, 1)
    second_day = busy[(start + timedelta(days=2)).astimezone(UTC).isoformat()]
    assert (second_day["total"], second_day["warn"]) == (1, 1)
    assert sum(bucket["total"] for bucket in buckets) == 3


async def test_hourly_timeline_override_keeps_quiet_hours_and_markers(error_logs_client, seed_error_lines) -> None:
    end = NOW.replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(days=8)
    await seed_error_lines(make_error_line(timestamp=start + timedelta(hours=3, minutes=5)))
    params = {"fromTimestamp": start.isoformat(), "toTimestamp": end.isoformat()}
    daily = await get_json(error_logs_client, "/timeline", params)
    hourly = await get_json(error_logs_client, "/timeline", {**params, "granularity": "hourly"})
    assert daily["granularity"] == "daily"
    assert hourly["granularity"] == "hourly"
    assert len(hourly["buckets"]) == 8 * 24
    assert hourly["buckets"][3]["total"] == 1
    assert sum(bucket["total"] for bucket in hourly["buckets"]) == 1
    assert hourly["markers"] == daily["markers"]


async def test_timeline_markers_top_20(error_logs_client, seed_error_lines) -> None:
    names = [chr(ord("a") + index) * 3 for index in range(22)]
    lines = [
        make_error_line(timestamp=ago(minutes=90 - index), message=f"problem {name} failed")
        for index, name in enumerate(names)
        for _ in range(index + 1)
    ]
    old_problem = make_error_line(timestamp=ago(days=3), message="an old problem")
    await seed_error_lines(old_problem, *lines, make_error_line(timestamp=ago(minutes=5), message="an old problem"))

    timeline = await get_json(error_logs_client, "/timeline", {"window": "24h"})
    markers = timeline["markers"]
    assert len(markers) == 20
    assert [marker["lines"] for marker in markers] == list(range(22, 2, -1))
    assert markers[0]["signature"] == f"problem {names[21]} failed"
    assert old_problem.problem_key not in {marker["problemKey"] for marker in markers}
    assert all(marker["timestamp"] for marker in markers)


async def test_timeline_reads_one_snapshot(error_logs_client, seed_error_lines, monkeypatch) -> None:
    seeded = make_error_line(timestamp=ago(minutes=30))
    await seed_error_lines(seeded)
    bucket_query = ErrorLogService.count_by_bucket

    async def count_then_commit_a_new_problem(self, *args, **kwargs):
        counted = await bucket_query(self, *args, **kwargs)
        await commit_on_another_connection(
            self, make_error_line(timestamp=ago(minutes=20), message="a problem committed mid-request")
        )
        return counted

    monkeypatch.setattr(ErrorLogService, "count_by_bucket", count_then_commit_a_new_problem)
    timeline = await get_json(error_logs_client, "/timeline", {"window": "24h"})
    assert sum(bucket["total"] for bucket in timeline["buckets"]) == 1
    assert [(marker["problemKey"], marker["lines"]) for marker in timeline["markers"]] == [(seeded.problem_key, 1)]


async def test_record_requires_at_and_404(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line())
    line = (await get_json(error_logs_client, "/"))["items"][0]

    assert (await error_logs_client.get(f"/api/v1/error-logs/{line['id']}")).status_code == 400
    missing = await error_logs_client.get(f"/api/v1/error-logs/{line['id'] + 1000}", params={"at": line["timestamp"]})
    assert missing.status_code == 404
    record = await get_json(error_logs_client, f"/{line['id']}", {"at": line["timestamp"]})
    assert record["line"] == line
    assert record["accessMatch"] is None


async def test_record_has_its_problem_without_a_count(error_logs_client, seed_error_lines) -> None:
    target = make_error_line(timestamp=ago(minutes=10))
    await seed_error_lines(
        make_error_line(timestamp=ago(days=2)),
        target,
        make_error_line(timestamp=ago(minutes=5), message="another failure"),
    )
    line = (await get_json(error_logs_client, "/", {"problemKeyIn": target.problem_key}))["items"][0]

    record = await get_json(error_logs_client, f"/{line['id']}", {"at": line["timestamp"]})
    problem = record["problem"]
    assert set(problem) == {"key", "level", "signature", "firstSeen"}
    assert (problem["key"], problem["level"], problem["signature"]) == (target.problem_key, "error", target.signature)
    assert datetime.fromisoformat(problem["firstSeen"]) == ago(days=2)


async def test_facets_in_range(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(days=3), host="old.example", level="emerg"),
        make_error_line(timestamp=ago(hours=2), host="b.example", level="warn", upstream=None),
        make_error_line(timestamp=ago(hours=1), server="web2"),
        make_error_line(timestamp=ago(minutes=30), level="crit"),
    )

    assert (await error_logs_client.get("/api/v1/error-logs/facets")).status_code == 400
    inverted = await error_logs_client.get(
        "/api/v1/error-logs/facets",
        params={"fromTimestamp": ago(hours=1).isoformat(), "toTimestamp": ago(hours=2).isoformat()},
    )
    assert inverted.status_code == 400
    assert inverted.json()["code"] == "invalid_range"
    facets = await get_json(error_logs_client, "/facets", DAY_RANGE)
    assert facets == {
        "levels": ["crit", "error", "warn"],
        "hosts": ["b.example", "example.com"],
        "serverNames": ["example.com"],
        "servers": ["localhost", "web2"],
        "upstreams": ["http://127.0.0.1:8051"],
        "logFormats": ["nginx"],
        "contexts": [],
        "countries": [],
        "cities": [],
        "asns": [],
    }


async def test_status_enabled_from_local_settings(
    migrated_database_url, clean_tables, _reset_structlog_after_app, tmp_path: Path
) -> None:
    error_log = tmp_path / "error.log"
    error_log.touch()
    configured = build_settings(migrated_database_url).model_copy(
        update={"logparser": LogParserSettings(error_log_paths=[error_log], enabled=False)}
    )
    async with AsyncTestClient(app=create_app(settings=configured)) as test_client:
        status = await get_json(test_client, "/status")
    assert status == {"enabled": True, "hasLines": False, "attentionCount": 0, "newCount": 0}


async def test_status_has_lines_without_local_paths(error_logs_client, seed_error_lines) -> None:
    assert await get_json(error_logs_client, "/status") == {"enabled": False, "hasLines": False, "attentionCount": 0, "newCount": 0}
    await seed_error_lines(make_error_line(timestamp=ago(minutes=5)))
    assert await get_json(error_logs_client, "/status") == {"enabled": False, "hasLines": True, "attentionCount": 1, "newCount": 1}


async def test_status_new_count_respects_mutes(error_logs_client, seed_error_lines, pg_session_maker) -> None:
    await seed_error_lines(
        make_error_line(timestamp=ago(hours=2), message="seen only from a muted client", client_ip="203.0.113.7"),
        make_error_line(timestamp=ago(hours=2), message="seen from a muted client and a null one", client_ip="203.0.113.7"),
        make_error_line(timestamp=ago(hours=1), message="seen from a muted client and a null one", client_ip=None),
        make_error_line(timestamp=ago(days=3), message="first seen long ago"),
        make_error_line(timestamp=ago(hours=1), message="first seen long ago"),
        make_error_line(timestamp=ago(hours=1), message="a fresh failure", client_ip="198.51.100.4"),
    )
    await mute(error_logs_client, "203.0.113.0/24")

    status = await get_json(error_logs_client, "/status")
    assert status["newCount"] == 2
    async with pg_session_maker() as session:
        await session.execute(text("DELETE FROM muted_ips"))
        await session.commit()
    assert (await get_json(error_logs_client, "/status"))["newCount"] == 3


async def test_status_new_count_ignores_lines_stamped_after_the_request(error_logs_client, seed_error_lines) -> None:
    await seed_error_lines(make_error_line(timestamp=ago(hours=-2), message="stamped by a clock that runs ahead"))

    assert (await get_json(error_logs_client, "/status"))["newCount"] == 0


async def _seed_heartbeat(
    pg_engine,
    instance_name: str,
    *,
    mode: str = "agent",
    payload: dict | None = None,
    age_seconds: int = 10,
) -> None:
    from datetime import UTC, datetime
    from uuid import uuid4

    from geometrikks.domain.instances.repositories import (
        HeartbeatWrite,
        upsert_heartbeat,
    )

    async with pg_engine.begin() as conn:
        await upsert_heartbeat(
            conn,
            HeartbeatWrite(
                instance_name=instance_name,
                boot_id=uuid4(),
                mode=mode,
                app_version="0.27.0",
                schema_revision="rev1",
                started_at=datetime.now(UTC),
                payload=payload or {},
            ),
        )
        await conn.execute(
            text(
                "UPDATE instance_heartbeats "
                "SET last_seen = now() - make_interval(secs => :age_seconds) "
                "WHERE instance_name = :name"
            ),
            {"name": instance_name, "age_seconds": age_seconds},
        )


async def test_status_enabled_when_checking_in_agent_reports_error_sources(
    error_logs_client, pg_engine
) -> None:
    assert await get_json(error_logs_client, "/status") == {
        "enabled": False,
        "hasLines": False,
        "attentionCount": 0,
        "newCount": 0,
    }
    await _seed_heartbeat(
        pg_engine,
        "edge-err",
        payload={"errorSources": [{"path": "/var/log/nginx/error.log", "available": True}]},
        age_seconds=30,
    )
    assert await get_json(error_logs_client, "/status") == {
        "enabled": True,
        "hasLines": False,
        "attentionCount": 0,
        "newCount": 0,
    }


@pytest.mark.parametrize(
    ("mode", "payload", "age_seconds"),
    [
        pytest.param("agent", {"errorSources": [{"path": "/var/log/nginx/error.log"}]}, 181, id="stale-agent"),
        pytest.param("full", {"errorSources": [{"path": "/var/log/nginx/error.log"}]}, 10, id="full-mode"),
        pytest.param("agent", {"errorSources": []}, 10, id="empty-array"),
        pytest.param("agent", {}, 10, id="missing-key"),
        pytest.param("agent", {"errorSources": None}, 10, id="json-null"),
        pytest.param("agent", {"errorSources": "bad"}, 10, id="json-string"),
        pytest.param("agent", {"errorSources": {"0": "bad"}}, 10, id="json-object"),
    ],
)
async def test_status_ignores_non_qualifying_heartbeat_error_sources(
    error_logs_client, pg_engine, mode: str, payload: dict, age_seconds: int
) -> None:
    await _seed_heartbeat(pg_engine, "candidate", mode=mode, payload=payload, age_seconds=age_seconds)

    assert await get_json(error_logs_client, "/status") == {
        "enabled": False,
        "hasLines": False,
        "attentionCount": 0,
        "newCount": 0,
    }

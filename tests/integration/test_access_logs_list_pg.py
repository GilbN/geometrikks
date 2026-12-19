"""Ordering, time-window, and filtering for the access-logs list, on real TimescaleDB."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal, NoReturn

import pytest
from advanced_alchemy.filters import (
    CollectionFilter,
    FilterGroup,
    LimitOffset,
    NotInCollectionFilter,
    NullFilter,
    OnBeforeAfter,
    OrderBy,
)
from sqlalchemy import or_, text

from geometrikks.domain.logs import sorting
from geometrikks.domain.logs.controllers.access_logs import (
    provide_access_log_in_filters,
)
from geometrikks.domain.logs.filter_value_search import filter_value_totals
from geometrikks.domain.logs.services import AccessLogService
from geometrikks.server.timescale import refresh_caggs_range

pytestmark = pytest.mark.anyio

# Wall-clock-relative so seeds stay inside the raw-retention window (see conftest).
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


async def _insert(
    session_maker,
    ts: datetime,
    ip: str,
    *,
    method: str | None = "GET",
    url: str = "/x",
    host: str | None = "example.com",
    status: int = 200,
    country_code: str | None = None,
    country_name: str | None = None,
    city: str | None = None,
    server: str | None = None,
    log_format: str | None = None,
    asn: int | None = None,
    asn_org: str | None = None,
) -> None:
    async with session_maker() as session:
        await session.execute(
            text(
                "INSERT INTO access_logs (timestamp, ip_address, method, url, host, "
                " status_code, bytes_sent, request_time, country_code, country_name, city, "
                " server, log_format, autonomous_system_number, autonomous_system_organization) "
                "VALUES (:ts, :ip, :method, :url, :host, :status, 100, 0.01, "
                " :country_code, :country_name, :city, :server, :log_format, :asn, :asn_org)"
            ),
            {
                "ts": ts, "ip": ip, "method": method, "url": url, "host": host,
                "status": status, "country_code": country_code,
                "country_name": country_name, "city": city,
                "server": server, "log_format": log_format,
                "asn": asn, "asn_org": asn_org,
            },
        )
        await session.commit()


async def _refresh_facets_cagg(engine, cagg: str) -> None:
    # Facets read every bucket, not just the seeded day, so stale buckets an
    # earlier test or a policy run materialized anywhere in history leak in.
    # The window must also inscribe a whole daily bucket: a refresh of
    # [NOW-1d, NOW+1h) is rejected as "refresh window too small" and wipes nothing.
    failed = await refresh_caggs_range(
        engine, start=NOW - timedelta(days=365), end=NOW, caggs=[cagg]
    )
    assert failed == []


def _window() -> OnBeforeAfter:
    return OnBeforeAfter("timestamp", on_or_after=NOW - timedelta(hours=6), on_or_before=NOW)


async def test_list_orders_newest_first(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=2), "10.0.0.1")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            OrderBy("timestamp", "desc"), LimitOffset(50, 0)
        )
    assert total == 2
    assert [str(r.ip_address) for r in results] == ["10.0.0.2", "10.0.0.1"]


@pytest.mark.parametrize("sort_order", ["desc", "asc"])
async def test_every_page_keeps_the_list_order(
    pg_session_maker, clean_tables, monkeypatch, sort_order: Literal["asc", "desc"]
) -> None:
    monkeypatch.setattr(sorting, "MIN_SKIPPED_ROWS_SAVED", 1)
    # Two days, so the pages span chunks, with three lines on each timestamp.
    for index in range(17):
        ts = NOW - timedelta(days=index // 9, minutes=index // 3)
        await _insert(pg_session_maker, ts, "192.0.2.1", url=f"/{index}")
    await _insert(pg_session_maker, NOW - timedelta(minutes=1), "192.0.2.2", url="/filtered-out")
    direction = sort_order.upper()
    async with pg_session_maker() as session:
        expected = (
            await session.execute(text(
                "SELECT id FROM access_logs WHERE ip_address = '192.0.2.1' "
                f"ORDER BY timestamp {direction}, id {direction}"
            ))
        ).scalars().all()
    listed_ids: list[int] = []
    page_sizes: list[int] = []
    for offset in (0, 5, 10, 15, 20):
        async with pg_session_maker() as session:
            rows, total = await AccessLogService(session=session).get_page(*sorting.access_log_sort_filters([
                CollectionFilter("ip_address", ["192.0.2.1"]),
                OrderBy("timestamp", sort_order),
                LimitOffset(5, offset),
            ]))
        assert total == 17
        page_sizes.append(len(rows))
        listed_ids.extend(row.id for row in rows)
    assert page_sizes == [5, 5, 5, 2, 0]
    assert listed_ids == list(expected)


async def test_a_line_arriving_after_the_count_does_not_shift_the_page(
    pg_session_maker, clean_tables, monkeypatch
) -> None:
    monkeypatch.setattr(sorting, "MIN_SKIPPED_ROWS_SAVED", 1)
    for minutes in (4, 3, 2):
        await _insert(pg_session_maker, NOW - timedelta(minutes=minutes), "192.0.2.1", url=f"/{minutes}")

    class CountThenInsert(AccessLogService):
        async def count(self, *filters, **kwargs) -> int:
            total = await super().count(*filters, **kwargs)
            await _insert(pg_session_maker, NOW - timedelta(minutes=1), "192.0.2.1", url="/1")
            return total

    async with pg_session_maker() as session:
        rows, total = await CountThenInsert(session=session).get_page(
            *sorting.access_log_sort_filters([OrderBy("timestamp", "asc"), LimitOffset(2, 2)])
        )
    assert total == 3
    assert [row.url for row in rows] == ["/2"]


async def test_a_page_past_the_end_only_counts(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.1")

    class CountOnly(AccessLogService):
        async def get_many(self, *_filters, **_kwargs) -> NoReturn:
            raise AssertionError("a page past the end ran the page query")

    async with pg_session_maker() as session:
        page = await CountOnly(session=session).get_page(OrderBy("status_code", "desc"), LimitOffset(50, 50))
    assert page == ([], 1)


async def test_list_window_excludes_rows_outside_range(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(days=2), "10.0.0.9")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            OnBeforeAfter("timestamp", on_or_after=NOW - timedelta(hours=3), on_or_before=NOW),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_method_and_ip_in_filters(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", method="GET")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", method="POST")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3", method="DELETE")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(),
            CollectionFilter("method", ["GET", "POST"]),
            CollectionFilter("ip_address", ["10.0.0.2"]),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_host_exact_include_and_exclude(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", host="api.example.com")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", host="cdn.other.net")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3", host="vault.example.com")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        included, included_total = await service.get_page(
            _window(),
            CollectionFilter("host", ["api.example.com"]),
            LimitOffset(50, 0),
        )
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        excluded, excluded_total = await service.get_page(
            _window(),
            NotInCollectionFilter("host", ["api.example.com"]),
            LimitOffset(50, 0),
        )
    assert included_total == 1
    assert str(included[0].ip_address) == "10.0.0.1"
    assert excluded_total == 2
    assert sorted(str(r.ip_address) for r in excluded) == ["10.0.0.2", "10.0.0.3"]


async def test_host_exclude_keeps_rows_with_no_host(pg_session_maker, clean_tables) -> None:
    # The parser writes NULL when a log line carries no host. A bare NOT IN
    # would evaluate NULL and drop these rows, hiding traffic the user never
    # asked to exclude.
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", host="vault.example.com")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", host=None)
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(),
            FilterGroup(
                logical_operator=or_,
                filters=[
                    NotInCollectionFilter("host", ["vault.example.com"]),
                    NullFilter("host"),
                ],
            ),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_ip_exclude_removes_matching_rows(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(),
            NotInCollectionFilter("ip_address", ["10.0.0.1"]),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_ip_include_and_exclude_of_same_value_yields_nothing(
    pg_session_maker, clean_tables
) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        _, total = await service.get_page(
            _window(),
            CollectionFilter("ip_address", ["10.0.0.1"]),
            NotInCollectionFilter("ip_address", ["10.0.0.1"]),
            LimitOffset(50, 0),
        )
    assert total == 0


async def test_status_exclude_drops_only_named_codes(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.1", status=200)
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.2", status=101)
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.3", status=0)
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(), *provide_access_log_in_filters(status_not_in=[101, 0]), LimitOffset(50, 0)
        )
    assert total == 1
    assert [r.status_code for r in results] == [200]


@pytest.mark.parametrize(
    "exclude",
    [
        {"method_not_in": ["GET"]},
        {"log_format_not_in": ["nginx"]},
        {"country_code_not_in": ["NO"]},
        {"city_not_in": ["Oslo"]},
    ],
    ids=["method", "log format", "country", "city"],
)
async def test_nullable_excludes_keep_rows_with_no_value(pg_session_maker, clean_tables, exclude) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.1", method=None)
    await _insert(
        pg_session_maker, NOW - timedelta(hours=1), "192.0.2.2",
        method="GET", log_format="nginx", country_code="NO", city="Oslo",
    )
    await _insert(
        pg_session_maker, NOW - timedelta(hours=1), "192.0.2.3",
        method="POST", log_format="caddy", country_code="SE", city="Stockholm",
    )
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(), *provide_access_log_in_filters(**exclude), LimitOffset(50, 0)
        )
    assert total == 2
    assert sorted(str(r.ip_address) for r in results) == ["192.0.2.1", "192.0.2.3"]


async def test_status_include_and_exclude_of_same_value_yields_nothing(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "192.0.2.1", status=404)
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        _, total = await service.get_page(
            _window(), *provide_access_log_in_filters(status_in=[404], status_not_in=[404]), LimitOffset(50, 0)
        )
    assert total == 0


async def test_sort_by_status_ascending(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", status=500)
    await _insert(pg_session_maker, NOW - timedelta(hours=2), "10.0.0.2", status=200)
    await _insert(pg_session_maker, NOW - timedelta(hours=3), "10.0.0.3", status=404)
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, _ = await service.get_page(
            _window(), OrderBy("status_code", "asc"), LimitOffset(50, 0)
        )
    assert [r.status_code for r in results] == [200, 404, 500]


async def test_get_facets_distinct_sorted_and_null_free(pg_session_maker, pg_engine, clean_tables) -> None:
    ts = NOW - timedelta(hours=1)
    # Two Oslo/NO rows -> must dedupe; one SE row; one row without geo data.
    await _insert(pg_session_maker, ts, "10.0.0.1",
                  country_code="NO", country_name="Norway", city="Oslo")
    await _insert(pg_session_maker, ts, "10.0.0.2",
                  country_code="NO", country_name="Norway", city="Oslo")
    await _insert(pg_session_maker, ts, "10.0.0.3",
                  country_code="SE", country_name="Sweden", city="Stockholm")
    await _insert(pg_session_maker, ts, "10.0.0.4")

    await _refresh_facets_cagg(pg_engine, "log_ip_daily_stats")

    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()

    assert [(c.code, c.name) for c in facets.countries] == [("NO", "Norway"), ("SE", "Sweden")]
    assert facets.cities == ["Oslo", "Stockholm"]


async def test_get_facets_dedupes_by_code_preferring_non_null_name(pg_session_maker, pg_engine, clean_tables) -> None:
    ts = NOW - timedelta(hours=1)
    # Same code with and without a name -> one entry, named variant wins.
    await _insert(pg_session_maker, ts, "10.0.0.1", country_code="NO")
    await _insert(pg_session_maker, ts, "10.0.0.2", country_code="NO", country_name="Norway")

    await _refresh_facets_cagg(pg_engine, "log_ip_daily_stats")

    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()

    assert [(c.code, c.name) for c in facets.countries] == [("NO", "Norway")]


async def test_get_facets_falls_back_to_code_when_name_missing(pg_session_maker, pg_engine, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.5", country_code="DE")

    await _refresh_facets_cagg(pg_engine, "log_ip_daily_stats")

    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()

    assert [(c.code, c.name) for c in facets.countries] == [("DE", "DE")]
    assert facets.cities == []


async def test_country_and_city_collection_filters_narrow_results(pg_session_maker, clean_tables) -> None:
    ts = NOW - timedelta(hours=1)
    await _insert(pg_session_maker, ts, "10.0.0.1",
                  country_code="NO", country_name="Norway", city="Oslo")
    await _insert(pg_session_maker, ts, "10.0.0.2",
                  country_code="SE", country_name="Sweden", city="Stockholm")

    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        by_country, total_country = await service.get_page(
            _window(), CollectionFilter("country_code", ["NO"]), LimitOffset(50, 0)
        )
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        by_city, total_city = await service.get_page(
            _window(), CollectionFilter("city", ["Stockholm"]), LimitOffset(50, 0)
        )

    assert total_country == 1 and str(by_country[0].ip_address) == "10.0.0.1"
    assert total_city == 1 and str(by_city[0].ip_address) == "10.0.0.2"


async def test_facets_lists_distinct_hosts(pg_engine, pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", host="b.example.com")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", host="a.example.com")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3", host="b.example.com")
    await _refresh_facets_cagg(pg_engine, "host_daily_stats")
    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()
    # Deduped and alphabetical.
    assert facets.hosts == ["a.example.com", "b.example.com"]


async def test_facets_lists_distinct_servers_and_log_formats(
    pg_engine, pg_session_maker, clean_tables
) -> None:
    await _insert(
        pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1",
        server="myserver", log_format="nginx",
    )
    await _insert(
        pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2",
        server="otherserver", log_format="traefik-json",
    )
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3")
    await _refresh_facets_cagg(pg_engine, "log_source_daily_stats")
    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()
    # Deduped, alphabetical, NULLs excluded.
    assert facets.servers == ["myserver", "otherserver"]
    assert facets.log_formats == ["nginx", "traefik-json"]


async def test_server_exact_include_and_exclude(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", server="myserver")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", server="otherhost")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3", server="myserver")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        included, included_total = await service.get_page(
            _window(),
            CollectionFilter("server", ["myserver"]),
            LimitOffset(50, 0),
        )
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        excluded, excluded_total = await service.get_page(
            _window(),
            NotInCollectionFilter("server", ["myserver"]),
            LimitOffset(50, 0),
        )
    assert included_total == 2
    assert sorted(str(r.ip_address) for r in included) == ["10.0.0.1", "10.0.0.3"]
    assert excluded_total == 1
    assert str(excluded[0].ip_address) == "10.0.0.2"


async def test_server_exclude_keeps_rows_with_no_server(pg_session_maker, clean_tables) -> None:
    # server is nullable because rows ingested before server stamping have
    # none. A bare NOT IN would evaluate NULL and drop these rows, hiding traffic the
    # user never asked to exclude.
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", server="myserver")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", server=None)
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(),
            FilterGroup(
                logical_operator=or_,
                filters=[
                    NotInCollectionFilter("server", ["myserver"]),
                    NullFilter("server"),
                ],
            ),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_log_format_collection_filter_narrows_results(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", log_format="nginx")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", log_format="traefik-json")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        results, total = await service.get_page(
            _window(),
            CollectionFilter("log_format", ["traefik-json"]),
            LimitOffset(50, 0),
        )
    assert total == 1
    assert str(results[0].ip_address) == "10.0.0.2"


async def test_asn_include_and_exclude(pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", asn=13335, asn_org="Cloudflare")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", asn=15169, asn_org="Google")
    # Ingested without the ASN database, so an exclude must keep it.
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3")
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        included, included_total = await service.get_page(
            _window(), *provide_access_log_in_filters(asn_in=[13335]), LimitOffset(50, 0)
        )
    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        excluded, excluded_total = await service.get_page(
            _window(), *provide_access_log_in_filters(asn_not_in=[13335]), LimitOffset(50, 0)
        )
    assert included_total == 1
    assert str(included[0].ip_address) == "10.0.0.1"
    assert excluded_total == 2
    assert sorted(str(r.ip_address) for r in excluded) == ["10.0.0.2", "10.0.0.3"]


async def test_facets_lists_asns_with_organizations(pg_engine, pg_session_maker, clean_tables) -> None:
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.1", asn=15169, asn_org="Google")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.2", asn=13335, asn_org="Cloudflare")
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.3", asn=64512)
    await _insert(pg_session_maker, NOW - timedelta(hours=1), "10.0.0.4")
    await _refresh_facets_cagg(pg_engine, "asn_daily_stats")
    async with pg_session_maker() as session:
        facets = await AccessLogService(session=session).get_facets()
    # Sorted by organization, unnamed last, rows without an ASN left out.
    assert [(a.asn, a.organization) for a in facets.asns] == [
        (13335, "Cloudflare"), (15169, "Google"), (64512, None),
    ]


async def _insert_located(session_maker, ts: datetime, places: list[tuple[str, str, str | None, int]]) -> None:
    """Geo events for each (country code, country name, city, count), one location per place."""
    async with session_maker() as session:
        for index, (code, name, city, count) in enumerate(places):
            location_id = (
                await session.execute(
                    text(
                        "INSERT INTO geo_locations (geohash, latitude, longitude, geographic_point, "
                        " country_code, country_name, city, created_at, updated_at) "
                        "VALUES (:geohash, :lat, 10, ST_SetSRID(ST_MakePoint(10, :lat), 4326)::geography, "
                        " :code, :name, :city, now(), now()) RETURNING id"
                    ),
                    {"geohash": f"place{index}", "lat": float(index), "code": code, "name": name, "city": city},
                )
            ).scalar_one()
            for event in range(count):
                await session.execute(
                    text(
                        "INSERT INTO geo_events (timestamp, ip_address, server, location_id) "
                        "VALUES (:ts, :ip, 'edge', :location_id)"
                    ),
                    {"ts": ts, "ip": f"10.9.{index}.{event}", "location_id": location_id},
                )
        await session.commit()


async def test_filter_value_search_ranks_by_requests(pg_engine, pg_session_maker, clean_tables) -> None:
    ts = NOW - timedelta(hours=1)
    for index in range(3):
        await _insert(
            pg_session_maker, ts, f"10.0.1.{index}", host="git.example.com", server="edge",
            asn=2119, asn_org="Telenor Norge AS",
        )
    await _insert(
        pg_session_maker, ts, "10.0.2.1", host="norge.example.com", server="nas",
        asn=198830, asn_org="Nordcom S.p.a.",
    )
    await _insert_located(pg_session_maker, ts, [
        ("NO", "Norway", "Oslo", 3),
        ("NO", "Norway", None, 2),
        ("MK", "North Macedonia", "Skopje", 1),
        ("US", "United States", "Oslo", 1),
    ])
    for cagg in ("location_daily_stats", "host_daily_stats", "log_source_daily_stats", "asn_daily_stats"):
        await _refresh_facets_cagg(pg_engine, cagg)
    filter_value_totals.clear()

    async with pg_session_maker() as session:
        service = AccessLogService(session=session)
        found = await service.search_filter_values("nor", 4)
        oslo = await service.search_filter_values("oslo", 4)
        edge = await service.search_filter_values("edg", 4)
    filter_value_totals.clear()

    # Norway counts its city and its places without one.
    assert [(country.code, country.hits) for country in found.countries] == [("NO", 5), ("MK", 1)]
    assert [(asn.asn, asn.hits) for asn in found.asns] == [(2119, 3), (198830, 1)]
    assert [(host.host, host.hits) for host in found.hosts] == [("norge.example.com", 1)]
    assert [(city.city, city.country_name, city.hits) for city in oslo.cities] == [
        ("Oslo", "Norway", 3),
        ("Oslo", "United States", 1),
    ]
    assert [(server.server, server.hits) for server in edge.servers] == [("edge", 3)]

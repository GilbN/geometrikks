"""Provider + filter-construction tests for the rebuilt geo-events controller.

Search/sort/pagination come from advanced-alchemy's create_service_dependencies
(library-tested); these cover the project-specific providers and the
GeoEventFilters SQL fragments consumed by the aggregate endpoints.
"""
from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock

import pytest
from advanced_alchemy.filters import (
    CollectionFilter,
    NotInCollectionFilter,
    OnBeforeAfter,
)

from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.geo.controllers.events import (
    GeoEventController,
    provide_geo_event_filters,
    provide_geo_event_in_filters,
    provide_geo_event_time_window,
)
from geometrikks.domain.geo.schemas import GeoEventFilters, GeoLogPeriod
from geometrikks.lib.ip_filters import IpMatchFilter

pytestmark = pytest.mark.anyio


class TestTimeWindow:
    def test_no_window_when_both_bounds_none(self) -> None:
        assert provide_geo_event_time_window(None, None) == []

    def test_adds_inclusive_window_on_timestamp(self) -> None:
        start = datetime(2026, 7, 1, tzinfo=UTC)
        end = datetime(2026, 7, 2, tzinfo=UTC)
        result = provide_geo_event_time_window(start, end)
        assert len(result) == 1
        window = result[0]
        assert isinstance(window, OnBeforeAfter)
        assert window.field_name == "timestamp"
        assert window.on_or_after == start
        assert window.on_or_before == end

    def test_normalizes_window_bounds_to_utc(self) -> None:
        start = datetime(2026, 7, 1, 2, tzinfo=timezone(timedelta(hours=2)))
        end = datetime(2026, 7, 2)

        window = provide_geo_event_time_window(start, end)[0]

        assert isinstance(window, OnBeforeAfter)
        assert window.on_or_after == datetime(2026, 7, 1, tzinfo=UTC)
        assert window.on_or_before == datetime(2026, 7, 2, tzinfo=UTC)


class TestInFilters:
    def test_absent_params_yield_no_filters(self) -> None:
        assert provide_geo_event_in_filters(None, None, None) == []
        assert provide_geo_event_in_filters([], [], []) == []

    def test_builds_include_exclude_and_server_filters(self) -> None:
        result = provide_geo_event_in_filters(["10.0.0.1"], ["10.0.0.2"], server_in=["web1"])
        assert len(result) == 3
        include, exclude, server = result
        assert isinstance(include, IpMatchFilter)
        assert (include.values, include.exclude) == (["10.0.0.1"], False)
        assert isinstance(exclude, IpMatchFilter)
        assert (exclude.values, exclude.exclude) == (["10.0.0.2"], True)
        assert isinstance(server, CollectionFilter)
        assert server.field_name == "server"
        assert server.values == ["web1"]

    def test_server_in_is_the_declared_query_name(self) -> None:
        for provider in (provide_geo_event_in_filters, provide_geo_event_filters):
            query_names = {
                parameter.annotation.__metadata__[0].name
                for parameter in inspect.signature(provider, eval_str=True).parameters.values()
            }
            assert "serverIn" in query_names
            assert "hostnameIn" not in query_names

    def test_accepts_ipv6(self) -> None:
        assert len(provide_geo_event_in_filters(["2001:db8::1"], ["::1"], None)) == 2

    def test_invalid_include_ip_raises(self) -> None:
        # ip_address is INET — free text must 400, not fail bind-param encoding.
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_geo_event_in_filters(["not-an-ip"], None, None)

    def test_invalid_exclude_ip_raises(self) -> None:
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_geo_event_in_filters(None, ["not-an-ip"], None)

    def test_raw_list_takes_server_exclude_only(self) -> None:
        (server,) = provide_geo_event_in_filters(server_not_in=["edge-1"])
        assert isinstance(server, NotInCollectionFilter)
        assert server.field_name == "server"
        assert server.values == ["edge-1"]
        assert "country_code_not_in" not in inspect.signature(provide_geo_event_in_filters).parameters


class TestAggregateFilters:
    def test_empty_params_build_inactive_filters(self) -> None:
        filters = provide_geo_event_filters(None, None, None, None, None)
        assert isinstance(filters, GeoEventFilters)
        assert not filters.is_active()
        assert not filters.forces_raw

    def test_all_params_carried_over(self) -> None:
        filters = provide_geo_event_filters(
            ["NO"], ["Oslo"], ["10.0.0.1"], ["10.0.0.2"], server_in=["web1"]
        )
        assert filters.country_codes == ["NO"]
        assert filters.cities == ["Oslo"]
        assert filters.ip_include == ["10.0.0.1"]
        assert filters.ip_exclude == ["10.0.0.2"]
        assert filters.servers == ["web1"]
        assert filters.is_active()

    def test_invalid_ips_raise_in_both_lists(self) -> None:
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_geo_event_filters(None, None, ["bad"], None, None)
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_geo_event_filters(None, None, None, ["bad"], None)

    def test_only_servers_force_raw(self) -> None:
        assert provide_geo_event_filters(server_in=["web1"]).forces_raw
        assert not provide_geo_event_filters(["NO"], None, ["10.0.0.1"], None, None).forces_raw

    def test_asn_lists_carried_over_and_never_force_raw(self) -> None:
        filters = provide_geo_event_filters(
            None, None, None, None, None, asn_in=[13335], asn_not_in=[24940, 16509]
        )
        assert filters.asn_include == [13335]
        assert filters.asn_exclude == [24940, 16509]
        assert filters.is_active()
        assert not filters.forces_raw

    def test_excludes_carried_over(self) -> None:
        filters = provide_geo_event_filters(
            country_code_not_in=["no"], city_not_in=["Oslo"], server_not_in=["edge-1"]
        )
        assert filters.country_codes_exclude == ["no"]
        assert filters.cities_exclude == ["Oslo"]
        assert filters.servers_exclude == ["edge-1"]
        assert filters.is_active()

    def test_each_exclude_alone_is_active(self) -> None:
        assert GeoEventFilters(country_codes_exclude=["NO"]).is_active()
        assert GeoEventFilters(cities_exclude=["Oslo"]).is_active()
        assert GeoEventFilters(servers_exclude=["edge-1"]).is_active()

    def test_empty_excludes_are_not_active(self) -> None:
        filters = provide_geo_event_filters(country_code_not_in=[], city_not_in=[], server_not_in=[])
        assert not filters.is_active()
        assert filters.country_codes_exclude is None
        assert filters.cities_exclude is None
        assert filters.servers_exclude is None

    def test_server_exclude_forces_raw_and_location_excludes_do_not(self) -> None:
        assert GeoEventFilters(servers_exclude=["edge-1"]).forces_raw
        assert not GeoEventFilters(country_codes_exclude=["NO"], cities_exclude=["Oslo"]).forces_raw


class TestSummaryComparison:
    async def test_previous_period_is_adjacent_and_equal_length(self) -> None:
        start = datetime(2026, 7, 2, tzinfo=UTC)
        end = datetime(2026, 7, 3, tzinfo=UTC)
        current = GeoLogPeriod(total_events=10, unique_ips=5, unique_countries=2, unique_cities=3)
        previous = GeoLogPeriod(total_events=5, unique_ips=4, unique_countries=2, unique_cities=2)
        service = MagicMock()
        service.get_summary = AsyncMock(side_effect=[current, previous])

        response = await GeoEventController.get_geo_log_summary.fn(
            None, service, GeoEventFilters(), start, end, compare_previous=True
        )

        assert service.get_summary.await_args_list[0].args[:2] == (start, end)
        assert service.get_summary.await_args_list[1].args[:2] == (
            datetime(2026, 7, 1, tzinfo=UTC),
            start,
        )
        assert response.previous_period == previous


class TestFiltersSqlConditions:
    def test_inactive_filters_emit_nothing(self) -> None:
        sql, params = GeoEventFilters().sql_conditions("ge", "gl")
        assert sql == ""
        assert params == {}

    def test_fragments_use_aliases_and_inet_casts(self) -> None:
        filters = GeoEventFilters(
            country_codes=["no"],
            cities=["Oslo"],
            ip_include=["10.0.0.1"],
            ip_exclude=["10.0.0.2"],
            servers=["web1"],
        )
        sql, params = filters.sql_conditions("ge", "gl")
        assert "AND gl.country_code = ANY(:filter_countries)" in sql
        assert "AND gl.city = ANY(:filter_cities)" in sql
        assert "AND ge.ip_address = ANY(CAST(:filter_ips AS inet[]))" in sql
        assert "AND NOT (ge.ip_address = ANY(CAST(:filter_ips_excl AS inet[])))" in sql
        assert "AND ge.server = ANY(:filter_servers)" in sql
        assert params["filter_countries"] == ["NO"]  # normalized upper-case
        assert params["filter_ips"] == ["10.0.0.1", "::ffff:10.0.0.1"]
        assert params["filter_ips_excl"] == ["10.0.0.2", "::ffff:10.0.0.2"]

    def test_asn_fragments_default_to_the_raw_column(self) -> None:
        sql, params = GeoEventFilters(asn_include=[13335], asn_exclude=[24940]).sql_conditions("ge", "gl")
        assert "AND ge.autonomous_system_number = ANY(CAST(:filter_asns AS bigint[]))" in sql
        assert (
            "AND (ge.autonomous_system_number IS NULL OR NOT "
            "(ge.autonomous_system_number = ANY(CAST(:filter_asns_excl AS bigint[]))))"
        ) in sql
        assert params["filter_asns"] == [13335]
        assert params["filter_asns_excl"] == [24940]

    def test_asn_fragments_use_the_cagg_column_when_told(self) -> None:
        sql, _ = GeoEventFilters(asn_include=[13335], asn_exclude=[24940]).sql_conditions(
            "c", "gl", asn_column="asn"
        )
        assert "AND c.asn = ANY(CAST(:filter_asns AS bigint[]))" in sql
        assert "AND (c.asn IS NULL OR NOT (c.asn = ANY(CAST(:filter_asns_excl AS bigint[]))))" in sql
        assert "autonomous_system_number" not in sql

    def test_location_excludes_uppercase_country_and_keep_null_city(self) -> None:
        sql, params = GeoEventFilters(
            country_codes_exclude=["no"], cities_exclude=["Oslo"]
        ).location_sql_conditions("gl")
        assert "NOT (gl.country_code = ANY(:filter_countries_excl))" in sql
        assert "(gl.city IS NULL OR NOT (gl.city = ANY(:filter_cities_excl)))" in sql
        assert params == {"filter_countries_excl": ["NO"], "filter_cities_excl": ["Oslo"]}

    def test_exclude_only_location_filter_still_emits_the_semi_join(self) -> None:
        sql, _ = GeoEventFilters(cities_exclude=["Oslo"]).location_id_condition("ge.location_id")
        assert sql.startswith("AND ge.location_id IN (SELECT id FROM geo_locations gl WHERE")

    def test_server_exclude_fragment(self) -> None:
        sql, params = GeoEventFilters(servers_exclude=["edge-1"]).event_sql_conditions("ge")
        assert "NOT (ge.server = ANY(:filter_servers_excl))" in sql
        assert params == {"filter_servers_excl": ["edge-1"]}

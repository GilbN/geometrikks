"""Custom filter providers for the historical access-logs list endpoint.

Search / sort / pagination / IN-filtering are provided declaratively by
advanced-alchemy's ``create_service_dependencies`` (library-tested); these
tests cover the two project-specific providers appended alongside it.
"""
from __future__ import annotations

import inspect
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import pytest
from advanced_alchemy.filters import (
    CollectionFilter,
    FilterGroup,
    NotInCollectionFilter,
    NullFilter,
    OnBeforeAfter,
)
from sqlalchemy import or_

from geometrikks.domain.exceptions import DomainValidationError
from geometrikks.domain.logs.controllers.access_logs import (
    provide_access_log_in_filters,
)
from geometrikks.lib.ip_filters import IpMatchFilter
from geometrikks.lib.time_ranges import provide_log_time_window


def _assert_keeps_nulls(result: Sequence[object], field: str, values: list[str]) -> None:
    (group,) = result
    assert isinstance(group, FilterGroup)
    assert group.logical_operator is or_
    excluded, is_null = group.filters
    assert isinstance(excluded, NotInCollectionFilter)
    assert excluded.field_name == field
    assert excluded.values == values
    assert isinstance(is_null, NullFilter)
    assert is_null.field_name == field


class TestTimeWindow:
    def test_no_window_when_both_bounds_none(self) -> None:
        assert provide_log_time_window(None, None).filters == []

    def test_adds_inclusive_window_on_timestamp(self) -> None:
        start = datetime(2026, 7, 1, tzinfo=UTC)
        end = datetime(2026, 7, 2, tzinfo=UTC)
        result = provide_log_time_window(start, end).filters
        assert len(result) == 1
        window = result[0]
        assert isinstance(window, OnBeforeAfter)
        assert window.field_name == "timestamp"
        assert window.on_or_after == start
        assert window.on_or_before == end

    def test_open_ended_window_when_only_one_bound(self) -> None:
        start = datetime(2026, 7, 1, tzinfo=UTC)
        result = provide_log_time_window(start, None).filters
        assert len(result) == 1
        window = result[0]
        assert isinstance(window, OnBeforeAfter)
        assert window.on_or_after == start
        assert window.on_or_before is None

    def test_relative_window_echoes_the_same_inclusive_filter_bounds(self) -> None:
        result = provide_log_time_window(window="10m")
        assert result.start is not None and result.end is not None
        assert result.end - result.start == timedelta(minutes=10)
        window_filter = result.filters[0]
        assert isinstance(window_filter, OnBeforeAfter)
        assert window_filter.on_or_after == result.start
        assert window_filter.on_or_before == result.end

    def test_offset_free_bounds_are_utc(self) -> None:
        result = provide_log_time_window(datetime(2026, 7, 1, 12), datetime(2026, 7, 2, 12))
        assert (result.start, result.end) == (datetime(2026, 7, 1, 12, tzinfo=UTC), datetime(2026, 7, 2, 12, tzinfo=UTC))
        window = result.filters[0]
        assert isinstance(window, OnBeforeAfter)
        assert (window.on_or_after, window.on_or_before) == (result.start, result.end)

    @pytest.mark.parametrize("bounds", [(datetime.now(UTC), None), (None, datetime.now(UTC))])
    def test_relative_window_rejects_either_explicit_bound(self, bounds) -> None:
        with pytest.raises(DomainValidationError) as error:
            provide_log_time_window(*bounds, window="10m")
        assert error.value.code == "invalid_range"

    @pytest.mark.parametrize("window", ["", "0m", "366d", "1h30m"])
    def test_invalid_relative_window_is_a_domain_error(self, window) -> None:
        with pytest.raises(DomainValidationError) as error:
            provide_log_time_window(window=window)
        assert error.value.code == "invalid_range"


class TestInFilters:
    def test_absent_params_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(None, None) == []
        assert provide_access_log_in_filters([], []) == []

    def test_builds_collection_filters(self) -> None:
        result = provide_access_log_in_filters(["GET", "POST"], ["10.0.0.1"])
        assert len(result) == 2
        method, ip = result
        assert isinstance(method, CollectionFilter)
        assert method.field_name == "method"
        assert method.values == ["GET", "POST"]
        assert isinstance(ip, IpMatchFilter)
        assert ip.values == ["10.0.0.1"]
        assert ip.exclude is False

    def test_accepts_ipv6(self) -> None:
        result = provide_access_log_in_filters(None, ["2001:db8::1"])
        assert len(result) == 1

    def test_invalid_ip_raises_validation_error(self) -> None:
        # ip_address is INET — free text must 400, not fail bind-param encoding.
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_access_log_in_filters(None, ["u"])

    def test_builds_city_and_country_filters(self) -> None:
        result = provide_access_log_in_filters(None, None, ["Oslo"], ["NO", "SE"])
        assert len(result) == 2
        city, country = result
        assert isinstance(city, CollectionFilter)
        assert city.field_name == "city"
        assert city.values == ["Oslo"]
        assert isinstance(country, CollectionFilter)
        assert country.field_name == "country_code"
        assert country.values == ["NO", "SE"]

    def test_absent_city_country_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(None, None, None, None) == []
        assert provide_access_log_in_filters(None, None, [], []) == []

    def test_ip_address_not_in_yields_an_exclude_filter(self) -> None:
        result = provide_access_log_in_filters(
            None, None, None, None, None, ["10.0.0.5", "10.0.0.6"]
        )
        assert len(result) == 1
        excluded = result[0]
        assert isinstance(excluded, IpMatchFilter)
        assert excluded.values == ["10.0.0.5", "10.0.0.6"]
        assert excluded.exclude is True

    def test_accepts_cidr_ranges(self) -> None:
        result = provide_access_log_in_filters(None, ["198.51.100.0/24"], None, None, None, ["2001:db8::/64"])
        assert [(f.values, f.exclude) for f in result if isinstance(f, IpMatchFilter)] == [
            (["198.51.100.0/24"], False),
            (["2001:db8::/64"], True),
        ]

    def test_range_with_host_bits_raises_validation_error(self) -> None:
        with pytest.raises(DomainValidationError, match="not the start of a range") as raised:
            provide_access_log_in_filters(None, ["10.0.0.5/8"])
        assert raised.value.code == "invalid_network"

    def test_invalid_excluded_ip_raises_validation_error(self) -> None:
        # Same INET bind-param hazard as the include list.
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_access_log_in_filters(None, None, None, None, None, ["nope"])

    def test_host_in_yields_collection_filter(self) -> None:
        result = provide_access_log_in_filters(
            None, None, None, None, None, None, ["a.example.com"]
        )
        assert len(result) == 1
        host = result[0]
        assert isinstance(host, CollectionFilter)
        assert host.field_name == "host"
        assert host.values == ["a.example.com"]

    def test_host_not_in_keeps_rows_with_no_host(self) -> None:
        # host is nullable, and SQL `NULL NOT IN (...)` is NULL, not TRUE. A
        # bare NotInCollectionFilter would silently drop every row whose host
        # never parsed, so the exclusion is OR'd with IS NULL.
        result = provide_access_log_in_filters(
            None, None, None, None, None, None, None, ["vault.example.com"]
        )
        assert len(result) == 1
        group = result[0]
        assert isinstance(group, FilterGroup)
        assert group.logical_operator is or_
        excluded, is_null = group.filters
        assert isinstance(excluded, NotInCollectionFilter)
        assert excluded.field_name == "host"
        assert excluded.values == ["vault.example.com"]
        assert isinstance(is_null, NullFilter)
        assert is_null.field_name == "host"

    def test_include_and_exclude_compose(self) -> None:
        result = provide_access_log_in_filters(
            None, ["10.0.0.1"], None, None, None, ["10.0.0.2"], ["a.example.com"], ["b.example.com"]
        )
        assert [type(f).__name__ for f in result] == [
            "IpMatchFilter",
            "IpMatchFilter",
            "CollectionFilter",
            "FilterGroup",
        ]

    def test_absent_new_params_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(
            None, None, None, None, None, None, None, None
        ) == []
        assert provide_access_log_in_filters(None, None, None, None, None, [], [], []) == []

    def test_server_in_yields_collection_filter(self) -> None:
        result = provide_access_log_in_filters(server_in=["myserver"])
        assert len(result) == 1
        server = result[0]
        assert isinstance(server, CollectionFilter)
        assert server.field_name == "server"
        assert server.values == ["myserver"]

    def test_server_not_in_keeps_rows_with_no_server(self) -> None:
        # server is nullable (older rows predate ingestion stamping), and SQL
        # `NULL NOT IN (...)` is NULL, not TRUE. A bare NotInCollectionFilter
        # would silently drop every such row, so the exclusion is OR'd with
        # IS NULL.
        result = provide_access_log_in_filters(server_not_in=["myserver"])
        assert len(result) == 1
        group = result[0]
        assert isinstance(group, FilterGroup)
        assert group.logical_operator is or_
        excluded, is_null = group.filters
        assert isinstance(excluded, NotInCollectionFilter)
        assert excluded.field_name == "server"
        assert excluded.values == ["myserver"]
        assert isinstance(is_null, NullFilter)
        assert is_null.field_name == "server"

    def test_server_params_use_server_query_names(self) -> None:
        query_names = {
            name: parameter.annotation.__metadata__[0].name
            for name, parameter in inspect.signature(provide_access_log_in_filters, eval_str=True).parameters.items()
        }
        assert query_names["server_in"] == "serverIn"
        assert query_names["server_not_in"] == "serverNotIn"
        assert "hostnameIn" not in query_names.values()
        assert "hostnameNotIn" not in query_names.values()

    def test_log_format_in_yields_collection_filter(self) -> None:
        result = provide_access_log_in_filters(
            None, None, None, None, None, None, None, None, None, None, ["traefik-json"]
        )
        assert len(result) == 1
        log_format = result[0]
        assert isinstance(log_format, CollectionFilter)
        assert log_format.field_name == "log_format"
        assert log_format.values == ["traefik-json"]

    def test_absent_server_log_format_params_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(
            None, None, None, None, None, None, None, None, None, None, None
        ) == []
        assert provide_access_log_in_filters(
            None, None, None, None, None, None, None, None, [], [], []
        ) == []

    def test_asn_in_yields_collection_filter(self) -> None:
        result = provide_access_log_in_filters(asn_in=[13335])
        assert len(result) == 1
        asn = result[0]
        assert isinstance(asn, CollectionFilter)
        assert asn.field_name == "autonomous_system_number"
        assert asn.values == [13335]

    def test_asn_not_in_keeps_rows_with_no_asn(self) -> None:
        # Rows ingested without the ASN database carry NULL, and
        # `NULL NOT IN (...)` is NULL, so a bare NotInCollectionFilter would
        # drop them.
        result = provide_access_log_in_filters(asn_not_in=[13335])
        assert len(result) == 1
        group = result[0]
        assert isinstance(group, FilterGroup)
        assert group.logical_operator is or_
        excluded, is_null = group.filters
        assert isinstance(excluded, NotInCollectionFilter)
        assert excluded.field_name == "autonomous_system_number"
        assert excluded.values == [13335]
        assert isinstance(is_null, NullFilter)
        assert is_null.field_name == "autonomous_system_number"

    def test_asn_params_use_shared_query_names(self) -> None:
        query_names = {
            name: parameter.annotation.__metadata__[0].name
            for name, parameter in inspect.signature(provide_access_log_in_filters, eval_str=True).parameters.items()
        }
        assert query_names["asn_in"] == "asnIn"
        assert query_names["asn_not_in"] == "asnNotIn"

    def test_empty_asn_lists_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(asn_in=[], asn_not_in=[]) == []

    def test_status_not_in_is_a_plain_not_in(self) -> None:
        (status,) = provide_access_log_in_filters(status_not_in=[101, 0])
        assert isinstance(status, NotInCollectionFilter)
        assert status.field_name == "status_code"
        assert status.values == [101, 0]

    def test_method_not_in_keeps_rows_with_no_method(self) -> None:
        _assert_keeps_nulls(provide_access_log_in_filters(method_not_in=["GET"]), "method", ["GET"])

    def test_log_format_not_in_keeps_rows_with_no_format(self) -> None:
        _assert_keeps_nulls(provide_access_log_in_filters(log_format_not_in=["nginx"]), "log_format", ["nginx"])

    def test_country_code_not_in_keeps_rows_with_no_country(self) -> None:
        _assert_keeps_nulls(provide_access_log_in_filters(country_code_not_in=["NO"]), "country_code", ["NO"])

    def test_city_not_in_keeps_rows_with_no_city(self) -> None:
        _assert_keeps_nulls(provide_access_log_in_filters(city_not_in=["Oslo"]), "city", ["Oslo"])

    def test_empty_new_exclude_lists_yield_no_filters(self) -> None:
        assert provide_access_log_in_filters(
            method_not_in=[], status_not_in=[], log_format_not_in=[], country_code_not_in=[], city_not_in=[]
        ) == []

    def test_new_exclude_params_use_camel_case_names(self) -> None:
        query_names = {
            name: parameter.annotation.__metadata__[0].name
            for name, parameter in inspect.signature(provide_access_log_in_filters, eval_str=True).parameters.items()
        }
        assert query_names["method_not_in"] == "methodNotIn"
        assert query_names["status_not_in"] == "statusNotIn"
        assert query_names["log_format_not_in"] == "logFormatNotIn"
        assert query_names["country_code_not_in"] == "countryCodeNotIn"
        assert query_names["city_not_in"] == "cityNotIn"

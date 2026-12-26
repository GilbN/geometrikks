"""Custom filter providers for the historical access-logs list endpoint.

Search / sort / pagination / IN-filtering are provided declaratively by
advanced-alchemy's ``create_service_dependencies`` (library-tested); these
tests cover the two project-specific providers appended alongside it.
"""
from __future__ import annotations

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


NULLABLE_FIELDS = [
    ("method", "method", ["GET", "POST"]),
    ("city", "city", ["Oslo"]),
    ("country_code", "country_code", ["NO", "SE"]),
    ("host", "host", ["a.example.com"]),
    ("server", "server", ["web1"]),
    ("log_format", "log_format", ["traefik-json"]),
    ("asn", "autonomous_system_number", [64496]),
]


class TestInFilters:
    @pytest.mark.parametrize("param, field, values", [*NULLABLE_FIELDS, ("status", "status_code", [101, 0])])
    def test_include(self, param, field, values) -> None:
        (included,) = provide_access_log_in_filters(**{f"{param}_in": values})
        assert isinstance(included, CollectionFilter)
        assert included.field_name == field
        assert included.values == values

    @pytest.mark.parametrize("param, field, values", NULLABLE_FIELDS)
    def test_exclude_keeps_nulls(self, param, field, values) -> None:
        # SQL NOT IN drops NULL rows, including logs parsed before server stamping.
        (group,) = provide_access_log_in_filters(**{f"{param}_not_in": values})
        assert isinstance(group, FilterGroup)
        assert group.logical_operator is or_
        excluded, is_null = group.filters
        assert isinstance(excluded, NotInCollectionFilter)
        assert excluded.field_name == field
        assert excluded.values == values
        assert isinstance(is_null, NullFilter)
        assert is_null.field_name == field

    def test_status_not_in_is_a_plain_not_in(self) -> None:
        (status,) = provide_access_log_in_filters(status_not_in=[101, 0])
        assert isinstance(status, NotInCollectionFilter)
        assert status.field_name == "status_code"
        assert status.values == [101, 0]

    @pytest.mark.parametrize("empty", [None, []])
    def test_absent_params_yield_no_filters(self, empty) -> None:
        names = [name for name, _, _ in NULLABLE_FIELDS] + ["ip_address", "status"]
        params = {f"{name}_{suffix}": empty for name in names for suffix in ("in", "not_in")}
        assert provide_access_log_in_filters(**params) == []

    def test_include_and_exclude_compose(self) -> None:
        result = provide_access_log_in_filters(
            ip_address_in=["192.0.2.1"], ip_address_not_in=["192.0.2.2"],
            host_in=["a.example.com"], host_not_in=["b.example.com"],
        )
        assert [type(f) for f in result] == [IpMatchFilter, IpMatchFilter, CollectionFilter, FilterGroup]

    @pytest.mark.parametrize(
        "include, exclude",
        [
            (["192.0.2.1", "2001:db8::1"], ["192.0.2.5", "192.0.2.6"]),
            (["198.51.100.0/24"], ["2001:db8::/64"]),
        ],
    )
    def test_ip_filters(self, include, exclude) -> None:
        result = provide_access_log_in_filters(ip_address_in=include, ip_address_not_in=exclude)
        assert [(f.values, f.exclude) for f in result if isinstance(f, IpMatchFilter)] == [
            (include, False), (exclude, True),
        ]

    def test_range_with_host_bits_raises_validation_error(self) -> None:
        with pytest.raises(DomainValidationError, match="not the start of a range") as raised:
            provide_access_log_in_filters(ip_address_in=["192.0.2.5/24"])
        assert raised.value.code == "invalid_network"

    @pytest.mark.parametrize("include, exclude", [(["not-an-ip"], None), (None, ["not-an-ip"])])
    def test_invalid_ip_raises_validation_error(self, include, exclude) -> None:
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            provide_access_log_in_filters(ip_address_in=include, ip_address_not_in=exclude)

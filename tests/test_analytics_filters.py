"""Analytics filter routing and SQL predicates."""
from __future__ import annotations

import pytest

from geometrikks.domain.analytics.controllers import _build_filters
from geometrikks.domain.analytics.repositories import AnalyticsFilters
from geometrikks.domain.exceptions import DomainValidationError


@pytest.mark.parametrize(
    "filters, needs_raw",
    [
        (AnalyticsFilters(country_codes=["NO"]), False),
        (AnalyticsFilters(country_codes_exclude=["SE"]), False),
        (AnalyticsFilters(cities=["Oslo"]), False),
        (AnalyticsFilters(cities_exclude=["Bergen"]), False),
        (AnalyticsFilters(ip_addresses=["192.0.2.1"]), False),
        (AnalyticsFilters(ip_exclude=["192.0.2.2"]), False),
        (AnalyticsFilters(asns=[64496]), True),
        (AnalyticsFilters(asns_exclude=[64497]), True),
        (AnalyticsFilters(hosts=["a.example.com"]), True),
        (AnalyticsFilters(hosts_exclude=["b.example.com"]), True),
    ],
    ids=[
        "country", "exclude-country", "city", "exclude-city", "ip", "exclude-ip",
        "asn", "exclude-asn", "host", "exclude-host",
    ],
)
def test_filter_routing(filters: AnalyticsFilters, needs_raw: bool) -> None:
    # The per-IP aggregates lack ASN and host columns.
    assert filters.is_active()
    assert filters.needs_raw_rows() is needs_raw


def test_build_filters() -> None:
    filters = _build_filters(
        ["NO"], ["Oslo"], ["192.0.2.1", "2001:db8::1"], ["192.0.2.2"],
        asn_in=[64496], asn_not_in=[64497], country_code_not_in=["SE"], city_not_in=["Bergen"],
        host_in=["b.example.com", "a.example.com", "b.example.com"],
        host_not_in=["d.example.com", "c.example.com", "d.example.com"],
    )
    assert filters == AnalyticsFilters(
        country_codes=["NO"], cities=["Oslo"], ip_addresses=["192.0.2.1", "2001:db8::1"], ip_exclude=["192.0.2.2"],
        asns=[64496], asns_exclude=[64497], country_codes_exclude=["SE"], cities_exclude=["Bergen"],
        hosts=["b.example.com", "a.example.com"], hosts_exclude=["d.example.com", "c.example.com"],
    )


@pytest.mark.parametrize("empty", [None, []])
def test_empty_filters(empty) -> None:
    filters = _build_filters(
        empty, empty, empty, empty, asn_in=empty, asn_not_in=empty, host_in=empty, host_not_in=empty,
        country_code_not_in=empty, city_not_in=empty,
    )
    assert filters == AnalyticsFilters()
    assert not filters.is_active()


@pytest.mark.parametrize("include, exclude", [(["not-an-ip"], None), (None, ["not-an-ip"])])
def test_invalid_ip(include, exclude) -> None:
    with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
        _build_filters(None, None, include, exclude)


class TestSqlConditions:
    def test_no_filters_yield_empty_clause(self) -> None:
        clause, params = AnalyticsFilters().sql_conditions()
        assert clause == ""
        assert params == {}

    def test_exclude_only_emits_negated_any(self) -> None:
        clause, params = AnalyticsFilters(ip_exclude=["10.0.0.1"]).sql_conditions()
        assert "NOT (ip_address = ANY(CAST(:filter_ips_exclude AS inet[])))" in clause
        assert params == {"filter_ips_exclude": ["10.0.0.1", "::ffff:10.0.0.1"]}

    def test_all_dimensions_emit_all_clauses(self) -> None:
        clause, params = AnalyticsFilters(
            country_codes=["NO"],
            cities=["Oslo"],
            ip_addresses=["10.0.0.1"],
            ip_exclude=["10.0.0.2"],
        ).sql_conditions()
        assert clause.count("AND") == 4
        assert set(params) == {
            "filter_countries",
            "filter_cities",
            "filter_ips",
            "filter_ips_exclude",
        }


class TestAsnFilters:
    def test_asn_include_emits_bigint_any(self) -> None:
        clause, params = AnalyticsFilters(asns=[13335, 15169]).sql_conditions()
        assert clause == "AND autonomous_system_number = ANY(CAST(:filter_asns AS bigint[]))"
        assert params == {"filter_asns": [13335, 15169]}

    def test_asn_exclude_keeps_rows_without_asn(self) -> None:
        clause, params = AnalyticsFilters(asns_exclude=[13335]).sql_conditions()
        assert clause == (
            "AND (autonomous_system_number IS NULL "
            "OR NOT (autonomous_system_number = ANY(CAST(:filter_asns_exclude AS bigint[]))))"
        )
        assert params == {"filter_asns_exclude": [13335]}


class TestHostFilters:
    def test_host_filter_emits_any_clause(self) -> None:
        clause, params = AnalyticsFilters(hosts=["a.example"]).sql_conditions()
        assert clause == "AND host = ANY(:filter_hosts)"
        assert params == {"filter_hosts": ["a.example"]}

    def test_host_exclude_keeps_rows_without_host(self) -> None:
        clause, params = AnalyticsFilters(hosts_exclude=["a.example"]).sql_conditions()
        assert clause == "AND (host IS NULL OR NOT (host = ANY(:filter_hosts_exclude)))"
        assert params == {"filter_hosts_exclude": ["a.example"]}

    @pytest.mark.parametrize(
        "filters",
        [
            AnalyticsFilters(hosts=["a.example"]),
            AnalyticsFilters(hosts_exclude=["a.example"]),
            AnalyticsFilters(hosts=["a.example"], hosts_exclude=["b.example"]),
        ],
        ids=["include", "exclude", "both"],
    )
    def test_only_hosts_is_true_for_host_filters_alone(self, filters: AnalyticsFilters) -> None:
        assert filters.only_hosts() is True

    def test_only_hosts_is_false_without_filters(self) -> None:
        assert AnalyticsFilters().only_hosts() is False

    @pytest.mark.parametrize(
        "other_filter",
        [
            {"country_codes": ["NO"]},
            {"cities": ["Oslo"]},
            {"ip_addresses": ["10.0.0.1"]},
            {"ip_exclude": ["10.0.0.1"]},
            {"asns": [1]},
            {"asns_exclude": [1]},
        ],
        ids=["country", "city", "ip", "ip-exclude", "asn", "asn-exclude"],
    )
    def test_only_hosts_is_false_with_another_filter(self, other_filter: dict) -> None:
        assert AnalyticsFilters(hosts=["a.example"], **other_filter).only_hosts() is False

    def test_merges_hosts_for_two_different_hosts(self) -> None:
        assert AnalyticsFilters(hosts=["a", "b"]).merges_hosts() is True

    @pytest.mark.parametrize(
        "filters",
        [
            AnalyticsFilters(hosts=["a"]),
            AnalyticsFilters(hosts=["a", "a"]),
            AnalyticsFilters(),
            AnalyticsFilters(hosts_exclude=["a", "b"]),
        ],
        ids=["one", "repeated", "none", "exclude"],
    )
    def test_merges_hosts_is_false_otherwise(self, filters: AnalyticsFilters) -> None:
        assert filters.merges_hosts() is False


class TestLocationExcludes:
    def test_excludes_keep_rows_without_a_value(self) -> None:
        sql, params = AnalyticsFilters(
            country_codes_exclude=["NO"], cities_exclude=["Oslo"]
        ).sql_conditions()
        assert "(country_code IS NULL OR NOT (country_code = ANY(:filter_countries_exclude)))" in sql
        assert "(city IS NULL OR NOT (city = ANY(:filter_cities_exclude)))" in sql
        assert params == {"filter_countries_exclude": ["NO"], "filter_cities_exclude": ["Oslo"]}

    def test_only_hosts_is_false_with_a_country_exclude(self) -> None:
        assert not AnalyticsFilters(hosts=["a.example"], country_codes_exclude=["NO"]).only_hosts()

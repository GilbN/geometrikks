"""Unit tests for the analytics dimension-filter SQL builder.

These are pure string/param assertions - no database. The filters decide
whether a query can use the continuous aggregates or must scan raw
access_logs, so their is_active() gate is load-bearing.
"""
from __future__ import annotations

import pytest

from geometrikks.domain.analytics.controllers import _build_filters
from geometrikks.domain.analytics.repositories import AnalyticsFilters
from geometrikks.domain.exceptions import DomainValidationError


class TestIsActive:
    def test_empty_filters_are_inactive(self) -> None:
        assert AnalyticsFilters().is_active() is False

    def test_exclude_only_is_active(self) -> None:
        # Must force the raw path: the CAGGs cannot be sliced by IP.
        assert AnalyticsFilters(ip_exclude=["10.0.0.1"]).is_active() is True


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


class TestBuildFilters:
    def test_passes_exclude_through(self) -> None:
        filters = _build_filters(None, None, None, ["10.0.0.1"])
        assert filters.ip_exclude == ["10.0.0.1"]

    def test_empty_exclude_becomes_none(self) -> None:
        assert _build_filters(None, None, None, []).ip_exclude is None

    def test_invalid_excluded_ip_raises(self) -> None:
        with pytest.raises(DomainValidationError, match="Enter an IP address or CIDR network"):
            _build_filters(None, None, None, ["not-an-ip"])


class TestAsnFilters:
    def test_asn_include_is_active(self) -> None:
        assert AnalyticsFilters(asns=[13335]).is_active() is True

    def test_asn_exclude_only_is_active(self) -> None:
        assert AnalyticsFilters(asns_exclude=[13335]).is_active() is True

    def test_only_asn_filters_need_raw_rows(self) -> None:
        # log_ip_*_stats carries IP, country and city but no ASN or host, so
        # only an ASN or host filter forces the per-IP lists off the aggregates.
        assert AnalyticsFilters(country_codes=["NO"], ip_exclude=["10.0.0.1"]).needs_raw_rows() is False
        assert AnalyticsFilters(asns=[13335]).needs_raw_rows() is True
        assert AnalyticsFilters(asns_exclude=[13335]).needs_raw_rows() is True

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

    def test_build_filters_passes_asns_through(self) -> None:
        filters = _build_filters(None, None, None, None, asn_in=[13335], asn_not_in=[15169])
        assert filters.asns == [13335]
        assert filters.asns_exclude == [15169]

    def test_build_filters_empty_asn_lists_become_none(self) -> None:
        filters = _build_filters(None, None, None, None, asn_in=[], asn_not_in=[])
        assert filters.asns is None
        assert filters.asns_exclude is None


class TestHostFilters:
    def test_host_filter_is_active_and_needs_raw_rows(self) -> None:
        filters = AnalyticsFilters(hosts=["a.example"])
        assert filters.is_active() is True
        assert filters.needs_raw_rows() is True

    def test_host_filter_emits_any_clause(self) -> None:
        clause, params = AnalyticsFilters(hosts=["a.example"]).sql_conditions()
        assert clause == "AND host = ANY(:filter_hosts)"
        assert params == {"filter_hosts": ["a.example"]}

    def test_build_filters_passes_hosts(self) -> None:
        assert _build_filters(None, None, None, host_in=["a.example"]).hosts == ["a.example"]
        assert _build_filters(None, None, None, host_in=[]).hosts is None

    def test_build_filters_dedupes_hosts_in_order(self) -> None:
        filters = _build_filters(None, None, None, host_in=["b.example", "a.example", "b.example"])
        assert filters.hosts == ["b.example", "a.example"]

    def test_host_exclude_is_active_and_needs_raw_rows(self) -> None:
        filters = AnalyticsFilters(hosts_exclude=["a.example"])
        assert filters.is_active() is True
        assert filters.needs_raw_rows() is True

    def test_host_exclude_keeps_rows_without_host(self) -> None:
        clause, params = AnalyticsFilters(hosts_exclude=["a.example"]).sql_conditions()
        assert clause == "AND (host IS NULL OR NOT (host = ANY(:filter_hosts_exclude)))"
        assert params == {"filter_hosts_exclude": ["a.example"]}

    def test_build_filters_passes_and_dedupes_host_exclude(self) -> None:
        filters = _build_filters(None, None, None, host_not_in=["b.example", "a.example", "b.example"])
        assert filters.hosts_exclude == ["b.example", "a.example"]
        assert _build_filters(None, None, None, host_not_in=[]).hosts_exclude is None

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
    def test_exclude_only_is_active_and_stays_off_raw_rows(self) -> None:
        filters = AnalyticsFilters(country_codes_exclude=["NO"], cities_exclude=["Oslo"])
        assert filters.is_active()
        assert not filters.needs_raw_rows()

    def test_excludes_keep_rows_without_a_value(self) -> None:
        sql, params = AnalyticsFilters(
            country_codes_exclude=["NO"], cities_exclude=["Oslo"]
        ).sql_conditions()
        assert "(country_code IS NULL OR NOT (country_code = ANY(:filter_countries_exclude)))" in sql
        assert "(city IS NULL OR NOT (city = ANY(:filter_cities_exclude)))" in sql
        assert params == {"filter_countries_exclude": ["NO"], "filter_cities_exclude": ["Oslo"]}

    def test_only_hosts_is_false_with_a_country_exclude(self) -> None:
        assert not AnalyticsFilters(hosts=["a.example"], country_codes_exclude=["NO"]).only_hosts()

    def test_build_filters_passes_excludes_and_empties_become_none(self) -> None:
        filters = _build_filters(None, None, None, country_code_not_in=["NO"], city_not_in=[])
        assert filters.country_codes_exclude == ["NO"]
        assert filters.cities_exclude is None

    def test_empty_excludes_are_not_active(self) -> None:
        assert not _build_filters(None, None, None, country_code_not_in=[], city_not_in=[]).is_active()

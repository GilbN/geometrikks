"""IP match and muted-network filters on a column other than ``access_logs.ip_address``."""
from __future__ import annotations

from ipaddress import ip_network

import pytest
from advanced_alchemy.filters import FilterTypes, StatementFilter
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from geometrikks.domain.error_logs.models import ErrorLog
from geometrikks.domain.geo.models import GeoEvent
from geometrikks.domain.logs.models import AccessLog
from geometrikks.domain.muted_ips.filters import MutedNetworksFilter
from geometrikks.lib.ip_filters import ip_match_filter

MUTED = [ip_network("198.51.100.0/24")]


def _compile(statement_filter: FilterTypes | StatementFilter, model: type[ErrorLog | AccessLog | GeoEvent]) -> str:
    assert isinstance(statement_filter, StatementFilter)
    statement = statement_filter.append_to_statement(select(model.id).where(model.id > 0), model)
    return str(statement.compile(dialect=postgresql.dialect()))


def test_ip_include_on_client_ip() -> None:
    sql = _compile(ip_match_filter(["192.0.2.0/24"], column="client_ip"), ErrorLog)
    assert "error_logs.client_ip >= " in sql and "error_logs.client_ip <= " in sql
    assert "IS NULL" not in sql


def test_ip_exclude_keeps_null_clients() -> None:
    sql = _compile(ip_match_filter(["192.0.2.0/24"], exclude=True, column="client_ip"), ErrorLog)
    assert "error_logs.client_ip IS NULL OR NOT (" in sql


def test_muted_filter_keeps_null_clients() -> None:
    sql = _compile(MutedNetworksFilter(MUTED, column="client_ip"), ErrorLog)
    assert "error_logs.client_ip IS NULL OR NOT (error_logs.client_ip <<= ANY (" in sql


def test_access_log_sql_unchanged() -> None:
    include = _compile(ip_match_filter(["192.0.2.0/24"]), AccessLog)
    exclude = _compile(ip_match_filter(["192.0.2.0/24"], exclude=True), AccessLog)
    muted = _compile(MutedNetworksFilter(MUTED), AccessLog)
    assert "access_logs.ip_address >= " in include
    assert "AND NOT (access_logs.ip_address >= " in exclude
    assert "AND NOT (access_logs.ip_address <<= ANY (" in muted
    assert all("IS NULL" not in sql for sql in (include, exclude, muted))


def test_geo_event_sql_unchanged() -> None:
    exclude = _compile(ip_match_filter(["192.0.2.0/24"], exclude=True), GeoEvent)
    muted = _compile(MutedNetworksFilter(MUTED), GeoEvent)
    assert "AND NOT (geo_events.ip_address >= " in exclude
    assert "AND NOT (geo_events.ip_address <<= ANY (" in muted
    assert all("IS NULL" not in sql for sql in (exclude, muted))


def test_exact_address_exclusion_keeps_null_clients() -> None:
    sql = _compile(ip_match_filter(["192.0.2.7"], exclude=True, column="client_ip"), ErrorLog)
    assert "AND (error_logs.client_ip IS NULL OR (error_logs.client_ip NOT IN (" in sql


def test_null_arm_stays_grouped_beside_other_filters() -> None:
    sql = _compile(MutedNetworksFilter(MUTED, column="client_ip"), ErrorLog)
    assert "error_logs.id > %(id_1)s AND (error_logs.client_ip IS NULL OR NOT (" in sql


@pytest.mark.parametrize("column", ["missing", "metadata"])
def test_unknown_column_is_rejected(column: str) -> None:
    with pytest.raises(ValueError, match="no mapped column"):
        _compile(ip_match_filter(["192.0.2.7"], column=column), ErrorLog)


def test_client_ip_match_includes_the_mapped_twin() -> None:
    statement_filter = ip_match_filter(["192.0.2.7"], column="client_ip")
    assert isinstance(statement_filter, StatementFilter)
    statement = statement_filter.append_to_statement(select(ErrorLog.id), ErrorLog)
    bound = statement.compile(dialect=postgresql.dialect()).params
    addresses = {str(address) for param in bound.values() for address in (param if isinstance(param, list) else [param])}
    assert {"192.0.2.7", "::ffff:192.0.2.7"} <= addresses

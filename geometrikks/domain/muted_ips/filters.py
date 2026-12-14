"""Statement filter that hides muted networks from a repository list query."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network

from advanced_alchemy.filters import ModelT, StatementFilter, StatementTypeT
from sqlalchemy import Select, any_, bindparam
from sqlalchemy.dialects import postgresql

from geometrikks.lib.ip_filters import exclude_match, model_column


def muted_ip_sql(networks: Sequence[IPv4Network | IPv6Network] | None) -> tuple[str, dict]:
    """Keep malformed lines without a client IP. NOT alone would discard NULL addresses."""
    if not networks:
        return "", {}
    return "AND (ip_address <<= ANY(CAST(:muted_networks AS cidr[]))) IS NOT TRUE", {"muted_networks": list(networks)}


@dataclass
class MutedNetworksFilter(StatementFilter):
    """``NOT (column <<= ANY(networks))``; a NULL address on a nullable column is never muted."""

    networks: Sequence[IPv4Network | IPv6Network]
    column: str = "ip_address"

    def append_to_statement(self, statement: StatementTypeT, model: type[ModelT]) -> StatementTypeT:
        if not isinstance(statement, Select):
            return statement
        networks = bindparam(
            "muted_networks", value=list(self.networks), type_=postgresql.ARRAY(postgresql.CIDR), unique=True
        )
        column = model_column(model, self.column)
        return statement.where(exclude_match(column, column.op("<<=")(any_(networks))))  # type: ignore[return-value]


@dataclass
class MutedIpsIncludeFilter(StatementFilter):
    """``column = ANY(ips::inet[])`` for Bloom-filtered positive scans of single muted hosts."""

    ips: Sequence[str]
    column: str = "ip_address"

    def append_to_statement(self, statement: StatementTypeT, model: type[ModelT]) -> StatementTypeT:
        if not isinstance(statement, Select):
            return statement
        ips = bindparam(
            "muted_ips", value=list(self.ips), type_=postgresql.ARRAY(postgresql.INET), unique=True
        )
        column = model_column(model, self.column)
        return statement.where(column == any_(ips))  # type: ignore[return-value]

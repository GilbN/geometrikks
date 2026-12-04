"""Statement filter that hides muted networks from a repository list query."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network
from typing import Any, cast

from advanced_alchemy.filters import ModelT, StatementFilter, StatementTypeT
from sqlalchemy import Select, any_, bindparam
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import InstrumentedAttribute

from geometrikks.lib.ip_filters import exclude_match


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
        column = cast("InstrumentedAttribute[Any]", getattr(model, self.column))
        return statement.where(exclude_match(column, column.op("<<=")(any_(networks))))  # type: ignore[return-value]

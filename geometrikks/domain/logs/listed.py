"""Access log requests from IPs on an enabled local list."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import cast

from advanced_alchemy.filters import ModelT, StatementFilter, StatementTypeT
from sqlalchemy import Select, false, literal_column, or_, select

from geometrikks.domain.abuseipdb.blacklist import blacklist_match_sql
from geometrikks.domain.drop.snapshot import drop_network_match_sql
from geometrikks.domain.logs.models import AccessLog
from geometrikks.lib.ip_filters import client_ip_sql
from geometrikks.lib.time_ranges import LogTimeWindow


@dataclass
class ListedFilter(StatementFilter):
    """Keep requests from a client on either local IP list."""

    window: LogTimeWindow
    drop: bool
    blacklist: bool
    # The blacklist must not expire between the count and a page read from the far end.
    now: datetime = field(default_factory=lambda: datetime.now(UTC))

    def append_to_statement(self, statement: StatementTypeT, model: type[ModelT]) -> StatementTypeT:
        if not isinstance(statement, Select):
            return statement
        if not self.drop and not self.blacklist:
            return cast(StatementTypeT, statement.where(false()))

        # Probe DROP once per client. With separate IN subqueries joined by OR,
        # Timescale reruns the distinct scan in every chunk of the count query.
        addresses = select(AccessLog.ip_address).distinct()
        for bound in self.window.filters:
            addresses = bound.append_to_statement(addresses, AccessLog)
        clients = addresses.subquery("clients")
        ip = literal_column(client_ip_sql("clients.ip_address"))
        matches = []
        if self.drop:
            matches.append(drop_network_match_sql(ip))
        if self.blacklist:
            matches.append(blacklist_match_sql(ip, now=self.now))

        listed = select(clients.c.ip_address).where(or_(*matches))
        return cast(StatementTypeT, statement.where(AccessLog.ip_address.in_(listed)))

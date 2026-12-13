"""Proxy error log lines and the problems they group into."""

from datetime import datetime

from advanced_alchemy import base
from advanced_alchemy.types import DateTimeUTC
from sqlalchemy import BigInteger, Index, SmallInteger, String, Text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Mapped, mapped_column


class ErrorLog(base.BigIntBase):
    """One proxy error log line. A TimescaleDB hypertable on ``timestamp``.

    ``id`` is the sole primary key here so the migration creates the BIGSERIAL
    sequence; ``setup_timescaledb`` swaps it for the composite (id, timestamp)
    key. Declaring ``timestamp`` as a key column here autogenerates a plain
    BIGINT ``id`` with no sequence, and the first insert fails.
    """

    __tablename__ = "error_logs"

    timestamp: Mapped[datetime] = mapped_column(DateTimeUTC(timezone=True), nullable=False)
    level: Mapped[str] = mapped_column(String(16), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    problem_key: Mapped[str] = mapped_column(String(32), nullable=False)
    rules_version: Mapped[int] = mapped_column(SmallInteger, nullable=False)

    client_ip: Mapped[str | None] = mapped_column(postgresql.INET, nullable=True)
    country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    country_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    autonomous_system_number: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    autonomous_system_organization: Mapped[str | None] = mapped_column(String(255), nullable=True)

    method: Mapped[str | None] = mapped_column(String(32), nullable=True)
    url: Mapped[str | None] = mapped_column(Text, nullable=True)
    http_version: Mapped[str | None] = mapped_column(String(10), nullable=True)
    host: Mapped[str | None] = mapped_column(String(255), nullable=True)
    server_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    upstream: Mapped[str | None] = mapped_column(String(255), nullable=True)
    referrer: Mapped[str | None] = mapped_column(Text, nullable=True)
    context: Mapped[str | None] = mapped_column(String(64), nullable=True)

    connection: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    pid: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    tid: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    server: Mapped[str | None] = mapped_column(String(255), nullable=True)
    log_format: Mapped[str] = mapped_column(String(32), nullable=False)
    source_timezone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    raw_line: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = (
        Index("ix_error_logs_problem_key_ts", "problem_key", "timestamp"),
        Index("ix_error_logs_client_ip_ts", "client_ip", "timestamp"),
        Index("ix_error_logs_host_ts", "host", "timestamp"),
        Index("ix_error_logs_server_ts", "server", "timestamp"),
    )


class ErrorProblem(base.DefaultBase):
    """One masked error signature. A plain table that retention never prunes."""

    __tablename__ = "error_problems"

    key: Mapped[str] = mapped_column(String(32), primary_key=True)
    log_format: Mapped[str] = mapped_column(String(32), nullable=False)
    level: Mapped[str] = mapped_column(String(16), nullable=False)
    signature: Mapped[str] = mapped_column(Text, nullable=False)
    rules_version: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    first_seen: Mapped[datetime] = mapped_column(DateTimeUTC(timezone=True), nullable=False)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTimeUTC(timezone=True))
    quiet_since: Mapped[datetime | None] = mapped_column(DateTimeUTC(timezone=True))
    returned_at: Mapped[datetime | None] = mapped_column(DateTimeUTC(timezone=True))
    ack_revision: Mapped[int] = mapped_column(BigInteger, server_default="0")

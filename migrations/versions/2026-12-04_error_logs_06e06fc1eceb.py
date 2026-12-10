"""add error_logs and error_problems

Revision ID: 06e06fc1eceb
Revises: c3f9a2d17e58
Create Date: 2026-12-04 10:18:12.113846

Proxy error log lines and the masked problems they group into. setup_timescaledb
turns error_logs into a hypertable and swaps its key for (id, timestamp).
"""

import sqlalchemy as sa
from advanced_alchemy.types import DateTimeUTC
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "06e06fc1eceb"
down_revision = "c3f9a2d17e58"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "error_logs",
        sa.Column("id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"), nullable=False),
        sa.Column("timestamp", DateTimeUTC(timezone=True), nullable=False),
        sa.Column("level", sa.String(length=16), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("problem_key", sa.String(length=32), nullable=False),
        sa.Column("rules_version", sa.SmallInteger(), nullable=False),
        sa.Column("client_ip", postgresql.INET(), nullable=True),
        sa.Column("country_code", sa.String(length=2), nullable=True),
        sa.Column("country_name", sa.String(length=100), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("autonomous_system_number", sa.BigInteger(), nullable=True),
        sa.Column("autonomous_system_organization", sa.String(length=255), nullable=True),
        sa.Column("method", sa.String(length=32), nullable=True),
        sa.Column("url", sa.Text(), nullable=True),
        sa.Column("http_version", sa.String(length=10), nullable=True),
        sa.Column("host", sa.String(length=255), nullable=True),
        sa.Column("server_name", sa.String(length=255), nullable=True),
        sa.Column("upstream", sa.String(length=255), nullable=True),
        sa.Column("referrer", sa.Text(), nullable=True),
        sa.Column("context", sa.String(length=64), nullable=True),
        sa.Column("connection", sa.BigInteger(), nullable=True),
        sa.Column("pid", sa.BigInteger(), nullable=False),
        sa.Column("tid", sa.BigInteger(), nullable=False),
        sa.Column("server", sa.String(length=255), nullable=True),
        sa.Column("log_format", sa.String(length=32), nullable=False),
        sa.Column("source_timezone", sa.String(length=64), nullable=False),
        sa.Column("raw_line", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_error_logs")),
    )
    op.create_index("ix_error_logs_problem_key_ts", "error_logs", ["problem_key", "timestamp"])
    op.create_index("ix_error_logs_client_ip_ts", "error_logs", ["client_ip", "timestamp"])
    op.create_index("ix_error_logs_host_ts", "error_logs", ["host", "timestamp"])
    op.create_index("ix_error_logs_server_ts", "error_logs", ["server", "timestamp"])

    op.create_table(
        "error_problems",
        sa.Column("key", sa.String(length=32), nullable=False),
        sa.Column("log_format", sa.String(length=32), nullable=False),
        sa.Column("level", sa.String(length=16), nullable=False),
        sa.Column("signature", sa.Text(), nullable=False),
        sa.Column("rules_version", sa.SmallInteger(), nullable=False),
        sa.Column("first_seen", DateTimeUTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_error_problems")),
    )


def downgrade() -> None:
    # Error-log facet CAGGs (created by server/timescale.py) depend on error_logs.
    op.execute("DROP MATERIALIZED VIEW IF EXISTS error_log_facets_daily_stats CASCADE")
    op.execute("DROP MATERIALIZED VIEW IF EXISTS error_log_client_facets_daily_stats CASCADE")
    op.drop_table("error_problems")
    op.drop_table("error_logs")

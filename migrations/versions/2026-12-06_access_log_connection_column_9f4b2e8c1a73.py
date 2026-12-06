"""add connection column to access_logs

Revision ID: 9f4b2e8c1a73
Revises: 06e06fc1eceb
Create Date: 2026-12-06 02:45:00.000000

Stores nginx's $connection serial number on access_logs so error log matching
can pair lines from the same connection, with a partial index covering only
rows that carry a connection number.
"""

from __future__ import annotations

import warnings

import sqlalchemy as sa
from alembic import op
from sqlalchemy.engine import Connection

revision = "9f4b2e8c1a73"
down_revision = "06e06fc1eceb"
branch_labels = None
depends_on = None

INDEX_NAME = "ix_access_logs_server_connection_ts"


def upgrade() -> None:
    """Add access_logs.connection and its partial index, tolerating a rerun."""
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=UserWarning)
        with op.get_context().autocommit_block():
            op.execute("ALTER TABLE access_logs ADD COLUMN IF NOT EXISTS connection BIGINT")
            bind = op.get_bind()
            _drop_invalid_index(bind)
            with_clause = " WITH (timescaledb.transaction_per_chunk)" if _is_hypertable(bind) else ""
            op.execute(
                f"CREATE INDEX IF NOT EXISTS {INDEX_NAME} "
                f"ON access_logs (server, connection, timestamp){with_clause} "
                "WHERE connection IS NOT NULL"
            )


def downgrade() -> None:
    """Drop the partial index and access_logs.connection."""
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=UserWarning)
        with op.get_context().autocommit_block():
            op.execute(f"DROP INDEX IF EXISTS {INDEX_NAME}")
            op.execute("ALTER TABLE access_logs DROP COLUMN IF EXISTS connection")


def _is_hypertable(bind: Connection) -> bool:
    has_timescale = bind.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb')")
    ).scalar()
    if not has_timescale:
        return False
    return bool(
        bind.execute(
            sa.text(
                "SELECT EXISTS ("
                "SELECT 1 FROM timescaledb_information.hypertables "
                "WHERE hypertable_schema = current_schema() AND hypertable_name = 'access_logs'"
                ")"
            )
        ).scalar()
    )


def _drop_invalid_index(bind: Connection) -> None:
    """Remove an invalid index left behind by an interrupted build before recreating it."""
    is_invalid = bind.execute(
        sa.text(
            "SELECT EXISTS ("
            "SELECT 1 FROM pg_index i "
            "JOIN pg_class c ON c.oid = i.indexrelid "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = current_schema() AND c.relname = :index_name AND NOT i.indisvalid"
            ")"
        ),
        {"index_name": INDEX_NAME},
    ).scalar()
    if is_invalid:
        op.execute(f"DROP INDEX IF EXISTS {INDEX_NAME}")

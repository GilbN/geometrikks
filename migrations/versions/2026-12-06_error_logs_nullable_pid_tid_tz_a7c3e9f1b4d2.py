"""make error_logs pid, tid and source_timezone nullable

Revision ID: a7c3e9f1b4d2
Revises: 9f4b2e8c1a73
Create Date: 2026-12-06 22:20:00.000000

Caddy and Traefik JSON error logs carry explicit UTC/offset timestamps and do
not log OS worker PIDs or TIDs, so those three columns are null for JSON
formats.
"""

from __future__ import annotations

import warnings

import sqlalchemy as sa
from alembic import op
from sqlalchemy.engine import Connection

revision = "a7c3e9f1b4d2"
down_revision = "9f4b2e8c1a73"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Drop NOT NULL on pid, tid and source_timezone (metadata-only on compressed chunks)."""
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=UserWarning)
        with op.get_context().autocommit_block():
            op.execute("ALTER TABLE error_logs ALTER COLUMN pid DROP NOT NULL")
            op.execute("ALTER TABLE error_logs ALTER COLUMN tid DROP NOT NULL")
            op.execute("ALTER TABLE error_logs ALTER COLUMN source_timezone DROP NOT NULL")


def downgrade() -> None:
    """Decompress compressed chunks, backfill NULLs, then restore NOT NULL."""
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=UserWarning)
        with op.get_context().autocommit_block():
            bind = op.get_bind()
            if _is_hypertable(bind):
                op.execute(
                    "SELECT decompress_chunk(format('%I.%I', chunk_schema, chunk_name)::regclass, true) "
                    "FROM timescaledb_information.chunks "
                    "WHERE hypertable_schema = current_schema() "
                    "AND hypertable_name = 'error_logs' "
                    "AND is_compressed"
                )
            op.execute(
                "UPDATE error_logs SET "
                "pid = COALESCE(pid, 0), "
                "tid = COALESCE(tid, 0), "
                "source_timezone = COALESCE(source_timezone, 'UTC') "
                "WHERE pid IS NULL OR tid IS NULL OR source_timezone IS NULL"
            )
            op.execute("ALTER TABLE error_logs ALTER COLUMN pid SET NOT NULL")
            op.execute("ALTER TABLE error_logs ALTER COLUMN tid SET NOT NULL")
            op.execute("ALTER TABLE error_logs ALTER COLUMN source_timezone SET NOT NULL")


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
                "WHERE hypertable_schema = current_schema() AND hypertable_name = 'error_logs'"
                ")"
            )
        ).scalar()
    )

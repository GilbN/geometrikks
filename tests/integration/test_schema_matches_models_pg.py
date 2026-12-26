"""Compare the migrated database at head with the current models."""

import pytest
from advanced_alchemy.base import metadata_registry
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import inspect

import geometrikks.domain.abuseipdb.models
import geometrikks.domain.auth.models
import geometrikks.domain.drop.models
import geometrikks.domain.error_logs.models
import geometrikks.domain.geo.models
import geometrikks.domain.host_icons.models
import geometrikks.domain.imports.models
import geometrikks.domain.instances.models
import geometrikks.domain.logs.models
import geometrikks.domain.muted_ips.models  # noqa: F401


def _include_object(schema_object, name, type_, reflected, compare_to) -> bool:
    if type_ == "table":
        return name in metadata_registry.get().tables
    if type_ == "index":
        # TimescaleDB creates the time indexes. The session migration uses a
        # UNIQUE constraint for the index that StoreModelMixin declares.
        return name not in {
            "access_log_debug_created_at_idx", "access_logs_timestamp_idx", "error_logs_timestamp_idx",
            "ix_auth_sessions_key_namespace_unique",
        }
    return True


@pytest.mark.anyio
async def test_migrated_schema_matches_models(pg_engine):
    async with pg_engine.connect() as connection:
        # Alembic skips primary keys and partial index predicates.
        primary_key = await connection.run_sync(lambda conn: inspect(conn).get_pk_constraint("api_keys"))
        assert primary_key["constrained_columns"] == ["id"]
        indexes = await connection.run_sync(lambda conn: inspect(conn).get_indexes("api_keys"))
        assert {"ix_api_keys_key_hash", "ix_api_keys_lower_name"} <= {
            index["name"] for index in indexes
            if index["unique"] and "postgresql_where" not in index.get("dialect_options", {})
        }
        diffs = await connection.run_sync(
            lambda conn: compare_metadata(
                MigrationContext.configure(conn, opts={"compare_type": True, "include_object": _include_object}),
                metadata_registry.get(),
            )
        )
    assert diffs == []

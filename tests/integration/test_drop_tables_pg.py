"""DROP list tables: created by the migrations, GiST-indexed and constrained."""
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

pytestmark = pytest.mark.anyio


async def test_tables_and_gist_index_exist(pg_engine):
    async with pg_engine.connect() as connection:
        table_names = (
            await connection.execute(
                text(
                    "SELECT table_name FROM information_schema.tables "
                    "WHERE table_name IN ('drop_networks', 'drop_asns', 'drop_list_state')"
                )
            )
        ).scalars().all()
        index_definition = (
            await connection.execute(
                text("SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_drop_networks_cidr_gist'")
            )
        ).scalar_one()
    assert set(table_names) == {"drop_networks", "drop_asns", "drop_list_state"}
    assert "USING gist" in index_definition
    assert "inet_ops" in index_definition


async def test_list_state_rejects_an_unknown_feed(pg_engine, clean_tables):
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(text("INSERT INTO drop_list_state (feed) VALUES ('v5')"))

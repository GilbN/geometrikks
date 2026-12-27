"""Record the GeoIP accuracy radius for each event."""

from alembic import op

revision = "25e5ac91b70d"
down_revision = "b273591de846"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TABLE geo_events ADD COLUMN IF NOT EXISTS accuracy_radius_km INTEGER")


def downgrade() -> None:
    # These views depend on the column. Startup can rebuild only the buckets with retained events.
    with op.get_context().autocommit_block():
        op.execute("DROP MATERIALIZED VIEW IF EXISTS ip_location_hourly_stats")
        op.execute("DROP MATERIALIZED VIEW IF EXISTS ip_location_daily_stats")
        op.execute("ALTER TABLE geo_events DROP COLUMN IF EXISTS accuracy_radius_km")

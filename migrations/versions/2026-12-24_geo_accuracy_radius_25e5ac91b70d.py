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
    # Dropping this column would discard per-IP history after the raw events expire.
    # Older versions can insert events without the nullable column.
    pass

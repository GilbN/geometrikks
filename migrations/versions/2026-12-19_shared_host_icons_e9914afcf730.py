"""Store shared host icon assignments."""

import sqlalchemy as sa
from alembic import op

revision = "e9914afcf730"
down_revision = "d8be9cc1651a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "host_icons",
        sa.Column("host", sa.String(255), primary_key=True),
        sa.Column("revision", sa.Uuid(), nullable=False, unique=True),
        sa.Column("slug", sa.String(100)),
        sa.Column("image", sa.LargeBinary()),
        sa.CheckConstraint("slug IS NULL OR image IS NULL", name="one_source"),
    )


def downgrade() -> None:
    op.drop_table("host_icons")

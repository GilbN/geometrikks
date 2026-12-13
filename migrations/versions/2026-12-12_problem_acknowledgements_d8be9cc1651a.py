"""Track acknowledgements on error signatures."""

import sqlalchemy as sa
from alembic import op

revision = "d8be9cc1651a"
down_revision = "a7c3e9f1b4d2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for name in ("acknowledged_at", "quiet_since", "returned_at"):
        op.add_column("error_problems", sa.Column(name, sa.DateTime(timezone=True), nullable=True))
    op.add_column("error_problems", sa.Column("ack_revision", sa.BigInteger(), server_default="0", nullable=False))


def downgrade() -> None:
    for name in ("ack_revision", "returned_at", "quiet_since", "acknowledged_at"):
        op.drop_column("error_problems", name)

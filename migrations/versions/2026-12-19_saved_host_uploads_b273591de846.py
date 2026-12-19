"""Keep uploaded icons independently of host assignments."""

import sqlalchemy as sa
from alembic import op

revision = "b273591de846"
down_revision = "e9914afcf730"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "host_icon_uploads",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("image", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.add_column("host_icons", sa.Column("upload_id", sa.Uuid()))
    op.execute("UPDATE host_icons SET upload_id = gen_random_uuid() WHERE image IS NOT NULL")
    op.execute("""
        INSERT INTO host_icon_uploads (id, filename, image)
        SELECT upload_id, left(translate(host, '/\\', '__'), 251) || '.png', image
        FROM host_icons WHERE upload_id IS NOT NULL
    """)
    op.drop_constraint(op.f("ck_host_icons_one_source"), "host_icons", type_="check")
    op.drop_column("host_icons", "image")
    op.create_index(None, "host_icons", ["upload_id"])
    op.create_foreign_key(None, "host_icons", "host_icon_uploads", ["upload_id"], ["id"])
    op.create_check_constraint("one_source", "host_icons", "slug IS NULL OR upload_id IS NULL")


def downgrade() -> None:
    op.add_column("host_icons", sa.Column("image", sa.LargeBinary()))
    op.execute("""
        UPDATE host_icons SET image = uploads.image
        FROM host_icon_uploads uploads WHERE host_icons.upload_id = uploads.id
    """)
    op.drop_column("host_icons", "upload_id")
    op.create_check_constraint("one_source", "host_icons", "slug IS NULL OR image IS NULL")
    op.drop_table("host_icon_uploads")

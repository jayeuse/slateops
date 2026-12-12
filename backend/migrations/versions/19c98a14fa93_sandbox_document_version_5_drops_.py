"""sandbox document version 5 drops triggers and scenarios

Document ``schema_version`` goes from 4 to 5 and drops ``triggers[]`` and
``scenarios[]`` (decision D-T2): every stored draft and every stored version
snapshot loses both keys and is stamped version 5. The checks are replaced with
version 5 after the update, so no widened intermediate state ships.

Downgrade: restores the version 4 checks and stamps the rows back to version 4.
It does not restore the deleted ``triggers`` and ``scenarios`` keys.

Revision ID: 19c98a14fa93
Revises: 968132767293
Create Date: 2026-12-12 22:55:33.560566
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = '19c98a14fa93'
down_revision: str | None = '968132767293'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        "ck_sandbox_documents_schema_version", "sandbox_documents", type_="check"
    )
    op.drop_constraint(
        "ck_sandbox_versions_schema_version", "sandbox_versions", type_="check"
    )
    op.execute(
        sa.text(
            "UPDATE public.sandbox_documents SET document = "
            "(document - 'triggers' - 'scenarios') || '{\"schemaVersion\": 5}'::jsonb, "
            "schema_version = 5"
        )
    )
    op.execute(
        sa.text(
            "UPDATE public.sandbox_versions SET snapshot = "
            "(snapshot - 'triggers' - 'scenarios') || '{\"schemaVersion\": 5}'::jsonb"
        )
    )
    op.create_check_constraint(
        "ck_sandbox_documents_schema_version",
        "sandbox_documents",
        "schema_version = 5",
    )
    op.create_check_constraint(
        "ck_sandbox_versions_schema_version",
        "sandbox_versions",
        "snapshot ->> 'schemaVersion' = '5'",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_sandbox_documents_schema_version", "sandbox_documents", type_="check"
    )
    op.drop_constraint(
        "ck_sandbox_versions_schema_version", "sandbox_versions", type_="check"
    )
    op.execute(
        sa.text(
            "UPDATE public.sandbox_documents SET document = "
            "(document - 'triggers' - 'scenarios') || '{\"schemaVersion\": 4}'::jsonb, "
            "schema_version = 4"
        )
    )
    op.execute(
        sa.text(
            "UPDATE public.sandbox_versions SET snapshot = "
            "(snapshot - 'triggers' - 'scenarios') || '{\"schemaVersion\": 4}'::jsonb"
        )
    )
    op.create_check_constraint(
        "ck_sandbox_documents_schema_version",
        "sandbox_documents",
        "schema_version = 4",
    )
    op.create_check_constraint(
        "ck_sandbox_versions_schema_version",
        "sandbox_versions",
        "snapshot ->> 'schemaVersion' = '4'",
    )

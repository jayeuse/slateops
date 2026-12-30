"""Organization listing for background workers that serve every organization."""

from uuid import UUID

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.systems.manage.workspace.models import WorkspaceProfile


def active_organization_ids(engine: Engine) -> list[UUID]:
    """Every live organization that is not paused, in a stable order, for one pass each."""

    with Session(engine) as db:
        return list(db.scalars(
            select(WorkspaceProfile.id)
            .where(WorkspaceProfile.is_deleted.is_(False), WorkspaceProfile.paused_at.is_(None))
            .order_by(WorkspaceProfile.id)
        ))


def organization_is_open(db: Session, org_id: UUID) -> bool:
    """Whether people can enter it: neither deleted nor paused (cloud-accounts.md O8)."""
    return db.scalar(select(WorkspaceProfile.id).where(
        WorkspaceProfile.id == org_id,
        WorkspaceProfile.is_deleted.is_(False),
        WorkspaceProfile.paused_at.is_(None),
    )) is not None

"""Make an organization: the parts that the command and a signed-in person share."""

import re
import unicodedata
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import lock_transaction, scope_session
from app.systems.access.users.models import Membership, UserRole, UserStatus
from app.systems.boards.models import Board
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.designs.models import SandboxDocument
from app.systems.sandbox.designs.schemas import DesignDocument
from app.systems.sandbox.designs.schemas import SandboxDocument as Document
from app.systems.sandbox.designs.service import canonical_document

_SHORT_NAME_LENGTH = 60


def owned_organization_id(db: Session, user_id: UUID) -> UUID | None:
    """The live organization that this account owns, if any (cloud-accounts.md O2)."""

    return db.scalar(
        select(WorkspaceProfile.id)
        .where(WorkspaceProfile.owner_user_id == user_id, WorkspaceProfile.is_deleted.is_(False))
        .order_by(WorkspaceProfile.id)
        .limit(1)
    )


def add_organization(db: Session, *, name: str, slug: str, timezone: str) -> WorkspaceProfile:
    """Add an organization with its empty Sandbox and Company Board, and bind the session to it.

    The caller adds the first administrator and commits.
    """

    org = WorkspaceProfile(
        display_name=name.strip(), slug=slug, timezone=timezone, locale="en-US"
    )
    db.add(org)
    db.flush()
    scope_session(db, org.id)
    document, digest, size = canonical_document(Document(
        kind="slateops-sandbox", schema_version=5, design=DesignDocument(),
    ))
    db.add(SandboxDocument(org_id=org.id, document=document, content_hash=digest, byte_count=size))
    db.add(Board(org_id=org.id, scope="company", name="Company Board"))
    return org


def short_name(name: str) -> str:
    """The address form of an organization's name: small letters, digits and single dashes."""

    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")
    return slug[:_SHORT_NAME_LENGTH].strip("-") or "organization"


def free_short_name(db: Session, name: str) -> str:
    """The short name, with the first free number when it is taken (O1)."""

    base = short_name(name)
    lock_transaction(db, "organizations:short-name")
    taken = set(db.scalars(
        select(WorkspaceProfile.slug).where(
            or_(WorkspaceProfile.slug == base, WorkspaceProfile.slug.like(f"{base}-%"))
        )
    ))
    number = 2
    slug = base
    while slug in taken:
        slug = f"{base}-{number}"
        number += 1
    return slug


def create_own_organization(
    db: Session, user_id: UUID, *, name: str, timezone: str
) -> Membership:
    """Make the one organization of an account. The caller holds the account's row lock."""

    if owned_organization_id(db, user_id) is not None:
        raise HTTPException(409, detail={
            "code": "organization_owned",
            "message": "This account already has its own organization.",
        })
    org = add_organization(db, name=name, slug=free_short_name(db, name), timezone=timezone)
    org.owner_user_id = user_id
    membership = Membership(
        org_id=org.id, user_id=user_id, role=UserRole.ADMIN.value, status=UserStatus.ACTIVE.value,
        invitation_accepted_at=utc_now(),
    )
    db.add(membership)
    db.flush()
    return membership

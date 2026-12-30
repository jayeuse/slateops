"""The list of organizations that the server admin reads."""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.listing import ListQuerySpec, StandardListResponse, execute_standard_list
from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import evaluate_plan, plan_level
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.account_records import level_filter, plan_from_row
from app.systems.server.organization_schemas import (
    ServerOrganizationListRequest,
    ServerOrganizationOwner,
    ServerOrganizationRow,
    ServerOrganizationSortField,
    ServerOrganizationStatus,
)

ORGANIZATION_LIST_SPEC = ListQuerySpec(
    sort_fields={
        ServerOrganizationSortField.NAME: cast(ColumnElement[Any], WorkspaceProfile.display_name),
        ServerOrganizationSortField.CREATED_AT: cast(
            ColumnElement[Any], WorkspaceProfile.created_at
        ),
    },
    default_sort=ServerOrganizationSortField.NAME,
    tie_breaker=cast(ColumnElement[Any], WorkspaceProfile.id),
    search_fields=(
        cast(ColumnElement[str], WorkspaceProfile.display_name),
        cast(ColumnElement[str], User.email),
    ),
)


@dataclass(frozen=True, slots=True)
class PeopleCount:
    people: int = 0
    guests: int = 0


def organization_people(
    db: Session, org_ids: Collection[UUID], now: datetime
) -> dict[UUID, PeopleCount]:
    """Administrators and members, and guests, who use a place in each organization."""

    if not org_ids:
        return {}
    guest = Membership.role == UserRole.GUEST.value
    rows = db.execute(
        select(
            Membership.org_id,
            func.count(func.distinct(Membership.user_id)).filter(~guest),
            func.count(func.distinct(Membership.user_id)).filter(guest),
        )
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.org_id.in_(org_ids),
            Membership.is_deleted.is_(False),
            Membership.status.in_([UserStatus.ACTIVE.value, UserStatus.PENDING.value]),
            User.is_deleted.is_(False),
            User.status != UserStatus.DISABLED.value,
            or_(Membership.expires_at.is_(None), Membership.expires_at > now),
        )
        .group_by(Membership.org_id)
    ).tuples()
    return {org_id: PeopleCount(int(people), int(guests)) for org_id, people, guests in rows}


def _last_activity(db: Session, org_ids: Collection[UUID]) -> dict[UUID, datetime]:
    """The last time that a session which opens each organization was renewed."""

    rows = db.execute(
        select(IdentitySession.active_org_id, func.max(IdentitySession.refreshed_at))
        .where(IdentitySession.active_org_id.in_(org_ids))
        .group_by(IdentitySession.active_org_id)
    ).tuples()
    return {org_id: seen for org_id, seen in rows if org_id is not None}


def organization_status(org: WorkspaceProfile) -> ServerOrganizationStatus:
    return (
        ServerOrganizationStatus.PAUSED if org.paused_at is not None
        else ServerOrganizationStatus.ACTIVE
    )


def list_server_organizations(
    db: Session, params: ServerOrganizationListRequest
) -> StandardListResponse[ServerOrganizationRow]:
    now = utc_now()
    today = now.date()
    statement = (
        select(WorkspaceProfile)
        .outerjoin(User, User.id == WorkspaceProfile.owner_user_id)
        .outerjoin(
            AccountLicense,
            and_(
                AccountLicense.user_id == WorkspaceProfile.owner_user_id,
                AccountLicense.is_deleted.is_(False),
            ),
        )
        .where(WorkspaceProfile.is_deleted.is_(False))
    )
    if params.status is ServerOrganizationStatus.PAUSED:
        statement = statement.where(WorkspaceProfile.paused_at.is_not(None))
    elif params.status is ServerOrganizationStatus.ACTIVE:
        statement = statement.where(WorkspaceProfile.paused_at.is_(None))
    if params.level is not None:
        statement = statement.where(level_filter(params.level, today))

    listed = execute_standard_list(db, statement, params, ORGANIZATION_LIST_SPEC)
    org_ids = [org.id for org in listed.items]
    owner_ids = {org.owner_user_id for org in listed.items if org.owner_user_id is not None}
    owners = {row.id: row for row in db.scalars(select(User).where(User.id.in_(owner_ids)))}
    licenses = {
        row.user_id: row
        for row in db.scalars(
            select(AccountLicense).where(
                AccountLicense.user_id.in_(owner_ids), AccountLicense.is_deleted.is_(False)
            )
        )
    }
    people = organization_people(db, org_ids, now)
    seen = _last_activity(db, org_ids)

    items: list[ServerOrganizationRow] = []
    for org in listed.items:
        owner = owners.get(org.owner_user_id) if org.owner_user_id is not None else None
        row = licenses.get(owner.id) if owner is not None else None
        count = people.get(org.id, PeopleCount())
        items.append(
            ServerOrganizationRow(
                id=org.id,
                name=org.display_name,
                status=organization_status(org),
                paused_at=org.paused_at,
                pause_reason=org.pause_reason,
                owner=(
                    ServerOrganizationOwner(
                        id=owner.id, email=owner.email, display_name=owner.display_name
                    )
                    if owner is not None
                    else None
                ),
                level=plan_level(evaluate_plan(plan_from_row(row), {}, today)),
                people=count.people,
                guests=count.guests,
                last_activity_at=seen.get(org.id),
                created_at=org.created_at,
            )
        )
    return StandardListResponse(items=items, pagination=listed.pagination)

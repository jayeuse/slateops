"""The list of accounts that the server admin reads."""

from datetime import datetime
from typing import Any, cast
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.listing import ListQuerySpec, StandardListResponse, execute_standard_list
from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentityMfaObservation
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import evaluate_plan, plan_level
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.account_records import (
    level_filter,
    license_response,
    not_server_admin,
    plan_from_row,
)
from app.systems.server.license_schemas import (
    ServerAccountListRequest,
    ServerAccountRow,
    ServerAccountSortField,
    ServerOwnOrganizationResponse,
)

ACCOUNT_LIST_SPEC = ListQuerySpec(
    sort_fields={
        ServerAccountSortField.EMAIL: cast(ColumnElement[Any], User.email),
        ServerAccountSortField.CREATED_AT: cast(ColumnElement[Any], User.created_at),
        ServerAccountSortField.LAST_SIGN_IN_AT: cast(
            ColumnElement[Any], IdentityMfaObservation.last_sign_in_at
        ),
    },
    default_sort=ServerAccountSortField.EMAIL,
    tie_breaker=cast(ColumnElement[Any], User.id),
    search_fields=(
        cast(ColumnElement[str], User.email),
        cast(ColumnElement[str], User.display_name),
    ),
)


def list_server_accounts(
    db: Session, params: ServerAccountListRequest
) -> StandardListResponse[ServerAccountRow]:
    now = utc_now()
    today = now.date()
    statement = (
        select(User)
        .outerjoin(
            AccountLicense,
            and_(AccountLicense.user_id == User.id, AccountLicense.is_deleted.is_(False)),
        )
        .outerjoin(IdentityMfaObservation, IdentityMfaObservation.user_id == User.id)
        .where(User.is_deleted.is_(False), not_server_admin())
    )
    if params.status is not None:
        statement = statement.where(User.status == params.status.value)
    if params.level is not None:
        statement = statement.where(level_filter(params.level, today))

    listed = execute_standard_list(db, statement, params, ACCOUNT_LIST_SPEC)
    user_ids = [item.id for item in listed.items]
    licenses: dict[UUID, AccountLicense] = {}
    last_sign_ins: dict[UUID, datetime | None] = {}
    own_orgs: dict[UUID, WorkspaceProfile] = {}
    org_people: dict[UUID, int] = {}

    if user_ids:
        licenses = {
            row.user_id: row
            for row in db.scalars(
                select(AccountLicense).where(
                    AccountLicense.user_id.in_(user_ids),
                    AccountLicense.is_deleted.is_(False),
                )
            ).all()
        }
        last_sign_ins = {
            user_id: signed_in_at
            for user_id, signed_in_at in db.execute(
                select(
                    IdentityMfaObservation.user_id, IdentityMfaObservation.last_sign_in_at
                ).where(IdentityMfaObservation.user_id.in_(user_ids))
            ).all()
        }
        for org in db.scalars(
            select(WorkspaceProfile)
            .where(
                WorkspaceProfile.owner_user_id.in_(user_ids),
                WorkspaceProfile.is_deleted.is_(False),
            )
            .order_by(WorkspaceProfile.id)
        ).all():
            if org.owner_user_id is not None and org.owner_user_id not in own_orgs:
                own_orgs[org.owner_user_id] = org

        if own_orgs:
            org_ids = [org.id for org in own_orgs.values()]
            org_people = {
                org_id: int(count)
                for org_id, count in db.execute(
                    select(
                        Membership.org_id,
                        func.count(func.distinct(Membership.user_id)),
                    )
                    .join(User, User.id == Membership.user_id)
                    .where(
                        Membership.org_id.in_(org_ids),
                        Membership.is_deleted.is_(False),
                        Membership.role.in_([UserRole.ADMIN.value, UserRole.MEMBER.value]),
                        Membership.status.in_([UserStatus.ACTIVE.value, UserStatus.PENDING.value]),
                        User.is_deleted.is_(False),
                        User.status != UserStatus.DISABLED.value,
                        or_(Membership.expires_at.is_(None), Membership.expires_at > now),
                    )
                    .group_by(Membership.org_id)
                ).all()
            }

    items: list[ServerAccountRow] = []
    for account in listed.items:
        lic = licenses.get(account.id)
        state = evaluate_plan(plan_from_row(lic), {}, today)
        owned = own_orgs.get(account.id)
        items.append(
            ServerAccountRow(
                id=account.id,
                email=account.email,
                display_name=account.display_name,
                status=UserStatus(account.status),
                level=plan_level(state),
                license=license_response(lic, today) if lic is not None else None,
                own_organization=(
                    ServerOwnOrganizationResponse(
                        id=owned.id,
                        name=owned.display_name,
                        people=org_people.get(owned.id, 0),
                    )
                    if owned is not None
                    else None
                ),
                last_sign_in_at=last_sign_ins.get(account.id),
            )
        )
    return StandardListResponse(items=items, pagination=listed.pagination)

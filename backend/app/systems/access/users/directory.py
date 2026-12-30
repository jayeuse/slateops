"""Server-side predicates and bounded projections for the existing People list."""

from datetime import datetime, timedelta
from enum import StrEnum
from typing import Annotated, Any, Literal, cast
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field
from sqlalchemy import Select, and_, case, false, func, or_, select, tuple_
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.listing import (
    DeletedFilter,
    ListQuerySpec,
    StandardListRequest,
    execute_standard_list,
)
from app.core.config import get_settings
from app.core.database.organization_scope import bound_organization_column
from app.systems.access.identity.models import IdentityMfaObservation, IdentitySession
from app.systems.access.policy.models import Group, GroupAccess, GroupMember
from app.systems.access.policy.readers import (
    active_account_clause,
    departments_without_manager_statement,
)
from app.systems.access.users.display_names import avatar_url, user_display_name_sql
from app.systems.access.users.membership import (
    bound_organization,
    never_installation_account,
)
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.access.users.schemas import (
    DirectoryRowResponse,
    UserListResponse,
    UserResponse,
    UserSummaryResponse,
)
from app.systems.manage.workspace.security_policy import (
    load_platform_policy,
    session_expiry_expression,
)
from app.systems.sandbox.departments.models import Department


class UserSortField(StrEnum):
    EMAIL = "email"
    USERNAME = "username"
    CREATED_AT = "created_at"
    UPDATED_AT = "updated_at"
    NAME = "name"
    EXPIRES_AT = "expires_at"


def _integer_days(value: Any) -> Any:
    if isinstance(value, bool) or (
        isinstance(value, str) and not (value.isascii() and value.isdecimal())
    ):
        raise ValueError("inactive_days must be an integer")
    return value


InactiveDays = Annotated[int, BeforeValidator(_integer_days), Field(ge=1, le=3650)]


class UserSummaryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inactive_days: InactiveDays = 30


class UserListRequest(StandardListRequest[UserSortField]):
    ids: list[UUID] | None = Field(default=None, max_length=100)
    role: UserRole | None = None
    group_id: UUID | Literal["none"] | None = None
    department_id: UUID | None = None
    status: Literal["pending", "active", "disabled", "expired", "ending"] | None = None
    mfa: Literal["without", "unknown"] | None = None
    history: Literal["no-recorded-sign-in", "inactive"] | None = None
    inactive_days: InactiveDays = 30


_NAME = func.lower(user_display_name_sql())
_STATUS = case((User.status != "active", User.status), else_=Membership.status)
_DELETED = or_(User.is_deleted, Membership.is_deleted)
_SORT_FIELDS = {
    UserSortField.EMAIL: cast(ColumnElement[Any], User.email),
    UserSortField.USERNAME: cast(ColumnElement[Any], User.username),
    UserSortField.CREATED_AT: cast(ColumnElement[Any], User.created_at),
    UserSortField.UPDATED_AT: cast(ColumnElement[Any], User.updated_at),
    UserSortField.NAME: _NAME,
    UserSortField.EXPIRES_AT: cast(ColumnElement[Any], Membership.expires_at),
}


def _is_cloud() -> bool:
    return get_settings().deployment_mode == "cloud"


def _active_clause(now: datetime, *, cloud: bool) -> ColumnElement[bool]:
    if not cloud:
        return active_account_clause(now)
    return and_(
        Membership.org_id == bound_organization_column(),
        Membership.status == UserStatus.ACTIVE.value,
        Membership.is_deleted.is_(False),
        or_(Membership.expires_at.is_(None), Membership.expires_at > now),
        Membership.invitation_accepted_at.is_not(None),
    )


def directory_membership(db: Session, user_id: UUID) -> Membership | None:
    """People includes removed memberships so their organization can restore them."""
    return db.scalar(select(Membership).where(
        Membership.org_id == bound_organization(db), Membership.user_id == user_id,
        never_installation_account(),
    ).execution_options(populate_existing=True))


def membership_view(user: User, membership: Membership) -> UserResponse:
    values = {key: getattr(user if key in User.__table__.columns else membership, key)
              for key in UserResponse.model_fields}
    if _is_cloud():
        values.update(
            status=membership.status,
            is_deleted=membership.is_deleted,
            deleted_at=membership.deleted_at,
            performed_by=membership.performed_by,
            created_at=membership.created_at,
            updated_at=membership.updated_at,
        )
        if membership.is_deleted:
            email = membership.former_email if membership.former_email is not None else user.email
            values.update(
                email=email,
                username=email,
                display_name=(
                    membership.former_name if membership.former_email is not None else None
                ),
                job_title=None,
            )
        elif membership.invitation_accepted_at is None:
            values.update(
                username=user.email,
                display_name=None,
                job_title=None,
            )
    else:
        values.update(
            status=user.status if user.status != "active" else membership.status,
            is_deleted=user.is_deleted or membership.is_deleted,
            deleted_at=user.deleted_at if user.is_deleted else membership.deleted_at,
        )
    return UserResponse.model_validate(values)


def _known_observation() -> ColumnElement[bool]:
    return and_(
        IdentityMfaObservation.user_id == User.id,
        IdentityMfaObservation.observed_provider_user_id == User.supabase_user_id,
        IdentityMfaObservation.observed_at.is_not(None),
    )


def _mfa_predicate(kind: str, now: datetime, *, cloud: bool) -> ColumnElement[bool]:
    if cloud:
        return false()
    known = (
        select(1)
        .where(_known_observation(), IdentityMfaObservation.verified_totp.is_not(None))
        .exists()
    )
    evidence = (
        select(1)
        .where(_known_observation(), IdentityMfaObservation.verified_totp.is_(False))
        .exists()
        if kind == "without"
        else ~known
    )
    return and_(Membership.role == "admin", _active_clause(now, cloud=False), evidence)


def _history_predicate(
    kind: str, now: datetime, inactive_days: int, *, cloud: bool
) -> ColumnElement[bool]:
    if cloud:
        return false()
    evidence = select(1).where(IdentityMfaObservation.user_id == User.id)
    condition = (
        ~evidence.where(IdentityMfaObservation.last_sign_in_at.is_not(None)).exists()
        if kind == "no-recorded-sign-in"
        else evidence.where(
            IdentityMfaObservation.last_active_at < now - timedelta(days=inactive_days)
        ).exists()
    )
    return and_(_active_clause(now, cloud=False), condition)


def _filtered_users(
    params: UserListRequest, now: datetime, org_id: UUID, *, cloud: bool
) -> Select[User]:
    status_column = cast(ColumnElement[str], Membership.status) if cloud else _STATUS
    deleted_column = cast(ColumnElement[bool], Membership.is_deleted) if cloud else _DELETED
    statement = select(User).join(Membership, Membership.user_id == User.id).where(
        Membership.org_id == org_id, never_installation_account()
    )
    if params.ids is not None:
        statement = statement.where(User.id.in_(params.ids))
    if params.role is not None:
        statement = statement.where(Membership.role == params.role.value)
    if params.status is not None:
        if params.status == "expired":
            condition = Membership.expires_at <= now
        elif params.status == "ending":
            condition = and_(
                status_column.in_(("active", "pending")),
                Membership.expires_at > now,
                Membership.expires_at <= now + timedelta(days=14),
            )
        else:
            condition = and_(
                status_column == params.status,
                or_(Membership.expires_at.is_(None), Membership.expires_at > now)
            )
        statement = statement.where(~deleted_column, condition)
    membership = (
        select(1)
        .select_from(GroupMember)
        .join(Group, Group.id == GroupMember.group_id)
        .where(
            GroupMember.user_id == User.id,
            GroupMember.is_deleted.is_(False),
            Group.is_deleted.is_(False),
        )
    )
    if params.group_id is not None:
        condition = (
            ~membership.exists()
            if params.group_id == "none"
            else membership.where(Group.id == params.group_id).exists()
        )
        statement = statement.where(Membership.role != "admin", condition)
    if params.department_id is not None:
        granted = (
            membership.join(GroupAccess, GroupAccess.group_id == Group.id)
            .join(Department, Department.id == GroupAccess.department_id)
            .where(
                GroupAccess.department_id == params.department_id,
                GroupAccess.is_deleted.is_(False),
                Department.is_deleted.is_(False),
            )
            .exists()
        )
        statement = statement.where(Membership.role != "admin", granted)
    if params.mfa is not None:
        statement = statement.where(_mfa_predicate(params.mfa, now, cloud=cloud))
    if params.history is not None:
        statement = statement.where(
            _history_predicate(params.history, now, params.inactive_days, cloud=cloud)
        )
    return statement


def directory_list(
    db: Session, params: UserListRequest, now: datetime, *, org_id: UUID
) -> UserListResponse:
    # An explicit ID lookup resolves archived selections as well as live people.
    if params.ids is not None and params.deleted is DeletedFilter.EXCLUDE:
        params = params.model_copy(update={"deleted": DeletedFilter.INCLUDE})
    cloud = _is_cloud()
    removed = Membership.is_deleted.is_(True)
    accepted = Membership.invitation_accepted_at.is_not(None)
    former_email_sql = func.coalesce(Membership.former_email, User.email)
    removed_name_sql = case(
        (
            Membership.former_email.is_not(None),
            func.coalesce(
                func.nullif(func.trim(Membership.former_name), ""),
                Membership.former_email,
            ),
        ),
        else_=User.email,
    )
    email_sql = (
        cast(ColumnElement[str], case((removed, former_email_sql), else_=User.email))
        if cloud
        else cast(ColumnElement[str], User.email)
    )
    username_sql = (
        cast(
            ColumnElement[str],
            case((removed, former_email_sql), (accepted, User.username), else_=User.email),
        )
        if cloud
        else cast(ColumnElement[str], User.username)
    )
    name_sql = (
        func.lower(case((removed, removed_name_sql), (accepted, user_display_name_sql()),
                        else_=User.email))
        if cloud
        else _NAME
    )
    job_title_sql = (
        cast(ColumnElement[str], case((or_(removed, ~accepted), None), else_=User.job_title))
        if cloud
        else cast(ColumnElement[str], User.job_title)
    )
    sort_fields = (
        {
            **_SORT_FIELDS,
            UserSortField.EMAIL: cast(ColumnElement[Any], email_sql),
            UserSortField.USERNAME: cast(ColumnElement[Any], username_sql),
            UserSortField.CREATED_AT: cast(ColumnElement[Any], Membership.created_at),
            UserSortField.UPDATED_AT: cast(ColumnElement[Any], Membership.updated_at),
            UserSortField.NAME: name_sql,
        }
        if cloud
        else _SORT_FIELDS
    )
    tie_breaker: ColumnElement[Any] = cast(ColumnElement[Any], User.id)
    if params.sort_by == UserSortField.NAME:
        tie_breaker = tuple_(username_sql, User.id)
    elif params.sort_by == UserSortField.EXPIRES_AT:
        tie_breaker = tuple_(name_sql, username_sql, User.id)
    spec = ListQuerySpec(
        sort_fields=sort_fields,
        default_sort=UserSortField.USERNAME,
        tie_breaker=tie_breaker,
        search_fields=(
            cast(ColumnElement[str], name_sql),
            email_sql,
            username_sql,
            job_title_sql,
        ),
        deleted_field=cast(ColumnElement[bool], Membership.is_deleted) if cloud else _DELETED,
    )
    result = execute_standard_list(
        db, _filtered_users(params, now, org_id, cloud=cloud), params, spec
    )
    policy = load_platform_policy(db)
    memberships = {
        member.user_id: member for member in db.scalars(
            select(Membership).where(Membership.org_id == org_id,
                                     Membership.user_id.in_([item.id for item in result.items]))
        )
    }
    session_filters = (
        IdentitySession.user_id == User.id,
        IdentitySession.provider_user_id == User.supabase_user_id,
        IdentitySession.provider_session_id.is_not(None),
        IdentitySession.revoked_at.is_(None),
        session_expiry_expression(policy) > now,
        *(
            (
                IdentitySession.active_org_id == org_id,
                ~IdentitySession.ended_org_ids.contains([org_id]),
            )
            if cloud
            else ()
        ),
    )
    count = select(func.count()).where(*session_filters).correlate(User).scalar_subquery()
    active_count = case((_active_clause(now, cloud=cloud), count), else_=0).label(
        "active_session_count"
    )
    in_organization = and_(Membership.user_id == User.id, Membership.org_id == org_id)
    metadata_query = (
        select(User.id.label("user_id"), active_count).join(Membership, in_organization)
        if cloud
        else select(
            User.id.label("user_id"),
            active_count,
            case((_known_observation(), IdentityMfaObservation.verified_totp), else_=None).label(
                "mfa_verified_totp"
            ),
            case((_known_observation(), IdentityMfaObservation.observed_at), else_=None).label(
                "mfa_observed_at"
            ),
            IdentityMfaObservation.last_sign_in_at.label("last_sign_in_at"),
            IdentityMfaObservation.last_active_at.label("last_active_at"),
        )
        .join(Membership, in_organization)
        .outerjoin(IdentityMfaObservation, IdentityMfaObservation.user_id == User.id)
    )
    metadata = {
        row["user_id"]: row
        for row in db.execute(
            metadata_query.where(User.id.in_([item.id for item in result.items]))
        ).mappings()
    }
    return UserListResponse(
        items=[
            DirectoryRowResponse.model_validate(
                {
                    **membership_view(item, memberships[item.id]).model_dump(),
                    "active_session_count": metadata[item.id]["active_session_count"],
                    "mfa_verified_totp": None if cloud else metadata[item.id]["mfa_verified_totp"],
                    "mfa_observed_at": None if cloud else metadata[item.id]["mfa_observed_at"],
                    "last_sign_in_at": None if cloud else metadata[item.id]["last_sign_in_at"],
                    "last_active_at": None if cloud else metadata[item.id]["last_active_at"],
                    "avatar_url": (
                        None
                        if cloud and (
                            memberships[item.id].is_deleted
                            or memberships[item.id].invitation_accepted_at is None
                        )
                        else avatar_url(item.id, item.avatar_file_id)
                    ),
                }
            )
            for item in result.items
        ],
        pagination=result.pagination,
    )


def directory_summary(
    db: Session, now: datetime, inactive_days: int = 30, *, org_id: UUID
) -> UserSummaryResponse:
    cloud = _is_cloud()
    without_manager = db.scalars(departments_without_manager_statement(now=now)).all()
    if cloud:
        return UserSummaryResponse(
            admins_without_mfa=0,
            admins_mfa_unknown=0,
            no_recorded_sign_in=0,
            inactive_people=0,
            as_of=now,
            inactive_days=inactive_days,
            departments_without_manager=list(without_manager),
        )
    counts = db.execute(
        select(
            func.count().filter(_mfa_predicate("without", now, cloud=False)),
            func.count().filter(_mfa_predicate("unknown", now, cloud=False)),
            func.count().filter(
                _history_predicate("no-recorded-sign-in", now, inactive_days, cloud=False)
            ),
            func.count().filter(_history_predicate("inactive", now, inactive_days, cloud=False)),
        ).select_from(User).join(Membership, Membership.user_id == User.id)
        .where(Membership.org_id == org_id)
    ).one()
    return UserSummaryResponse(
        admins_without_mfa=counts[0],
        admins_mfa_unknown=counts[1],
        no_recorded_sign_in=counts[2],
        inactive_people=counts[3],
        as_of=now,
        inactive_days=inactive_days,
        departments_without_manager=list(without_manager),
    )

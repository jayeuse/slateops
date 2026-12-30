"""Cloud organization ownership transfer offers (docs/specs/cloud-accounts.md O3, O4, P5, P6)."""

from collections.abc import Collection
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import (
    CurrentIdentity,
    lock_administrator_changes,
    require_organization_owner,
)
from app.core.base_model import utc_now
from app.systems.access.policy.access_notifications import notify_access_changes, snapshot_access
from app.systems.access.policy.checks import require_live_session
from app.systems.access.users.coordination import (
    commit,
    end_owner_offer,
    leave_groups,
    lock_membership_groups,
)
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import (
    bound_organization,
    organization_membership,
    organization_paused,
    refused_as_member,
)
from app.systems.access.users.models import Membership, User, UserRole
from app.systems.comms.realtime.grants import lock_projection, revoke_stale
from app.systems.manage.licensing import usage
from app.systems.manage.licensing.editions import Level, Limit
from app.systems.manage.licensing.state import (
    account_plan,
    evaluate_plan,
    forget_cached_state,
    level_numbers,
    plan_level,
)
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.provisioning import owned_organization_id
from app.systems.manage.workspace.security_policy import apply_role_mfa_episode
from app.systems.platform.scheduling.notification_creation import (
    notify_owner_changed,
    notify_owner_offer,
)
from app.systems.sandbox.lifecycle.exceptions import (
    LifecycleInvalidCredentials,
    LifecyclePasswordRateLimited,
    LifecyclePasswordServiceUnavailable,
)
from app.systems.sandbox.lifecycle.password import ProviderPasswordGrantClient
from app.systems.server.license_schemas import PasswordField, _strict_password

OWNER_OFFER_DAYS = 7
_OFFER_PERSON_MESSAGE = (
    "This person cannot become the owner. They must be an active member and own no other "
    "organization."
)


class OwnerOfferPerson(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str


class OwnerOfferLimitAbove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: Limit
    used: int = Field(ge=0)
    allowed: int = Field(ge=0)


class OwnerOfferPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: Level
    name: str
    above: list[OwnerOfferLimitAbove]


class OwnerOfferView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person: OwnerOfferPerson
    for_you: bool
    expires_at: datetime
    plan: OwnerOfferPlan | None


class OwnerOfferResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    owner: bool
    offer: OwnerOfferView | None


class OwnerOfferCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)


def _refusal(code: str, message: str, status_code: int) -> HTTPException:
    return HTTPException(
        status_code,
        detail={"code": code, "message": message},
        headers={"Cache-Control": "no-store"},
    )


def _not_found() -> HTTPException:
    return HTTPException(404, detail="Not Found", headers={"Cache-Control": "no-store"})


def _org_not_found() -> HTTPException:
    return HTTPException(
        404, detail="Organization not found", headers={"Cache-Control": "no-store"}
    )


def _owner_required() -> HTTPException:
    return _refusal("owner_required", "Only the organization owner can change this setting", 403)


def _require_active_actor(db: Session, actor: User | None, actor_id: UUID) -> User:
    if actor is None or not is_active_account(db, actor) or refused_as_member(db, actor_id):
        db.rollback()
        raise HTTPException(
            401,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store"},
        )
    return actor


def _person_ref(user: User) -> OwnerOfferPerson:
    return OwnerOfferPerson(id=user.id, name=user_display_name(user.display_name, user.username))


def _lock_users(db: Session, user_ids: Collection[UUID | None]) -> dict[UUID, User]:
    ids = sorted({user_id for user_id in user_ids if user_id is not None})
    if not ids:
        return {}
    rows = db.scalars(
        select(User)
        .where(User.id.in_(ids))
        .order_by(User.id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    ).all()
    return {row.id: row for row in rows}


def _lock_organization(db: Session, org_id: UUID) -> WorkspaceProfile:
    org = db.scalar(
        select(WorkspaceProfile)
        .where(WorkspaceProfile.id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=WorkspaceProfile)
    )
    if org is None or org.is_deleted:
        db.rollback()
        raise _org_not_found()
    if org.paused_at is not None:
        db.rollback()
        raise organization_paused()
    return org


def _live_offer(
    db: Session, org_id: UUID, *, now: datetime, for_update: bool = False
) -> Membership | None:
    statement = (
        select(Membership)
        .where(
            Membership.org_id == org_id,
            Membership.owner_offer_expires_at.is_not(None),
            Membership.owner_offer_expires_at > now,
            Membership.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
    )
    if for_update:
        statement = statement.with_for_update(of=Membership)
    return db.scalar(statement.limit(1))


def _candidate_plan_view(db: Session, candidate_id: UUID, *, today: date) -> OwnerOfferPlan:
    state = evaluate_plan(account_plan(db, candidate_id), level_numbers(db), today)
    capped = {limit for limit, allowed in state.terms.limits.items() if allowed is not None}
    counted = usage.all_usage(db, capped) if capped else {}
    above = [
        OwnerOfferLimitAbove(limit=limit, used=counted[limit], allowed=allowed)
        for limit, allowed in state.terms.limits.items()
        if allowed is not None and counted[limit] > allowed
    ]
    return OwnerOfferPlan(level=plan_level(state), name=state.terms.name, above=above)


def _candidate_is_eligible(
    db: Session,
    user: User | None,
    membership: Membership | None,
    *,
    owner_id: UUID | None,
    now: datetime,
) -> bool:
    return bool(
        user is not None
        and membership is not None
        and user.id != owner_id
        and is_active_account(db, user, now=now)
        and is_active_membership(user, membership, now=now)
        and membership.role != UserRole.GUEST.value
        and not refused_as_member(db, user.id)
        and owned_organization_id(db, user.id) is None
    )


def _confirm_owner_password(db: Session, actor_id: UUID, org_id: UUID, password: SecretStr) -> None:
    require_organization_owner(db, actor_id)
    org = db.get(WorkspaceProfile, org_id, populate_existing=True)
    if org is None or org.is_deleted:
        db.rollback()
        raise _org_not_found()
    if org.paused_at is not None:
        db.rollback()
        raise organization_paused()
    actor = _require_active_actor(
        db,
        db.scalar(
            select(User).where(User.id == actor_id).execution_options(populate_existing=True)
        ),
        actor_id,
    )
    email = actor.email
    db.rollback()
    try:
        verified = ProviderPasswordGrantClient(db).verify_password(
            email, password.get_secret_value()
        )
        if verified != actor_id:
            raise _refusal(
                "password_identity_conflict", "Password confirmation is unavailable", 503
            )
    except LifecycleInvalidCredentials as cause:
        db.rollback()
        raise _refusal("password_invalid", "Password confirmation failed", 403) from cause
    except LifecyclePasswordRateLimited as cause:
        db.rollback()
        raise _refusal("password_rate_limited", "Too many password attempts", 429) from cause
    except (LifecyclePasswordServiceUnavailable, SQLAlchemyError) as cause:
        db.rollback()
        raise _refusal(
            "password_unavailable", "Password confirmation is unavailable", 503
        ) from cause


def read_owner_offer(db: Session, identity: CurrentIdentity) -> OwnerOfferResponse:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    now = utc_now()
    org = db.get(WorkspaceProfile, org_id, populate_existing=True)
    if org is None or org.is_deleted:
        raise _org_not_found()
    is_owner = org.owner_user_id == actor_id
    offer_row = _live_offer(db, org_id, now=now)
    if offer_row is None or offer_row.owner_offer_expires_at is None:
        return OwnerOfferResponse(owner=is_owner, offer=None)
    if is_owner:
        candidate = db.get(User, offer_row.user_id)
        if candidate is None:
            return OwnerOfferResponse(owner=True, offer=None)
        return OwnerOfferResponse(
            owner=True,
            offer=OwnerOfferView(
                person=_person_ref(candidate),
                for_you=False,
                expires_at=offer_row.owner_offer_expires_at,
                plan=None,
            ),
        )
    if offer_row.user_id == actor_id:
        owner_user = db.get(User, org.owner_user_id) if org.owner_user_id is not None else None
        if owner_user is None:
            return OwnerOfferResponse(owner=False, offer=None)
        return OwnerOfferResponse(
            owner=False,
            offer=OwnerOfferView(
                person=_person_ref(owner_user),
                for_you=True,
                expires_at=offer_row.owner_offer_expires_at,
                plan=_candidate_plan_view(db, actor_id, today=now.date()),
            ),
        )
    return OwnerOfferResponse(owner=False, offer=None)


def create_owner_offer(
    db: Session, identity: CurrentIdentity, payload: OwnerOfferCreate
) -> OwnerOfferResponse:
    actor_id = identity.user.id
    candidate_id = payload.user_id
    org_id = bound_organization(db)
    _confirm_owner_password(db, actor_id, org_id, payload.password)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    users = _lock_users(db, (actor_id, candidate_id))
    org = _lock_organization(db, org_id)
    _require_active_actor(db, users.get(actor_id), actor_id)
    if org.owner_user_id != actor_id:
        db.rollback()
        raise _owner_required()
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    memberships = list(
        db.scalars(
            select(Membership)
            .where(
                Membership.org_id == org_id,
                or_(
                    Membership.user_id == candidate_id,
                    Membership.owner_offer_expires_at.is_not(None),
                ),
            )
            .order_by(Membership.id)
            .execution_options(populate_existing=True)
            .with_for_update(of=Membership)
        )
    )
    candidate = users.get(candidate_id)
    candidate_membership = next(
        (row for row in memberships if row.user_id == candidate_id and not row.is_deleted),
        None,
    )
    now = utc_now()
    if not _candidate_is_eligible(
        db, candidate, candidate_membership, owner_id=org.owner_user_id, now=now
    ):
        db.rollback()
        raise _refusal("owner_offer_person", _OFFER_PERSON_MESSAGE, status.HTTP_409_CONFLICT)
    assert candidate is not None and candidate_membership is not None
    existing_offers = [row for row in memberships if row.owner_offer_expires_at is not None]
    for row in existing_offers:
        end_owner_offer(row)
    if existing_offers:
        db.flush()
    expires_at = now + timedelta(days=OWNER_OFFER_DAYS)
    candidate_membership.owner_offer_expires_at = expires_at
    candidate_membership.performed_by = actor_id
    notify_owner_offer(db, org_id=org.id, candidate_id=candidate.id)
    result = OwnerOfferResponse(
        owner=True,
        offer=OwnerOfferView(
            person=_person_ref(candidate),
            for_you=False,
            expires_at=expires_at,
            plan=None,
        ),
    )
    commit(db, "Unable to offer organization ownership")
    return result


def cancel_owner_offer(db: Session, identity: CurrentIdentity) -> Response:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    hint_owner = db.scalar(
        select(WorkspaceProfile.owner_user_id).where(WorkspaceProfile.id == org_id)
    )
    hint_candidate = db.scalar(
        select(Membership.user_id)
        .where(Membership.org_id == org_id, Membership.owner_offer_expires_at.is_not(None))
        .limit(1)
    )
    users = _lock_users(db, (actor_id, hint_owner, hint_candidate))
    org = _lock_organization(db, org_id)
    actor = _require_active_actor(db, users.get(actor_id), actor_id)
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    caller_membership = organization_membership(db, actor_id, fresh=True)
    if caller_membership is None or not is_active_membership(actor, caller_membership):
        db.rollback()
        raise _not_found()
    offer_row = _live_offer(db, org_id, now=utc_now(), for_update=True)
    if offer_row is None or (org.owner_user_id != actor_id and offer_row.user_id != actor_id):
        db.rollback()
        raise _not_found()
    end_owner_offer(offer_row)
    offer_row.performed_by = actor_id
    commit(db, "Unable to update owner offer")
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})


def accept_owner_offer(db: Session, identity: CurrentIdentity) -> Response:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    membership_groups = lock_membership_groups(db, actor_id)
    hint_owner = db.scalar(
        select(WorkspaceProfile.owner_user_id).where(WorkspaceProfile.id == org_id)
    )
    users = _lock_users(db, (actor_id, hint_owner))
    org = _lock_organization(db, org_id)
    actor = _require_active_actor(db, users.get(actor_id), actor_id)
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    membership = db.scalar(
        select(Membership)
        .where(
            Membership.org_id == org_id,
            Membership.user_id == actor_id,
            Membership.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    now = utc_now()
    if (
        membership is None
        or not is_active_membership(actor, membership, now=now)
        or membership.role == UserRole.GUEST.value
        or membership.owner_offer_expires_at is None
        or membership.owner_offer_expires_at <= now
    ):
        db.rollback()
        raise _not_found()
    if owned_organization_id(db, actor_id) is not None:
        db.rollback()
        raise _refusal(
            "organization_owned",
            "This account already has its own organization.",
            status.HTTP_409_CONFLICT,
        )
    previous_owner_id = org.owner_user_id
    role_change = membership.role != UserRole.ADMIN.value
    before = snapshot_access(db, (actor,)) if role_change else None
    if role_change:
        apply_role_mfa_episode(db, membership, UserRole.ADMIN.value)
    org.owner_user_id = actor_id
    org.performed_by = actor_id
    membership.role = UserRole.ADMIN.value
    membership.expires_at = None
    end_owner_offer(membership)
    membership.performed_by = actor_id
    if role_change:
        leave_groups(db, actor, membership_groups, actor_id)
    if previous_owner_id is not None and previous_owner_id != actor_id:
        notify_owner_changed(
            db, org_id=org.id, previous_owner_id=previous_owner_id, new_owner_id=actor_id
        )
    notify_access_changes(db, before)
    revoke_stale(db)
    commit(db, "Unable to change organization owner")
    forget_cached_state()
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})

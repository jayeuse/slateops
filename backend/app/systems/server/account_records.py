"""Server admin operations on accounts, account licenses and license levels."""

from datetime import date, timedelta
from typing import Literal, cast
from uuid import UUID

from fastapi import HTTPException
from pydantic import SecretStr
from sqlalchemy import and_, exists, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity
from app.core.base_model import utc_now
from app.core.database.organization_scope import (
    ORGANIZATION_SCOPE_KEY,
    scope_session,
    session_organization,
)
from app.core.integrations.supabase_auth import SupabaseAuthUnavailable
from app.systems.access.device_recovery.waits import stop_open_wait
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.users.coordination import advance_token_cutoff, end_owner_offer
from app.systems.access.users.models import Membership, PlatformOperator, User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.backups import downloads
from app.systems.manage.licensing.editions import Level
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import (
    GRACE_DAYS,
    WARNING_DAYS,
    AccountPlan,
    evaluate_plan,
    forget_cached_state,
)
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.provisioning import owned_organization_id
from app.systems.manage.workspace.security_policy import (
    load_platform_policy,
    lock_identity_session,
    locked_session_valid,
    snapshot_deadlines,
)
from app.systems.platform.scheduling.notification_creation import notify_license_changed
from app.systems.sandbox.lifecycle.exceptions import (
    LifecycleInvalidCredentials,
    LifecyclePasswordRateLimited,
    LifecyclePasswordServiceUnavailable,
)
from app.systems.sandbox.lifecycle.password import ProviderPasswordGrantClient
from app.systems.server.license_schemas import (
    MAX_LICENSE_YEARS,
    AccountLicenseUpdate,
    ServerAccountActionResponse,
    ServerAccountLicenseResponse,
    ServerEndSessionsResponse,
)


def refusal(code: str, message: str, status_code: int) -> HTTPException:
    return HTTPException(
        status_code,
        detail={"code": code, "message": message},
        headers={"Cache-Control": "no-store"},
    )


def add_years(day: date, years: int) -> date:
    """Return ``day`` shifted forward by ``years``, clamping Feb 29 to Feb 28."""
    try:
        return day.replace(year=day.year + years)
    except ValueError:
        return day.replace(year=day.year + years, day=28)


def plan_from_row(row: AccountLicense | None) -> AccountPlan | None:
    if row is None or row.is_deleted:
        return None
    return AccountPlan(row.id, Level(row.level), row.starts, row.ends, dict(row.own_limits))


def active_license_clause(today: date) -> ColumnElement[bool]:
    cutoff = today - timedelta(days=GRACE_DAYS + WARNING_DAYS)
    return and_(
        AccountLicense.id.is_not(None),
        AccountLicense.starts <= today,
        AccountLicense.ends >= cutoff,
    )


def level_filter(level: Level, today: date) -> ColumnElement[bool]:
    cutoff = today - timedelta(days=GRACE_DAYS + WARNING_DAYS)
    if level is Level.FREE:
        return or_(
            AccountLicense.id.is_(None),
            AccountLicense.starts > today,
            AccountLicense.ends < cutoff,
        )
    return and_(active_license_clause(today), AccountLicense.level == level.value)


def not_server_admin() -> ColumnElement[bool]:
    return ~exists().where(PlatformOperator.user_id == User.id)


def license_response(row: AccountLicense, today: date) -> ServerAccountLicenseResponse:
    state = evaluate_plan(plan_from_row(row), {}, today)
    paid_level = cast(Literal[Level.OFFICE, Level.HEADQUARTERS], Level(row.level))
    return ServerAccountLicenseResponse(
        level=paid_level,
        starts=row.starts,
        ends=row.ends,
        own_limits=dict(row.own_limits),
        revision=row.revision,
        phase=state.phase,
    )


def confirm_server_admin_password(
    db: Session, identity: CurrentIdentity, password: SecretStr
) -> User:
    """Confirm the active server admin's password without holding locks across the call."""
    actor_id = identity.user.id
    actor = downloads.fresh_server_admin(db, actor_id)
    email = actor.email
    db.rollback()
    try:
        verified = ProviderPasswordGrantClient(db).verify_password(
            email, password.get_secret_value()
        )
        if verified != actor_id:
            raise refusal(
                "password_identity_conflict",
                "Password confirmation is unavailable",
                503,
            )
    except LifecycleInvalidCredentials as cause:
        db.rollback()
        raise refusal("password_invalid", "Password confirmation failed", 403) from cause
    except LifecyclePasswordRateLimited as cause:
        db.rollback()
        raise refusal("password_rate_limited", "Too many password attempts", 429) from cause
    except (LifecyclePasswordServiceUnavailable, SQLAlchemyError) as cause:
        db.rollback()
        raise refusal(
            "password_unavailable",
            "Password confirmation is unavailable",
            503,
        ) from cause
    return _admitted_again(db, actor_id, identity.session_id)


def _admitted_again(db: Session, actor_id: UUID, session_id: UUID) -> User:
    """The account and its session, locked and checked after the time that the call took."""
    actor = downloads.fresh_server_admin(db, actor_id)
    try:
        session = lock_identity_session(db, session_id)
        valid = locked_session_valid(
            session, actor_id, snapshot_deadlines(load_platform_policy(db))
        )
    except (SQLAlchemyError, SupabaseAuthUnavailable) as cause:
        db.rollback()
        raise refusal(
            "password_unavailable", "Password confirmation is unavailable", 503
        ) from cause
    if not valid:
        db.rollback()
        raise HTTPException(401, detail="Invalid authentication credentials")
    return actor


def _lock_target_user(db: Session, user_id: UUID) -> User:
    target = db.scalar(
        select(User)
        .where(User.id == user_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    )
    if target is None or target.is_deleted:
        db.rollback()
        raise HTTPException(404, detail="Not Found", headers={"Cache-Control": "no-store"})
    is_operator = db.scalar(
        select(PlatformOperator.id).where(PlatformOperator.user_id == target.id).limit(1)
    )
    if is_operator is not None:
        db.rollback()
        raise HTTPException(404, detail="Not Found", headers={"Cache-Control": "no-store"})
    return target


def _lock_account_license(db: Session, user_id: UUID) -> AccountLicense | None:
    return db.scalar(
        select(AccountLicense)
        .where(AccountLicense.user_id == user_id, AccountLicense.is_deleted.is_(False))
        .execution_options(populate_existing=True)
        .with_for_update(of=AccountLicense)
    )


def record_event(
    db: Session,
    *,
    event_type: str,
    source: str,
    actor_id: UUID,
    subject_id: UUID | None,
    reason: str | None = None,
    metadata: dict[str, object] | None = None,
) -> None:
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type=event_type,
            outcome=SecurityEventOutcome.SUCCESS,
            source=source,
            operation_id=uuid7(),
            actor_id=actor_id,
            subject_id=subject_id,
            reason=reason,
            metadata=metadata or {},
        ),
        org_id=None,
    )


def _notify_own_organization_license_changed(db: Session, owner_id: UUID) -> None:
    own_org_id = owned_organization_id(db, owner_id)
    if own_org_id is None:
        return
    previous_org = session_organization(db)
    try:
        scope_session(db, own_org_id)
        notify_license_changed(db, org_id=own_org_id, owner_id=owner_id)
        db.flush()
    finally:
        if db.is_active:
            scope_session(db, previous_org)
        elif isinstance(getattr(db, "info", None), dict):
            db.info[ORGANIZATION_SCOPE_KEY] = previous_org


def set_account_license(
    db: Session, identity: CurrentIdentity, user_id: UUID, payload: AccountLicenseUpdate
) -> ServerAccountLicenseResponse:
    actor_id = identity.user.id
    today = utc_now().date()
    if payload.ends > add_years(today, MAX_LICENSE_YEARS):
        raise refusal(
            "license_end_too_far",
            f"License end date must be within {MAX_LICENSE_YEARS} years of today",
            422,
        )
    confirm_server_admin_password(db, identity, payload.password)
    target = _lock_target_user(db, user_id)
    existing = _lock_account_license(db, target.id)
    if existing is None:
        if payload.revision is not None:
            db.rollback()
            raise refusal("stale_revision", "Account license has changed", 409)
    elif payload.revision != existing.revision:
        db.rollback()
        raise refusal("stale_revision", "Account license has changed", 409)

    own_limits = {limit.value: value for limit, value in payload.own_limits.items()}
    changed = existing is None or (
        existing.level != payload.level.value
        or existing.starts != payload.starts
        or existing.ends != payload.ends
        or dict(existing.own_limits) != own_limits
    )
    try:
        if existing is None:
            row = AccountLicense(
                user_id=target.id,
                level=payload.level.value,
                starts=payload.starts,
                ends=payload.ends,
                own_limits=own_limits,
                revision=1,
                performed_by=actor_id,
            )
            db.add(row)
        else:
            row = existing
            row.level = payload.level.value
            row.starts = payload.starts
            row.ends = payload.ends
            row.own_limits = own_limits
            row.revision += 1
            row.performed_by = actor_id
        db.flush()
        record_event(
            db,
            event_type="server.account_license_changed",
            source="server.accounts",
            actor_id=actor_id,
            subject_id=target.id,
            metadata={
                "license_id": str(row.id),
                "level": row.level,
                "starts": row.starts.isoformat(),
                "ends": row.ends.isoformat(),
                "own_limit_keys": sorted(row.own_limits),
                "revision": row.revision,
            },
        )
        if changed:
            _notify_own_organization_license_changed(db, target.id)
        result = license_response(row, today)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise refusal("stale_revision", "Account license has changed", 409) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("account_unavailable", "Unable to update account license", 503) from error
    forget_cached_state()
    return result


def end_account_license(
    db: Session, identity: CurrentIdentity, user_id: UUID, revision: int, password: SecretStr
) -> None:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, password)
    target = _lock_target_user(db, user_id)
    existing = _lock_account_license(db, target.id)
    if existing is None or existing.revision != revision:
        db.rollback()
        raise refusal("stale_revision", "Account license has changed", 409)
    try:
        existing.is_deleted = True
        existing.deleted_at = utc_now()
        existing.revision += 1
        existing.performed_by = actor_id
        db.flush()
        record_event(
            db,
            event_type="server.account_license_ended",
            source="server.accounts",
            actor_id=actor_id,
            subject_id=target.id,
            metadata={"license_id": str(existing.id), "revision": existing.revision},
        )
        _notify_own_organization_license_changed(db, target.id)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise refusal("stale_revision", "Account license has changed", 409) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("account_unavailable", "Unable to end account license", 503) from error
    forget_cached_state()


def disable_account(
    db: Session, identity: CurrentIdentity, user_id: UUID, reason: str, password: SecretStr
) -> ServerAccountActionResponse:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, password)
    target = _lock_target_user(db, user_id)
    if target.status == UserStatus.PENDING.value:
        # Enable makes an account active, so an invitation must be accepted before both.
        db.rollback()
        raise refusal("account_pending", "Unaccepted accounts cannot be disabled", 409)
    owns_live_org = db.scalar(
        select(WorkspaceProfile.id)
        .where(
            WorkspaceProfile.owner_user_id == target.id,
            WorkspaceProfile.is_deleted.is_(False),
            WorkspaceProfile.paused_at.is_(None),
        )
        .with_for_update(read=True)
        .limit(1)
    )
    if owns_live_org is not None:
        db.rollback()
        raise refusal(
            "account_owns_organization",
            "This account owns a live organization",
            409,
        )
    try:
        target.status = UserStatus.DISABLED.value
        target.performed_by = actor_id
        advance_token_cutoff(target)
        for offered in db.scalars(
            select(Membership)
            .where(
                Membership.user_id == target.id,
                Membership.owner_offer_expires_at.is_not(None),
            )
            .order_by(Membership.id)
            .execution_options(populate_existing=True)
            .with_for_update(of=Membership)
        ):
            end_owner_offer(offered)
        stop_open_wait(db, target.id, reason="account_disabled", actor_id=actor_id)
        revoked = revoke_user_sessions(db, target.id, except_session_id=None)
        record_event(
            db,
            event_type="server.account_disabled",
            source="server.accounts",
            actor_id=actor_id,
            subject_id=target.id,
            reason=reason,
            metadata={"revoked_sessions": revoked},
        )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("account_unavailable", "Unable to disable account", 503) from error
    return ServerAccountActionResponse(
        id=target.id, status=UserStatus.DISABLED, revoked_sessions=revoked
    )


def enable_account(
    db: Session, identity: CurrentIdentity, user_id: UUID, password: SecretStr
) -> ServerAccountActionResponse:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, password)
    target = _lock_target_user(db, user_id)
    if target.status == UserStatus.PENDING.value:
        db.rollback()
        raise refusal("account_pending", "Unaccepted accounts cannot be enabled", 409)
    try:
        target.status = UserStatus.ACTIVE.value
        target.performed_by = actor_id
        record_event(
            db,
            event_type="server.account_enabled",
            source="server.accounts",
            actor_id=actor_id,
            subject_id=target.id,
        )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("account_unavailable", "Unable to enable account", 503) from error
    return ServerAccountActionResponse(id=target.id, status=UserStatus.ACTIVE, revoked_sessions=0)


def end_account_sessions(
    db: Session, identity: CurrentIdentity, user_id: UUID, password: SecretStr
) -> ServerEndSessionsResponse:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, password)
    target = _lock_target_user(db, user_id)
    try:
        target.performed_by = actor_id
        advance_token_cutoff(target)
        revoked = revoke_user_sessions(db, target.id, except_session_id=None)
        record_event(
            db,
            event_type="server.account_sessions_ended",
            source="server.accounts",
            actor_id=actor_id,
            subject_id=target.id,
            metadata={"revoked_sessions": revoked},
        )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("account_unavailable", "Unable to end account sessions", 503) from error
    return ServerEndSessionsResponse(id=target.id, revoked_sessions=revoked)

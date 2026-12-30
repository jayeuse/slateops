"""The 24-hour device recovery wait without a recovery code."""

from dataclasses import replace
from datetime import datetime, timedelta
from math import ceil
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    ProviderUser,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
    has_verified_totp,
)
from app.systems.access.device_recovery.codes import delete_codes
from app.systems.access.device_recovery.devices import (
    DeviceLinkInvalid,
    DeviceRemovalError,
    NoVerifiedDevice,
    RecoveryCommandOnly,
    RecoveryNotAccepted,
    check_dual_budgets,
    lock_active_user_and_session,
    record_dual_failure,
    record_recovery_event,
    remove_all_devices,
    verify_password_only,
)
from app.systems.access.device_recovery.models import (
    OPEN_WAIT_STATES,
    IdentityRecoveryWait,
    RecoveryWaitState,
)
from app.systems.access.identity import rate_limits
from app.systems.access.identity.contracts import IdentityRateLimited, InvalidCredentials
from app.systems.access.identity.provider_signout import best_effort_sign_out
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.users import email_setup
from app.systems.access.users.eligibility import is_active_account
from app.systems.access.users.membership import refused_as_member
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.health import signals
from app.systems.manage.workspace.security_policy import load_platform_policy

RECOVERY_WAIT_DURATION = timedelta(hours=24)
SENT_LIFETIME = timedelta(hours=1)
READY_LIFETIME = timedelta(days=7)
REQUEST_COOLDOWN = timedelta(minutes=10)

DEVICE_REQUEST_COOLDOWN_POLICY = rate_limits.BudgetPolicy(
    "device-recovery-request", 1, REQUEST_COOLDOWN
)
DEVICE_CONFIRM_SOURCE_POLICY = rate_limits.BudgetPolicy(
    "device-recovery-confirm-source", 5, timedelta(minutes=15)
)


def _due_change(wait: IdentityRecoveryWait, now: datetime) -> tuple[str, str | None] | None:
    """Return the state that ``now`` brings to an open wait, and why it ends, or None."""
    if wait.state == RecoveryWaitState.SENT.value:
        if now >= wait.requested_at + SENT_LIFETIME:
            return RecoveryWaitState.LAPSED.value, "confirmation_expired"
        return None
    if wait.ready_at is None or now < wait.ready_at:
        return None
    if now >= wait.ready_at + READY_LIFETIME:
        return RecoveryWaitState.LAPSED.value, "ready_expired"
    if wait.state == RecoveryWaitState.WAITING.value:
        return RecoveryWaitState.READY.value, None
    return None


def _advance_wait(wait: IdentityRecoveryWait, *, now: datetime) -> bool:
    """Store the change that is due (caller holds the row lock); return whether it changed."""
    due = _due_change(wait, now)
    if due is None:
        return False
    wait.state, reason = due
    if reason is not None:
        wait.ended_at = now
        wait.end_reason = reason
    return True


def _open_wait(
    db: Session, user_id: UUID, *, for_update: bool = False
) -> IdentityRecoveryWait | None:
    stmt = select(IdentityRecoveryWait).where(
        IdentityRecoveryWait.user_id == user_id,
        IdentityRecoveryWait.state.in_(OPEN_WAIT_STATES),
    )
    if for_update:
        stmt = stmt.execution_options(populate_existing=True).with_for_update(
            of=IdentityRecoveryWait
        )
    return db.scalar(stmt)


def current_wait_summary(
    db: Session, user_id: UUID, *, now: datetime | None = None
) -> dict[str, object] | None:
    """Return the open wait for ``GET /api/auth/mfa``. It takes no lock, so it changes no row."""
    wait = _open_wait(db, user_id, for_update=False)
    if wait is None:
        return None
    due = _due_change(wait, now or utc_now())
    state = wait.state if due is None else due[0]
    if state not in OPEN_WAIT_STATES:
        return None
    return {"state": state, "ready_at": wait.ready_at}


def running_recovery_ready_at(
    db: Session, user_id: UUID, *, now: datetime | None = None
) -> datetime | None:
    """Return ``ready_at`` of a confirmed, live wait for ``GET /api/auth/me``."""
    if get_settings().deployment_mode != "cloud":
        return None
    timestamp = now or utc_now()
    wait = _open_wait(db, user_id, for_update=False)
    if wait is None or wait.ready_at is None:
        return None
    if wait.state not in (RecoveryWaitState.WAITING.value, RecoveryWaitState.READY.value):
        return None
    if timestamp >= wait.ready_at + READY_LIFETIME:
        return None
    return wait.ready_at


def stop_open_wait(
    db: Session,
    user_id: UUID,
    *,
    reason: str,
    actor_id: UUID | None = None,
    now: datetime | None = None,
) -> bool:
    """Stop any open wait of ``user_id`` without committing (caller holds user lock)."""
    timestamp = now or utc_now()
    wait = _open_wait(db, user_id, for_update=True)
    if wait is None:
        return False
    _advance_wait(wait, now=timestamp)
    if wait.state not in OPEN_WAIT_STATES:
        return False
    wait.state = RecoveryWaitState.STOPPED.value
    wait.ended_at = timestamp
    wait.end_reason = reason
    record_recovery_event(
        db,
        "identity.device_recovery.stopped",
        actor_id=actor_id,
        subject_id=user_id,
        reason=reason,
        metadata={"wait_id": str(wait.id)},
        occurred_at=timestamp,
    )
    return True


def request_wait(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    password: str,
    client: SupabaseAuthClient,
    *,
    source: str | None,
) -> tuple[int, dict[str, object]]:
    """Start or return a device recovery wait and send the confirmation email."""
    if refused_as_member(db, user_id):
        raise RecoveryCommandOnly("This account is recovered on the server.")
    if not email_setup.email_configured():
        raise email_setup.EmailNotConfigured(email_setup.MESSAGE)
    timestamp = utc_now()
    policy = load_platform_policy(db)
    user = db.get(User, user_id, populate_existing=True)
    if user is None or user.supabase_user_id is None:
        raise InvalidCredentials("Invalid credentials")
    provider_id, email = user.supabase_user_id, user.email
    check_dual_budgets(db, user_id, email, policy, source=source, now=timestamp)
    db.rollback()
    provider_user = verify_password_only(client, provider_id, email, password)
    if provider_user is None:
        record_dual_failure(db, user_id, email, policy, source=source, now=timestamp)
        raise RecoveryNotAccepted("The password or the code is not correct.")
    locked_user, _ = lock_active_user_and_session(db, user_id, session_id, policy, now=timestamp)
    if refused_as_member(db, user_id):
        raise RecoveryCommandOnly("This account is recovered on the server.")
    if locked_user.email != email or locked_user.supabase_user_id != provider_id:
        raise InvalidCredentials("Invalid credentials")
    existing = _open_wait(db, user_id, for_update=True)
    if existing is not None:
        changed = _advance_wait(existing, now=timestamp)
        if existing.state in (RecoveryWaitState.WAITING.value, RecoveryWaitState.READY.value):
            if changed:
                db.commit()
            else:
                db.rollback()
            return 200, {"state": existing.state, "ready_at": existing.ready_at}
        if (
            existing.state == RecoveryWaitState.SENT.value
            and timestamp < existing.requested_at + REQUEST_COOLDOWN
        ):
            retry_after = max(
                1, ceil((existing.requested_at + REQUEST_COOLDOWN - timestamp).total_seconds())
            )
            db.rollback()
            raise IdentityRateLimited("Too many attempts", retry_after=retry_after)
        if changed:
            db.flush()
            existing = None
    if not has_verified_totp(provider_user):
        if existing is None:
            db.commit()
        else:
            db.rollback()
        raise NoVerifiedDevice("Add a sign-in device first.")
    cooldown_retry = rate_limits.consume_budgets(
        db,
        ((DEVICE_REQUEST_COOLDOWN_POLICY, str(user_id)),),
        now_value=timestamp,
        enforce=True,
    )
    if cooldown_retry is not None:
        db.rollback()
        raise IdentityRateLimited("Too many attempts", retry_after=cooldown_retry)
    if existing is not None and existing.state == RecoveryWaitState.SENT.value:
        existing.requested_at = timestamp
        wait = existing
    else:
        wait = IdentityRecoveryWait(
            user_id=user_id,
            state=RecoveryWaitState.SENT.value,
            requested_at=timestamp,
        )
        db.add(wait)
        db.flush()
    try:
        client.request_device_confirmation(locked_user.email)
    except SupabaseAuthUnavailable as error:
        if error.kind is not None and error.kind.startswith("http_5"):
            signals.record_signal("email_failed")
        db.rollback()
        raise
    record_recovery_event(
        db,
        "identity.device_recovery.requested",
        actor_id=user_id,
        subject_id=user_id,
        metadata={"wait_id": str(wait.id)},
        occurred_at=timestamp,
    )
    db.commit()
    return 202, {"state": RecoveryWaitState.SENT.value}


def confirm_wait(
    db: Session,
    token_hash: str,
    client: SupabaseAuthClient,
    *,
    source: str | None,
    enforce_rate_limit: bool = True,
) -> datetime:
    """Confirm a device recovery link without issuing an application session."""
    from app.systems.access.device_recovery.notices import notify_device_recovery

    timestamp = utc_now()
    retry_after = rate_limits.consume_budgets(
        db,
        ((DEVICE_CONFIRM_SOURCE_POLICY, rate_limits.source_network(source)),),
        now_value=timestamp,
        enforce=enforce_rate_limit,
    )
    db.commit()
    if retry_after is not None:
        raise IdentityRateLimited("Too many attempts", retry_after=retry_after)
    try:
        tokens = client.verify_email_action(token_hash, "magiclink")
    except InvalidProviderCredentials as error:
        raise DeviceLinkInvalid("This link does not work. Ask for a new one.") from error
    try:
        try:
            provider_user = client.get_user(tokens.access_token)
        except InvalidProviderCredentials as error:
            raise DeviceLinkInvalid("This link does not work. Ask for a new one.") from error
        if provider_user.id != tokens.user_id or not provider_user.is_eligible(now=timestamp):
            raise DeviceLinkInvalid("This link does not work. Ask for a new one.")
        local = db.scalar(
            select(User)
            .where(User.supabase_user_id == provider_user.id)
            .execution_options(populate_existing=True)
            .with_for_update(of=User)
        )
        if (
            local is None
            or local.email != provider_user.email
            or local.status != UserStatus.ACTIVE.value
            or not is_active_account(db, local, now=timestamp)
            or refused_as_member(db, local.id)
            or not has_verified_totp(provider_user)
        ):
            raise DeviceLinkInvalid("This link does not work. Ask for a new one.")
        wait = _open_wait(db, local.id, for_update=True)
        if wait is None:
            raise DeviceLinkInvalid("This link does not work. Ask for a new one.")
        changed = _advance_wait(wait, now=timestamp)
        if wait.state != RecoveryWaitState.SENT.value:
            if changed:
                db.commit()
            else:
                db.rollback()
            raise DeviceLinkInvalid("This link does not work. Ask for a new one.")
        ready_at = timestamp + RECOVERY_WAIT_DURATION
        wait.state = RecoveryWaitState.WAITING.value
        wait.confirmed_at = timestamp
        wait.ready_at = ready_at
        notify_device_recovery(db, user_id=local.id, ready_at=ready_at)
        record_recovery_event(
            db,
            "identity.device_recovery.confirmed",
            actor_id=local.id,
            subject_id=local.id,
            metadata={"wait_id": str(wait.id), "ready_at": ready_at.isoformat()},
            occurred_at=timestamp,
        )
        db.commit()
        return ready_at
    finally:
        best_effort_sign_out(client, tokens.access_token, scope="local")


def stop_wait(db: Session, user_id: UUID, session_id: UUID) -> None:
    """Stop the caller's open wait if any; succeeds silently when none runs."""
    timestamp = utc_now()
    policy = load_platform_policy(db)
    lock_active_user_and_session(db, user_id, session_id, policy, now=timestamp)
    stop_open_wait(db, user_id, reason="person_stopped", actor_id=user_id, now=timestamp)
    db.commit()


def complete_ready_wait(
    db: Session,
    user: User,
    provider_user: ProviderUser,
    client: SupabaseAuthClient,
    *,
    now: datetime,
) -> ProviderUser:
    """Complete a ready recovery wait during password sign-in (caller holds user lock).

    If the sign-in service cannot remove the devices, sign-in continues with the
    current ``provider_user`` and the next password sign-in tries again.
    """
    if refused_as_member(db, user.id):
        return provider_user
    wait = _open_wait(db, user.id, for_update=True)
    if wait is None:
        return provider_user
    _advance_wait(wait, now=now)
    if wait.state != RecoveryWaitState.READY.value:
        return provider_user
    try:
        removed = remove_all_devices(db, user, client, allow_empty=True)
    except DeviceRemovalError:
        return provider_user
    delete_codes(db, user.id)
    revoked = revoke_user_sessions(db, user.id, except_session_id=None, now=now)
    wait.state = RecoveryWaitState.DONE.value
    wait.ended_at = now
    wait.end_reason = "completed"
    record_recovery_event(
        db,
        "identity.device_recovery.completed",
        actor_id=user.id,
        subject_id=user.id,
        outcome=SecurityEventOutcome.SUCCESS,
        metadata={
            "wait_id": str(wait.id),
            "removed_factors": removed,
            "revoked_sessions": revoked,
        },
        occurred_at=now,
    )
    return replace(provider_user, factors=())

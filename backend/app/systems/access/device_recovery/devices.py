"""Shared device removal, password check, budget and event helpers for device recovery."""

from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    ProviderUser,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
)
from app.systems.access.identity import rate_limits
from app.systems.access.identity.contracts import IdentityRateLimited, InvalidCredentials
from app.systems.access.identity.mfa_observations import (
    commit_bound_observation,
    observation_started_at,
    record_observation,
)
from app.systems.access.identity.models import IdentityRateLimitBucket, IdentitySession
from app.systems.access.identity.provider_signout import best_effort_sign_out
from app.systems.access.identity.provider_user_cache import forget_provider_user
from app.systems.access.users.eligibility import is_active_account
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.manage.workspace.security_policy import effective_session_expiry

MAX_FACTOR_INVENTORY = 32


class DeviceRemovalError(SupabaseAuthUnavailable):
    """Provider factor removal failed after zero or more delete attempts."""

    def __init__(self, message: str, *, attempted: bool) -> None:
        super().__init__(message)
        self.attempted = attempted


class RecoveryNotAccepted(RuntimeError):
    """The supplied password or recovery code was not accepted."""


class PasswordIncorrect(RuntimeError):
    """The supplied password did not match the account."""


class NoVerifiedDevice(RuntimeError):
    """The account does not currently have a verified TOTP factor."""


class RecoveryCommandOnly(RuntimeError):
    """The cloud server admin recovers lost devices on the server."""


class PasswordRecentlyRecovered(RuntimeError):
    """Email password recovery ran without a later device or recovery-code check."""


class DeviceLinkInvalid(RuntimeError):
    """The confirmation link is invalid, expired, used or does not match an open wait."""


def no_store_error(
    status_code: int, code: str, message: str, *, retry_after: int | None = None
) -> HTTPException:
    headers = {"Cache-Control": "no-store"}
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    return HTTPException(
        status_code=status_code,
        detail={"code": code, "message": message},
        headers=headers,
    )


def record_recovery_event(
    db: Session,
    event_type: str,
    *,
    actor_id: UUID | None,
    subject_id: UUID,
    outcome: SecurityEventOutcome = SecurityEventOutcome.SUCCESS,
    reason: str | None = None,
    metadata: dict[str, object] | None = None,
    occurred_at: datetime | None = None,
) -> None:
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type=event_type,
            outcome=outcome,
            source="identity.device_recovery",
            operation_id=uuid7(),
            occurred_at=occurred_at or utc_now(),
            actor_id=actor_id,
            subject_id=subject_id,
            reason=reason,
            metadata=metadata or {},
        ),
    )


def remove_all_devices(
    db: Session,
    user: User,
    client: SupabaseAuthClient,
    *,
    allow_empty: bool = False,
) -> int:
    """Remove every factor of ``user`` at the sign-in service.

    The caller must hold the ``User`` row lock for the full operation and owns commit
    and rollback. On failure this raises ``DeviceRemovalError`` with ``attempted`` set
    so the caller can clear cached provider state without discarding the row it guards.
    """
    provider_id = user.supabase_user_id
    if provider_id is None:
        raise DeviceRemovalError("Missing provider identity", attempted=False)
    attempted = False
    try:
        factors = client.admin_list_factors(provider_id)
        if len(factors) > MAX_FACTOR_INVENTORY:
            raise DeviceRemovalError(
                "Factor inventory exceeds the admitted bound", attempted=False
            )
        if not factors:
            if not allow_empty:
                return 0
            started_at = observation_started_at()
            forget_provider_user(provider_id)
            record_observation(db, user.id, provider_id, False, started_at)
            return 0
        for factor_id in factors:
            attempted = True
            client.admin_delete_factor(provider_id, factor_id)
        started_at = observation_started_at()
        remaining = client.admin_list_factors(provider_id)
        if remaining:
            raise DeviceRemovalError("Factor removal is incomplete", attempted=True)
        forget_provider_user(provider_id)
        record_observation(db, user.id, provider_id, False, started_at)
        return len(factors)
    except DeviceRemovalError:
        if attempted:
            forget_provider_user(provider_id)
        raise
    except SupabaseAuthUnavailable as error:
        if attempted:
            forget_provider_user(provider_id)
        raise DeviceRemovalError("Unable to remove sign-in devices", attempted=attempted) from error


def record_unknown_observation_after_rollback(
    db: Session, user_id: UUID, provider_id: UUID
) -> None:
    """Store an unknown factor state after a partial provider removal rolled back."""
    try:
        commit_bound_observation(db, user_id, provider_id, None, observation_started_at())
    except SupabaseAuthUnavailable:
        pass


def check_login_budget(
    db: Session,
    user_id: UUID,
    email: str,
    policy: PlatformSettings,
    *,
    source: str | None,
    now: datetime,
) -> tuple[str, IdentityRateLimitBucket | None]:
    rate_limits.cleanup_expired_buckets(now_value=now)
    fingerprint = rate_limits.login_fingerprint(email, None)
    bucket = rate_limits.lock_bucket(db, fingerprint)
    retry = rate_limits.login_retry_after(
        db, bucket, now, policy, source=source, actor_id=user_id, identifier=email
    )
    if retry is not None:
        raise IdentityRateLimited("Too many attempts", retry_after=retry)
    return fingerprint, bucket


def check_dual_budgets(
    db: Session,
    user_id: UUID,
    email: str,
    policy: PlatformSettings,
    *,
    source: str | None,
    now: datetime,
) -> None:
    """Reject when either the MFA budget or the login account budget is blocked."""
    mfa_retry = rate_limits.mfa_verification_retry_after(user_id, source=source)
    rate_limits.cleanup_expired_buckets(now_value=now)
    fingerprint = rate_limits.login_fingerprint(email, None)
    bucket = rate_limits.lock_bucket(db, fingerprint)
    login_retry = rate_limits.login_retry_after(
        db, bucket, now, policy, source=source, actor_id=user_id, identifier=email
    )
    retries = [value for value in (mfa_retry, login_retry) if value is not None]
    if retries:
        raise IdentityRateLimited("Too many attempts", retry_after=max(retries))


def record_login_failure(
    db: Session,
    user_id: UUID,
    email: str,
    policy: PlatformSettings,
    *,
    source: str | None,
    now: datetime,
) -> None:
    """Release row locks, record one failure in the login budget and commit."""
    db.rollback()
    fingerprint = rate_limits.login_fingerprint(email, None)
    bucket = rate_limits.lock_bucket(db, fingerprint)
    rate_limits.record_attempt(
        db,
        fingerprint,
        bucket,
        now,
        policy=policy,
        login=True,
        source=source,
        actor_id=user_id,
        identifier=email,
    )
    db.commit()


def record_dual_failure(
    db: Session,
    user_id: UUID,
    email: str,
    policy: PlatformSettings,
    *,
    source: str | None,
    now: datetime,
    event_type: str | None = None,
    reason: str | None = None,
) -> None:
    """Release row locks, record one failure in both budgets, append event and commit."""
    db.rollback()
    rate_limits.record_mfa_failure(user_id, source=source)
    fingerprint = rate_limits.login_fingerprint(email, None)
    bucket = rate_limits.lock_bucket(db, fingerprint)
    rate_limits.record_attempt(
        db,
        fingerprint,
        bucket,
        now,
        policy=policy,
        login=True,
        source=source,
        actor_id=user_id,
        identifier=email,
    )
    if event_type is not None:
        record_recovery_event(
            db,
            event_type,
            actor_id=user_id,
            subject_id=user_id,
            outcome=SecurityEventOutcome.DENIED,
            reason=reason,
            occurred_at=now,
        )
    db.commit()


def clear_login_budget(db: Session, email: str) -> None:
    bucket = rate_limits.lock_bucket(db, rate_limits.login_fingerprint(email, None))
    if bucket is not None:
        db.delete(bucket)
    rate_limits.clear_login_account_budget(db, email)


def clear_mfa_account_budget(db: Session, user_id: UUID) -> None:
    bucket = rate_limits.lock_bucket(
        db, rate_limits.rate_limit_fingerprint("mfa-account", str(user_id), None)
    )
    if bucket is not None:
        db.delete(bucket)


def verify_password_only(
    client: SupabaseAuthClient, provider_id: UUID, email: str, password: str
) -> ProviderUser | None:
    """Confirm ``password`` at the sign-in service and always sign out the temporary session.

    It takes plain values, so no transaction is open during the network calls.
    """
    try:
        tokens = client.password_grant(email, password)
    except InvalidProviderCredentials:
        return None
    try:
        if tokens.user_id != provider_id:
            return None
        provider_user = client.get_user(tokens.access_token)
        if (
            provider_user.id != provider_id
            or provider_user.email != email
            or not provider_user.is_eligible()
        ):
            return None
        return provider_user
    except InvalidProviderCredentials:
        return None
    finally:
        best_effort_sign_out(client, tokens.access_token, scope="local")


def lock_active_user_and_session(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    policy: PlatformSettings,
    *,
    now: datetime,
) -> tuple[User, IdentitySession]:
    """Lock user then session and confirm both remain active."""
    user = db.scalar(
        select(User)
        .where(User.id == user_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    )
    session = db.get(IdentitySession, session_id, with_for_update=True, populate_existing=True)
    if (
        user is None
        or session is None
        or user.status != UserStatus.ACTIVE.value
        or user.supabase_user_id is None
        or not is_active_account(db, user, now=now)
        or session.user_id != user_id
        or session.provider_user_id != user.supabase_user_id
        or session.revoked_at is not None
        or effective_session_expiry(session, policy) <= now
    ):
        raise InvalidCredentials("Invalid credentials")
    return user, session

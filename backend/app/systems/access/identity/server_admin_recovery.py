"""Elevated-console recovery for the cloud server admin account."""

import secrets
import string
from dataclasses import dataclass
from typing import NoReturn
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.integrations.supabase_admin_accounts import set_password_by_administrator
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    SupabaseAuthUnavailable,
    get_supabase_auth_client,
)
from app.systems.access.identity.admin_recovery import LocalRecoveryError
from app.systems.access.identity.mfa_observations import (
    commit_bound_observation,
    observation_started_at,
    record_observation,
)
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.users.eligibility import is_active_account
from app.systems.access.users.models import PlatformOperator, User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import (
    SecurityEventPersistenceError,
    append_committed_security_event,
    append_security_event,
)


class ServerAdminRecoveryError(LocalRecoveryError):
    """A redacted refusal or truthful partial recovery outcome."""

    def __init__(
        self,
        message: str,
        *,
        sessions_revoked: bool | None = False,
        provider_factors_cleared: bool | None = False,
        recovery_email_requested: bool | None = False,
    ) -> None:
        super().__init__(message)
        self.sessions_revoked = sessions_revoked
        self.provider_factors_cleared = provider_factors_cleared
        self.recovery_email_requested = recovery_email_requested


@dataclass(frozen=True, slots=True)
class RecoveredServerAdmin:
    user_id: UUID


_PASSWORD_SYMBOLS = "!@#$%^&*()-_=+"


def _random_password() -> str:
    """Build a random ASCII secret (<= 72 bytes) with upper, lower, digit, and symbol."""
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice(_PASSWORD_SYMBOLS),
        *(
            secrets.choice(string.ascii_letters + string.digits + _PASSWORD_SYMBOLS)
            for _ in range(44)
        ),
    ]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def recover_server_admin(
    db: Session,
    *,
    local_invocation: bool,
    elevated: bool,
) -> RecoveredServerAdmin:
    """Revoke sessions, clear provider TOTP factors, and email recovery for the server admin."""

    if not local_invocation or not elevated:
        raise ServerAdminRecoveryError("Local elevated server admin recovery is required")
    if get_settings().deployment_mode != "cloud":
        raise ServerAdminRecoveryError("Cloud deployment mode is required")
    operation_id = uuid7()
    commit_started = False
    user_id: UUID | None = None
    try:
        user = _operator(db, lock=False)
        user_id = user.id
        provider_id, email = user.supabase_user_id, user.email
        assert provider_id is not None
        # Release the read transaction before provider I/O; recheck under lock below.
        db.rollback()
        provider = get_supabase_auth_client()
        provider_user = provider.get_admin_user(provider_id)
        if (
            provider_user.id != provider_id
            or provider_user.email != email
            or not provider_user.is_eligible(now=utc_now())
        ):
            raise ServerAdminRecoveryError("Provider server admin does not match")
        user = _operator(db, lock=True)
        if user.id != user_id:
            raise ServerAdminRecoveryError("Server admin account changed during recovery")
        _same_binding(user, provider_id, email)
        revoke_user_sessions(db, user_id, except_session_id=None)
        cutoff = utc_now()
        if user.tokens_valid_after is None or user.tokens_valid_after < cutoff:
            user.tokens_valid_after = cutoff
        append_security_event(
            db,
            _event(user_id, operation_id, SecurityEventOutcome.ATTEMPT, "local elevated recovery"),
            org_id=None,
        )
        record_observation(db, user_id, provider_id, None, observation_started_at())
        commit_started = True
        db.commit()
    except ServerAdminRecoveryError:
        db.rollback()
        raise
    except (InvalidProviderCredentials, SupabaseAuthUnavailable, SQLAlchemyError):
        db.rollback()
        if user_id is None:
            raise ServerAdminRecoveryError("Server admin recovery failed") from None
        _failure(
            user_id,
            operation_id,
            "Server admin session revocation could not be confirmed; rerun recovery",
            sessions_revoked=None if commit_started else False,
            factors_cleared=False,
            email_requested=False,
        )

    factors_cleared: bool | None = False
    email_requested: bool | None = False
    try:
        # Rotate the provider password before deleting factors so the old secret stops working.
        set_password_by_administrator(provider, provider_id, _random_password())
        factors_cleared = None
        for factor_id in provider.admin_list_factors(provider_id):
            provider.admin_delete_factor(provider_id, factor_id)
        started_at = observation_started_at()
        if provider.admin_list_factors(provider_id):
            factors_cleared = False
            raise ServerAdminRecoveryError("Provider factors remain; rerun recovery")
        factors_cleared = True
        user = _operator(db, lock=True)
        if user.id != user_id:
            raise ServerAdminRecoveryError("Server admin account changed during recovery")
        _same_binding(user, provider_id, email)
        revoke_user_sessions(db, user_id, except_session_id=None)
        if get_settings().deployment_mode == "cloud":
            from app.systems.access.device_recovery.waits import clear_recovery_state

            clear_recovery_state(db, user_id, reason="admin_reset", actor_id=user_id)
        db.commit()
        commit_bound_observation(db, user_id, provider_id, False, started_at)
        email_requested = None
        provider.request_recovery(email)
        email_requested = True
        from app.systems.access.device_recovery import waits

        waits.mark_password_recovery_requested(db, email, now=utc_now())
        append_committed_security_event(
            _event(
                user_id,
                operation_id,
                SecurityEventOutcome.SUCCESS,
                "server admin recovery complete",
            ),
            org_id=None,
        )
    except (
        ServerAdminRecoveryError,
        InvalidProviderCredentials,
        SupabaseAuthUnavailable,
        SecurityEventPersistenceError,
        SQLAlchemyError,
    ):
        db.rollback()
        if factors_cleared is not True:
            try:
                commit_bound_observation(db, user_id, provider_id, None, observation_started_at())
            except SupabaseAuthUnavailable:
                pass
        _failure(
            user_id,
            operation_id,
            "Server admin sessions revoked; recovery is incomplete; rerun recovery",
            sessions_revoked=True,
            factors_cleared=factors_cleared,
            email_requested=email_requested,
        )
    return RecoveredServerAdmin(user_id)


def _operator(db: Session, *, lock: bool) -> User:
    operator_ids = list(
        db.scalars(
            select(PlatformOperator.user_id)
            .order_by(PlatformOperator.id)
            .execution_options(populate_existing=True)
        ).all()
    )
    if len(operator_ids) != 1:
        raise ServerAdminRecoveryError("Exactly one server admin account is required")
    query = select(User).where(User.id == operator_ids[0]).execution_options(populate_existing=True)
    if lock:
        query = query.with_for_update(of=User)
    user = db.scalar(query)
    if (
        user is None
        or not is_active_account(db, user, now=utc_now())
        or user.status != UserStatus.ACTIVE.value
        or user.supabase_user_id is None
    ):
        raise ServerAdminRecoveryError("Server admin account is not active")
    return user


def _same_binding(user: User, provider_id: UUID, email: str) -> None:
    if user.supabase_user_id != provider_id or user.email != email:
        raise ServerAdminRecoveryError("Server admin binding changed during recovery")


def _event(
    user_id: UUID, operation_id: UUID, outcome: SecurityEventOutcome, reason: str
) -> SecurityEventIngestRequest:
    return SecurityEventIngestRequest(
        event_type="identity.server_admin_recovery",
        outcome=outcome,
        source="identity.server_admin_recovery",
        operation_id=operation_id,
        subject_id=user_id,
        reason=reason,
    )


def _failure(
    user_id: UUID,
    operation_id: UUID,
    message: str,
    *,
    sessions_revoked: bool | None,
    factors_cleared: bool | None,
    email_requested: bool | None,
) -> NoReturn:
    outcome = (
        SecurityEventOutcome.PARTIAL if sessions_revoked is True else SecurityEventOutcome.FAILURE
    )
    try:
        append_committed_security_event(
            _event(user_id, operation_id, outcome, message), org_id=None
        )
    except SecurityEventPersistenceError:
        message += "; security event persistence also failed"
    raise ServerAdminRecoveryError(
        message,
        sessions_revoked=sessions_revoked,
        provider_factors_cleared=factors_cleared,
        recovery_email_requested=email_requested,
    ) from None

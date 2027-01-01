"""Provider-backed MFA completion and application assurance requirements."""

from uuid import UUID

from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    InvalidProviderToken,
    ProviderAccessIdentity,
    ProviderFactor,
    ProviderUser,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
    has_verified_totp,
)
from app.core.integrations.supabase_mfa import SupabaseMfaClient, TotpEnrollment
from app.systems.access.identity import rate_limits
from app.systems.access.identity.contracts import IdentityRateLimited, InvalidCredentials
from app.systems.access.identity.mfa_observations import (
    commit_bound_observation,
    observation_started_at,
    record_activity,
    record_provider_observation,
)
from app.systems.access.identity.models import IdentitySession
from app.systems.access.identity.provider_signout import best_effort_sign_out
from app.systems.access.identity.provider_user_cache import forget_provider_user
from app.systems.access.identity.session_credentials import session_cipher
from app.systems.access.identity.session_revocation import (
    reconcile_session_cap,
    revoke_session,
    revoke_user_sessions,
)
from app.systems.access.users.eligibility import is_active_account
from app.systems.access.users.membership import eligible_memberships, is_platform_operator
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.security_policy import (
    effective_session_expiry,
    load_platform_policy,
    load_workspace_policy,
    mfa_enrollment_deadline,
    mfa_role_required,
    renewed_session_expiry,
)


class MFARequired(RuntimeError):
    """A live application session still requires signed provider AAL2."""


class MFAFactorUnavailable(RuntimeError):
    """The current provider identity has no matching TOTP factor."""


class LastFactorRequired(RuntimeError):
    """The cloud server admin cannot remove their only verified TOTP factor."""


def requires_mfa(
    profile: WorkspaceProfile | None, user: Membership | None, provider_user: ProviderUser
) -> bool:
    if has_verified_totp(provider_user):
        return True
    if profile is None or user is None or not mfa_role_required(profile, user.role):
        return False
    deadline = mfa_enrollment_deadline(profile, user.mfa_required_since)
    return deadline is None or deadline <= utc_now()


def mfa_status(
    db: Session, user: User, access_token: str, client: SupabaseAuthClient,
    *, org_id: UUID | None = None,
) -> dict[str, object]:
    claims = client.verify_access_token(access_token)
    if claims.user_id != user.supabase_user_id:
        raise InvalidCredentials("Invalid credentials")
    started_at = observation_started_at()
    provider_user = _provider_actor(client, access_token, user)
    db.refresh(user)
    session = db.scalar(
        select(IdentitySession)
        .where(
            IdentitySession.provider_session_id == claims.session_id,
            IdentitySession.user_id == user.id,
        )
        .execution_options(populate_existing=True)
    )
    timestamp = utc_now()
    if (
        user.supabase_user_id != claims.user_id
        or user.status != UserStatus.ACTIVE.value
        or not is_active_account(db, user, now=timestamp)
        or session is None
        or not _same_session(claims, session)
        or session.revoked_at is not None
        or effective_session_expiry(session, load_platform_policy(db)) <= timestamp
        or claims.expires_at <= timestamp
        or (user.tokens_valid_after is not None and claims.issued_at < user.tokens_valid_after)
    ):
        raise InvalidCredentials("Invalid credentials")
    policy, membership = (
        _session_requirement(db, session, org_id) if session else (None, None)
    )
    policy_required = bool(policy and membership and mfa_role_required(policy, membership.role))
    since = membership.mfa_required_since if policy_required and membership else None
    recovery_codes_left: int | None = None
    recovery: dict[str, object] | None = None
    if get_settings().deployment_mode == "cloud":
        from app.systems.access.device_recovery.codes import codes_left
        from app.systems.access.device_recovery.waits import current_wait_summary

        recovery_codes_left = codes_left(db, user.id)
        recovery = current_wait_summary(db, user.id, now=timestamp)
    result = {
        "user_id": user.id,
        "assurance_level": claims.assurance_level,
        "required": requires_mfa(policy, membership, provider_user),
        "policy_required": policy_required,
        "required_since": since,
        "enrollment_deadline": mfa_enrollment_deadline(policy, since) if policy else None,
        "factors": [
            {"id": factor.id, "factor_type": factor.factor_type, "status": factor.status}
            for factor in provider_user.factors
        ],
        "recovery_codes_left": recovery_codes_left,
        "recovery": recovery,
    }
    try:
        record_provider_observation(db, user.id, provider_user, started_at)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise SupabaseAuthUnavailable("Unable to persist MFA observation") from error
    return result


def enroll_factor(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    presented_access: str,
    client: SupabaseAuthClient,
    *,
    friendly_name: str | None = None,
) -> TotpEnrollment:
    user, _, current_access, presented = _locked_context(
        db, user_id, session_id, presented_access, client
    )
    started_at = observation_started_at()
    provider_user = _provider_actor(client, current_access, user)
    if (
        any(factor.status == "verified" for factor in provider_user.factors)
        and presented.assurance_level != "aal2"
    ):
        raise MFARequired("Multi-factor authentication is required")
    mfa = SupabaseMfaClient(client)
    # Remove any abandoned unverified TOTP factors (e.g. after a reload mid-setup)
    # so GoTrue does not reject the new enrollment with a friendly-name conflict.
    for stale in provider_user.factors:
        if stale.factor_type == "totp" and stale.status != "verified":
            try:
                mfa.unenroll(current_access, stale.id)
            except (InvalidProviderCredentials, SupabaseAuthUnavailable):
                pass
    enrollment = mfa.enroll_totp(current_access, friendly_name=friendly_name)
    try:
        _record(db, user_id, "enrolled")
        record_provider_observation(db, user_id, provider_user, started_at)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        # The secret has not left this process, so this new factor is still unverified.
        try:
            mfa.unenroll(current_access, enrollment.id)
        except (InvalidProviderCredentials, SupabaseAuthUnavailable):
            pass
        raise SupabaseAuthUnavailable("Unable to finish MFA enrollment") from error
    return enrollment


def verify_factor(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    factor_id: UUID,
    code: str,
    presented_access: str,
    client: SupabaseAuthClient,
    *,
    source: str | None = None,
) -> str:
    access, _ = verify_factor_with_codes(
        db, user_id, session_id, factor_id, code, presented_access, client, source=source
    )
    return access


def verify_factor_with_codes(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    factor_id: UUID,
    code: str,
    presented_access: str,
    client: SupabaseAuthClient,
    *,
    source: str | None = None,
) -> tuple[str, list[str] | None]:
    user, session, current_access, _ = _locked_context(
        db, user_id, session_id, presented_access, client
    )
    before_provider = _provider_actor(client, current_access, user)
    target_factor = _factor(before_provider, factor_id)
    was_first_device = not has_verified_totp(before_provider)
    factor_was_unverified = target_factor.status != "verified"
    retry_after = rate_limits.mfa_verification_retry_after(user_id, source=source)
    if retry_after is not None:
        raise IdentityRateLimited("Too many attempts", retry_after=retry_after)
    before_policy, membership = _session_requirement(db, session)
    current_claims = client.verify_access_token(current_access)
    was_blocked = current_claims.assurance_level == "aal1" and requires_mfa(
        before_policy, membership, before_provider
    )
    try:
        tokens = SupabaseMfaClient(client).challenge_and_verify(current_access, factor_id, code)
    except InvalidProviderCredentials:
        rate_limits.record_mfa_failure(user_id, source=source)
        raise
    # A factor verified through Slate Operations requires AAL2 from every session at once.
    forget_provider_user(tokens.user_id)
    try:
        claims = client.verify_access_token(tokens.access_token)
        if (
            tokens.user_id != session.provider_user_id
            or not _same_session(claims, session)
            or claims.assurance_level != "aal2"
        ):
            raise InvalidProviderToken("Invalid MFA result")
    except InvalidProviderToken as error:
        _invalidate_after_rotation(db, user_id, session_id, client, current_access)
        raise SupabaseAuthUnavailable("Unable to confirm MFA verification") from error
    started_at = observation_started_at()
    try:
        after_provider = _provider_actor(client, tokens.access_token, user)
        if not has_verified_totp(after_provider):
            raise SupabaseAuthUnavailable("Unable to confirm MFA verification")
    except (InvalidCredentials, SupabaseAuthUnavailable) as error:
        _invalidate_after_rotation(db, user_id, session_id, client, tokens.access_token)
        raise SupabaseAuthUnavailable("Unable to confirm MFA verification") from error
    timestamp = utc_now()
    try:
        policy = load_platform_policy(db)
    except SupabaseAuthUnavailable:
        _invalidate_after_rotation(db, user_id, session_id, client, tokens.access_token)
        raise
    if effective_session_expiry(session, policy) <= timestamp:
        _invalidate_after_rotation(db, user_id, session_id, client, tokens.access_token)
        raise InvalidCredentials("Invalid credentials")
    recovery_codes: list[str] | None = None
    try:
        cipher = session_cipher()
        session.provider_access_token_encrypted = cipher.encrypt(
            tokens.access_token.encode()
        ).decode()
        session.provider_refresh_token_encrypted = cipher.encrypt(
            tokens.refresh_token.encode()
        ).decode()
        session.refreshed_at = timestamp
        session.expires_at = renewed_session_expiry(session, policy, timestamp)
        if was_blocked:
            reconcile_session_cap(db, user.id, session.id, policy, now=timestamp)
        bucket = rate_limits.lock_bucket(
            db, rate_limits.rate_limit_fingerprint("mfa-account", str(user_id), None)
        )
        if bucket is not None:
            db.delete(bucket)
        _record(db, user_id, "verified")
        record_provider_observation(db, user_id, after_provider, started_at)
        record_activity(db, user_id, after_provider.id, timestamp)
        if get_settings().deployment_mode == "cloud":
            from app.systems.access.device_recovery.codes import replace_codes
            from app.systems.access.device_recovery.waits import stop_open_wait
            from app.systems.access.identity.mfa_observations import clear_password_recovered

            clear_password_recovered(db, user_id)
            stop_open_wait(
                db, user_id, reason="new_device" if factor_was_unverified else "device_used",
                actor_id=user_id, now=timestamp,
            )
            if was_first_device:
                recovery_codes = replace_codes(db, user_id, now=timestamp)
        db.commit()
    except (SQLAlchemyError, SupabaseAuthUnavailable) as error:
        _invalidate_after_rotation(db, user_id, session_id, client, tokens.access_token)
        raise SupabaseAuthUnavailable("Unable to persist MFA verification") from error
    return tokens.access_token, recovery_codes


def _session_requirement(
    db: Session, session: IdentitySession, org_id: UUID | None = None,
) -> tuple[WorkspaceProfile | None, Membership | None]:
    # The organization the client is entering (X-Org), else the session's saved one.
    target = org_id or session.active_org_id
    membership = next((row for row in eligible_memberships(db, session.user_id)
                       if row.org_id == target), None)
    policy = load_workspace_policy(db, org_id=membership.org_id) if membership else None
    return policy, membership


def unenroll_factor(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    factor_id: UUID,
    presented_access: str,
    client: SupabaseAuthClient,
    *,
    unverified_only: bool = False,
) -> bool:
    user, _, current_access, presented = _locked_context(
        db, user_id, session_id, presented_access, client
    )
    provider_user = _provider_actor(client, current_access, user)
    factor = _factor(provider_user, factor_id)
    verified = factor.status == "verified"
    if unverified_only and verified:
        return False
    if verified and presented.assurance_level != "aal2":
        raise MFARequired("Multi-factor authentication is required")
    if (
        verified
        and get_settings().deployment_mode == "cloud"
        and is_platform_operator(db, user_id)
        and sum(
            1
            for item in provider_user.factors
            if item.factor_type == "totp" and item.status == "verified"
        )
        <= 1
    ):
        raise LastFactorRequired("Add another two-step device before you remove this one")
    provider_id = user.supabase_user_id
    assert provider_id is not None
    SupabaseMfaClient(client).unenroll(current_access, factor_id)
    forget_provider_user(provider_id)
    started_at = observation_started_at()
    if verified:
        revoke_user_sessions(db, user_id, except_session_id=None)
        remaining_verified = sum(
            1
            for item in provider_user.factors
            if item.factor_type == "totp" and item.status == "verified" and item.id != factor_id
        )
        if remaining_verified == 0 and get_settings().deployment_mode == "cloud":
            from app.systems.access.device_recovery.waits import clear_recovery_state

            clear_recovery_state(db, user_id, reason="device_removed", actor_id=user_id)
    try:
        _record(db, user_id, "removed" if verified else "cancelled")
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        if verified:
            try:
                revoke_user_sessions(db, user_id, except_session_id=None)
                _record(db, user_id, "removal_incomplete", SecurityEventOutcome.PARTIAL)
                db.commit()
            except SQLAlchemyError:
                db.rollback()
            best_effort_sign_out(client, current_access, scope="global")
        raise SupabaseAuthUnavailable("Unable to persist MFA removal") from error
    commit_bound_observation(db, user_id, provider_id, None, started_at)
    return verified


def _locked_context(
    db: Session, user_id: UUID, session_id: UUID, presented_access: str, client: SupabaseAuthClient
) -> tuple[User, IdentitySession, str, ProviderAccessIdentity]:
    # The user lock orders factor verification/removal across different local sessions.
    # The session lock also orders token rotation against the existing refresh path.
    user = db.scalar(
        select(User)
        .where(User.id == user_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    )
    session = db.get(IdentitySession, session_id, with_for_update=True, populate_existing=True)
    timestamp = utc_now()
    policy = load_platform_policy(db)
    if (
        user is None
        or session is None
        or user.status != UserStatus.ACTIVE.value
        or not is_active_account(db, user, now=timestamp)
        or session.user_id != user_id
        or session.provider_user_id != user.supabase_user_id
        or session.revoked_at is not None
        or effective_session_expiry(session, policy) <= timestamp
        or session.provider_session_id is None
        or not session.provider_access_token_encrypted
    ):
        raise InvalidCredentials("Invalid credentials")
    presented = client.verify_access_token(presented_access)
    if not _same_session(presented, session):
        raise InvalidCredentials("Invalid credentials")
    cutoff = user.tokens_valid_after
    if cutoff is not None and presented.issued_at < cutoff:
        raise InvalidCredentials("Invalid credentials")
    try:
        access = session_cipher().decrypt(session.provider_access_token_encrypted.encode()).decode()
    except (InvalidToken, UnicodeDecodeError) as error:
        raise InvalidCredentials("Invalid credentials") from error
    current = client.verify_access_token(access)
    if not _same_session(current, session):
        raise InvalidCredentials("Invalid credentials")
    return user, session, access, presented


def _same_session(claims: ProviderAccessIdentity, session: IdentitySession) -> bool:
    return (
        claims.user_id == session.provider_user_id
        and claims.session_id == session.provider_session_id
    )


def _provider_actor(client: SupabaseAuthClient, access: str, user: User) -> ProviderUser:
    try:
        provider_user = client.get_user(access)
    except InvalidProviderCredentials as error:
        raise InvalidCredentials("Invalid credentials") from error
    if provider_user.id != user.supabase_user_id or not provider_user.is_eligible():
        raise InvalidCredentials("Invalid credentials")
    return provider_user


def _factor(provider_user: ProviderUser, factor_id: UUID) -> ProviderFactor:
    for factor in provider_user.factors:
        if factor.id == factor_id and factor.factor_type == "totp":
            return factor
    raise MFAFactorUnavailable("MFA factor is unavailable")


def _record(
    db: Session,
    user_id: UUID,
    action: str,
    outcome: SecurityEventOutcome = SecurityEventOutcome.SUCCESS,
) -> None:
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type=f"identity.mfa.{action}",
            outcome=outcome,
            source="identity.mfa",
            operation_id=uuid7(),
            actor_id=user_id,
            subject_id=user_id,
            reason=f"TOTP factor {action}",
        ),
    )


def _invalidate_after_rotation(
    db: Session, user_id: UUID, session_id: UUID, client: SupabaseAuthClient, access: str
) -> None:
    db.rollback()
    try:
        revoke_session(db, session_id, user_id)
        db.commit()
    except SQLAlchemyError:
        db.rollback()
    # Provider invalidation is independent if the local database remains unavailable.
    best_effort_sign_out(client, access, scope="local")

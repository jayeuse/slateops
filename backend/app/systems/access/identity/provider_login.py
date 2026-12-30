"""Provider password verification with the application's durable admission budget."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.normalization import normalize_email, normalize_username
from app.core.base_model import utc_now
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    InvalidProviderToken,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
)
from app.systems.access.identity import rate_limits
from app.systems.access.identity.contracts import (
    IdentityRateLimited,
    InvalidCredentials,
    IssuedSession,
)
from app.systems.access.identity.models import IdentitySession
from app.systems.access.identity.provider_sessions import admit_provider_session
from app.systems.access.identity.provider_signout import best_effort_sign_out
from app.systems.access.users.models import User
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.audit.security_failures import (
    append_representative_failure,
    canonical_source,
)
from app.systems.manage.workspace.security_policy import load_platform_policy


def _account_id(db: Session, email: str) -> UUID | None:
    """The local account that an attempt names, or ``None``; never part of the answer."""

    try:
        normalized = normalize_email(email)
    except ValueError:
        return None
    return db.scalar(select(User.id).where(User.email == normalized))


def _attempt(db: Session, login: str) -> tuple[str, UUID | None]:
    """The identifier of an attempt and its local account (REQ-0024: email or username).

    A username names its account's email, so the provider sign-in and every login budget
    use that email: alternating the two forms never doubles an account's budget. An unknown
    username stays its own identifier and still reaches the provider, so it costs and
    answers the same as a wrong password. One lookup runs for every attempt.
    """
    if "@" in login:
        return login, _account_id(db, login)
    row = db.execute(
        select(User.id, User.email).where(User.username == normalize_username(login))
    ).first()
    return (login, None) if row is None else (str(row[1]), row[0])


def _append_failure(
    db: Session,
    source: str | None,
    timestamp: datetime,
    subject_id: UUID | None,
    user_agent: str | None,
) -> None:
    # The attempt is unauthenticated: the account is the subject, never the actor.
    append_representative_failure(
        db,
        "identity.sign_in_failure",
        source,
        now=timestamp,
        subject_id=subject_id,
        user_agent=user_agent,
    )


def login_with_provider(
    db: Session,
    email: str,
    password: str,
    client: SupabaseAuthClient,
    *,
    source: str | None = None,
    user_agent: str | None = None,
    now: datetime | None = None,
    enforce_rate_limit: bool = True,
) -> IssuedSession:
    """Exchange a password, then admit only a bound local user and provider session."""

    timestamp = now or utc_now()
    policy = load_platform_policy(db)
    # Every attempt runs this one lookup, so known and unknown names cost the same.
    email, subject_id = _attempt(db, email)
    fingerprint: str | None = None
    bucket = None
    if enforce_rate_limit:
        rate_limits.cleanup_expired_buckets(now_value=timestamp)
        fingerprint = rate_limits.login_fingerprint(email, source)
        bucket = rate_limits.lock_bucket(db, fingerprint)
        retry_after = rate_limits.login_retry_after(
            db, bucket, timestamp, policy, source=source, identifier=email, source_budget=True,
            subject_id=subject_id,
        )
        if retry_after is not None:
            raise IdentityRateLimited("Too many attempts", retry_after=retry_after)
    try:
        tokens = client.password_grant(email, password)
    except InvalidProviderCredentials as error:
        if fingerprint is not None:
            rate_limits.record_attempt(
                db,
                fingerprint,
                bucket,
                timestamp,
                policy=policy,
                login=True,
                source=source,
                identifier=email,
                source_budget=True,
                subject_id=subject_id,
            )
        _append_failure(db, source, timestamp, subject_id, user_agent)
        raise InvalidCredentials("Invalid credentials") from error
    try:
        issued = admit_provider_session(
            db,
            tokens,
            client,
            user_agent=user_agent,
            ip_address=canonical_source(source),
            complete_device_recovery=True,
        )
    except InvalidCredentials:
        if fingerprint is not None:
            rate_limits.record_attempt(
                db,
                fingerprint,
                bucket,
                timestamp,
                policy=policy,
                login=True,
                source=source,
                identifier=email,
                source_budget=True,
                subject_id=subject_id,
            )
        best_effort_sign_out(client, tokens.access_token, scope="local")
        _append_failure(db, source, timestamp, subject_id, user_agent)
        raise
    except InvalidProviderToken as error:
        raise SupabaseAuthUnavailable("Supabase Auth returned an invalid session") from error
    if bucket is not None:
        db.delete(bucket)
    if enforce_rate_limit:
        rate_limits.clear_login_account_budget(db, email)
    session = db.get(IdentitySession, issued.session_id)
    if session is None:
        raise SupabaseAuthUnavailable("Admitted identity is unavailable")
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="identity.sign_in",
            outcome="success",
            source="identity.login",
            operation_id=uuid7(),
            occurred_at=timestamp,
            actor_id=session.user_id,
            subject_id=session.user_id,
            metadata={"ip_address": canonical_source(source)},
        ),
    )
    return issued

"""Completion and cleanup helpers for cloud account registrations."""

import re
from datetime import datetime
from unicodedata import normalize
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.common.normalization import normalize_email, parse_uuid
from app.core.base_model import utc_now
from app.core.integrations.supabase_auth import (
    ProviderTokens,
    ProviderUser,
    SupabaseAuthClient,
)
from app.systems.access.identity.mfa_observations import initialize_observation
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.users.coordination import InvitationError
from app.systems.access.users.invitation_provider import INVITATION_LIFETIME
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event

REGISTRATION_EVENT = "identity.registration"
REGISTRATION_SOURCE = "identity.registration"
_USERNAME_MAX_LENGTH = 40
_MAX_LOCK_RETRIES = 3
_MAX_USERNAME_ATTEMPTS = 20
_USERNAME_MIN_LENGTH = 3
_NON_USERNAME = re.compile(r"[^a-z0-9]+")


def username_from_name(name: str) -> str:
    """A name that sign-in accepts: ASCII letters, digits and hyphens, or ``person``."""

    ascii_name = normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    cleaned = _NON_USERNAME.sub("-", ascii_name).strip("-")[:_USERNAME_MAX_LENGTH].strip("-")
    return cleaned if len(cleaned) >= _USERNAME_MIN_LENGTH else "person"


def _username_candidate(base: str, attempt: int) -> str:
    if attempt == 0:
        return base
    suffix = f"-{attempt + 1}"
    return f"{base[: _USERNAME_MAX_LENGTH - len(suffix)]}{suffix}"


def _constraint_name(error: IntegrityError) -> str | None:
    orig = getattr(error, "orig", None)
    diag = getattr(orig, "diag", None)
    return getattr(diag, "constraint_name", None)


def _registration_matches_provider(
    reg: AccountRegistration | None,
    *,
    provider_user: ProviderUser,
    email: str,
    now: datetime,
) -> bool:
    return (
        isinstance(reg, AccountRegistration)
        and reg.sent_at is not None
        and reg.sent_at > now - INVITATION_LIFETIME
        and reg.supabase_user_id == provider_user.id
        and reg.email == email
    )


def _create_user_with_free_username(
    db: Session,
    *,
    reg: AccountRegistration,
    provider_user_id: UUID,
    now: datetime,
) -> User:
    base = username_from_name(reg.name)
    for attempt in range(_MAX_USERNAME_ATTEMPTS):
        candidate = _username_candidate(base, attempt)
        if db.scalar(select(User.id).where(User.username == candidate).limit(1)) is not None:
            continue
        user = User(
            id=reg.id,
            email=reg.email,
            supabase_user_id=provider_user_id,
            username=candidate,
            display_name=reg.name,
            status=UserStatus.ACTIVE.value,
            terms_version=reg.terms_version,
            terms_accepted_at=now if reg.terms_version is not None else None,
        )
        try:
            with db.begin_nested():
                db.add(user)
                db.flush()
            return user
        except IntegrityError as error:
            if _constraint_name(error) != "uq_users_username":
                raise
    fallback = f"{base[: _USERNAME_MAX_LENGTH - 13]}-{uuid4().hex[:12]}"
    user = User(
        id=reg.id,
        email=reg.email,
        supabase_user_id=provider_user_id,
        username=fallback,
        display_name=reg.name,
        status=UserStatus.ACTIVE.value,
        terms_version=reg.terms_version,
        terms_accepted_at=now if reg.terms_version is not None else None,
    )
    db.add(user)
    db.flush()
    return user


def complete_registration(
    db: Session,
    tokens: ProviderTokens,
    provider_user: ProviderUser,
    password: str,
    client: SupabaseAuthClient,
) -> bool:
    """Finish a sent registration link if it matches ``provider_user``; return False if absent."""

    operation_id = parse_uuid(provider_user.app_metadata.get("slateops_invitation_operation_id"))
    user_marker = provider_user.app_metadata.get("slateops_user_id")
    if operation_id is None or not isinstance(user_marker, str) or provider_user.email is None:
        return False
    try:
        email = normalize_email(provider_user.email)
    except ValueError:
        return False
    now = utc_now()
    reg = db.scalar(
        select(AccountRegistration).where(
            AccountRegistration.provider_operation_id == operation_id
        )
    )
    if not _registration_matches_provider(reg, provider_user=provider_user, email=email, now=now):
        return False
    assert reg is not None
    existing_user = db.scalar(select(User).where(User.email == email))
    expected_user_id = existing_user.id if existing_user is not None else reg.id
    if (
        (existing_user is not None and (
            existing_user.is_deleted or existing_user.status != UserStatus.PENDING.value
        ))
        or user_marker != str(expected_user_id)
    ):
        raise InvitationError("Invitation token is invalid")
    db.rollback()

    updated = client.update_password(tokens.access_token, password)
    if updated.id != provider_user.id:
        raise InvitationError("Invitation token is invalid")

    for _ in range(_MAX_LOCK_RETRIES):
        code_id = db.scalar(
            select(AccountRegistration.code_id).where(
                AccountRegistration.provider_operation_id == operation_id
            )
        )
        code_row = (
            db.scalar(
                select(RegistrationCode)
                .where(RegistrationCode.id == code_id)
                .execution_options(populate_existing=True)
                .with_for_update()
            )
            if code_id is not None
            else None
        )
        locked = db.scalar(
            select(AccountRegistration)
            .where(AccountRegistration.provider_operation_id == operation_id)
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        now = utc_now()
        if locked is None or not _registration_matches_provider(
            locked, provider_user=provider_user, email=email, now=now
        ):
            db.rollback()
            raise InvitationError("Invitation token is invalid")
        if locked.code_id != code_id:
            db.rollback()
            continue
        account = db.scalar(
            select(User)
            .where(User.email == email)
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        if account is not None:
            if (
                account.is_deleted
                or account.status != UserStatus.PENDING.value
                or user_marker != str(account.id)
            ):
                db.rollback()
                raise InvitationError("Invitation token is invalid")
            account.status = UserStatus.ACTIVE.value
            account.supabase_user_id = provider_user.id
            account.display_name = locked.name
            if locked.terms_version is not None:
                account.terms_version = locked.terms_version
                account.terms_accepted_at = now
            user = account
        else:
            if user_marker != str(locked.id):
                db.rollback()
                raise InvitationError("Invitation token is invalid")
            user = _create_user_with_free_username(
                db, reg=locked, provider_user_id=provider_user.id, now=now
            )
        initialize_observation(db, user.id)
        if code_row is not None:
            code_row.used_count += 1
        db.delete(locked)
        append_security_event(
            db,
            SecurityEventIngestRequest(
                event_type=REGISTRATION_EVENT,
                outcome=SecurityEventOutcome.SUCCESS,
                source=REGISTRATION_SOURCE,
                operation_id=operation_id,
                actor_id=user.id,
                subject_id=user.id,
            ),
            org_id=None,
        )
        db.commit()
        return True
    db.rollback()
    raise InvitationError("Invitation token is invalid")


def end_waiting_registration(db: Session, email: str) -> bool:
    """Remove a waiting registration of ``email``, so that its link no longer works.

    The caller commits, and then clears the sign-in account of the address.
    """

    row = db.scalar(
        select(AccountRegistration)
        .where(AccountRegistration.email == normalize_email(email))
        .execution_options(populate_existing=True)
        .with_for_update()
    )
    if row is None:
        return False
    db.delete(row)
    db.flush()
    return True

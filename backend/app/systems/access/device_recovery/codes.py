"""Generation, keyed hashing, replacement and single-use consumption of recovery codes."""

import re
import secrets
from datetime import datetime
from hmac import digest as hmac_digest
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.integrations.supabase_auth import SupabaseAuthClient, has_verified_totp
from app.systems.access.device_recovery.devices import (
    DeviceRemovalError,
    NoVerifiedDevice,
    PasswordIncorrect,
    RecoveryNotAccepted,
    check_dual_budgets,
    check_login_budget,
    clear_login_budget,
    clear_mfa_account_budget,
    lock_active_user_and_session,
    record_dual_failure,
    record_login_failure,
    record_recovery_event,
    record_unknown_observation_after_rollback,
    remove_all_devices,
    verify_password_only,
)
from app.systems.access.device_recovery.models import IdentityRecoveryCode
from app.systems.access.identity.contracts import InvalidCredentials
from app.systems.access.identity.mfa import MFARequired
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.users.models import User
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.workspace.security_policy import load_platform_policy

# Same 31 unambiguous characters as registration codes (omits 0, O, 1, I, L).
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CODE_LENGTH = 10
RECOVERY_CODE_COUNT = 10
_SEPARATOR_PATTERN = re.compile(r"[\s-]+")


def format_code(normalized: str) -> str:
    return f"{normalized[0:5]}-{normalized[5:10]}"


def normalize_code(raw: str) -> str:
    cleaned = _SEPARATOR_PATTERN.sub("", raw).upper()
    if len(cleaned) != CODE_LENGTH or any(char not in CODE_ALPHABET for char in cleaned):
        raise ValueError("Invalid recovery code")
    return cleaned


def hash_code(user_id: UUID, raw: str) -> str:
    normalized = normalize_code(raw)
    secret = get_settings().security_event_server_key.get_secret_value().encode("utf-8")
    content = (
        b"slateops:recovery-code:v1:"
        + str(user_id).encode("ascii")
        + b":"
        + normalized.encode("ascii")
    )
    return hmac_digest(secret, content, "sha256").hex()


def generate_codes(count: int = RECOVERY_CODE_COUNT) -> list[str]:
    generated: list[str] = []
    seen: set[str] = set()
    while len(generated) < count:
        raw = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
        if raw in seen:
            continue
        seen.add(raw)
        generated.append(format_code(raw))
    return generated


def codes_left(db: Session, user_id: UUID) -> int:
    count = db.scalar(
        select(func.count())
        .select_from(IdentityRecoveryCode)
        .where(
            IdentityRecoveryCode.user_id == user_id,
            IdentityRecoveryCode.used_at.is_(None),
        )
    )
    return int(count or 0)


def delete_codes(db: Session, user_id: UUID) -> int:
    """Delete all recovery codes of ``user_id`` without committing (caller holds user lock)."""
    rows = list(
        db.scalars(
            select(IdentityRecoveryCode)
            .where(IdentityRecoveryCode.user_id == user_id)
            .order_by(IdentityRecoveryCode.id)
        ).all()
    )
    for row in rows:
        db.delete(row)
    return len(rows)


def replace_codes(
    db: Session, user_id: UUID, *, now: datetime | None = None
) -> list[str]:
    """Replace every recovery code of ``user_id`` with 10 fresh codes without committing.

    Caller holds the ``User`` row lock.
    """
    timestamp = now or utc_now()
    delete_codes(db, user_id)
    db.flush()
    plaintext = generate_codes(RECOVERY_CODE_COUNT)
    for code in plaintext:
        db.add(
            IdentityRecoveryCode(
                user_id=user_id,
                code_hash=hash_code(user_id, code),
                created_at=timestamp,
                used_at=None,
            )
        )
    record_recovery_event(
        db,
        "identity.recovery_codes.created",
        actor_id=user_id,
        subject_id=user_id,
        metadata={"count": len(plaintext)},
        occurred_at=timestamp,
    )
    return plaintext


def find_unused_code(
    db: Session, user_id: UUID, raw_code: str, *, for_update: bool = False
) -> IdentityRecoveryCode | None:
    try:
        digest = hash_code(user_id, raw_code)
    except ValueError:
        return None
    stmt = select(IdentityRecoveryCode).where(
        IdentityRecoveryCode.user_id == user_id,
        IdentityRecoveryCode.code_hash == digest,
        IdentityRecoveryCode.used_at.is_(None),
    )
    if for_update:
        stmt = stmt.execution_options(populate_existing=True).with_for_update(
            of=IdentityRecoveryCode
        )
    return db.scalar(stmt)


def regenerate_recovery_codes(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    assurance_level: str,
    password: str,
    client: SupabaseAuthClient,
    *,
    source: str | None,
) -> list[str]:
    """Issue 10 fresh recovery codes from an AAL2 session after checking the password."""
    if assurance_level != "aal2":
        raise MFARequired("Complete multi-factor authentication to continue")
    timestamp = utc_now()
    policy = load_platform_policy(db)
    user = db.get(User, user_id, populate_existing=True)
    if user is None or user.supabase_user_id is None:
        raise InvalidCredentials("Invalid credentials")
    provider_id, email = user.supabase_user_id, user.email
    check_login_budget(db, user_id, email, policy, source=source, now=timestamp)
    db.rollback()
    provider_user = verify_password_only(client, provider_id, email, password)
    if provider_user is None:
        record_login_failure(db, user_id, email, policy, source=source, now=timestamp)
        raise PasswordIncorrect("The password is not correct.")
    locked_user, _ = lock_active_user_and_session(db, user_id, session_id, policy, now=timestamp)
    if locked_user.email != email or locked_user.supabase_user_id != provider_id:
        raise InvalidCredentials("Invalid credentials")
    if not has_verified_totp(provider_user):
        raise NoVerifiedDevice("Add a sign-in device first.")
    codes = replace_codes(db, user_id, now=timestamp)
    clear_login_budget(db, email)
    db.commit()
    return codes


def use_recovery_code(
    db: Session,
    user_id: UUID,
    session_id: UUID,
    password: str,
    raw_code: str,
    client: SupabaseAuthClient,
    *,
    source: str | None,
) -> None:
    """Verify password and one unused code, remove all devices and end other sessions."""
    from app.systems.access.device_recovery.waits import stop_open_wait

    timestamp = utc_now()
    policy = load_platform_policy(db)
    user = db.get(User, user_id, populate_existing=True)
    if user is None or user.supabase_user_id is None:
        raise InvalidCredentials("Invalid credentials")
    provider_id, email = user.supabase_user_id, user.email
    check_dual_budgets(db, user_id, email, policy, source=source, now=timestamp)
    # Release read transaction before calling the sign-in service.
    db.rollback()
    provider_user = verify_password_only(client, provider_id, email, password)
    if provider_user is None:
        record_dual_failure(
            db,
            user_id,
            email,
            policy,
            source=source,
            now=timestamp,
            event_type="identity.recovery_codes.used",
            reason="not_accepted",
        )
        raise RecoveryNotAccepted("The password or the code is not correct.")
    if not has_verified_totp(provider_user):
        record_dual_failure(
            db,
            user_id,
            email,
            policy,
            source=source,
            now=timestamp,
            event_type="identity.recovery_codes.used",
            reason="not_accepted",
        )
        raise RecoveryNotAccepted("The password or the code is not correct.")
    locked_user, _ = lock_active_user_and_session(db, user_id, session_id, policy, now=timestamp)
    if locked_user.email != email or locked_user.supabase_user_id != provider_id:
        raise InvalidCredentials("Invalid credentials")
    code_row = find_unused_code(db, user_id, raw_code, for_update=True)
    if code_row is None:
        record_dual_failure(
            db,
            user_id,
            email,
            policy,
            source=source,
            now=timestamp,
            event_type="identity.recovery_codes.used",
            reason="not_accepted",
        )
        raise RecoveryNotAccepted("The password or the code is not correct.")
    try:
        removed = remove_all_devices(db, locked_user, client, allow_empty=False)
    except DeviceRemovalError as error:
        db.rollback()
        if error.attempted:
            record_unknown_observation_after_rollback(db, user_id, provider_id)
        raise
    if removed == 0:
        record_dual_failure(
            db,
            user_id,
            email,
            policy,
            source=source,
            now=timestamp,
            event_type="identity.recovery_codes.used",
            reason="not_accepted",
        )
        raise RecoveryNotAccepted("The password or the code is not correct.")
    code_row.used_at = timestamp
    stop_open_wait(db, user_id, reason="recovery_code_used", actor_id=user_id, now=timestamp)
    revoked = revoke_user_sessions(db, user_id, except_session_id=session_id, now=timestamp)
    clear_mfa_account_budget(db, user_id)
    clear_login_budget(db, email)
    record_recovery_event(
        db,
        "identity.recovery_codes.used",
        actor_id=user_id,
        subject_id=user_id,
        outcome=SecurityEventOutcome.SUCCESS,
        metadata={"removed_factors": removed, "revoked_sessions": revoked},
        occurred_at=timestamp,
    )
    db.commit()

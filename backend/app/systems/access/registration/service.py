"""Public cloud registration settings and request queueing."""

from datetime import datetime
from typing import cast
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.access.identity import rate_limits
from app.systems.access.registration.codes import code_status, hash_code
from app.systems.access.registration.completion import (
    REGISTRATION_EVENT,
    REGISTRATION_SOURCE,
)
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.registration.schemas import (
    PublicRegistrationSettingsResponse,
    RegistrationCreateRequest,
    RegistrationMode,
    RegistrationTerms,
)
from app.systems.access.users import email_setup
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import (
    append_committed_security_event,
    append_security_event,
)
from app.systems.manage.audit.security_failures import canonical_source
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.manage.workspace.security_policy import load_platform_policy

_MAX_LOCK_RETRIES = 3


class RegistrationRefusal(Exception):
    """A public registration refusal with exact wire status, code, message and Retry-After."""

    def __init__(
        self, status_code: int, code: str, message: str, *, retry_after: int | None = None
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.retry_after = retry_after


def _record_denied(source: str | None, reason: str) -> None:
    append_committed_security_event(
        SecurityEventIngestRequest(
            event_type=REGISTRATION_EVENT,
            outcome=SecurityEventOutcome.DENIED,
            source=REGISTRATION_SOURCE,
            operation_id=uuid7(),
            reason=reason,
            metadata={"ip_address": canonical_source(source)},
        ),
        org_id=None,
    )


def _terms_for(policy: PlatformSettings) -> RegistrationTerms | None:
    if policy.registration_terms_url and policy.registration_terms_version:
        return RegistrationTerms(
            url=policy.registration_terms_url,
            version=policy.registration_terms_version,
        )
    return None


def public_registration_settings(db: Session) -> PublicRegistrationSettingsResponse:
    policy = load_platform_policy(db)
    mode = cast(RegistrationMode, policy.registration_mode)
    return PublicRegistrationSettingsResponse(
        mode=mode,
        terms=_terms_for(policy),
        support_email=policy.registration_support_email,
    )


def _resolve_code_id(db: Session, raw_code: str | None) -> UUID | None:
    if raw_code is None:
        return None
    try:
        digest = hash_code(raw_code)
    except ValueError:
        return None
    return db.scalar(
        select(RegistrationCode.id).where(
            RegistrationCode.code_hash == digest,
            RegistrationCode.is_deleted.is_(False),
        )
    )


def _code_is_usable(
    db: Session,
    code_row: RegistrationCode | None,
    *,
    excluding_email: str,
    now: datetime,
) -> bool:
    if code_row is None:
        return False
    waiting = int(
        db.scalar(
            select(func.count(AccountRegistration.id)).where(
                AccountRegistration.code_id == code_row.id,
                AccountRegistration.email != excluding_email,
            )
        )
        or 0
    )
    return code_status(code_row, uses=code_row.used_count + waiting, now=now) == "active"


def _constraint_name(error: IntegrityError) -> str | None:
    orig = getattr(error, "orig", None)
    diag = getattr(orig, "diag", None)
    return getattr(diag, "constraint_name", None)


def _refuse(
    source: str | None,
    status: int,
    code: str,
    message: str,
    *,
    retry: int | None = None,
) -> RegistrationRefusal:
    _record_denied(source, code)
    return RegistrationRefusal(status, code, message, retry_after=retry)


def request_registration(
    db: Session,
    payload: RegistrationCreateRequest,
    *,
    source: str | None,
    enforce_rate_limit: bool,
    now_value: datetime | None = None,
) -> None:
    """Queue a registration without reading ``users`` or sending email. Commits its state."""

    timestamp = now_value or utc_now()
    source_retry = rate_limits.registration_source_retry_after(
        db, source=source, now_value=timestamp, enforce=enforce_rate_limit
    )
    db.commit()
    if source_retry is not None:
        # No event: one address could otherwise fill the security log without a limit.
        raise RegistrationRefusal(
            429,
            "registration_limited",
            "Too many tries. Wait, then try again.",
            retry_after=source_retry,
        )

    policy = load_platform_policy(db)
    if policy.registration_mode == "closed":
        db.rollback()
        raise _refuse(source, 403, "registration_closed", "Registration is closed.")
    if not email_setup.email_configured():
        db.rollback()
        raise _refuse(source, 503, email_setup.CODE, email_setup.MESSAGE)
    has_terms = (
        policy.registration_terms_url is not None
        and policy.registration_terms_version is not None
    )
    if has_terms and payload.terms_version != policy.registration_terms_version:
        db.rollback()
        raise _refuse(
            source, 409, "terms_changed", "The terms changed. Read them and try again."
        )

    requires_code = policy.registration_mode == "code"
    target_code_id = _resolve_code_id(db, payload.code) if requires_code else None
    if requires_code and target_code_id is None:
        db.rollback()
        raise _refuse(source, 403, "registration_code_invalid", "This code does not work.")

    db.rollback()
    for _ in range(_MAX_LOCK_RETRIES):
        existing_code_id = db.scalar(
            select(AccountRegistration.code_id).where(AccountRegistration.email == payload.email)
        )
        lock_ids = sorted(
            {code_id for code_id in (existing_code_id, target_code_id) if code_id is not None}
        )
        locked_codes: dict[UUID, RegistrationCode] = {}
        if lock_ids:
            rows = db.scalars(
                select(RegistrationCode)
                .where(
                    RegistrationCode.id.in_(lock_ids),
                    RegistrationCode.is_deleted.is_(False),
                )
                .order_by(RegistrationCode.id)
                .execution_options(populate_existing=True)
                .with_for_update()
            ).all()
            locked_codes = {row.id: row for row in rows}
        if requires_code and (
            target_code_id is None
            or not _code_is_usable(
                db,
                locked_codes.get(target_code_id),
                excluding_email=payload.email,
                now=timestamp,
            )
        ):
            db.rollback()
            raise _refuse(source, 403, "registration_code_invalid", "This code does not work.")
        request_retry = rate_limits.registration_request_retry_after(
            db, payload.email, now_value=timestamp, enforce=enforce_rate_limit
        )
        if request_retry is not None:
            db.rollback()
            raise _refuse(
                source,
                429,
                "registration_limited",
                "Too many tries. Wait, then try again.",
                retry=request_retry,
            )
        existing = db.scalar(
            select(AccountRegistration)
            .where(AccountRegistration.email == payload.email)
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        if existing is not None and existing.code_id != existing_code_id:
            db.rollback()
            continue
        try:
            if existing is not None:
                db.delete(existing)
                db.flush()
            new_row = AccountRegistration(
                id=uuid4(),
                email=payload.email,
                name=payload.name,
                provider_operation_id=uuid4(),
                supabase_user_id=None,
                code_id=target_code_id if requires_code else None,
                terms_version=policy.registration_terms_version if has_terms else None,
                created_at=timestamp,
                next_attempt_at=timestamp,
                sent_at=None,
                attempts=0,
            )
            db.add(new_row)
            append_security_event(
                db,
                SecurityEventIngestRequest(
                    event_type=REGISTRATION_EVENT,
                    outcome=SecurityEventOutcome.ATTEMPT,
                    source=REGISTRATION_SOURCE,
                    operation_id=new_row.provider_operation_id,
                    metadata={"ip_address": canonical_source(source)},
                ),
                org_id=None,
            )
            db.commit()
            return
        except IntegrityError as error:
            db.rollback()
            if _constraint_name(error) != "uq_account_registrations_email":
                raise
    raise RegistrationRefusal(
        429, "registration_limited", "Too many tries. Wait, then try again.", retry_after=5
    )

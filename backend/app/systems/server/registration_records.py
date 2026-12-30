"""Server admin operations on cloud registration settings and codes."""

from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity
from app.core.base_model import utc_now
from app.systems.access.registration.codes import code_status, generate_code, hash_code
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.registration.schemas import (
    RegistrationCodeCreatedResponse,
    RegistrationCodeCreateRequest,
    RegistrationCodeItem,
    RegistrationDayCount,
    RegistrationMode,
    ServerRegistrationResponse,
    ServerRegistrationUpdate,
)
from app.systems.access.users import email_setup
from app.systems.manage.audit.models import SecurityEvent, SecurityEventOutcome
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.server.account_records import (
    confirm_server_admin_password,
    record_event,
    refusal,
)

MAX_CODES = 100
HISTORY_DAYS = 14
MAX_CODE_DAYS = 365
_REGISTRATION_EVENT = "identity.registration"


def _code_item(row: RegistrationCode, *, waiting: int, now: datetime) -> RegistrationCodeItem:
    uses = row.used_count + waiting
    return RegistrationCodeItem(
        id=row.id,
        note=row.note,
        ends_at=row.ends_at,
        max_uses=row.max_uses,
        uses=uses,
        status=code_status(row, uses=uses, now=now),
        created_at=row.created_at,
    )


def _waiting_counts(db: Session, code_ids: list[UUID]) -> dict[UUID, int]:
    if not code_ids:
        return {}
    rows = db.execute(
        select(AccountRegistration.code_id, func.count(AccountRegistration.id))
        .where(AccountRegistration.code_id.in_(code_ids))
        .group_by(AccountRegistration.code_id)
    ).all()
    return {code_id: int(count) for code_id, count in rows if code_id is not None}


def _day_counts(db: Session, now: datetime) -> list[RegistrationDayCount]:
    today = now.astimezone(UTC).date()
    oldest_day = today - timedelta(days=HISTORY_DAYS - 1)
    since = datetime(oldest_day.year, oldest_day.month, oldest_day.day, tzinfo=UTC)
    utc_day = func.date(func.timezone("UTC", SecurityEvent.occurred_at))
    rows = db.execute(
        select(utc_day, SecurityEvent.outcome, func.count(SecurityEvent.id))
        .where(
            SecurityEvent.org_id.is_(None),
            SecurityEvent.event_type == _REGISTRATION_EVENT,
            SecurityEvent.occurred_at >= since,
            SecurityEvent.outcome.in_(
                (
                    SecurityEventOutcome.ATTEMPT.value,
                    SecurityEventOutcome.SUCCESS.value,
                    SecurityEventOutcome.DENIED.value,
                )
            ),
        )
        .group_by(utc_day, SecurityEvent.outcome)
    ).all()
    totals: dict[tuple[object, str], int] = {}
    for day_value, outcome, count in rows:
        totals[(day_value, str(outcome))] = int(count)
    return [
        RegistrationDayCount(
            day=day,
            started=totals.get((day, SecurityEventOutcome.ATTEMPT.value), 0),
            finished=totals.get((day, SecurityEventOutcome.SUCCESS.value), 0),
            refused=totals.get((day, SecurityEventOutcome.DENIED.value), 0),
        )
        for offset in range(HISTORY_DAYS)
        for day in (today - timedelta(days=offset),)
    ]


def get_registration(db: Session) -> ServerRegistrationResponse:
    now = utc_now()
    policy = db.scalar(
        select(PlatformSettings)
        .where(PlatformSettings.singleton_key.is_(True))
        .execution_options(populate_existing=True)
    )
    if policy is None:
        raise refusal("registration_unavailable", "Registration settings are unavailable", 503)
    codes = list(
        db.scalars(
            select(RegistrationCode)
            .where(RegistrationCode.is_deleted.is_(False))
            .order_by(RegistrationCode.created_at.desc(), RegistrationCode.id.desc())
            .limit(MAX_CODES)
        ).all()
    )
    waiting = _waiting_counts(db, [row.id for row in codes])
    mode = cast(RegistrationMode, policy.registration_mode)
    return ServerRegistrationResponse(
        mode=mode,
        support_email=policy.registration_support_email,
        terms_url=policy.registration_terms_url,
        terms_version=policy.registration_terms_version,
        revision=policy.revision,
        email_ready=email_setup.email_configured(),
        codes=[_code_item(row, waiting=waiting.get(row.id, 0), now=now) for row in codes],
        days=_day_counts(db, now),
    )


def update_registration(
    db: Session, identity: CurrentIdentity, payload: ServerRegistrationUpdate
) -> ServerRegistrationResponse:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, payload.password)
    policy = db.scalar(
        select(PlatformSettings)
        .where(PlatformSettings.singleton_key.is_(True))
        .execution_options(populate_existing=True)
        .with_for_update(of=PlatformSettings)
    )
    if policy is None:
        db.rollback()
        raise refusal("registration_unavailable", "Registration settings are unavailable", 503)
    if payload.revision != policy.revision:
        db.rollback()
        raise refusal("stale_revision", "Registration settings have changed", 409)
    if payload.mode in ("code", "open") and not email_setup.email_configured():
        db.rollback()
        raise refusal(email_setup.CODE, email_setup.MESSAGE, 409)
    if payload.mode == "open" and (payload.terms_url is None or payload.terms_version is None):
        db.rollback()
        raise refusal(
            "terms_required",
            "Give the address and the version of the terms first.",
            409,
        )
    try:
        policy.registration_mode = payload.mode
        policy.registration_support_email = payload.support_email
        policy.registration_terms_url = payload.terms_url
        policy.registration_terms_version = payload.terms_version
        policy.revision += 1
        policy.performed_by = actor_id
        db.flush()
        record_event(
            db,
            event_type="server.registration_changed",
            source="server.registration",
            actor_id=actor_id,
            subject_id=policy.id,
            metadata={
                "mode": policy.registration_mode,
                "revision": policy.revision,
                "has_terms": policy.registration_terms_url is not None,
            },
        )
        result = get_registration(db)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("registration_unavailable", "Unable to update registration", 503) from error
    return result


def create_registration_code(
    db: Session, identity: CurrentIdentity, payload: RegistrationCodeCreateRequest
) -> RegistrationCodeCreatedResponse:
    actor_id = identity.user.id
    now = utc_now()
    if payload.ends_at <= now or payload.ends_at > now + timedelta(days=MAX_CODE_DAYS):
        raise refusal(
            "invalid_ends_at",
            "End date must be in the future and at most 365 days ahead.",
            422,
        )
    for _ in range(2):
        plaintext = generate_code()
        row = RegistrationCode(
            code_hash=hash_code(plaintext),
            note=payload.note,
            ends_at=payload.ends_at,
            max_uses=payload.max_uses,
            used_count=0,
            ended_at=None,
            performed_by=actor_id,
        )
        try:
            db.add(row)
            db.flush()
            record_event(
                db,
                event_type="server.registration_code_created",
                source="server.registration",
                actor_id=actor_id,
                subject_id=row.id,
                metadata={
                    "max_uses": row.max_uses,
                    "ends_at": row.ends_at.isoformat(),
                },
            )
            item = _code_item(row, waiting=0, now=now)
            db.commit()
            return RegistrationCodeCreatedResponse(code=plaintext, item=item)
        except IntegrityError:
            db.rollback()
        except SQLAlchemyError as error:
            db.rollback()
            raise refusal(
                "registration_unavailable", "Unable to create registration code", 503
            ) from error
    raise refusal("registration_unavailable", "Unable to create registration code", 503)


def end_registration_code(db: Session, identity: CurrentIdentity, code_id: UUID) -> None:
    actor_id = identity.user.id
    row = db.scalar(
        select(RegistrationCode)
        .where(RegistrationCode.id == code_id, RegistrationCode.is_deleted.is_(False))
        .execution_options(populate_existing=True)
        .with_for_update(of=RegistrationCode)
    )
    if row is None:
        db.rollback()
        raise HTTPException(404, detail="Not Found", headers={"Cache-Control": "no-store"})
    if row.ended_at is not None:
        db.rollback()
        return
    try:
        row.ended_at = utc_now()
        row.performed_by = actor_id
        record_event(
            db,
            event_type="server.registration_code_ended",
            source="server.registration",
            actor_id=actor_id,
            subject_id=row.id,
        )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal(
            "registration_unavailable", "Unable to end registration code", 503
        ) from error

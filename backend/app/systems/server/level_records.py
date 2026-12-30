"""Server admin operations on the numbers of a license level."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date

from sqlalchemy import and_, case, func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity
from app.core.base_model import utc_now
from app.core.database.organization_scope import (
    ORGANIZATION_SCOPE_KEY,
    apply_connection_scope,
    scope_session,
)
from app.systems.access.users.models import User
from app.systems.manage.licensing.editions import (
    CLOUD_TERMS,
    HIGHEST_NUMBERS,
    Level,
    Limit,
    cloud_terms,
    lowest_number,
)
from app.systems.manage.licensing.models import AccountLicense, LicenseLevel
from app.systems.manage.licensing.state import forget_cached_state, over_limits
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.account_records import (
    active_license_clause,
    confirm_server_admin_password,
    level_filter,
    not_server_admin,
    record_event,
    refusal,
)
from app.systems.server.license_schemas import (
    LicenseLevelLimitResponse,
    LicenseLevelPreviewResponse,
    LicenseLevelResponse,
    LicenseLevelsResponse,
    LicenseLevelUpdate,
)

PREVIEW_ORG_LIMIT = 500
ALL_LEVELS = (Level.FREE, Level.OFFICE, Level.HEADQUARTERS)


def _level_account_counts(db: Session, today: date) -> dict[str, int]:
    level_expr = case(
        (active_license_clause(today), AccountLicense.level),
        else_=Level.FREE.value,
    )
    rows = db.execute(
        select(level_expr, func.count(User.id))
        .select_from(User)
        .outerjoin(
            AccountLicense,
            and_(AccountLicense.user_id == User.id, AccountLicense.is_deleted.is_(False)),
        )
        .where(User.is_deleted.is_(False), not_server_admin())
        .group_by(level_expr)
    ).all()
    return {str(level_value): int(count) for level_value, count in rows}


def _level_response(
    level: Level, row: LicenseLevel | None, account_count: int
) -> LicenseLevelResponse:
    base = CLOUD_TERMS[level]
    resolved = cloud_terms(level, row.limits if row is not None else {})
    return LicenseLevelResponse(
        level=level,
        name=base.name,
        limits=[
            LicenseLevelLimitResponse(
                limit=limit,
                value=resolved.limits[limit],
                default_value=base.limits[limit],
                min_value=lowest_number(limit),
                max_value=HIGHEST_NUMBERS[limit],
                can_be_unlimited=base.limits[limit] is None,
            )
            for limit in Limit
        ],
        revision=row.revision if row is not None else 0,
        account_count=account_count,
    )


def list_license_levels(db: Session) -> LicenseLevelsResponse:
    today = utc_now().date()
    rows = {
        row.level: row
        for row in db.scalars(select(LicenseLevel).where(LicenseLevel.is_deleted.is_(False))).all()
    }
    counts = _level_account_counts(db, today)
    return LicenseLevelsResponse(
        items=[
            _level_response(level, rows.get(level.value), counts.get(level.value, 0))
            for level in ALL_LEVELS
        ]
    )


def update_license_level(
    db: Session, identity: CurrentIdentity, level: Level, payload: LicenseLevelUpdate
) -> LicenseLevelResponse:
    actor_id = identity.user.id
    confirm_server_admin_password(db, identity, payload.password)
    existing = db.scalar(
        select(LicenseLevel)
        .where(LicenseLevel.level == level.value)
        .execution_options(populate_existing=True)
        .with_for_update(of=LicenseLevel)
    )
    current_revision = existing.revision if existing is not None else 0
    if payload.revision != current_revision:
        db.rollback()
        raise refusal("stale_revision", "License level has changed", 409)

    cleaned = {limit.value: value for limit, value in payload.limits.items()}
    try:
        if existing is None:
            row = LicenseLevel(
                level=level.value,
                limits=cleaned,
                revision=1,
                performed_by=actor_id,
            )
            db.add(row)
        else:
            row = existing
            row.limits = cleaned
            row.revision += 1
            row.performed_by = actor_id
        db.flush()
        record_event(
            db,
            event_type="server.license_level_changed",
            source="server.levels",
            actor_id=actor_id,
            subject_id=row.id,
            metadata={
                "level": level.value,
                "changed_limit_keys": sorted(cleaned),
                "revision": row.revision,
            },
        )
        counts = _level_account_counts(db, utc_now().date())
        result = _level_response(level, row, counts.get(level.value, 0))
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise refusal("stale_revision", "License level has changed", 409) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal("level_unavailable", "Unable to update license level", 503) from error
    forget_cached_state()
    return result


@contextmanager
def restore_organization_scope(db: Session) -> Iterator[None]:
    """Restore the session's organization binding after scoped reads.

    A failed read leaves a transaction that accepts no statement. It is rolled back, which
    also drops its binding, so the caller gets the first error.
    """
    info = getattr(db, "info", None)
    had_scope = isinstance(info, dict) and ORGANIZATION_SCOPE_KEY in info
    previous = info.get(ORGANIZATION_SCOPE_KEY) if isinstance(info, dict) else None
    try:
        yield
    except SQLAlchemyError:
        db.rollback()
        raise
    finally:
        if isinstance(info, dict):
            if had_scope:
                scope_session(db, previous)
            else:
                info.pop(ORGANIZATION_SCOPE_KEY, None)
                if db.in_transaction():
                    apply_connection_scope(db.connection(), None)


def preview_license_level(
    db: Session, level: Level, overrides: dict[str, int]
) -> LicenseLevelPreviewResponse:
    today = utc_now().date()
    rows = db.execute(
        select(WorkspaceProfile.id, AccountLicense.own_limits)
        .outerjoin(
            AccountLicense,
            and_(
                AccountLicense.user_id == WorkspaceProfile.owner_user_id,
                AccountLicense.is_deleted.is_(False),
            ),
        )
        .where(
            WorkspaceProfile.is_deleted.is_(False),
            level_filter(level, today),
        )
        .order_by(WorkspaceProfile.id)
        .limit(PREVIEW_ORG_LIMIT + 1)
    ).all()
    more = len(rows) > PREVIEW_ORG_LIMIT
    to_check = rows[:PREVIEW_ORG_LIMIT]
    above = 0
    if to_check:
        with restore_organization_scope(db):
            for org_id, own_limits in to_check:
                scope_session(db, org_id)
                account_own = (
                    dict(own_limits)
                    if level is not Level.FREE and isinstance(own_limits, dict)
                    else {}
                )
                terms = cloud_terms(level, overrides, account_own)
                if over_limits(db, terms):
                    above += 1
    return LicenseLevelPreviewResponse(
        organizations_above=above,
        checked=len(to_check),
        more=more,
    )

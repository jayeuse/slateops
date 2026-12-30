"""The edition in effect: the license file, its dates and the environment (spec editions.md)."""

import time
from dataclasses import dataclass
from datetime import date, timedelta
from enum import StrEnum
from threading import Lock
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config.settings import get_settings
from app.systems.access.users.membership import transaction_organization
from app.systems.manage.licensing import usage
from app.systems.manage.licensing.editions import (
    DESK,
    DEVELOPMENT,
    Edition,
    EditionTerms,
    Level,
    Limit,
    cloud_terms,
    paid_terms,
)
from app.systems.manage.licensing.license_file import (
    LicenseFile,
    LicenseInvalid,
    accepted_keys,
    verify,
)
from app.systems.manage.licensing.models import (
    AccountLicense,
    InstallationLicense,
    LicenseLevel,
)
from app.systems.manage.workspace.models import WorkspaceProfile

GRACE_DAYS = 14
WARNING_DAYS = 30


class Phase(StrEnum):
    NONE = "none"  # no license file
    ACTIVE = "active"
    GRACE = "grace"
    WARNING = "warning"
    ENDED = "ended"


@dataclass(frozen=True)
class AccountPlan:
    """Cloud: the license of one account, as `account_licenses` holds it."""

    id: UUID
    level: Level
    starts: date
    ends: date
    own_limits: dict[str, int]
    customer: str | None = None  # only a license file names a customer


@dataclass(frozen=True)
class LicenseState:
    phase: Phase
    terms: EditionTerms
    license: LicenseFile | AccountPlan | None
    today: date

    @property
    def grace_ends(self) -> date | None:
        return self.license.ends + timedelta(days=GRACE_DAYS) if self.license else None

    @property
    def warning_ends(self) -> date | None:
        ends = self.grace_ends
        return ends + timedelta(days=WARNING_DAYS) if ends else None


def evaluate(found: LicenseFile | None, today: date, environment: str) -> LicenseState:
    """Pure rule: which terms apply on `today` for this file and environment."""

    unlicensed = DEVELOPMENT if environment in {"development", "test"} else DESK
    if found is None:
        return LicenseState(Phase.NONE, unlicensed, None, today)
    if found.edition is Edition.DESK:
        return LicenseState(Phase.ACTIVE, DESK, found, today)
    return _paid(found, paid_terms(found.edition, found.seats), DESK, today)


def _paid(
    found: LicenseFile | AccountPlan, terms: EditionTerms, after: EditionTerms, today: date
) -> LicenseState:
    """The phase of a paid license by its last day; `after` applies when the warning ends."""

    state = LicenseState(Phase.ACTIVE, terms, found, today)
    if today <= found.ends:
        return state
    if today <= state.grace_ends:  # type: ignore[operator]
        return LicenseState(Phase.GRACE, terms, found, today)
    if today <= state.warning_ends:  # type: ignore[operator]
        return LicenseState(Phase.WARNING, terms, found, today)
    return LicenseState(Phase.ENDED, after, found, today)


def evaluate_plan(
    plan: AccountPlan | None, levels: dict[str, dict[str, int]], today: date
) -> LicenseState:
    """Cloud rule: the terms of an account's plan (cloud-accounts.md P1, P4, P10 and P11)."""

    free = cloud_terms(Level.FREE, levels.get(Level.FREE, {}))
    if plan is None or today < plan.starts:
        return LicenseState(Phase.NONE, free, None, today)
    terms = cloud_terms(plan.level, levels.get(plan.level, {}), plan.own_limits)
    return _paid(plan, terms, free, today)


def plan_level(state: LicenseState) -> Level:
    """Cloud: the level in effect. A license that did not start or that ended is Free."""

    if isinstance(state.license, AccountPlan) and state.phase is not Phase.ENDED:
        return state.license.level
    return Level.FREE


def stored_license(db: Session) -> InstallationLicense | None:
    return db.execute(select(InstallationLicense)).scalar_one_or_none()


# The license row changes only on import, so each process keeps it briefly: a guarded
# request then runs no extra statement. An import clears this process's copy at once;
# another process sees it within the TTL.
_LICENSE_TTL_SECONDS = 30.0
_license_cache: list[tuple[float, tuple[str, date] | None]] = []
_license_lock = Lock()


def _license_values(db: Session) -> tuple[str, date] | None:
    now = time.monotonic()
    with _license_lock:
        if _license_cache and now - _license_cache[0][0] < _LICENSE_TTL_SECONDS:
            return _license_cache[0][1]
    row = stored_license(db)
    values = None if row is None else (row.license_text, row.seen_through)
    with _license_lock:
        _license_cache[:] = [(now, values)]
    return values


def level_numbers(db: Session) -> dict[str, dict[str, int]]:
    """Cloud: the changed numbers of each level."""

    return {level: dict(limits) for level, limits in db.execute(
        select(LicenseLevel.level, LicenseLevel.limits)
    ).all()}


def account_plan(db: Session, user_id: UUID | None) -> AccountPlan | None:
    """Cloud: the license that the server admin gave to this account, if any."""

    if user_id is None:
        return None
    row = db.execute(
        select(
            AccountLicense.id, AccountLicense.level, AccountLicense.starts, AccountLicense.ends,
            AccountLicense.own_limits,
        ).where(AccountLicense.user_id == user_id, AccountLicense.is_deleted.is_(False))
    ).one_or_none()
    if row is None:
        return None
    return AccountPlan(row.id, Level(row.level), row.starts, row.ends, dict(row.own_limits))


# Each organization has the plan of its owner (cloud-accounts.md P2). Each process keeps it as
# briefly as the license above, so a changed number works within one minute (P10).
_plan_cache: dict[UUID, tuple[float, AccountPlan | None, dict[str, dict[str, int]]]] = {}


def _organization_state(db: Session, today: date) -> LicenseState:
    org_id = transaction_organization(db)
    if org_id is None:
        return evaluate_plan(None, level_numbers(db), today)
    now = time.monotonic()
    with _license_lock:
        cached = _plan_cache.get(org_id)
    if cached is None or now - cached[0] >= _LICENSE_TTL_SECONDS:
        owner_id = db.scalar(
            select(WorkspaceProfile.owner_user_id).where(WorkspaceProfile.id == org_id)
        )
        cached = (now, account_plan(db, owner_id), level_numbers(db))
        with _license_lock:
            _plan_cache[org_id] = cached
    return evaluate_plan(cached[1], cached[2], today)


def current_state(db: Session) -> LicenseState:
    if get_settings().deployment_mode == "cloud":
        return _organization_state(db, utc_now().date())
    environment = get_settings().environment
    values = _license_values(db)
    today = utc_now().date()
    found = None
    if values is not None:
        text, seen_through = values
        today = max(today, seen_through)
        try:
            found = verify(text, accepted_keys(environment))
        except LicenseInvalid:
            found = None  # for example a development file after a move to production
    return evaluate(found, today, environment)


def over_limits(db: Session, terms: EditionTerms) -> list[Limit]:
    """The limits of `terms` that the use of the bound organization is above."""

    used = usage.all_usage(db, {key for key, cap in terms.limits.items() if cap is not None})
    return [
        limit for limit, allowed in terms.limits.items()
        if allowed is not None and used[limit] > allowed
    ]


# The limits are part of the entry: another plan or level counts at once, not after the TTL.
_read_only_cache: dict[str, tuple[float, dict[Limit, int | None], bool]] = {}
_read_only_lock = Lock()
_READ_ONLY_TTL_SECONDS = 60.0


def is_read_only(db: Session) -> bool:
    """Above a limit after the plan went down: only administrators may write.

    On premise a plan goes down only when the license ends (DEC-0029 item 11). In the cloud it
    also does after a change of owner or of the level (cloud-accounts.md P5), so the use alone
    decides there.
    """

    state = current_state(db)
    if get_settings().deployment_mode == "cloud":
        key = str(transaction_organization(db))
    elif state.phase is Phase.ENDED:
        key = str(state.license.id) if state.license else ""
    else:
        return False
    now = time.monotonic()
    with _read_only_lock:
        cached = _read_only_cache.get(key)
        if (
            cached is not None
            and now - cached[0] < _READ_ONLY_TTL_SECONDS
            and cached[1] == state.terms.limits
        ):
            return cached[2]
    result = bool(over_limits(db, state.terms))
    with _read_only_lock:
        _read_only_cache[key] = (now, state.terms.limits, result)
    return result


def forget_cached_state() -> None:
    with _read_only_lock:
        _read_only_cache.clear()
    with _license_lock:
        _license_cache.clear()
        _plan_cache.clear()

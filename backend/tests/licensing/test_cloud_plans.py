"""Pure rules and unit checks for cloud plans, /api/license (cloud) and /api/auth/me/plan."""

from datetime import UTC, date, datetime
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_account_identity, get_current_user
from app.core.config import get_settings
from app.core.database import get_db
from app.systems.access.auth import plan_router
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.manage.licensing import router as licensing_router
from app.systems.manage.licensing import usage as licensing_usage
from app.systems.manage.licensing.editions import (
    CLOUD_TERMS,
    DESK,
    DEVELOPMENT,
    HEADQUARTERS,
    HIGHEST_NUMBERS,
    OFFICE,
    Edition,
    Feature,
    Level,
    Limit,
    cloud_terms,
    lowest_number,
)
from app.systems.manage.licensing.schemas import LimitUse
from app.systems.manage.licensing.state import AccountPlan, Phase, evaluate_plan, plan_level
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.account_records import add_years

LICENSE_ID = UUID("01936f4e-0000-7000-8000-000000000099")
STARTS = date(2026, 1, 1)
ENDS = date(2026, 6, 30)


def _plan(level: Level = Level.OFFICE, own_limits: dict[str, int] | None = None) -> AccountPlan:
    return AccountPlan(LICENSE_ID, level, STARTS, ENDS, own_limits or {})


@pytest.mark.parametrize(
    ("today", "expected_phase", "expected_level", "expected_seats"),
    [
        pytest.param(date(2025, 12, 31), Phase.NONE, Level.FREE, 2, id="before-start"),
        pytest.param(date(2026, 6, 30), Phase.ACTIVE, Level.OFFICE, 25, id="last-active-day"),
        pytest.param(date(2026, 7, 1), Phase.GRACE, Level.OFFICE, 25, id="grace-day-1"),
        pytest.param(date(2026, 7, 14), Phase.GRACE, Level.OFFICE, 25, id="grace-day-14"),
        pytest.param(date(2026, 7, 15), Phase.WARNING, Level.OFFICE, 25, id="warning-day-15"),
        pytest.param(date(2026, 8, 13), Phase.WARNING, Level.OFFICE, 25, id="warning-day-44"),
        pytest.param(date(2026, 8, 14), Phase.ENDED, Level.FREE, 2, id="ended-day-45"),
    ],
)
def test_evaluate_plan_phase_boundaries(
    today: date, expected_phase: Phase, expected_level: Level, expected_seats: int
) -> None:
    # Break: off-by-one in grace (14 days), warning (30 days), or start-date evaluation (P4).
    state = evaluate_plan(_plan(), {}, today)
    assert state.phase is expected_phase
    assert plan_level(state) is expected_level
    assert state.terms.limits[Limit.SEATS] == expected_seats
    if expected_phase is not Phase.NONE:
        assert state.grace_ends == date(2026, 7, 14)
        assert state.warning_ends == date(2026, 8, 13)


def test_evaluate_plan_without_license_is_free() -> None:
    # Break: missing license grants paid features or limits (P1).
    state = evaluate_plan(None, {"free": {"seats": 4}}, date(2026, 6, 1))
    assert state.phase is Phase.NONE
    assert plan_level(state) is Level.FREE
    assert state.terms.name == "Free"
    assert state.terms.features == frozenset()
    assert state.terms.limits[Limit.SEATS] == 4
    assert state.license is None


def test_cloud_terms_applies_level_then_own_limits_and_ignores_invalid_values() -> None:
    # Break: level overrides beat own_limits, or invalid persisted rows bypass bounds (P10, P11).
    resolved = cloud_terms(
        Level.OFFICE,
        {"seats": 30, "guests": 60, "unknown": 999},
        {
            "seats": 40,
            "guests": True,
            "departments": -1,
            "sheets": HIGHEST_NUMBERS[Limit.SHEETS] + 1,
        },
    )
    assert resolved.limits[Limit.SEATS] == 40
    assert resolved.limits[Limit.GUESTS] == 60
    assert resolved.limits[Limit.DEPARTMENTS] is None
    assert resolved.limits[Limit.SHEETS] is None
    assert resolved.features == frozenset(Feature)
    assert lowest_number(Limit.SEATS) == 1
    assert lowest_number(Limit.GUESTS) == 0


def test_add_years_handles_leap_day() -> None:
    # Break: adding 5 years to Feb 29 raises ValueError instead of clamping to Feb 28.
    assert add_years(date(2028, 2, 29), 5) == date(2033, 2, 28)
    assert add_years(date(2026, 12, 30), 5) == date(2031, 12, 30)


def test_get_license_in_cloud_skips_installation_licenses_and_uses_cloud_terms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: GET /api/license in cloud reads/writes installation_licenses or enables import (P9).
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    user = User(
        id=uuid7(),
        email="admin@example.test",
        username="admin",
        status=UserStatus.ACTIVE.value,
    )
    membership = Membership(
        id=uuid7(),
        org_id=uuid7(),
        user_id=user.id,
        role=UserRole.ADMIN.value,
        status=UserStatus.ACTIVE.value,
    )
    state = evaluate_plan(_plan(Level.OFFICE, {"seats": 40}), {"office": {"seats": 30}}, ENDS)
    db = Mock(spec=Session)
    db.commit.side_effect = AssertionError("cloud GET /api/license must not commit")
    monkeypatch.setattr(licensing_router, "current_membership", lambda *_a: membership)
    monkeypatch.setattr(
        licensing_router,
        "stored_license",
        lambda *_a: (_ for _ in ()).throw(AssertionError("must not read installation_licenses")),
    )
    monkeypatch.setattr(licensing_router, "current_state", lambda *_a: state)
    monkeypatch.setattr(licensing_router, "is_read_only", lambda *_a: False)
    monkeypatch.setattr(
        licensing_router,
        "level_numbers",
        lambda *_a: {"free": {"seats": 3}, "office": {"seats": 30}, "headquarters": {"seats": 120}},
    )
    monkeypatch.setattr(
        licensing_router.usage,
        "all_usage",
        lambda *_a: dict.fromkeys(Limit, 1),
    )

    app = FastAPI()
    app.include_router(licensing_router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: user
    response = TestClient(app).get("/api/license")

    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["edition"] == Edition.OFFICE.value
    assert body["customer"] is None
    assert body["can_import"] is False
    assert body["editions"] == [
        {
            "edition": "desk",
            "name": "Free",
            "monthly_usd": CLOUD_TERMS[Level.FREE].monthly_usd,
            "yearly_usd": CLOUD_TERMS[Level.FREE].yearly_usd,
            "seats": 3,
        },
        {
            "edition": "office",
            "name": "Office",
            "monthly_usd": CLOUD_TERMS[Level.OFFICE].monthly_usd,
            "yearly_usd": CLOUD_TERMS[Level.OFFICE].yearly_usd,
            "seats": 30,
        },
        {
            "edition": "headquarters",
            "name": "Headquarters",
            "monthly_usd": CLOUD_TERMS[Level.HEADQUARTERS].monthly_usd,
            "yearly_usd": CLOUD_TERMS[Level.HEADQUARTERS].yearly_usd,
            "seats": 120,
        },
    ]


def test_get_my_plan_hidden_on_premise() -> None:
    # Break: /api/auth/me/plan exists on premise instead of returning 404.
    app = FastAPI()
    app.include_router(plan_router.router, prefix="/api")
    response = TestClient(app).get("/api/auth/me/plan")
    assert response.status_code == 404
    assert response.json()["detail"] == "Not Found"


@pytest.mark.parametrize("has_org", [False, True])
def test_get_my_plan_returns_account_plan_shape_with_or_without_own_org(
    monkeypatch: pytest.MonkeyPatch, has_org: bool
) -> None:
    # Break: used counts are non-null without an own org or read_only ignores own-org usage (P8).
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    user = User(
        id=uuid7(),
        email="owner@example.test",
        username="owner",
        status=UserStatus.ACTIVE.value,
    )
    identity = CurrentIdentity(user, uuid7(), True, False, "aal1")
    org = WorkspaceProfile(id=uuid7(), display_name="Acme Co", owner_user_id=user.id)
    db = Mock(spec=Session)
    db.scalar.return_value = org if has_org else None
    db.info = {}
    db.in_transaction.return_value = False
    monkeypatch.setattr(plan_router, "account_plan", lambda *_a: None)
    monkeypatch.setattr(plan_router, "level_numbers", lambda *_a: {"office": {"seats": 30}})
    monkeypatch.setattr(
        plan_router,
        "utc_now",
        lambda: datetime(2026, 6, 1, tzinfo=UTC),
    )
    monkeypatch.setattr(
        plan_router.usage,
        "all_usage",
        lambda _db, _only: {limit: (3 if limit is Limit.SEATS else 0) for limit in Limit},
    )

    app = FastAPI()
    app.include_router(plan_router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_account_identity] = lambda: identity
    response = TestClient(app).get("/api/auth/me/plan")

    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["level"] == "free"
    assert body["name"] == "Free"
    assert body["phase"] == "none"
    assert body["read_only"] is has_org
    assert body["own_organization"] == ({"id": str(org.id), "name": "Acme Co"} if has_org else None)
    seats = next(item for item in body["limits"] if item["limit"] == "seats")
    assert seats == {"limit": "seats", "allowed": 2, "used": 3 if has_org else None}
    assert body["plans"] == [
        {
            "level": "free",
            "name": "Free",
            "monthly_usd": 0,
            "yearly_usd": 0,
            "seats": 2,
            "guests": 0,
        },
        {
            "level": "office",
            "name": "Office",
            "monthly_usd": 59,
            "yearly_usd": 590,
            "seats": 30,
            "guests": 50,
        },
        {
            "level": "headquarters",
            "name": "Headquarters",
            "monthly_usd": 129,
            "yearly_usd": 1290,
            "seats": 100,
            "guests": 200,
        },
    ]


def test_invitation_emails_limit_is_cloud_only_with_defaults_and_bounds() -> None:
    # Break: invitation_emails leaks into on-premise answers or loses cloud defaults/bounds (O7).
    assert Limit.INVITATION_EMAILS.value == "invitation_emails"
    for on_prem in (DESK, OFFICE, HEADQUARTERS, DEVELOPMENT):
        assert Limit.INVITATION_EMAILS not in on_prem.limits
    assert CLOUD_TERMS[Level.FREE].limits[Limit.INVITATION_EMAILS] == 10
    assert CLOUD_TERMS[Level.OFFICE].limits[Limit.INVITATION_EMAILS] == 100
    assert CLOUD_TERMS[Level.HEADQUARTERS].limits[Limit.INVITATION_EMAILS] == 100
    assert lowest_number(Limit.INVITATION_EMAILS) == 0
    assert HIGHEST_NUMBERS[Limit.INVITATION_EMAILS] == 1_000
    # A stored level row without invitation_emails keeps the code default; own_limits wins.
    assert cloud_terms(Level.FREE, {"seats": 4}).limits[Limit.INVITATION_EMAILS] == 10
    assert cloud_terms(Level.OFFICE, {"seats": 30}, {"invitation_emails": 250}).limits[
        Limit.INVITATION_EMAILS
    ] == 250
    assert cloud_terms(Level.FREE, {"invitation_emails": 1_001}).limits[
        Limit.INVITATION_EMAILS
    ] == 10
    assert cloud_terms(Level.FREE, {"invitation_emails": -1}).limits[
        Limit.INVITATION_EMAILS
    ] == 10
    # all_usage omits invitation_emails on premise and returns 0 when requested so read-only skips
    # it; LimitUse exposes None instead of a misleading zero.
    db = Mock(spec=Session)
    db.scalar.return_value = 0
    assert Limit.INVITATION_EMAILS not in licensing_usage.all_usage(db)
    assert licensing_usage.all_usage(db, {Limit.INVITATION_EMAILS}) == {
        Limit.INVITATION_EMAILS: 0
    }
    assert LimitUse(limit=Limit.INVITATION_EMAILS, allowed=10, used=0).used is None

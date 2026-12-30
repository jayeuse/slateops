"""PostgreSQL tests for cloud plans (AC-6, AC-7, AC-8, AC-18, /api/license, /api/auth/me/plan)."""

from collections.abc import Iterator
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy import Integer, cast, literal, select
from sqlalchemy.exc import DataError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.organization_scope import scope_session, session_organization
from app.systems.manage.licensing import limits, state
from app.systems.manage.licensing.editions import Feature, Level, Limit
from app.systems.manage.licensing.models import AccountLicense, LicenseLevel
from app.systems.manage.licensing.state import Phase, current_state, forget_cached_state
from app.systems.server.level_records import preview_license_level, restore_organization_scope
from tests.conftest import create_member, create_organization, membership_of
from tests.rbac.support import _client

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def _cloud_mode(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    forget_cached_state()
    yield
    forget_cached_state()


def _write(path: str = "/api/records") -> Any:
    return SimpleNamespace(method="POST", url=SimpleNamespace(path=path))


def test_ac6_owners_license_decides_and_members_license_changes_nothing(
    integration_db: Session,
) -> None:
    # Break: a member's paid license raises limits inside another owner's Free org (P2).
    db = integration_db
    today = utc_now().date()
    elsewhere = create_organization(db)
    owner_a, _ = create_member(db, elsewhere, "admin")
    member_b, _ = create_member(db, elsewhere, "member")
    org_a = create_organization(db, display_name="Org A", owner_user_id=owner_a.id)
    create_member(db, org_a, "admin", user=owner_a)
    create_member(db, org_a, "member", user=member_b)
    org_b = create_organization(db, display_name="Org B", owner_user_id=member_b.id)
    create_member(db, org_b, "admin", user=member_b)
    create_member(db, org_b, "member")
    db.add(
        AccountLicense(
            user_id=member_b.id,
            level="office",
            starts=today - timedelta(days=1),
            ends=today + timedelta(days=30),
            own_limits={},
            revision=1,
        )
    )
    db.flush()
    forget_cached_state()

    scope_session(db, org_a.id)
    with pytest.raises(HTTPException) as refused:
        limits.require_person(db, "member")
    assert refused.value.status_code == 403
    assert refused.value.detail["code"] == "edition_limit"
    assert refused.value.detail["limit"] == "seats"

    scope_session(db, org_b.id)
    limits.require_person(db, "member")


def test_ac7_two_organizations_keep_separate_limits_and_features(
    integration_db: Session,
) -> None:
    # Break: cached plan state leaks one organization's level into another in the same process.
    db = integration_db
    today = utc_now().date()
    owner_free, _ = create_member(db, create_organization(db), "admin")
    owner_office, _ = create_member(db, create_organization(db), "admin")
    org_free = create_organization(db, display_name="Free Org", owner_user_id=owner_free.id)
    org_office = create_organization(db, display_name="Office Org", owner_user_id=owner_office.id)
    create_member(db, org_free, "admin", user=owner_free)
    create_member(db, org_office, "admin", user=owner_office)
    db.add(
        AccountLicense(
            user_id=owner_office.id,
            level="office",
            starts=today - timedelta(days=1),
            ends=today + timedelta(days=30),
            own_limits={},
            revision=1,
        )
    )
    db.flush()
    forget_cached_state()

    scope_session(db, org_office.id)
    assert current_state(db).terms.limits[Limit.SEATS] == 25
    assert limits.has_feature(db, Feature.REPORTS) is True

    scope_session(db, org_free.id)
    assert current_state(db).terms.limits[Limit.SEATS] == 2
    assert limits.has_feature(db, Feature.REPORTS) is False


@pytest.mark.parametrize(
    ("days_past_end", "expected_phase", "read_only"),
    [
        (1, Phase.GRACE, False),
        (14, Phase.GRACE, False),
        (15, Phase.WARNING, False),
        (44, Phase.WARNING, False),
        (45, Phase.ENDED, True),
    ],
)
def test_ac8_ended_office_phases_and_read_only_for_members_only(
    integration_db: Session,
    days_past_end: int,
    expected_phase: Phase,
    read_only: bool,
) -> None:
    # Break: grace/warning phases drop access too early, or ended org allows member writes (P4, P5).
    db = integration_db
    today = utc_now().date()
    owner, _ = create_member(db, create_organization(db), "admin")
    org = create_organization(db, display_name="Past Due Org", owner_user_id=owner.id)
    admin_user, admin_membership = create_member(db, org, "admin", user=owner)
    member_user, member_membership = create_member(db, org, "member")
    create_member(db, org, "member")
    db.add(
        AccountLicense(
            user_id=owner.id,
            level="office",
            starts=today - timedelta(days=100),
            ends=today - timedelta(days=days_past_end),
            own_limits={},
            revision=1,
        )
    )
    db.flush()
    forget_cached_state()

    scope_session(db, org.id)
    assert current_state(db).phase is expected_phase
    assert admin_user.id == owner.id
    if read_only:
        with pytest.raises(HTTPException) as refused:
            limits.refuse_read_only_write(_write(), db, member_membership)
        assert refused.value.status_code == 403
        assert refused.value.detail["code"] == "license_read_only"
        limits.refuse_read_only_write(_write(), db, admin_membership)
    else:
        limits.refuse_read_only_write(_write(), db, member_membership)
    assert membership_of(db, member_user.id) is not None


def test_ac18_level_change_updates_level_accounts_not_own_limits(
    integration_db: Session,
) -> None:
    # Break: changing a level fails to raise seats or overrides an account's own_limits (P10, P11).
    db = integration_db
    today = utc_now().date()
    owner_level, _ = create_member(db, create_organization(db), "admin")
    owner_custom, _ = create_member(db, create_organization(db), "admin")
    org_level = create_organization(db, display_name="Level Org", owner_user_id=owner_level.id)
    org_custom = create_organization(db, display_name="Custom Org", owner_user_id=owner_custom.id)
    create_member(db, org_level, "admin", user=owner_level)
    create_member(db, org_custom, "admin", user=owner_custom)
    db.add_all(
        [
            AccountLicense(
                user_id=owner_level.id,
                level="office",
                starts=today - timedelta(days=1),
                ends=today + timedelta(days=30),
                own_limits={},
                revision=1,
            ),
            AccountLicense(
                user_id=owner_custom.id,
                level="office",
                starts=today - timedelta(days=1),
                ends=today + timedelta(days=30),
                own_limits={"seats": 25},
                revision=1,
            ),
        ]
    )
    db.flush()
    forget_cached_state()

    level_row = LicenseLevel(level="office", limits={"seats": 30}, revision=1)
    db.add(level_row)
    db.flush()
    forget_cached_state()

    scope_session(db, org_level.id)
    assert current_state(db).terms.limits[Limit.SEATS] == 30
    scope_session(db, org_custom.id)
    assert current_state(db).terms.limits[Limit.SEATS] == 25


def test_get_my_plan_scopes_counts_to_own_org_and_restores_binding(
    application: FastAPI, integration_db: Session
) -> None:
    # Break: /api/auth/me/plan leaves the session bound to own_org or counts another org.
    db = integration_db
    owner, _ = create_member(db, create_organization(db), "admin")
    other_org = create_organization(db, display_name="Other Org")
    own_org = create_organization(db, display_name="My Org", owner_user_id=owner.id)
    create_member(db, own_org, "admin", user=owner)
    create_member(db, own_org, "member")
    create_member(db, own_org, "member")
    db.flush()

    scope_session(db, other_org.id)
    identity = CurrentIdentity(owner, uuid7(), True, False, "aal1")
    application.dependency_overrides[get_db] = lambda: db
    application.dependency_overrides[get_account_identity] = lambda: identity
    response = _client(application, owner, db).get("/api/auth/me/plan")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["own_organization"] == {"id": str(own_org.id), "name": "My Org"}
    assert body["read_only"] is True
    seats = next(item for item in body["limits"] if item["limit"] == "seats")
    assert seats == {"limit": "seats", "allowed": 2, "used": 3}
    assert session_organization(db) == other_org.id


def _office(user_id: Any) -> AccountLicense:
    today = utc_now().date()
    return AccountLicense(
        user_id=user_id, level="office", starts=today - timedelta(days=1),
        ends=today + timedelta(days=30), own_limits={}, revision=1,
    )


@pytest.mark.parametrize("path", ["/api/dashboards", "/api/charts"])
def test_ac7_a_route_of_an_office_feature_follows_the_plan_of_the_organization(
    application: FastAPI, integration_db: Session, path: str
) -> None:
    # Break: the gate runs before the request binds its organization, so everyone is on Free.
    db = integration_db
    org = create_organization(db)
    owner, _ = create_member(db, org, "admin")
    org.owner_user_id = owner.id
    db.flush()
    client = _client(application, owner, db)

    scope_session(db, None)
    free = client.get(path)
    assert free.status_code == 403
    assert free.json()["detail"]["code"] == "edition_required"

    db.add(_office(owner.id))
    db.flush()
    forget_cached_state()
    scope_session(db, None)
    assert client.get(path).status_code == 200


def test_p10_a_new_plan_ends_read_only_without_the_second_wait(integration_db: Session) -> None:
    # Break: the kept read-only answer outlives the plan that caused it.
    db = integration_db
    org = create_organization(db)
    owner, _ = create_member(db, org, "admin")
    org.owner_user_id = owner.id
    create_member(db, org, "member")
    create_member(db, org, "member")
    db.flush()
    scope_session(db, org.id)
    assert state.is_read_only(db) is True

    db.add(_office(owner.id))
    db.flush()
    state._plan_cache.clear()  # what the end of its 30 seconds does in another process
    assert state.is_read_only(db) is False


def test_the_free_preview_counts_an_organization_without_an_owner(
    integration_db: Session,
) -> None:
    # Break: the number the server admin reads leaves out an organization that is on Free.
    db = integration_db
    before = preview_license_level(db, Level.FREE, {"seats": 1})
    org = create_organization(db)
    create_member(db, org, "admin")
    create_member(db, org, "member")
    db.flush()
    after = preview_license_level(db, Level.FREE, {"seats": 1})
    assert after.checked == before.checked + 1
    assert after.organizations_above == before.organizations_above + 1


def test_a_failed_scoped_read_keeps_its_error_and_the_binding(integration_db: Session) -> None:
    # Break: restoring the binding on a failed transaction hides the first error.
    db = integration_db
    bound = create_organization(db)
    other = create_organization(db)
    scope_session(db, bound.id)
    bound_id, other_id = bound.id, other.id

    def _failed_read() -> None:
        with restore_organization_scope(db):
            scope_session(db, other_id)
            db.execute(select(cast(literal("not a number"), Integer)))

    with pytest.raises(DataError):
        _failed_read()
    assert session_organization(db) == bound_id
    assert db.scalar(select(literal(1))) == 1

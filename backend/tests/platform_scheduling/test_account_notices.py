"""Unit tests for device-recovery and license-changed notifications."""

import re
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from pydantic import SecretStr
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity
from app.core.config import get_settings
from app.core.database.organization_scope import ORGANIZATION_SCOPE_KEY
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.licensing.models import AccountLicense
from app.systems.platform.scheduling import (
    notification_creation,
    notification_router,
    notification_sources,
)
from app.systems.platform.scheduling.models import (
    InAppNotification,
    NotificationKind,
    ScheduledWork,
)
from app.systems.server import account_records
from app.systems.server.license_schemas import AccountLicenseUpdate

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
READY_AT = NOW + timedelta(hours=24)
TODAY = date(2026, 12, 30)


def _user(*, user_id: UUID | None = None, status: str = UserStatus.ACTIVE.value) -> User:
    uid = user_id or uuid7()
    return User(
        id=uid,
        email=f"u-{uid.hex[:8]}@example.test",
        username=f"u_{uid.hex[:8]}",
        status=status,
        is_deleted=False,
    )


def _org(*, org_id: UUID | None = None, admin_mfa: bool = False, member_mfa: bool = False):
    return SimpleNamespace(
        id=org_id or uuid7(),
        mfa_require_admin=admin_mfa,
        mfa_require_member=member_mfa,
        mfa_require_guest=False,
        is_deleted=False,
        paused_at=None,
    )


def _membership(
    org_id: UUID, user_id: UUID, *, role: str = "member", status: str = UserStatus.ACTIVE.value
) -> Membership:
    return Membership(
        org_id=org_id,
        user_id=user_id,
        role=role,
        status=status,
        invitation_accepted_at=NOW - timedelta(days=1),
        is_deleted=False,
        expires_at=None,
    )


def _notice(
    *,
    kind: NotificationKind,
    org_id: UUID,
    recipient_id: UUID,
    subject_id: UUID,
    subject_type: str = "user",
) -> InAppNotification:
    return InAppNotification(
        id=uuid7(),
        org_id=org_id,
        kind=kind,
        subject_type=subject_type,
        subject_id=subject_id,
        recipient_id=recipient_id,
        created_at=NOW,
        read_at=None,
        work_id=None,
    )


def test_notification_kinds_and_reference_check_include_s6_kinds() -> None:
    # Break: new kinds or their check-constraint clauses are missing from the ORM model.
    assert NotificationKind.DEVICE_RECOVERY == "device-recovery"
    assert NotificationKind.LICENSE_CHANGED == "license-changed"
    checks = {
        c.name: str(c.sqltext)
        for c in InAppNotification.__table__.constraints
        if c.name == "ck_in_app_notifications_reference"
    }
    clause = checks["ck_in_app_notifications_reference"]
    assert (
        "(kind = 'device-recovery' AND subject_type = 'user' AND work_id IS NULL "
        "AND org_id IS NOT NULL)"
    ) in clause
    assert (
        "(kind = 'license-changed' AND subject_type = 'user' AND work_id IS NULL "
        "AND subject_id = recipient_id AND org_id IS NOT NULL)"
    ) in clause


def test_notify_device_recovery_binds_each_org_notifies_demanding_admins_and_restores_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: wrong recipients, duplicate self notice for admin, missing flush, or leaked org scope.
    from app.systems.access.device_recovery import notices as recovery_notices

    person = _user()
    admin_a = _user()
    admin_b = _user()
    org_a = _org(member_mfa=True)
    org_b = _org(admin_mfa=True, member_mfa=False)
    mem_a = _membership(org_a.id, person.id, role="member")
    mem_b = _membership(org_b.id, person.id, role="member")
    org_c = _org(admin_mfa=True)
    mem_c = _membership(org_c.id, person.id, role="admin")
    inactive_mem = _membership(
        _org().id, person.id, role="member", status=UserStatus.DISABLED.value
    )

    prior_org = uuid7()
    added: list[tuple[UUID | None, UUID, UUID]] = []
    events: list[str] = []
    db = Mock(spec=Session)
    db.info = {ORGANIZATION_SCOPE_KEY: prior_org}
    db.is_active = True
    db.in_transaction.return_value = True
    db.scalar.return_value = person
    db.execute.return_value.tuples.return_value.all.return_value = [
        (org_a, mem_a),
        (org_b, mem_b),
        (org_c, mem_c),
        (_org(member_mfa=True), inactive_mem),
    ]
    db.add.side_effect = lambda row: added.append((row.org_id, row.recipient_id, row.subject_id))
    db.flush.side_effect = lambda: events.append(f"flush:{db.info[ORGANIZATION_SCOPE_KEY]}")

    monkeypatch.setattr(recovery_notices, "refused_as_member", lambda *_a: False)
    monkeypatch.setattr(recovery_notices, "utc_now", lambda: NOW)
    monkeypatch.setattr(
        recovery_notices,
        "scope_session",
        lambda session, org_id: (
            session.info.__setitem__(ORGANIZATION_SCOPE_KEY, org_id),
            events.append(f"scope:{org_id}"),
        ),
    )

    def fake_admins(session: Session) -> list[UUID]:
        current = session.info[ORGANIZATION_SCOPE_KEY]
        if current == org_a.id:
            return [admin_a.id]
        if current == org_c.id:
            return [person.id, admin_b.id]
        return [admin_b.id]

    monkeypatch.setattr(notification_creation, "_organization_admin_ids", fake_admins)

    recovery_notices.notify_device_recovery(db, user_id=person.id, ready_at=READY_AT)

    assert added == [
        (org_a.id, person.id, person.id),
        (org_a.id, admin_a.id, person.id),
        (org_b.id, person.id, person.id),
        (org_c.id, person.id, person.id),
        (org_c.id, admin_b.id, person.id),
    ]
    assert events == [
        f"scope:{org_a.id}",
        f"flush:{org_a.id}",
        f"scope:{org_b.id}",
        f"flush:{org_b.id}",
        f"scope:{org_c.id}",
        f"flush:{org_c.id}",
        f"scope:{prior_org}",
    ]
    assert db.info[ORGANIZATION_SCOPE_KEY] == prior_org
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    ("is_server_admin", "user"),
    [
        (True, _user()),
        (False, None),
        (False, _user(status=UserStatus.DISABLED.value)),
    ],
)
def test_notify_device_recovery_skips_server_admin_and_missing_or_inactive_user(
    monkeypatch: pytest.MonkeyPatch,
    is_server_admin: bool,
    user: User | None,
) -> None:
    # Break: server admin, missing user, or disabled user receives a device-recovery notice.
    from app.systems.access.device_recovery import notices as recovery_notices

    db = Mock(spec=Session)
    db.scalar.return_value = user
    monkeypatch.setattr(recovery_notices, "refused_as_member", lambda *_a: is_server_admin)
    recovery_notices.notify_device_recovery(db, user_id=uuid7(), ready_at=READY_AT)
    db.add.assert_not_called()
    db.commit.assert_not_called()


def test_notify_device_recovery_restores_info_without_sql_when_flush_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: finally calls scope_session on an inactive transaction after a flush error.
    from app.systems.access.device_recovery import notices as recovery_notices

    person = _user()
    org = _org()
    prior_org = uuid7()
    db = Mock(spec=Session)
    db.info = {ORGANIZATION_SCOPE_KEY: prior_org}
    db.is_active = False
    db.scalar.return_value = person
    db.execute.return_value.tuples.return_value.all.return_value = [
        (org, _membership(org.id, person.id))
    ]
    db.flush.side_effect = RuntimeError("flush failed")
    scope_calls: list[UUID | None] = []
    monkeypatch.setattr(recovery_notices, "refused_as_member", lambda *_a: False)
    monkeypatch.setattr(recovery_notices, "utc_now", lambda: NOW)
    monkeypatch.setattr(
        recovery_notices,
        "scope_session",
        lambda session, org_id: (
            session.info.__setitem__(ORGANIZATION_SCOPE_KEY, org_id),
            scope_calls.append(org_id),
        ),
    )

    with pytest.raises(RuntimeError, match="flush failed"):
        recovery_notices.notify_device_recovery(db, user_id=person.id, ready_at=READY_AT)

    assert scope_calls == [org.id]
    assert db.info[ORGANIZATION_SCOPE_KEY] == prior_org


def test_notify_license_changed_helper_builds_owner_scoped_notice() -> None:
    # Break: wrong kind, subject_type, subject_id, recipient_id, or org_id.
    added: list[InAppNotification] = []
    db = Mock(spec=Session)
    db.add.side_effect = added.append
    org_id, owner_id = uuid7(), uuid7()

    notification_creation.notify_license_changed(db, org_id=org_id, owner_id=owner_id)

    assert len(added) == 1
    row = added[0]
    assert row.org_id == org_id
    assert row.recipient_id == owner_id
    assert row.subject_id == owner_id
    assert row.subject_type == "user"
    assert row.kind == NotificationKind.LICENSE_CHANGED
    assert row.work_id is None
    db.commit.assert_not_called()


def test_notification_response_serialization_and_malformed_refusals() -> None:
    # Break: response misses new kinds or accepts invalid work/subject tuples.
    actor = _user()
    other = _user()
    org_id = uuid7()
    db = Mock(spec=Session)

    dr = _notice(
        kind=NotificationKind.DEVICE_RECOVERY,
        org_id=org_id,
        recipient_id=actor.id,
        subject_id=other.id,
    )
    rendered_dr = notification_router._response(db, dr, None, user=actor)
    assert rendered_dr.model_dump() == {
        "id": dr.id,
        "status": "unread",
        "scheduled_for": None,
        "created_at": NOW,
        "read_at": None,
        "kind": "device-recovery",
        "subject_type": "user",
        "subject_id": other.id,
    }

    lc = _notice(
        kind=NotificationKind.LICENSE_CHANGED,
        org_id=org_id,
        recipient_id=actor.id,
        subject_id=actor.id,
    )
    rendered_lc = notification_router._response(db, lc, None, user=actor)
    assert rendered_lc.model_dump() == {
        "id": lc.id,
        "status": "unread",
        "scheduled_for": None,
        "created_at": NOW,
        "read_at": None,
        "kind": "license-changed",
        "subject_type": "user",
        "subject_id": actor.id,
    }

    bad_work = ScheduledWork(id=uuid7(), org_id=org_id)
    bad_cases = [
        (_notice(kind=NotificationKind.DEVICE_RECOVERY, org_id=org_id, recipient_id=actor.id,
                 subject_id=other.id, subject_type="record"), None),
        (dr, bad_work),
        (_notice(kind=NotificationKind.LICENSE_CHANGED, org_id=org_id, recipient_id=actor.id,
                 subject_id=other.id), None),
        (_notice(kind=NotificationKind.LICENSE_CHANGED, org_id=org_id, recipient_id=actor.id,
                 subject_id=actor.id, subject_type="record"), None),
        (lc, bad_work),
    ]
    for bad_notice, work in bad_cases:
        with pytest.raises(HTTPException) as refused:
            notification_router._response(db, bad_notice, work, user=actor)
        assert refused.value.status_code == 404


def test_notification_sources_scopes_device_recovery_and_license_changed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: member sees another person's device-recovery or license-changed skips recipient match.
    user = _user()
    org_id = uuid7()
    db = Mock(spec=Session)
    db.info = {ORGANIZATION_SCOPE_KEY: org_id}
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(notification_sources, "module_filter", lambda *_a: True)
    monkeypatch.setattr(notification_sources, "visible_notification_ids", lambda *_a: [])

    def parts_for(role: str) -> list[str]:
        monkeypatch.setattr(
            notification_sources,
            "require_current_membership",
            lambda *_a: Membership(org_id=org_id, user_id=user.id, role=role, status="active"),
        )
        sql = str(
            notification_sources.additional_notification_ids(db, user).compile(
                dialect=postgresql.dialect(),
                compile_kwargs={"literal_binds": True},
            )
        )
        return [part.split(") OR", 1)[0] for part in sql.split("in_app_notifications.id IN (")]

    admin_parts = parts_for("admin")
    own_recovery, admin_recovery, license_clause = admin_parts[10], admin_parts[11], admin_parts[12]
    assert "'device-recovery'" in own_recovery
    assert "in_app_notifications.subject_id = in_app_notifications.recipient_id" in own_recovery
    assert "'device-recovery'" in admin_recovery
    assert re.search(r"memberships_\d+\.status = 'active'", admin_recovery) is not None
    assert re.search(r"memberships_\d+\.is_deleted IS false", admin_recovery) is not None
    assert "WHERE false" not in admin_recovery
    assert "'license-changed'" in license_clause
    assert "in_app_notifications.subject_id = in_app_notifications.recipient_id" in license_clause

    member_parts = parts_for("member")
    assert "'device-recovery'" in member_parts[10]
    assert "WHERE false" in member_parts[11]
    assert "'license-changed'" in member_parts[12]


@pytest.mark.parametrize(
    ("change", "expect_notice"),
    [
        pytest.param(None, True, id="give"),
        pytest.param({}, False, id="save-without-change"),
        pytest.param({"level": "headquarters"}, True, id="change-level"),
        pytest.param({"starts": TODAY + timedelta(days=1)}, True, id="change-starts"),
        pytest.param({"ends": TODAY + timedelta(days=45)}, True, id="change-ends"),
        pytest.param({"own_limits": {"seats": 50}}, True, id="change-limits"),
    ],
)
def test_set_account_license_notifies_only_on_create_or_change(
    monkeypatch: pytest.MonkeyPatch,
    change: dict[str, object] | None,
    expect_notice: bool,
) -> None:
    # Break: no-op license save emits a notice or a real create/change skips it.
    actor = _user()
    target = _user()
    identity = CurrentIdentity(actor, uuid7(), True, False, "aal2")
    existing = (
        None
        if change is None
        else AccountLicense(
            id=uuid7(),
            user_id=target.id,
            level="office",
            starts=TODAY,
            ends=TODAY + timedelta(days=30),
            own_limits={"seats": 40},
            revision=1,
            is_deleted=False,
        )
    )
    values: dict[str, object] = {
        "level": "office",
        "starts": TODAY,
        "ends": TODAY + timedelta(days=30),
        "own_limits": {"seats": 40},
        "revision": None if existing is None else 1,
        "password": "ok-password",
        **(change or {}),
    }
    payload = AccountLicenseUpdate.model_validate(values)
    db = Mock(spec=Session)
    db.info = {ORGANIZATION_SCOPE_KEY: None}
    db.is_active = True
    notified: list[UUID] = []
    monkeypatch.setattr(account_records, "utc_now", lambda: NOW)
    monkeypatch.setattr(account_records, "confirm_server_admin_password", lambda *_a: actor)
    monkeypatch.setattr(account_records, "_lock_target_user", lambda *_a: target)
    monkeypatch.setattr(account_records, "_lock_account_license", lambda *_a: existing)
    monkeypatch.setattr(account_records, "record_event", lambda *_a, **_k: None)
    monkeypatch.setattr(account_records, "forget_cached_state", lambda: None)
    monkeypatch.setattr(
        account_records,
        "_notify_own_organization_license_changed",
        lambda _db, owner_id: notified.append(owner_id),
    )

    account_records.set_account_license(db, identity, target.id, payload)

    assert notified == ([target.id] if expect_notice else [])
    db.commit.assert_called_once()


def test_notify_own_organization_license_changed_handles_none_and_inactive_flush(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: missing own org binds scope, or flush error tries to issue SQL on inactive session.
    owner_id = uuid7()
    org_id = uuid7()
    prior_org = uuid7()
    db = Mock(spec=Session)
    db.info = {ORGANIZATION_SCOPE_KEY: prior_org}
    db.is_active = False

    monkeypatch.setattr(account_records, "owned_organization_id", lambda *_a: None)
    account_records._notify_own_organization_license_changed(db, owner_id)
    db.add.assert_not_called()
    db.flush.assert_not_called()

    scope_calls: list[UUID | None] = []
    monkeypatch.setattr(account_records, "owned_organization_id", lambda *_a: org_id)
    monkeypatch.setattr(
        account_records,
        "scope_session",
        lambda session, scoped: (
            session.info.__setitem__(ORGANIZATION_SCOPE_KEY, scoped),
            scope_calls.append(scoped),
        ),
    )
    db.flush.side_effect = RuntimeError("db error")

    with pytest.raises(RuntimeError, match="db error"):
        account_records._notify_own_organization_license_changed(db, owner_id)

    assert scope_calls == [org_id]
    assert db.info[ORGANIZATION_SCOPE_KEY] == prior_org


def test_end_account_license_flushes_and_notifies_own_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: ending a license skips flush before org switch or skips the owner notice.
    actor = _user()
    target = _user()
    identity = CurrentIdentity(actor, uuid7(), True, False, "aal2")
    existing = AccountLicense(
        id=uuid7(),
        user_id=target.id,
        level="office",
        starts=TODAY,
        ends=TODAY + timedelta(days=30),
        own_limits={},
        revision=2,
        is_deleted=False,
    )
    order: list[str] = []
    db = Mock(spec=Session)
    db.flush.side_effect = lambda: order.append("flush")
    db.commit.side_effect = lambda: order.append("commit")
    monkeypatch.setattr(account_records, "utc_now", lambda: NOW)
    monkeypatch.setattr(account_records, "confirm_server_admin_password", lambda *_a: actor)
    monkeypatch.setattr(account_records, "_lock_target_user", lambda *_a: target)
    monkeypatch.setattr(account_records, "_lock_account_license", lambda *_a: existing)
    monkeypatch.setattr(
        account_records, "record_event", lambda *_a, **_k: order.append("event")
    )
    monkeypatch.setattr(
        account_records,
        "_notify_own_organization_license_changed",
        lambda _db, owner_id: order.append(f"notify:{owner_id}"),
    )
    monkeypatch.setattr(account_records, "forget_cached_state", lambda: None)

    account_records.end_account_license(db, identity, target.id, 2, SecretStr("ok-password"))

    assert order == ["flush", "event", f"notify:{target.id}", "commit"]

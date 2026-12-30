"""Cloud membership-scoped read contracts, producer attribution, and on-premise controls."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import (
    CurrentIdentity,
    get_current_identity,
    require_admin,
)
from app.common.listing import ListQueryResult, PaginationMetadata
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.organization_scope import scope_session
from app.systems.access.users import (
    acceptance,
    directory,
    invitation_links,
    security,
    sessions_router,
)
from app.systems.access.users import router as users_router
from app.systems.access.users import service as users_service
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.comms.jobs import exports as comms_exports
from app.systems.comms.jobs.models import CommsExport
from app.systems.manage.audit import security_events
from app.systems.manage.audit import service as audit_service
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.health import organization as health_organization
from app.systems.manage.health.schemas import OrganizationBackups
from app.systems.manage.jobs import router as jobs_router
from app.systems.platform.events import publisher
from app.systems.platform.events.models import InvalidationEvent, event_for_entity
from app.systems.platform.scheduling import notification_sources
from app.systems.platform.scheduling.models import ScheduledWork, WorkKind, WorkState
from app.systems.sandbox.lifecycle import execution as lifecycle_execution
from app.systems.sandbox.lifecycle.planning_scope import LifecyclePlan
from app.systems.sandbox.lifecycle.schemas import LifecycleOperation, LifecycleTargetType

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
EARLIER = NOW - timedelta(days=10)
ORG_A = uuid7()
ORG_B = uuid7()


def _sql(expression: object) -> str:
    return str(
        expression.compile(  # type: ignore[attr-defined]
            dialect=postgresql.dialect(),
            compile_kwargs={"literal_binds": True},
        )
    )


def _mock_db(org_id=ORG_A) -> Mock:
    db = Mock(spec=Session)
    db.info = {"slateops.org_id": org_id}
    db.dirty = set()
    return db


def _person(*, accepted_at: datetime | None, user_status: str = "active",
            user_deleted: bool = False, membership_status: str = "active",
            membership_deleted: bool = False) -> tuple[User, Membership]:
    user_id = uuid7()
    user = User(
        id=user_id,
        email="shared@example.test",
        username="secret-b-handle",
        display_name="Secret B Name",
        job_title="Secret B Title",
        status=user_status,
        is_deleted=user_deleted,
        deleted_at=NOW if user_deleted else None,
        created_at=EARLIER - timedelta(days=30),
        updated_at=NOW,
        performed_by=uuid7(),
        avatar_file_id=uuid7(),
    )
    membership = Membership(
        id=uuid7(),
        org_id=ORG_A,
        user_id=user_id,
        role=UserRole.MEMBER.value,
        status=membership_status,
        invitation_sent_at=EARLIER,
        invitation_accepted_at=accepted_at,
        created_at=EARLIER,
        updated_at=EARLIER + timedelta(hours=1),
        deleted_at=NOW if membership_deleted else None,
        is_deleted=membership_deleted,
        performed_by=uuid7(),
    )
    return user, membership


def test_membership_view_cloud_uses_membership_state_and_hides_unaccepted_account(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud leaks User.status/is_deleted or unaccepted profile fields from another org."""
    user, membership = _person(
        accepted_at=None,
        user_status="disabled",
        user_deleted=True,
        membership_status="pending",
        membership_deleted=False,
    )
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    cloud_view = directory.membership_view(user, membership)

    assert cloud_view.status is UserStatus.PENDING
    assert cloud_view.is_deleted is False
    assert cloud_view.deleted_at is None
    assert cloud_view.username == user.email
    assert cloud_view.display_name is None
    assert cloud_view.job_title is None
    assert cloud_view.created_at == membership.created_at
    assert cloud_view.updated_at == membership.updated_at
    assert cloud_view.performed_by == membership.performed_by

    accepted_user, accepted_membership = _person(accepted_at=NOW, membership_status="active")
    accepted_view = directory.membership_view(accepted_user, accepted_membership)
    assert accepted_view.created_at == accepted_membership.created_at
    assert accepted_view.updated_at == accepted_membership.updated_at

    removed_user, removed_membership = _person(accepted_at=NOW, membership_deleted=True)
    removed_membership.former_email = "former@a.example.test"
    removed_membership.former_name = "Former A Name"
    removed_view = directory.membership_view(removed_user, removed_membership)
    assert removed_view.email == "former@a.example.test"
    assert removed_view.username == "former@a.example.test"
    assert removed_view.display_name == "Former A Name"
    assert removed_view.job_title is None
    assert removed_view.created_at == removed_membership.created_at
    assert removed_view.updated_at == removed_membership.updated_at

    legacy_removed_user, legacy_removed = _person(accepted_at=NOW, membership_deleted=True)
    legacy_view = directory.membership_view(legacy_removed_user, legacy_removed)
    assert legacy_view.email == legacy_removed_user.email
    assert legacy_view.username == legacy_removed_user.email
    assert legacy_view.display_name is None
    assert legacy_view.job_title is None

    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    on_prem_view = directory.membership_view(user, membership)
    assert on_prem_view.status is UserStatus.DISABLED
    assert on_prem_view.is_deleted is True
    assert on_prem_view.username == "secret-b-handle"
    assert on_prem_view.display_name == "Secret B Name"


def test_get_user_cloud_returns_deleted_account_when_membership_exists(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: GET /api/users/{id} hides an org membership in cloud when User.is_deleted is True."""
    user, membership = _person(accepted_at=NOW, user_deleted=True, membership_deleted=False)
    admin = User(id=uuid7(), email="a@example.test", username="admin-a", status="active")
    db = _mock_db()
    monkeypatch.setattr(users_router, "load_user", lambda *_a: user)
    monkeypatch.setattr(users_router, "directory_membership", lambda *_a: membership)
    app = FastAPI()
    app.include_router(users_router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[require_admin] = lambda: admin

    with TestClient(app) as client:
        monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
        cloud_response = client.get(f"/api/users/{user.id}")
        monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
        on_prem_response = client.get(f"/api/users/{user.id}")

    assert cloud_response.status_code == 200
    assert cloud_response.json()["is_deleted"] is False
    assert cloud_response.json()["status"] == "active"
    assert on_prem_response.status_code == 404


def test_directory_list_and_summary_scope_queries_and_avatar_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud directory leaks sessions, observations, avatar, or User state across orgs."""
    pending, pending_membership = _person(accepted_at=None, membership_status="pending")
    captured: list[str] = []

    def fake_list(db, statement, params, spec):
        captured.append(_sql(statement))
        captured.append(_sql(spec.sort_fields[directory.UserSortField.NAME]))
        captured.append(_sql(spec.deleted_field))
        return ListQueryResult(
            items=[pending],
            pagination=PaginationMetadata(limit=20, offset=0, count=1, total=1, has_more=False),
        )

    def fake_db() -> Mock:
        db = _mock_db()
        db.scalars.return_value = [pending_membership]
        def execute(statement):
            captured.append(_sql(statement))
            result = Mock()
            result.mappings.return_value = [{
                "user_id": pending.id,
                "active_session_count": 0,
                "mfa_verified_totp": None,
                "mfa_observed_at": None,
                "last_sign_in_at": None,
                "last_active_at": None,
            }]
            result.one.return_value = (0, 0, 0, 0)
            return result
        db.execute.side_effect = execute
        db.scalars.side_effect = lambda stmt: (
            Mock(all=lambda: [])
            if "departments" in str(stmt)
            else [pending_membership]
        )
        return db

    monkeypatch.setattr(directory, "execute_standard_list", fake_list)
    monkeypatch.setattr(directory, "load_platform_policy", lambda _db: SimpleNamespace(
        session_timeout_minutes=60, session_absolute_lifetime_minutes=None
    ))
    params = directory.UserListRequest(status="active", mfa="unknown", history="inactive")

    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    cloud_result = directory.directory_list(fake_db(), params, NOW, org_id=ORG_A)
    list_sql, name_sql, deleted_sql, metadata_sql = captured[:4]
    captured.clear()
    directory.directory_list(
        fake_db(), directory.UserListRequest(status="active"), NOW, org_id=ORG_A
    )
    status_list_sql = captured[0]
    captured.clear()
    summary = directory.directory_summary(fake_db(), NOW, 30, org_id=ORG_A)

    assert cloud_result.items[0].avatar_url is None
    assert cloud_result.items[0].mfa_verified_totp is None
    assert cloud_result.items[0].mfa_observed_at is None
    assert cloud_result.items[0].last_sign_in_at is None
    assert cloud_result.items[0].last_active_at is None
    assert "identity_sessions.active_org_id =" in metadata_sql
    assert "identity_sessions.ended_org_ids" in metadata_sql
    assert "identity_mfa_observations" not in metadata_sql
    assert "memberships_1" not in metadata_sql
    list_where = list_sql.split("WHERE ", 1)[1]
    assert list_where == "false"
    status_where = status_list_sql.split("WHERE ", 1)[1]
    assert "users.status" not in status_where
    assert "memberships.status" in status_where
    assert "identity_mfa_observations" not in status_where
    assert "users.is_deleted" not in deleted_sql
    assert "memberships.invitation_accepted_at IS NOT NULL" in name_sql
    assert "memberships.former_email" in name_sql
    assert "memberships.former_name" in name_sql
    assert captured == []
    assert summary.admins_without_mfa == 0
    assert summary.admins_mfa_unknown == 0
    assert summary.no_recorded_sign_in == 0
    assert summary.inactive_people == 0

    captured.clear()
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    on_prem_result = directory.directory_list(fake_db(), params, NOW, org_id=ORG_A)
    on_prem_list_sql, _, on_prem_deleted_sql, on_prem_meta_sql = captured[:4]
    captured.clear()
    directory.directory_summary(fake_db(), NOW, 30, org_id=ORG_A)
    on_prem_summary_sql = captured[0]

    assert on_prem_result.items[0].avatar_url == f"/api/users/{pending.id}/avatar"
    assert "active_org_id" not in on_prem_meta_sql
    assert "memberships_1" not in on_prem_meta_sql
    assert "users.status" in on_prem_list_sql.split("WHERE ", 1)[1]
    assert "users.is_deleted" in on_prem_deleted_sql
    assert "memberships_1" not in on_prem_summary_sql


def test_admin_session_queries_scope_to_active_org_and_live_memberships_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud admin session views expose other-org sessions or removed members."""
    admin = User(id=uuid7(), email="a@example.test", username="admin-a", status="active")
    target = User(id=uuid7(), email="t@example.test", username="target", status="active")
    identity = CurrentIdentity(admin, uuid7(), False, False)
    db = _mock_db()
    captured: list[str] = []

    def fake_list(_db, statement, _params, _spec):
        captured.append(_sql(statement))
        return ListQueryResult(
            items=[],
            pagination=PaginationMetadata(limit=20, offset=0, count=0, total=0, has_more=False),
        )

    db.scalar.return_value = uuid7()
    db.execute.return_value.mappings.return_value.all.return_value = []
    monkeypatch.setattr(sessions_router, "require_fresh_exact_admin", lambda *_a: admin)
    monkeypatch.setattr(sessions_router, "load_user", lambda *_a: target)
    monkeypatch.setattr(sessions_router, "execute_standard_list", fake_list)
    monkeypatch.setattr(sessions_router, "load_platform_policy", lambda _db: SimpleNamespace(
        session_timeout_minutes=60, session_absolute_lifetime_minutes=None
    ))
    app = FastAPI()
    app.include_router(sessions_router.router, prefix="/api")
    app.include_router(sessions_router.auth_router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_identity] = lambda: identity

    with TestClient(app) as client:
        monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
        assert client.get("/api/auth/admin-sessions").status_code == 200
        assert client.get(f"/api/users/{target.id}/sessions").status_code == 200
        target_sql_cloud = _sql(db.scalar.call_args.args[0])
        collection_cloud, user_cloud = captured
        captured.clear()

        monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
        assert client.get("/api/auth/admin-sessions").status_code == 200
        assert client.get(f"/api/users/{target.id}/sessions").status_code == 200
        target_sql_on_prem = _sql(db.scalar.call_args.args[0])
        collection_on_prem, user_on_prem = captured

    assert f"identity_sessions.active_org_id = '{ORG_A}'" in collection_cloud
    assert "identity_sessions.ended_org_ids" in collection_cloud
    assert "memberships.is_deleted IS false" in collection_cloud
    assert "memberships.status = 'active'" in collection_cloud
    assert f"identity_sessions.active_org_id = '{ORG_A}'" in user_cloud
    assert "identity_sessions.ended_org_ids" in user_cloud
    assert "memberships.is_deleted IS false" in target_sql_cloud
    assert "memberships.status = 'active'" in target_sql_cloud
    assert "active_org_id" not in collection_on_prem.split("WHERE ", 1)[1]
    assert "active_org_id" not in user_on_prem.split("WHERE ", 1)[1]
    assert "is_deleted" not in target_sql_on_prem
    assert "memberships.status" not in target_sql_on_prem


def test_security_events_and_audit_filters_drop_unscoped_arms_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud org reads include unscoped account events or account audit rows."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    cloud_events = _sql(security_events.security_events_of_bound_organization(operator=True))
    cloud_audit = _sql(audit_service.audit_log_statement())
    cloud_sign_ins_db = _mock_db()
    cloud_sign_ins_db.execute.return_value.all.return_value = []
    health_organization._sign_in_counts(cloud_sign_ins_db, NOW - timedelta(days=7))
    cloud_sign_in_sql = _sql(cloud_sign_ins_db.execute.call_args.args[0])

    assert "IS NULL" not in cloud_events
    org_setting = "nullif(current_setting('slateops.org_id', true), '')::uuid"
    assert f"security_events.org_id = {org_setting}" in cloud_events
    assert "IS NULL" not in cloud_audit
    assert f"audit_logs.org_id = {org_setting}" in cloud_audit
    assert "security_events.org_id IS NULL" not in cloud_sign_in_sql

    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    on_prem_events = _sql(security_events.security_events_of_bound_organization(operator=True))
    on_prem_audit = _sql(audit_service.audit_log_statement())

    assert "security_events.org_id IS NULL" in on_prem_events
    assert "workspace.security_policy_change" in on_prem_events
    assert "audit_logs.org_id IS NULL" in on_prem_audit


def test_health_backups_return_unknown_without_querying_server_tables_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud org health leaks server backup state or queries backup tables."""
    db = _mock_db()
    admin = User(id=uuid7(), email="a@example.test", username="admin-a", status="active")
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(
        health_organization,
        "current_membership",
        lambda *_a: Membership(org_id=ORG_A, user_id=admin.id, role="admin", status="active"),
    )
    monkeypatch.setattr(health_organization, "installation_id", lambda _db: "inst")
    monkeypatch.setattr(health_organization, "_failed_jobs", lambda *_a: 2)
    monkeypatch.setattr(health_organization, "_sign_in_counts", lambda *_a: (0, 0))
    monkeypatch.setattr(health_organization, "storage_used_bytes", lambda _db: 123)

    freshness = health_organization.backup_freshness(db, "inst", NOW)
    status = health_organization.organization_status(db, admin, now=NOW)

    expected = OrganizationBackups(state="unknown", last_success_at=None, last_result=None)
    assert freshness == expected
    assert status is not None and status.backups == expected
    db.scalar.assert_not_called()

    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    db.scalar.return_value = None
    on_prem_freshness = health_organization.backup_freshness(db, "inst", NOW)
    assert on_prem_freshness.state == "no_schedule"
    assert db.scalar.call_count >= 1


def test_publisher_routes_account_invalidations_only_to_live_memberships() -> None:
    """Break: removed organizations still receive users or avatar invalidations."""
    user_id = uuid7()
    calls: list[tuple[str, tuple[object, ...] | None]] = []

    class Conn:
        def execute(self, statement: str, parameters=None):
            calls.append((statement, parameters))
            result = Mock()
            result.fetchall.return_value = [(user_id, ORG_B)]
            return result

    user_event = event_for_entity("users", user_id)
    avatar_event = event_for_entity("files", uuid7(), account_id=user_id)
    removal_event = InvalidationEvent("memberships", entity_id=uuid7(), org_id=ORG_A)
    assert user_event is not None and avatar_event is not None

    publisher._notify(Conn(), (user_event, avatar_event, removal_event))

    membership_query, params = calls[0]
    assert "FROM public.memberships" in membership_query
    assert "is_deleted IS FALSE" in membership_query
    assert params == ([user_id],)
    notified = [payload for statement, (_ch, payload) in calls[1:] if "pg_notify" in statement]
    assert len(notified) == 3
    assert all(str(ORG_A) not in item for item in notified[:2])
    assert str(ORG_B) in notified[0] and str(ORG_B) in notified[1]
    assert '"entity":"memberships"' in notified[2] and str(ORG_A) in notified[2]


def test_publisher_cloud_routes_account_invalidations_only_to_active_accepted_live_memberships(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y7): cloud account invalidations reach pending, paused, removed, or expired orgs."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    user_id = uuid7()
    calls: list[tuple[str, tuple[object, ...] | None]] = []

    class Conn:
        def execute(self, statement: str, parameters=None):
            calls.append((statement, parameters))
            result = Mock()
            result.fetchall.return_value = [(user_id, ORG_B)]
            return result

    user_event = event_for_entity("users", user_id)
    assert user_event is not None

    publisher._notify(Conn(), (user_event,))

    membership_query, params = calls[0]
    assert "FROM public.memberships" in membership_query
    assert "is_deleted IS FALSE" in membership_query
    assert "status = 'active'" in membership_query
    assert "invitation_accepted_at IS NOT NULL" in membership_query
    assert "expires_at IS NULL OR expires_at >" in membership_query
    assert params == ([user_id],)


def test_notification_sources_hides_removed_accepted_person_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: cloud invitation-accepted notification remains visible after member removal."""
    db = _mock_db()
    user = User(id=uuid7(), email="a@example.test", username="admin-a", status="active")
    monkeypatch.setattr(
        notification_sources,
        "require_current_membership",
        lambda *_a: Membership(org_id=ORG_A, user_id=user.id, role="admin", status="active"),
    )
    monkeypatch.setattr(notification_sources, "module_filter", lambda *_a: True)
    monkeypatch.setattr(notification_sources, "visible_notification_ids", lambda *_a: [])

    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    cloud_sql = _sql(notification_sources.additional_notification_ids(db, user))
    assert "memberships_1.is_deleted IS false" in cloud_sql

    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    on_prem_sql = _sql(notification_sources.additional_notification_ids(db, user))
    assert "memberships_1.is_deleted IS false" not in on_prem_sql


def test_organization_security_event_producers_attribute_org_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break: organization events are written with org_id=None and vanish from cloud org reads."""
    db = _mock_db(ORG_A)
    actor_id, target_id = uuid7(), uuid7()
    recorded: list[tuple[str, object]] = []

    def capture(_db, payload, *, org_id=None):
        recorded.append((payload.event_type, org_id))

    # 1. users/security.py commit_event
    monkeypatch.setattr(security, "append_security_event", capture)
    op = security.Operation(
        security.Actor(actor_id, uuid7(), Mock()),
        security.Binding(target_id, uuid7(), "t@example.test"),
        "recovery",
    )
    security.commit_event(db, op, SecurityEventOutcome.ATTEMPT)
    security.commit_event(db, op, SecurityEventOutcome.SUCCESS)

    # 2. users/acceptance.py append_invitation_acceptance_success
    monkeypatch.setattr(acceptance, "append_security_event", capture)
    scope_session(db, ORG_B)
    acceptance.append_invitation_acceptance_success(db, uuid7(), target_id)
    scope_session(db, ORG_A)

    # 3. users/sessions_router.py (admin vs self-service)
    monkeypatch.setattr(sessions_router, "append_security_event", capture)
    monkeypatch.setattr(sessions_router, "require_fresh_exact_admin", lambda *_a: User(id=actor_id))
    monkeypatch.setattr(sessions_router, "load_user", lambda *_a: User(id=target_id))
    monkeypatch.setattr(sessions_router, "revoke_session", lambda *_a, **_k: True)
    monkeypatch.setattr(sessions_router, "revoke_user_sessions", lambda *_a, **_k: 1)
    db.scalar.return_value = uuid7()
    admin_id = CurrentIdentity(User(id=actor_id, status="active"), uuid7(), False, False)
    sessions_router.revoke_user_session(target_id, uuid7(), admin_id, db)
    sessions_router.revoke_one_session(uuid7(), admin_id, Mock(), db)

    # 4. users/invitation_links.py new_invitation_link
    monkeypatch.setattr(invitation_links, "append_security_event", capture)
    monkeypatch.setattr(invitation_links.service, "require_fresh_exact_admin", lambda *_a: None)
    monkeypatch.setattr(invitation_links, "_failed", lambda *_a: None)
    pending, pending_m = _person(
        accepted_at=None, user_status="pending", membership_status="pending"
    )
    pending.supabase_user_id = uuid7()
    pending_m.provider_invitation_operation_id = uuid7()
    pending_m.org_id = ORG_B
    monkeypatch.setattr(invitation_links, "require_fresh_exact_admin", lambda *_a: None)
    monkeypatch.setattr(invitation_links.service, "_lock_profile", lambda *_a: pending)
    monkeypatch.setattr(invitation_links.service, "get_user", lambda *_a: pending)
    monkeypatch.setattr(
        invitation_links.invitation_provider,
        "prepare_invitation_user",
        lambda *_a, **_k: SimpleNamespace(id=pending.supabase_user_id),
    )
    monkeypatch.setattr(
        invitation_links,
        "generate_invitation_link",
        lambda *_a: SimpleNamespace(
            user=SimpleNamespace(id=pending.supabase_user_id), hashed_token="h" * 32
        ),
    )
    db.scalars.return_value.one_or_none.return_value = pending_m
    invitation_links.new_invitation_link(db, pending.id, actor_id=actor_id, client=Mock())

    # 5. users/service.py revoke_invitation
    monkeypatch.setattr(users_service, "append_security_event", capture)
    monkeypatch.setattr(users_service, "require_fresh_exact_admin", lambda *_a: None)
    monkeypatch.setattr(users_service, "_lock_profile", lambda *_a: pending)
    monkeypatch.setattr(users_service, "revoke_user_sessions", lambda *_a, **_k: 0)
    pending_m.invitation_sent_at = NOW
    db.scalars.return_value.one_or_none.return_value = pending_m
    users_service.revoke_invitation(db, pending.id, actor_id=actor_id)

    # 6. manage/jobs/router.py retry_job (non-backup vs backup)
    monkeypatch.setattr(jobs_router, "append_security_event", capture)
    monkeypatch.setattr(jobs_router, "require_fresh_exact_admin", lambda *_a: None)
    monkeypatch.setattr(jobs_router.backups, "installation_id", lambda _db: "inst")
    monkeypatch.setattr(jobs_router.registry, "jobs_query", lambda _inst: (Mock(), Mock()))
    monkeypatch.setattr(jobs_router.registry, "response", lambda _row: Mock(id=uuid7()))
    for kind in ("report-run", "backup"):
        monkeypatch.setitem(
            jobs_router.registry.REGISTRY,
            kind,
            SimpleNamespace(retry=lambda *_a: (uuid7(), False)),
        )
        db.scalar.return_value = object()
        jobs_router.retry_job(
            kind, uuid7(), User(id=actor_id), db, SimpleNamespace(headers={}), idempotency_key="k"
        )

    # 7. comms/jobs/exports.py download
    monkeypatch.setattr(comms_exports, "append_security_event", capture)
    monkeypatch.setattr(comms_exports, "admin", lambda *_a: None)
    from contextlib import nullcontext

    monkeypatch.setattr(comms_exports, "hold_file_worker", lambda _r: nullcontext())
    monkeypatch.setattr(comms_exports, "reserve_download", lambda _s: None)
    import hashlib
    content = b"id\n1\n"
    job = CommsExport(
        id=uuid7(),
        org_id=ORG_B,
        requested_by=actor_id,
        request={"format": "csv", "conversation_ids": [str(uuid7())]},
        cleanup_pending=False,
        artifact_upload_confirmed=True,
        artifact_key="k",
        artifact_size=len(content),
        artifact_sha256=hashlib.sha256(content).hexdigest(),
    )
    work = ScheduledWork(org_id=ORG_B, kind=WorkKind.COMMS_EXPORT, state=WorkState.SUCCEEDED)
    monkeypatch.setattr(comms_exports.service, "load", lambda *_a, **_k: (job, work))
    monkeypatch.setattr(comms_exports.service, "current_sources", lambda *_a, **_k: None)
    db.get.return_value = User(id=actor_id)
    storage = Mock(download=Mock(return_value=content))
    comms_exports.download(job.id, Mock(), db, User(id=actor_id), storage)

    # 8. sandbox/lifecycle/execution.py _record_purge_security_event
    monkeypatch.setattr(lifecycle_execution, "append_security_event", capture)
    monkeypatch.setattr(
        lifecycle_execution,
        "get_audit_context",
        lambda _db: SimpleNamespace(
            request_id=uuid7(), request_method="POST", request_path="/api/lifecycle/purge"
        ),
    )
    plan = LifecyclePlan(
        target_type=LifecycleTargetType.RECORD,
        target_id=target_id,
        operation=LifecycleOperation.PURGE,
        actor_id=actor_id,
        scope_ids={},
        rows=(),
        edge_states=(),
        external_impacts=(),
        key_strips=(),
        blockers=(),
        impact_digest="d",
    )
    lifecycle_execution._record_purge_security_event(db, plan)

    assert recorded == [
        ("identity.recovery", ORG_A),
        ("identity.recovery", ORG_A),
        ("user.invitation_acceptance", ORG_B),
        ("identity.session_revocation", ORG_A),
        ("identity.session_revocation", None),
        ("user.invitation_link", ORG_B),
        ("user.invitation_revocation", ORG_B),
        ("job.retry", ORG_A),
        ("job.retry", None),
        ("comms.export.downloaded", ORG_B),
        ("lifecycle.record_purge", ORG_A),
    ]

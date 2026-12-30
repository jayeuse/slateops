"""PostgreSQL contracts for cloud membership-scoped reads and on-premise controls (PC-7)."""

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.common.dependencies.auth import CurrentIdentity, get_current_identity
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.organization_scope import scope_session
from app.core.integrations.supabase_auth import ProviderUser
from app.systems.access.identity.models import IdentityMfaObservation, IdentitySession
from app.systems.access.users import acceptance
from app.systems.access.users import service as users_service
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.manage.audit.models import AuditAction, AuditLog, SecurityEvent
from app.systems.manage.audit.models import SecurityEventOutcome as Outcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.health import organization as health_organization
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.reports.models import Report
from app.systems.platform.events import publisher
from app.systems.platform.events.models import event_for_entity
from app.systems.platform.scheduling.models import (
    InAppNotification,
    NotificationKind,
    ScheduledWork,
)
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.models import SandboxDocument
from app.systems.sandbox.designs.service import canonical_document
from app.systems.sandbox.lifecycle.execution import purge_lifecycle
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from tests.access.cloud_plan_support import give_office
from tests.conftest import create_member, create_organization
from tests.organization_scope_support import scoped_override
from tests.route_app_support import route_app
from tests.sandbox_designs.fixtures import empty_document

pytestmark = pytest.mark.integration


def _session_row(
    db: Session,
    user: User,
    org: WorkspaceProfile,
    *,
    now: datetime,
    user_agent: str,
) -> IdentitySession:
    row = IdentitySession(
        id=uuid7(),
        user_id=user.id,
        active_org_id=org.id,
        provider_user_id=user.supabase_user_id,
        provider_session_id=uuid7(),
        refresh_token_digest=uuid7().hex * 2,
        csrf_token_digest=uuid7().hex * 2,
        created_at=now - timedelta(minutes=5),
        refreshed_at=now - timedelta(minutes=1),
        expires_at=now + timedelta(hours=2),
        user_agent=user_agent,
    )
    db.add(row)
    db.flush()
    return row


def _client(
    db: Session,
    actor: User,
    org: WorkspaceProfile,
    *,
    session_id: Any = None,
) -> TestClient:
    app = route_app()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = scoped_override(lambda: actor, org_id=org.id)
    if session_id is not None:
        app.dependency_overrides[get_current_identity] = scoped_override(
            lambda: CurrentIdentity(actor, session_id, False, False),
            org_id=org.id,
        )
    return TestClient(app)


def _cloud_world(
    db: Session,
) -> tuple[WorkspaceProfile, WorkspaceProfile, User, User, Membership, Membership, datetime]:
    now = datetime.now(UTC)
    org_a = create_organization(db)
    org_b = create_organization(db)
    admin_a, _ = create_member(db, org_a, "admin", supabase_user_id=uuid7(),
                               invitation_accepted_at=now)
    shared, member_a = create_member(
        db,
        org_a,
        "admin",
        supabase_user_id=uuid7(),
        invitation_accepted_at=now,
        username=f"shared-handle-{uuid7().hex[:8]}",
        display_name=f"Shared Display {uuid7().hex[:8]}",
        job_title=f"Shared Title {uuid7().hex[:8]}",
    )
    _, member_b = create_member(
        db, org_b, "member", user=shared, invitation_accepted_at=now
    )
    # The owner is another account, so the plan has room and the audit viewer, and the
    # administrator of these tests stays an administrator who is not the owner.
    owner_a, _ = create_member(db, org_b, "member", invitation_accepted_at=now)
    org_a.owner_user_id = owner_a.id
    give_office(db, owner_a.id)
    db.commit()
    return org_a, org_b, admin_a, shared, member_a, member_b, now


def test_cloud_admin_of_a_sees_nothing_from_b_or_account_rows_for_shared_person(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-1 (PC-7): unique values written in B and account events never appear to A."""
    db = integration_db
    org_a, org_b, admin_a, shared, _member_a, _member_b, now = _cloud_world(db)
    marker_b_event = f"event-marker-{uuid7().hex}"
    marker_b_audit = f"audit-marker-{uuid7().hex}"
    marker_acct_event = f"acct-event-{uuid7().hex}"
    marker_acct_audit = f"acct-audit-{uuid7().hex}"
    ua_a = f"AgentA-{uuid7().hex}"
    ua_b = f"AgentB-{uuid7().hex}"
    admin_session = _session_row(db, admin_a, org_a, now=now, user_agent=f"AdminA-{uuid7().hex}")
    session_a = _session_row(db, shared, org_a, now=now, user_agent=ua_a)
    session_b = _session_row(db, shared, org_b, now=now, user_agent=ua_b)
    db.add(
        IdentityMfaObservation(
            user_id=shared.id,
            observed_provider_user_id=shared.supabase_user_id,
            verified_totp=False,
            observed_at=now,
            last_sign_in_at=now - timedelta(days=40),
            last_active_at=now - timedelta(days=40),
        )
    )
    event_a = append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="user.invitation",
            outcome=Outcome.SUCCESS,
            source="tests",
            operation_id=uuid7(),
            actor_id=admin_a.id,
            subject_id=shared.id,
        ),
        org_id=org_a.id,
    )
    event_b = append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="user.invitation",
            outcome=Outcome.SUCCESS,
            source="tests",
            operation_id=uuid7(),
            actor_id=shared.id,
            subject_id=shared.id,
            reason=marker_b_event,
        ),
        org_id=org_b.id,
    )
    event_acct = append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="identity.sign_in_failure",
            outcome=Outcome.FAILURE,
            source="tests",
            operation_id=uuid7(),
            actor_id=shared.id,
            subject_id=shared.id,
            reason=marker_acct_event,
        ),
    )
    # Read before the request binds organization A, which hides the rows of B.
    event_a_id, event_b_id, event_acct_id = event_a.id, event_b.id, event_acct.id
    audit_b_id, audit_acct_id = uuid7(), uuid7()
    db.connection().execute(
        AuditLog.__table__.insert().values(
            [
                {
                    "id": audit_b_id,
                    "org_id": org_b.id,
                    "action": AuditAction.UPDATE,
                    "entity_type": "reports",
                    "entity_id": uuid7(),
                    "performed_by": shared.id,
                    "after": {"marker": marker_b_audit},
                },
                {
                    "id": audit_acct_id,
                    "org_id": None,
                    "action": AuditAction.UPDATE,
                    "entity_type": "users",
                    "entity_id": shared.id,
                    "performed_by": shared.id,
                    "after": {"marker": marker_acct_audit},
                },
            ]
        )
    )
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a, session_id=admin_session.id) as client:
        people = client.get(f"/api/users?ids={shared.id}")
        detail = client.get(f"/api/users/{shared.id}")
        summary = client.get("/api/users/summary")
        unknown_mfa_list = client.get("/api/users?mfa=unknown&limit=100")
        without_mfa_list = client.get("/api/users?mfa=without&limit=100")
        no_sign_in_list = client.get("/api/users?history=no-recorded-sign-in&limit=100")
        inactive_list = client.get("/api/users?history=inactive&limit=100")
        all_sessions = client.get("/api/auth/admin-sessions?limit=100")
        person_sessions = client.get(f"/api/users/{shared.id}/sessions")
        events_list = client.get("/api/security-events?limit=100")
        events_export = client.get("/api/security-events/export")
        event_b_detail = client.get(f"/api/security-events/{event_b_id}")
        event_acct_detail = client.get(f"/api/security-events/{event_acct_id}")
        audits_list = client.get("/api/audit-logs?limit=100")
        audits_options = client.get("/api/audit-logs/options")
        audits_export = client.get("/api/audit-logs/export")
        audit_b_detail = client.get(f"/api/audit-logs/{audit_b_id}")
        audit_acct_detail = client.get(f"/api/audit-logs/{audit_acct_id}")

    assert people.status_code == detail.status_code == summary.status_code == 200
    row = people.json()["items"][0]
    assert row["active_session_count"] == 1
    assert row["mfa_verified_totp"] is None
    assert row["mfa_observed_at"] is None
    assert row["last_sign_in_at"] is None
    assert row["last_active_at"] is None
    assert summary.json()["admins_without_mfa"] == 0
    assert summary.json()["admins_mfa_unknown"] == 0
    assert summary.json()["no_recorded_sign_in"] == 0
    assert summary.json()["inactive_people"] == 0
    assert unknown_mfa_list.json()["items"] == []
    assert without_mfa_list.json()["items"] == []
    assert no_sign_in_list.json()["items"] == []
    assert inactive_list.json()["items"] == []
    assert all_sessions.status_code == person_sessions.status_code == 200
    assert {item["id"] for item in person_sessions.json()["items"]} == {str(session_a.id)}
    assert str(session_b.id) not in all_sessions.text and ua_b not in all_sessions.text
    assert ua_a in all_sessions.text
    assert str(event_a_id) in events_list.text and str(event_a_id) in events_export.text
    assert event_b_detail.status_code == event_acct_detail.status_code == 404
    assert audit_b_detail.status_code == audit_acct_detail.status_code == 404
    combined = (
        people.text + detail.text + summary.text + all_sessions.text + person_sessions.text
        + events_list.text + events_export.text + audits_list.text + audits_options.text
        + audits_export.text
    )
    for forbidden in (
        str(org_b.id), marker_b_event, marker_b_audit, marker_acct_event, marker_acct_audit, ua_b
    ):
        assert forbidden not in combined


def test_cloud_before_acceptance_shows_only_typed_email_and_membership_times(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-2: unaccepted invitations expose no username, name, title, avatar, or account times."""
    db = integration_db
    org_a = create_organization(db)
    org_b = create_organization(db)
    admin_a, _ = create_member(db, org_a, "admin", supabase_user_id=uuid7(),
                               invitation_accepted_at=datetime.now(UTC))
    secret_handle = f"b-handle-{uuid7().hex[:8]}"
    secret_name = f"B Secret Name {uuid7().hex[:8]}"
    secret_title = f"B Secret Title {uuid7().hex[:8]}"
    user, _ = create_member(
        db,
        org_b,
        "member",
        supabase_user_id=uuid7(),
        invitation_accepted_at=datetime.now(UTC),
        username=secret_handle,
        display_name=secret_name,
        job_title=secret_title,
        phone="+15550001111",
        bio="secret bio",
    )
    membership_a = Membership(
        id=uuid7(),
        org_id=org_a.id,
        user_id=user.id,
        role=UserRole.MEMBER.value,
        status=UserStatus.PENDING.value,
        invitation_sent_at=datetime.now(UTC),
        invitation_accepted_at=None,
    )
    db.add(membership_a)
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a) as client:
        listed = client.get(f"/api/users?ids={user.id}")
        detail = client.get(f"/api/users/{user.id}")
        search_hit = client.get("/api/users", params={"search": secret_name})
        summary = client.get("/api/users/summary")

    assert listed.status_code == detail.status_code == summary.status_code == 200
    assert search_hit.status_code == 200 and search_hit.json()["items"] == []
    item = listed.json()["items"][0]
    assert item["username"] == user.email
    assert item["display_name"] is None and item["job_title"] is None
    assert item["avatar_url"] is None
    assert item["mfa_verified_totp"] is None and item["last_sign_in_at"] is None
    assert item["last_active_at"] is None and item["active_session_count"] == 0
    assert detail.json()["username"] == user.email
    assert detail.json()["display_name"] is None and detail.json()["job_title"] is None
    assert secret_handle not in listed.text + detail.text
    assert secret_name not in listed.text + detail.text
    assert secret_title not in listed.text + detail.text


def test_cloud_after_removal_hides_new_facts_sessions_notices_and_invalidations(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-3: removing a member stops new sessions, facts, notices, and invalidations in A."""
    db = integration_db
    org_a, org_b, admin_a, shared, member_a, _member_b, now = _cloud_world(db)
    member_a.is_deleted = True
    member_a.deleted_at = now
    admin_session = _session_row(db, admin_a, org_a, now=now, user_agent="AdminA")
    _session_row(db, shared, org_a, now=now, user_agent=f"AfterRemoval-{uuid7().hex}")
    db.add(
        IdentityMfaObservation(
            user_id=shared.id,
            observed_provider_user_id=shared.supabase_user_id,
            verified_totp=True,
            observed_at=now,
            last_sign_in_at=now,
            last_active_at=now,
        )
    )
    scope_session(db, org_a.id)
    db.add(
        InAppNotification(
            org_id=org_a.id,
            recipient_id=admin_a.id,
            kind=NotificationKind.INVITATION_ACCEPTED,
            subject_type="user",
            subject_id=shared.id,
        )
    )
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a, session_id=admin_session.id) as client:
        removed_row = client.get(f"/api/users?deleted=only&ids={shared.id}").json()["items"][0]
        assert removed_row["is_deleted"] is True
        assert removed_row["active_session_count"] == 0
        assert removed_row["mfa_verified_totp"] is None
        assert removed_row["last_sign_in_at"] is None
        assert removed_row["last_active_at"] is None
        assert client.get(f"/api/users/{shared.id}/sessions").status_code == 404
        assert str(shared.id) not in client.get("/api/auth/admin-sessions").text
        assert client.get("/api/notifications").json()["items"] == []

    user_event = event_for_entity("users", shared.id)
    assert user_event is not None
    notified: list[str] = []

    class Conn:
        def execute(self, statement: str, parameters: Any = None) -> Any:
            if "pg_notify" in statement:
                notified.append(parameters[1])
                return Mock()
            rows = db.execute(
                select(Membership.user_id, Membership.org_id).where(
                    Membership.user_id.in_(parameters[0]),
                    Membership.is_deleted.is_(False),
                )
            ).all()
            return Mock(fetchall=lambda: rows)

    publisher._notify(Conn(), (user_event,))
    assert len(notified) == 1 and str(org_b.id) in notified[0] and str(org_a.id) not in notified[0]


def test_organization_events_appear_only_in_their_own_organization(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-4: invitation, acceptance, session end, retry, and purge events carry their org_id."""
    db = integration_owner_db
    org_a, org_b, admin_a, _shared, _member_a, _member_b, _now = _cloud_world(db)
    admin_b, _ = create_member(db, org_b, "admin", supabase_user_id=uuid7(),
                               invitation_accepted_at=datetime.now(UTC))
    scope_session(db, org_a.id)
    provider = Mock()
    created_id = uuid7()

    def create(email: str, local_id: Any, op_id: Any) -> ProviderUser:
        return ProviderUser(
            created_id, None, email,
            {"slateops_user_id": str(local_id), "slateops_invitation_operation_id": str(op_id)},
        )

    provider.admin_create_invitation_user.side_effect = create
    provider.admin_send_invitation.side_effect = lambda email: ProviderUser(created_id, None, email)
    invited = users_service.invite_user(
        db,
        InvitationCreate(email=f"inv-{uuid7().hex[:8]}@example.test",
                         username=f"inv_{uuid7().hex[:8]}"),
        actor_id=admin_a.id,
        client=provider,
    )
    acceptance.accept_verified_invitation(
        db, invited.id, verified_email=invited.email, verified_identity=invited.id
    )
    department = Department(org_id=org_a.id, department_name=f"Purge {uuid7().hex[:6]}")
    db.add(department)
    db.flush()
    module = Module(org_id=org_a.id, department_id=department.id, module_name="M")
    db.add(module)
    db.flush()
    document, digest, size = canonical_document(empty_document())
    db.add(SandboxDocument(org_id=org_a.id, document=document, content_hash=digest,
                           byte_count=size))
    record = Record(org_id=org_a.id, module_id=module.id, data={}, is_deleted=True,
                    deleted_at=datetime.now(UTC))
    db.add(record)
    db.commit()
    purge_lifecycle(db, "record", record.id, admin_a.id)
    report = Report(org_id=org_a.id, module_id=module.id, name="Scheduled", recipe={})
    db.add(report)
    db.flush()
    work = ScheduledWork(org_id=org_a.id, kind="report-run", report_id=report.id,
                         scheduled_for=datetime.now(UTC), next_attempt_at=datetime.now(UTC),
                         state="failed", attempt_count=5, failure_code="attempts_exhausted")
    db.add(work)
    solo, _ = create_member(db, org_a, "member", supabase_user_id=uuid7(),
                            invitation_accepted_at=datetime.now(UTC))
    solo_session = _session_row(db, solo, org_a, now=datetime.now(UTC), user_agent="SoloA")
    admin_session = _session_row(db, admin_a, org_a, now=datetime.now(UTC), user_agent="AdminA")
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with (
        _client(db, admin_a, org_a, session_id=admin_session.id) as client_a,
        _client(db, admin_b, org_b) as client_b,
    ):
        revoked = client_a.delete(f"/api/users/{solo.id}/sessions/{solo_session.id}")
        assert revoked.status_code == 204
        assert client_a.post(f"/api/jobs/report-run/{work.id}/retry").status_code == 200
        a_events = client_a.get("/api/security-events?limit=100").json()["items"]
        b_events = client_b.get("/api/security-events?limit=100").json()["items"]

    a_types = {item["event_type"] for item in a_events}
    expected_types = {
        "user.invitation", "user.invitation_acceptance", "identity.session_revocation",
        "lifecycle.record_purge", "job.retry",
    }
    assert expected_types <= a_types
    assert b_events == []
    recorded = list(
        db.scalars(select(SecurityEvent).where(SecurityEvent.org_id == org_a.id))
    )
    assert expected_types <= {row.event_type for row in recorded}


def test_on_premise_control_keeps_existing_read_behavior(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-5: on-premise retains combined status, unscoped events, account audits, and backups."""
    db = integration_db
    org_a, org_b, admin_a, shared, member_a, _member_b, now = _cloud_world(db)
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    shared.status = UserStatus.DISABLED.value
    member_a.is_deleted = False
    _session_row(db, shared, org_b, now=now, user_agent="OnPremB")
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="identity.sign_in_failure",
            outcome=Outcome.FAILURE,
            source="tests",
            operation_id=uuid7(),
            subject_id=shared.id,
        ),
    )
    db.commit()

    with _client(db, admin_a, org_a) as client:
        detail = client.get(f"/api/users/{shared.id}")
        events = client.get(f"/api/security-events?person_id={shared.id}")
    scope_session(db, org_a.id)
    health = health_organization.organization_status(db, admin_a, now=now)

    assert detail.status_code == 200 and detail.json()["status"] == "disabled"
    assert events.status_code == 200 and events.json()["items"]
    assert health is not None and health.failed_sign_ins >= 1


def test_cloud_directory_and_summary_hide_account_facts_for_solo_member_too(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y4: cloud directory, filters, and summary never use account observations for anyone."""
    db = integration_db
    org_a = create_organization(db)
    admin_a, admin_m = create_member(
        db, org_a, "admin", supabase_user_id=uuid7(), invitation_accepted_at=datetime.now(UTC)
    )
    now = datetime.now(UTC)
    db.add(
        IdentityMfaObservation(
            user_id=admin_a.id,
            observed_provider_user_id=admin_a.supabase_user_id,
            verified_totp=False,
            observed_at=now,
            last_sign_in_at=now - timedelta(days=90),
            last_active_at=now - timedelta(days=90),
        )
    )
    db.commit()
    assert admin_m.org_id == org_a.id
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a) as client:
        row = client.get(f"/api/users?ids={admin_a.id}").json()["items"][0]
        summary = client.get("/api/users/summary").json()
        for query in (
            "mfa=without", "mfa=unknown", "history=no-recorded-sign-in", "history=inactive"
        ):
            assert client.get(f"/api/users?{query}").json()["items"] == []

    for key in ("mfa_verified_totp", "mfa_observed_at", "last_sign_in_at", "last_active_at"):
        assert row[key] is None
    assert summary["admins_without_mfa"] == 0
    assert summary["admins_mfa_unknown"] == 0
    assert summary["no_recorded_sign_in"] == 0
    assert summary["inactive_people"] == 0


def test_cloud_removed_member_shows_former_values_and_membership_timestamps(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y6: removed members show stored former values and membership timestamps in cloud."""
    db = integration_db
    org_a, _org_b, admin_a, shared, member_a, _member_b, now = _cloud_world(db)
    legacy_user, legacy_m = create_member(
        db, org_a, "member", supabase_user_id=uuid7(), invitation_accepted_at=now,
        display_name="Legacy Hidden Name", job_title="Legacy Hidden Title",
    )
    former_email = f"former-{uuid7().hex[:8]}@a.example.test"
    former_name = f"Former Name {uuid7().hex[:6]}"
    shared_email_now = f"later-{uuid7().hex[:8]}@b.example.test"
    shared_name_now = f"Later Name {uuid7().hex[:6]}"
    shared_title_now = f"Later Title {uuid7().hex[:6]}"
    member_a.is_deleted = True
    member_a.deleted_at = now
    member_a.former_email = former_email
    member_a.former_name = former_name
    member_a.created_at = now - timedelta(days=5)
    member_a.updated_at = now - timedelta(days=2)
    shared.email = shared_email_now
    shared.display_name = shared_name_now
    shared.job_title = shared_title_now
    shared.created_at = now - timedelta(days=60)
    shared.updated_at = now
    legacy_m.is_deleted = True
    legacy_m.deleted_at = now
    legacy_m.created_at = now - timedelta(days=20)
    legacy_m.updated_at = now - timedelta(days=10)
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a) as client:
        detail = client.get(f"/api/users/{shared.id}").json()
        legacy_detail = client.get(f"/api/users/{legacy_user.id}").json()
        hit_old = client.get("/api/users", params={"deleted": "only", "search": former_name})
        hit_new = client.get("/api/users", params={"deleted": "only", "search": shared_name_now})
        hit_title = client.get("/api/users", params={"deleted": "only", "search": shared_title_now})
        ordered_created = client.get(
            "/api/users", params={"deleted": "only", "sort_by": "created_at", "sort_order": "asc"}
        ).json()["items"]
        ordered_updated = client.get(
            "/api/users", params={"deleted": "only", "sort_by": "updated_at", "sort_order": "desc"}
        ).json()["items"]

    assert detail["email"] == former_email
    assert detail["username"] == former_email
    assert detail["display_name"] == former_name
    assert detail["job_title"] is None
    assert detail["created_at"].startswith((now - timedelta(days=5)).date().isoformat())
    assert detail["updated_at"].startswith((now - timedelta(days=2)).date().isoformat())
    assert legacy_detail["email"] == legacy_user.email
    assert legacy_detail["username"] == legacy_user.email
    assert legacy_detail["display_name"] is None
    assert legacy_detail["job_title"] is None
    assert [item["id"] for item in hit_old.json()["items"]] == [str(shared.id)]
    assert hit_old.json()["items"][0]["avatar_url"] is None
    assert hit_new.json()["items"] == []
    assert hit_title.json()["items"] == []
    assert [item["id"] for item in ordered_created] == [str(legacy_user.id), str(shared.id)]
    assert [item["id"] for item in ordered_updated] == [str(shared.id), str(legacy_user.id)]


def test_cloud_publisher_routes_account_events_only_to_active_accepted_live_orgs(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y7: cloud account invalidations exclude pending, disabled, removed, and expired orgs."""
    db = integration_db
    now = datetime.now(UTC)
    orgs = {
        name: create_organization(db)
        for name in ("active", "pending", "disabled", "removed", "expired")
    }
    user, _ = create_member(db, orgs["active"], "member", invitation_accepted_at=now)
    _, pending_m = create_member(
        db, orgs["pending"], "member", user=user, status="pending", invitation_accepted_at=None
    )
    _, disabled_m = create_member(
        db, orgs["disabled"], "member", user=user, status="disabled", invitation_accepted_at=now
    )
    _, removed_m = create_member(
        db, orgs["removed"], "member", user=user, invitation_accepted_at=now
    )
    removed_m.is_deleted = True
    removed_m.deleted_at = now
    _, expired_m = create_member(
        db, orgs["expired"], "member", user=user,
        invitation_accepted_at=now, expires_at=now - timedelta(minutes=5),
    )
    assert pending_m.status == "pending" and disabled_m.status == "disabled"
    assert expired_m.expires_at is not None
    db.commit()

    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    user_event = event_for_entity("users", user.id)
    assert user_event is not None
    notified: list[str] = []

    class Conn:
        def execute(self, statement: str, parameters: Any = None) -> Any:
            if "pg_notify" in statement:
                notified.append(parameters[1])
                return Mock()
            rows = db.connection().exec_driver_sql(statement, parameters).fetchall()
            return Mock(fetchall=lambda: rows)

    publisher._notify(Conn(), (user_event,))
    assert len(notified) == 1
    assert str(orgs["active"].id) in notified[0]
    for name in ("pending", "disabled", "removed", "expired"):
        assert str(orgs[name].id) not in notified[0]


def test_cloud_get_user_access_uses_membership_removal_not_account(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y8: GET /api/users/{id}/access reads membership removal rather than User.is_deleted."""
    db = integration_db
    org_a, _org_b, admin_a, shared, member_a, _member_b, now = _cloud_world(db)
    shared.is_deleted = True
    shared.deleted_at = now
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    with _client(db, admin_a, org_a) as client:
        assert client.get(f"/api/users/{shared.id}/access").status_code == 200
        member_a.is_deleted = True
        member_a.deleted_at = now
        db.commit()
        assert client.get(f"/api/users/{shared.id}/access").status_code == 404

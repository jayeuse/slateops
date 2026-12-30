"""PostgreSQL integration tests for ``/api/server`` maintenance routes (W-1..W-6)."""

from contextlib import contextmanager
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.manage.audit.models import AuditAction, AuditLog, SecurityEvent
from app.systems.manage.backups import downloads
from app.systems.manage.backups.models import BackupExportOperation, BackupPolicy, BackupRun
from app.systems.manage.workspace.models import PlatformSettings, WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from tests.auth.session_policy_support import PolicyWorld
from tests.backups.export_support import SECRET, stored_export
from tests.conftest import create_member, create_organization

pytest_plugins = ("tests.auth.session_policy_support", "tests.backups.export_support")
pytestmark = pytest.mark.integration

PLATFORM_RULE_KEYS = frozenset(
    {
        "revision",
        "session_timeout_minutes",
        "session_retention_days",
        "security_event_retention_days",
        "password_min_length",
        "password_require_mixed_case",
        "password_require_number",
        "session_absolute_lifetime_minutes",
        "session_concurrent_limit",
        "login_failed_attempt_threshold",
        "login_window_minutes",
        "login_cooldown_minutes",
    }
)


@contextmanager
def _without_membership(world: PolicyWorld):
    """Temporarily remove the installation account's membership so it has no organization."""
    with Session(world.owner) as db:
        saved = (
            db.execute(
                select(Membership.__table__).where(Membership.user_id == world.actor_id)
            )
            .mappings()
            .one()
        )
        db.execute(delete(Membership).where(Membership.id == saved["id"]))
        db.commit()
    try:
        yield
    finally:
        with Session(world.owner) as db:
            db.execute(insert(Membership.__table__).values(**saved))
            db.commit()


def _cloud_aal2(world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    world.factor_status = "verified"
    return world.headers("aal2")


def test_server_admin_backup_policy_queue_retry_and_export_create(
    export_world, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = export_world.auth
    headers = _cloud_aal2(world, monkeypatch)
    created_run_ids: list[UUID] = []
    created_event_ids: list[UUID] = []
    failed_id = uuid4()
    with Session(world.owner) as db:
        now = db.scalar(select(func.clock_timestamp()))
        db.add(
            BackupRun(
                id=failed_id,
                installation_id=export_world.instance,
                name="Failed nightly",
                provenance="manual",
                requester_id=world.actor_id,
                idempotency_hash=uuid4().hex * 2,
                schedule="disabled",
                retention_days=30,
                requested_at=now - timedelta(hours=4),
                state="failed",
                claim_id=uuid4(),
                claimed_schedule="disabled",
                claimed_retention_days=30,
                started_at=now - timedelta(hours=3),
                finished_at=now - timedelta(hours=2),
                reconciled_at=now - timedelta(hours=1),
                failure_code="backup_failed",
            )
        )
        db.commit()
    created_run_ids.append(failed_id)

    try:
        with _without_membership(world):
            assert world.client.get(
                "/api/server/backups/status", headers=world.headers("aal1")
            ).status_code == 403
            status_resp = world.client.get("/api/server/backups/status", headers=headers)
            assert status_resp.status_code == 200
            revision = status_resp.json()["policy"]["revision"]

            updated = world.client.patch(
                "/api/server/backups/status",
                headers=headers,
                json={"revision": revision, "schedule": "daily", "retention_days": 7},
            )
            assert updated.status_code == 200
            assert updated.json()["policy"]["revision"] == revision + 1
            assert updated.json()["policy"]["schedule"] == "daily"

            queued = world.client.post(
                "/api/server/backups",
                headers={**headers, "Idempotency-Key": "server-backup-1"},
                json={"name": "Server manual"},
            )
            assert queued.status_code == 201
            run_id = UUID(queued.json()["id"])
            created_run_ids.append(run_id)
            assert queued.headers["location"] == f"/api/server/backups?run_id={run_id}"

            listed = world.client.get(queued.headers["location"], headers=headers)
            assert listed.status_code == 200
            assert [item["id"] for item in listed.json()["items"]] == [str(run_id)]

            version = world.client.get("/api/server/version", headers=headers)
            assert version.status_code == 200
            assert version.json()["current_version"] == world.client.app.version

            retried = world.client.post(
                f"/api/server/backups/{failed_id}/retry",
                headers={**headers, "Idempotency-Key": "server-retry-1"},
            )
            assert retried.status_code == 201
            retry_id = UUID(retried.json()["id"])
            created_run_ids.append(retry_id)
            assert retried.json()["state"] == "queued"
            assert retried.headers["location"] == f"/api/server/backups?run_id={retry_id}"

            replay = world.client.post(
                f"/api/server/backups/{failed_id}/retry",
                headers={**headers, "Idempotency-Key": "server-retry-1"},
            )
            assert replay.status_code == 201 and replay.json()["id"] == str(retry_id)

            exported = world.client.post(
                "/api/server/backups/exports",
                headers={**headers, "Idempotency-Key": "server-export-1"},
                json={"backup_run_id": str(export_world.source_id), "passphrase": SECRET},
            )
            assert exported.status_code == 201
            export_id = UUID(exported.json()["id"])
            export_world.ids.append(export_id)
            assert exported.headers["location"] == f"/api/server/backups/exports/{export_id}"

            fetched = world.client.get(exported.headers["location"], headers=headers)
            assert fetched.status_code == 200 and fetched.json()["id"] == str(export_id)

        with Session(world.owner) as db:
            events = list(
                db.scalars(
                    select(SecurityEvent).where(
                        SecurityEvent.event_type == "job.retry",
                        SecurityEvent.subject_id == failed_id,
                    )
                )
            )
            created_event_ids.extend(event.id for event in events)
            assert len(events) == 1
            assert events[0].org_id is None
            assert events[0].operation_id == retry_id
    finally:
        with Session(world.owner) as db:
            if created_event_ids:
                db.execute(delete(SecurityEvent).where(SecurityEvent.id.in_(created_event_ids)))
            if created_run_ids:
                db.execute(delete(AuditLog).where(AuditLog.entity_id.in_(created_run_ids)))
                db.execute(
                    delete(BackupExportOperation).where(
                        BackupExportOperation.backup_run_id.in_(created_run_ids)
                    )
                )
                db.execute(delete(BackupRun).where(BackupRun.id.in_(created_run_ids)))
            policy = db.scalar(select(BackupPolicy))
            if policy is not None:
                db.execute(
                    delete(AuditLog).where(AuditLog.entity_id == policy.id)
                )
            db.commit()


def test_server_admin_export_admission_and_download(
    ready_export, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = ready_export
    _cloud_aal2(world.auth, monkeypatch)
    world.auth.client.cookies.set("slateops_access", world.auth.access("aal2"))
    server_path = f"/api/server/backups/exports/{world.export_id}"
    with _without_membership(world.auth):
        fetched = world.auth.client.get(server_path)
        assert fetched.status_code == 200 and fetched.json()["state"] == "ready"

        admitted = world.auth.client.post(
            f"{server_path}/download-admission",
            headers=world.csrf_headers,
            json={"password": world.auth.password},
        )
        assert admitted.status_code == 200
        assert f"Path={server_path}/content" in admitted.headers["set-cookie"]

        downloaded = world.auth.client.get(
            f"{server_path}/content", headers=world.native_headers
        )
        assert downloaded.status_code == 200
        assert downloaded.content == world.content

    row, events = stored_export(world)
    assert row.admission_digest is None
    assert len(events) == 1
    assert events[0].event_type == "backup.export.download"
    assert events[0].org_id is None


@pytest.mark.parametrize(("change", "expected_status"), [("session", 401), ("operator", 404)])
def test_server_export_download_rechecks_session_and_server_admin(
    ready_export, monkeypatch: pytest.MonkeyPatch, change: str, expected_status: int
) -> None:
    world = ready_export
    _cloud_aal2(world.auth, monkeypatch)
    world.auth.client.cookies.set("slateops_access", world.auth.access("aal2"))
    server_path = f"/api/server/backups/exports/{world.export_id}"
    with Session(world.auth.owner) as db:
        saved_operator = (
            db.execute(
                select(PlatformOperator.__table__).where(
                    PlatformOperator.user_id == world.auth.actor_id
                )
            )
            .mappings()
            .one()
        )
    try:
        with _without_membership(world.auth):
            admitted = world.auth.client.post(
                f"{server_path}/download-admission",
                headers=world.csrf_headers,
                json={"password": world.auth.password},
            )
            assert admitted.status_code == 200
            original = downloads.prepare_artifact

            def mutate_before_consume(*args, **kwargs):
                archive = original(*args, **kwargs)
                with Session(world.auth.owner) as db:
                    if change == "session":
                        db.get(IdentitySession, world.auth.session_ids[0]).revoked_at = (
                            world.auth.clock
                        )
                    else:
                        db.execute(
                            delete(PlatformOperator).where(
                                PlatformOperator.user_id == world.auth.actor_id
                            )
                        )
                    db.commit()
                return archive

            monkeypatch.setattr(downloads, "prepare_artifact", mutate_before_consume)
            response = world.auth.client.get(
                f"{server_path}/content", headers=world.native_headers
            )
            assert response.status_code == expected_status
            assert "content-disposition" not in response.headers
    finally:
        if change == "operator":
            with Session(world.auth.owner) as db:
                exists = db.scalar(
                    select(PlatformOperator.id).where(
                        PlatformOperator.user_id == world.auth.actor_id
                    )
                )
                if exists is None:
                    db.execute(insert(PlatformOperator.__table__).values(**saved_operator))
                    db.commit()
    row, events = stored_export(world)
    assert row.admission_digest is not None and not events


def test_server_rules_updates_platform_fields_clamps_sessions_and_checks_revision(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _cloud_aal2(policy_world, monkeypatch)
    created_event_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        before_ids = set(db.scalars(select(SecurityEvent.id)))
        platform = db.scalar(select(PlatformSettings))
        platform_id = platform.id
        before_audit_ids = set(
            db.scalars(select(AuditLog.id).where(AuditLog.entity_id == platform_id))
        )
        far_expiry = utc_now() + timedelta(minutes=60)
        for session_id in policy_world.session_ids:
            row = db.get(IdentitySession, session_id)
            row.refreshed_at = utc_now()
            row.created_at = utc_now()
            row.expires_at = far_expiry
        db.commit()
    try:
        with _without_membership(policy_world):
            read = policy_world.client.get("/api/server/rules", headers=headers)
            assert read.status_code == 200
            assert set(read.json()) == PLATFORM_RULE_KEYS
            revision = read.json()["revision"]

            rejected = policy_world.client.patch(
                "/api/server/rules",
                headers=headers,
                json={"revision": revision, "mfa_require_admin": True},
            )
            assert rejected.status_code == 422

            saved = policy_world.client.patch(
                "/api/server/rules",
                headers=headers,
                json={
                    "revision": revision,
                    "session_timeout_minutes": 15,
                    "session_absolute_lifetime_minutes": 30,
                },
            )
            assert saved.status_code == 200
            assert set(saved.json()) == PLATFORM_RULE_KEYS
            assert saved.json()["revision"] == revision + 1
            assert saved.json()["session_timeout_minutes"] == 15
            assert saved.json()["session_absolute_lifetime_minutes"] == 30

            stale = policy_world.client.patch(
                "/api/server/rules",
                headers=headers,
                json={"revision": revision, "session_timeout_minutes": 30},
            )
            assert stale.status_code == 409
            assert stale.json()["detail"]["code"] == "stale_revision"

        with Session(policy_world.owner) as db:
            for session_id in policy_world.session_ids:
                row = db.get(IdentitySession, session_id)
                assert row.expires_at <= row.refreshed_at + timedelta(minutes=15)
            events = list(
                db.scalars(
                    select(SecurityEvent).where(
                        SecurityEvent.event_type == "workspace.security_policy_change",
                        SecurityEvent.id.not_in(before_ids),
                    )
                )
            )
            created_event_ids.extend(event.id for event in events)
            assert len(events) == 1
            assert events[0].org_id is None
            assert events[0].event_metadata["changed_fields"] == [
                "session_absolute_lifetime_minutes",
                "session_timeout_minutes",
            ]
    finally:
        with Session(policy_world.owner) as db:
            if created_event_ids:
                db.execute(delete(SecurityEvent).where(SecurityEvent.id.in_(created_event_ids)))
            db.execute(
                delete(AuditLog).where(
                    AuditLog.entity_id == platform_id,
                    AuditLog.id.not_in(before_audit_ids),
                )
            )
            db.commit()


def test_server_events_and_audit_logs_exclude_org_rows_and_personal_values(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _cloud_aal2(policy_world, monkeypatch)
    created_org_ids: list[UUID] = []
    created_users: list[UUID] = []
    created_memberships: list[UUID] = []
    created_event_ids: list[UUID] = []
    created_audit_ids: list[UUID] = []
    sentinels = (
        "org-a-event-secret",
        "org-b-event-secret",
        "null-event-label-secret",
        "null-event-metadata-secret",
        "org-a-audit-secret",
        "org-b-audit-secret",
        "other-actor-user-secret",
        "server-admin-user-value-secret",
        "platform-settings-value-secret",
    )
    now = utc_now()
    with Session(policy_world.owner) as db:
        org_a = create_organization(db)
        org_b = create_organization(db)
        other_user, other_membership = create_member(db, org_a, "admin")
        db.flush()
        created_org_ids.extend([org_a.id, org_b.id])
        created_users.append(other_user.id)
        created_memberships.append(other_membership.id)
        events = [
            SecurityEvent(
                id=uuid7(),
                org_id=org_a.id,
                occurred_at=now,
                event_type="org.a.event",
                outcome="success",
                source="org",
                operation_id=uuid7(),
                labels={"note": "org-a-event-secret"},
                event_metadata={"detail": "org-a-event-secret"},
            ),
            SecurityEvent(
                id=uuid7(),
                org_id=org_b.id,
                occurred_at=now,
                event_type="org.b.event",
                outcome="success",
                source="org",
                operation_id=uuid7(),
                labels={"note": "org-b-event-secret"},
                event_metadata={"detail": "org-b-event-secret"},
            ),
            SecurityEvent(
                id=uuid7(),
                org_id=None,
                occurred_at=now,
                event_type="server.test.visible",
                outcome="success",
                source="server",
                operation_id=uuid7(),
                labels={"person": "null-event-label-secret"},
                event_metadata={"person": "null-event-metadata-secret"},
                reason="ok",
            ),
        ]
        audits = [
            AuditLog(
                id=uuid7(),
                org_id=org_a.id,
                created_at=now,
                performed_by=other_user.id,
                action=AuditAction.UPDATE,
                entity_type="records",
                entity_id=uuid7(),
                before={"name": "org-a-audit-secret"},
                after={"name": "org-a-audit-secret"},
            ),
            AuditLog(
                id=uuid7(),
                org_id=org_b.id,
                created_at=now,
                performed_by=other_user.id,
                action=AuditAction.UPDATE,
                entity_type="records",
                entity_id=uuid7(),
                before={"name": "org-b-audit-secret"},
                after={"name": "org-b-audit-secret"},
            ),
            AuditLog(
                id=uuid7(),
                org_id=None,
                created_at=now,
                performed_by=other_user.id,
                action=AuditAction.UPDATE,
                entity_type=User.__tablename__,
                entity_id=other_user.id,
                before={"display_name": "other-actor-user-secret"},
                after={"display_name": "other-actor-user-secret"},
            ),
            AuditLog(
                id=uuid7(),
                org_id=None,
                created_at=now,
                performed_by=policy_world.actor_id,
                action=AuditAction.UPDATE,
                entity_type=User.__tablename__,
                entity_id=other_user.id,
                before={"status": "server-admin-user-value-secret"},
                after={"status": "disabled"},
            ),
            AuditLog(
                id=uuid7(),
                org_id=None,
                created_at=now,
                performed_by=policy_world.actor_id,
                action=AuditAction.UPDATE,
                entity_type="platform_settings",
                entity_id=uuid7(),
                before={"password_min_length": "platform-settings-value-secret"},
                after={"password_min_length": 16},
            ),
        ]
        created_event_ids.extend(event.id for event in events)
        created_audit_ids.extend(audit.id for audit in audits)
        db.add_all(events + audits)
        db.commit()
    try:
        with _without_membership(policy_world):
            event_resp = policy_world.client.get(
                "/api/server/security-events", params={"limit": 100}, headers=headers
            )
            assert event_resp.status_code == 200
            for sentinel in sentinels:
                assert sentinel not in event_resp.text
            assert any(
                item["event_type"] == "server.test.visible" for item in event_resp.json()["items"]
            )

            audit_resp = policy_world.client.get(
                "/api/server/audit-logs", params={"limit": 100}, headers=headers
            )
            assert audit_resp.status_code == 200
            for sentinel in sentinels:
                assert sentinel not in audit_resp.text
            items = {item["id"]: item for item in audit_resp.json()["items"]}
            hidden, own_account, rules = created_audit_ids[-3:]
            assert items[str(own_account)]["changed_fields"] == ["status"]
            assert items[str(rules)]["changed_fields"] == ["password_min_length"]
            assert str(hidden) not in items
    finally:
        with Session(policy_world.owner) as db:
            db.execute(delete(SecurityEvent).where(SecurityEvent.id.in_(created_event_ids)))
            db.execute(delete(AuditLog).where(AuditLog.id.in_(created_audit_ids)))
            db.execute(delete(Membership).where(Membership.id.in_(created_memberships)))
            db.execute(delete(User).where(User.id.in_(created_users)))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(created_org_ids)))
            db.commit()


def test_server_notifications_list_count_and_mark_read(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _cloud_aal2(policy_world, monkeypatch)
    created_notice_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        own_notice = InAppNotification(
            org_id=None,
            recipient_id=policy_world.actor_id,
            kind=NotificationKind.BACKUP_FAILED,
            subject_type="backup_run",
            subject_id=uuid7(),
        )
        other_notice = InAppNotification(
            org_id=None,
            recipient_id=policy_world.target_id,
            kind=NotificationKind.BACKUP_FAILED,
            subject_type="backup_run",
            subject_id=uuid7(),
        )
        org_notice = InAppNotification(
            org_id=policy_world.org_id,
            recipient_id=policy_world.actor_id,
            kind=NotificationKind.INVITATION_ACCEPTED,
            subject_type="user",
            subject_id=policy_world.target_id,
        )
        db.add_all([own_notice, other_notice, org_notice])
        db.flush()
        own_id, other_id, org_notice_id = own_notice.id, other_notice.id, org_notice.id
        created_notice_ids.extend([own_id, other_id, org_notice_id])
        db.commit()
    try:
        with _without_membership(policy_world):
            count_resp = policy_world.client.get(
                "/api/server/notifications/unread-count", headers=headers
            )
            assert count_resp.status_code == 200
            assert count_resp.json() == {"unread_count": 1}

            listed = policy_world.client.get(
                "/api/server/notifications", params={"status": "unread"}, headers=headers
            )
            assert listed.status_code == 200
            assert [item["id"] for item in listed.json()["items"]] == [str(own_id)]

            assert (
                policy_world.client.post(
                    f"/api/server/notifications/{other_id}/read", headers=headers
                ).status_code
                == 404
            )
            assert (
                policy_world.client.post(
                    f"/api/server/notifications/{org_notice_id}/read", headers=headers
                ).status_code
                == 404
            )

            marked = policy_world.client.post(
                f"/api/server/notifications/{own_id}/read", headers=headers
            )
            assert marked.status_code == 200
            assert marked.json()["status"] == "read"
            read_at = marked.json()["read_at"]
            assert read_at is not None

            repeated = policy_world.client.post(
                f"/api/server/notifications/{own_id}/read", headers=headers
            )
            assert repeated.status_code == 200
            assert repeated.json()["read_at"] == read_at

            read_all = policy_world.client.post(
                "/api/server/notifications/read-all", headers=headers
            )
            assert read_all.status_code == 200
            assert read_all.json() == {"updated_count": 0}
    finally:
        with Session(policy_world.owner) as db:
            db.execute(delete(AuditLog).where(AuditLog.entity_id.in_(created_notice_ids)))
            db.execute(delete(InAppNotification).where(InAppNotification.id.in_(created_notice_ids)))
            db.commit()


def test_on_premise_hides_server_maintenance_and_keeps_present_backups(
    policy_world: PolicyWorld,
) -> None:
    assert (
        policy_world.client.get(
            "/api/server/backups/status", headers=policy_world.headers("aal2")
        ).status_code
        == 404
    )
    assert (
        policy_world.client.get(
            "/api/backups/status", headers=policy_world.headers()
        ).status_code
        == 200
    )

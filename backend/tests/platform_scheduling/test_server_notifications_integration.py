"""PostgreSQL tests for cloud server notifications without an organization."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import get_settings
from app.core.database.session import AuditSession
from app.systems.access.users.models import PlatformOperator, User, UserStatus
from app.systems.manage.backups import service as backups_service
from app.systems.manage.backups.models import BackupRun, UpdateStatus
from app.systems.manage.backups.schemas import ReleaseCommand
from app.systems.manage.health import worker as health_worker
from app.systems.manage.health.worker import SystemHealthWorker
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.platform.scheduling.notification_creation import notify_backup_failure
from tests.platform_scheduling.support import notification_actor, notification_client

pytestmark = pytest.mark.integration
BASE = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)


def _cloud_operator(db: Session) -> User:
    user = User(
        id=uuid7(),
        email=f"cloud-op-{uuid7().hex[:8]}@example.test",
        username=f"cloud-op-{uuid7().hex[:12]}",
        status=UserStatus.ACTIVE.value,
    )
    db.add(user)
    db.flush()
    db.add(PlatformOperator(user_id=user.id))
    db.flush()
    return user


def test_cloud_backup_failure_notifies_operator_without_membership(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = integration_owner_db
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    operator = _cloud_operator(db)
    run = BackupRun(
        installation_id="cloud-inst",
        name="Nightly",
        provenance="scheduled",
        schedule="daily",
        retention_days=30,
        requested_at=BASE,
        scheduled_for=BASE,
    )
    db.add(run)
    db.flush()

    notify_backup_failure(db, run)
    db.flush()

    notices = list(
        db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.BACKUP_FAILED,
                InAppNotification.subject_id == run.id,
            )
        )
    )
    assert [(item.recipient_id, item.org_id, item.work_id) for item in notices] == [
        (operator.id, None, None)
    ]


def test_cloud_worker_and_release_create_notices_hidden_from_org_route(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = integration_owner_db
    # The worker opens its own sessions: keep them inside this test's rolled-back transaction.
    monkeypatch.setattr(health_worker, "get_engine", db.get_bind)
    monkeypatch.setattr(
        health_worker, "AuditSession",
        lambda bind: AuditSession(bind=bind, join_transaction_mode="create_savepoint"),
    )
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(get_settings(), "slateops_version", "1.0.0")
    operator = _cloud_operator(db)
    org_member = notification_actor(db)
    operator_id, member_id = operator.id, org_member.id
    db.commit()

    def probe_down():
        return (
            {
                "status": "not_ready",
                "components": {
                    "database": {"status": "unavailable", "required": True},
                    "auth": {"status": "ready", "required": True},
                    "storage": {"status": "ready", "required": True},
                    "smtp": {"status": "ready", "required": True},
                },
            },
            {"database": 100, "auth": 20, "storage": 20},
        )

    worker = SystemHealthWorker(get_settings(), probe=probe_down)
    for offset in range(4):
        assert worker.sample_once(now=BASE + timedelta(minutes=offset)) is True

    instance = db.connection().scalar(text("SELECT current_setting('cluster_name')"))
    release = ReleaseCommand(
        op="release",
        installation_id=instance,
        project="owned-project",
        checked_at=BASE + timedelta(minutes=5),
        version="2.0.0",
        release_url="https://github.com/jayeuse/slateops/releases/tag/v2.0.0",
        failure_code=None,
    )
    backups_service.record_release(db, release)
    backups_service.record_release(
        db, release.model_copy(update={"checked_at": BASE + timedelta(minutes=6)})
    )
    # Even if a server-only notice were addressed to an org member, /api/notifications hides it.
    db.add(
        InAppNotification(
            org_id=None,
            recipient_id=member_id,
            kind=NotificationKind.PART_STOPPED,
            subject_type="system_health_sample",
            subject_id=uuid7(),
        )
    )
    db.add(
        InAppNotification(
            org_id=None,
            recipient_id=member_id,
            kind=NotificationKind.NEW_RELEASE,
            subject_type="update_status",
            subject_id=uuid7(),
        )
    )
    db.commit()

    part_notices = list(
        db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.PART_STOPPED,
                InAppNotification.recipient_id == operator_id,
            )
        )
    )
    release_notices = list(
        db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.NEW_RELEASE,
                InAppNotification.recipient_id == operator_id,
            )
        )
    )
    observed = db.scalar(select(UpdateStatus))
    assert len(part_notices) == 1
    assert part_notices[0].org_id is None and part_notices[0].work_id is None
    assert part_notices[0].subject_type == "system_health_sample"
    assert len(release_notices) == 1
    assert observed is not None and release_notices[0].subject_id == observed.id
    assert release_notices[0].org_id is None and release_notices[0].work_id is None
    assert release_notices[0].subject_type == "update_status"

    # Organization notifications route never returns server-only kinds.
    client = notification_client(db, org_member)
    page = client.get("/api/notifications")
    assert page.status_code == 200
    assert {item["kind"] for item in page.json()["items"]}.isdisjoint(
        {"part-stopped", "new-release"}
    )

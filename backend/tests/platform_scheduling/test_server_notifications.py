"""Unit tests for cloud server notifications without an organization."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.users.models import User, UserStatus
from app.systems.manage.backups import service as backups_service
from app.systems.manage.backups.models import BackupRun, UpdateStatus
from app.systems.manage.backups.schemas import ReleaseCommand
from app.systems.manage.health.models import SystemHealthSample
from app.systems.platform.scheduling import notification_creation
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind

START = datetime(2026, 12, 30, 10, 0, tzinfo=UTC)


def _sample(minute: int, **overrides: str) -> SystemHealthSample:
    values = {
        "data_status": "working",
        "signing_in_status": "working",
        "files_status": "working",
        "email_status": "working",
        **overrides,
    }
    return SystemHealthSample(sampled_at=START + timedelta(minutes=minute), **values)


def _fake_db(
    *,
    operators: list[User],
    stored_samples: list[SystemHealthSample] | None = None,
) -> tuple[Mock, list[InAppNotification]]:
    added: list[InAppNotification] = []
    db = Mock(spec=Session)
    db.add.side_effect = added.append
    db.scalars.return_value.all.return_value = operators
    rows = [
        (sample.sampled_at, sample.data_status, sample.signing_in_status, sample.files_status)
        for sample in (stored_samples or [])
    ]
    db.execute.return_value.tuples.return_value = rows
    return db, added


def _active_user(*, status: str = UserStatus.ACTIVE.value) -> User:
    return User(
        id=uuid7(),
        email="operator@example.test",
        username="operator",
        status=status,
    )


def test_backup_failure_in_cloud_notifies_active_operator_without_membership(monkeypatch) -> None:
    operator = _active_user()
    db, added = _fake_db(operators=[operator])
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    run = BackupRun(id=uuid7(), provenance="scheduled", requester_id=None)

    notification_creation.notify_backup_failure(db, run)

    assert len(added) == 1
    assert added[0].org_id is None
    assert added[0].work_id is None
    assert added[0].recipient_id == operator.id
    assert added[0].kind == NotificationKind.BACKUP_FAILED
    assert added[0].subject_type == "backup_run"
    assert added[0].subject_id == run.id


@pytest.mark.parametrize("operators", [[], [_active_user(status="disabled")], [
    _active_user(), _active_user()
]])
def test_cloud_backup_failure_sends_nothing_without_one_active_operator(
    monkeypatch, operators: list[User]
) -> None:
    db, added = _fake_db(operators=operators)
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    run = BackupRun(id=uuid7(), provenance="scheduled", requester_id=None)

    notification_creation.notify_backup_failure(db, run)

    assert added == []


def test_on_premise_backup_failure_keeps_membership_based_lookup(monkeypatch) -> None:
    org_admin_id = uuid7()
    db = Mock(spec=Session)
    added: list[InAppNotification] = []
    db.add.side_effect = added.append
    user = User(id=org_admin_id, email="a@example.test", username="a", status="active")
    membership = SimpleNamespace(
        role="admin", status="active", is_deleted=False,
        invitation_accepted_at=None, invitation_sent_at=None, expires_at=None,
    )
    db.execute.return_value.tuples.return_value = [(user, membership)]
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    monkeypatch.setattr(notification_creation, "is_active_account", lambda *_a: True)
    monkeypatch.setattr(notification_creation, "is_active_membership", lambda *_a: True)
    run = BackupRun(id=uuid7(), provenance="scheduled", requester_id=None)

    notification_creation.notify_backup_failure(db, run)

    assert [item.recipient_id for item in added] == [org_admin_id]
    db.scalars.assert_not_called()


def test_part_stopped_notifies_once_per_three_minute_period(monkeypatch) -> None:
    operator = _active_user()
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    stored: list[SystemHealthSample] = []
    emitted: list[tuple[int, InAppNotification]] = []

    sequence = [
        _sample(0, data_status="working"),
        _sample(1, data_status="not_working"),
        _sample(2, data_status="not_working"),
        _sample(3, data_status="not_working"),  # triggers
        _sample(4, data_status="not_working"),  # minute 4: none
        _sample(5, data_status="working"),      # good minute
        _sample(6, data_status="not_working"),
        _sample(7, data_status="not_working"),
        _sample(8, data_status="not_working"),  # second period: triggers
    ]
    for minute, sample in enumerate(sequence):
        db, added = _fake_db(operators=[operator], stored_samples=stored)
        notification_creation.notify_stopped_parts(db, [sample])
        emitted.extend((minute, notice) for notice in added)
        stored.append(sample)

    assert [minute for minute, _ in emitted] == [3, 8]
    for _, notice in emitted:
        assert notice.org_id is None
        assert notice.work_id is None
        assert notice.recipient_id == operator.id
        assert notice.kind == NotificationKind.PART_STOPPED
        assert notice.subject_type == "system_health_sample"
    assert emitted[0][1].subject_id != emitted[1][1].subject_id


def test_part_stopped_tracks_signing_in_and_files_and_ignores_email(monkeypatch) -> None:
    operator = _active_user()
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    samples = [
        _sample(0, signing_in_status="not_working", files_status="not_working",
                email_status="not_working"),
        _sample(1, signing_in_status="not_working", files_status="not_working",
                email_status="not_working"),
        _sample(2, signing_in_status="not_working", files_status="not_working",
                email_status="not_working"),
        _sample(3, signing_in_status="not_working", files_status="not_working",
                email_status="not_working"),
    ]
    db, added = _fake_db(operators=[operator])

    notification_creation.notify_stopped_parts(db, samples)

    assert len(added) == 2
    assert len({item.subject_id for item in added}) == 2
    assert all(
        item.kind == NotificationKind.PART_STOPPED
        and item.subject_type == "system_health_sample"
        and item.org_id is None
        for item in added
    )


def test_part_stopped_ignores_gap_and_on_premise(monkeypatch) -> None:
    operator = _active_user()
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    db, added = _fake_db(
        operators=[operator],
        stored_samples=[
            _sample(0, data_status="not_working"),
            _sample(1, data_status="not_working"),
        ],
    )
    notification_creation.notify_stopped_parts(db, [_sample(3, data_status="not_working")])
    assert added == []

    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    db, added = _fake_db(operators=[operator])
    notification_creation.notify_stopped_parts(
        db,
        [
            _sample(0, data_status="not_working"),
            _sample(1, data_status="not_working"),
            _sample(2, data_status="not_working"),
        ],
    )
    assert added == []
    db.scalars.assert_not_called()


def test_record_release_notifies_once_per_newer_version_in_cloud(monkeypatch) -> None:
    operator = _active_user()
    observed = UpdateStatus(id=uuid7(), latest_version="1.0.0")
    db, added = _fake_db(operators=[operator])
    db.scalar.side_effect = [uuid7(), observed, uuid7(), observed, uuid7(), observed,
                             uuid7(), observed, uuid7(), observed]
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    monkeypatch.setattr(
        backups_service,
        "get_settings",
        lambda: SimpleNamespace(deployment_mode="cloud", slateops_version="1.1.0"),
    )

    def command(minute: int, version: str | None, failure_code: str | None = None):
        return ReleaseCommand(
            op="release",
            installation_id="inst-1",
            project="proj",
            checked_at=START + timedelta(minutes=minute),
            version=version,
            release_url=(
                f"https://github.com/jayeuse/slateops/releases/tag/v{version}"
                if version is not None
                else None
            ),
            failure_code=failure_code,
        )

    backups_service.record_release(db, command(1, "1.1.0"))  # equal to running -> none
    backups_service.record_release(db, command(2, "1.2.0"))  # newer -> 1 notice
    backups_service.record_release(db, command(3, None, "release_unavailable"))  # failure -> none
    backups_service.record_release(db, command(4, "1.2.0"))  # same version -> none
    backups_service.record_release(db, command(5, "1.3.0"))  # newer version -> 1 notice

    assert len(added) == 2
    for notice in added:
        assert notice.org_id is None
        assert notice.work_id is None
        assert notice.recipient_id == operator.id
        assert notice.kind == NotificationKind.NEW_RELEASE
        assert notice.subject_type == "update_status"
        assert notice.subject_id == observed.id


def test_record_release_skips_notice_for_dev_running_or_on_premise(monkeypatch) -> None:
    operator = _active_user()
    observed = UpdateStatus(id=uuid7(), latest_version=None)
    db, added = _fake_db(operators=[operator])
    db.scalar.side_effect = [uuid7(), observed, uuid7(), observed]
    cmd = ReleaseCommand(
        op="release",
        installation_id="inst-1",
        project="proj",
        checked_at=START,
        version="2.0.0",
        release_url="https://github.com/jayeuse/slateops/releases/tag/v2.0.0",
        failure_code=None,
    )
    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    monkeypatch.setattr(
        backups_service,
        "get_settings",
        lambda: SimpleNamespace(deployment_mode="cloud", slateops_version="0.0.0+dev"),
    )
    backups_service.record_release(db, cmd)

    monkeypatch.setattr(
        notification_creation, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    monkeypatch.setattr(
        backups_service,
        "get_settings",
        lambda: SimpleNamespace(deployment_mode="on_premise", slateops_version="1.0.0"),
    )
    observed.latest_version = None
    backups_service.record_release(db, cmd)

    assert added == []


def test_migration_constraints_match_in_app_notification_model() -> None:
    import importlib.util

    versions = Path(__file__).resolve().parents[2] / "migrations" / "versions"

    def load(name: str, filename: str):
        spec = importlib.util.spec_from_file_location(name, versions / filename)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    org_module = load(
        "migration_server_notifications", "e7b9c2d4a8f1_server_notification_kinds.py"
    )
    ref_module = load(
        "migration_device_recovery", "a8c4e2f19b30_device_recovery_and_notice_kinds.py"
    )

    constraints = {
        constraint.name: str(constraint.sqltext)
        for constraint in InAppNotification.__table__.constraints
        if constraint.name in {
            "ck_in_app_notifications_organization",
            "ck_in_app_notifications_reference",
        }
    }
    assert constraints["ck_in_app_notifications_organization"] == org_module._NEW_ORGANIZATION_CHECK
    assert constraints["ck_in_app_notifications_reference"] == ref_module._NEW_REFERENCE_CHECK


def test_health_worker_write_calls_notify_stopped_parts_before_commit(monkeypatch) -> None:
    from contextlib import nullcontext

    from app.systems.manage.health import worker as health_worker

    events: list[tuple[str, int]] = []
    db = Mock(spec=Session)
    db.scalar.side_effect = [True, 4096]
    db.scalars.return_value = []
    db.commit.side_effect = lambda: events.append(("commit", 0))
    monkeypatch.setattr(health_worker, "AuditSession", lambda **_k: nullcontext(db))
    monkeypatch.setattr(health_worker, "get_engine", lambda: object())
    monkeypatch.setattr(health_worker, "email_signals", lambda _db: (None, None))
    monkeypatch.setattr(
        health_worker,
        "notify_stopped_parts",
        lambda _db, samples: events.append(("notify", len(samples))),
    )
    settings = SimpleNamespace(environment="development", e2e_background_workers=False)
    instance = health_worker.SystemHealthWorker(settings)
    pending = health_worker._Pending(
        sampled_at=START,
        data_status="not_working",
        data_ms=50,
        signing_in_status="working",
        signing_in_ms=20,
        files_status="working",
        files_ms=20,
        smtp="ready",
    )

    assert instance._write(pending) is True
    assert events == [("notify", 1), ("commit", 0)]


def test_notification_sources_hides_backup_failures_from_org_members_in_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: cloud organization admin still matches whole-server backup notifications (X3).
    from sqlalchemy.dialects import postgresql

    from app.core.config import get_settings
    from app.systems.access.users.models import Membership
    from app.systems.platform.scheduling import notification_sources

    user = _active_user()
    org_id = uuid7()
    db = Mock(spec=Session)
    db.info = {"slateops.org_id": org_id}
    monkeypatch.setattr(
        notification_sources,
        "require_current_membership",
        lambda *_a: Membership(org_id=org_id, user_id=user.id, role="admin", status="active"),
    )
    monkeypatch.setattr(notification_sources, "module_filter", lambda *_a: True)
    monkeypatch.setattr(notification_sources, "visible_notification_ids", lambda *_a: [])

    def compiled() -> str:
        return str(
            notification_sources.additional_notification_ids(db, user).compile(
                dialect=postgresql.dialect(),
                compile_kwargs={"literal_binds": True},
            )
        )

    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    cloud_sql = compiled()
    backup_clause = (
        cloud_sql.split("JOIN backup_runs", 1)[1].split("UNION", 1)[0].split("OR ", 1)[0]
    )
    assert "WHERE false)" in backup_clause
    # An administrator keeps the notices of the organization itself.
    assert cloud_sql.count("WHERE false") == 1

    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    on_prem_sql = compiled()
    on_prem_clause = (
        on_prem_sql.split("JOIN backup_runs", 1)[1].split("UNION", 1)[0].split("OR ", 1)[0]
    )
    assert "WHERE false" not in on_prem_clause
    assert "backup_runs.state IN ('failed', 'interrupted')" in on_prem_clause

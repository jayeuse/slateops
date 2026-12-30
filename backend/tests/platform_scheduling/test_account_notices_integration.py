"""PostgreSQL tests for device-recovery and license-changed notifications (S6 C-1 to C-5)."""

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import get_current_user
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.organization_scope import scope_session, session_organization
from app.core.database.session import AuditSession, get_engine
from app.systems.access.device_recovery.notices import notify_device_recovery
from app.systems.access.identity.models import IdentityMfaObservation, IdentitySession
from app.systems.access.invite_links.models import OrganizationInviteLink, OrganizationJoinRequest
from app.systems.access.users.models import Membership, PlatformOperator, User, UserStatus
from app.systems.boards.items.event_models import BoardEvent
from app.systems.boards.items.reminder_models import BoardEventReminder
from app.systems.boards.models import Board
from app.systems.boards.posts.models import BoardPost, BoardPostRevision
from app.systems.comms.conversations.models import CommsConversation, CommsMember
from app.systems.comms.messages.models import CommsMessage
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.models import (
    InAppNotification,
    NotificationKind,
    ScheduledWork,
    WorkKind,
    WorkState,
)
from app.systems.platform.scheduling.notification_router import router as notification_router
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.designs.models import SandboxDocument, SandboxVersion
from app.systems.sandbox.lifecycle.exceptions import LifecycleInvalidCredentials
from app.systems.sandbox.publications.models import SandboxPublication
from app.systems.sandbox.record_events.models import RecordEvent, RecordEventState
from app.systems.sandbox.records.models import Record
from app.systems.server import account_records
from tests.auth.session_policy_support import PolicyWorld
from tests.boards.support import board_group
from tests.conftest import create_member, create_organization, membership_of
from tests.organization_scope_support import scoped_override
from tests.platform_scheduling.support import (
    assert_notice_hidden,
    report_notification,
    report_work_subject,
)

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration
WHEN = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
READY_AT = WHEN + timedelta(hours=24)


def _org_client(db: Session, actor: User, org_id: UUID) -> TestClient:
    app = FastAPI()
    app.include_router(notification_router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = scoped_override(lambda: actor, org_id=org_id)
    return TestClient(app)


@contextmanager
def _without_membership(world: PolicyWorld):
    with Session(world.owner) as db:
        saved = (
            db.execute(select(Membership.__table__).where(Membership.user_id == world.actor_id))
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


def _cloud_headers(world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    world.factor_status = "verified"

    class _PasswordStub:
        def __init__(self, _db: Session) -> None:
            pass

        def verify_password(self, _email: str, password: str) -> UUID:
            if password != world.password:
                raise LifecycleInvalidCredentials("bad")
            return world.actor_id

    monkeypatch.setattr(account_records, "ProviderPasswordGrantClient", _PasswordStub)
    return world.headers("aal2")


def _cleanup_license_world(
    world: PolicyWorld, *, user_ids: list[UUID], org_ids: list[UUID], license_ids: list[UUID]
) -> None:
    forget_cached_state()
    with Session(world.owner) as db:
        if org_ids:
            db.execute(delete(InAppNotification).where(InAppNotification.org_id.in_(org_ids)))
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(org_ids)))
        if user_ids:
            db.execute(delete(SecurityEvent).where(SecurityEvent.subject_id.in_(user_ids)))
            db.execute(delete(AuditLog).where(AuditLog.entity_id.in_([*user_ids, *license_ids])))
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(user_ids)))
            db.execute(delete(IdentitySession).where(IdentitySession.user_id.in_(user_ids)))
            db.execute(
                delete(IdentityMfaObservation).where(IdentityMfaObservation.user_id.in_(user_ids))
            )
        if org_ids:
            db.execute(delete(Membership).where(Membership.org_id.in_(org_ids)))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(org_ids)))
        if user_ids:
            db.execute(delete(Membership).where(Membership.user_id.in_(user_ids)))
            db.execute(delete(User).where(User.id.in_(user_ids)))
        db.commit()


def test_c1_device_recovery_notifies_person_and_only_demanding_org_admins(
    integration_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: person misses a notice, wrong org admins hear, or self admin duplicates.
    db = integration_db
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    org_a = create_organization(db, display_name="Demanding Org", mfa_require_member=True)
    org_b = create_organization(
        db, display_name="Optional Org", mfa_require_admin=True, mfa_require_member=False
    )
    org_c = create_organization(db, display_name="Admin Demanding Org", mfa_require_admin=True)
    person, _ = create_member(db, org_a, "member")
    create_member(db, org_b, "member", user=person)
    create_member(db, org_c, "admin", user=person)
    admin_a1, _ = create_member(db, org_a, "admin")
    admin_a2, _ = create_member(db, org_a, "admin")
    other_member_a, _ = create_member(db, org_a, "member")
    admin_b, _ = create_member(db, org_b, "admin")
    admin_c, _ = create_member(db, org_c, "admin")
    db.flush()

    scope_session(db, None)
    notify_device_recovery(db, user_id=person.id, ready_at=READY_AT)
    assert session_organization(db) is None
    db.commit()

    rows = []
    for org in (org_a, org_b, org_c):
        scope_session(db, org.id)
        rows += db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.DEVICE_RECOVERY,
                InAppNotification.subject_id == person.id,
            )
        ).all()
    assert {(row.org_id, row.recipient_id, row.subject_type) for row in rows} == {
        (org_a.id, person.id, "user"),
        (org_a.id, admin_a1.id, "user"),
        (org_a.id, admin_a2.id, "user"),
        (org_b.id, person.id, "user"),
        (org_c.id, person.id, "user"),
        (org_c.id, admin_c.id, "user"),
    }

    for org_id, viewer in ((org_a.id, person), (org_b.id, person), (org_a.id, admin_a1)):
        page = _org_client(db, viewer, org_id).get("/api/notifications")
        assert page.status_code == 200, page.text
        items = page.json()["items"]
        assert len(items) == 1
        assert items[0]["kind"] == "device-recovery"
        assert items[0]["subject_type"] == "user"
        assert items[0]["subject_id"] == str(person.id)
        assert items[0]["scheduled_for"] is None
    assert _org_client(db, admin_b, org_b.id).get("/api/notifications").json()["items"] == []
    assert _org_client(db, other_member_a, org_a.id).get("/api/notifications").json()["items"] == []
    # Org B does not require MFA for members: its admin must not see the private self notice.
    scope_session(db, org_b.id)
    org_b_notice_audits = list(
        db.scalars(
            select(AuditLog).where(
                AuditLog.org_id == org_b.id,
                AuditLog.entity_type == "in_app_notifications",
            )
        ).all()
    )
    assert org_b_notice_audits == []

    # Even if a device-recovery row for another person is planted, a non-admin cannot read it.
    scope_session(db, org_a.id)
    planted = InAppNotification(
        org_id=org_a.id,
        recipient_id=other_member_a.id,
        kind=NotificationKind.DEVICE_RECOVERY,
        subject_type="user",
        subject_id=person.id,
    )
    db.add(planted)
    db.commit()
    assert_notice_hidden(_org_client(db, other_member_a, org_a.id), planted.id)


def test_c2_paused_org_inactive_memberships_and_server_admin_get_nothing(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: paused org, inactive/expired/deleted membership, disabled admin, or server admin gets.
    db = integration_owner_db
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    now = utc_now()
    paused_org = create_organization(
        db,
        display_name="Paused Org",
        mfa_require_member=True,
        paused_at=now,
        pause_reason="paused",
    )
    open_org = create_organization(db, display_name="Open Org", mfa_require_member=True)
    paused_admin, _ = create_member(db, paused_org, "admin")
    person, _ = create_member(db, paused_org, "member")
    disabled_mem = create_member(db, open_org, "member", status=UserStatus.DISABLED.value)[0]
    deleted_mem_user, deleted_mem = create_member(db, open_org, "member")
    deleted_mem.is_deleted = True
    deleted_mem.deleted_at = now
    expired_guest, _ = create_member(
        db,
        open_org,
        "guest",
        sponsor_user_id=paused_admin.id,
        expires_at=now - timedelta(minutes=1),
    )
    pending_mem, _ = create_member(
        db, open_org, "member", status=UserStatus.PENDING.value, invitation_sent_at=now
    )
    active_member, _ = create_member(db, open_org, "member")
    disabled_admin, _ = create_member(db, open_org, "admin", status=UserStatus.DISABLED.value)
    operator = User(
        id=uuid7(),
        email=f"op-{uuid7().hex[:8]}@example.test",
        username=f"op_{uuid7().hex[:8]}",
        status=UserStatus.ACTIVE.value,
    )
    db.add(operator)
    db.flush()
    db.add(PlatformOperator(user_id=operator.id))
    db.add(
        Membership(
            org_id=open_org.id,
            user_id=operator.id,
            role="admin",
            status=UserStatus.ACTIVE.value,
            invitation_accepted_at=now,
        )
    )
    db.flush()

    for target in (
        person,
        disabled_mem,
        deleted_mem_user,
        expired_guest,
        pending_mem,
        operator,
        active_member,
    ):
        scope_session(db, None)
        notify_device_recovery(db, user_id=target.id, ready_at=READY_AT)
        assert session_organization(db) is None
    db.commit()

    created = list(
        db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.DEVICE_RECOVERY,
                InAppNotification.org_id.in_((paused_org.id, open_org.id)),
            )
        )
    )
    assert {(row.org_id, row.recipient_id, row.subject_id) for row in created} == {
        (open_org.id, active_member.id, active_member.id)
    }
    assert disabled_admin.id not in {row.recipient_id for row in created}
    assert operator.id not in {row.recipient_id for row in created}


def test_c3_all_org_notification_kinds_share_one_page_count_and_mark_read(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: any existing or new kind fails list validation, unread count, or mark-read together.
    db = integration_owner_db
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    now = utc_now()
    owner, report, _grant, module, department = report_work_subject(db)
    org_id = report.org_id
    membership_of(db, owner.id).role = "admin"
    org = db.get(WorkspaceProfile, org_id)
    assert org is not None
    peer, _ = create_member(db, org, "member", invitation_accepted_at=now)
    scope_session(db, org_id)

    report_notice = report_notification(db, report, owner, minute=1)
    report_notice.created_at = now - timedelta(minutes=15)

    failed_work = ScheduledWork(
        org_id=org_id,
        kind=WorkKind.REPORT_RUN,
        report_id=report.id,
        scheduled_for=WHEN,
        next_attempt_at=WHEN,
        state=WorkState.FAILED,
        attempt_count=5,
        failure_code="attempts_exhausted",
    )
    board = Board(org_id=org_id, scope="project", name="All Kinds Board")
    db.add_all([failed_work, board])
    db.flush()
    board_group(db, board, [owner], "read")
    post = BoardPost(
        org_id=org_id,
        board_id=board.id,
        author_id=owner.id,
        title="All Kinds Post",
        body="Body",
        status="published",
        displayed_publication_number=1,
    )
    board_event = BoardEvent(
        org_id=org_id,
        board_id=board.id,
        author_id=owner.id,
        title="All Kinds Event",
        all_day=False,
        start_at=WHEN + timedelta(days=1),
        end_at=WHEN + timedelta(days=1, hours=1),
        timezone_name="UTC",
    )
    record = Record(org_id=org_id, module_id=module.id, data={})
    document = SandboxDocument(
        org_id=org_id,
        document={"kind": "slateops-sandbox", "schemaVersion": 5, "design": {}},
        content_hash="a" * 64,
        byte_count=2,
    )
    invite_link = OrganizationInviteLink(
        org_id=org_id,
        code_hash="b" * 64,
        role="member",
        approval=True,
        ends_at=now + timedelta(days=7),
        max_uses=5,
        maker_user_id=owner.id,
    )
    db.add_all([post, board_event, record, document, invite_link])
    db.flush()

    revision = BoardPostRevision(
        org_id=org_id,
        post_id=post.id,
        publication_number=1,
        publication_key=uuid7(),
        content_fingerprint="c" * 64,
        author_id=owner.id,
        title=post.title,
        body=post.body,
        published_at=WHEN,
    )
    reminder = BoardEventReminder(
        org_id=org_id, board_id=board.id, event_id=board_event.id, timing="1d"
    )
    version = SandboxVersion(
        org_id=org_id,
        document_id=document.id,
        sequence=1,
        kind="published",
        label="v1",
        source_document_revision=1,
        snapshot={"kind": "slateops-sandbox", "schemaVersion": 5, "design": {}},
        content_hash="d" * 64,
        byte_count=2,
    )
    join_req = OrganizationJoinRequest(
        org_id=org_id,
        link_id=invite_link.id,
        user_id=peer.id,
        role="member",
        reason="approval",
    )
    automation = Automation(
        org_id=org_id,
        module_id=module.id,
        added_by_department_id=department.id,
        name="All Kinds Rule",
        when_kind="record-created",
        actions=[{"kind": "notify", "recipients": [str(owner.id)], "message": "Hi"}],
        position=0,
    )
    record_event = RecordEvent(
        org_id=org_id,
        module_id=module.id,
        record_id=record.id,
        event_kind="record-created",
        state=RecordEventState.SUCCEEDED,
        next_attempt_at=now,
    )
    channel = CommsConversation(
        org_id=org_id,
        kind="channel",
        scope="organization",
        name="#all-kinds",
        topic="",
        position=0,
        created_by=owner.id,
    )
    db.add_all([revision, reminder, version, join_req, automation, record_event, channel])
    db.flush()

    post_work = ScheduledWork(
        org_id=org_id,
        kind=WorkKind.POST_PUBLISH,
        post_id=post.id,
        source_revision=1,
        scheduling_actor_id=owner.id,
        publication_result_id=revision.id,
        scheduled_for=WHEN,
        next_attempt_at=WHEN,
        state=WorkState.SUCCEEDED,
    )
    event_work = ScheduledWork(
        org_id=org_id,
        kind=WorkKind.EVENT_REMINDER,
        reminder_id=reminder.id,
        occurrence_start_at=board_event.start_at,
        scheduled_for=WHEN,
        next_attempt_at=WHEN,
        state=WorkState.SUCCEEDED,
    )
    publication = SandboxPublication(
        org_id=org_id,
        document_id=document.id,
        version_id=version.id,
        actor_id=owner.id,
        document_revision=1,
        document_hash="d" * 64,
        impact_digest="e" * 64,
        live_state_digest="f" * 64,
        preview_token_digest=uuid7().hex * 2,
        idempotency_key=uuid7().hex,
        request_fingerprint="0" * 64,
        response_body={},
    )
    auto_run = AutomationRun(
        org_id=org_id,
        event_id=record_event.id,
        automation_id=automation.id,
        record_id=record.id,
        state="succeeded",
        summary=[],
    )
    db.add(CommsMember(org_id=org_id, conversation_id=channel.id, user_id=owner.id))
    message = CommsMessage(
        org_id=org_id,
        conversation_id=channel.id,
        seq=1,
        author_id=owner.id,
        client_key=uuid7(),
        body="All kinds message",
        send_fingerprint="1" * 64,
    )
    db.add_all([post_work, event_work, publication, auto_run, message])
    db.flush()

    specs = [
        (
            NotificationKind.REPORT_RUN_FAILED,
            "scheduled_work",
            failed_work.id,
            failed_work.id,
            None,
        ),
        (NotificationKind.POST_PUBLISH, "board_post", post.id, post_work.id, None),
        (NotificationKind.EVENT_REMINDER, "board_event", board_event.id, event_work.id, None),
        (NotificationKind.RECORD_ASSIGNED, "record", record.id, None, None),
        (NotificationKind.INVITATION_ACCEPTED, "user", peer.id, None, None),
        (NotificationKind.SANDBOX_PUBLISHED, "sandbox_version", version.id, None, None),
        (NotificationKind.ACCESS_CHANGED, "user", owner.id, None, None),
        (NotificationKind.OWNER_OFFER, "user", owner.id, None, None),
        (NotificationKind.OWNER_CHANGED, "user", peer.id, None, None),
        (NotificationKind.JOIN_REQUEST, "join_request", join_req.id, None, None),
        (NotificationKind.AUTOMATION_NOTICE, "automation_run", auto_run.id, None, None),
        (NotificationKind.COMMS_MENTION, "comms_message", message.id, None, channel.id),
        (NotificationKind.DEVICE_RECOVERY, "user", peer.id, None, None),
        (NotificationKind.LICENSE_CHANGED, "user", owner.id, None, None),
    ]
    created_by_kind: dict[str, UUID] = {"report-run": report_notice.id}
    for index, (kind, subject_type, subject_id, work_id, conversation_id) in enumerate(specs):
        notice = InAppNotification(
            org_id=org_id,
            work_id=work_id,
            comms_conversation_id=conversation_id,
            recipient_id=owner.id,
            kind=kind,
            subject_type=subject_type,
            subject_id=subject_id,
            created_at=now - timedelta(minutes=14 - index),
        )
        db.add(notice)
        db.flush()
        created_by_kind[kind.value] = notice.id
    db.commit()

    client = _org_client(db, owner, org_id)
    assert client.get("/api/notifications/unread-count").json() == {"unread_count": 15}
    page = client.get("/api/notifications?limit=50")
    assert page.status_code == 200, page.text
    assert {item["kind"] for item in page.json()["items"]} == set(created_by_kind)
    for kind in ("device-recovery", "license-changed"):
        marked = client.post(f"/api/notifications/{created_by_kind[kind]}/read")
        assert marked.status_code == 200, marked.text
        assert marked.json()["status"] == "read"
    assert client.get("/api/notifications/unread-count").json() == {"unread_count": 13}


def test_c4_license_give_change_end_and_noop_emit_notices_only_in_own_org(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: license notice missing on give/change/end, emitted on no-op, or sent in another org.
    headers = _cloud_headers(policy_world, monkeypatch)
    today = utc_now().date()
    user_ids: list[UUID] = []
    org_ids: list[UUID] = []
    license_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        owner = User(
            id=uuid7(),
            email=f"own-{uuid7().hex[:6]}@example.test",
            username=f"own_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        other_owner = User(
            id=uuid7(),
            email=f"oth-{uuid7().hex[:6]}@example.test",
            username=f"oth_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        no_org_user = User(
            id=uuid7(),
            email=f"none-{uuid7().hex[:6]}@example.test",
            username=f"none_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add_all([owner, other_owner, no_org_user])
        db.flush()
        user_ids.extend([owner.id, other_owner.id, no_org_user.id])

        own_org = create_organization(db, display_name="Owner Org", owner_user_id=owner.id)
        other_org = create_organization(db, display_name="Other Org", owner_user_id=other_owner.id)
        org_ids.extend([own_org.id, other_org.id])
        create_member(db, own_org, "admin", user=owner)
        co_admin, _ = create_member(db, own_org, "admin")
        user_ids.append(co_admin.id)
        create_member(db, other_org, "admin", user=other_owner)
        create_member(db, other_org, "member", user=owner)
        create_member(db, other_org, "member", user=no_org_user)
        db.commit()
        owner_id, no_org_id, co_admin_id = owner.id, no_org_user.id, co_admin.id
        own_org_id, other_org_id = own_org.id, other_org.id

    try:
        with _without_membership(policy_world):
            created = policy_world.client.put(
                f"/api/server/accounts/{owner_id}/license",
                headers=headers,
                json={
                    "level": "office",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=30)),
                    "own_limits": {"seats": 40},
                    "revision": None,
                    "password": policy_world.password,
                },
            )
            assert created.status_code == 200, created.text
            noop = policy_world.client.put(
                f"/api/server/accounts/{owner_id}/license",
                headers=headers,
                json={
                    "level": "office",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=30)),
                    "own_limits": {"seats": 40},
                    "revision": 1,
                    "password": policy_world.password,
                },
            )
            assert noop.status_code == 200, noop.text
            changed = policy_world.client.put(
                f"/api/server/accounts/{owner_id}/license",
                headers=headers,
                json={
                    "level": "headquarters",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=60)),
                    "own_limits": {},
                    "revision": 2,
                    "password": policy_world.password,
                },
            )
            assert changed.status_code == 200, changed.text
            ended = policy_world.client.request(
                "DELETE",
                f"/api/server/accounts/{owner_id}/license",
                headers=headers,
                json={"revision": 3, "password": policy_world.password},
            )
            assert ended.status_code == 204, ended.text

            # An account without an own organization gets zero notices on give, change, and end.
            for body in (
                {
                    "level": "office",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=30)),
                    "own_limits": {},
                    "revision": None,
                    "password": policy_world.password,
                },
                {
                    "level": "headquarters",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=60)),
                    "own_limits": {},
                    "revision": 1,
                    "password": policy_world.password,
                },
            ):
                resp = policy_world.client.put(
                    f"/api/server/accounts/{no_org_id}/license", headers=headers, json=body
                )
                assert resp.status_code == 200, resp.text
            resp = policy_world.client.request(
                "DELETE",
                f"/api/server/accounts/{no_org_id}/license",
                headers=headers,
                json={"revision": 2, "password": policy_world.password},
            )
            assert resp.status_code == 204, resp.text

        with Session(policy_world.owner) as db:
            license_ids.extend(
                db.scalars(
                    select(AccountLicense.id).where(
                        AccountLicense.user_id.in_((owner_id, no_org_id))
                    )
                )
            )
            notices = list(
                db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.kind == NotificationKind.LICENSE_CHANGED,
                        InAppNotification.org_id.in_((own_org_id, other_org_id)),
                    )
                )
            )
            assert len(notices) == 3
            assert {(n.org_id, n.recipient_id, n.subject_id, n.subject_type) for n in notices} == {
                (own_org_id, owner_id, owner_id, "user")
            }
            lic_audits = list(
                db.scalars(
                    select(AuditLog).where(
                        AuditLog.entity_type == "account_licenses",
                        AuditLog.entity_id.in_(license_ids),
                    )
                )
            )
            assert {entry.org_id for entry in lic_audits} == {None}
            notice_audits = list(
                db.scalars(
                    select(AuditLog).where(
                        AuditLog.entity_type == "in_app_notifications",
                        AuditLog.entity_id.in_([n.id for n in notices]),
                    )
                )
            )
            assert {entry.org_id for entry in notice_audits} == {own_org_id}

        with AuditSession(get_engine()) as db:
            owner_user = db.get(User, owner_id)
            co_admin_user = db.get(User, co_admin_id)
            assert owner_user is not None and co_admin_user is not None
            owner_client = _org_client(db, owner_user, own_org_id)
            assert owner_client.get("/api/notifications/unread-count").json() == {
                "unread_count": 3
            }
            listed = owner_client.get("/api/notifications")
            assert listed.status_code == 200, listed.text
            assert [
                (i["kind"], i["subject_type"], i["subject_id"], i["scheduled_for"])
                for i in listed.json()["items"]
            ] == [("license-changed", "user", str(owner_id), None)] * 3
            first_id = listed.json()["items"][0]["id"]
            assert owner_client.post(f"/api/notifications/{first_id}/read").status_code == 200
            assert owner_client.get("/api/notifications/unread-count").json() == {
                "unread_count": 2
            }
            co_admin_client = _org_client(db, co_admin_user, own_org_id)
            assert co_admin_client.get("/api/notifications").json()["items"] == []
            assert co_admin_client.get("/api/notifications/unread-count").json() == {
                "unread_count": 0
            }
    finally:
        _cleanup_license_world(
            policy_world, user_ids=user_ids, org_ids=org_ids, license_ids=license_ids
        )


def test_c5_device_recovery_hides_from_admin_when_person_leaves_or_is_disabled(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: admin still sees a device-recovery notice after the person leaves or is disabled.
    db = integration_owner_db
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    org = create_organization(db, display_name="Leaving Org", mfa_require_member=True)
    admin, _ = create_member(db, org, "admin")
    leaver, leaver_mem = create_member(db, org, "member")
    disabled_person, disabled_mem = create_member(db, org, "member")
    db.flush()

    scope_session(db, None)
    notify_device_recovery(db, user_id=leaver.id, ready_at=READY_AT)
    notify_device_recovery(db, user_id=disabled_person.id, ready_at=READY_AT)
    db.commit()

    admin_client = _org_client(db, admin, org.id)
    assert admin_client.get("/api/notifications/unread-count").json() == {"unread_count": 2}
    leaver_notice = db.scalar(
        select(InAppNotification).where(
            InAppNotification.kind == NotificationKind.DEVICE_RECOVERY,
            InAppNotification.recipient_id == admin.id,
            InAppNotification.subject_id == leaver.id,
        )
    )
    disabled_notice = db.scalar(
        select(InAppNotification).where(
            InAppNotification.kind == NotificationKind.DEVICE_RECOVERY,
            InAppNotification.recipient_id == admin.id,
            InAppNotification.subject_id == disabled_person.id,
        )
    )
    assert leaver_notice is not None and disabled_notice is not None

    leaver_mem.is_deleted = True
    leaver_mem.deleted_at = utc_now()
    db.commit()
    remaining = admin_client.get("/api/notifications").json()["items"]
    assert [item["id"] for item in remaining] == [str(disabled_notice.id)]
    assert admin_client.post(f"/api/notifications/{leaver_notice.id}/read").status_code == 404

    disabled_mem.status = UserStatus.DISABLED.value
    db.commit()
    assert_notice_hidden(admin_client, disabled_notice.id)

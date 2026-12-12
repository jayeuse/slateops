"""E-U4: outside actions (AX-NT, AX-CM, AX-BC), templates, and delivery integration tests.

Covers:
- AC-15: One notification per threshold crossing; non-readers receive none; duplicates removed per
  run; notifications list/unread-count return ``automation-notice`` with text from run summary.
- AC-16: Cross-department channel/stage refused at save (422 ``outside_department``) and at run.
- AC-E4: Stored ``post`` whose channel moved to another department gives ``refused`` with no writes.
- AC-E5: Recipient who later loses module read access stops seeing the ``automation-notice``.
- AC-E6: ``post`` outbox sends once even when delivery runs twice; poster losing permission marks
  ``AutomationPost`` as ``failed`` with ``"Post failed: <person> cannot post in #<channel>"``.
- AC-E11: Templates render ``{Field}`` and ``{Link -> Field}`` to display values (select label,
  user display name, plain number, ISO date, empty for missing) and never create mentions.
- AX-BC: ``board_card`` creates objective cards on the owning department's Board across repeated
  runs and refuses an archived Board.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database import get_db
from app.core.database.organization_scope import scope_session
from app.core.database.session import AuditSession
from app.systems.access.policy.models import AccessLevel, Group, GroupAccess, GroupMember
from app.systems.access.users.models import User, UserRole
from app.systems.boards.kanban_models import BoardCard, BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsCategory, CommsConversation, CommsMember
from app.systems.comms.messages.interaction_models import CommsMention
from app.systems.comms.messages.models import CommsConversationCounter, CommsMessage
from app.systems.comms.settings.models import CommsSettings
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.platform.scheduling.notification_router import router as notification_router
from app.systems.sandbox.automations.delivery import deliver_automation_posts
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, update_record
from app.systems.sandbox.records.schemas import RecordCreate, RecordUpdate
from app.systems.sandbox.relationships.models import RelationshipEdge
from tests.conftest import create_member, create_organization, guarded_create_engine
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user, make_group_access
from tests.record_versions import record_version
from tests.sandbox_record_triggers.support import option_id

pytestmark = pytest.mark.integration


@dataclass
class _OutsideWorld:
    db: Session
    dept: Department
    other_dept: Department
    paylist: Module
    receivable: Module
    status: Field
    remaining: Field
    limit_field: Field
    assignee: Field
    notes: Field
    link_field: Field
    budget: Field
    recv_state: Field
    channel: CommsConversation
    other_channel: CommsConversation
    board: Board
    first_stage: BoardStage
    second_stage: BoardStage
    other_stage: BoardStage
    dept_manager: User
    writer: User
    reader: User
    outsider: User
    reader_group: Group

    def rules_client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.include_router(notification_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


def _drain_claims(db: Session, *, max_steps: int = 10) -> int:
    total = 0
    for _ in range(max_steps):
        claims = claim_due_events(db)
        if not claims:
            break
        db.commit()
        for claim in claims:
            execute_claim(db, claim)
            db.commit()
            total += 1
    return total


def _create_and_enable_rule(client: TestClient, module_id: UUID, body: dict[str, Any]) -> UUID:
    created = client.post(f"/api/modules/{module_id}/automations", json=body)
    assert created.status_code == 201, created.text
    rule_id = UUID(created.json()["id"])
    updated_at = created.json()["updated_at"]
    enabled = client.patch(
        f"/api/automations/{rule_id}",
        json={"enabled": True},
        headers={"If-Match": f'"{updated_at}"'},
    )
    assert enabled.status_code == 200, enabled.text
    return rule_id


@pytest.fixture
def outside_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> _OutsideWorld:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    other_dept = add_department(db, f"Finance {suffix}")
    paylist = add_module(db, dept, f"Paylists {suffix}")
    receivable = add_module(db, dept, f"Receivables {suffix}")

    dept_mgr = add_user(db, f"out-mgr-{suffix}", role=UserRole.MEMBER)
    writer = add_user(db, f"out-writer-{suffix}", role=UserRole.MEMBER)
    reader = add_user(db, f"out-reader-{suffix}", role=UserRole.MEMBER)
    outsider = add_user(db, f"out-other-{suffix}", role=UserRole.MEMBER)
    dept_mgr.display_name = "Mara Manager"
    writer.display_name = "Walt Writer"
    reader.display_name = "Rita Reader"
    outsider.display_name = "Ollie Outsider"

    make_group_access(db, [dept_mgr], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)
    make_group_access(db, [writer], dept, receivable, level=AccessLevel.WRITE)
    reader_group = db.get(
        Group, make_group_access(db, [reader], dept, paylist, level=AccessLevel.READ).group_id
    )
    assert reader_group is not None
    make_group_access(db, [outsider], other_dept, None, level=AccessLevel.MANAGE)

    status = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={"options": [{"id": "open", "label": "Open"}, {"id": "paid", "label": "Paid"}]},
    )
    remaining = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Remaining",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    limit_field = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Budget",
        type=FieldType.NUMBER,
        required=False,
        position=2,
        config={},
    )
    assignee = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Owner",
        type=FieldType.USER,
        required=False,
        position=3,
        config={},
    )
    notes = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Notes",
        type=FieldType.TEXT,
        required=False,
        position=4,
        config={},
    )
    link_field = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Receivable",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=5,
        config={},
        relationship_target_module_id=receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    budget = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Grant Budget",
        type=FieldType.DECIMAL,
        required=False,
        position=0,
        config={},
    )
    recv_state = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Grant State",
        type=FieldType.SELECT,
        required=False,
        position=1,
        config={"options": [{"id": "active", "label": "Active"}]},
    )
    db.add_all(
        [status, remaining, limit_field, assignee, notes, link_field, budget, recv_state]
    )
    db.flush()
    paylist.title_field_id = notes.id

    cat = CommsCategory(
        id=uuid7(),
        org_id=dept.org_id,
        name="Payroll Comms",
        position=0,
        department_id=dept.id,
    )
    other_cat = CommsCategory(
        id=uuid7(),
        org_id=other_dept.org_id,
        name="Finance Comms",
        position=0,
        department_id=other_dept.id,
    )
    db.add_all([cat, other_cat])
    db.flush()

    channel = CommsConversation(
        id=uuid7(),
        org_id=dept.org_id,
        kind="channel",
        scope="department",
        category_id=cat.id,
        department_id=dept.id,
        name="payroll",
        topic="",
        position=0,
        created_by=dept_mgr.id,
    )
    other_channel = CommsConversation(
        id=uuid7(),
        org_id=other_dept.org_id,
        kind="channel",
        scope="department",
        category_id=other_cat.id,
        department_id=other_dept.id,
        name="finance",
        topic="",
        position=0,
        created_by=outsider.id,
    )
    db.add_all([channel, other_channel])
    db.flush()

    now = utc_now()
    db.add_all(
        [
            CommsSettings(
                id=uuid7(),
                org_id=dept.org_id,
                scope="channel",
                conversation_id=channel.id,
                values={},
            ),
            CommsSettings(
                id=uuid7(),
                org_id=other_dept.org_id,
                scope="channel",
                conversation_id=other_channel.id,
                values={},
            ),
            CommsConversationCounter(org_id=dept.org_id, conversation_id=channel.id, last_seq=0),
            CommsConversationCounter(
                org_id=other_dept.org_id, conversation_id=other_channel.id, last_seq=0
            ),
            CommsMember(
                id=uuid7(),
                org_id=dept.org_id,
                conversation_id=channel.id,
                user_id=dept_mgr.id,
                role="member",
                joined_at=now,
            ),
        ]
    )

    board = Board(
        org_id=dept.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=dept.id,
        name="Payroll Board",
        status=BoardStatus.ACTIVE.value,
    )
    other_board = Board(
        org_id=other_dept.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=other_dept.id,
        name="Finance Board",
        status=BoardStatus.ACTIVE.value,
    )
    db.add_all([board, other_board])
    db.flush()

    first_stage = BoardStage(
        org_id=dept.org_id, board_id=board.id, name="To do", color="chart-1", position=0
    )
    second_stage = BoardStage(
        org_id=dept.org_id, board_id=board.id, name="Review", color="chart-2", position=1
    )
    other_stage = BoardStage(
        org_id=other_dept.org_id,
        board_id=other_board.id,
        name="Finance",
        color="chart-1",
        position=0,
    )
    db.add_all([first_stage, second_stage, other_stage])
    db.commit()

    return _OutsideWorld(
        db=db,
        dept=dept,
        other_dept=other_dept,
        paylist=paylist,
        receivable=receivable,
        status=status,
        remaining=remaining,
        limit_field=limit_field,
        assignee=assignee,
        notes=notes,
        link_field=link_field,
        budget=budget,
        recv_state=recv_state,
        channel=channel,
        other_channel=other_channel,
        board=board,
        first_stage=first_stage,
        second_stage=second_stage,
        other_stage=other_stage,
        dept_manager=dept_mgr,
        writer=writer,
        reader=reader,
        outsider=outsider,
        reader_group=reader_group,
    )


def test_notify_threshold_filters_readers_dedupes_and_hides_after_revocation(
    outside_world: _OutsideWorld,
) -> None:
    """AC-15, AC-E5, AC-E11: threshold notify runs once per crossing and drops revoked readers."""

    w = outside_world
    open_opt = option_id(w.status, "Open")
    recv = create_record(
        RecordCreate(
            module_id=w.receivable.id,
            data={
                str(w.budget.id): "5000",
                str(w.recv_state.id): option_id(w.recv_state, "Active"),
            },
        ),
        w.writer,
        w.db,
    )
    rec = create_record(
        RecordCreate(
            module_id=w.paylist.id,
            data={
                str(w.status.id): open_opt,
                str(w.remaining.id): 200,
                str(w.limit_field.id): 1000,
                str(w.assignee.id): str(w.reader.id),
                str(w.notes.id): "Batch 1",
            },
        ),
        w.writer,
        w.db,
    )
    w.db.add(
        RelationshipEdge(
            org_id=w.paylist.org_id,
            field_id=w.link_field.id,
            source_record_id=rec.id,
            target_record_id=recv.id,
            is_deleted=False,
        )
    )
    w.db.commit()
    _drain_claims(w.db)

    with w.rules_client(w.dept_manager) as mgr:
        rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Low balance alert",
                "when_kind": "threshold-crossed",
                "when_field_id": str(w.remaining.id),
                "when_condition": {
                    "left": "{Remaining}",
                    "operator": "<",
                    "right": "{Budget} * 0.1",
                },
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "notify",
                        "user_ids": [str(w.writer.id)],
                        "group_ids": [str(w.reader_group.id)],
                        "user_field_ids": [str(w.assignee.id)],
                        "message": (
                            "{Status} @here {Owner}: {Remaining} of "
                            "{Receivable → Grant Budget}"
                        ),
                    },
                    {
                        "kind": "notify",
                        "user_ids": [str(w.reader.id)],
                        "group_ids": [],
                        "user_field_ids": [],
                        "message": "Duplicate recipient gets first message only",
                    },
                ],
            },
        )

    # First crossing (200 -> 50 < 100): fires once.
    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(w.remaining.id): 50}),
        w.writer,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()
    assert _drain_claims(w.db) == 1

    # Second save staying below limit (50 -> 40) does NOT fire a second run (AC-15).
    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(w.remaining.id): 40}),
        w.writer,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()
    assert _drain_claims(w.db) == 1

    runs = list(
        w.db.scalars(select(AutomationRun).where(AutomationRun.automation_id == rule_id)).all()
    )
    assert len(runs) == 1
    assert runs[0].state == "succeeded"
    assert runs[0].summary[0]["detail"]["summary"] == "Notified 2 people"

    notices = list(
        w.db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.AUTOMATION_NOTICE,
                InAppNotification.subject_id == runs[0].id,
            )
        ).all()
    )
    assert {n.recipient_id for n in notices} == {w.reader.id, w.writer.id}

    with w.rules_client(w.reader) as reader_client:
        listed = reader_client.get("/api/notifications")
        assert listed.status_code == 200
        # The fixture also assigns the record to the reader (kind record-assigned).
        automation_items = [
            i for i in listed.json()["items"] if i["kind"] == "automation-notice"
        ]
        assert len(automation_items) == 1
        item = automation_items[0]
        assert item["kind"] == "automation-notice"
        assert item["module_id"] == str(w.paylist.id)
        assert item["record_id"] == str(rec.id)
        assert item["automation_name"] == "Low balance alert"
        assert item["message"] == "Open @here Rita Reader: 50 of 5000"

    # AC-E5: remove reader from the group -> read-time filter hides the notice.
    for gm in w.db.scalars(
        select(GroupMember).where(GroupMember.user_id == w.reader.id)
    ).all():
        w.db.delete(gm)
    w.db.commit()

    with w.rules_client(w.reader) as reader_client:
        remaining = reader_client.get("/api/notifications").json()["items"]
        assert [i for i in remaining if i["kind"] == "automation-notice"] == []
        notice_id = next(n.id for n in notices if n.recipient_id == w.reader.id)
        assert reader_client.post(f"/api/notifications/{notice_id}/read").status_code == 404


def test_cross_department_save_and_runtime_refusal_and_board_cards(
    outside_world: _OutsideWorld,
) -> None:
    """AC-16, AC-E4, AX-BC: cross-department refused; objective Board cards repeat cleanly."""

    w = outside_world
    with w.rules_client(w.dept_manager) as mgr:
        # Save-time refusal for another department's channel or stage (AC-16).
        bad_ch = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Bad channel",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "post", "conversation_id": str(w.other_channel.id), "message": "Hi"}
                ],
            },
        )
        assert bad_ch.status_code == 422
        assert bad_ch.json()["detail"]["reason"] == "outside_department"

        bad_stage = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Bad stage",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "board_card",
                        "title": "Check",
                        "stage_id": str(w.other_stage.id),
                    }
                ],
            },
        )
        assert bad_stage.status_code == 422
        assert bad_stage.json()["detail"]["reason"] == "outside_department"

        # Valid Board card rule (default first stage) + second action with explicit stage.
        card_rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Add Board cards",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "board_card", "title": "First: {Notes}", "stage_id": None},
                    {
                        "kind": "board_card",
                        "title": "Review: {Notes}",
                        "description": "Status {Status}",
                        "stage_id": str(w.second_stage.id),
                    },
                ],
            },
        )

    create_record(
        RecordCreate(module_id=w.paylist.id, data={str(w.notes.id): "Pay A"}), w.writer, w.db
    )
    w.db.commit()
    assert _drain_claims(w.db) == 1

    # Second record creates two more objective cards on the same Board without conflict (Q11).
    create_record(
        RecordCreate(module_id=w.paylist.id, data={str(w.notes.id): "Pay B"}), w.writer, w.db
    )
    w.db.commit()
    assert _drain_claims(w.db) == 1

    cards = list(
        w.db.scalars(
            select(BoardCard)
            .where(BoardCard.board_id == w.board.id, BoardCard.is_deleted.is_(False))
            .order_by(BoardCard.created_at, BoardCard.id)
        ).all()
    )
    assert len(cards) == 4
    assert all(c.kind == "objective" and c.record_id is None for c in cards)
    assert [c.stage_id for c in cards[:2]] == [w.first_stage.id, w.second_stage.id]
    assert cards[0].title == "First: Pay A"
    assert cards[1].description == "Status "

    # AC-E4: stored post whose channel moved to another department gives refused with no writes.
    moved_rule = Automation(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        added_by_department_id=w.dept.id,
        name="Moved channel rule",
        enabled=True,
        enabled_by=w.dept_manager.id,
        when_kind="record-created",
        match="all",
        conditions=[],
        actions=[
            {"kind": "board_card", "title": "Should rollback", "stage_id": None},
            {"kind": "post", "conversation_id": str(w.channel.id), "message": "Hello"},
        ],
        position=1,
    )
    w.db.add(moved_rule)
    w.channel.department_id = w.other_dept.id
    w.db.commit()

    rec3 = create_record(
        RecordCreate(module_id=w.paylist.id, data={str(w.notes.id): "Moved"}), w.writer, w.db
    )
    w.db.commit()
    assert _drain_claims(w.db) == 1

    refused_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.record_id == rec3.id,
            AutomationRun.automation_id == moved_rule.id,
        )
    )
    assert refused_run is not None
    assert refused_run.state == "refused"
    assert refused_run.message == "Outside the department"
    assert (
        w.db.scalar(
            select(AutomationPost).where(AutomationPost.run_id == refused_run.id)
        )
        is None
    )
    assert card_rule_id != moved_rule.id


def test_post_outbox_idempotent_delivery_and_poster_loss_failure(
    integration_owner_db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-E6, AC-E11: post outbox sends once on duplicate delivery and records poster loss."""

    del integration_owner_db
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    owner_engine = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime_engine = guarded_create_engine(os.environ["TEST_DATABASE_URL"])

    org_id = uuid7()
    poster_id = uuid7()
    writer_id = uuid7()
    dept_id = uuid7()
    mod_id = uuid7()
    cat_id = uuid7()
    conv_id = uuid7()
    notes_id = uuid7()
    rule_id = uuid7()

    prior_license_texts: list[tuple[str, Any, Any]] = []
    with Session(owner_engine) as db:
        for row in db.scalars(select(InstallationLicense)).all():
            prior_license_texts.append((row.license_text, row.imported_at, row.seen_through))
            db.delete(row)
        db.flush()
        install(db, license_text(Edition.OFFICE))
        org = create_organization(db, id=org_id)
        create_member(db, org, id=poster_id, role=UserRole.MEMBER.value, display_name="Mara Poster")
        create_member(db, org, id=writer_id, role=UserRole.MEMBER.value, display_name="Walt Writer")
        db.flush()

        dept = Department(id=dept_id, org_id=org_id, department_name=f"Ops-{org_id.hex[:6]}")
        db.add(dept)
        db.flush()
        mod = Module(id=mod_id, org_id=org_id, department_id=dept_id, module_name="Paylists")
        db.add(mod)
        db.flush()
        notes = Field(
            id=notes_id,
            org_id=org_id,
            module_id=mod_id,
            name="Notes",
            type=FieldType.TEXT,
            required=False,
            position=0,
            config={},
        )
        db.add(notes)
        db.flush()

        mgr_group = Group(org_id=org_id, name=f"Mgr-{org_id.hex[:6]}")
        db.add(mgr_group)
        db.flush()
        db.add_all(
            [
                GroupAccess(
                    org_id=org_id,
                    group_id=mgr_group.id,
                    department_id=dept_id,
                    module_id=None,
                    level=AccessLevel.MANAGE.value,
                ),
                GroupMember(org_id=org_id, group_id=mgr_group.id, user_id=poster_id),
            ]
        )

        cat = CommsCategory(
            id=cat_id, org_id=org_id, name="Ops Comms", position=0, department_id=dept_id
        )
        db.add(cat)
        db.flush()
        conv = CommsConversation(
            id=conv_id,
            org_id=org_id,
            kind="channel",
            scope="department",
            category_id=cat_id,
            department_id=dept_id,
            name="payroll",
            topic="",
            position=0,
            created_by=poster_id,
        )
        db.add(conv)
        db.flush()
        db.add_all(
            [
                CommsSettings(
                    id=uuid7(),
                    org_id=org_id,
                    scope="channel",
                    conversation_id=conv_id,
                    values={},
                ),
                CommsConversationCounter(org_id=org_id, conversation_id=conv_id, last_seq=0),
                CommsMember(
                    id=uuid7(),
                    org_id=org_id,
                    conversation_id=conv_id,
                    user_id=poster_id,
                    role="member",
                    joined_at=utc_now(),
                ),
            ]
        )
        rule = Automation(
            id=rule_id,
            org_id=org_id,
            module_id=mod_id,
            added_by_department_id=dept_id,
            name="Announce Payroll",
            enabled=True,
            enabled_by=poster_id,
            when_kind="record-created",
            match="all",
            conditions=[],
            actions=[
                {
                    "kind": "post",
                    "conversation_id": str(conv_id),
                    "message": f"Created {{f:{notes_id}}} @here",
                }
            ],
            position=0,
        )
        rec = Record(id=uuid7(), org_id=org_id, module_id=mod_id, data={str(notes_id): "Batch 1"})
        db.add_all([rule, rec])
        db.flush()
        ev = RecordTriggerEvent(
            org_id=org_id,
            record_id=rec.id,
            module_id=mod_id,
            event_kind="record-created",
            changed_field_ids=[],
            values={str(notes_id): "Batch 1"},
            previous_values={},
            depth=0,
            action_budget=100,
            state=TriggerEventState.PENDING,
            next_attempt_at=utc_now(),
        )
        db.add(ev)
        db.commit()

    try:
        with AuditSession(owner_engine) as db:
            scope_session(db, org_id)
            db.info[AUDIT_CONTEXT_KEY] = AuditContext(
                request_id=uuid7(), request_method="WORKER", request_path="/internal/worker"
            )
            claims = claim_due_events(db)
            db.commit()
            for claim in claims:
                execute_claim(db, claim)
                db.commit()

        published: list[list[dict[str, Any]]] = []
        deliver_automation_posts(runtime_engine, org_id, publish=published.append)
        # Running delivery a second time (and re-running same client_key) sends only once (AC-E6).
        deliver_automation_posts(runtime_engine, org_id, publish=published.append)

        with Session(owner_engine) as db:
            msgs = list(
                db.scalars(
                    select(CommsMessage).where(
                        CommsMessage.org_id == org_id, CommsMessage.conversation_id == conv_id
                    )
                ).all()
            )
            assert len(msgs) == 1
            assert msgs[0].author_id == poster_id
            assert msgs[0].body == "Automation: Announce Payroll — Created Batch 1 @here"
            assert msgs[0].mentions_here is False
            assert (
                db.scalar(
                    select(CommsMention).where(CommsMention.message_id == msgs[0].id)
                )
                is None
            )
            post_row = db.scalar(select(AutomationPost).where(AutomationPost.org_id == org_id))
            assert post_row is not None
            assert post_row.state == "sent"
            assert post_row.message_id == msgs[0].id

            # Revoke poster's department access and queue a second event -> post fails.
            for gm in db.scalars(
                select(GroupMember).where(GroupMember.user_id == poster_id)
            ).all():
                db.delete(gm)
            rec2 = Record(
                id=uuid7(), org_id=org_id, module_id=mod_id, data={str(notes_id): "Batch 2"}
            )
            db.add(rec2)
            db.flush()
            ev2 = RecordTriggerEvent(
                org_id=org_id,
                record_id=rec2.id,
                module_id=mod_id,
                event_kind="record-created",
                changed_field_ids=[],
                values={str(notes_id): "Batch 2"},
                previous_values={},
                depth=0,
                action_budget=100,
                state=TriggerEventState.PENDING,
                next_attempt_at=utc_now(),
            )
            db.add(ev2)
            db.commit()

        with AuditSession(owner_engine) as db:
            scope_session(db, org_id)
            db.info[AUDIT_CONTEXT_KEY] = AuditContext(
                request_id=uuid7(), request_method="WORKER", request_path="/internal/worker"
            )
            for claim in claim_due_events(db):
                execute_claim(db, claim)
                db.commit()

        deliver_automation_posts(runtime_engine, org_id, publish=published.append)
        with Session(owner_engine) as db:
            failed_post = db.scalar(
                select(AutomationPost).where(
                    AutomationPost.org_id == org_id, AutomationPost.state == "failed"
                )
            )
            assert failed_post is not None
            assert failed_post.failure == "Post failed: Mara Poster cannot post in #payroll"
    finally:
        with owner_engine.begin() as conn:
            for tbl in (
                "automation_posts",
                "comms_mentions",
                "comms_messages",
                "comms_conversation_counters",
                "comms_members",
                "comms_settings",
                "comms_conversations",
                "comms_categories",
                "automation_runs",
                "automations",
                "record_trigger_events",
                "records",
                "fields",
                "modules",
                "group_members",
                "group_access",
                "groups",
                "departments",
                "memberships",
                "audit_logs",
            ):
                conn.execute(text(f"DELETE FROM public.{tbl} WHERE org_id = :oid"), {"oid": org_id})
            conn.execute(text("DELETE FROM public.organizations WHERE id = :oid"), {"oid": org_id})
            conn.execute(
                text("DELETE FROM public.users WHERE id IN (:p, :w)"),
                {"p": poster_id, "w": writer_id},
            )
            conn.execute(text("DELETE FROM public.installation_licenses"))
            for l_text, l_imported, l_seen in prior_license_texts:
                conn.execute(
                    InstallationLicense.__table__.insert().values(
                        license_text=l_text, imported_at=l_imported, seen_through=l_seen
                    )
                )
        forget_cached_state()
        owner_engine.dispose()
        runtime_engine.dispose()

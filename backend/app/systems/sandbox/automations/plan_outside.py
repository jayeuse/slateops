"""Read-only action planners for outside actions: notify (AX-NT), post (AX-CM), card (AX-BC)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.policy.models import Group, GroupMember
from app.systems.access.policy.scope import module_reader_ids
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.models import User
from app.systems.boards.items.card_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsConversation
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.plan_types import (
    PlannedBoardCard,
    PlannedNotify,
    PlannedPost,
)
from app.systems.sandbox.automations.schemas import (
    CARD_DESCRIPTION_MAX_LENGTH,
    CARD_TITLE_MAX_LENGTH,
    MAX_NOTIFY_RECIPIENTS,
    NOTIFY_MESSAGE_MAX_LENGTH,
    POST_MESSAGE_MAX_LENGTH,
)
from app.systems.sandbox.automations.templates import LinkedTemplateEntry, render_template
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.display import FieldDisplayResolver
from app.systems.sandbox.records.models import Record


class OutsidePlanError(ValueError):
    """Raised when an outside action has a stale or invalid target."""


@dataclass(frozen=True, slots=True)
class OutsideRefusal:
    code: str
    message: str


def _parse_uuid_list(raw: Any, *, label: str) -> list[UUID]:
    items: list[UUID] = []
    for item in raw or ():
        try:
            items.append(UUID(str(item)))
        except ValueError as error:
            raise OutsidePlanError(f"Invalid {label} reference") from error
    return items


def _group_member_ids(db: Session, org_id: UUID, group_ids: Sequence[UUID]) -> set[UUID]:
    if not group_ids:
        return set()
    return set(
        db.scalars(
            select(GroupMember.user_id)
            .join(Group, Group.id == GroupMember.group_id)
            .where(
                GroupMember.org_id == org_id,
                Group.org_id == org_id,
                GroupMember.group_id.in_(sorted(set(group_ids))),
                GroupMember.is_deleted.is_(False),
                Group.is_deleted.is_(False),
            )
        ).all()
    )


def _user_display_names(db: Session, user_ids: Sequence[UUID]) -> dict[UUID, str]:
    if not user_ids:
        return {}
    return {
        uid: user_display_name(display_name, username)
        for uid, display_name, username in db.execute(
            select(User.id, User.display_name, User.username).where(
                User.id.in_(sorted(set(user_ids)))
            )
        ).all()
    }


def _department_board(db: Session, org_id: UUID, department_id: UUID) -> Board | None:
    return db.scalar(
        select(Board).where(
            Board.org_id == org_id,
            Board.scope == BoardScope.DEPARTMENT.value,
            Board.department_id == department_id,
            Board.is_deleted.is_(False),
        )
    )


def _first_active_stage(db: Session, org_id: UUID, board_id: UUID) -> BoardStage | None:
    return db.scalar(
        select(BoardStage)
        .where(
            BoardStage.org_id == org_id,
            BoardStage.board_id == board_id,
            BoardStage.is_deleted.is_(False),
            BoardStage.archived_at.is_(None),
        )
        .order_by(BoardStage.position, BoardStage.id)
        .limit(1)
    )


def _notify_summary_text(shown: int, total: int) -> str:
    if shown == 0:
        return "No readable recipients"
    if total > shown:
        return f"Notified {shown} of {total} people"
    return "Notified 1 person" if shown == 1 else f"Notified {shown} people"


def plan_notify(
    db: Session,
    action: Mapping[str, Any],
    *,
    record: Record | None,
    fields_by_id: Mapping[UUID, Field],
    working_data: Mapping[str, Any],
    working_calc: Mapping[str, Any],
    own_display: FieldDisplayResolver | None,
    linked_templates: Mapping[UUID, LinkedTemplateEntry],
    already_notified: set[UUID],
    cached_readers: frozenset[UUID] | None = None,
    org_id: UUID | None = None,
    module_id: UUID | None = None,
) -> tuple[str, dict[str, Any], PlannedNotify, frozenset[UUID]]:
    """Plan an AX-NT notify action (read-only)."""

    resolved_org_id = record.org_id if record is not None else org_id
    resolved_module_id = record.module_id if record is not None else module_id
    if resolved_org_id is None or resolved_module_id is None:
        raise OutsidePlanError("Notify requires a module context")

    candidates: set[UUID] = set(_parse_uuid_list(action.get("user_ids"), label="user"))
    group_ids = _parse_uuid_list(action.get("group_ids"), label="group")
    candidates |= _group_member_ids(db, resolved_org_id, group_ids)

    user_field_ids = _parse_uuid_list(action.get("user_field_ids"), label="user field")
    if record is None and user_field_ids:
        raise OutsidePlanError("Notify on a schedule cannot use a user field")
    for fid in user_field_ids:
        u_field = fields_by_id.get(fid)
        if (
            u_field is None
            or u_field.is_deleted
            or effective_type(u_field) is not FieldType.USER
        ):
            raise OutsidePlanError("Referenced user field is closed or unavailable")
        if u_field.type == FieldType.CALCULATED and u_field.config.get("repair") is not None:
            raise OutsidePlanError("Referenced user field needs repair")
        raw = (
            working_calc.get(str(fid))
            if u_field.type == FieldType.CALCULATED
            else working_data.get(str(fid))
        )
        if raw is not None:
            try:
                candidates.add(UUID(str(raw)))
            except ValueError:
                continue

    readers = (
        cached_readers
        if cached_readers is not None
        else module_reader_ids(db, resolved_module_id)
    )
    eligible = sorted(candidates & readers)
    total_candidates = len(eligible)
    capped = eligible[:MAX_NOTIFY_RECIPIENTS]
    new_recipients = [uid for uid in capped if uid not in already_notified]
    already_notified.update(new_recipients)

    rendered = render_template(
        str(action.get("message") or ""),
        own_data=working_data,
        own_fields_by_id=fields_by_id,
        own_calculated=working_calc,
        own_display=own_display,
        linked=linked_templates,
        max_length=NOTIFY_MESSAGE_MAX_LENGTH,
    )
    names = _user_display_names(db, capped) if capped else {}
    summary_text = _notify_summary_text(len(capped), total_candidates)
    detail: dict[str, Any] = {
        "recipient_count": len(capped),
        "total_recipient_count": total_candidates,
        "recipient_ids": [str(uid) for uid in capped],
        "recipients": [{"id": str(uid), "name": names.get(uid, "")} for uid in capped],
        "message": rendered,
        "summary": summary_text,
    }
    if not capped:
        detail["reason"] = "no_recipients"
        return (
            "skipped",
            detail,
            PlannedNotify(recipient_ids=(), total_candidates=0, message=rendered),
            readers,
        )
    return (
        "applied",
        detail,
        PlannedNotify(
            recipient_ids=tuple(new_recipients),
            total_candidates=total_candidates,
            message=rendered,
        ),
        readers,
    )


def plan_post(
    db: Session,
    action: Mapping[str, Any],
    *,
    rule: Automation,
    record: Record | None,
    owner_department_id: UUID,
    fields_by_id: Mapping[UUID, Field],
    working_data: Mapping[str, Any],
    working_calc: Mapping[str, Any],
    own_display: FieldDisplayResolver | None,
    linked_templates: Mapping[UUID, LinkedTemplateEntry],
) -> tuple[tuple[dict[str, Any], PlannedPost] | None, OutsideRefusal | None]:
    """Plan an AX-CM channel post action (read-only)."""

    try:
        conv_id = UUID(str(action["conversation_id"]))
    except (KeyError, ValueError) as error:
        raise OutsidePlanError("Target channel is invalid") from error

    org_id = record.org_id if record is not None else rule.org_id
    conv = db.get(CommsConversation, conv_id)
    if (
        conv is None
        or conv.is_deleted
        or conv.deleted_at is not None
        or conv.archived_at is not None
    ):
        raise OutsidePlanError("Channel is closed or archived")
    if (
        conv.org_id != org_id
        or conv.kind != "channel"
        or conv.scope != "department"
        or conv.department_id != owner_department_id
    ):
        return None, OutsideRefusal(code="outside_department", message="Outside the department")

    rendered = render_template(
        str(action.get("message") or ""),
        own_data=working_data,
        own_fields_by_id=fields_by_id,
        own_calculated=working_calc,
        own_display=own_display,
        linked=linked_templates,
        max_length=POST_MESSAGE_MAX_LENGTH,
    )
    body = f"Automation: {rule.name} — {rendered}"[:POST_MESSAGE_MAX_LENGTH]
    detail = {
        "conversation_id": str(conv.id),
        "channel_name": conv.name,
        "message": rendered,
        "summary": f"Posted in #{conv.name}",
    }
    return (
        detail,
        PlannedPost(
            conversation_id=conv.id,
            channel_name=conv.name,
            message=rendered,
            body=body,
        ),
    ), None


def plan_board_card(
    db: Session,
    action: Mapping[str, Any],
    *,
    record: Record | None,
    owner_department_id: UUID,
    fields_by_id: Mapping[UUID, Field],
    working_data: Mapping[str, Any],
    working_calc: Mapping[str, Any],
    own_display: FieldDisplayResolver | None,
    linked_templates: Mapping[UUID, LinkedTemplateEntry],
    org_id: UUID | None = None,
) -> tuple[tuple[dict[str, Any], PlannedBoardCard] | None, OutsideRefusal | None]:
    """Plan an AX-BC objective Board card action (read-only)."""

    resolved_org_id = record.org_id if record is not None else org_id
    if resolved_org_id is None:
        raise OutsidePlanError("Board card requires an organization context")
    board = _department_board(db, resolved_org_id, owner_department_id)
    if board is None or board.status != BoardStatus.ACTIVE:
        return None, OutsideRefusal(
            code="outside_department", message="Department Board is unavailable"
        )

    raw_stage_id = action.get("stage_id")
    if raw_stage_id is not None:
        try:
            stage_id = UUID(str(raw_stage_id))
        except ValueError as error:
            raise OutsidePlanError("Board stage is invalid") from error
        stage = db.get(BoardStage, stage_id)
        if (
            stage is None
            or stage.org_id != resolved_org_id
            or stage.is_deleted
            or stage.archived_at is not None
        ):
            raise OutsidePlanError("Board stage is unavailable")
        if stage.board_id != board.id:
            return None, OutsideRefusal(
                code="outside_department", message="Outside the department"
            )
    else:
        stage = _first_active_stage(db, resolved_org_id, board.id)
        if stage is None:
            raise OutsidePlanError("Department Board has no active stages")

    rendered_title = render_template(
        str(action.get("title") or ""),
        own_data=working_data,
        own_fields_by_id=fields_by_id,
        own_calculated=working_calc,
        own_display=own_display,
        linked=linked_templates,
        max_length=CARD_TITLE_MAX_LENGTH,
    )
    if not rendered_title.strip():
        raise OutsidePlanError("Card title cannot be empty")

    raw_desc = action.get("description")
    rendered_desc: str | None = None
    if isinstance(raw_desc, str) and raw_desc != "":
        desc_text = render_template(
            raw_desc,
            own_data=working_data,
            own_fields_by_id=fields_by_id,
            own_calculated=working_calc,
            own_display=own_display,
            linked=linked_templates,
            max_length=CARD_DESCRIPTION_MAX_LENGTH,
        )
        rendered_desc = desc_text if desc_text != "" else None

    detail = {
        "board_id": str(board.id),
        "stage_id": str(stage.id),
        "stage_name": stage.name,
        "title": rendered_title,
        "description": rendered_desc,
        "summary": "Added a card",
    }
    return (
        detail,
        PlannedBoardCard(
            board_id=board.id,
            stage_id=stage.id,
            stage_name=stage.name,
            title=rendered_title,
            description=rendered_desc,
        ),
    ), None


OUTSIDE_KINDS = frozenset({"notify", "post", "board_card"})


class OutsidePlanner:
    """Per-run state (readers, deduplicated recipients, template context) for outside actions."""

    def __init__(
        self,
        own_display: FieldDisplayResolver | None,
        linked_templates: Mapping[UUID, LinkedTemplateEntry],
    ) -> None:
        self.own_display = own_display
        self.linked_templates = linked_templates
        self.already_notified: set[UUID] = set()
        self.cached_readers: frozenset[UUID] | None = None

    def plan_one(
        self,
        db: Session,
        kind: str,
        action: Mapping[str, Any],
        *,
        rule: Automation,
        record: Record | None,
        owner_department_id: UUID,
        fields_by_id: Mapping[UUID, Field],
        working_data: Mapping[str, Any],
        working_calc: Mapping[str, Any],
    ) -> tuple[
        str,
        dict[str, Any],
        PlannedNotify | None,
        PlannedPost | None,
        PlannedBoardCard | None,
        OutsideRefusal | None,
    ]:
        if kind == "notify":
            outcome, detail, planned_notify, self.cached_readers = plan_notify(
                db,
                action,
                record=record,
                fields_by_id=fields_by_id,
                working_data=working_data,
                working_calc=working_calc,
                own_display=self.own_display,
                linked_templates=self.linked_templates,
                already_notified=self.already_notified,
                cached_readers=self.cached_readers,
                org_id=rule.org_id,
                module_id=rule.module_id,
            )
            return outcome, detail, planned_notify, None, None, None
        if kind == "post":
            post_res, refusal = plan_post(
                db,
                action,
                rule=rule,
                record=record,
                owner_department_id=owner_department_id,
                fields_by_id=fields_by_id,
                working_data=working_data,
                working_calc=working_calc,
                own_display=self.own_display,
                linked_templates=self.linked_templates,
            )
            if refusal is not None:
                return "refused", {}, None, None, None, refusal
            assert post_res is not None
            return "applied", post_res[0], None, post_res[1], None, None
        card_res, refusal = plan_board_card(
            db,
            action,
            record=record,
            owner_department_id=owner_department_id,
            fields_by_id=fields_by_id,
            working_data=working_data,
            working_calc=working_calc,
            own_display=self.own_display,
            linked_templates=self.linked_templates,
            org_id=rule.org_id,
        )
        if refusal is not None:
            return "refused", {}, None, None, None, refusal
        assert card_res is not None
        return "applied", card_res[0], None, None, card_res[1], None


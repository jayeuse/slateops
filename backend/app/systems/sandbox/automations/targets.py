"""Target catalog for the automation editor, including foreign departments (S8)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.systems.access.policy.checks import module_filter
from app.systems.access.policy.models import AccessLevel, Group
from app.systems.access.policy.scope import (
    effective_levels,
    manageable_group_clause,
    module_reader_ids,
)
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.models import User
from app.systems.boards.items.card_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsConversation
from app.systems.sandbox.automations import approvals
from app.systems.sandbox.automations.schemas import (
    AutomationTargetBoard,
    AutomationTargetField,
    AutomationTargetLink,
    AutomationTargetModule,
    AutomationTargetNamed,
    AutomationTargetsResponse,
)
from app.systems.sandbox.calculated.clock import organization_zone
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module


def build_targets_response(db: Session, module: Module, actor: User) -> AutomationTargetsResponse:
    # Create-record targets include other departments; channels, Board and groups stay local (A1).
    # A foreign module the actor cannot read stays hidden, exactly like a missing module.
    org_modules = list(
        db.scalars(
            select(Module)
            .where(
                Module.org_id == module.org_id,
                Module.is_deleted.is_(False),
                or_(
                    Module.department_id == module.department_id,
                    module_filter(db, actor, AccessLevel.READ, Module.id),
                ),
            )
            .order_by(Module.module_name, Module.id)
        ).all()
    )
    dept_names = approvals.department_names(
        db, module.org_id, [item.department_id for item in org_modules]
    )
    mod_ids = [item.id for item in org_modules]
    fields_by_mod: dict[UUID, list[AutomationTargetField]] = {}
    links_by_mod: dict[UUID, list[AutomationTargetLink]] = {}
    if mod_ids:
        for field in db.scalars(
            select(Field)
            .where(
                Field.org_id == module.org_id,
                Field.module_id.in_(mod_ids),
                Field.is_deleted.is_(False),
            )
            .order_by(Field.position, Field.id)
        ).all():
            if field.type == FieldType.RELATIONSHIP:
                if field.relationship_target_module_id == module.id:
                    links_by_mod.setdefault(field.module_id, []).append(
                        AutomationTargetLink(
                            id=field.id,
                            name=field.name,
                            multiple_targets=bool(field.relationship_multiple_targets),
                            multiple_sources=bool(field.relationship_multiple_sources),
                        )
                    )
            else:
                raw_opts = field.config.get("options")
                is_sel = field.type == FieldType.SELECT and isinstance(raw_opts, list)
                options = raw_opts if is_sel else None
                fields_by_mod.setdefault(field.module_id, []).append(
                    AutomationTargetField(
                        id=field.id,
                        name=field.name,
                        type=str(field.type),
                        required=field.required,
                        options=options,
                    )
                )

    channels = [
        AutomationTargetNamed(id=conv.id, name=conv.name)
        for conv in db.scalars(
            select(CommsConversation)
            .where(
                CommsConversation.org_id == module.org_id,
                CommsConversation.kind == "channel",
                CommsConversation.scope == "department",
                CommsConversation.department_id == module.department_id,
                CommsConversation.is_deleted.is_(False),
                CommsConversation.deleted_at.is_(None),
                CommsConversation.archived_at.is_(None),
            )
            .order_by(CommsConversation.position, CommsConversation.id)
        ).all()
    ]

    board_row = db.scalar(
        select(Board).where(
            Board.org_id == module.org_id,
            Board.scope == BoardScope.DEPARTMENT.value,
            Board.department_id == module.department_id,
            Board.status == BoardStatus.ACTIVE.value,
            Board.is_deleted.is_(False),
        )
    )
    board: AutomationTargetBoard | None = None
    if board_row is not None:
        stages = [
            AutomationTargetNamed(id=stage.id, name=stage.name)
            for stage in db.scalars(
                select(BoardStage)
                .where(
                    BoardStage.org_id == module.org_id,
                    BoardStage.board_id == board_row.id,
                    BoardStage.is_deleted.is_(False),
                    BoardStage.archived_at.is_(None),
                )
                .order_by(BoardStage.position, BoardStage.id)
            ).all()
        ]
        board = AutomationTargetBoard(id=board_row.id, stages=stages)

    groups = [
        AutomationTargetNamed(id=group.id, name=group.name)
        for group in db.scalars(
            select(Group)
            .where(
                Group.org_id == module.org_id,
                Group.is_deleted.is_(False),
                manageable_group_clause(effective_levels(db, actor)),
            )
            .order_by(Group.name, Group.id)
        ).all()
    ]

    reader_ids = module_reader_ids(db, module.id)
    people: list[AutomationTargetNamed] = []
    if reader_ids:
        people = [
            AutomationTargetNamed(
                id=user.id, name=user_display_name(user.display_name, user.username)
            )
            for user in db.scalars(
                select(User)
                .where(User.id.in_(sorted(reader_ids)))
                .order_by(User.display_name, User.username, User.id)
            ).all()
        ]

    return AutomationTargetsResponse(
        modules=[
            AutomationTargetModule(
                id=item.id,
                name=item.module_name,
                department_id=item.department_id,
                department_name=dept_names.get(item.department_id, ""),
                fields=fields_by_mod.get(item.id, []),
                links_to_this=links_by_mod.get(item.id, []),
            )
            for item in org_modules
        ],
        channels=channels,
        board=board,
        groups=groups,
        people=people,
        time_zone=str(organization_zone(db)),
    )

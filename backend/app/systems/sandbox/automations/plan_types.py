"""Read-only action plan dataclasses and error text shared by planners, applier, and Try."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.systems.sandbox.fields.models import Field


def http_error_message(error: HTTPException) -> str:
    """The sentence of a refusal, for the outcome of a plan or a run."""

    detail: object = error.detail
    if isinstance(detail, Mapping) and "message" in detail:
        return str(detail["message"])
    return str(detail)


@dataclass(frozen=True, slots=True)
class PlannedFieldChange:
    field_id: UUID
    field_name: str
    old_value: Any
    new_value: Any


@dataclass(frozen=True, slots=True)
class PlannedRecordCreate:
    module_id: UUID
    link_field_id: UUID | None
    data: dict[str, Any]
    target_fields: tuple[Field, ...]
    target_module_name: str


@dataclass(frozen=True, slots=True)
class PlannedNotify:
    recipient_ids: tuple[UUID, ...]
    total_candidates: int
    message: str


@dataclass(frozen=True, slots=True)
class PlannedPost:
    conversation_id: UUID
    channel_name: str
    message: str
    body: str


@dataclass(frozen=True, slots=True)
class PlannedBoardCard:
    board_id: UUID
    stage_id: UUID
    stage_name: str
    title: str
    description: str | None


@dataclass(frozen=True, slots=True)
class PlannedAction:
    index: int
    kind: str
    outcome: str
    detail: dict[str, Any]
    field_change: PlannedFieldChange | None = None
    record_create: PlannedRecordCreate | None = None
    notify: PlannedNotify | None = None
    post: PlannedPost | None = None
    board_card: PlannedBoardCard | None = None


@dataclass(frozen=True, slots=True)
class PlanRefusal:
    index: int
    code: str
    message: str


@dataclass(frozen=True, slots=True)
class PlanFailure:
    index: int
    message: str


@dataclass(frozen=True, slots=True)
class ActionPlan:
    actions: tuple[PlannedAction, ...] = ()
    refusal: PlanRefusal | None = None
    failure: PlanFailure | None = None
    final_source_data: dict[str, Any] = field(default_factory=dict)

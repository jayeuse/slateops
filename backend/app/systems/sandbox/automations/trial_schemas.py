"""Request and response schemas for automation dry-run trials (spec 5, 7, AC-12, AC-T14)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    SerializerFunctionWrapHandler,
    model_serializer,
)

from app.systems.sandbox.automations.schemas import AutomationCreateRequest

TrialDateStatus = Literal["waiting", "due", "ran"]


class AutomationTrialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_id: UUID | None = None
    automation_id: UUID | None = None
    automation: AutomationCreateRequest


class TrialConditionResult(BaseModel):
    index: int = Field(ge=0)
    met: bool
    left_value: JsonValue = None
    reason: Literal["no_person"] | None = None

    @model_serializer(mode="wrap")
    def _omit_null_reason(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = dict(handler(self))
        if data.get("reason") is None:
            data.pop("reason", None)
        return data


class TrialSetFieldAction(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    index: int = Field(ge=0)
    kind: Literal["set_field"] = "set_field"
    field_id: UUID
    from_value: JsonValue = Field(default=None, alias="from")
    to: JsonValue = None
    outcome: str
    reason: str | None = None

    @model_serializer(mode="wrap")
    def _omit_null_reason(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = dict(handler(self))
        if data.get("reason") is None:
            data.pop("reason", None)
        return data


class TrialCreateRecordAction(BaseModel):
    index: int = Field(ge=0)
    kind: Literal["create_record"] = "create_record"
    module_id: UUID
    link_field_id: UUID | None = None
    values: dict[str, JsonValue] = Field(default_factory=dict)
    outcome: str


class TrialNotifyRecipient(BaseModel):
    id: UUID
    name: str


class TrialNotifyAction(BaseModel):
    index: int = Field(ge=0)
    kind: Literal["notify"] = "notify"
    recipient_count: int = Field(ge=0)
    recipients: list[TrialNotifyRecipient] = Field(default_factory=list)
    message: str
    outcome: str


class TrialPostAction(BaseModel):
    index: int = Field(ge=0)
    kind: Literal["post"] = "post"
    channel_name: str
    message: str
    outcome: str


class TrialBoardCardAction(BaseModel):
    index: int = Field(ge=0)
    kind: Literal["board_card"] = "board_card"
    stage_name: str | None = None
    title: str
    description: str | None = None
    outcome: str


TrialPlannedAction = Annotated[
    TrialSetFieldAction
    | TrialCreateRecordAction
    | TrialNotifyAction
    | TrialPostAction
    | TrialBoardCardAction,
    Field(discriminator="kind"),
]


class TrialRefusal(BaseModel):
    index: int = Field(ge=0)
    code: str
    message: str


class TrialDateInfo(BaseModel):
    field_id: UUID
    value: str | None = None
    target: str | None = None
    status: TrialDateStatus | None = None


class AutomationTrialResponse(BaseModel):
    when: str = "not_evaluated"
    conditions_met: bool
    conditions: list[TrialConditionResult] = Field(default_factory=list)
    actions: list[TrialPlannedAction] = Field(default_factory=list)
    refusals: list[TrialRefusal] = Field(default_factory=list)
    who_as: str | None = None
    date: TrialDateInfo | None = None
    next_runs: list[datetime] | None = None
    guards_note: str = "Guards run when the rule runs."

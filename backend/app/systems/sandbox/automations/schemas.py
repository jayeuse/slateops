"""Request, response, and error schemas for module automations (spec sections 2, 4, 6)."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    SerializerFunctionWrapHandler,
    StrictInt,
    field_validator,
    model_serializer,
    model_validator,
)

from app.common.listing import StandardListRequest, StandardListResponse
from app.common.listing.schemas import SortOrder

AUTOMATION_LIMIT = 50
MAX_CONDITIONS = 10
MAX_ACTIONS = 10
MAX_NOTIFY_RECIPIENTS = 50
NOTIFY_MESSAGE_MAX_LENGTH = 300
POST_MESSAGE_MAX_LENGTH = 1_000
CARD_TITLE_MAX_LENGTH = 200
CARD_DESCRIPTION_MAX_LENGTH = 5_000


def _trim_text(value: Any) -> Any:
    return value.strip() if isinstance(value, str) else value


WhenKind = Literal[
    "record-created",
    "field-changed",
    "threshold-crossed",
    "date-reached",
    "schedule",
]
ScheduleCadence = Literal["daily", "weekly", "monthly"]
AutomationMatch = Literal["all", "any"]
ConditionOperator = Literal["<", "<=", "=", "!=", ">", ">=", "empty", "not_empty"]
WhoGroupOperator = Literal["in_group", "not_in_group"]
WhoFieldOperator = Literal["is_field", "is_not_field"]
AutomationRunState = Literal["succeeded", "failed", "stopped_loop", "skipped", "refused"]
AutomationPostState = Literal["pending", "sent", "failed"]


class ConditionLiteral(BaseModel):
    model_config = ConfigDict(extra="forbid")

    literal: JsonValue


class AutomationFieldConditionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    left: str = Field(min_length=1, max_length=2_000)
    operator: ConditionOperator
    right: str | ConditionLiteral | dict[str, Any] | None = None

    @field_validator("left", mode="before")
    @classmethod
    def trim_left(cls, value: Any) -> Any:
        return _trim_text(value)


class WhoGroupConditionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    who: WhoGroupOperator
    group_id: UUID


class WhoFieldConditionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    who: WhoFieldOperator
    field_id: UUID


AutomationConditionInput = (
    AutomationFieldConditionInput | WhoGroupConditionInput | WhoFieldConditionInput
)


class LiteralValueSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    literal: JsonValue


class CopyValueSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    copy_field: UUID = Field(alias="copy")


class ExpressionValueSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expression: str = Field(min_length=1, max_length=2_000)

    @field_validator("expression", mode="before")
    @classmethod
    def trim_expr(cls, value: Any) -> Any:
        return _trim_text(value)


ActionValueSpec = LiteralValueSpec | CopyValueSpec | ExpressionValueSpec


class SetFieldActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["set_field"]
    field_id: UUID
    value: ActionValueSpec


class CreateRecordValueInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_id: UUID
    value: ActionValueSpec


class ScheduleSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cadence: ScheduleCadence
    time: str
    weekday: StrictInt | None = None
    month_days: list[StrictInt | Literal["last"]] | None = None


class CreateRecordActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["create_record"]
    module_id: UUID
    link_field_id: UUID | None = None
    values: list[CreateRecordValueInput] = Field(default_factory=list, max_length=200)


class NotifyActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["notify"]
    user_ids: list[UUID] = Field(default_factory=list, max_length=200)
    group_ids: list[UUID] = Field(default_factory=list, max_length=200)
    user_field_ids: list[UUID] = Field(default_factory=list, max_length=200)
    message: str = Field(min_length=1, max_length=NOTIFY_MESSAGE_MAX_LENGTH)

    @field_validator("message", mode="before")
    @classmethod
    def trim_message(cls, value: Any) -> Any:
        return _trim_text(value)

    @model_validator(mode="after")
    def require_recipient_source(self) -> "NotifyActionInput":
        if not (self.user_ids or self.group_ids or self.user_field_ids):
            raise ValueError("At least one recipient source is required")
        return self


class PostActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["post"]
    conversation_id: UUID
    message: str = Field(min_length=1, max_length=POST_MESSAGE_MAX_LENGTH)

    @field_validator("message", mode="before")
    @classmethod
    def trim_message(cls, value: Any) -> Any:
        return _trim_text(value)


class BoardCardActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["board_card"]
    title: str = Field(min_length=1, max_length=CARD_TITLE_MAX_LENGTH)
    description: str | None = Field(default=None, max_length=CARD_DESCRIPTION_MAX_LENGTH)
    stage_id: UUID | None = None

    @field_validator("title", "description", mode="before")
    @classmethod
    def trim_fields(cls, value: Any) -> Any:
        return _trim_text(value)


AutomationActionInput = Annotated[
    SetFieldActionInput
    | CreateRecordActionInput
    | NotifyActionInput
    | PostActionInput
    | BoardCardActionInput,
    Field(discriminator="kind"),
]


class AutomationCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    when_kind: WhenKind
    when_field_id: UUID | None = None
    when_condition: AutomationConditionInput | None = None
    when_offset_days: StrictInt | None = None
    schedule: ScheduleSpec | None = None
    match: AutomationMatch = "all"
    conditions: list[AutomationConditionInput] = Field(
        default_factory=list, max_length=MAX_CONDITIONS
    )
    actions: list[AutomationActionInput] = Field(min_length=1, max_length=MAX_ACTIONS)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: Any) -> Any:
        return _trim_text(value)


class AutomationUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    enabled: bool | None = None
    when_kind: WhenKind | None = None
    when_field_id: UUID | None = None
    when_condition: AutomationConditionInput | None = None
    when_offset_days: StrictInt | None = None
    schedule: ScheduleSpec | None = None
    match: AutomationMatch | None = None
    conditions: list[AutomationConditionInput] | None = Field(
        default=None, max_length=MAX_CONDITIONS
    )
    actions: list[AutomationActionInput] | None = Field(
        default=None, min_length=1, max_length=MAX_ACTIONS
    )
    position: int | None = Field(default=None, ge=0)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: Any) -> Any:
        return _trim_text(value)

    @model_validator(mode="after")
    def require_one_change(self) -> "AutomationUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one field is required")
        return self


class AutomationRepairInfo(BaseModel):
    reason: str
    field_id: str


class AutomationLastRunInfo(BaseModel):
    state: AutomationRunState
    created_at: datetime


class AutomationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    module_id: UUID
    module_name: str
    name: str
    enabled: bool
    enabled_by: UUID | None
    when_kind: WhenKind
    when_field_id: UUID | None
    when_condition: dict[str, Any] | None = None
    when_offset_days: int | None = None
    schedule: ScheduleSpec | None = None
    match: AutomationMatch
    conditions: list[dict[str, Any]]
    actions: list[dict[str, Any]]
    repair: AutomationRepairInfo | None = None
    position: int
    last_run: AutomationLastRunInfo | None = None
    created_at: datetime
    updated_at: datetime
    performed_by: UUID | None


class AutomationSortField(StrEnum):
    POSITION = "position"
    NAME = "name"


class DepartmentAutomationSortField(StrEnum):
    NAME = "name"
    MODULE = "module"


class AutomationListRequest(StandardListRequest[AutomationSortField]):
    pass


class DepartmentAutomationListRequest(StandardListRequest[DepartmentAutomationSortField]):
    pass


class AutomationListResponse(StandardListResponse[AutomationResponse]):
    pass


class AutomationRunPostInfo(BaseModel):
    state: AutomationPostState
    failure: str | None = None


class AutomationRunResponse(BaseModel):
    id: UUID
    created_at: datetime
    record_id: UUID | None
    record_title: str | None = None
    state: AutomationRunState
    message: str | None = None
    summary: list[dict[str, Any]]
    posts: list[AutomationRunPostInfo] = Field(default_factory=list)


class AutomationRunSortField(StrEnum):
    CREATED_AT = "created_at"


class AutomationRunListRequest(StandardListRequest[AutomationRunSortField]):
    sort_order: SortOrder = SortOrder.DESC
    state: AutomationRunState | None = None


class AutomationRunListResponse(StandardListResponse[AutomationRunResponse]):
    pass


class AutomationTargetField(BaseModel):
    id: UUID
    name: str
    type: str
    required: bool
    options: list[dict[str, Any]] | None = None


class AutomationTargetLink(BaseModel):
    id: UUID
    name: str
    multiple_targets: bool
    multiple_sources: bool


class AutomationTargetModule(BaseModel):
    id: UUID
    name: str
    fields: list[AutomationTargetField]
    links_to_this: list[AutomationTargetLink]


class AutomationTargetNamed(BaseModel):
    id: UUID
    name: str


class AutomationTargetBoard(BaseModel):
    id: UUID
    stages: list[AutomationTargetNamed]


class AutomationTargetsResponse(BaseModel):
    modules: list[AutomationTargetModule]
    channels: list[AutomationTargetNamed]
    board: AutomationTargetBoard | None = None
    groups: list[AutomationTargetNamed]
    people: list[AutomationTargetNamed]
    time_zone: str = "UTC"


class AutomationTrialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_id: UUID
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
    link_field_id: UUID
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


class AutomationTrialResponse(BaseModel):
    when: str = "not_evaluated"
    conditions_met: bool
    conditions: list[TrialConditionResult] = Field(default_factory=list)
    actions: list[TrialPlannedAction] = Field(default_factory=list)
    refusals: list[TrialRefusal] = Field(default_factory=list)
    who_as: str | None = None
    guards_note: str = "Guards run when the rule runs."

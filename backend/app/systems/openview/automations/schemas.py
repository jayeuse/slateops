"""Request and response schemas for calculated fields, links, and explanations (spec 3.2–3.5)."""

from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)


def _trim_name(value: Any) -> Any:
    return value.strip() if isinstance(value, str) else value


class CalculatedFieldCheckRequest(BaseModel):
    """The editor's live check; ``kind`` and ``result_type`` never come from the client."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=150)
    expression: str = Field(min_length=1, max_length=1_000)

    @field_validator("name", "expression", mode="before")
    @classmethod
    def trim(cls, value: Any) -> Any:
        return _trim_name(value)


class CalculatedFieldCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=150)
    expression: str = Field(min_length=1, max_length=1_000)

    @field_validator("name", "expression", mode="before")
    @classmethod
    def trim(cls, value: Any) -> Any:
        return _trim_name(value)


class CalculatedFieldUpdateRequest(BaseModel):
    """A partial edit: the saved values stay when a field is absent."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=150)
    expression: str | None = Field(default=None, min_length=1, max_length=1_000)

    @field_validator("name", "expression", mode="before")
    @classmethod
    def trim(cls, value: Any) -> Any:
        return _trim_name(value)

    @model_validator(mode="after")
    def require_one_change(self) -> "CalculatedFieldUpdateRequest":
        if self.name is None and self.expression is None:
            raise ValueError("At least one non-null field is required")
        return self


class CalculatedFieldPreview(BaseModel):
    """The value the first live record of the module would show (spec 3.2)."""

    record_id: UUID
    value: StrictBool | StrictInt | Decimal | StrictStr | float | None = None


class CalculatedFieldWarning(BaseModel):
    """A D9 disclosure warning when some readers of this module cannot read a source."""

    code: str
    module_id: UUID
    module_name: str


class CalculatedFieldCheckResponse(BaseModel):
    expression: str
    kind: str
    result_type: str
    preview: CalculatedFieldPreview | None = None
    warnings: list[CalculatedFieldWarning] = Field(default_factory=list)


class LinkCreateRequest(BaseModel):
    """Manager-added in-department link creation request (spec 3.3, D4)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=150)
    target_module_id: UUID
    multiple_targets: bool
    multiple_sources: bool

    @field_validator("name", mode="before")
    @classmethod
    def trim(cls, value: Any) -> Any:
        return _trim_name(value)


class RecordCalculatedOperand(BaseModel):
    field_id: UUID
    label: str
    value: Any = None


class RecordCalculatedLinkedRecord(BaseModel):
    id: UUID
    title: str


class RecordCalculatedLink(BaseModel):
    link_id: UUID
    # Left out (null) when the reader cannot read the linked module: its id, its name and, for
    # an incoming link that lives on it, the link's name stay hidden (hidden modules are 404).
    link_name: str | None
    linked_module_id: UUID | None
    linked_module_name: str | None
    function: str | None = None
    aggregate_value: Any = None
    linked_count: int
    can_read_linked_module: bool
    linked_records: list[RecordCalculatedLinkedRecord] = Field(default_factory=list)


class RecordCalculatedExplanation(BaseModel):
    operands: list[RecordCalculatedOperand] = Field(default_factory=list)
    links: list[RecordCalculatedLink] = Field(default_factory=list)


class RecordCalculatedField(BaseModel):
    field_id: UUID
    name: str
    kind: str
    result_type: str
    value: Any = None
    state: Literal["ok", "needs_repair"]
    repair_reason: str | None = None
    explanation: RecordCalculatedExplanation = Field(default_factory=RecordCalculatedExplanation)


class RecordCalculatedResponse(BaseModel):
    record_id: UUID
    fields: list[RecordCalculatedField] = Field(default_factory=list)

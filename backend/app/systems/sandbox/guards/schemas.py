"""Request, response, and error schemas for module guards (spec 1.5, 3.4, 5)."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator

from app.common.listing import StandardListRequest, StandardListResponse

_MAX_GUARD_ERRORS = 20


@dataclass(frozen=True, slots=True)
class GuardError:
    guard_id: UUID
    record_id: UUID
    message: str


@dataclass(frozen=True, slots=True)
class GuardWarning:
    guard_id: UUID
    record_id: UUID
    message: str


class GuardRefused(Exception):
    """Raised by step 7 of ``settle_records`` when one or more ``refuse`` guards trigger."""

    status_code = 409

    def __init__(
        self,
        errors: Sequence[GuardError],
        warnings: Sequence[GuardWarning] = (),
        *,
        truncated: bool = False,
    ) -> None:
        super().__init__("Refused by a guard")
        self.errors = tuple(errors[:_MAX_GUARD_ERRORS])
        self.warnings = tuple(warnings)
        self.truncated = truncated or len(errors) > _MAX_GUARD_ERRORS

    @property
    def detail(self) -> dict[str, Any]:
        return self.to_detail()

    def to_detail(self) -> dict[str, Any]:
        return {
            "code": "guard_refused",
            "message": "Refused by a guard",
            "errors": [
                {
                    "code": "guard_refused",
                    "guard_id": str(item.guard_id),
                    "record_id": str(item.record_id),
                    "message": item.message,
                }
                for item in self.errors
            ],
            "warnings": [
                {
                    "guard_id": str(item.guard_id),
                    "record_id": str(item.record_id),
                    "message": item.message,
                }
                for item in self.warnings
            ],
            "truncated": self.truncated,
        }


def guard_refused_http_error(error: GuardRefused) -> HTTPException:
    return HTTPException(status_code=409, detail=error.to_detail())


def _trim_text(value: Any) -> Any:
    return value.strip() if isinstance(value, str) else value


GuardKind = Literal["condition", "required_when"]
GuardSeverity = Literal["refuse", "warn"]
GuardMatch = Literal["all", "any"]
GuardOperator = Literal["<", "<=", "=", "!=", ">", ">=", "empty", "not_empty"]


class GuardLiteral(BaseModel):
    model_config = ConfigDict(extra="forbid")

    literal: JsonValue


class GuardConditionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    left: str = Field(min_length=1, max_length=2_000)
    operator: GuardOperator
    right: str | GuardLiteral | dict[str, Any] | None = None

    @field_validator("left", mode="before")
    @classmethod
    def trim_left(cls, value: Any) -> Any:
        return _trim_text(value)


class GuardConditionOutput(BaseModel):
    left: str
    operator: GuardOperator
    right: str | GuardLiteral | None = None


class GuardCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    kind: GuardKind
    severity: GuardSeverity
    match: GuardMatch = "all"
    conditions: list[GuardConditionInput] = Field(min_length=1, max_length=10)
    required_field_id: UUID | None = None
    message: str = Field(min_length=1, max_length=200)
    enabled: bool = True

    @field_validator("name", "message", mode="before")
    @classmethod
    def trim_strings(cls, value: Any) -> Any:
        return _trim_text(value)


class GuardUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    kind: GuardKind | None = None
    severity: GuardSeverity | None = None
    match: GuardMatch | None = None
    conditions: list[GuardConditionInput] | None = Field(default=None, min_length=1, max_length=10)
    required_field_id: UUID | None = None
    message: str | None = Field(default=None, min_length=1, max_length=200)
    enabled: bool | None = None

    @field_validator("name", "message", mode="before")
    @classmethod
    def trim_strings(cls, value: Any) -> Any:
        return _trim_text(value)

    @model_validator(mode="after")
    def require_one_change(self) -> "GuardUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one field is required")
        return self


class GuardRepairInfo(BaseModel):
    reason: str
    field_id: str


class GuardResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    module_id: UUID
    name: str
    kind: GuardKind
    severity: GuardSeverity
    match: GuardMatch
    conditions: list[GuardConditionOutput]
    required_field_id: UUID | None
    message: str
    enabled: bool
    position: int
    added_by_department_id: UUID | None
    repair: GuardRepairInfo | None = None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    is_deleted: bool
    performed_by: UUID | None


class GuardSortField(StrEnum):
    POSITION = "position"
    NAME = "name"


class GuardListRequest(StandardListRequest[GuardSortField]):
    pass


class GuardListResponse(StandardListResponse[GuardResponse]):
    pass


class GuardWarningItem(BaseModel):
    guard_id: UUID
    record_id: UUID
    message: str


class GuardErrorItem(BaseModel):
    code: Literal["guard_refused"] = "guard_refused"
    guard_id: UUID
    record_id: UUID
    message: str

"""Request and response models of the calculated-field routes (spec 3.2)."""

from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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
    value: Decimal | None


class CalculatedFieldWarning(BaseModel):
    """A D9 disclosure warning; none are produced in S1 (no rollups yet)."""

    code: str
    module_id: UUID
    module_name: str


class CalculatedFieldCheckResponse(BaseModel):
    expression: str
    kind: str
    result_type: str
    preview: CalculatedFieldPreview | None = None
    warnings: list[CalculatedFieldWarning] = Field(default_factory=list)

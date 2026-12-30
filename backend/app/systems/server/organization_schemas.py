"""Request and response models for the server admin's list of organizations."""

from datetime import datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

from app.common.listing import StandardListRequest
from app.systems.manage.licensing.editions import Level
from app.systems.server.license_schemas import AccountActionRequest


class ServerOrganizationStatus(StrEnum):
    ACTIVE = "active"
    PAUSED = "paused"


class ServerOrganizationSortField(StrEnum):
    NAME = "name"
    CREATED_AT = "created_at"


class ServerOrganizationListRequest(StandardListRequest[ServerOrganizationSortField]):
    status: ServerOrganizationStatus | None = None
    level: Level | None = None


class ServerOrganizationOwner(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    email: str
    display_name: str | None


class ServerOrganizationRow(BaseModel):
    """What the server admin sees of an organization: never its work."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str
    status: ServerOrganizationStatus
    paused_at: datetime | None
    pause_reason: str | None
    owner: ServerOrganizationOwner | None
    level: Level
    people: int = Field(ge=0)
    guests: int = Field(ge=0)
    last_activity_at: datetime | None
    created_at: datetime


class OrganizationPauseRequest(AccountActionRequest):
    reason: StrictStr = Field(min_length=1, max_length=500)

    @field_validator("reason", mode="before")
    @classmethod
    def clean_reason(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value


class ServerOrganizationActionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    status: ServerOrganizationStatus
    paused_at: datetime | None

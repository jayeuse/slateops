"""Pydantic request and response schemas for cloud invite links and join requests."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

InviteLinkRole = Literal["member", "guest"]
InviteLinkStatus = Literal["active", "ended", "full", "off"]
JoinReason = Literal["approval", "guest", "removed", "paused"]
JoinPreviewState = Literal["open", "member", "waiting", "invited"]
JoinResult = Literal["joined", "waiting", "member", "invited"]
MyJoinRequestStatus = Literal["waiting", "declined"]


class InviteLinkMaker(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str


class InviteLinkItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    note: str
    role: InviteLinkRole
    approval: bool
    ends_at: datetime
    max_uses: int = Field(ge=1, le=100)
    uses: int = Field(ge=0)
    guest_access_ends_at: datetime | None
    maker: InviteLinkMaker
    status: InviteLinkStatus
    created_at: datetime


class InviteLinkListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[InviteLinkItem]


class InviteLinkCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str = Field(default="", max_length=100)
    role: InviteLinkRole
    approval: bool = True
    days: int = Field(default=7, ge=1, le=30)
    max_uses: int = Field(default=25, ge=1, le=100)
    guest_access_ends_at: datetime | None = None

    @field_validator("note", mode="before")
    @classmethod
    def strip_note(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @field_validator("days", "max_uses", mode="before")
    @classmethod
    def reject_bool_integer(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("Must be an integer")
        return value

    @model_validator(mode="after")
    def validate_guest_end(self) -> "InviteLinkCreateRequest":
        if self.guest_access_ends_at is not None and self.guest_access_ends_at.tzinfo is None:
            raise ValueError("guest_access_ends_at must include a timezone")
        if self.role == "guest" and self.guest_access_ends_at is None:
            raise ValueError("Guest links require guest_access_ends_at")
        if self.role == "member" and self.guest_access_ends_at is not None:
            raise ValueError("Only guest links accept guest_access_ends_at")
        return self


class InviteLinkCreateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str
    item: InviteLinkItem


class JoinRequestItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str
    email: str
    role: InviteLinkRole
    note: str
    reason: JoinReason
    created_at: datetime


class JoinRequestListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[JoinRequestItem]


class JoinCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=128)

    @field_validator("code", mode="before")
    @classmethod
    def strip_code(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value


class JoinOrganizationSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    logo_url: str | None = None


class JoinPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    organization: JoinOrganizationSummary
    role: InviteLinkRole
    approval: bool
    state: JoinPreviewState


class JoinResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    result: JoinResult
    organization_id: UUID | None = None


class MyJoinRequestItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    organization_name: str
    status: MyJoinRequestStatus
    created_at: datetime


class MyJoinRequestListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[MyJoinRequestItem]

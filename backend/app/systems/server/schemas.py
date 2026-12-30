"""Response and query schemas for cloud server admin read routes."""

from datetime import datetime
from enum import StrEnum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.common.listing.schemas import SortOrder, StandardListRequest
from app.systems.manage.health.schemas import PartStatus


class ServerErrorSort(StrEnum):
    OCCURRED_AT = "occurred_at"


class ServerErrorsListRequest(StandardListRequest[ServerErrorSort]):
    sort_order: SortOrder = SortOrder.DESC


class ServerErrorItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    request_id: UUID
    occurred_at: datetime
    status: int
    method: str
    route: str


class ServerJobCount(BaseModel):
    kind: str
    state: str
    count: int = Field(ge=0)


class ServerJobsResponse(BaseModel):
    counts: list[ServerJobCount]


class ServerEmailStatus(BaseModel):
    configured: bool
    status: PartStatus
    last_accepted_at: datetime | None
    last_failed_at: datetime | None

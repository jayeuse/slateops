"""Request and response schemas for recipient-scoped in-app notifications."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.common.listing import SortOrder, StandardListRequest, StandardListResponse
from app.systems.comms.notifications import CommsNotificationResponse
from app.systems.platform.scheduling.automation_notifications import (
    AutomationNoticeNotificationResponse,
)


class NotificationSort(StrEnum):
    CREATED_AT = "created_at"


class NotificationListRequest(StandardListRequest[NotificationSort]):
    sort_order: Literal[SortOrder.DESC] = SortOrder.DESC
    status: Literal["unread"] | None = None


class NotificationResponse(BaseModel):
    id: UUID
    status: Literal["unread", "read"]
    scheduled_for: datetime | None
    created_at: datetime
    read_at: datetime | None
    subject_type: str
    subject_id: UUID


class ReportNotificationResponse(NotificationResponse):
    scheduled_for: datetime
    kind: Literal["report-run"]
    subject_type: Literal["report_run"]
    report_id: UUID
    run_id: UUID


class FailedReportNotificationResponse(NotificationResponse):
    scheduled_for: datetime
    kind: Literal["report-run-failed"]
    subject_type: Literal["scheduled_work"]
    report_id: UUID


class PostNotificationResponse(NotificationResponse):
    scheduled_for: datetime
    kind: Literal["post-publish"]
    subject_type: Literal["board_post"]
    board_id: UUID
    post_id: UUID
    publication_revision_id: UUID


class EventReminderNotificationResponse(NotificationResponse):
    scheduled_for: datetime
    kind: Literal["event-reminder"]
    subject_type: Literal["board_event"]
    board_id: UUID
    event_id: UUID
    occurrence_id: str
    occurrence_start_at: datetime


class BackupFailureNotificationResponse(NotificationResponse):
    kind: Literal["backup-failed"]
    subject_type: Literal["backup_run"]
    scheduled_for: None


class RecordAssignmentNotificationResponse(NotificationResponse):
    kind: Literal["record-assigned"]
    subject_type: Literal["record"]
    scheduled_for: None
    module_id: UUID


class InvitationAcceptedNotificationResponse(NotificationResponse):
    kind: Literal["invitation-accepted"]
    subject_type: Literal["user"]
    scheduled_for: None


class SandboxPublishedNotificationResponse(NotificationResponse):
    kind: Literal["sandbox-published"]
    subject_type: Literal["sandbox_version"]
    scheduled_for: None
    version_sequence: int = Field(gt=0)


class AccessChangedNotificationResponse(NotificationResponse):
    kind: Literal["access-changed"]
    subject_type: Literal["user"]
    scheduled_for: None


class OwnerOfferNotificationResponse(NotificationResponse):
    kind: Literal["owner-offer"]
    subject_type: Literal["user"]
    scheduled_for: None


class OwnerChangedNotificationResponse(NotificationResponse):
    kind: Literal["owner-changed"]
    subject_type: Literal["user"]
    scheduled_for: None


class JoinRequestNotificationResponse(NotificationResponse):
    kind: Literal["join-request"]
    subject_type: Literal["join_request"]
    scheduled_for: None


class DeviceRecoveryNotificationResponse(NotificationResponse):
    kind: Literal["device-recovery"]
    subject_type: Literal["user"]
    scheduled_for: None


class LicenseChangedNotificationResponse(NotificationResponse):
    kind: Literal["license-changed"]
    subject_type: Literal["user"]
    scheduled_for: None


NotificationItem = Annotated[
    ReportNotificationResponse
    | FailedReportNotificationResponse
    | PostNotificationResponse
    | EventReminderNotificationResponse
    | BackupFailureNotificationResponse
    | RecordAssignmentNotificationResponse
    | InvitationAcceptedNotificationResponse
    | SandboxPublishedNotificationResponse
    | AccessChangedNotificationResponse
    | OwnerOfferNotificationResponse
    | OwnerChangedNotificationResponse
    | JoinRequestNotificationResponse
    | DeviceRecoveryNotificationResponse
    | LicenseChangedNotificationResponse
    | AutomationNoticeNotificationResponse
    | CommsNotificationResponse,
    Field(discriminator="kind"),
]


class NotificationListResponse(StandardListResponse[NotificationItem]):
    pass


class UnreadCountResponse(BaseModel):
    unread_count: int = Field(ge=0)


class ReadAllResponse(BaseModel):
    updated_count: int = Field(ge=0)

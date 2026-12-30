"""Installation-scoped security events, audit rows and server admin notifications."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import Select, and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.dependencies.headers import private_no_store
from app.common.listing import (
    KeysetListRequest,
    KeysetListResponse,
    ListQuerySpec,
    SortOrder,
    StandardListRequest,
    StandardListResponse,
    execute_standard_list,
)
from app.core.base_model import utc_now
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.manage.audit.models import (
    AuditAction,
    AuditLog,
    SecurityEvent,
    SecurityEventOutcome,
)
from app.systems.manage.audit.security_events import (
    SECURITY_EVENT_LIST_SPEC,
    SecurityEventSortField,
)
from app.systems.platform.scheduling.models import InAppNotification
from app.systems.platform.scheduling.notification_router import (
    NOTIFICATION_LIST_SPEC,
    NotificationListRequest,
    NotificationResponse,
    ReadAllResponse,
    UnreadCountResponse,
)
from app.systems.server.access import ServerAdmin

router = APIRouter()
Database = Annotated[Session, Depends(get_db)]

INSTALLATION_AUDIT_ENTITY_TYPES = (
    "platform_settings",
    "platform_operators",
    "backup_policies",
    "backup_runs",
    "backup_export_operations",
    "update_statuses",
    "installation_licenses",
    "account_licenses",
    "license_levels",
    "registration_codes",
)


class ServerSecurityEventListRequest(StandardListRequest[SecurityEventSortField]):
    sort_order: SortOrder = SortOrder.DESC


class ServerSecurityEventResponse(BaseModel):
    event_type: str
    outcome: SecurityEventOutcome
    source: str
    occurred_at: datetime
    operation_id: UUID
    actor_id: UUID | None
    subject_id: UUID | None
    request_id: UUID | None
    reason: str | None

    model_config = ConfigDict(extra="forbid", from_attributes=True)


class ServerAuditLogSortField(StrEnum):
    ACTION = "action"
    CREATED_AT = "created_at"
    ENTITY_TYPE = "entity_type"


class ServerAuditLogListRequest(KeysetListRequest[ServerAuditLogSortField]):
    sort_order: SortOrder = SortOrder.DESC


SERVER_AUDIT_LIST_SPEC = ListQuerySpec(
    sort_fields={
        ServerAuditLogSortField.ACTION: cast(ColumnElement[Any], AuditLog.action),
        ServerAuditLogSortField.CREATED_AT: cast(ColumnElement[Any], AuditLog.created_at),
        ServerAuditLogSortField.ENTITY_TYPE: cast(ColumnElement[Any], AuditLog.entity_type),
    },
    default_sort=ServerAuditLogSortField.CREATED_AT,
    tie_breaker=cast(ColumnElement[Any], AuditLog.id),
    keyset=True,
    search_fields=(cast(ColumnElement[str], AuditLog.entity_type),),
)


class ServerAuditLogResponse(BaseModel):
    id: UUID
    created_at: datetime
    action: AuditAction
    entity_type: str
    entity_id: UUID | None
    performed_by: UUID | None
    changed_fields: list[str]

    model_config = ConfigDict(extra="forbid")


class ServerNotificationResponse(NotificationResponse):
    kind: str
    scheduled_for: None = None


def changed_field_names(before: Any, after: Any) -> list[str]:
    """Return sorted top-level field names without exposing before or after values."""
    keys: set[str] = set()
    if isinstance(before, dict):
        keys.update(str(key) for key in before)
    if isinstance(after, dict):
        keys.update(str(key) for key in after)
    return sorted(keys)


def _server_notification_query(actor_id: UUID) -> Select[InAppNotification]:
    return select(InAppNotification).where(
        InAppNotification.org_id.is_(None),
        InAppNotification.recipient_id == actor_id,
        InAppNotification.work_id.is_(None),
        InAppNotification.is_deleted.is_(False),
    )


def _notification_response(notification: InAppNotification) -> ServerNotificationResponse:
    return ServerNotificationResponse(
        id=notification.id,
        kind=str(notification.kind),
        status="read" if notification.read_at is not None else "unread",
        scheduled_for=None,
        created_at=notification.created_at,
        read_at=notification.read_at,
        subject_type=notification.subject_type,
        subject_id=notification.subject_id,
    )


@router.get(
    "/security-events",
    response_model=StandardListResponse[ServerSecurityEventResponse],
    operation_id="server_list_security_events",
)
def list_server_security_events(
    db: Database,
    params: Annotated[ServerSecurityEventListRequest, Depends()],
    response: Response,
    event_type: Annotated[str | None, Query(min_length=1, max_length=100)] = None,
    outcome: SecurityEventOutcome | None = None,
    occurred_after: AwareDatetime | None = None,
    occurred_before: AwareDatetime | None = None,
) -> StandardListResponse[ServerSecurityEventResponse]:
    if (
        occurred_after is not None
        and occurred_before is not None
        and occurred_after > occurred_before
    ):
        raise HTTPException(422, detail="Security event date range is inverted")
    response.headers["Cache-Control"] = "no-store"
    conditions: list[ColumnElement[bool]] = [SecurityEvent.org_id.is_(None)]
    if event_type is not None:
        conditions.append(SecurityEvent.event_type == event_type)
    if outcome is not None:
        conditions.append(SecurityEvent.outcome == outcome)
    if occurred_after is not None:
        conditions.append(SecurityEvent.occurred_at >= occurred_after)
    if occurred_before is not None:
        conditions.append(SecurityEvent.occurred_at < occurred_before)
    listed = execute_standard_list(
        db, select(SecurityEvent).where(*conditions), params, SECURITY_EVENT_LIST_SPEC
    )
    return StandardListResponse(
        items=[ServerSecurityEventResponse.model_validate(item) for item in listed.items],
        pagination=listed.pagination,
    )


@router.get(
    "/audit-logs",
    response_model=KeysetListResponse[ServerAuditLogResponse],
    operation_id="server_list_audit_logs",
)
def list_server_audit_logs(
    actor: ServerAdmin,
    db: Database,
    params: Annotated[ServerAuditLogListRequest, Depends()],
    response: Response,
    action: AuditAction | None = None,
    entity_type: Annotated[str | None, Query(max_length=50)] = None,
    entity_id: UUID | None = None,
    performed_by: UUID | None = None,
    created_after: datetime | None = None,
    created_before: datetime | None = None,
) -> KeysetListResponse[ServerAuditLogResponse]:
    response.headers["Cache-Control"] = "no-store"
    conditions: list[ColumnElement[bool]] = [
        AuditLog.org_id.is_(None),
        or_(
            AuditLog.entity_type.in_(INSTALLATION_AUDIT_ENTITY_TYPES),
            and_(
                AuditLog.entity_type == User.__tablename__,
                AuditLog.performed_by == actor.id,
            ),
        ),
    ]
    if action is not None:
        conditions.append(AuditLog.action == action)
    if entity_type is not None:
        conditions.append(AuditLog.entity_type == entity_type)
    if entity_id is not None:
        conditions.append(AuditLog.entity_id == entity_id)
    if performed_by is not None:
        conditions.append(AuditLog.performed_by == performed_by)
    if created_after is not None:
        conditions.append(AuditLog.created_at >= created_after)
    if created_before is not None:
        conditions.append(AuditLog.created_at <= created_before)
    listed = execute_standard_list(
        db, select(AuditLog).where(*conditions), params, SERVER_AUDIT_LIST_SPEC
    )
    return KeysetListResponse.model_validate(
        {
            "items": [
                ServerAuditLogResponse(
                    id=row.id,
                    created_at=row.created_at,
                    action=row.action,
                    entity_type=row.entity_type,
                    entity_id=row.entity_id,
                    performed_by=row.performed_by,
                    changed_fields=changed_field_names(row.before, row.after),
                )
                for row in listed.items
            ],
            "pagination": listed.pagination,
        }
    )


@router.get(
    "/notifications",
    response_model=StandardListResponse[ServerNotificationResponse],
    operation_id="server_list_notifications",
    dependencies=[Depends(private_no_store)],
)
def list_server_notifications(
    actor: ServerAdmin,
    db: Database,
    params: Annotated[NotificationListRequest, Query()],
) -> StandardListResponse[ServerNotificationResponse]:
    statement = _server_notification_query(actor.id)
    if params.status == "unread":
        statement = statement.where(InAppNotification.read_at.is_(None))
    listed = execute_standard_list(db, statement, params, NOTIFICATION_LIST_SPEC)
    return StandardListResponse(
        items=[_notification_response(item) for item in listed.items],
        pagination=listed.pagination,
    )


@router.get(
    "/notifications/unread-count",
    response_model=UnreadCountResponse,
    operation_id="server_unread_notification_count",
    dependencies=[Depends(private_no_store)],
)
def unread_server_notification_count(actor: ServerAdmin, db: Database) -> UnreadCountResponse:
    statement = _server_notification_query(actor.id).where(InAppNotification.read_at.is_(None))
    count = db.scalar(select(func.count()).select_from(statement.subquery()))
    return UnreadCountResponse(unread_count=count or 0)


@router.post(
    "/notifications/read-all",
    response_model=ReadAllResponse,
    operation_id="server_mark_all_notifications_read",
    dependencies=[Depends(private_no_store)],
)
def mark_all_server_notifications_read(actor: ServerAdmin, db: Database) -> ReadAllResponse:
    notifications = list(
        db.scalars(
            _server_notification_query(actor.id)
            .where(InAppNotification.read_at.is_(None))
            .order_by(InAppNotification.id)
            .with_for_update(of=InAppNotification)
            .execution_options(populate_existing=True)
        )
    )
    if notifications:
        read_at = utc_now()
        for notification in notifications:
            notification.read_at = read_at
        db.commit()
    return ReadAllResponse(updated_count=len(notifications))


@router.post(
    "/notifications/{notification_id}/read",
    response_model=ServerNotificationResponse,
    operation_id="server_mark_notification_read",
    dependencies=[Depends(private_no_store)],
)
def mark_server_notification_read(
    notification_id: UUID,
    actor: ServerAdmin,
    db: Database,
) -> ServerNotificationResponse:
    notification = db.scalar(
        _server_notification_query(actor.id)
        .where(InAppNotification.id == notification_id)
        .with_for_update(of=InAppNotification)
        .execution_options(populate_existing=True)
    )
    if notification is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Notification not found")
    if notification.read_at is None:
        notification.read_at = utc_now()
        db.commit()
        db.refresh(notification)
    return _notification_response(notification)

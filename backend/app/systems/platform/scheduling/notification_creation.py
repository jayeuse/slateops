"""Specific current-admin fanout helpers in each source owner's transaction."""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid5

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import (
    bound_membership_join,
    bound_organization,
    current_membership,
)
from app.systems.access.users.models import Membership, PlatformOperator, User, UserRole
from app.systems.manage.backups.models import BackupRun, UpdateStatus
from app.systems.manage.backups.schemas import VERSION_PATTERN
from app.systems.manage.health.models import SystemHealthSample
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.designs.models import SandboxVersion

_MONITORED_PARTS: tuple[tuple[str, str], ...] = (
    ("data", "data_status"),
    ("signing_in", "signing_in_status"),
    ("files", "files_status"),
)
_PART_STOPPED_NAMESPACE = UUID("6f3e0b2a-7b4d-4c8d-9d2a-1e8b3c5f7a01")


def _version_tuple(value: str) -> tuple[int, ...]:
    return tuple(int(part) for part in value.split("."))


def _server_admin_ids(db: Session) -> list[UUID]:
    """The one active cloud server admin, without requiring any membership."""

    operators = list(
        db.scalars(
            select(User)
            .join(PlatformOperator, PlatformOperator.user_id == User.id)
            .order_by(User.id)
            .execution_options(populate_existing=True)
        ).all()
    )
    if len(operators) != 1 or not is_active_account(db, operators[0]):
        return []
    return [operators[0].id]


def _organization_admin_ids(db: Session, preferred: UUID | None = None) -> list[UUID]:
    """Eligible administrators of the bound organization."""

    candidates = db.scalars(
        select(User)
        .join(Membership, bound_membership_join())
        .where(Membership.role == UserRole.ADMIN.value)
        .order_by(User.id)
        .execution_options(populate_existing=True)
    )
    eligible = [user.id for user in candidates if current_membership(db, user) is not None]
    return [preferred] if preferred is not None and preferred in eligible else eligible


def _installation_admin_ids(db: Session, preferred: UUID | None = None) -> list[UUID]:
    """Every administrator of the installation owner's organizations.

    Backups cover the whole installation; on-premises that is the owner's organization,
    so its owner and its other administrators all hear about them (owner decision).
    In the cloud, only the one active server admin receives installation notices.
    """

    if get_settings().deployment_mode == "cloud":
        return _server_admin_ids(db)
    owned = select(WorkspaceProfile.id).join(
        PlatformOperator, PlatformOperator.user_id == WorkspaceProfile.owner_user_id
    ).where(WorkspaceProfile.is_deleted.is_(False))
    candidates = db.execute(
        select(User, Membership)
        .join(Membership, Membership.user_id == User.id)
        .where(
            Membership.org_id.in_(owned),
            Membership.role == UserRole.ADMIN.value,
            Membership.is_deleted.is_(False),
        )
        .order_by(User.id)
        .execution_options(populate_existing=True)
    ).tuples()
    eligible = sorted({
        user.id for user, membership in candidates
        if is_active_account(db, user) and is_active_membership(user, membership)
    })
    return [preferred] if preferred is not None and preferred in eligible else eligible


def notify_backup_failure(db: Session, run: BackupRun) -> None:
    preferred = run.requester_id if run.provenance == "manual" else None
    for recipient_id in _installation_admin_ids(db, preferred):
        db.add(
            InAppNotification(
                org_id=None,
                recipient_id=recipient_id,
                kind=NotificationKind.BACKUP_FAILED,
                subject_type="backup_run",
                subject_id=run.id,
            )
        )


def notify_stopped_parts(db: Session, written_samples: Sequence[SystemHealthSample]) -> None:
    """Emit one cloud notice per outage period of 3 consecutive not-working minutes."""

    if get_settings().deployment_mode != "cloud" or not written_samples:
        return
    recipients = _server_admin_ids(db)
    if not recipients:
        return
    statuses: dict[datetime, dict[str, str]] = {}
    candidates: set[datetime] = set()
    for sample in written_samples:
        minute = sample.sampled_at.astimezone(UTC)
        statuses[minute] = {part: getattr(sample, column) for part, column in _MONITORED_PARTS}
        for offset in (0, 1, 2):
            candidates.add(minute + timedelta(minutes=offset))
    needed_minutes = {
        end_minute - timedelta(minutes=offset)
        for end_minute in candidates
        for offset in (0, 1, 2, 3)
    } - statuses.keys()
    if needed_minutes:
        rows = db.execute(
            select(
                SystemHealthSample.sampled_at,
                SystemHealthSample.data_status,
                SystemHealthSample.signing_in_status,
                SystemHealthSample.files_status,
            ).where(SystemHealthSample.sampled_at.in_(sorted(needed_minutes)))
        ).tuples()
        for sampled_at, data_status, signing_in_status, files_status in rows:
            statuses[sampled_at.astimezone(UTC)] = {
                "data": data_status,
                "signing_in": signing_in_status,
                "files": files_status,
            }
    for end_minute in sorted(candidates):
        for part, _column in _MONITORED_PARTS:
            if (
                all(
                    statuses.get(end_minute - timedelta(minutes=offset), {}).get(part)
                    == "not_working"
                    for offset in (0, 1, 2)
                )
                and statuses.get(end_minute - timedelta(minutes=3), {}).get(part) != "not_working"
            ):
                subject_id = uuid5(_PART_STOPPED_NAMESPACE, f"{part}:{end_minute.isoformat()}")
                for recipient_id in recipients:
                    db.add(
                        InAppNotification(
                            org_id=None,
                            recipient_id=recipient_id,
                            kind=NotificationKind.PART_STOPPED,
                            subject_type="system_health_sample",
                            subject_id=subject_id,
                        )
                    )


def notify_new_release(
    db: Session,
    observed: UpdateStatus,
    previous_version: str | None,
    running_version: str,
) -> None:
    """Emit one cloud notice when latest_version changes to a release newer than running."""

    if get_settings().deployment_mode != "cloud":
        return
    latest_version = observed.latest_version
    if (
        latest_version is None
        or latest_version == previous_version
        or not VERSION_PATTERN.fullmatch(latest_version)
        or not VERSION_PATTERN.fullmatch(running_version)
        or _version_tuple(latest_version) <= _version_tuple(running_version)
    ):
        return
    recipients = _server_admin_ids(db)
    if not recipients:
        return
    if observed.id is None:
        db.flush()
    for recipient_id in recipients:
        db.add(
            InAppNotification(
                org_id=None,
                recipient_id=recipient_id,
                kind=NotificationKind.NEW_RELEASE,
                subject_type="update_status",
                subject_id=observed.id,
            )
        )


def notify_invitation_accepted(db: Session, accepted: User, inviter_id: UUID | None) -> None:
    for recipient_id in _organization_admin_ids(db, inviter_id):
        db.add(
            InAppNotification(
                org_id=bound_organization(db),
                recipient_id=recipient_id,
                kind=NotificationKind.INVITATION_ACCEPTED,
                subject_type="user",
                subject_id=accepted.id,
            )
        )


def notify_sandbox_publication(db: Session, version: SandboxVersion) -> None:
    for recipient_id in _organization_admin_ids(db):
        db.add(
            InAppNotification(
                org_id=version.org_id,
                recipient_id=recipient_id,
                kind=NotificationKind.SANDBOX_PUBLISHED,
                subject_type="sandbox_version",
                subject_id=version.id,
            )
        )


def notify_owner_offer(db: Session, *, org_id: UUID, candidate_id: UUID) -> None:
    db.add(
        InAppNotification(
            org_id=org_id,
            recipient_id=candidate_id,
            kind=NotificationKind.OWNER_OFFER,
            subject_type="user",
            subject_id=candidate_id,
        )
    )


def notify_owner_changed(
    db: Session, *, org_id: UUID, previous_owner_id: UUID, new_owner_id: UUID
) -> None:
    db.add(
        InAppNotification(
            org_id=org_id,
            recipient_id=previous_owner_id,
            kind=NotificationKind.OWNER_CHANGED,
            subject_type="user",
            subject_id=new_owner_id,
        )
    )


def notify_join_request(db: Session, *, org_id: UUID, request_id: UUID) -> None:
    for recipient_id in _organization_admin_ids(db):
        db.add(
            InAppNotification(
                org_id=org_id,
                recipient_id=recipient_id,
                kind=NotificationKind.JOIN_REQUEST,
                subject_type="join_request",
                subject_id=request_id,
            )
        )


def notify_device_recovery_organization(
    db: Session, *, org_id: UUID, user_id: UUID, notify_admins: bool
) -> None:
    recipients = [user_id]
    if notify_admins:
        recipients.extend(
            admin_id for admin_id in _organization_admin_ids(db) if admin_id != user_id
        )
    for recipient_id in recipients:
        db.add(
            InAppNotification(
                org_id=org_id,
                recipient_id=recipient_id,
                kind=NotificationKind.DEVICE_RECOVERY,
                subject_type="user",
                subject_id=user_id,
            )
        )


def notify_license_changed(db: Session, *, org_id: UUID, owner_id: UUID) -> None:
    db.add(
        InAppNotification(
            org_id=org_id,
            recipient_id=owner_id,
            kind=NotificationKind.LICENSE_CHANGED,
            subject_type="user",
            subject_id=owner_id,
        )
    )

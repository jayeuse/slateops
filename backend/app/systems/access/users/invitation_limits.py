"""Daily durable invitation email budgets for cloud organizations and the whole server."""

from datetime import UTC, datetime, timedelta
from math import ceil
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentityRateLimitBucket
from app.systems.access.identity.rate_limits import lock_bucket, rate_limit_fingerprint
from app.systems.manage.licensing.editions import CLOUD_TERMS, Level, Limit
from app.systems.manage.licensing.state import current_state

SERVER_DAILY_EMAIL_LIMIT = 1_000
_ORG_NAMESPACE = "invitation-email-org"
_SERVER_NAMESPACE = "invitation-email-server"


class InvitationEmailLimit(RuntimeError):
    """Raised when an organization or the whole server reached its daily invitation limit."""

    def __init__(self, message: str, *, retry_after: int) -> None:
        super().__init__(message)
        self.message = message
        self.retry_after = retry_after


def invitation_email_limit_error(error: InvitationEmailLimit) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail={"code": "invitation_email_limit", "message": error.message},
        headers={"Retry-After": str(error.retry_after)},
    )


def _utc_timestamp(value: datetime | None) -> datetime:
    timestamp = value or utc_now()
    return timestamp if timestamp.tzinfo is not None else timestamp.replace(tzinfo=UTC)


def _retry_after_midnight(timestamp: datetime) -> int:
    day = timestamp.date()
    next_day = datetime(day.year, day.month, day.day, tzinfo=UTC) + timedelta(days=1)
    return max(1, ceil((next_day - timestamp).total_seconds()))


def _lock_daily_bucket(db: Session, fingerprint: str) -> IdentityRateLimitBucket | None:
    bucket = lock_bucket(db, fingerprint)
    if bucket is not None:
        db.refresh(bucket, with_for_update=True)
    return bucket


def _organization_limit(db: Session) -> int:
    allowed = current_state(db).terms.limits.get(Limit.INVITATION_EMAILS)
    if allowed is not None:
        return allowed
    default = CLOUD_TERMS[Level.FREE].limits[Limit.INVITATION_EMAILS]
    return 10 if default is None else default


def _increment_bucket(
    db: Session,
    fingerprint: str,
    bucket: IdentityRateLimitBucket | None,
    day_start: datetime,
) -> None:
    if bucket is None:
        db.add(
            IdentityRateLimitBucket(
                fingerprint=fingerprint,
                attempt_count=1,
                window_started_at=day_start,
                blocked_until=None,
            )
        )
    else:
        bucket.attempt_count += 1


def consume_invitation_email(
    db: Session, org_id: UUID, *, now_value: datetime | None = None
) -> None:
    """Lock and consume one daily slot for the organization and the whole server.

    Runs inside the caller's transaction so a rolled-back conflict releases the slot.
    Leaves ``blocked_until`` empty so raising a plan limit works the same UTC day.
    """

    timestamp = _utc_timestamp(now_value)
    day = timestamp.date()
    day_start = datetime(day.year, day.month, day.day, tzinfo=UTC)
    day_key = day.isoformat()
    org_limit = _organization_limit(db)
    org_fp = rate_limit_fingerprint(_ORG_NAMESPACE, f"{org_id}:{day_key}", None)
    server_fp = rate_limit_fingerprint(_SERVER_NAMESPACE, day_key, None)

    locked = {fp: _lock_daily_bucket(db, fp) for fp in sorted((org_fp, server_fp))}
    org_bucket = locked[org_fp]
    server_bucket = locked[server_fp]
    retry_after = _retry_after_midnight(timestamp)

    if (org_bucket.attempt_count if org_bucket is not None else 0) >= org_limit:
        raise InvitationEmailLimit(
            f"This organization can send {org_limit:,} invitation emails a day. "
            "Try again tomorrow, or ask the owner of this organization for a higher plan.",
            retry_after=retry_after,
        )
    server_count = server_bucket.attempt_count if server_bucket is not None else 0
    if server_count >= SERVER_DAILY_EMAIL_LIMIT:
        raise InvitationEmailLimit(
            "The server has sent too many invitations today. Try again tomorrow.",
            retry_after=retry_after,
        )

    _increment_bucket(db, org_fp, org_bucket, day_start)
    _increment_bucket(db, server_fp, server_bucket, day_start)
    db.flush()

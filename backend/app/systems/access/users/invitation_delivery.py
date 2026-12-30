"""Cloud invitation queueing helpers and background email delivery."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import Engine, or_, select, tuple_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import worker_organization
from app.core.database.session import AuditSession
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
)
from app.core.observability import log_event
from app.systems.access.registration.completion import end_waiting_registration
from app.systems.access.registration.unfinished_accounts import (
    AddressInUse,
    CompletionRunning,
    clear_unfinished_accounts,
)
from app.systems.access.users import email_setup, invitation_provider
from app.systems.access.users.coordination import InvitationConflict, InvitationError
from app.systems.access.users.membership import refused_as_member
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.organizations import (
    active_organization_ids,
    organization_is_open,
)

BATCH_SIZE = 50
LEASE_DURATION = timedelta(minutes=5)
RETRY_DELAY = timedelta(minutes=1)
RETRY_WINDOW = timedelta(hours=1)
_MAX_USERNAME_ATTEMPTS = 5
_USERNAME_LENGTH = 100


def wake_account_emails() -> None:
    """Wake the cloud account-email worker without creating an import cycle."""

    from app.systems.access.registration.worker import wake_account_emails as _wake

    _wake()


def lookup_existing_for_invite(
    db: Session, payload: InvitationCreate, org_id: UUID, *, cloud: bool, send: object
) -> tuple[User | None, Membership | None]:
    """Find an existing account (email-only in cloud) and any membership in ``org_id``."""

    if cloud:
        existing = db.scalar(select(User).where(User.email == payload.email))
    else:
        existing = db.scalar(
            select(User)
            .where(or_(User.email == payload.email, User.username == payload.username))
            .order_by((User.email == payload.email).desc())
        )
    removed = (
        None
        if existing is None
        else db.scalar(
            select(Membership)
            .where(Membership.org_id == org_id, Membership.user_id == existing.id)
            .with_for_update()
        )
    )
    if cloud:
        if removed is not None and not removed.is_deleted:
            raise InvitationConflict("Email or username is already in use")
        return existing, removed
    if existing is not None and (
        existing.email != payload.email
        or existing.is_deleted
        or existing.status != "active"
        or existing.supabase_user_id is None
        or (removed is not None and not removed.is_deleted)
    ):
        raise InvitationConflict("Email or username is already in use")
    if existing is not None and (
        refused_as_member(db, existing.id)
        or db.scalar(
            select(Membership.id)
            .where(
                Membership.user_id == existing.id,
                Membership.status == UserStatus.PENDING.value,
                Membership.is_deleted.is_(False),
            )
            .limit(1)
        )
        is not None
    ):
        # One pending invitation per person; the message does not reveal the reason.
        raise InvitationConflict("This person cannot be invited right now")
    if existing is None and send is None:
        email_setup.require_email_configured()  # a new account gets an email (DEC-0041)
    return existing, removed


def keep_one_waiting_invitation(db: Session, user_id: UUID, org_id: UUID) -> None:
    """On premise a person has one waiting invitation, also when two are made at once.

    The weaker row lock does not wait for the foreign-key lock that each new membership
    already holds on the same account.
    """

    db.scalar(select(User.id).where(User.id == user_id).with_for_update(key_share=True))
    other = db.scalar(
        select(Membership.id)
        .where(
            Membership.user_id == user_id,
            Membership.org_id != org_id,
            Membership.status == UserStatus.PENDING.value,
            Membership.is_deleted.is_(False),
        )
        .limit(1)
    )
    if other is not None:
        raise InvitationConflict("This person cannot be invited right now")


def _available_username(db: Session, desired: str, *, attempt: int = 0) -> str:
    if attempt == 0 and db.scalar(select(User.id).where(User.username == desired)) is None:
        return desired
    start = 2 + attempt
    for number in range(start, 102):
        suffix = f"-{number}"
        candidate = f"{desired[: _USERNAME_LENGTH - len(suffix)]}{suffix}"
        if db.scalar(select(User.id).where(User.username == candidate)) is None:
            return candidate
    suffix = f"-{uuid4().hex[:8]}"
    return f"{desired[: _USERNAME_LENGTH - len(suffix)]}{suffix}"


def create_cloud_user(db: Session, payload: InvitationCreate) -> User:
    """Create a pending cloud user with a random UUID4 id and a non-conflicting username."""

    for attempt in range(_MAX_USERNAME_ATTEMPTS):
        user = User(
            id=uuid4(),
            email=payload.email,
            username=_available_username(db, payload.username, attempt=attempt),
            display_name=payload.display_name,
            job_title=payload.job_title,
            status=UserStatus.PENDING.value,
        )
        try:
            with db.begin_nested():
                db.add(user)
                db.flush()
            return user
        except IntegrityError as error:
            constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
            if constraint != "uq_users_username" or attempt == _MAX_USERNAME_ATTEMPTS - 1:
                raise
    raise InvitationError("Unable to reserve username")


def queue_invitation_email(
    db: Session,
    *,
    profile: User,
    membership: Membership,
    actor_id: UUID,
    org_id: UUID,
    operation_id: UUID,
    event_type: str,
) -> None:
    """Queue a cloud invitation email for the background worker and append its audit event."""

    now = utc_now()
    membership.provider_invitation_operation_id = operation_id
    membership.invitation_sent_at = now
    membership.invitation_email_due_at = now
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type=event_type,
            outcome=SecurityEventOutcome.SUCCESS,
            source="users.service",
            operation_id=operation_id,
            actor_id=actor_id,
            subject_id=profile.id,
        ),
        org_id=org_id,
    )


@dataclass(frozen=True)
class _DeliveryClaim:
    membership_id: UUID
    user_id: UUID
    operation_id: UUID
    email: str
    lease_until: datetime
    send: bool = True


def _lock_pair(
    db: Session, org_id: UUID, membership_id: UUID
) -> tuple[User | None, Membership | None]:
    user_id = db.scalar(
        select(Membership.user_id).where(
            Membership.id == membership_id, Membership.org_id == org_id
        )
    )
    if user_id is None:
        return None, None
    profile = db.scalar(
        select(User)
        .where(User.id == user_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    )
    membership = db.scalar(
        select(Membership)
        .where(Membership.id == membership_id, Membership.org_id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    return profile, membership


def _superseded_by_newer(db: Session, user_id: UUID, membership: Membership) -> bool:
    """A newer waiting invitation of the person has, or gets, the one link that works."""

    if membership.invitation_sent_at is None:
        return False
    newer = db.scalar(
        select(Membership.id)
        .join(WorkspaceProfile, WorkspaceProfile.id == Membership.org_id)
        .where(
            Membership.user_id == user_id,
            Membership.id != membership.id,
            Membership.status == UserStatus.PENDING.value,
            Membership.is_deleted.is_(False),
            Membership.invitation_accepted_at.is_(None),
            Membership.invitation_sent_at.is_not(None),
            WorkspaceProfile.is_deleted.is_(False),
            WorkspaceProfile.paused_at.is_(None),
            tuple_(Membership.invitation_sent_at, Membership.id)
            > tuple_(membership.invitation_sent_at, membership.id),
        )
        .limit(1)
    )
    return newer is not None


def _claim_next_delivery(
    db_factory: Callable[[], AuditSession], org_id: UUID, seen: set[UUID]
) -> _DeliveryClaim | int | None:
    with db_factory() as db:
        if not organization_is_open(db, org_id):
            db.rollback()
            return None
        now = utc_now()
        filters = [
            Membership.org_id == org_id,
            Membership.invitation_email_due_at.is_not(None),
            Membership.invitation_email_due_at <= now,
        ]
        if seen:
            filters.append(Membership.id.not_in(seen))
        row = db.execute(
            select(Membership, User)
            .join(User, (User.id == Membership.user_id) & (Membership.org_id == org_id))
            .where(*filters)
            .order_by(Membership.invitation_email_due_at, Membership.id)
            .limit(1)
            .execution_options(populate_existing=True)
            .with_for_update(of=Membership, skip_locked=True)
        ).first()
        if row is None:
            db.rollback()
            return None
        membership, profile = row
        seen.add(membership.id)
        if (
            membership.is_deleted
            or membership.status != UserStatus.PENDING.value
            or membership.invitation_accepted_at is not None
            or membership.invitation_sent_at is None
            or membership.provider_invitation_operation_id is None
            or membership.invitation_sent_at + RETRY_WINDOW <= now
            or _superseded_by_newer(db, membership.user_id, membership)
        ):
            membership.invitation_email_due_at = None
            db.commit()
            return 1
        lease_until = now + LEASE_DURATION
        membership.invitation_email_due_at = lease_until
        send = not (
            profile.is_deleted
            or profile.status != UserStatus.PENDING.value
            or refused_as_member(db, profile.id)
        )
        claim = _DeliveryClaim(
            membership_id=membership.id,
            user_id=profile.id,
            operation_id=membership.provider_invitation_operation_id,
            email=profile.email,
            lease_until=lease_until,
            send=send,
        )
        db.commit()
        return claim


def _owns_claim(membership: Membership | None, claim: _DeliveryClaim) -> bool:
    return (
        membership is not None
        and membership.provider_invitation_operation_id == claim.operation_id
        and membership.invitation_email_due_at == claim.lease_until
    )


def _lock_claimed(db: Session, org_id: UUID, claim: _DeliveryClaim) -> Membership | None:
    """Lock the claimed invitation, or return None when a newer action replaced the claim."""

    membership = db.scalar(
        select(Membership)
        .where(Membership.id == claim.membership_id, Membership.org_id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    return membership if _owns_claim(membership, claim) else None


def _defer_or_stop(
    db_factory: Callable[[], AuditSession], org_id: UUID, claim: _DeliveryClaim
) -> None:
    with db_factory() as db:
        membership = _lock_claimed(db, org_id, claim)
        if membership is None:
            db.rollback()
            return
        now = utc_now()
        if (
            membership.invitation_sent_at is None
            or membership.invitation_sent_at + RETRY_WINDOW <= now
        ):
            membership.invitation_email_due_at = None
        else:
            membership.invitation_email_due_at = now + RETRY_DELAY
        db.commit()


def _clear_claim(
    db_factory: Callable[[], AuditSession], org_id: UUID, claim: _DeliveryClaim
) -> None:
    with db_factory() as db:
        membership = _lock_claimed(db, org_id, claim)
        if membership is None:
            db.rollback()
            return
        membership.invitation_email_due_at = None
        db.commit()


def _delete_orphan(provider: SupabaseAuthClient, provider_user_id: UUID) -> None:
    try:
        provider.admin_delete_user(provider_user_id)
    except (SupabaseAuthUnavailable, InvalidProviderCredentials):
        log_event(
            "operational_attention",
            reason_code="invitation_orphan_cleanup_failed",
            upstream="supabase-auth",
        )


def _deliver_one(
    db_factory: Callable[[], AuditSession],
    provider: SupabaseAuthClient,
    org_id: UUID,
    claimed: _DeliveryClaim,
) -> int:
    try:
        with db_factory() as db:
            # The registration row comes first, as in a completion, which then locks the account.
            end_waiting_registration(db, claimed.email)
            invited = _lock_claimed(db, org_id, claimed)
            if (
                invited is None
                or invited.is_deleted
                or invited.status != UserStatus.PENDING.value
                or invited.invitation_accepted_at is not None
            ):
                db.rollback()
                return 1
            db.commit()
        if not claimed.send:
            _clear_claim(db_factory, org_id, claimed)
            return 1
        clear_unfinished_accounts(db_factory, provider, claimed.email)
        provider_user = provider.admin_create_invitation_user(
            claimed.email, claimed.user_id, claimed.operation_id
        )
        sent = invitation_provider.send_invitation_email(provider, claimed.email)
        if sent.id != provider_user.id:
            raise InvitationError("Provider invitation does not match")
    except (
        AddressInUse,
        CompletionRunning,
        InvitationError,
        InvalidProviderCredentials,
        SupabaseAuthUnavailable,
        SQLAlchemyError,
    ):
        # An address in use has an active account at the next try, which ends the delivery.
        _defer_or_stop(db_factory, org_id, claimed)
        return 1

    with db_factory() as db:
        profile, membership = _lock_pair(db, org_id, claimed.membership_id)
        if not organization_is_open(db, org_id):
            db.rollback()
            _delete_orphan(provider, provider_user.id)
            return 0
        if not _owns_claim(membership, claimed):
            db.rollback()
            _delete_orphan(provider, provider_user.id)
            return 1
        assert membership is not None
        still_current = (
            profile is not None
            and not profile.is_deleted
            and profile.status == UserStatus.PENDING.value
            and not refused_as_member(db, profile.id)
            and not membership.is_deleted
            and membership.status == UserStatus.PENDING.value
            and membership.invitation_accepted_at is None
            and membership.invitation_sent_at is not None
        )
        if still_current:
            assert profile is not None
            profile.supabase_user_id = provider_user.id
            membership.invitation_email_due_at = None
            db.commit()
            return 1
        membership.invitation_email_due_at = None
        db.commit()
    _delete_orphan(provider, provider_user.id)
    return 1


def _process_organization(
    db_factory: Callable[[], AuditSession],
    provider: SupabaseAuthClient,
    org_id: UUID,
    stopping: Callable[[], bool],
) -> int:
    processed = 0
    seen: set[UUID] = set()
    for _ in range(BATCH_SIZE):
        if stopping():
            break
        claimed = _claim_next_delivery(db_factory, org_id, seen)
        if claimed is None:
            break
        if isinstance(claimed, _DeliveryClaim):
            processed += _deliver_one(db_factory, provider, org_id, claimed)
        else:
            processed += claimed
    return processed


def send_due_invitation_emails(
    db_factory: Callable[[], AuditSession],
    provider: SupabaseAuthClient,
    stopping: Callable[[], bool],
) -> int:
    """Deliver due invitation emails across open organizations without holding locks on I/O."""

    with db_factory() as db:
        bind = db.get_bind()
    engine = bind if isinstance(bind, Engine) else bind.engine
    processed = 0
    for org_id in active_organization_ids(engine):
        if stopping():
            break
        with worker_organization(org_id):
            processed += _process_organization(db_factory, provider, org_id, stopping)
    return processed

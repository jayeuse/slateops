"""Invite link codes, rate limits, status rules, locking helpers and admin link routes."""

import re
import secrets
from collections.abc import Collection
from datetime import datetime, timedelta
from hmac import digest as hmac_digest
from typing import cast
from uuid import UUID

from fastapi import HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import (
    CurrentIdentity,
    lock_administrator_changes,
    require_fresh_exact_admin,
)
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.identity.rate_limits import (
    BudgetPolicy,
    consume_budgets,
    source_network,
)
from app.systems.access.invite_links.models import (
    JoinRequestStatus,
    OrganizationInviteLink,
    OrganizationJoinRequest,
)
from app.systems.access.invite_links.schemas import (
    InviteLinkCreateRequest,
    InviteLinkCreateResponse,
    InviteLinkItem,
    InviteLinkListResponse,
    InviteLinkMaker,
    InviteLinkRole,
    InviteLinkStatus,
)
from app.systems.access.policy.checks import require_live_session
from app.systems.access.users.coordination import commit
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import (
    bound_organization,
    never_installation_account,
    organization_membership,
    organization_paused,
    refused_as_member,
)
from app.systems.access.users.models import Membership, User, UserRole
from app.systems.comms.realtime.grants import lock_projection
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import WorkspaceProfile

MAX_WORKING_LINKS = 50
MAX_LINKS_LIST = 100
MAX_GUEST_DAYS = 365
_MIN_CODE_LENGTH = 32
_MAX_CODE_LENGTH = 128
_CODE_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
# One office shares one address: 100 people (a full link) read, sign in and join.
JOIN_SOURCE_POLICY = BudgetPolicy("join-source", 300, timedelta(minutes=10))
# A signed-in person has an own limit, so others at the same address cannot use it up.
JOIN_ACCOUNT_POLICY = BudgetPolicy("join-account", 60, timedelta(minutes=10))


def no_store_error(
    status_code: int, code: str, message: str, *, retry_after: int | None = None
) -> HTTPException:
    headers = {"Cache-Control": "no-store"}
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    return HTTPException(
        status_code=status_code,
        detail={"code": code, "message": message},
        headers=headers,
    )


def invite_link_invalid() -> HTTPException:
    return no_store_error(
        status.HTTP_404_NOT_FOUND,
        "invite_link_invalid",
        "This link does not work. Ask for a new one.",
    )


def generate_code() -> str:
    return secrets.token_urlsafe(32)


def normalize_code(raw: str) -> str:
    cleaned = raw.strip()
    if (
        not (_MIN_CODE_LENGTH <= len(cleaned) <= _MAX_CODE_LENGTH)
        or _CODE_PATTERN.fullmatch(cleaned) is None
    ):
        raise ValueError("Invalid invite link code")
    return cleaned


def hash_code(raw: str) -> str:
    normalized = normalize_code(raw)
    secret = get_settings().security_event_server_key.get_secret_value().encode("utf-8")
    content = b"slateops:invite-link:v1:" + normalized.encode("ascii")
    return hmac_digest(secret, content, "sha256").hex()


def invite_link_url(code: str) -> str:
    return f"{get_settings().public_origin}/join#{code}"


def join_limited(retry_after: int) -> HTTPException:
    return no_store_error(
        status.HTTP_429_TOO_MANY_REQUESTS,
        "join_limited",
        "Too many tries. Wait, then try again.",
        retry_after=retry_after,
    )


def enforce_join_rate_limit(
    db: Session, *, source: str | None, now: datetime, enforce: bool, account: UUID | None = None
) -> None:
    """Commit one try against the budget of the account, or of the address when signed out."""

    item = (JOIN_SOURCE_POLICY, source_network(source))
    if account is not None:
        item = (JOIN_ACCOUNT_POLICY, str(account))
    retry_after = consume_budgets(db, (item,), now_value=now, enforce=enforce)
    db.commit()
    if retry_after is not None:
        raise join_limited(retry_after)


def link_status(
    row: OrganizationInviteLink, *, uses: int, maker_is_admin: bool, now: datetime
) -> InviteLinkStatus:
    if row.turned_off_at is not None or not maker_is_admin:
        return "off"
    if row.ends_at <= now:
        return "ended"
    if row.role == UserRole.GUEST.value and (
        row.guest_access_ends_at is None or row.guest_access_ends_at <= now
    ):
        return "ended"
    if uses >= row.max_uses:
        return "full"
    return "active"


def link_is_working(
    row: OrganizationInviteLink,
    *,
    uses: int,
    maker_is_admin: bool,
    org_open: bool,
    now: datetime,
) -> bool:
    return (
        org_open
        and link_status(row, uses=uses, maker_is_admin=maker_is_admin, now=now) == "active"
    )


def lock_users(db: Session, user_ids: Collection[UUID | None]) -> dict[UUID, User]:
    ids = sorted({user_id for user_id in user_ids if user_id is not None})
    if not ids:
        return {}
    rows = db.scalars(
        select(User)
        .where(User.id.in_(ids))
        .order_by(User.id)
        .execution_options(populate_existing=True)
        .with_for_update(of=User)
    ).all()
    return {row.id: row for row in rows}


def lock_organization(db: Session, org_id: UUID, *, require_open: bool = True) -> WorkspaceProfile:
    org = db.scalar(
        select(WorkspaceProfile)
        .where(WorkspaceProfile.id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=WorkspaceProfile)
    )
    if org is None or org.is_deleted:
        db.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Organization not found",
            headers={"Cache-Control": "no-store"},
        )
    if require_open and org.paused_at is not None:
        db.rollback()
        raise organization_paused()
    return org


def require_admin_actor(
    db: Session, users: dict[UUID, User], actor_id: UUID, org_id: UUID, session_id: UUID
) -> User:
    actor = users.get(actor_id)
    if actor is None or not is_active_account(db, actor) or refused_as_member(db, actor_id):
        db.rollback()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store"},
        )
    require_live_session(db, actor_id=actor_id, session_id=session_id)
    membership = organization_membership(db, actor_id, fresh=True)
    if (
        membership is None
        or membership.org_id != org_id
        or not is_active_membership(actor, membership)
        or membership.role != UserRole.ADMIN.value
    ):
        db.rollback()
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Forbidden",
            headers={"Cache-Control": "no-store"},
        )
    return actor


def record_invite_event(
    db: Session,
    event_type: str,
    *,
    org_id: UUID,
    actor_id: UUID,
    subject_id: UUID,
    metadata: dict[str, object],
) -> None:
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type=event_type,
            outcome=SecurityEventOutcome.SUCCESS,
            source="invite_links",
            operation_id=uuid7(),
            actor_id=actor_id,
            subject_id=subject_id,
            metadata=metadata,
        ),
        org_id=org_id,
    )


def link_request_uses(
    db: Session, org_id: UUID, link_ids: Collection[UUID]
) -> dict[UUID, int]:
    ids = list(set(link_ids))
    if not ids:
        return {}
    rows = db.execute(
        select(OrganizationJoinRequest.link_id, func.count(OrganizationJoinRequest.id))
        .where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.link_id.in_(ids),
            OrganizationJoinRequest.status.in_(
                (JoinRequestStatus.WAITING.value, JoinRequestStatus.APPROVED.value)
            ),
            OrganizationJoinRequest.is_deleted.is_(False),
        )
        .group_by(OrganizationJoinRequest.link_id)
    ).all()
    counts: dict[UUID, int] = {}
    for link_id, total in rows:
        counts[link_id] = int(total)
    return counts


def count_link_uses(db: Session, org_id: UUID, link: OrganizationInviteLink) -> int:
    request_uses = link_request_uses(db, org_id, (link.id,)).get(link.id, 0)
    return link.direct_join_count + request_uses


def active_admin_map(
    db: Session, org_id: UUID, user_ids: Collection[UUID], *, now: datetime
) -> tuple[dict[UUID, User], set[UUID]]:
    ids = list(set(user_ids))
    if not ids:
        return {}, set()
    # A caller reads this again under its locks, so rows of the session never answer.
    fresh = {"populate_existing": True}
    user_rows = db.scalars(select(User).where(User.id.in_(ids)).execution_options(**fresh)).all()
    users: dict[UUID, User] = {row.id: row for row in user_rows}
    membership_rows = db.scalars(
        select(Membership).where(
            Membership.org_id == org_id,
            Membership.user_id.in_(ids),
            Membership.is_deleted.is_(False),
            never_installation_account(),
        ).execution_options(**fresh)
    ).all()
    admin_ids: set[UUID] = set()
    for membership in membership_rows:
        user = users.get(membership.user_id)
        if (
            user is not None
            and is_active_account(db, user, now=now)
            and is_active_membership(user, membership, now=now)
            and membership.role == UserRole.ADMIN.value
        ):
            admin_ids.add(user.id)
    return users, admin_ids


def _serialize_link(
    row: OrganizationInviteLink,
    *,
    uses: int,
    maker: User | None,
    maker_is_admin: bool,
    now: datetime,
) -> InviteLinkItem:
    maker_name = (
        user_display_name(maker.display_name, maker.username) if maker is not None else ""
    )
    return InviteLinkItem(
        id=row.id,
        note=row.note,
        role=cast(InviteLinkRole, row.role),
        approval=row.approval,
        ends_at=row.ends_at,
        max_uses=row.max_uses,
        uses=uses,
        guest_access_ends_at=row.guest_access_ends_at,
        maker=InviteLinkMaker(id=row.maker_user_id, name=maker_name),
        status=link_status(row, uses=uses, maker_is_admin=maker_is_admin, now=now),
        created_at=row.created_at,
    )


def list_invite_links(db: Session, identity: CurrentIdentity) -> InviteLinkListResponse:
    org_id = bound_organization(db)
    require_fresh_exact_admin(db, identity.user.id)
    now = utc_now()
    rows = list(
        db.scalars(
            select(OrganizationInviteLink)
            .where(
                OrganizationInviteLink.org_id == org_id,
                OrganizationInviteLink.is_deleted.is_(False),
            )
            .order_by(OrganizationInviteLink.created_at.desc(), OrganizationInviteLink.id.desc())
            .limit(MAX_LINKS_LIST)
        )
    )
    request_uses = link_request_uses(db, org_id, [row.id for row in rows])
    makers, admin_ids = active_admin_map(
        db, org_id, [row.maker_user_id for row in rows], now=now
    )
    items = [
        _serialize_link(
            row,
            uses=row.direct_join_count + request_uses.get(row.id, 0),
            maker=makers.get(row.maker_user_id),
            maker_is_admin=row.maker_user_id in admin_ids,
            now=now,
        )
        for row in rows
    ]
    return InviteLinkListResponse(items=items)


def create_invite_link(
    db: Session, identity: CurrentIdentity, payload: InviteLinkCreateRequest
) -> InviteLinkCreateResponse:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=False)
    users = lock_users(db, (actor_id,))
    org = lock_organization(db, org_id)
    actor = require_admin_actor(db, users, actor_id, org.id, identity.session_id)
    now = utc_now()
    if payload.role == "guest":
        end_at = payload.guest_access_ends_at
        if end_at is None or end_at <= now or end_at > now + timedelta(days=MAX_GUEST_DAYS):
            db.rollback()
            raise no_store_error(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "invalid_guest_end",
                "Guest access must end in the future, within 365 days.",
            )
    candidates = list(
        db.scalars(
            select(OrganizationInviteLink).where(
                OrganizationInviteLink.org_id == org.id,
                OrganizationInviteLink.is_deleted.is_(False),
                OrganizationInviteLink.turned_off_at.is_(None),
                OrganizationInviteLink.ends_at > now,
            )
        )
    )
    request_uses = link_request_uses(db, org.id, [row.id for row in candidates])
    _, admin_ids = active_admin_map(
        db, org.id, [row.maker_user_id for row in candidates], now=now
    )
    working = sum(
        1
        for row in candidates
        if link_is_working(
            row,
            uses=row.direct_join_count + request_uses.get(row.id, 0),
            maker_is_admin=row.maker_user_id in admin_ids,
            org_open=True,
            now=now,
        )
    )
    if working >= MAX_WORKING_LINKS:
        db.rollback()
        raise no_store_error(
            status.HTTP_409_CONFLICT,
            "invite_links_full",
            "Turn off a link first. An organization has at most 50 links that work.",
        )
    code = generate_code()
    row = OrganizationInviteLink(
        org_id=org.id,
        code_hash=hash_code(code),
        note=payload.note,
        role=payload.role,
        approval=payload.approval,
        ends_at=now + timedelta(days=payload.days),
        max_uses=payload.max_uses,
        direct_join_count=0,
        guest_access_ends_at=payload.guest_access_ends_at if payload.role == "guest" else None,
        maker_user_id=actor_id,
        performed_by=actor_id,
    )
    db.add(row)
    db.flush()
    record_invite_event(
        db,
        "access.invite_link_created",
        org_id=org.id,
        actor_id=actor_id,
        subject_id=row.id,
        metadata={
            "link_id": str(row.id),
            "role": row.role,
            "days": payload.days,
            "max_uses": row.max_uses,
        },
    )
    item = _serialize_link(row, uses=0, maker=actor, maker_is_admin=True, now=now)
    commit(db, "Unable to create invite link")
    return InviteLinkCreateResponse(url=invite_link_url(code), item=item)


def turn_off_invite_link(db: Session, identity: CurrentIdentity, link_id: UUID) -> Response:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=False)
    users = lock_users(db, (actor_id,))
    org = lock_organization(db, org_id, require_open=False)
    require_admin_actor(db, users, actor_id, org.id, identity.session_id)
    row = db.scalar(
        select(OrganizationInviteLink)
        .where(
            OrganizationInviteLink.org_id == org.id,
            OrganizationInviteLink.id == link_id,
            OrganizationInviteLink.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationInviteLink)
    )
    if row is None:
        db.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Invite link not found",
            headers={"Cache-Control": "no-store"},
        )
    if row.turned_off_at is None:
        row.turned_off_at = utc_now()
        row.performed_by = actor_id
        record_invite_event(
            db,
            "access.invite_link_ended",
            org_id=org.id,
            actor_id=actor_id,
            subject_id=row.id,
            metadata={"link_id": str(row.id), "role": row.role},
        )
        commit(db, "Unable to turn off invite link")
    else:
        db.rollback()
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})

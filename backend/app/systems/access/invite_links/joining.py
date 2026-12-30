"""Person-facing invite link preview, join and own join-request operations."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import cast
from uuid import UUID

from fastapi import HTTPException, Response, status
from sqlalchemy import TableValuedAlias, Uuid, column, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, lock_administrator_changes
from app.core.base_model import utc_now
from app.core.database.organization_scope import scope_session
from app.systems.access.identity.rate_limits import BudgetPolicy, consume_budgets
from app.systems.access.invite_links.links import (
    active_admin_map,
    count_link_uses,
    enforce_join_rate_limit,
    hash_code,
    invite_link_invalid,
    join_limited,
    link_is_working,
    lock_users,
    record_invite_event,
)
from app.systems.access.invite_links.models import (
    JoinRequestReason,
    JoinRequestStatus,
    OrganizationInviteLink,
    OrganizationJoinRequest,
)
from app.systems.access.invite_links.requests import activate_link_membership, require_join_room
from app.systems.access.invite_links.schemas import (
    InviteLinkRole,
    JoinOrganizationSummary,
    JoinPreviewResponse,
    JoinPreviewState,
    JoinResponse,
    MyJoinRequestItem,
    MyJoinRequestListResponse,
    MyJoinRequestStatus,
)
from app.systems.access.policy.checks import require_live_session
from app.systems.access.users.coordination import commit, lock_membership_groups
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import refused_as_member
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.comms.realtime.grants import lock_projection
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.notification_creation import notify_join_request

DECLINED_VISIBLE_DAYS = 14
# A withdrawn request frees the link, but each request stays stored and sends notices.
JOIN_REQUEST_POLICY = BudgetPolicy("join-request", 5, timedelta(hours=24))


@dataclass(frozen=True, slots=True)
class JoinDecision:
    state: JoinPreviewState
    reason: str | None


def resolve_link_organization(db: Session, code_hash: str) -> UUID | None:
    value = db.scalar(select(func.public.organization_invite_link_org(code_hash, type_=Uuid())))
    return value if isinstance(value, UUID) else None


def _own_request_organizations(user_id: UUID) -> TableValuedAlias:
    """The shown requests of one person, in every organization."""

    return func.public.my_join_request_orgs(user_id).table_valued(
        column("org_id", Uuid()), column("id", Uuid()), name="own_requests"
    )


def _live_invitation(membership: Membership, *, invitation_expiry_days: int, now: datetime) -> bool:
    return bool(
        not membership.is_deleted
        and membership.status == UserStatus.PENDING.value
        and membership.invitation_accepted_at is None
        and membership.invitation_sent_at is not None
        and membership.invitation_sent_at + timedelta(days=invitation_expiry_days) > now
        and (membership.expires_at is None or membership.expires_at > now)
    )


def classify_join(
    *,
    actor: User,
    membership: Membership | None,
    has_waiting_request: bool,
    link_role: str,
    link_approval: bool,
    invitation_expiry_days: int,
    now: datetime,
) -> JoinDecision:
    """Apply L8 join rules for an authenticated person against a working invite link."""

    if has_waiting_request:
        return JoinDecision("waiting", None)
    if membership is not None and not membership.is_deleted:
        if is_active_membership(actor, membership, now=now):
            if membership.role == UserRole.GUEST.value and link_role == UserRole.MEMBER.value:
                return JoinDecision("open", JoinRequestReason.GUEST.value)
            return JoinDecision("member", None)
        if _live_invitation(membership, invitation_expiry_days=invitation_expiry_days, now=now):
            return JoinDecision("invited", None)
        if membership.status == UserStatus.DISABLED.value:
            return JoinDecision("open", JoinRequestReason.PAUSED.value)
        if membership.role == UserRole.GUEST.value and link_role == UserRole.MEMBER.value:
            return JoinDecision("open", JoinRequestReason.GUEST.value)
        if membership.expires_at is not None and membership.expires_at <= now and (
            membership.status == UserStatus.ACTIVE.value
        ):
            return JoinDecision("open", JoinRequestReason.PAUSED.value)
        # A cancelled or expired invitation: an administrator decides again.
        return JoinDecision("open", JoinRequestReason.APPROVAL.value)
    if membership is not None and membership.is_deleted:
        return JoinDecision("open", JoinRequestReason.REMOVED.value)
    return JoinDecision("open", JoinRequestReason.APPROVAL.value if link_approval else None)


def _request_not_found() -> HTTPException:
    return HTTPException(
        status.HTTP_404_NOT_FOUND,
        detail="Join request not found",
        headers={"Cache-Control": "no-store"},
    )


def _load_working_link(
    db: Session, org_id: UUID, digest: str, *, now: datetime, for_update: bool
) -> tuple[WorkspaceProfile, OrganizationInviteLink]:
    statement_org = select(WorkspaceProfile).where(WorkspaceProfile.id == org_id).execution_options(
        populate_existing=True
    )
    if for_update:
        statement_org = statement_org.with_for_update(of=WorkspaceProfile)
    org = db.scalar(statement_org)
    if org is None or org.is_deleted or org.paused_at is not None:
        db.rollback()
        raise invite_link_invalid()
    statement_link = (
        select(OrganizationInviteLink)
        .where(
            OrganizationInviteLink.org_id == org.id,
            OrganizationInviteLink.code_hash == digest,
            OrganizationInviteLink.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
    )
    if for_update:
        statement_link = statement_link.with_for_update(of=OrganizationInviteLink)
    link = db.scalar(statement_link)
    if link is None:
        db.rollback()
        raise invite_link_invalid()
    uses = count_link_uses(db, org.id, link)
    _, admin_ids = active_admin_map(db, org.id, (link.maker_user_id,), now=now)
    if not link_is_working(
        link, uses=uses, maker_is_admin=link.maker_user_id in admin_ids, org_open=True, now=now
    ):
        db.rollback()
        raise invite_link_invalid()
    return org, link


def preview_invite_link(
    db: Session,
    *,
    raw_code: str,
    identity: CurrentIdentity | None,
    source: str | None,
    enforce_rate_limit: bool,
) -> JoinPreviewResponse:
    now = utc_now()
    enforce_join_rate_limit(
        db,
        source=source,
        now=now,
        enforce=enforce_rate_limit,
        account=None if identity is None else identity.user.id,
    )
    try:
        digest = hash_code(raw_code)
    except ValueError as error:
        raise invite_link_invalid() from error
    org_id = resolve_link_organization(db, digest)
    if org_id is None:
        db.rollback()
        raise invite_link_invalid()
    scope_session(db, org_id)
    try:
        org, link = _load_working_link(db, org_id, digest, now=now, for_update=False)
        state: JoinPreviewState = "open"
        approval = link.approval
        if identity is not None and not refused_as_member(db, identity.user.id):
            membership = db.scalar(
                select(Membership)
                .where(Membership.org_id == org.id, Membership.user_id == identity.user.id)
                .execution_options(populate_existing=True)
            )
            waiting = db.scalar(
                select(OrganizationJoinRequest.id)
                .where(
                    OrganizationJoinRequest.org_id == org.id,
                    OrganizationJoinRequest.user_id == identity.user.id,
                    OrganizationJoinRequest.status == JoinRequestStatus.WAITING.value,
                    OrganizationJoinRequest.is_deleted.is_(False),
                )
                .limit(1)
            )
            decision = classify_join(
                actor=identity.user,
                membership=membership,
                has_waiting_request=waiting is not None,
                link_role=link.role,
                link_approval=link.approval,
                invitation_expiry_days=org.invitation_expiry_days,
                now=now,
            )
            state = decision.state
            approval = decision.reason is not None or link.approval
        return JoinPreviewResponse(
            organization=JoinOrganizationSummary(name=org.display_name),
            role=cast(InviteLinkRole, link.role),
            approval=approval,
            state=state,
        )
    finally:
        db.rollback()
        scope_session(db, None)


def join_by_link(
    db: Session,
    *,
    identity: CurrentIdentity,
    raw_code: str,
    source: str | None,
    enforce_rate_limit: bool,
) -> JoinResponse:
    now = utc_now()
    actor_id = identity.user.id
    enforce_join_rate_limit(
        db, source=source, now=now, enforce=enforce_rate_limit, account=actor_id
    )
    if refused_as_member(db, actor_id):
        db.rollback()
        raise invite_link_invalid()
    try:
        digest = hash_code(raw_code)
    except ValueError as error:
        raise invite_link_invalid() from error
    org_id = resolve_link_organization(db, digest)
    if org_id is None:
        db.rollback()
        raise invite_link_invalid()
    scope_session(db, org_id)
    # A link that does not work ends here, before any lock of the organization.
    _, hint = _load_working_link(db, org_id, digest, now=now, for_update=False)
    hint_maker_id = hint.maker_user_id
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True, org_id=org_id)
    membership_groups = lock_membership_groups(db, actor_id)
    users = lock_users(db, (actor_id, hint_maker_id))
    actor = users.get(actor_id)
    if actor is None or not is_active_account(db, actor, now=now):
        db.rollback()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store"},
        )
    if refused_as_member(db, actor_id):
        db.rollback()
        raise invite_link_invalid()
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    org, link = _load_working_link(db, org_id, digest, now=now, for_update=True)
    membership = db.scalar(
        select(Membership)
        .where(Membership.org_id == org.id, Membership.user_id == actor_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    waiting = db.scalar(
        select(OrganizationJoinRequest)
        .where(
            OrganizationJoinRequest.org_id == org.id,
            OrganizationJoinRequest.user_id == actor_id,
            OrganizationJoinRequest.status == JoinRequestStatus.WAITING.value,
            OrganizationJoinRequest.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationJoinRequest)
    )
    decision = classify_join(
        actor=actor,
        membership=membership,
        has_waiting_request=waiting is not None,
        link_role=link.role,
        link_approval=link.approval,
        invitation_expiry_days=org.invitation_expiry_days,
        now=now,
    )
    if decision.state == "member":
        db.rollback()
        return JoinResponse(result="member", organization_id=org_id)
    if decision.state == "waiting":
        db.rollback()
        return JoinResponse(result="waiting", organization_id=None)
    if decision.state == "invited":
        db.rollback()
        return JoinResponse(result="invited", organization_id=None)
    if decision.reason is not None:
        retry_after = consume_budgets(
            db, ((JOIN_REQUEST_POLICY, f"{org.id}:{actor_id}"),), now_value=now, cleanup=False
        )
        if retry_after is not None:
            db.rollback()
            raise join_limited(retry_after)
        request_row = OrganizationJoinRequest(
            org_id=org.id,
            link_id=link.id,
            user_id=actor_id,
            role=link.role,
            guest_access_ends_at=link.guest_access_ends_at if link.role == "guest" else None,
            sponsor_user_id=link.maker_user_id if link.role == "guest" else None,
            note=link.note,
            reason=decision.reason,
            status=JoinRequestStatus.WAITING.value,
            performed_by=actor_id,
        )
        try:
            db.add(request_row)
            db.flush()
            notify_join_request(db, org_id=org.id, request_id=request_row.id)
            record_invite_event(
                db,
                "access.join_requested",
                org_id=org.id,
                actor_id=actor_id,
                subject_id=request_row.id,
                metadata={"request_id": str(request_row.id), "link_id": str(link.id),
                          "role": link.role},
            )
            db.commit()
        except IntegrityError:
            db.rollback()
            return JoinResponse(result="waiting", organization_id=None)
        return JoinResponse(result="waiting", organization_id=None)
    require_join_room(db, role=link.role, existing=membership, now=now, for_approval=False)
    activate_link_membership(
        db,
        org_id=org.id,
        target=actor,
        existing=membership,
        membership_groups=membership_groups,
        role=link.role,
        sponsor_user_id=link.maker_user_id if link.role == "guest" else None,
        guest_access_ends_at=link.guest_access_ends_at if link.role == "guest" else None,
        actor_id=actor_id,
        now=now,
        notify_admins_joined=True,
    )
    link.direct_join_count += 1
    link.performed_by = actor_id
    record_invite_event(
        db,
        "access.joined_by_link",
        org_id=org.id,
        actor_id=actor_id,
        subject_id=actor_id,
        metadata={"link_id": str(link.id), "role": link.role},
    )
    commit(db, "Unable to join organization")
    return JoinResponse(result="joined", organization_id=org_id)


def list_my_join_requests(db: Session, identity: CurrentIdentity) -> MyJoinRequestListResponse:
    now = utc_now()
    cutoff = now - timedelta(days=DECLINED_VISIBLE_DAYS)
    user_id = identity.user.id
    org_ids = sorted(set(db.scalars(select(_own_request_organizations(user_id).c.org_id))))
    found: list[MyJoinRequestItem] = []
    try:
        for org_id in org_ids:
            scope_session(db, org_id)
            entries = db.execute(
                select(OrganizationJoinRequest, WorkspaceProfile.display_name)
                .join(WorkspaceProfile, WorkspaceProfile.id == OrganizationJoinRequest.org_id)
                .where(
                    OrganizationJoinRequest.org_id == org_id,
                    OrganizationJoinRequest.user_id == user_id,
                    OrganizationJoinRequest.is_deleted.is_(False),
                    OrganizationJoinRequest.hidden_at.is_(None),
                    WorkspaceProfile.is_deleted.is_(False),
                    OrganizationJoinRequest.status.in_(
                        (JoinRequestStatus.WAITING.value, JoinRequestStatus.DECLINED.value)
                    ),
                )
            ).all()
            for req, org_name in entries:
                if req.status == JoinRequestStatus.DECLINED.value and (
                    req.decided_at is None or req.decided_at <= cutoff
                ):
                    continue
                found.append(
                    MyJoinRequestItem(
                        id=req.id,
                        organization_name=org_name,
                        status=cast(MyJoinRequestStatus, req.status),
                        created_at=req.created_at,
                    )
                )
    finally:
        scope_session(db, None)
    found.sort(key=lambda item: (item.created_at, item.id), reverse=True)
    return MyJoinRequestListResponse(items=found)


def delete_my_join_request(
    db: Session, identity: CurrentIdentity, request_id: UUID
) -> Response:
    actor_id = identity.user.id
    own = _own_request_organizations(actor_id)
    org_id = db.scalar(select(own.c.org_id).where(own.c.id == request_id))
    if org_id is None:
        db.rollback()
        raise _request_not_found()
    scope_session(db, org_id)
    hint_link_id = db.scalar(
        select(OrganizationJoinRequest.link_id).where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.user_id == actor_id,
        )
    )
    if hint_link_id is None:
        db.rollback()
        raise _request_not_found()
    lock_projection(db)
    lock_administrator_changes(db, exclusive=False, org_id=org_id)
    users = lock_users(db, (actor_id,))
    actor = users.get(actor_id)
    if actor is None or not is_active_account(db, actor):
        db.rollback()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store"},
        )
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    db.scalar(
        select(WorkspaceProfile.id)
        .where(WorkspaceProfile.id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=WorkspaceProfile)
    )
    db.scalar(
        select(OrganizationInviteLink.id)
        .where(
            OrganizationInviteLink.org_id == org_id,
            OrganizationInviteLink.id == hint_link_id,
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationInviteLink)
    )
    req = db.scalar(
        select(OrganizationJoinRequest)
        .where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.user_id == actor_id,
            OrganizationJoinRequest.is_deleted.is_(False),
            OrganizationJoinRequest.hidden_at.is_(None),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationJoinRequest)
    )
    if req is None or req.status not in (
        JoinRequestStatus.WAITING.value,
        JoinRequestStatus.DECLINED.value,
    ):
        db.rollback()
        raise _request_not_found()
    now = utc_now()
    if req.status == JoinRequestStatus.WAITING.value:
        req.status = JoinRequestStatus.WITHDRAWN.value
        req.decided_at = now
    req.hidden_at = now
    req.performed_by = actor_id
    commit(db, "Unable to update join request")
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})

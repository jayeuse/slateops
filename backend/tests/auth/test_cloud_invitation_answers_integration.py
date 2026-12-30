"""PostgreSQL integration tests for cloud invitation equality, daily limits, and delivery."""

import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Barrier
from typing import Any
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.organization_scope import scope_session, worker_organization
from app.core.database.session import AuditSession
from app.core.integrations.supabase_auth import (
    ProviderUser,
    ProviderUserNotFound,
    SupabaseAuthUnavailable,
)
from app.systems.access.identity.models import IdentityMfaObservation, IdentityRateLimitBucket
from app.systems.access.identity.rate_limits import rate_limit_fingerprint
from app.systems.access.policy.models import Group, GroupMember
from app.systems.access.registration import unfinished_accounts
from app.systems.access.registration.models import AccountRegistration
from app.systems.access.users import email_setup, invitation_delivery, service
from app.systems.access.users.invitation_limits import (
    SERVER_DAILY_EMAIL_LIMIT,
    InvitationEmailLimit,
)
from app.systems.access.users.models import Membership, PlatformOperator, User, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing import usage
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization, guarded_create_engine
from tests.race_support import WAIT

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

_IGNORED_HEADERS = {"date", "content-length", "x-request-id"}
_IGNORED_USER_KEYS = {
    "id", "email", "username", "created_at", "updated_at", "deleted_at", "invitation_sent_at",
}


def _cloud_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(email_setup, "email_configured", lambda: True)
    forget_cached_state()


@contextmanager
def _as_organization_admin(world: PolicyWorld) -> Iterator[None]:
    """The actor of the policy world without the installation account's rights."""

    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        db.commit()
    try:
        yield
    finally:
        with Session(world.owner) as db:
            db.add(PlatformOperator(user_id=world.actor_id))
            db.commit()


def _headers_key(response: Any) -> dict[str, str]:
    return {
        k.lower(): v for k, v in response.headers.items() if k.lower() not in _IGNORED_HEADERS
    }


def _normalized_user(body: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in body.items() if k not in _IGNORED_USER_KEYS}


def _clear_buckets(owner: Engine, org_ids: list[UUID]) -> None:
    day = utc_now().date().isoformat()
    fps = [rate_limit_fingerprint("invitation-email-server", day, None)]
    fps.extend(
        rate_limit_fingerprint("invitation-email-org", f"{org_id}:{day}", None)
        for org_id in org_ids
    )
    with Session(owner) as db:
        db.execute(
            delete(IdentityRateLimitBucket).where(IdentityRateLimitBucket.fingerprint.in_(fps))
        )
        db.commit()


def _cleanup(
    owner: Engine,
    *,
    org_ids: list[UUID],
    user_ids: list[UUID],
    emails: list[str],
    clear_org_buckets: bool = True,
) -> None:
    if clear_org_buckets:
        _clear_buckets(owner, org_ids)
    with Session(owner) as db:
        if emails:
            db.execute(delete(AccountRegistration).where(AccountRegistration.email.in_(emails)))
        found_ids = set(user_ids)
        if emails:
            found_ids.update(db.scalars(select(User.id).where(User.email.in_(emails))).all())
        if found_ids:
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(found_ids)))
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id.in_(found_ids)))
            db.execute(
                delete(SecurityEvent).where(
                    SecurityEvent.actor_id.in_(found_ids)
                    | SecurityEvent.subject_id.in_(found_ids)
                )
            )
            db.execute(
                delete(IdentityMfaObservation).where(
                    IdentityMfaObservation.user_id.in_(found_ids)
                )
            )
        if org_ids:
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(org_ids)))
            db.execute(delete(Membership).where(Membership.org_id.in_(org_ids)))
        if found_ids:
            db.execute(delete(Membership).where(Membership.user_id.in_(found_ids)))
            db.execute(delete(User).where(User.id.in_(found_ids)))
        if org_ids:
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(org_ids)))
        db.commit()
    forget_cached_state()


def _fake_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Mock, list[tuple[str, UUID, UUID]], list[str]]:
    users_by_id: dict[UUID, ProviderUser] = {}
    users_by_email: dict[str, ProviderUser] = {}
    created: list[tuple[str, UUID, UUID]] = []
    sent: list[str] = []
    provider = Mock()

    def create(email: str, local_id: UUID, op_id: UUID) -> ProviderUser:
        puser = ProviderUser(
            uuid4(),
            None,
            email,
            {
                "slateops_user_id": str(local_id),
                "slateops_invitation_operation_id": str(op_id),
            },
        )
        users_by_id[puser.id] = puser
        users_by_email[email] = puser
        created.append((email, local_id, op_id))
        return puser

    def get_admin(pid: UUID) -> ProviderUser:
        found = users_by_id.get(pid)
        if found is None:
            raise ProviderUserNotFound("missing")
        return found

    def delete_admin(pid: UUID) -> None:
        found = users_by_id.pop(pid, None)
        if found is None:
            raise ProviderUserNotFound("missing")
        if found.email is not None and users_by_email.get(found.email) == found:
            users_by_email.pop(found.email, None)

    def find(email: str, local_id: UUID, op_id: UUID) -> ProviderUser | None:
        found = users_by_email.get(email)
        if (
            found is not None
            and found.app_metadata.get("slateops_user_id") == str(local_id)
            and found.app_metadata.get("slateops_invitation_operation_id") == str(op_id)
        ):
            return found
        return None

    def send(email: str) -> ProviderUser:
        sent.append(email)
        return users_by_email[email]

    def by_email(_provider: Any, email: str) -> list[ProviderUser]:
        return [users_by_email[email]] if email in users_by_email else []

    monkeypatch.setattr(unfinished_accounts, "find_users_by_email", by_email)

    provider.admin_create_invitation_user.side_effect = create
    provider.get_admin_user.side_effect = get_admin
    provider.admin_delete_user.side_effect = delete_admin
    provider.find_invitation_user.side_effect = find
    provider.admin_send_invitation.side_effect = send
    return provider, created, sent


def test_c1_five_address_kinds_return_equal_invite_list_view_resend_and_revoke(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: cloud invitation responses, People list, counts, resend, or revoke differ by kind.
    with _as_organization_admin(policy_world):
        _check_equal_answers(policy_world, monkeypatch)


def _check_equal_answers(policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> None:
    _cloud_env(monkeypatch)
    provider, created, sent = _fake_provider(monkeypatch)
    monkeypatch.setattr(service, "get_supabase_auth_client", lambda: provider)
    monkeypatch.setattr(invitation_delivery, "wake_account_emails", lambda: None)

    owner = policy_world.owner
    tag = uuid4().hex[:8]
    emails = {kind: f"{kind}-{tag}@example.test" for kind in (
        "new", "waiting", "active", "disabled", "deleted", "admin"
    )}
    org_ids: list[UUID] = []
    user_ids: list[UUID] = []
    group_ids: list[UUID] = []
    with Session(owner) as db:
        other_org = create_organization(db, display_name="Other Org")
        org_ids.append(other_org.id)
        host_org = db.get(WorkspaceProfile, policy_world.org_id)
        assert host_org is not None
        host_org.owner_user_id = policy_world.actor_id
        db.add(
            AccountLicense(
                user_id=policy_world.actor_id,
                level="office",
                starts=utc_now().date() - timedelta(days=1),
                ends=utc_now().date() + timedelta(days=30),
                own_limits={},
                revision=1,
            )
        )
        waiting_user = User(
            id=uuid4(), email=emails["waiting"], username=f"shared_{tag}",
            display_name="Hidden Waiting", job_title="Secret Title",
            status=UserStatus.PENDING.value,
        )
        active_user = User(
            id=uuid4(), email=emails["active"], username=f"active_{tag}",
            display_name="Hidden Active", job_title="VP Ops",
            status=UserStatus.ACTIVE.value, supabase_user_id=uuid4(),
        )
        disabled_user = User(
            id=uuid4(), email=emails["disabled"], username=f"disabled_{tag}",
            display_name="Hidden Disabled", status=UserStatus.DISABLED.value,
        )
        deleted_user = User(
            id=uuid4(), email=emails["deleted"], username=f"deleted_{tag}",
            display_name="Hidden Deleted", job_title="Former VP",
            status=UserStatus.ACTIVE.value, is_deleted=True, deleted_at=utc_now(),
            supabase_user_id=uuid4(),
        )
        admin_user = User(
            id=uuid4(), email=emails["admin"], username=f"sysadmin_{tag}",
            display_name="Hidden Admin", status=UserStatus.ACTIVE.value,
            supabase_user_id=uuid4(),
        )
        db.add_all([waiting_user, active_user, disabled_user, deleted_user, admin_user])
        db.flush()
        user_ids.extend([
            waiting_user.id, active_user.id, disabled_user.id, deleted_user.id, admin_user.id,
        ])
        create_member(db, other_org, "member", user=waiting_user, status="pending",
                      invitation_sent_at=utc_now(), provider_invitation_operation_id=uuid4())
        create_member(db, other_org, "member", user=active_user, status="active",
                      invitation_accepted_at=utc_now())
        db.add(PlatformOperator(user_id=admin_user.id))
        db.commit()

    try:
        headers = policy_world.headers("aal1")
        with Session(owner) as db:
            scope_session(db, policy_world.org_id)
            people_before = usage.people(db, guests=False)
        responses = {}
        for kind, email in emails.items():
            # Reuse the waiting user's username for "new" to prove collisions return 201.
            resp = policy_world.client.post(
                "/api/auth/invitations",
                headers=headers,
                json={
                    "email": email,
                    "username": f"shared_{tag}" if kind == "new" else f"req_{kind}_{tag}",
                    "display_name": "Typed Name",
                },
            )
            assert resp.status_code == 201, f"{kind}: {resp.text}"
            responses[kind] = resp

        assert created == [] and sent == []
        baseline = responses["new"]
        baseline_user = _normalized_user(baseline.json()["user"])
        for kind, resp in responses.items():
            assert resp.status_code == 201
            assert _headers_key(resp) == _headers_key(baseline), kind
            body = resp.json()
            assert body["delivery"] == "email" and body["invitation_url"] is None
            assert body["user"]["email"] == emails[kind]
            assert body["user"]["username"] == emails[kind]
            assert _normalized_user(body["user"]) == baseline_user, kind

        new_id = UUID(responses["new"].json()["user"]["id"])
        assert new_id.version == 4
        user_ids.append(new_id)
        with Session(owner) as db:
            created_user = db.get(User, new_id)
            assert created_user is not None
            assert created_user.username != f"shared_{tag}"
            assert created_user.username.startswith(f"shared_{tag}-")
            scope_session(db, policy_world.org_id)
            assert usage.people(db, guests=False) == people_before + len(emails)

        listed = policy_world.client.get("/api/users?status=pending", headers=headers)
        assert listed.status_code == 200, listed.text
        by_email = {row["email"]: row for row in listed.json()["items"]}
        assert set(emails.values()).issubset(by_email)
        base_row = _normalized_user(by_email[emails["new"]])
        for kind, email in emails.items():
            assert _normalized_user(by_email[email]) == base_row, kind
            detail = policy_world.client.get(
                f"/api/users/{by_email[email]['id']}", headers=headers
            )
            assert detail.status_code == 200, f"{kind}: {detail.text}"
            assert _normalized_user(detail.json()) == baseline_user, kind

        def answers(method: str, path: str, **options: Any) -> list[tuple[int, Any]]:
            """The answer of one request for each kind, without ids, addresses and times."""
            found = []
            for kind in emails:
                target = responses[kind].json()["user"]["id"]
                answer = policy_world.client.request(
                    method, path.format(target), headers=headers, **options
                )
                body = answer.json() if answer.content else {}
                body.pop("request_id", None)
                body.pop("user_id", None)
                found.append((answer.status_code, _normalized_user(body)))
            return found

        for method, path, options, expected in (
            ("GET", "/api/users/{}/access", {}, 200),
            ("GET", "/api/users/{}/security", {}, 404),
            ("POST", "/api/users/{}/recovery", {"json": {}}, 404),
            ("POST", "/api/users/{}/mfa/reset", {"json": {}}, 404),
            ("GET", "/api/users/{}/card", {}, 404),
            ("GET", "/api/users/{}/profile", {}, 404),
            ("PATCH", "/api/users/{}", {"json": {"role": "admin"}}, 200),
            ("PATCH", "/api/users/{}", {"json": {"role": "member"}}, 200),
            ("PATCH", "/api/users/{}", {"json": {"status": "disabled"}}, 409),
            ("PATCH", "/api/users/{}", {"json": {"status": "active"}}, 409),
            ("POST", "/api/users/{}/restore", {}, 409),
        ):
            found = answers(method, path, **options)
            assert found == [found[0]] * len(emails), (method, path, options, found)
            assert found[0][0] == expected, (method, path, options, found[0])
            if path in {"/api/users/{}/recovery", "/api/users/{}/mfa/reset"}:
                assert found[0][1]["detail"]["code"] == "security_target_missing"

        # Member candidates project, search, and sort without exposing hidden account fields.
        target_ids = [responses[kind].json()["user"]["id"] for kind in emails]
        id_params = [("ids", uid) for uid in target_ids]
        candidates = policy_world.client.get(
            "/api/access/member-candidates",
            headers=headers,
            params=[*id_params, ("sort_by", "username"), ("sort_order", "asc")],
        )
        assert candidates.status_code == 200, candidates.text
        cand_items = candidates.json()["items"]
        assert [row["email"] for row in cand_items] == sorted(emails.values())
        for row in cand_items:
            assert row["display_name"] is None
            assert row["username"] == row["email"]
            assert row["status"] == "pending"
            assert row["role"] == "member"
            assert row["access_ends_at"] is None
        by_display = policy_world.client.get(
            "/api/access/member-candidates",
            headers=headers,
            params=[*id_params, ("sort_by", "display_name"), ("sort_order", "asc")],
        )
        assert by_display.status_code == 200, by_display.text
        assert [row["id"] for row in by_display.json()["items"]] == sorted(target_ids, key=UUID)
        for term in (
            "Hidden",
            "Typed",
            f"shared_{tag}",
            f"active_{tag}",
            f"disabled_{tag}",
            f"deleted_{tag}",
            f"sysadmin_{tag}",
        ):
            searched = policy_world.client.get(
                "/api/access/member-candidates",
                headers=headers,
                params=[*id_params, ("search", term)],
            )
            assert searched.status_code == 200, searched.text
            assert searched.json()["items"] == [], term
        by_email_cand = policy_world.client.get(
            "/api/access/member-candidates",
            headers=headers,
            params=[*id_params, ("search", emails["admin"])],
        )
        assert by_email_cand.status_code == 200, by_email_cand.text
        assert [row["email"] for row in by_email_cand.json()["items"]] == [emails["admin"]]

        # Group create and member replace treat every pending membership identically.
        def _normalized_group(body: dict[str, Any]) -> dict[str, Any]:
            ignored = {"id", "name", "member_ids", "created_at", "updated_at", "performed_by"}
            return {k: v for k, v in body.items() if k not in ignored}

        created_groups = []
        for kind in emails:
            uid = responses[kind].json()["user"]["id"]
            grp = policy_world.client.post(
                "/api/access/groups",
                headers=headers,
                json={"name": f"Cand {kind} {tag}", "member_ids": [uid]},
            )
            assert grp.status_code == 201, f"{kind}: {grp.text}"
            group_ids.append(UUID(grp.json()["id"]))
            assert grp.json()["member_ids"] == [uid]
            created_groups.append(_normalized_group(grp.json()))
        assert created_groups == [created_groups[0]] * len(emails)

        shared_grp = policy_world.client.post(
            "/api/access/groups",
            headers=headers,
            json={"name": f"Shared {tag}", "member_ids": []},
        )
        assert shared_grp.status_code == 201, shared_grp.text
        shared_id = UUID(shared_grp.json()["id"])
        group_ids.append(shared_id)
        etag = shared_grp.headers["ETag"]
        replaced_groups = []
        for kind in emails:
            uid = responses[kind].json()["user"]["id"]
            put_resp = policy_world.client.put(
                f"/api/access/groups/{shared_id}/members",
                headers={**headers, "If-Match": etag},
                json={"member_ids": [uid]},
            )
            assert put_resp.status_code == 200, f"{kind}: {put_resp.text}"
            etag = put_resp.headers["ETag"]
            assert put_resp.json()["member_ids"] == [uid]
            replaced_groups.append(
                {k: v for k, v in _normalized_group(put_resp.json()).items() if k != "revision"}
            )
        assert replaced_groups == [replaced_groups[0]] * len(emails)

        # Resend, reconcile, and revoke all answer identically across the five kinds.
        resends = [
            policy_world.client.post(
                f"/api/auth/invitations/{responses[kind].json()['user']['id']}/resend",
                headers=headers, json={},
            )
            for kind in emails
        ]
        assert all(r.status_code == 200 for r in resends)
        base_resend = _normalized_user(resends[0].json()["user"])
        assert all(_normalized_user(r.json()["user"]) == base_resend for r in resends)
        reconciles = [
            policy_world.client.post(
                f"/api/auth/invitations/{responses[kind].json()['user']['id']}/reconcile",
                headers=headers,
            )
            for kind in emails
        ]
        assert all(r.status_code == 200 for r in reconciles)
        base_reconcile = _normalized_user(reconciles[0].json())
        assert all(_normalized_user(r.json()) == base_reconcile for r in reconciles)
        assert created == [] and sent == []

        for kind in emails:
            uid = responses[kind].json()["user"]["id"]
            assert policy_world.client.delete(
                f"/api/auth/invitations/{uid}", headers=headers
            ).status_code == 204
            assert policy_world.client.delete(
                f"/api/auth/invitations/{uid}", headers=headers
            ).status_code == 409

        # The audit history of the organization has the same entries for each kind.
        with Session(owner) as db:
            history = {
                kind: sorted(
                    (row.entity_type, row.action)
                    for row in db.scalars(
                        select(AuditLog).where(
                            AuditLog.org_id == policy_world.org_id,
                            AuditLog.entity_id.in_(
                                select(Membership.id).where(
                                    Membership.org_id == policy_world.org_id,
                                    Membership.user_id
                                    == UUID(responses[kind].json()["user"]["id"]),
                                )
                            ),
                        )
                    )
                )
                for kind in emails
            }
        assert history["new"] and all(rows == history["new"] for rows in history.values())

        # Existing membership in this organization still returns 409.
        duplicate = policy_world.client.post(
            "/api/auth/invitations", headers=headers,
            json={"email": emails["new"], "username": f"dup_{tag}"},
        )
        assert duplicate.status_code == 409

        # A removed waiting person looks the same too, and can be invited again.
        for method, path, options, expected in (
            ("DELETE", "/api/users/{}", {}, 204),
            ("DELETE", "/api/users/{}", {}, 404),
            ("GET", "/api/users/{}", {}, 200),
            ("POST", "/api/users/{}/restore", {}, 409),
        ):
            found = answers(method, path, **options)
            assert found == [found[0]] * len(emails), (method, path, found)
            assert found[0][0] == expected, (method, path, found[0])
        again = [
            policy_world.client.post(
                "/api/auth/invitations", headers=headers,
                json={"email": email, "username": f"again_{kind}_{tag}"},
            )
            for kind, email in emails.items()
        ]
        assert [answer.status_code for answer in again] == [201] * len(emails)
        first = _normalized_user(again[0].json()["user"])
        assert all(_normalized_user(answer.json()["user"]) == first for answer in again)
    finally:
        with Session(owner) as db:
            if group_ids:
                db.execute(delete(GroupMember).where(GroupMember.group_id.in_(group_ids)))
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.org_id == policy_world.org_id,
                        AuditLog.entity_type == "groups",
                        AuditLog.entity_id.in_(group_ids),
                    )
                )
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.org_id == policy_world.org_id,
                        AuditLog.entity_type == "group_members",
                    )
                )
                db.execute(delete(Group).where(Group.id.in_(group_ids)))
            host_org = db.get(WorkspaceProfile, policy_world.org_id)
            if host_org is not None:
                host_org.owner_user_id = None
            db.commit()
        _cleanup(
            owner, org_ids=org_ids, user_ids=user_ids, emails=list(emails.values()),
            clear_org_buckets=True,
        )
        _clear_buckets(owner, [policy_world.org_id])


def test_c2_daily_invitation_email_limits_and_concurrency(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: org/server daily budgets fail to refuse the 11th/101st/concurrent request with 429.
    _cloud_env(monkeypatch)
    monkeypatch.setattr(invitation_delivery, "wake_account_emails", lambda: None)
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"], pool_size=4)
    tag = uuid4().hex[:8]
    org_ids: list[UUID] = []
    user_ids: list[UUID] = []
    emails: list[str] = []
    try:
        with Session(owner) as db:
            owner_free = User(id=uuid4(), email=f"of-{tag}@example.test",
                              username=f"of_{tag}", status=UserStatus.ACTIVE.value)
            owner_office = User(id=uuid4(), email=f"oo-{tag}@example.test",
                                username=f"oo_{tag}", status=UserStatus.ACTIVE.value)
            owner_custom = User(id=uuid4(), email=f"oc-{tag}@example.test",
                                username=f"oc_{tag}", status=UserStatus.ACTIVE.value)
            db.add_all([owner_free, owner_office, owner_custom])
            db.flush()
            user_ids.extend([owner_free.id, owner_office.id, owner_custom.id])
            org_free = create_organization(db, owner_user_id=owner_free.id)
            org_office = create_organization(db, owner_user_id=owner_office.id)
            org_custom = create_organization(db, owner_user_id=owner_custom.id)
            org_ids.extend([org_free.id, org_office.id, org_custom.id])
            create_member(db, org_free, "admin", user=owner_free)
            create_member(db, org_office, "admin", user=owner_office)
            create_member(db, org_custom, "admin", user=owner_custom)
            today = utc_now().date()
            db.add_all([
                AccountLicense(user_id=owner_office.id, level="office",
                               starts=today - timedelta(days=1), ends=today + timedelta(days=30),
                               own_limits={}, revision=1),
                AccountLicense(user_id=owner_custom.id, level="office",
                               starts=today - timedelta(days=1), ends=today + timedelta(days=30),
                               own_limits={"invitation_emails": 1}, revision=1),
            ])
            db.commit()
            free_id, office_id, custom_id = org_free.id, org_office.id, org_custom.id
            free_admin, office_admin, custom_admin = owner_free.id, owner_office.id, owner_custom.id

        # Raise seats on Free via direct seed so only the daily email limit stops the 11th invite.
        with Session(owner) as db:
            db.add(AccountLicense(
                user_id=free_admin, level="office",
                starts=utc_now().date() - timedelta(days=1),
                ends=utc_now().date() + timedelta(days=30),
                own_limits={"seats": 200, "invitation_emails": 10}, revision=1,
            ))
            db.commit()
        forget_cached_state()

        def invite(org_id: UUID, actor_id: UUID, address: str) -> str:
            with AuditSession(runtime) as db:
                scope_session(db, org_id)
                try:
                    service.invite_user(
                        db,
                        InvitationCreate(email=address, username=f"u_{uuid4().hex[:12]}"),
                        actor_id=actor_id,
                    )
                    return "ok"
                except InvitationEmailLimit as error:
                    return f"{error.retry_after >= 1}:{error.message}"

        # 9 sequential invites + 2 concurrent invites for slot 10 => one ok, one limit refusal.
        for idx in range(9):
            addr = f"f{idx}-{tag}@example.test"
            emails.append(addr)
            assert invite(free_id, free_admin, addr) == "ok"
        race_a, race_b = f"ra-{tag}@example.test", f"rb-{tag}@example.test"
        emails.extend([race_a, race_b])
        gate = Barrier(2)

        def race(address: str) -> str:
            gate.wait(timeout=WAIT)
            return invite(free_id, free_admin, address)

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(race, (race_a, race_b)))
        assert sorted(outcomes) == [
            "True:This organization can send 10 invitation emails a day. Try again tomorrow, "
            "or ask the owner of this organization for a higher plan.",
            "ok",
        ]

        # Even a known address already in this organization gets 429 once the daily limit is full.
        assert "10 invitation emails a day" in invite(free_id, free_admin, emails[0])
        with Session(owner) as db:
            known_id = db.scalar(select(User.id).where(User.email == emails[0]))
            assert known_id is not None
        with AuditSession(runtime) as db:
            scope_session(db, free_id)
            with pytest.raises(InvitationEmailLimit, match="10 invitation emails a day"):
                service.resend_invitation(db, known_id, actor_id=free_admin)

        # Another organization is unaffected; custom own_limits=1 allows 1 and refuses 2nd.
        custom_addr_1, custom_addr_2 = f"c1-{tag}@example.test", f"c2-{tag}@example.test"
        emails.extend([custom_addr_1, custom_addr_2])
        assert invite(custom_id, custom_admin, custom_addr_1) == "ok"
        assert "1 invitation emails a day" in invite(custom_id, custom_admin, custom_addr_2)

        # Office sends 100 (seed seats=200 via AccountLicense or raise; here own_limits empty=100).
        with Session(owner) as db:
            lic = db.scalar(select(AccountLicense).where(AccountLicense.user_id == office_admin))
            assert lic is not None
            lic.own_limits = {"seats": 200}
            db.commit()
        forget_cached_state()
        for idx in range(100):
            addr = f"o{idx}-{tag}@example.test"
            emails.append(addr)
            assert invite(office_id, office_admin, addr) == "ok"
        extra = f"o100-{tag}@example.test"
        emails.append(extra)
        assert "100 invitation emails a day" in invite(office_id, office_admin, extra)

        # Server-wide 1,000/day ceiling stops a fresh organization.
        day = utc_now().date().isoformat()
        server_fp = rate_limit_fingerprint("invitation-email-server", day, None)
        with Session(owner) as db:
            bucket = db.get(IdentityRateLimitBucket, server_fp)
            assert bucket is not None
            bucket.attempt_count = SERVER_DAILY_EMAIL_LIMIT
            db.commit()
        blocked = invite(free_id, free_admin, f"srv-{tag}@example.test")
        assert "10 invitation emails a day" in blocked
        with Session(owner) as db:
            org_fp = rate_limit_fingerprint("invitation-email-org", f"{free_id}:{day}", None)
            org_bucket = db.get(IdentityRateLimitBucket, org_fp)
            assert org_bucket is not None
            org_bucket.attempt_count = 0
            db.commit()
        assert invite(free_id, free_admin, f"srv2-{tag}@example.test") == (
            "True:The server has sent too many invitations today. Try again tomorrow."
        )
    finally:
        _cleanup(owner, org_ids=org_ids, user_ids=user_ids, emails=emails)
        runtime.dispose()
        owner.dispose()


def test_c3_server_admin_and_disabled_cannot_accept_while_active_accepts_two(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: server admin or disabled account accepts, or active cannot accept two invitations.
    _cloud_env(monkeypatch)
    owner = policy_world.owner
    org_ids: list[UUID] = []
    with Session(owner) as db:
        org_two = create_organization(db, display_name="Second Org")
        org_ids.append(org_two.id)
        now = utc_now()
        m1 = Membership(
            org_id=policy_world.org_id, user_id=policy_world.actor_id, role="member",
            status="pending", invitation_sent_at=now, provider_invitation_operation_id=uuid4(),
        )
        m2 = Membership(
            org_id=org_two.id, user_id=policy_world.actor_id, role="member",
            status="pending", invitation_sent_at=now, provider_invitation_operation_id=uuid4(),
        )
        db.execute(delete(Membership).where(
            Membership.user_id == policy_world.actor_id,
            Membership.org_id == policy_world.org_id,
        ))
        db.add_all([m1, m2])
        db.commit()
        inv_1, inv_2 = m1.id, m2.id

    try:
        headers = policy_world.headers("aal1")
        # policy_world.actor_id is a PlatformOperator (server admin) -> 409.
        refused_admin = policy_world.client.post(
            f"/api/auth/invitations/{inv_1}/accept", headers=headers
        )
        assert refused_admin.status_code == 409

        # Disabled account -> 401.
        with Session(owner) as db:
            db.execute(delete(PlatformOperator).where(
                PlatformOperator.user_id == policy_world.actor_id
            ))
            actor = db.get(User, policy_world.actor_id)
            assert actor is not None
            actor.status = UserStatus.DISABLED.value
            db.commit()
        refused_disabled = policy_world.client.post(
            f"/api/auth/invitations/{inv_1}/accept", headers=headers
        )
        assert refused_disabled.status_code == 401

        # Active account accepts both pending invitations independently.
        with Session(owner) as db:
            actor = db.get(User, policy_world.actor_id)
            assert actor is not None
            actor.status = UserStatus.ACTIVE.value
            db.commit()
        assert policy_world.client.post(
            f"/api/auth/invitations/{inv_1}/accept", headers=headers
        ).status_code == 204
        assert policy_world.client.post(
            f"/api/auth/invitations/{inv_2}/accept", headers=headers
        ).status_code == 204
        with Session(owner) as db:
            rows = db.scalars(
                select(Membership).where(Membership.id.in_([inv_1, inv_2]))
            ).all()
            assert {row.status for row in rows} == {"active"}
    finally:
        with Session(owner) as db:
            db.execute(delete(PlatformOperator).where(
                PlatformOperator.user_id == policy_world.actor_id
            ))
            db.add(PlatformOperator(user_id=policy_world.actor_id))
            db.execute(delete(Membership).where(Membership.user_id == policy_world.actor_id))
            db.add(Membership(
                org_id=policy_world.org_id, user_id=policy_world.actor_id,
                role="admin", status="active", invitation_accepted_at=utc_now(),
            ))
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(org_ids)))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(org_ids)))
            db.commit()


def test_c4_link_delivery_refused_in_cloud_and_works_on_premise(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: link delivery works in cloud or is broken on premise.
    with _as_organization_admin(policy_world):
        _check_link_delivery(policy_world, monkeypatch)


def _check_link_delivery(policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> None:
    _cloud_env(monkeypatch)
    headers = policy_world.headers("aal1")
    tag = uuid4().hex[:8]
    for path in ("/api/auth/invitations", "/api/users"):
        refused = policy_world.client.post(
            path, headers=headers,
            json={"email": f"lnk-{tag}@example.test", "username": f"lnk_{tag}", "delivery": "link"},
        )
        assert refused.status_code == 409
        assert refused.json()["detail"] == {
            "code": "link_unavailable", "message": "Use an email invitation.",
        }
    renew_refused = policy_world.client.post(
        f"/api/auth/invitations/{uuid4()}/link", headers=headers, json={}
    )
    assert renew_refused.status_code == 409
    assert renew_refused.json()["detail"] == {
        "code": "link_unavailable", "message": "Use an email invitation.",
    }
    with Session(policy_world.owner) as db:
        assert db.scalar(select(User).where(User.email == f"lnk-{tag}@example.test")) is None

    # On premise, link delivery remains enabled.
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    provider, _, _ = _fake_provider(monkeypatch)
    monkeypatch.setattr(
        "app.systems.access.users.invitation_links.generate_invitation_link",
        lambda prov, email: Mock(user=prov.admin_send_invitation(email), hashed_token="a" * 56),
    )
    monkeypatch.setattr(service, "get_supabase_auth_client", lambda: provider)
    try:
        ok = policy_world.client.post(
            "/api/auth/invitations", headers=headers,
            json={"email": f"op-{tag}@example.test", "username": f"op_{tag}", "delivery": "link"},
        )
        assert ok.status_code == 201, ok.text
        assert ok.json()["delivery"] == "link"
        assert ok.json()["invitation_url"].endswith(f"#token_hash={'a' * 56}&type=invite")
    finally:
        _cleanup(policy_world.owner, org_ids=[], user_ids=[], emails=[f"op-{tag}@example.test"])


def test_c6_delivery_worker_sends_newest_skips_ineligible_handles_races_and_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: worker sends stale/ineligible/paused email, keeps old binding, or retries past 1h.
    _cloud_env(monkeypatch)
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"], pool_size=3)
    provider, created, sent = _fake_provider(monkeypatch)
    tag = uuid4().hex[:8]
    org_ids: list[UUID] = []
    user_ids: list[UUID] = []
    emails: list[str] = []
    ended_regs: list[str] = []

    def spy_end_waiting(db: Session, address: str) -> bool:
        ended_regs.append(address)
        return False

    monkeypatch.setattr(invitation_delivery, "end_waiting_registration", spy_end_waiting)
    now = datetime.now(UTC)

    try:
        with Session(owner) as db:
            org_a = create_organization(db, display_name="Open A")
            org_b = create_organization(db, display_name="Open B")
            org_paused = create_organization(
                db, display_name="Paused", paused_at=now, pause_reason="Test pause"
            )
            org_ids.extend([org_a.id, org_b.id, org_paused.id])

            def add_user(name: str, status: str) -> User:
                email = f"{name}-{tag}@example.test"
                emails.append(email)
                user = User(id=uuid4(), email=email, username=f"{name}_{tag}", status=status)
                db.add(user)
                db.flush()
                user_ids.append(user.id)
                return user

            u_new = add_user("new", UserStatus.PENDING.value)
            u_active = add_user("active", UserStatus.ACTIVE.value)
            u_disabled = add_user("disabled", UserStatus.DISABLED.value)
            u_removed = add_user("removed", UserStatus.PENDING.value)
            u_admin = add_user("admin", UserStatus.PENDING.value)
            u_paused = add_user("paused", UserStatus.PENDING.value)
            u_fail = add_user("fail", UserStatus.PENDING.value)
            u_stale = add_user("stale", UserStatus.PENDING.value)
            db.add(PlatformOperator(user_id=u_admin.id))

            op_old, op_new = uuid4(), uuid4()
            m_old = Membership(
                org_id=org_a.id, user_id=u_new.id, role="member", status="pending",
                invitation_sent_at=now - timedelta(seconds=30),
                invitation_email_due_at=now - timedelta(seconds=30),
                provider_invitation_operation_id=op_old,
            )
            m_new = Membership(
                org_id=org_b.id, user_id=u_new.id, role="member", status="pending",
                invitation_sent_at=now - timedelta(seconds=5),
                invitation_email_due_at=now - timedelta(seconds=5),
                provider_invitation_operation_id=op_new,
            )
            ineligible = [
                Membership(
                    org_id=org_a.id, user_id=u_active.id, role="member", status="pending",
                    invitation_sent_at=now, invitation_email_due_at=now - timedelta(seconds=1),
                    provider_invitation_operation_id=uuid4(),
                ),
                Membership(
                    org_id=org_a.id, user_id=u_disabled.id, role="member", status="pending",
                    invitation_sent_at=now, invitation_email_due_at=now - timedelta(seconds=1),
                    provider_invitation_operation_id=uuid4(),
                ),
                Membership(
                    org_id=org_a.id, user_id=u_removed.id, role="member", status="pending",
                    is_deleted=True, deleted_at=now,
                    invitation_sent_at=now, invitation_email_due_at=now - timedelta(seconds=1),
                    provider_invitation_operation_id=uuid4(),
                ),
                Membership(
                    org_id=org_a.id, user_id=u_admin.id, role="member", status="pending",
                    invitation_sent_at=now, invitation_email_due_at=now - timedelta(seconds=1),
                    provider_invitation_operation_id=uuid4(),
                ),
                Membership(
                    org_id=org_paused.id, user_id=u_paused.id, role="member", status="pending",
                    invitation_sent_at=now, invitation_email_due_at=now - timedelta(seconds=1),
                    provider_invitation_operation_id=uuid4(),
                ),
            ]
            m_fail = Membership(
                org_id=org_a.id, user_id=u_fail.id, role="member", status="pending",
                invitation_sent_at=now - timedelta(minutes=2),
                invitation_email_due_at=now - timedelta(seconds=1),
                provider_invitation_operation_id=uuid4(),
            )
            m_stale = Membership(
                org_id=org_a.id, user_id=u_stale.id, role="member", status="pending",
                invitation_sent_at=now - timedelta(minutes=61),
                invitation_email_due_at=now - timedelta(seconds=1),
                provider_invitation_operation_id=uuid4(),
            )
            db.add_all([m_old, m_new, *ineligible, m_fail, m_stale])
            db.commit()
            ids = {
                "m_old": m_old.id, "m_new": m_new.id, "m_fail": m_fail.id, "m_stale": m_stale.id,
                "u_new": u_new.id, "u_fail": u_fail.id, "op_new": op_new,
                "org_paused": org_paused.id, "u_paused": u_paused.id,
                "ineligible": [row.id for row in ineligible[:-1]],
            }

        orig_send = provider.admin_send_invitation.side_effect

        def flaky_send(address: str) -> ProviderUser:
            if address == f"fail-{tag}@example.test":
                raise SupabaseAuthUnavailable("down", kind="http_503")
            return orig_send(address)

        def db_factory() -> AuditSession:
            return AuditSession(runtime)

        provider.admin_send_invitation.side_effect = flaky_send
        invitation_delivery.send_due_invitation_emails(db_factory, provider, lambda: False)

        assert sent == [f"new-{tag}@example.test"]
        assert sorted(ended_regs) == [
            f"active-{tag}@example.test",
            f"admin-{tag}@example.test",
            f"disabled-{tag}@example.test",
            f"fail-{tag}@example.test",
            f"new-{tag}@example.test",
        ]
        assert [(e, op) for e, _uid, op in created if e == f"new-{tag}@example.test"] == [
            (f"new-{tag}@example.test", ids["op_new"])
        ]
        with Session(owner) as db:
            for row_id in (ids["m_old"], ids["m_new"], ids["m_stale"], *ids["ineligible"]):
                row = db.get(Membership, row_id)
                assert row is not None and row.invitation_email_due_at is None
            fail_due = db.get(Membership, ids["m_fail"]).invitation_email_due_at
            assert fail_due is not None and fail_due > utc_now()
            paused_row = db.scalar(select(Membership).where(
                Membership.org_id == ids["org_paused"], Membership.user_id == ids["u_paused"]
            ))
            assert paused_row is not None and paused_row.invitation_email_due_at is not None

        # An older invitation whose turn comes later never replaces the link of the newer one.
        with Session(owner) as db:
            older = db.get(Membership, ids["m_old"])
            assert older is not None
            older.invitation_email_due_at = utc_now() - timedelta(seconds=1)
            newest_provider_id = db.get(User, ids["u_new"]).supabase_user_id
            db.commit()
        invitation_delivery.send_due_invitation_emails(db_factory, provider, lambda: False)
        assert sent == [f"new-{tag}@example.test"]
        with Session(owner) as db:
            assert db.get(Membership, ids["m_old"]).invitation_email_due_at is None
            assert db.get(User, ids["u_new"]).supabase_user_id == newest_provider_id is not None

        # Replacing an unconfirmed provider user invited by another organization swaps the user.
        with Session(owner) as db:
            first_user = db.get(User, ids["u_new"])
            assert first_user is not None and first_user.supabase_user_id is not None
            first_provider_id = first_user.supabase_user_id
            op_replace = uuid4()
            m_replace = Membership(
                org_id=org_ids[0], user_id=first_user.id, role="member", status="pending",
                invitation_sent_at=utc_now(),
                invitation_email_due_at=utc_now() - timedelta(seconds=1),
                provider_invitation_operation_id=op_replace,
            )
            db.execute(delete(Membership).where(
                Membership.org_id == org_ids[0], Membership.user_id == first_user.id
            ))
            db.flush()
            db.add(m_replace)
            db.commit()
        provider.admin_send_invitation.side_effect = orig_send
        invitation_delivery.send_due_invitation_emails(db_factory, provider, lambda: False)
        with Session(owner) as db:
            refreshed_user = db.get(User, ids["u_new"])
            assert refreshed_user is not None
            assert refreshed_user.supabase_user_id is not None
            assert refreshed_user.supabase_user_id != first_provider_id

        # Revoking/repeating during the provider call stores nothing old.
        with Session(owner) as db:
            race_user = User(id=uuid4(), email=f"race-{tag}@example.test",
                             username=f"race_{tag}", status=UserStatus.PENDING.value)
            emails.append(race_user.email)
            db.add(race_user)
            db.flush()
            user_ids.append(race_user.id)
            m_race = Membership(
                org_id=org_ids[0], user_id=race_user.id, role="member", status="pending",
                invitation_sent_at=utc_now(),
                invitation_email_due_at=utc_now() - timedelta(seconds=1),
                provider_invitation_operation_id=uuid4(),
            )
            db.add(m_race)
            db.commit()
            m_race_id = m_race.id
            race_user_id = race_user.id

        def revoke_during_send(address: str) -> ProviderUser:
            if address == f"race-{tag}@example.test":
                with Session(owner) as inner:
                    row = inner.get(Membership, m_race_id)
                    assert row is not None
                    row.invitation_sent_at = None
                    row.invitation_email_due_at = None
                    inner.commit()
            return orig_send(address)

        provider.admin_send_invitation.side_effect = revoke_during_send
        invitation_delivery.send_due_invitation_emails(db_factory, provider, lambda: False)
        with Session(owner) as db:
            assert db.get(User, race_user_id).supabase_user_id is None
        assert unfinished_accounts.find_users_by_email(provider, f"race-{tag}@example.test") == []

        # Replacing the operation id during the provider call also stores nothing old.
        newest_op = uuid4()
        with Session(owner) as db:
            row = db.get(Membership, m_race_id)
            assert row is not None
            row.invitation_sent_at = utc_now()
            row.invitation_email_due_at = utc_now() - timedelta(seconds=1)
            row.provider_invitation_operation_id = uuid4()
            db.commit()

        def repeat_during_send(address: str) -> ProviderUser:
            if address == f"race-{tag}@example.test":
                with Session(owner) as inner:
                    row = inner.get(Membership, m_race_id)
                    assert row is not None
                    row.provider_invitation_operation_id = newest_op
                    row.invitation_sent_at = utc_now()
                    row.invitation_email_due_at = utc_now() + timedelta(minutes=5)
                    inner.commit()
            return orig_send(address)

        provider.admin_send_invitation.side_effect = repeat_during_send
        invitation_delivery.send_due_invitation_emails(db_factory, provider, lambda: False)
        with Session(owner) as db:
            assert db.get(User, race_user_id).supabase_user_id is None
            refreshed = db.get(Membership, m_race_id)
            assert refreshed is not None
            assert refreshed.provider_invitation_operation_id == newest_op
            assert refreshed.invitation_email_due_at is not None
        assert unfinished_accounts.find_users_by_email(provider, f"race-{tag}@example.test") == []
    finally:
        _cleanup(owner, org_ids=org_ids, user_ids=user_ids, emails=emails)
        runtime.dispose()
        owner.dispose()


def test_invitation_delivery_lease_prevents_double_claim_and_skips_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: two workers claim one due invitation, stale finish writes or leaves an orphan,
    # or moving invitation_email_due_at writes a memberships audit row.
    _cloud_env(monkeypatch)
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"], pool_size=3)
    provider, _created, _sent = _fake_provider(monkeypatch)
    monkeypatch.setattr(invitation_delivery, "end_waiting_registration", lambda *_a: False)
    tag = uuid4().hex[:8]
    email = f"lease-{tag}@example.test"
    org_ids: list[UUID] = []
    user_ids: list[UUID] = []
    try:
        with Session(owner) as db:
            org = create_organization(db, display_name="Lease Org")
            org_ids.append(org.id)
            user = User(id=uuid4(), email=email, username=f"lease_{tag}", status="pending")
            db.add(user)
            db.flush()
            user_ids.append(user.id)
            op_id = uuid4()
            now = utc_now()
            membership = Membership(
                org_id=org.id,
                user_id=user.id,
                role="member",
                status="pending",
                invitation_sent_at=now,
                invitation_email_due_at=now - timedelta(seconds=1),
                provider_invitation_operation_id=op_id,
            )
            db.add(membership)
            db.commit()
            org_id, user_id, membership_id = org.id, user.id, membership.id

        def db_factory() -> AuditSession:
            return AuditSession(runtime)

        with worker_organization(org_id):
            with db_factory() as held:
                locked = held.scalar(
                    select(Membership)
                    .where(
                        Membership.id == membership_id,
                        Membership.invitation_email_due_at.is_not(None),
                        Membership.invitation_email_due_at <= utc_now(),
                    )
                    .with_for_update(of=Membership, skip_locked=True)
                )
                assert locked is not None
                assert invitation_delivery._claim_next_delivery(db_factory, org_id, set()) is None
                held.rollback()

            claimed = invitation_delivery._claim_next_delivery(db_factory, org_id, set())
            assert isinstance(claimed, invitation_delivery._DeliveryClaim)
            assert claimed.lease_until > utc_now() + timedelta(minutes=4)
            assert invitation_delivery._claim_next_delivery(db_factory, org_id, set()) is None

            # A deferred failure moves due time to about one minute from now without auditing.
            invitation_delivery._defer_or_stop(db_factory, org_id, claimed)
            with Session(owner) as db:
                deferred = db.get(Membership, membership_id)
                assert deferred is not None and deferred.invitation_email_due_at is not None
                assert utc_now() < deferred.invitation_email_due_at < utc_now() + timedelta(
                    minutes=2
                )
                deferred.invitation_email_due_at = utc_now() - timedelta(seconds=1)
                db.commit()

            # A stale claim after another worker took over writes nothing and deletes its user.
            stale = invitation_delivery._claim_next_delivery(db_factory, org_id, set())
            assert isinstance(stale, invitation_delivery._DeliveryClaim)
            other_lease = utc_now() + timedelta(minutes=5)
            orig_send = provider.admin_send_invitation.side_effect

            def replace_lease(address: str) -> ProviderUser:
                with Session(owner) as inner:
                    row = inner.get(Membership, membership_id)
                    assert row is not None
                    row.invitation_email_due_at = other_lease
                    inner.commit()
                return orig_send(address)

            provider.admin_send_invitation.side_effect = replace_lease
            invitation_delivery._deliver_one(db_factory, provider, org_id, stale)

        with Session(owner) as db:
            user_row = db.get(User, user_id)
            assert user_row is not None and user_row.supabase_user_id is None
            mem_row = db.get(Membership, membership_id)
            assert mem_row is not None and mem_row.invitation_email_due_at == other_lease
            audits = list(
                db.scalars(
                    select(AuditLog).where(
                        AuditLog.org_id == org_id,
                        AuditLog.entity_type == "memberships",
                        AuditLog.entity_id == membership_id,
                    )
                )
            )
            assert audits == []
        assert unfinished_accounts.find_users_by_email(provider, email) == []
    finally:
        _cleanup(owner, org_ids=org_ids, user_ids=user_ids, emails=[email])
        runtime.dispose()
        owner.dispose()

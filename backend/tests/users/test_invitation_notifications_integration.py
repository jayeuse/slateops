"""Original invitation correlation and activation share one audited local commit."""

import pytest
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.users import acceptance
from app.systems.access.users.coordination import InvitationError
from app.systems.access.users.models import Membership, PlatformOperator, UserRole, UserStatus
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification
from tests.conftest import create_member, create_organization, membership_of
from tests.platform_scheduling.support import notification_client as _client
from tests.rbac.support import add_user

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("original", ["eligible", "demoted", "absent", "bootstrap"])
@pytest.mark.parametrize("fail_commit", [False, True])
def test_acceptance_notifies_original_inviter_or_current_admins_once_and_atomically(
    integration_owner_db, monkeypatch, original, fail_commit
):
    db = integration_owner_db
    inviter, resender = add_user(db, role=UserRole.ADMIN), add_user(db, role=UserRole.ADMIN)
    target = add_user(db, role=UserRole.MEMBER, status=UserStatus.PENDING)
    membership = db.scalars(select(Membership).where(Membership.user_id == target.id)).one()
    membership.provider_invitation_operation_id = None if original == "bootstrap" else uuid7()
    membership.invitation_sent_at = utc_now()
    if original in {"eligible", "demoted"}:
        append_security_event(
            db,
            SecurityEventIngestRequest(
                event_type="user.invitation",
                outcome=SecurityEventOutcome.SUCCESS,
                source="users.service",
                operation_id=membership.provider_invitation_operation_id,
                actor_id=inviter.id,
                subject_id=target.id,
            ),
        )
    # A later resend, even correlated to the original operation, is not the inviter.
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="user.invitation_resend",
            outcome=SecurityEventOutcome.SUCCESS,
            source="users.service",
            operation_id=membership.provider_invitation_operation_id or uuid7(),
            actor_id=resender.id,
            subject_id=target.id,
        ),
    )
    if original == "demoted":
        db.scalars(select(Membership).where(Membership.user_id == inviter.id)).one().role = (
            UserRole.MEMBER.value
        )
    db.commit()
    monkeypatch.setattr(acceptance, "begin_invitation_acceptance", lambda _id: uuid7())
    failures = []
    monkeypatch.setattr(
        acceptance, "record_invitation_acceptance_failure", lambda *args: failures.append(args)
    )
    if fail_commit:

        def reject_commit():
            db.flush()
            raise SQLAlchemyError("Controlled activation persistence failure")

        monkeypatch.setattr(db, "commit", reject_commit)
        with pytest.raises(SQLAlchemyError):
            acceptance.accept_verified_invitation(
                db, target.id, verified_email=target.email, verified_identity=target.id
            )
        db.expire_all()
        assert (
            target.status == UserStatus.PENDING.value and membership.invitation_accepted_at is None
        )
        assert failures
        assert (
            list(
                db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.kind == "invitation-accepted",
                        InAppNotification.subject_id == target.id,
                    )
                )
            )
            == []
        )
        return
    acceptance.accept_verified_invitation(
        db, target.id, verified_email=target.email, verified_identity=target.id
    )
    notices = list(
        db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == "invitation-accepted",
                InAppNotification.subject_id == target.id,
            )
        )
    )
    expected = (
        {inviter.id}
        if original == "eligible"
        else ({resender.id} if original == "demoted" else {inviter.id, resender.id})
    )
    assert {n.recipient_id for n in notices} == expected
    assert all(n.subject_type == "user" and n.work_id is None for n in notices)
    first_accepted = membership.invitation_accepted_at
    acceptance.accept_verified_invitation(
        db, target.id, verified_email=target.email, verified_identity=target.id
    )
    assert membership.invitation_accepted_at == first_accepted
    assert len(
        list(
            db.scalars(
                select(InAppNotification).where(
                    InAppNotification.kind == "invitation-accepted",
                    InAppNotification.subject_id == target.id,
                )
            )
        )
    ) == len(expected)
    reader = inviter if original == "eligible" else resender
    client = _client(db, reader)
    page = client.get("/api/notifications?status=unread")
    assert page.status_code == 200, page.text
    item = page.json()["items"][0]
    assert item["subject_id"] == str(target.id) and item["kind"] == "invitation-accepted"
    assert item["scheduled_for"] is None and "email" not in item
    assert client.post("/api/notifications/read-all").json() == {"updated_count": 1}
    db.scalars(select(Membership).where(Membership.user_id == reader.id)).one().role = (
        UserRole.MEMBER.value
    )
    db.commit()
    assert client.get("/api/notifications").json()["items"] == []
    assert client.post(f"/api/notifications/{notices[0].id}/read").status_code == 404


def test_an_existing_account_accepts_another_organizations_invitation(
    integration_owner_db, monkeypatch
):
    """S05 step 6: an invitation to an existing account adds a membership it can accept."""
    db = integration_owner_db
    person = add_user(db, role=UserRole.MEMBER)
    first = membership_of(db, person.id)
    second_org = create_organization(db)
    _, sponsor_membership = create_member(db, second_org, "admin")
    invited = Membership(
        id=uuid7(), org_id=second_org.id, user_id=person.id, role=UserRole.MEMBER.value,
        status=UserStatus.PENDING.value, invitation_sent_at=utc_now(),
    )
    db.add(invited)
    db.commit()
    monkeypatch.setattr(acceptance, "begin_invitation_acceptance", lambda _id: uuid7())
    monkeypatch.setattr(acceptance, "record_invitation_acceptance_failure", lambda *args: None)

    accepted = acceptance.accept_verified_invitation(
        db, person.id, verified_email=person.email, verified_identity=person.id
    )

    db.expire_all()
    assert accepted.status == UserStatus.ACTIVE.value
    assert invited.status == UserStatus.ACTIVE.value and invited.invitation_accepted_at
    assert first.status == UserStatus.ACTIVE.value and first.org_id != second_org.id
    assert sponsor_membership.role == UserRole.ADMIN.value
    # A replay succeeds without a second effect.
    accepted_at = invited.invitation_accepted_at
    acceptance.accept_verified_invitation(
        db, person.id, verified_email=person.email, verified_identity=person.id
    )
    db.expire_all()
    assert invited.invitation_accepted_at == accepted_at


def test_an_email_invitation_waits_while_its_organization_is_paused(
    integration_owner_db, monkeypatch
):
    db = integration_owner_db
    target = add_user(db, role=UserRole.MEMBER, status=UserStatus.PENDING)
    membership = db.scalars(select(Membership).where(Membership.user_id == target.id)).one()
    membership.invitation_sent_at = utc_now()
    org = db.get(WorkspaceProfile, membership.org_id)
    org.paused_at, org.pause_reason = utc_now(), "Unpaid"
    db.commit()
    monkeypatch.setattr(acceptance, "begin_invitation_acceptance", lambda _id: uuid7())
    failures = []
    monkeypatch.setattr(
        acceptance, "record_invitation_acceptance_failure", lambda *args: failures.append(args[2])
    )

    def accept():
        acceptance.accept_verified_invitation(
            db, target.id, verified_email=target.email, verified_identity=target.id
        )

    with pytest.raises(InvitationError):
        accept()
    db.expire_all()
    assert (membership.status, target.status) == ("pending", "pending")
    assert failures == ["organization is not open"]

    org.paused_at, org.pause_reason = None, None
    db.commit()
    accept()
    assert (membership.status, target.status) == ("active", "active")


def test_in_the_cloud_the_server_admin_cannot_accept_by_email_link(
    integration_owner_db, monkeypatch
):
    db = integration_owner_db
    person = add_user(db, role=UserRole.MEMBER)
    db.add(PlatformOperator(user_id=person.id))
    invited = Membership(
        id=uuid7(), org_id=create_organization(db).id, user_id=person.id,
        role=UserRole.MEMBER.value, status=UserStatus.PENDING.value, invitation_sent_at=utc_now(),
    )
    db.add(invited)
    db.commit()
    failures = []
    monkeypatch.setattr(acceptance, "begin_invitation_acceptance", lambda _id: uuid7())
    monkeypatch.setattr(acceptance, "record_invitation_acceptance_failure",
                        lambda *args: failures.append(args))
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    with pytest.raises(InvitationError, match="This person cannot be invited right now"):
        acceptance.accept_verified_invitation(
            db, person.id, verified_email=person.email, verified_identity=person.id
        )
    db.expire_all()
    assert invited.status == UserStatus.PENDING.value and len(failures) == 1


def test_an_invitation_notice_needs_the_acceptance_of_its_own_organization(integration_owner_db):
    db = integration_owner_db
    other, home = create_organization(db), create_organization(db)
    admin, _ = create_member(db, home, "admin")
    person, invited = create_member(db, home, invitation_accepted_at=utc_now())
    create_member(db, other, user=person, invitation_accepted_at=utc_now())
    db.add(InAppNotification(
        org_id=home.id, recipient_id=admin.id, kind="invitation-accepted",
        subject_type="user", subject_id=person.id,
    ))
    db.commit()
    client = _client(db, admin)

    subjects = [item["subject_id"] for item in client.get("/api/notifications").json()["items"]]
    assert subjects == [str(person.id)]

    # A new invitation to the same organization is open again; the other membership stays.
    invited.status, invited.invitation_accepted_at = UserStatus.PENDING.value, None
    db.commit()

    assert client.get("/api/notifications").json()["items"] == []

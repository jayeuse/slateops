"""PostgreSQL tests for separation and startup guard (docs/specs/cloud-permissions.md PC-13)."""

import os
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database.session import AuditSession
from app.systems.access.identity.models import IdentitySession
from app.systems.access.policy.models import Group, GroupMember
from app.systems.access.users.models import Membership, PlatformOperator, User, UserRole, UserStatus
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from app.systems.server import separation, startup
from tests.conftest import guarded_create_engine

pytestmark = pytest.mark.integration


@pytest.fixture
def pilot_world() -> Iterator[dict[str, object]]:
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
    saved_operators: list[dict[str, object]] = []
    operator_id, second_id, org_id = uuid7(), uuid7(), uuid7()
    dept_id, mod_id, record_id, group_id, session_id = (uuid7() for _ in range(5))
    operator_email = f"pilot-ops-{uuid7().hex}@example.test"
    second_email = f"pilot-owner-{uuid7().hex}@example.test"
    now = datetime.now(UTC)
    try:
        with Session(owner) as db:
            for row in db.scalars(select(PlatformOperator)).all():
                saved_operators.append(
                    {
                        col.name: getattr(row, col.name)
                        for col in PlatformOperator.__table__.columns
                    }
                )
            if saved_operators:
                db.execute(delete(PlatformOperator))
            db.add(
                User(
                    id=operator_id,
                    email=operator_email,
                    username=f"pilot_ops_{operator_id.hex[-8:]}",
                    status=UserStatus.ACTIVE.value,
                    supabase_user_id=uuid7(),
                )
            )
            db.add(
                User(
                    id=second_id,
                    email=second_email,
                    username=f"pilot_owner_{second_id.hex[-8:]}",
                    status=UserStatus.ACTIVE.value,
                    supabase_user_id=uuid7(),
                )
            )
            db.flush()
            db.add(PlatformOperator(user_id=operator_id))
            db.add(
                WorkspaceProfile(
                    id=org_id,
                    slug=f"pilot-{org_id.hex[-10:]}",
                    display_name="Pilot Org",
                    owner_user_id=operator_id,
                    timezone="UTC",
                    locale="en-US",
                )
            )
            db.flush()
            db.add(
                Membership(
                    org_id=org_id,
                    user_id=operator_id,
                    role=UserRole.ADMIN.value,
                    status=UserStatus.ACTIVE.value,
                    invitation_sent_at=now - timedelta(days=2),
                    invitation_accepted_at=now - timedelta(days=1),
                )
            )
            db.add(
                Membership(
                    org_id=org_id,
                    user_id=second_id,
                    role=UserRole.ADMIN.value,
                    status=UserStatus.ACTIVE.value,
                    invitation_sent_at=now - timedelta(days=2),
                    invitation_accepted_at=now - timedelta(days=1),
                )
            )
            db.add(Group(id=group_id, org_id=org_id, name="Pilot Group", revision=1))
            db.flush()
            db.add(GroupMember(org_id=org_id, group_id=group_id, user_id=operator_id))
            db.add(
                IdentitySession(
                    id=session_id,
                    user_id=operator_id,
                    active_org_id=org_id,
                    refresh_token_digest=f"{uuid7().hex}{uuid7().hex}",
                    csrf_token_digest=f"{uuid7().hex}{uuid7().hex}",
                    expires_at=now + timedelta(days=7),
                )
            )
            db.add(
                Department(
                    id=dept_id,
                    org_id=org_id,
                    department_name="Operations",
                    performed_by=operator_id,
                )
            )
            db.flush()
            db.add(
                Module(
                    id=mod_id,
                    org_id=org_id,
                    department_id=dept_id,
                    module_name="Requests",
                    performed_by=operator_id,
                )
            )
            db.flush()
            db.add(
                Record(
                    id=record_id,
                    org_id=org_id,
                    module_id=mod_id,
                    data={"title": "Keep me"},
                    performed_by=operator_id,
                )
            )
            db.commit()
        yield {
            "owner": owner,
            "runtime": runtime,
            "operator_id": operator_id,
            "operator_email": operator_email,
            "second_id": second_id,
            "second_email": second_email,
            "org_id": org_id,
            "group_id": group_id,
            "session_id": session_id,
            "record_id": record_id,
        }
    finally:
        with Session(owner) as db:
            db.execute(delete(SecurityEvent).where(SecurityEvent.org_id == org_id))
            db.execute(
                delete(SecurityEvent).where(
                    SecurityEvent.event_type == "identity.server_admin_separated",
                    SecurityEvent.actor_id == operator_id,
                )
            )
            db.execute(delete(Record).where(Record.org_id == org_id))
            db.execute(delete(Module).where(Module.org_id == org_id))
            db.execute(delete(Department).where(Department.org_id == org_id))
            db.execute(delete(GroupMember).where(GroupMember.org_id == org_id))
            db.execute(delete(Group).where(Group.org_id == org_id))
            db.execute(delete(IdentitySession).where(IdentitySession.user_id == operator_id))
            db.execute(delete(Membership).where(Membership.org_id == org_id))
            db.execute(delete(AuditLog).where(AuditLog.org_id == org_id))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == org_id))
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == operator_id))
            db.execute(delete(User).where(User.id.in_([operator_id, second_id])))
            db.execute(delete(PlatformOperator))
            if saved_operators:
                db.execute(PlatformOperator.__table__.insert(), saved_operators)
            db.commit()
        runtime.dispose()
        owner.dispose()


def test_separation_check_and_confirm_transfer_owner_and_preserve_records(
    pilot_world: dict[str, object], monkeypatch: pytest.MonkeyPatch
) -> None:
    owner: Engine = pilot_world["owner"]  # type: ignore[assignment]
    runtime: Engine = pilot_world["runtime"]  # type: ignore[assignment]
    operator_id: UUID = pilot_world["operator_id"]  # type: ignore[assignment]
    second_id: UUID = pilot_world["second_id"]  # type: ignore[assignment]
    second_email: str = pilot_world["second_email"]  # type: ignore[assignment]
    org_id: UUID = pilot_world["org_id"]  # type: ignore[assignment]
    group_id: UUID = pilot_world["group_id"]  # type: ignore[assignment]
    session_id: UUID = pilot_world["session_id"]  # type: ignore[assignment]
    record_id: UUID = pilot_world["record_id"]  # type: ignore[assignment]

    # Cloud startup refuses before separation, while on-premise allows it.
    monkeypatch.setattr(startup, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    with pytest.raises(startup.ServerAdminNotSeparatedError, match="sudo slateops-cloud separate"):
        startup.require_separated_server_admin(runtime)
    monkeypatch.setattr(
        startup, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    startup.require_separated_server_admin(runtime)

    # --check changes nothing.
    with AuditSession(runtime) as db:
        preview = separation.separate_server_admin(db, new_owner_email=second_email, check=True)
    assert preview.status == "ready"
    assert preview.organizations == ("Pilot Org",)
    with Session(owner) as db:
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None and org.owner_user_id == operator_id
        assert int(db.scalar(select(func.count()).select_from(AuditLog).where(
            AuditLog.org_id == org_id
        )) or 0) == 0
        assert int(db.scalar(select(func.count()).select_from(SecurityEvent).where(
            SecurityEvent.org_id == org_id
        )) or 0) == 0

    # Refusal when candidate is only a member leaves every row unchanged.
    with Session(owner) as db:
        second_membership = db.scalars(
            select(Membership).where(Membership.org_id == org_id, Membership.user_id == second_id)
        ).one()
        second_membership.role = UserRole.MEMBER.value
        db.commit()
    with AuditSession(runtime) as db:
        with pytest.raises(separation.SeparationError) as raised:
            separation.separate_server_admin(db, new_owner_email=second_email, check=False)
        db.rollback()
    assert raised.value.code == "new_owner_not_administrator"
    with Session(owner) as db:
        second_membership = db.scalars(
            select(Membership).where(Membership.org_id == org_id, Membership.user_id == second_id)
        ).one()
        assert second_membership.role == UserRole.MEMBER.value
        second_membership.role = UserRole.ADMIN.value
        db.commit()

    # Confirm separates the server admin in one transaction through AuditSession.
    with AuditSession(runtime) as db:
        result = separation.separate_server_admin(db, new_owner_email=second_email, check=False)
    assert result.status == "separated"
    assert result.transferred_organizations == 1
    assert result.removed_memberships == 1
    assert result.revoked_sessions == 1

    with Session(owner) as db:
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None and org.owner_user_id == second_id
        op_membership = db.scalars(
            select(Membership).where(Membership.org_id == org_id, Membership.user_id == operator_id)
        ).one()
        assert op_membership.is_deleted is True and op_membership.deleted_at is not None
        assert db.scalars(
            select(GroupMember).where(
                GroupMember.org_id == org_id, GroupMember.user_id == operator_id
            )
        ).all() == []
        group = db.get(Group, group_id)
        assert group is not None and group.revision == 2
        session = db.get(IdentitySession, session_id)
        assert session is not None and session.revoked_at is not None
        record = db.get(Record, record_id)
        assert record is not None
        assert record.data == {"title": "Keep me"}
        assert record.performed_by == operator_id
        owner_events = db.scalars(
            select(SecurityEvent).where(
                SecurityEvent.org_id == org_id,
                SecurityEvent.event_type == "organization.owner_changed",
            )
        ).all()
        sep_events = db.scalars(
            select(SecurityEvent).where(
                SecurityEvent.org_id.is_(None),
                SecurityEvent.event_type == "identity.server_admin_separated",
                SecurityEvent.actor_id == operator_id,
            )
        ).all()
        assert len(owner_events) == 1
        assert len(sep_events) == 1

    # Second run is a no-op and reports already_separated.
    with AuditSession(runtime) as db:
        again = separation.separate_server_admin(db, new_owner_email=second_email, check=False)
    assert again.status == "already_separated"
    with Session(owner) as db:
        assert int(db.scalar(select(func.count()).select_from(SecurityEvent).where(
            SecurityEvent.org_id == org_id,
            SecurityEvent.event_type == "organization.owner_changed",
        )) or 0) == 1

    # Cloud startup now passes.
    monkeypatch.setattr(startup, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    startup.require_separated_server_admin(runtime)


def test_separation_refuses_expiring_new_owner_and_last_admin_in_other_org(
    pilot_world: dict[str, object],
) -> None:
    owner: Engine = pilot_world["owner"]  # type: ignore[assignment]
    runtime: Engine = pilot_world["runtime"]  # type: ignore[assignment]
    operator_id: UUID = pilot_world["operator_id"]  # type: ignore[assignment]
    second_id: UUID = pilot_world["second_id"]  # type: ignore[assignment]
    second_email: str = pilot_world["second_email"]  # type: ignore[assignment]
    org_id: UUID = pilot_world["org_id"]  # type: ignore[assignment]
    other_org_id = uuid7()
    now = datetime.now(UTC)

    with Session(owner) as db:
        second_membership = db.scalars(
            select(Membership).where(Membership.org_id == org_id, Membership.user_id == second_id)
        ).one()
        second_membership.expires_at = now + timedelta(days=5)
        db.commit()
    try:
        with AuditSession(runtime) as db:
            with pytest.raises(separation.SeparationError) as expiring:
                separation.separate_server_admin(db, new_owner_email=second_email, check=True)
            db.rollback()
        assert expiring.value.code == "new_owner_not_administrator"
    finally:
        with Session(owner) as db:
            second_membership = db.scalars(
                select(Membership).where(
                    Membership.org_id == org_id, Membership.user_id == second_id
                )
            ).one()
            second_membership.expires_at = None
            db.commit()

    try:
        with Session(owner) as db:
            db.add(
                WorkspaceProfile(
                    id=other_org_id,
                    slug=f"other-{other_org_id.hex[-10:]}",
                    display_name="Other Org",
                    owner_user_id=second_id,
                    timezone="UTC",
                    locale="en-US",
                )
            )
            db.flush()
            db.add(
                Membership(
                    org_id=other_org_id,
                    user_id=operator_id,
                    role=UserRole.ADMIN.value,
                    status=UserStatus.ACTIVE.value,
                    invitation_sent_at=now - timedelta(days=2),
                    invitation_accepted_at=now - timedelta(days=1),
                )
            )
            db.commit()

        for check in (True, False):
            with AuditSession(runtime) as db:
                with pytest.raises(separation.SeparationError) as last_admin:
                    separation.separate_server_admin(db, new_owner_email=second_email, check=check)
                db.rollback()
            assert last_admin.value.code == "last_administrator"
    finally:
        with Session(owner) as db:
            db.execute(delete(Membership).where(Membership.org_id == other_org_id))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == other_org_id))
            db.commit()

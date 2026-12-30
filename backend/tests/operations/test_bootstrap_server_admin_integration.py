"""PostgreSQL tests for cloud first-account bootstrap (docs/specs/cloud-permissions.md PC-6)."""

import os
from collections.abc import Iterator
from datetime import UTC, datetime
from threading import Event, Thread
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.integrations.supabase_auth import ProviderUser
from app.systems.access.identity.models import IdentityMfaObservation
from app.systems.access.users.models import Membership, PlatformOperator, User, UserRole, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.boards.models import Board
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.designs.models import SandboxDocument
from operations import bootstrap_admin as bootstrap
from tests.conftest import guarded_create_engine
from tests.organization_scope_support import in_context
from tests.race_support import WAIT, backend_pid, wait_until_waiting

pytestmark = pytest.mark.integration


def _cloud_settings() -> SimpleNamespace:
    return SimpleNamespace(
        environment="test",
        deployment_mode="cloud",
        database_url=os.environ["TEST_DATABASE_URL"],
    )


def _provider(identities: dict[UUID, ProviderUser]) -> Mock:
    client = Mock()
    client.get_admin_user.side_effect = lambda pid: identities[pid]
    return client


@pytest.fixture
def cloud_installation(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[Engine, Engine, list[UUID], list[UUID]]]:
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    try:
        runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
        try:
            monkeypatch.setattr(bootstrap, "get_engine", lambda: runtime)
            saved_operators: list[dict[str, object]] = []
            created_users: list[UUID] = []
            created_orgs: list[UUID] = []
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
                        db.commit()
                yield owner, runtime, created_users, created_orgs
            finally:
                with Session(owner) as db:
                    if created_users:
                        db.execute(delete(Membership).where(Membership.user_id.in_(created_users)))
                        db.execute(
                            delete(PlatformOperator).where(
                                PlatformOperator.user_id.in_(created_users)
                            )
                        )
                        db.execute(
                            delete(AuditLog).where(
                                AuditLog.entity_type == "users",
                                AuditLog.entity_id.in_(created_users),
                            )
                        )
                        db.execute(delete(User).where(User.id.in_(created_users)))
                    if created_orgs:
                        db.execute(
                            delete(Membership).where(Membership.org_id.in_(created_orgs))
                        )
                        db.execute(delete(Board).where(Board.org_id.in_(created_orgs)))
                        db.execute(
                            delete(SandboxDocument).where(SandboxDocument.org_id.in_(created_orgs))
                        )
                        db.execute(delete(AuditLog).where(AuditLog.org_id.in_(created_orgs)))
                        db.execute(
                            delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(created_orgs))
                        )
                    db.execute(delete(PlatformOperator))
                    if saved_operators:
                        db.execute(PlatformOperator.__table__.insert(), saved_operators)
                    db.commit()
        finally:
            runtime.dispose()
    finally:
        owner.dispose()


def test_cloud_bootstrap_creates_only_active_operator_and_refuses_second(
    cloud_installation: tuple[Engine, Engine, list[UUID], list[UUID]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, _runtime, created_users, _created_orgs = cloud_installation
    first_pid, second_pid = uuid7(), uuid7()
    first = InvitationCreate(
        email=f"cloud-op-{uuid7().hex}@example.test", username=f"cloud_op_{uuid7().hex[-10:]}"
    )
    second = InvitationCreate(
        email=f"cloud-op2-{uuid7().hex}@example.test", username=f"cloud_op2_{uuid7().hex[-10:]}"
    )
    identities = {
        first_pid: ProviderUser(first_pid, None, first.email, email_confirmed_at=datetime.now(UTC)),
        second_pid: ProviderUser(
            second_pid, None, second.email, email_confirmed_at=datetime.now(UTC)
        ),
    }
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: _provider(identities))
    with Session(owner) as db:
        orgs_before = int(db.scalar(select(func.count()).select_from(WorkspaceProfile)) or 0)
        boards_before = int(db.scalar(select(func.count()).select_from(Board)) or 0)
        docs_before = int(db.scalar(select(func.count()).select_from(SandboxDocument)) or 0)

    result = bootstrap._provision(_cloud_settings(), first, provider_user_id=first_pid)
    created_users.append(result.user_id)

    assert result.org_id is None and result.slug is None
    assert result.status == UserStatus.ACTIVE.value
    with Session(owner) as db:
        user = db.get(User, result.user_id)
        assert user is not None and user.supabase_user_id == first_pid
        assert user.status == UserStatus.ACTIVE.value
        assert db.get(IdentityMfaObservation, result.user_id) is not None
        memberships = db.scalars(
            select(Membership).where(Membership.user_id == result.user_id)
        ).all()
        assert memberships == []
        assert int(db.scalar(select(func.count()).select_from(PlatformOperator)) or 0) == 1
        assert int(db.scalar(select(func.count()).select_from(WorkspaceProfile)) or 0) == (
            orgs_before
        )
        assert int(db.scalar(select(func.count()).select_from(Board)) or 0) == boards_before
        assert int(db.scalar(select(func.count()).select_from(SandboxDocument)) or 0) == docs_before

    again = bootstrap._provision(_cloud_settings(), first, provider_user_id=first_pid)
    assert again.user_id == result.user_id and again.status == UserStatus.ACTIVE.value

    with pytest.raises(bootstrap.BootstrapError, match="server admin"):
        bootstrap._provision(_cloud_settings(), second, provider_user_id=second_pid)
    with Session(owner) as db:
        assert int(db.scalar(select(func.count()).select_from(PlatformOperator)) or 0) == 1
        assert db.scalar(select(User.id).where(User.email == second.email)) is None


def test_cloud_bootstrap_concurrent_runs_create_exactly_one_operator(
    cloud_installation: tuple[Engine, Engine, list[UUID], list[UUID]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, _runtime, created_users, _created_orgs = cloud_installation
    first_pid, second_pid = uuid7(), uuid7()
    first = InvitationCreate(
        email=f"race-a-{uuid7().hex}@example.test", username=f"race_a_{uuid7().hex[-10:]}"
    )
    second = InvitationCreate(
        email=f"race-b-{uuid7().hex}@example.test", username=f"race_b_{uuid7().hex[-10:]}"
    )
    identities = {
        first_pid: ProviderUser(first_pid, None, first.email, email_confirmed_at=datetime.now(UTC)),
        second_pid: ProviderUser(
            second_pid, None, second.email, email_confirmed_at=datetime.now(UTC)
        ),
    }
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: _provider(identities))

    first_locked, release_first = Event(), Event()
    waiter_pid: list[int] = []
    original_init = bootstrap.initialize_observation
    original_validate = bootstrap._validate_schema

    def pause_first(db: Session, user_id: UUID) -> None:
        original_init(db, user_id)
        if not first_locked.is_set():
            first_locked.set()
            assert release_first.wait(WAIT)

    def note_second(db: Session) -> None:
        if first_locked.is_set() and not waiter_pid:
            waiter_pid.append(backend_pid(db))
        original_validate(db)

    monkeypatch.setattr(bootstrap, "initialize_observation", pause_first)
    monkeypatch.setattr(bootstrap, "_validate_schema", note_second)
    outcomes: dict[str, object] = {}

    def run(invitation: InvitationCreate, pid: UUID) -> None:
        try:
            outcomes[invitation.email] = bootstrap._provision(
                _cloud_settings(), invitation, provider_user_id=pid
            )
        except bootstrap.BootstrapError as error:
            outcomes[invitation.email] = error

    threads = [
        Thread(target=in_context(run), args=(first, first_pid)),
        Thread(target=in_context(run), args=(second, second_pid)),
    ]
    try:
        threads[0].start()
        assert first_locked.wait(WAIT)
        threads[1].start()
        wait_until_waiting(owner, waiter_pid, while_running=threads[1])
    finally:
        release_first.set()
        for thread in threads:
            thread.join(WAIT)
    assert not any(thread.is_alive() for thread in threads)

    for outcome in outcomes.values():
        if isinstance(outcome, bootstrap.BootstrapResult):
            created_users.append(outcome.user_id)
    assert isinstance(outcomes[first.email], bootstrap.BootstrapResult)
    assert isinstance(outcomes[second.email], bootstrap.BootstrapError)
    with Session(owner) as db:
        assert int(db.scalar(select(func.count()).select_from(PlatformOperator)) or 0) == 1


def test_cloud_bootstrap_refuses_member_email(
    cloud_installation: tuple[Engine, Engine, list[UUID], list[UUID]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner, _runtime, created_users, created_orgs = cloud_installation
    provider_id = uuid7()
    org_id, member_id = uuid7(), uuid7()
    email = f"member-{uuid7().hex}@example.test"
    username = f"member_{uuid7().hex[-10:]}"
    created_orgs.append(org_id)
    created_users.append(member_id)
    with Session(owner) as db:
        db.add(
            WorkspaceProfile(
                id=org_id,
                slug=f"cloud-mem-{org_id.hex[-10:]}",
                display_name="Existing Org",
                timezone="UTC",
                locale="en-US",
            )
        )
        db.add(
            User(
                id=member_id,
                email=email,
                username=username,
                status=UserStatus.ACTIVE.value,
                supabase_user_id=provider_id,
            )
        )
        db.flush()
        db.add(
            Membership(
                org_id=org_id,
                user_id=member_id,
                role=UserRole.MEMBER.value,
                status=UserStatus.ACTIVE.value,
            )
        )
        db.commit()

    identities = {
        provider_id: ProviderUser(provider_id, None, email, email_confirmed_at=datetime.now(UTC))
    }
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: _provider(identities))

    with pytest.raises(
        bootstrap.BootstrapError, match="Server admin bootstrap identity is unavailable"
    ):
        bootstrap._provision(
            _cloud_settings(),
            InvitationCreate(email=email, username=username),
            provider_user_id=provider_id,
        )

    with Session(owner) as db:
        assert int(db.scalar(select(func.count()).select_from(PlatformOperator)) or 0) == 0

"""Unit and PostgreSQL tests for elevated cloud server admin recovery."""

from contextlib import suppress
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.systems.access.identity.server_admin_recovery as recovery
from app.core.database.session import AuditSession
from app.core.integrations.supabase_auth import ProviderUser, SupabaseAuthUnavailable
from app.systems.access.identity.models import IdentityMfaObservation, IdentitySession
from app.systems.access.identity.server_admin_recovery import (
    ServerAdminRecoveryError,
    recover_server_admin,
)
from app.systems.access.users.models import PlatformOperator, User, UserStatus
from app.systems.manage.audit.models import SecurityEvent, SecurityEventOutcome
from app.systems.manage.audit.security_events import SecurityEventPersistenceError


def _operator_user(*, status: str = UserStatus.ACTIVE.value) -> User:
    return User(
        id=uuid7(),
        email="server-admin@example.test",
        username="server-admin",
        supabase_user_id=uuid7(),
        status=status,
    )


@pytest.fixture
def context(monkeypatch: pytest.MonkeyPatch):
    user = _operator_user()
    sessions = [
        IdentitySession(
            id=uuid7(),
            user_id=user.id,
            refresh_token_digest="digest",
            csrf_token_digest="csrf",
            expires_at=datetime.now(UTC) + timedelta(days=7),
        )
    ]
    operator_ids = [user.id]
    from app.systems.access.device_recovery.models import (
        IdentityRecoveryCode,
        IdentityRecoveryWait,
    )

    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = lambda query: (
        None
        if query.column_descriptions[0]["entity"] in (IdentityMfaObservation, IdentityRecoveryWait)
        else user
    )

    def scalars_side_effect(query):
        entity = query.column_descriptions[0]["entity"]
        if getattr(entity, "class_", entity) is PlatformOperator or "user_id" in str(entity):
            return Mock(all=lambda: list(operator_ids))
        if getattr(entity, "class_", entity) is IdentityRecoveryCode:
            return Mock(all=lambda: [])
        return list(sessions)

    db.scalars.side_effect = scalars_side_effect
    client = Mock()
    client.get_admin_user.return_value = ProviderUser(user.supabase_user_id, None, user.email)
    client.admin_list_factors.side_effect = [[uuid7()], []]
    events: list[tuple[object, object]] = []
    steps: list[str] = []

    def record_tx(_db, event, *, org_id):
        assert org_id is None
        events.append((event, org_id))
        steps.append(f"event:{event.outcome}")

    def record_committed(event, *, org_id):
        assert org_id is None
        events.append((event, org_id))
        steps.append(f"event:{event.outcome}")

    db.commit.side_effect = lambda: steps.append("commit")
    client.admin_delete_factor.side_effect = lambda *_a: steps.append("delete_factor")
    client.request_recovery.side_effect = lambda _email: steps.append("request_recovery")
    monkeypatch.setattr(
        recovery,
        "set_password_by_administrator",
        lambda *_a: steps.append("set_password"),
    )
    monkeypatch.setattr(
        recovery, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud")
    )
    monkeypatch.setattr(recovery, "get_supabase_auth_client", lambda: client)
    monkeypatch.setattr(recovery, "append_security_event", record_tx)
    monkeypatch.setattr(recovery, "append_committed_security_event", record_committed)
    return SimpleNamespace(
        db=db,
        user=user,
        operator_ids=operator_ids,
        sessions=sessions,
        client=client,
        events=events,
        steps=steps,
    )


@pytest.mark.parametrize("local,elevated", [(False, True), (True, False)])
def test_refuses_nonlocal_or_non_elevated_call(context, local: bool, elevated: bool) -> None:
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=local, elevated=elevated)
    assert caught.value.sessions_revoked is False
    context.db.scalar.assert_not_called()
    context.db.commit.assert_not_called()
    context.client.get_admin_user.assert_not_called()


def test_refuses_when_deployment_mode_is_not_cloud(context, monkeypatch) -> None:
    monkeypatch.setattr(
        recovery, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is False
    context.db.scalar.assert_not_called()
    context.client.get_admin_user.assert_not_called()


@pytest.mark.parametrize("count", [0, 2])
def test_refuses_when_operator_count_is_not_one(context, count: int) -> None:
    context.operator_ids[:] = [uuid7() for _ in range(count)]
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is False
    context.db.commit.assert_not_called()
    context.client.get_admin_user.assert_not_called()


@pytest.mark.parametrize(
    "field,value",
    [
        ("status", UserStatus.DISABLED.value),
        ("status", UserStatus.PENDING.value),
        ("is_deleted", True),
        ("supabase_user_id", None),
    ],
)
def test_refuses_inactive_or_unbound_operator(context, field: str, value: object) -> None:
    setattr(context.user, field, value)
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is False
    context.db.commit.assert_not_called()
    context.client.get_admin_user.assert_not_called()


@pytest.mark.parametrize("mismatch", ["id", "email", "ban"])
def test_refuses_mismatched_or_ineligible_provider_account(context, mismatch: str) -> None:
    context.client.get_admin_user.return_value = ProviderUser(
        uuid7() if mismatch == "id" else context.user.supabase_user_id,
        datetime.now(UTC) + timedelta(days=1) if mismatch == "ban" else None,
        "other@example.test" if mismatch == "email" else context.user.email,
    )
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is False
    context.db.commit.assert_not_called()
    context.client.admin_list_factors.assert_not_called()
    context.client.request_recovery.assert_not_called()


def test_recovers_in_order_without_organization_and_revokes_late_sessions(context) -> None:
    late_session = IdentitySession(
        id=uuid7(),
        user_id=context.user.id,
        refresh_token_digest="late",
        csrf_token_digest="late",
    )

    def delete_and_login(*_args):
        context.steps.append("delete_factor")
        context.sessions.append(late_session)

    context.client.admin_delete_factor.side_effect = delete_and_login

    result = recover_server_admin(context.db, local_invocation=True, elevated=True)

    assert result.user_id == context.user.id
    assert all(session.revoked_at is not None for session in context.sessions)
    context.client.admin_delete_factor.assert_called_once()
    context.client.request_recovery.assert_called_once_with(context.user.email)
    assert context.steps == [
        "event:attempt",
        "commit",
        "set_password",
        "delete_factor",
        "commit",
        "commit",
        "request_recovery",
        "event:success",
    ]
    assert [event.event_type for event, _ in context.events] == [
        "identity.server_admin_recovery",
        "identity.server_admin_recovery",
    ]
    assert [event.outcome for event, _ in context.events] == [
        SecurityEventOutcome.ATTEMPT,
        SecurityEventOutcome.SUCCESS,
    ]
    assert context.events[0][0].operation_id == context.events[1][0].operation_id
    assert all(org_id is None for _, org_id in context.events)
    assert context.user.email not in str(context.events)


def test_first_commit_failure_writes_failure_and_skips_provider_effects(context) -> None:
    context.db.commit.side_effect = SQLAlchemyError("private database error")
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is None
    assert caught.value.provider_factors_cleared is False
    assert caught.value.recovery_email_requested is False
    assert "private" not in str(caught.value)
    assert context.events[-1][0].outcome == SecurityEventOutcome.FAILURE
    assert context.events[-1][1] is None
    context.client.admin_list_factors.assert_not_called()
    context.client.request_recovery.assert_not_called()


def test_remaining_factor_writes_partial_and_skips_recovery_email(context) -> None:
    context.client.admin_list_factors.side_effect = [[uuid7()], [uuid7()]]
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is True
    assert caught.value.provider_factors_cleared is False
    assert caught.value.recovery_email_requested is False
    assert context.events[-1][0].outcome == SecurityEventOutcome.PARTIAL
    context.client.request_recovery.assert_not_called()


def test_factor_delete_failure_writes_partial_and_skips_recovery_email(context) -> None:
    context.client.admin_delete_factor.side_effect = SupabaseAuthUnavailable("private provider")
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is True
    assert caught.value.provider_factors_cleared is None
    assert caught.value.recovery_email_requested is False
    assert "private" not in str(caught.value)
    assert context.events[-1][0].outcome == SecurityEventOutcome.PARTIAL
    context.client.request_recovery.assert_not_called()


def test_recovery_email_failure_writes_partial_with_cleared_factors(context) -> None:
    context.client.request_recovery.side_effect = SupabaseAuthUnavailable("private smtp")
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is True
    assert caught.value.provider_factors_cleared is True
    assert caught.value.recovery_email_requested is None
    assert "private" not in str(caught.value)
    assert context.events[-1][0].outcome == SecurityEventOutcome.PARTIAL


def test_final_event_failure_reports_completed_email_and_partial(context, monkeypatch) -> None:
    seen: list[SecurityEventOutcome] = []

    def fail_success_only(event, *, org_id):
        assert org_id is None
        seen.append(event.outcome)
        if event.outcome == SecurityEventOutcome.SUCCESS:
            raise SecurityEventPersistenceError("private db")

    monkeypatch.setattr(recovery, "append_committed_security_event", fail_success_only)
    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)
    assert caught.value.sessions_revoked is True
    assert caught.value.provider_factors_cleared is True
    assert caught.value.recovery_email_requested is True
    assert seen == [SecurityEventOutcome.SUCCESS, SecurityEventOutcome.PARTIAL]


@pytest.mark.integration
def test_server_admin_recovery_works_without_any_membership_on_postgres(
    integration_owner_db: Session,
    monkeypatch: pytest.MonkeyPatch,
    request,
) -> None:
    from app.core.config import get_settings

    engine = integration_owner_db.get_bind().engine
    db = AuditSession(engine)
    db.info.update(integration_owner_db.info)
    user_id = uuid7()
    provider_id = uuid7()
    email = f"server-admin-{user_id}@example.test"

    def cleanup():
        with suppress(Exception):
            db.rollback()
        with suppress(Exception):
            db.close()
        with Session(engine) as restore:
            restore.execute(delete(SecurityEvent).where(SecurityEvent.subject_id == user_id))
            restore.execute(delete(PlatformOperator).where(PlatformOperator.user_id == user_id))
            restore.execute(delete(IdentitySession).where(IdentitySession.user_id == user_id))
            restore.execute(
                delete(IdentityMfaObservation).where(IdentityMfaObservation.user_id == user_id)
            )
            restore.execute(delete(User).where(User.id == user_id))
            restore.commit()

    request.addfinalizer(cleanup)
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")

    existing = list(db.scalars(select(PlatformOperator)).all())
    assert existing == [], "Integration fixture must have no pre-existing platform operator"

    user = User(
        id=user_id,
        email=email,
        username=f"server-admin-{user_id.hex[:12]}",
        supabase_user_id=provider_id,
        status=UserStatus.ACTIVE.value,
    )
    db.add(user)
    db.flush()
    db.add(PlatformOperator(user_id=user_id))
    db.add(
        IdentityMfaObservation(
            user_id=user_id,
            observed_provider_user_id=provider_id,
            verified_totp=True,
            observed_at=datetime.now(UTC) - timedelta(minutes=1),
        )
    )
    old_session = IdentitySession(
        id=uuid7(),
        user_id=user_id,
        refresh_token_digest=str(uuid7()),
        csrf_token_digest="server-admin-old-csrf",
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    late_session = IdentitySession(
        id=uuid7(),
        user_id=user_id,
        refresh_token_digest=str(uuid7()),
        csrf_token_digest="server-admin-late-csrf",
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    old_session_id, late_session_id = old_session.id, late_session.id
    db.add(old_session)
    db.commit()

    factor_ids = [uuid7()]

    def delete_factor(_provider_id, factor_id):
        assert not db.in_transaction()
        with Session(engine) as concurrent:
            concurrent.add(late_session)
            concurrent.commit()
        factor_ids.remove(factor_id)

    client = Mock(
        get_admin_user=Mock(
            side_effect=lambda uid: ProviderUser(uid, None, email)
        ),
        admin_list_factors=Mock(side_effect=lambda _uid: list(factor_ids)),
        admin_delete_factor=Mock(side_effect=delete_factor),
        request_recovery=Mock(side_effect=lambda target: assert_not_in_tx(db, target, email)),
    )
    monkeypatch.setattr(recovery, "get_supabase_auth_client", lambda: client)
    monkeypatch.setattr(
        recovery,
        "set_password_by_administrator",
        lambda _client, uid, password: assert_not_in_tx(db, str(uid), str(provider_id))
        or assert_password_policy(password),
    )

    result = recover_server_admin(db, local_invocation=True, elevated=True)

    assert result.user_id == user_id
    assert factor_ids == []
    client.request_recovery.assert_called_once_with(email)
    db.expire_all()
    recovered_user = db.get(User, user_id)
    assert recovered_user is not None and recovered_user.tokens_valid_after is not None
    assert db.get(IdentitySession, old_session_id).revoked_at is not None
    assert db.get(IdentitySession, late_session_id).revoked_at is not None
    observation = db.get(IdentityMfaObservation, user_id)
    assert observation is not None and observation.verified_totp is False
    events = list(
        db.scalars(
            select(SecurityEvent).where(
                SecurityEvent.subject_id == user_id,
                SecurityEvent.event_type == "identity.server_admin_recovery",
            )
        )
    )
    assert {event.outcome for event in events} == {"attempt", "success"}
    assert all(event.org_id is None for event in events)
    assert len({event.operation_id for event in events}) == 1


def assert_not_in_tx(db: Session, target: str, expected: str) -> None:
    assert not db.in_transaction()
    assert target == expected


def assert_password_policy(password: str) -> None:
    assert 12 <= len(password.encode("utf-8")) <= 72
    assert any(ch.isupper() for ch in password)
    assert any(ch.islower() for ch in password)
    assert any(ch.isdigit() for ch in password)
    assert any(not ch.isalnum() for ch in password)


def test_recovery_replaces_password_and_sets_cutoff_before_factor_delete(
    context, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: old provider password or pre-recovery JWT stays valid during recovery (X1).
    passwords: list[str] = []
    commit_cutoffs: list[datetime | None] = []
    context.db.commit.side_effect = lambda: (
        context.steps.append("commit"),
        commit_cutoffs.append(context.user.tokens_valid_after),
    )

    def fake_set_password(provider, provider_id, password: str) -> None:
        assert provider is context.client
        assert provider_id == context.user.supabase_user_id
        passwords.append(password)
        context.steps.append("set_password")

    monkeypatch.setattr(recovery, "set_password_by_administrator", fake_set_password, raising=False)
    before = datetime.now(UTC)

    result = recover_server_admin(context.db, local_invocation=True, elevated=True)

    assert result.user_id == context.user.id
    assert len(passwords) == 1
    secret = passwords[0]
    assert 12 <= len(secret.encode("utf-8")) <= 72
    assert any(ch.isupper() for ch in secret)
    assert any(ch.islower() for ch in secret)
    assert any(ch.isdigit() for ch in secret)
    assert any(not ch.isalnum() for ch in secret)
    assert secret not in repr(result)
    assert secret not in repr(context.events)
    assert commit_cutoffs[0] is not None and commit_cutoffs[0] >= before
    assert context.steps.index("set_password") < context.steps.index("delete_factor")
    assert context.steps.index("commit") < context.steps.index("set_password")


def test_recovery_password_failure_stops_before_factors_and_rerun_succeeds(
    context, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: factor deletion proceeds after password replacement fails, or rerun cannot finish (X1).
    seen: list[str] = []

    def fail_then_succeed(_provider, _provider_id, password: str) -> None:
        seen.append(password)
        context.steps.append("set_password")
        if len(seen) == 1:
            raise SupabaseAuthUnavailable("private password error")

    monkeypatch.setattr(recovery, "set_password_by_administrator", fail_then_succeed, raising=False)

    with pytest.raises(ServerAdminRecoveryError) as caught:
        recover_server_admin(context.db, local_invocation=True, elevated=True)

    assert caught.value.sessions_revoked is True
    assert caught.value.provider_factors_cleared is False
    assert caught.value.recovery_email_requested is False
    assert "rerun recovery" in str(caught.value)
    assert "private" not in str(caught.value)
    assert seen and seen[0] not in str(caught.value)
    assert seen[0] not in repr(context.events)
    assert context.events[-1][0].outcome == SecurityEventOutcome.PARTIAL
    context.client.admin_list_factors.assert_not_called()
    context.client.admin_delete_factor.assert_not_called()
    context.client.request_recovery.assert_not_called()

    context.client.admin_list_factors.side_effect = [[uuid7()], []]
    result = recover_server_admin(context.db, local_invocation=True, elevated=True)

    assert result.user_id == context.user.id
    assert len(seen) == 2 and seen[0] != seen[1]
    assert context.events[-1][0].outcome == SecurityEventOutcome.SUCCESS

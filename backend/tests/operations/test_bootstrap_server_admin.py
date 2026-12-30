"""Unit tests for cloud-mode first-account bootstrap (docs/specs/cloud-permissions.md PC-6)."""

import io
import json
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from uuid6 import uuid7

from app.core.integrations.supabase_auth import ProviderUser
from app.systems.access.users.models import PlatformOperator, User, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.manage.workspace.models import PlatformSettings
from operations import bootstrap_admin as bootstrap

ADMIN_EMAIL = "operator@example.test"
ADMIN_USERNAME = "server_admin"
SETUP_PASSWORD = "Cloud server " + 'pa$$ "q" #x'


class _Stdin(io.StringIO):
    def isatty(self) -> bool:
        return False


def _cloud_settings() -> SimpleNamespace:
    return SimpleNamespace(
        environment="production",
        deployment_mode="cloud",
        database_url="postgresql+psycopg://slateops_runtime@db/x",
    )


def _confirmed_provider(provider_id, email: str = ADMIN_EMAIL) -> ProviderUser:
    return ProviderUser(provider_id, None, email, email_confirmed_at="2026-12-30T00:00:00Z")


@pytest.fixture
def cloud_job(monkeypatch: pytest.MonkeyPatch) -> Mock:
    monkeypatch.setenv("SLATEOPS_ENV_SOURCE", "process")
    monkeypatch.setenv("ADMIN_EMAIL", ADMIN_EMAIL)
    monkeypatch.setenv("ADMIN_USERNAME", ADMIN_USERNAME)
    monkeypatch.setenv("SLATEOPS_RUN_ID", "install-20261230T000000Z-a1b2c3")
    monkeypatch.setattr(bootstrap.sys, "stdin", _Stdin(SETUP_PASSWORD + "\n"))
    monkeypatch.setattr(bootstrap, "get_settings", _cloud_settings)
    monkeypatch.setattr(bootstrap, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(bootstrap, "assert_provider_instance", lambda *_args, **_kwargs: None)
    accounts = Mock()
    monkeypatch.setattr(bootstrap, "admin_accounts", accounts)
    return accounts


def test_cloud_bootstrap_requires_password_stdin(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], cloud_job: Mock
) -> None:
    # Catches cloud bootstrap attempting an organization-bound invitation flow.
    monkeypatch.setattr(bootstrap, "_provision", lambda *_args, **_kwargs: pytest.fail(
        "cloud bootstrap proceeded without --password-stdin"
    ))

    with pytest.raises(SystemExit) as exited:
        bootstrap.main(["--confirm", "--json"])

    assert exited.value.code == 2
    assert capsys.readouterr().out.splitlines() == ['{"code":"bootstrap_refused"}']
    assert cloud_job.mock_calls == []


def test_cloud_bootstrap_creates_active_operator_without_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Catches creating an org, membership, board, or sandbox doc for a cloud server admin.
    provider_id = uuid7()
    invitation = InvitationCreate(email=ADMIN_EMAIL, username=ADMIN_USERNAME)
    client = Mock()
    client.get_admin_user.return_value = _confirmed_provider(provider_id)
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: client)

    added: list[object] = []
    database = MagicMock()
    database.__enter__.return_value = database
    database.add.side_effect = added.append
    database.flush.side_effect = lambda: [
        setattr(obj, "id", uuid7())
        for obj in added
        if getattr(obj, "id", None) is None and isinstance(obj, User)
    ]
    database.scalar.side_effect = [
        None,  # _validate_schema
        PlatformSettings(),  # lock PlatformSettings
        None,  # matching email
        None,  # matching username
    ]
    database.scalars.return_value.all.return_value = []  # no PlatformOperator rows
    monkeypatch.setattr(bootstrap, "AuditSession", lambda _: database)
    monkeypatch.setattr(bootstrap, "get_engine", lambda: object())
    observed: list[object] = []
    monkeypatch.setattr(
        bootstrap, "initialize_observation", lambda _db, uid: observed.append(uid)
    )
    monkeypatch.setattr(bootstrap, "provision", lambda *_args, **_kwargs: pytest.fail(
        "cloud bootstrap must not call create_organization.provision"
    ))

    result = bootstrap._provision(
        _cloud_settings(), invitation, provider_user_id=provider_id
    )

    assert result.org_id is None and result.slug is None
    assert result.status == UserStatus.ACTIVE.value
    assert result.email == ADMIN_EMAIL and result.username == ADMIN_USERNAME
    users = [obj for obj in added if isinstance(obj, User)]
    operators = [obj for obj in added if isinstance(obj, PlatformOperator)]
    assert len(users) == 1 and len(operators) == 1
    assert users[0].id.version == 4
    assert result.user_id == users[0].id
    assert users[0].status == UserStatus.ACTIVE.value
    assert users[0].supabase_user_id == provider_id
    assert operators[0].user_id == users[0].id
    assert observed == [users[0].id]
    assert len(added) == 2
    database.commit.assert_called_once()


def test_cloud_bootstrap_refuses_when_another_operator_exists(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Catches creating a second server admin in cloud mode (R5, PC-6).
    provider_id = uuid7()
    other_operator = PlatformOperator(user_id=uuid7())
    invitation = InvitationCreate(email=ADMIN_EMAIL, username=ADMIN_USERNAME)
    client = Mock()
    client.get_admin_user.return_value = _confirmed_provider(provider_id)
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: client)

    database = MagicMock()
    database.__enter__.return_value = database
    database.scalar.side_effect = [None, PlatformSettings(), None, None]
    database.scalars.return_value.all.return_value = [other_operator]
    monkeypatch.setattr(bootstrap, "AuditSession", lambda _: database)
    monkeypatch.setattr(bootstrap, "get_engine", lambda: object())

    with pytest.raises(bootstrap.BootstrapError, match="server admin"):
        bootstrap._provision(_cloud_settings(), invitation, provider_user_id=provider_id)

    database.add.assert_not_called()
    database.commit.assert_not_called()


def test_cloud_bootstrap_refuses_email_that_belongs_to_a_member(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Catches promoting an organization member into the cloud server admin.
    provider_id = uuid7()
    member = SimpleNamespace(
        id=uuid7(),
        email=ADMIN_EMAIL,
        username=ADMIN_USERNAME,
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
        supabase_user_id=provider_id,
    )
    invitation = InvitationCreate(email=ADMIN_EMAIL, username=ADMIN_USERNAME)
    client = Mock()
    client.get_admin_user.return_value = _confirmed_provider(provider_id)
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: client)

    database = MagicMock()
    database.__enter__.return_value = database
    database.scalar.side_effect = [
        None,  # _validate_schema
        PlatformSettings(),  # lock PlatformSettings
        member,  # matching email
        member,  # matching username
        uuid7(),  # existing non-deleted Membership row
    ]
    database.scalars.return_value.all.return_value = []
    monkeypatch.setattr(bootstrap, "AuditSession", lambda _: database)
    monkeypatch.setattr(bootstrap, "get_engine", lambda: object())

    with pytest.raises(
        bootstrap.BootstrapError, match="Server admin bootstrap identity is unavailable"
    ):
        bootstrap._provision(_cloud_settings(), invitation, provider_user_id=provider_id)

    database.add.assert_not_called()
    database.commit.assert_not_called()


@pytest.mark.parametrize("bound_to_provider", [False, True])
def test_cloud_bootstrap_refuses_and_never_adopts_existing_user_without_operator(
    monkeypatch: pytest.MonkeyPatch, bound_to_provider: bool
) -> None:
    # Break: cloud bootstrap adopts an existing User when no server admin exists (X4).
    provider_id = uuid7()
    existing = SimpleNamespace(
        id=uuid7(),
        email=ADMIN_EMAIL,
        username=ADMIN_USERNAME,
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
        supabase_user_id=provider_id if bound_to_provider else None,
    )
    invitation = InvitationCreate(email=ADMIN_EMAIL, username=ADMIN_USERNAME)
    client = Mock()
    client.get_admin_user.return_value = _confirmed_provider(provider_id)
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: client)

    database = MagicMock()
    database.__enter__.return_value = database
    database.scalar.side_effect = [
        None,  # _validate_schema
        PlatformSettings(),  # lock PlatformSettings
        existing,  # matching email
        existing,  # matching username
        None,  # no membership row
    ]
    database.scalars.return_value.all.return_value = []
    monkeypatch.setattr(bootstrap, "AuditSession", lambda _: database)
    monkeypatch.setattr(bootstrap, "get_engine", lambda: object())

    with pytest.raises(
        bootstrap.BootstrapError, match="Server admin bootstrap identity is unavailable"
    ):
        bootstrap._provision(_cloud_settings(), invitation, provider_user_id=provider_id)

    assert existing.supabase_user_id == (provider_id if bound_to_provider else None)
    database.add.assert_not_called()
    database.commit.assert_not_called()


def test_cloud_bootstrap_main_refuses_second_operator_before_calling_auth(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], cloud_job: Mock
) -> None:
    # Catches leaking a created Auth account when a server admin already exists.
    monkeypatch.setattr(
        bootstrap,
        "_cloud_precheck",
        Mock(side_effect=bootstrap.BootstrapError("A server admin already exists")),
    )

    with pytest.raises(SystemExit) as exited:
        bootstrap.main(["--confirm", "--json", "--password-stdin"])

    assert exited.value.code == 2
    assert capsys.readouterr().out.splitlines() == ['{"code":"bootstrap_refused"}']
    assert cloud_job.mock_calls == []


def test_cloud_bootstrap_main_rerun_for_same_active_operator_returns_already_active(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], cloud_job: Mock
) -> None:
    # Catches failing or calling Auth again when rerunning cloud bootstrap for the same admin.
    bound = uuid7()
    user_id = uuid7()
    monkeypatch.setattr(bootstrap, "_cloud_precheck", Mock(return_value=None))
    monkeypatch.setattr(bootstrap, "_active_provider_id", lambda _inv: bound)
    provision_mock = Mock(
        return_value=bootstrap.BootstrapResult(
            user_id, ADMIN_EMAIL, ADMIN_USERNAME, UserStatus.ACTIVE.value, None, None
        )
    )
    monkeypatch.setattr(bootstrap, "_provision", provision_mock)

    bootstrap.main(["--confirm", "--json", "--password-stdin"])

    assert cloud_job.mock_calls == []
    assert provision_mock.call_args.kwargs["check_provider"] is False
    output = capsys.readouterr()
    assert output.out.splitlines() == [
        json.dumps({"result": "already_active"}, separators=(",", ":"))
    ]
    for private in (ADMIN_EMAIL, ADMIN_USERNAME, SETUP_PASSWORD, str(user_id)):
        assert private not in output.out + output.err


def test_cloud_bootstrap_human_output_omits_org_fields(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], cloud_job: Mock
) -> None:
    # Catches printing org_id=None slug=None in cloud operator output.
    account = SimpleNamespace(id=uuid7())
    cloud_job.create_confirmed_user.return_value = account
    monkeypatch.setattr(bootstrap, "get_supabase_auth_client", lambda: "client")
    monkeypatch.setattr(bootstrap, "_cloud_precheck", Mock(return_value=None))
    monkeypatch.setattr(bootstrap, "_active_provider_id", lambda _inv: None)
    user_id = uuid7()
    monkeypatch.setattr(
        bootstrap,
        "_provision",
        lambda *_args, **_kwargs: bootstrap.BootstrapResult(
            user_id, ADMIN_EMAIL, ADMIN_USERNAME, UserStatus.ACTIVE.value, None, None
        ),
    )

    bootstrap.main(["--confirm", "--password-stdin"])

    out = capsys.readouterr().out.splitlines()
    assert out == [f"user_id={user_id} email={ADMIN_EMAIL} username={ADMIN_USERNAME} status=active"]

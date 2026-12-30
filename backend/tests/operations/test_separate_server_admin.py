"""Unit tests for the server admin separation command (docs/specs/cloud-permissions.md PC-13)."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from uuid6 import uuid7

from app.systems.access.users.models import UserRole, UserStatus
from app.systems.server import separation
from operations import separate_server_admin as command

OPERATOR_EMAIL = "ops-admin@example.test"
OWNER_EMAIL = "new-owner@example.test"
PROVIDER_ID = uuid7()


def _user(
    email: str, username: str, *, status: str = "active", deleted: bool = False
) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid7(),
        email=email,
        username=username,
        status=status,
        is_deleted=deleted,
        supabase_user_id=PROVIDER_ID,
    )


def _org(owner_id, name: str = "Pilot Org") -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid7(),
        display_name=name,
        owner_user_id=owner_id,
        is_deleted=False,
    )


def _membership(
    org_id,
    user_id,
    *,
    role: str = UserRole.ADMIN.value,
    status: str = UserStatus.ACTIVE.value,
    deleted: bool = False,
    sent_at: datetime | None = datetime(2026, 12, 1, tzinfo=UTC),
    accepted_at: datetime | None = datetime(2026, 12, 2, tzinfo=UTC),
    expires_at: datetime | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid7(),
        org_id=org_id,
        user_id=user_id,
        role=role,
        status=status,
        is_deleted=deleted,
        deleted_at=None,
        invitation_sent_at=sent_at,
        invitation_accepted_at=accepted_at,
        expires_at=expires_at,
    )


@pytest.mark.parametrize("operator_count", [0, 2])
def test_refuses_when_operator_count_is_not_one(operator_count: int) -> None:
    # Catches separating an unbootstrapped or ambiguous installation (R5).
    db = MagicMock()
    db.scalars.return_value.all.return_value = [uuid7() for _ in range(operator_count)]

    with pytest.raises(separation.SeparationError) as raised:
        separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=True)

    assert raised.value.code == "server_admin_count"
    db.commit.assert_not_called()


def test_refuses_when_new_owner_is_missing_or_inactive() -> None:
    # Catches assigning ownership to a nonexistent, deleted, or disabled account.
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    org = _org(operator.id)
    op_membership = _membership(org.id, operator.id)
    db = MagicMock()
    db.scalars.side_effect = [
        MagicMock(all=lambda: [operator.id]),  # operator ids
        MagicMock(all=lambda: [org]),  # owned orgs
        MagicMock(all=lambda: [op_membership]),  # operator memberships
    ]
    db.get.return_value = operator
    db.scalar.return_value = None  # new owner lookup

    with pytest.raises(separation.SeparationError) as raised:
        separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=True)

    assert raised.value.code == "new_owner_not_found"
    db.commit.assert_not_called()


def test_refuses_when_new_owner_is_the_server_admin() -> None:
    # Catches leaving ownership on the server admin account.
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    org = _org(operator.id)
    op_membership = _membership(org.id, operator.id)
    db = MagicMock()
    db.scalars.side_effect = [
        MagicMock(all=lambda: [operator.id]),
        MagicMock(all=lambda: [org]),
        MagicMock(all=lambda: [op_membership]),
    ]
    db.get.return_value = operator
    db.scalar.return_value = operator

    with pytest.raises(separation.SeparationError) as raised:
        separation.separate_server_admin(db, new_owner_email=OPERATOR_EMAIL, check=True)

    assert raised.value.code == "new_owner_is_server_admin"
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    "bad_membership",
    [
        pytest.param(None, id="not-a-member"),
        pytest.param({"role": UserRole.MEMBER.value}, id="member-not-admin"),
        pytest.param({"status": UserStatus.PENDING.value, "accepted_at": None}, id="pending"),
        pytest.param({"status": UserStatus.DISABLED.value}, id="disabled"),
        pytest.param({"accepted_at": None}, id="unaccepted"),
        pytest.param({"deleted": True}, id="removed"),
        pytest.param({"expires_at": datetime(2020, 1, 1, tzinfo=UTC)}, id="expired"),
        pytest.param(
            {"expires_at": datetime.now(UTC) + timedelta(days=5)}, id="has-end-date"
        ),
    ],
)
def test_refuses_when_new_owner_is_not_an_eligible_administrator(
    bad_membership: dict[str, object] | None,
) -> None:
    # Catches transferring ownership to someone who cannot administer the organization.
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    new_owner = _user(OWNER_EMAIL, "alice_owner")
    org = _org(operator.id)
    op_membership = _membership(org.id, operator.id)
    candidate_membership = (
        None if bad_membership is None else _membership(org.id, new_owner.id, **bad_membership)
    )
    db = MagicMock()
    db.scalars.side_effect = [
        MagicMock(all=lambda: [operator.id]),
        MagicMock(all=lambda: [org]),
        MagicMock(all=lambda: [op_membership]),
    ]
    db.get.return_value = operator
    db.scalar.side_effect = [new_owner, candidate_membership]

    with pytest.raises(separation.SeparationError) as raised:
        separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=True)

    assert raised.value.code == "new_owner_not_administrator"
    assert org.owner_user_id == operator.id
    assert op_membership.is_deleted is False
    db.commit.assert_not_called()


def test_already_separated_when_operator_owns_and_belongs_to_no_organization() -> None:
    # Catches refusing or rewriting on a second run after separation.
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    db = MagicMock()
    db.scalars.side_effect = [
        MagicMock(all=lambda: [operator.id]),
        MagicMock(all=lambda: []),
        MagicMock(all=lambda: []),
    ]
    db.get.return_value = operator

    result = separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=False)

    assert result.status == "already_separated"
    assert result.server_admin_username == "pilot_ops"
    assert result.transferred_organizations == 0
    assert result.removed_memberships == 0
    assert result.revoked_sessions == 0
    db.commit.assert_not_called()


def test_check_changes_nothing_and_returns_safe_summary() -> None:
    # Catches --check mutating rows or leaking an email or provider ID.
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    new_owner = _user(OWNER_EMAIL, "alice_owner")
    org = _org(operator.id, "Harbor Clinic")
    op_membership = _membership(org.id, operator.id)
    owner_membership = _membership(org.id, new_owner.id)
    db = MagicMock()
    db.scalars.side_effect = [
        MagicMock(all=lambda: [operator.id]),
        MagicMock(all=lambda: [org]),
        MagicMock(all=lambda: [op_membership]),
    ]
    db.execute.return_value.all.return_value = [(org.id, org.display_name)]
    db.get.return_value = operator
    db.scalar.side_effect = [new_owner, owner_membership, 3]

    result = separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=True)

    assert result.status == "ready"
    assert result.server_admin_username == "pilot_ops"
    assert result.new_owner_username == "alice_owner"
    assert result.organizations == ("Harbor Clinic",)
    assert result.transferred_organizations == 1
    assert result.removed_memberships == 1
    assert result.revoked_sessions == 3
    assert org.owner_user_id == operator.id
    assert op_membership.is_deleted is False
    db.commit.assert_not_called()
    db.rollback.assert_called_once()


def test_cli_json_and_human_output_never_print_email_secret_or_provider_id(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Catches leaking email addresses or provider IDs in CLI output.
    monkeypatch.setenv("SLATEOPS_ENV_SOURCE", "process")
    monkeypatch.setenv("SLATEOPS_RUN_ID", "maintenance-20261230T000000Z-a1b2c3")
    monkeypatch.setattr(command, "get_settings", lambda: SimpleNamespace(
        environment="production",
        deployment_mode="on_premise",
        database_url="postgresql+psycopg://slateops_runtime@db/x",
    ))
    monkeypatch.setattr(command, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(command, "assert_provider_instance", lambda *_args, **_kwargs: None)
    db = MagicMock()
    db.__enter__.return_value = db
    monkeypatch.setattr(command, "AuditSession", lambda _engine: db)
    monkeypatch.setattr(command, "get_engine", lambda: object())
    summary = separation.SeparationResult(
        status="ready",
        server_admin_username="pilot_ops",
        new_owner_username="alice_owner",
        organizations=("Harbor Clinic",),
        transferred_organizations=1,
        removed_memberships=1,
        revoked_sessions=2,
    )
    monkeypatch.setattr(command, "separate_server_admin", Mock(return_value=summary))

    command.main(["--new-owner-email", OWNER_EMAIL, "--check", "--json"])
    json_out = capsys.readouterr()
    parsed = json.loads(json_out.out)
    assert parsed == {
        "result": "ready",
        "server_admin_username": "pilot_ops",
        "new_owner_username": "alice_owner",
        "organizations": ["Harbor Clinic"],
        "transferred_organizations": 1,
        "removed_memberships": 1,
        "active_sessions": 2,
    }
    for private in (OWNER_EMAIL, OPERATOR_EMAIL, str(PROVIDER_ID)):
        assert private not in json_out.out + json_out.err

    command.main(["--new-owner-email", OWNER_EMAIL, "--check"])
    human_out = capsys.readouterr()
    assert "pilot_ops" in human_out.out
    assert "alice_owner" in human_out.out
    assert "Harbor Clinic" in human_out.out
    for private in (OWNER_EMAIL, OPERATOR_EMAIL, str(PROVIDER_ID)):
        assert private not in human_out.out + human_out.err


@pytest.mark.parametrize(
    ("args", "expected_code"),
    [
        pytest.param(["--new-owner-email", "not-an-email", "--check", "--json"], "invalid_input"),
        pytest.param(["--new-owner-email", OWNER_EMAIL, "--json"], "invalid_input"),
        pytest.param(
            ["--new-owner-email", OWNER_EMAIL, "--check", "--confirm", "--json"], "invalid_input"
        ),
    ],
)
def test_cli_refuses_invalid_arguments_with_json_code(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    args: list[str],
    expected_code: str,
) -> None:
    # Catches accepting ambiguous check/confirm flags or malformed emails.
    monkeypatch.setenv("SLATEOPS_RUN_ID", "maintenance-20261230T000000Z-a1b2c3")
    with pytest.raises(SystemExit) as exited:
        command.main(args)

    assert exited.value.code == 2
    assert capsys.readouterr().out.splitlines() == [
        json.dumps({"code": expected_code}, separators=(",", ":"))
    ]


def test_cli_exits_two_with_refusal_code(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Catches hiding the refusal code or returning exit 3 on a precondition failure.
    monkeypatch.setenv("SLATEOPS_ENV_SOURCE", "process")
    monkeypatch.setenv("SLATEOPS_RUN_ID", "maintenance-20261230T000000Z-a1b2c3")
    monkeypatch.setattr(command, "get_settings", lambda: SimpleNamespace(
        environment="production",
        deployment_mode="on_premise",
        database_url="postgresql+psycopg://slateops_runtime@db/x",
    ))
    monkeypatch.setattr(command, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(command, "assert_provider_instance", lambda *_args, **_kwargs: None)
    db = MagicMock()
    db.__enter__.return_value = db
    monkeypatch.setattr(command, "AuditSession", lambda _engine: db)
    monkeypatch.setattr(command, "get_engine", lambda: object())
    monkeypatch.setattr(
        command,
        "separate_server_admin",
        Mock(side_effect=separation.SeparationError("new_owner_not_administrator", "Not admin")),
    )

    with pytest.raises(SystemExit) as exited:
        command.main(["--new-owner-email", OWNER_EMAIL, "--confirm", "--json"])

    assert exited.value.code == 2
    assert capsys.readouterr().out.splitlines() == ['{"code":"new_owner_not_administrator"}']


@pytest.mark.parametrize(
    ("mode", "durable_count", "check"),
    [
        pytest.param("on_premise", 1, True, id="on-premise-check"),
        pytest.param("on_premise", 1, False, id="on-premise-confirm"),
        pytest.param("cloud", 0, True, id="cloud-check"),
        pytest.param("cloud", 0, False, id="cloud-confirm"),
    ],
)
def test_refuses_when_server_admin_is_last_durable_admin_in_other_org(
    monkeypatch: pytest.MonkeyPatch, mode: str, durable_count: int, check: bool
) -> None:
    # Break: non-transferred org loses its only active admin without an end date (X5).
    operator = _user(OPERATOR_EMAIL, "pilot_ops")
    new_owner = _user(OWNER_EMAIL, "alice_owner")
    other_owner = _user("other-owner@example.test", "other_owner")
    other_org = _org(other_owner.id, "Other Org")
    op_membership = _membership(other_org.id, operator.id)
    db = MagicMock()
    db.info = {}
    db.in_transaction.return_value = False
    if check:
        db.scalars.side_effect = [
            MagicMock(all=lambda: [operator.id]),
            MagicMock(all=lambda: []),  # no owned orgs
            MagicMock(all=lambda: [op_membership]),
        ]
        db.scalar.side_effect = [new_owner, durable_count]
    else:
        db.scalars.side_effect = [
            MagicMock(all=lambda: [operator.id]),  # initial operator ids
            MagicMock(all=lambda: []),  # initial owned orgs
            MagicMock(all=lambda: [op_membership]),  # initial operator memberships
            MagicMock(all=lambda: []),  # group ids for org
            MagicMock(all=lambda: [operator, new_owner]),  # locked users
            MagicMock(all=lambda: [operator.id]),  # locked operator ids
            MagicMock(all=lambda: []),  # locked owned orgs
            MagicMock(all=lambda: [op_membership]),  # locked operator memberships
        ]
        db.scalar.side_effect = [
            new_owner,
            durable_count + 1,  # passes initial check; races down before lock
            durable_count,  # fails under locks
        ]
    db.get.return_value = operator
    monkeypatch.setattr(separation, "lock_projection", lambda _db: None)
    monkeypatch.setattr(separation, "lock_administrator_changes", lambda *_a, **_k: None)
    monkeypatch.setattr(
        "app.systems.access.users.membership.get_settings",
        lambda: SimpleNamespace(deployment_mode=mode),
    )
    monkeypatch.setattr(
        separation,
        "get_settings",
        lambda: SimpleNamespace(deployment_mode=mode),
        raising=False,
    )

    with pytest.raises(separation.SeparationError) as raised:
        separation.separate_server_admin(db, new_owner_email=OWNER_EMAIL, check=check)

    assert raised.value.code == "last_administrator"
    assert db.info.get("slateops.org_id") is None
    db.commit.assert_not_called()


def test_cli_escapes_control_characters_in_database_names(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Break: control characters from database names reach the terminal unescaped (X6).
    monkeypatch.setenv("SLATEOPS_ENV_SOURCE", "process")
    monkeypatch.setenv("SLATEOPS_RUN_ID", "maintenance-20261230T000000Z-a1b2c3")
    monkeypatch.setattr(command, "get_settings", lambda: SimpleNamespace(
        environment="production",
        deployment_mode="on_premise",
        database_url="postgresql+psycopg://slateops_runtime@db/x",
    ))
    monkeypatch.setattr(command, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(command, "assert_provider_instance", lambda *_args, **_kwargs: None)
    db = MagicMock()
    db.__enter__.return_value = db
    monkeypatch.setattr(command, "AuditSession", lambda _engine: db)
    monkeypatch.setattr(command, "get_engine", lambda: object())
    summary = separation.SeparationResult(
        status="ready",
        server_admin_username="ops\x1b[31m",
        new_owner_username="alice\r\n",
        organizations=("Bad\nOrg\x7f",),
        transferred_organizations=1,
        removed_memberships=1,
        revoked_sessions=1,
    )
    monkeypatch.setattr(command, "separate_server_admin", Mock(return_value=summary))

    command.main(["--new-owner-email", OWNER_EMAIL, "--check"])
    human = capsys.readouterr().out
    assert "\x1b" not in human
    assert "\x7f" not in human
    assert "\r" not in human
    assert r"ops\x1b[31m" in human
    assert r"alice\x0d\x0a" in human
    assert r"Bad\x0aOrg\x7f" in human


def test_cli_reads_new_owner_email_from_env_and_requires_one_source(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Break: command fails without argv email or accepts missing email sources (X7).
    monkeypatch.setenv("SLATEOPS_ENV_SOURCE", "process")
    monkeypatch.setenv("SLATEOPS_RUN_ID", "maintenance-20261230T000000Z-a1b2c3")
    monkeypatch.setattr(command, "get_settings", lambda: SimpleNamespace(
        environment="production",
        deployment_mode="on_premise",
        database_url="postgresql+psycopg://slateops_runtime@db/x",
    ))
    monkeypatch.setattr(command, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(command, "assert_provider_instance", lambda *_args, **_kwargs: None)
    db = MagicMock()
    db.__enter__.return_value = db
    monkeypatch.setattr(command, "AuditSession", lambda _engine: db)
    monkeypatch.setattr(command, "get_engine", lambda: object())
    summary = separation.SeparationResult(
        status="already_separated",
        server_admin_username="pilot_ops",
        new_owner_username=None,
        organizations=(),
        transferred_organizations=0,
        removed_memberships=0,
        revoked_sessions=0,
    )
    separate_mock = Mock(return_value=summary)
    monkeypatch.setattr(command, "separate_server_admin", separate_mock)

    monkeypatch.delenv("NEW_OWNER_EMAIL", raising=False)
    with pytest.raises(SystemExit) as exited:
        command.main(["--check", "--json"])
    assert exited.value.code == 2
    assert capsys.readouterr().out.splitlines() == ['{"code":"invalid_input"}']

    monkeypatch.setenv("NEW_OWNER_EMAIL", OWNER_EMAIL)
    command.main(["--check", "--json"])
    assert separate_mock.call_args.kwargs["new_owner_email"] == OWNER_EMAIL
    assert capsys.readouterr().out.splitlines() == ['{"result":"already_separated"}']

    with pytest.raises(SystemExit) as empty_flag:
        command.main(["--new-owner-email", "", "--check", "--json"])
    assert empty_flag.value.code == 2
    assert capsys.readouterr().out.splitlines() == ['{"code":"invalid_input"}']

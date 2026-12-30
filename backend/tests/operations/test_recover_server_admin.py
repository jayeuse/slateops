"""Elevated console command for cloud server admin recovery."""

from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.core.config.instance import InstanceTargetError
from app.systems.access.identity.server_admin_recovery import ServerAdminRecoveryError
from operations import recover_server_admin as operation


@pytest.fixture
def console(monkeypatch):
    user_id = uuid4()
    recover = Mock(return_value=SimpleNamespace(user_id=user_id))
    engine = Mock()
    engine.connect.return_value = nullcontext(object())
    settings = Mock(return_value=SimpleNamespace(database_url="synthetic"))
    monkeypatch.setattr(operation, "get_settings", settings)
    monkeypatch.setattr(operation, "instance_target_for_process", lambda *_a: object())
    monkeypatch.setattr(operation, "assert_database_url", lambda *_a, **_k: None)
    monkeypatch.setattr(operation, "assert_instance_target", lambda *_a, **_k: None)
    monkeypatch.setattr(operation, "get_engine", lambda: engine)
    monkeypatch.setattr(operation, "AuditSession", lambda *_a: nullcontext(object()))
    monkeypatch.setattr(operation, "is_elevated", lambda: True)
    monkeypatch.setattr(operation, "recover_server_admin", recover)
    monkeypatch.setattr(operation, "environment_inputs", lambda *_a: {})
    monkeypatch.setattr(operation, "assert_provider_instance", lambda *_a, **_k: None)
    return user_id, recover, settings


def test_command_prints_safe_completion_without_email_or_secret(console, capsys) -> None:
    user_id, recover, _ = console
    operation.main([])
    recover.assert_called_once()
    output = capsys.readouterr().out
    assert str(user_id) in output
    assert "sessions_revoked=true" in output
    assert "provider_factors_cleared=true" in output
    assert "recovery_email_requested=true" in output
    assert "@" not in output
    assert "password" not in output.lower() or "choose a new password" in output.lower()
    assert "secret" not in output.lower()


def test_command_checks_elevation_before_instance_access(console, monkeypatch) -> None:
    _, recover, settings = console
    monkeypatch.setattr(operation, "is_elevated", lambda: False)
    with pytest.raises(SystemExit, match="refused"):
        operation.main([])
    settings.assert_not_called()
    recover.assert_not_called()


def test_command_rejects_unexpected_arguments(console) -> None:
    _, recover, _ = console
    with pytest.raises(SystemExit):
        operation.main([str(uuid4())])
    recover.assert_not_called()


@pytest.mark.parametrize(
    "guard",
    [
        "instance_target_for_process",
        "assert_database_url",
        "assert_instance_target",
        "assert_provider_instance",
    ],
)
def test_command_refuses_unattested_instance(console, monkeypatch, guard: str) -> None:
    _, recover, _ = console

    def deny(*_args, **_kwargs):
        raise InstanceTargetError("private diagnostic")

    monkeypatch.setattr(operation, guard, deny)
    with pytest.raises(SystemExit) as caught:
        operation.main([])
    recover.assert_not_called()
    assert str(caught.value) == "Server admin recovery failed"
    assert "private" not in str(caught.value)


def test_command_refuses_missing_instance_target(console, monkeypatch) -> None:
    _, recover, _ = console
    monkeypatch.setattr(operation, "instance_target_for_process", lambda *_a: None)
    with pytest.raises(SystemExit, match="refused"):
        operation.main([])
    recover.assert_not_called()


def test_command_reports_partial_outcome_without_private_diagnostics(console) -> None:
    _, recover, _ = console
    recover.side_effect = ServerAdminRecoveryError(
        "private diagnostic",
        sessions_revoked=True,
        provider_factors_cleared=True,
        recovery_email_requested=None,
    )
    with pytest.raises(SystemExit) as caught:
        operation.main([])
    message = str(caught.value)
    assert "incomplete" in message
    assert "sessions_revoked=true" in message
    assert "provider_factors_cleared=true" in message
    assert "recovery_email_requested=unknown" in message
    assert "private" not in message

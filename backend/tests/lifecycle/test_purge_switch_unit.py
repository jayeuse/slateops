"""The permanent delete switch is read before the confirmation and again after the password."""

from secrets import token_urlsafe
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest
from fastapi import HTTPException, Response
from uuid6 import uuid7

from app.systems.boards.management import lifecycle_router as boards
from app.systems.sandbox.lifecycle import router as sandbox
from app.systems.sandbox.lifecycle.schemas import LifecyclePurgeRequest, LifecycleTargetType

USER = SimpleNamespace(id=uuid7(), email="admin@example.com")
DISABLED = {
    "code": "purge_disabled",
    "message": "Permanent delete is turned off for this installation.",
}


def _purge(router: Any, db: Mock, name: str) -> Any:
    payload = LifecyclePurgeRequest(
        token=token_urlsafe(32), confirmation_name=name, password=token_urlsafe(32)
    )
    if router is boards:
        return boards.purge_board(uuid7(), payload, USER, db, Response())
    return sandbox._purge(LifecycleTargetType.FIELD, uuid7(), payload, USER, db, Response())


@pytest.fixture(params=[boards, sandbox], ids=["board", "sandbox"])
def router(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> Any:
    module = request.param
    monkeypatch.setattr(module, "require_fresh_exact_admin", Mock())
    monkeypatch.setattr(module, "challenge_impact_digest", Mock(return_value="digest"))
    monkeypatch.setattr(module, "verify_challenge", Mock())
    if module is boards:
        monkeypatch.setattr(module, "_require_project_board", Mock())
        monkeypatch.setattr(module, "_impact", Mock())
    else:
        monkeypatch.setattr(module, "purge_lifecycle", Mock())
        monkeypatch.setattr(module, "plan_lifecycle", Mock())
    return module


def _db() -> Mock:
    db = Mock()
    db.get.return_value = SimpleNamespace(name="Archived", is_deleted=True)
    return db


def _assert_refused(router: Any, db: Mock, name: str) -> None:
    with pytest.raises(HTTPException) as refused:
        _purge(router, db, name)
    assert (refused.value.status_code, refused.value.detail) == (403, DISABLED)
    db.delete.assert_not_called()
    if router is sandbox:
        router.purge_lifecycle.assert_not_called()
    else:
        router._impact.assert_not_called()


def test_a_switched_off_delete_is_refused_before_the_name_and_the_password(
    router: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        router, "get_settings", lambda: SimpleNamespace(lifecycle_purge_enabled=False)
    )
    _assert_refused(router, _db(), "Wrong name")
    router.verify_challenge.assert_not_called()


def test_a_delete_switched_off_during_the_password_check_is_refused(
    router: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = SimpleNamespace(lifecycle_purge_enabled=True)
    monkeypatch.setattr(router, "get_settings", lambda: settings)

    def switch_off(*_args: Any) -> SimpleNamespace:
        settings.lifecycle_purge_enabled = False
        return SimpleNamespace(impact_digest="digest")

    router.verify_challenge.side_effect = switch_off
    _assert_refused(router, _db(), "Archived")
    router.verify_challenge.assert_called_once()

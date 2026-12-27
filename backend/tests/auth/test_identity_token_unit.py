"""Every route that calls Auth for a signed-in person sends the token that signed them in.

The token comes from the browser cookie or from the Authorization header, as the identity says.
Without a token each route keeps its own refusal.
"""

from collections.abc import Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException, Response
from starlette.requests import Request

from app.common.dependencies import CurrentIdentity
from app.core.integrations.supabase_auth import InvalidProviderToken
from app.systems.access.auth import email_router, mfa_router
from app.systems.access.auth import router as auth_router
from app.systems.access.identity.mfa import MFARequired
from app.systems.access.identity.schemas import EmailChangeRequest, PasswordChangeRequest
from app.systems.access.users import security
from app.systems.access.users.models import User
from app.systems.manage.workspace import security_router
from app.systems.manage.workspace.security_schemas import WorkspaceSecurityUpdate

SESSION_ID = UUID("018f0000-0000-7000-8000-0000000c2001")
PROVIDER_ID = UUID("018f0000-0000-7000-8000-0000000c2002")


class _Sent(Exception):
    """Stops a route at the moment it hands over the token."""

    def __init__(self, token: str) -> None:
        self.token = token


def _identity(*, cookie: bool) -> CurrentIdentity:
    user = User(email="person@example.test", username="person", supabase_user_id=PROVIDER_ID)
    return CurrentIdentity(user, SESSION_ID, cookie, False)


def _stop_at(position: int) -> Callable[..., Any]:
    def service(*args: Any, **_kwargs: Any) -> Any:
        raise _Sent(args[position])

    return service


def _auth_client() -> Any:
    """Auth refuses an empty token before it reads anything else."""

    def verify(token: str) -> Any:
        if not token:
            raise InvalidProviderToken("Invalid access token")
        raise _Sent(token)

    return SimpleNamespace(verify_access_token=verify)


def _change_password(
    monkeypatch: pytest.MonkeyPatch, request: Request, identity: CurrentIdentity
) -> None:
    monkeypatch.setattr(auth_router.provider_actions, "change_password", _stop_at(3))
    monkeypatch.setattr(auth_router, "get_supabase_auth_client", lambda: None)
    payload = PasswordChangeRequest(current_password="old words here", password="new words here")
    auth_router.change_password(payload, identity, request, Response(), Mock())


def _change_email(
    monkeypatch: pytest.MonkeyPatch, request: Request, identity: CurrentIdentity
) -> None:
    monkeypatch.setattr(email_router.email_setup, "email_configured", lambda: True)
    monkeypatch.setattr(email_router.email_changes, "request_email_change", _stop_at(3))
    monkeypatch.setattr(email_router.supabase_auth, "get_supabase_auth_client", lambda: None)
    monkeypatch.setattr(
        email_router.provider_actions, "anonymous_rate_limits_enabled", lambda: False
    )
    payload = EmailChangeRequest(email="new@example.test", current_password="old words here")
    email_router.request_email_change(payload, request, identity, Mock())


def _enroll_authenticator(
    monkeypatch: pytest.MonkeyPatch, request: Request, identity: CurrentIdentity
) -> None:
    monkeypatch.setattr(mfa_router.mfa, "enroll_factor", _stop_at(3))
    monkeypatch.setattr(mfa_router, "get_supabase_auth_client", lambda: None)
    mfa_router.enroll(mfa_router.EnrollRequest(), request, Response(), identity, Mock())


def _manage_person_security(
    monkeypatch: pytest.MonkeyPatch, request: Request, identity: CurrentIdentity
) -> None:
    monkeypatch.setattr(security, "get_supabase_auth_client", _auth_client)
    security.presented_actor(Mock(), identity, request)


def _require_mfa_for_everyone(
    monkeypatch: pytest.MonkeyPatch, request: Request, identity: CurrentIdentity
) -> None:
    monkeypatch.setattr(security_router, "get_supabase_auth_client", _auth_client)
    monkeypatch.setattr(security_router, "require_fresh_exact_admin", lambda *_a: identity.user)
    monkeypatch.setattr(security_router, "bound_organization", lambda _db: SESSION_ID)
    monkeypatch.setattr(security_router, "load_workspace_policy", lambda *_a, **_kw: None)
    payload = WorkspaceSecurityUpdate(
        revision=1, mfa_require_admin=True, mfa_require_member=True, mfa_require_guest=True
    )
    security_router._factor_evidence(Mock(), identity.user, identity, payload, request)


ROUTES = [
    pytest.param(_change_password, id="password"),
    pytest.param(_change_email, id="email"),
    pytest.param(_enroll_authenticator, id="authenticator"),
    pytest.param(_manage_person_security, id="security of a person"),
    pytest.param(_require_mfa_for_everyone, id="security of the organization"),
]


def _request(headers: list[tuple[bytes, bytes]]) -> Request:
    return Request({"type": "http", "method": "POST", "path": "/", "headers": headers})


@pytest.mark.parametrize("route", ROUTES)
def test_a_cookie_session_sends_the_cookie_token(
    route: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    request = _request([(b"cookie", b"slateops_access=cookie-token; slateops_refresh=other")])

    with pytest.raises(_Sent) as sent:
        route(monkeypatch, request, _identity(cookie=True))

    assert sent.value.token == "cookie-token"


@pytest.mark.parametrize("route", ROUTES)
def test_a_bearer_session_sends_the_header_token(
    route: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    request = _request([(b"authorization", b"Bearer header-token")])

    with pytest.raises(_Sent) as sent:
        route(monkeypatch, request, _identity(cookie=False))

    assert sent.value.token == "header-token"


@pytest.mark.parametrize("cookie", [True, False], ids=["cookie", "bearer"])
@pytest.mark.parametrize(
    ("route", "refusal"),
    [
        pytest.param(_change_password, "Invalid authentication credentials", id="password"),
        pytest.param(_change_email, "Invalid authentication credentials", id="email"),
        pytest.param(
            _enroll_authenticator, "Invalid authentication credentials", id="authenticator"
        ),
        pytest.param(
            _manage_person_security,
            {
                "code": "security_identity_changed",
                "message": "Your session must be verified again.",
            },
            id="security of a person",
        ),
    ],
)
def test_a_request_without_a_token_keeps_the_refusal_of_its_route(
    route: Callable[..., None], refusal: Any, cookie: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(HTTPException) as refused:
        route(monkeypatch, _request([]), _identity(cookie=cookie))

    assert (refused.value.status_code, refused.value.detail) == (401, refusal)


@pytest.mark.parametrize("cookie", [True, False], ids=["cookie", "bearer"])
def test_the_organization_security_gate_refuses_a_request_without_a_token(
    cookie: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(InvalidProviderToken):
        _require_mfa_for_everyone(monkeypatch, _request([]), _identity(cookie=cookie))


@pytest.mark.parametrize(
    ("route", "module", "name"),
    [
        pytest.param(_change_email, email_router.email_changes, "request_email_change", id="email"),
        pytest.param(_enroll_authenticator, mfa_router.mfa, "enroll_factor", id="authenticator"),
    ],
)
def test_a_missing_second_step_is_refused_with_its_code_and_words(
    route: Callable[..., None], module: Any, name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: Any, **_kwargs: Any) -> None:
        raise MFARequired("Multi-factor authentication is required")

    real = monkeypatch.setattr

    def keep_refusal(target: Any, attribute: str, value: Any) -> None:
        real(target, attribute, refuse if (target, attribute) == (module, name) else value)

    request = _request([(b"authorization", b"Bearer header-token")])
    with pytest.raises(HTTPException) as refused:
        route(SimpleNamespace(setattr=keep_refusal), request, _identity(cookie=False))

    assert refused.value.status_code == 403
    assert refused.value.detail == {
        "code": "mfa_required",
        "message": "Complete multi-factor authentication to continue",
    }

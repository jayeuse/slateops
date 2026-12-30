"""Unit tests for ``/api/server/accounts`` and ``/api/server/license-levels``."""

import ast
from datetime import UTC, date, datetime
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity
from app.core.config import get_settings
from app.core.database import get_db
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.licensing.models import AccountLicense, LicenseLevel
from app.systems.sandbox.lifecycle.exceptions import (
    LifecycleInvalidCredentials,
    LifecyclePasswordRateLimited,
    LifecyclePasswordServiceUnavailable,
)
from app.systems.server import account_records, level_records
from app.systems.server.access import get_server_identity
from app.systems.server.router import router as server_router

ACCOUNT_ID = UUID("01936f4e-0000-7000-8000-000000000042")
SERVER_DIR = Path(__file__).resolve().parents[2] / "app" / "systems" / "server"
FORBIDDEN_ORG_CALLS = frozenset(
    {
        "bound_organization",
        "current_membership",
        "require_fresh_exact_admin",
        "get_current_user",
        "get_current_identity",
    }
)
TODAY = date(2026, 6, 1)


def _identity() -> CurrentIdentity:
    user = User(
        id=uuid4(),
        email="server-admin@example.test",
        username="server_admin",
        status=UserStatus.ACTIVE.value,
        supabase_user_id=uuid4(),
    )
    return CurrentIdentity(user, uuid4(), True, False, "aal2")


def _app(identity: CurrentIdentity, db: object) -> FastAPI:
    app = FastAPI()
    app.include_router(server_router, prefix="/api")
    app.dependency_overrides[get_server_identity] = lambda: identity
    app.dependency_overrides[get_db] = lambda: db
    return app


def _routes() -> dict[tuple[str, str], object]:
    app = FastAPI()
    app.include_router(server_router, prefix="/api")
    found: dict[tuple[str, str], object] = {}
    for included in app.routes:
        contexts = getattr(included, "effective_route_contexts", None)
        for context in contexts() if contexts is not None else ():
            route = context.original_route
            for method in getattr(route, "methods", set()) - {"HEAD"}:
                found[(method, context.path)] = route
    return found


def test_expected_server_account_and_level_routes_exist() -> None:
    # Break: a required route path, method, or operation_id is missing or renamed.
    expected = {
        ("GET", "/api/server/accounts"): "server_list_accounts",
        ("PUT", "/api/server/accounts/{user_id}/license"): "server_set_account_license",
        ("DELETE", "/api/server/accounts/{user_id}/license"): "server_end_account_license",
        ("POST", "/api/server/accounts/{user_id}/disable"): "server_disable_account",
        ("POST", "/api/server/accounts/{user_id}/enable"): "server_enable_account",
        ("POST", "/api/server/accounts/{user_id}/end-sessions"): "server_end_account_sessions",
        ("GET", "/api/server/license-levels"): "server_list_license_levels",
        ("PUT", "/api/server/license-levels/{level}"): "server_update_license_level",
        ("GET", "/api/server/license-levels/{level}/preview"): "server_preview_license_level",
    }
    routes = _routes()
    for key, operation_id in expected.items():
        assert key in routes, f"missing route {key}"
        assert routes[key].operation_id == operation_id


def test_account_and_level_modules_never_reference_organization_dependencies() -> None:
    # Break: a server account or level route binds or requires an organization.
    referenced: set[str] = set()
    for name in (
        "accounts_router.py",
        "levels_router.py",
        "account_listing.py",
        "account_records.py",
        "level_records.py",
        "license_schemas.py",
    ):
        path = SERVER_DIR / name
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and node.id in FORBIDDEN_ORG_CALLS:
                referenced.add(f"{name}:{node.id}")
            elif isinstance(node, ast.Attribute) and node.attr in FORBIDDEN_ORG_CALLS:
                referenced.add(f"{name}:{node.attr}")
    assert referenced == set()


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/server/accounts"),
        ("PUT", f"/api/server/accounts/{ACCOUNT_ID}/license"),
        ("DELETE", f"/api/server/accounts/{ACCOUNT_ID}/license"),
        ("POST", f"/api/server/accounts/{ACCOUNT_ID}/disable"),
        ("POST", f"/api/server/accounts/{ACCOUNT_ID}/enable"),
        ("POST", f"/api/server/accounts/{ACCOUNT_ID}/end-sessions"),
        ("GET", "/api/server/license-levels"),
        ("PUT", "/api/server/license-levels/office"),
        ("GET", "/api/server/license-levels/office/preview"),
    ],
)
def test_on_premise_hides_account_and_level_routes(method: str, path: str) -> None:
    # Break: a new /api/server/* route responds on premise instead of 404.
    app = FastAPI()
    app.include_router(server_router, prefix="/api")
    response = TestClient(app).request(method, path)
    assert response.status_code == 404
    assert response.json()["detail"] == "Not Found"


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(
            {
                "level": "free",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {},
                "revision": None,
                "password": "secret-password-1",
            },
            id="free-not-assignable",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-02",
                "ends": "2026-06-01",
                "own_limits": {},
                "revision": None,
                "password": "secret-password-1",
            },
            id="ends-before-starts",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2031-06-02",
                "own_limits": {},
                "revision": None,
                "password": "secret-password-1",
            },
            id="ends-over-five-years",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {"seats": 0},
                "revision": None,
                "password": "secret-password-1",
            },
            id="seats-below-min",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {"seats": 1001},
                "revision": None,
                "password": "secret-password-1",
            },
            id="seats-above-max",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {"unknown": 10},
                "revision": None,
                "password": "secret-password-1",
            },
            id="unknown-limit-key",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {"seats": None},
                "revision": None,
                "password": "secret-password-1",
            },
            id="null-limit-value",
        ),
        pytest.param(
            {
                "level": "office",
                "starts": "2026-06-01",
                "ends": "2026-07-01",
                "own_limits": {},
                "revision": None,
                "password": "secret-password-1",
                "extra_field": 1,
            },
            id="extra-field",
        ),
    ],
)
def test_set_account_license_rejects_invalid_payloads_without_echoing_password(
    monkeypatch: pytest.MonkeyPatch, body: dict[str, object]
) -> None:
    # Break: invalid limits, dates, or extra keys are accepted or 422 echoes the password.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(account_records, "utc_now", lambda: datetime(2026, 6, 1, tzinfo=UTC))
    db = Mock(spec=Session)
    client = TestClient(_app(_identity(), db))
    response = client.put(f"/api/server/accounts/{ACCOUNT_ID}/license", json=body)
    assert response.status_code == 422, response.text
    assert response.headers["cache-control"] == "no-store"
    assert "secret-password-1" not in response.text
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    ("reason", "expected_status"),
    [
        pytest.param("", 422, id="empty-reason"),
        pytest.param("   ", 422, id="blank-reason"),
        pytest.param("a" * 201, 422, id="reason-too-long"),
    ],
)
def test_disable_account_rejects_invalid_reason(
    monkeypatch: pytest.MonkeyPatch, reason: str, expected_status: int
) -> None:
    # Break: disable accepts a missing, blank, or over-200-char reason.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    db = Mock(spec=Session)
    response = TestClient(_app(_identity(), db)).post(
        f"/api/server/accounts/{ACCOUNT_ID}/disable",
        json={"password": "secret-password-2", "reason": reason},
    )
    assert response.status_code == expected_status
    assert response.headers["cache-control"] == "no-store"
    assert "secret-password-2" not in response.text
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    ("error", "expected_status", "expected_code"),
    [
        (LifecycleInvalidCredentials("bad"), 403, "password_invalid"),
        (LifecyclePasswordRateLimited("slow"), 429, "password_rate_limited"),
        (LifecyclePasswordServiceUnavailable("down"), 503, "password_unavailable"),
    ],
)
def test_password_confirmation_failures_refuse_before_any_write(
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    expected_status: int,
    expected_code: str,
) -> None:
    # Break: failed, throttled, or unavailable password confirmation allows a license write.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    identity = _identity()
    db = Mock(spec=Session)
    monkeypatch.setattr(account_records.downloads, "fresh_server_admin", lambda *_a: identity.user)
    verifier = Mock()
    verifier.verify_password.side_effect = error
    monkeypatch.setattr(account_records, "ProviderPasswordGrantClient", lambda *_a: verifier)

    response = TestClient(_app(identity, db)).put(
        f"/api/server/accounts/{ACCOUNT_ID}/license",
        json={
            "level": "office",
            "starts": str(TODAY),
            "ends": "2026-07-01",
            "own_limits": {},
            "revision": None,
            "password": "wrong-password",
        },
    )
    assert response.status_code == expected_status
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["detail"]["code"] == expected_code
    db.add.assert_not_called()
    db.commit.assert_not_called()


def test_stale_revision_refused_before_any_write(monkeypatch: pytest.MonkeyPatch) -> None:
    # Break: overwriting or deleting with an old or mismatched revision mutates the license.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    identity = _identity()
    target = User(
        id=uuid4(),
        email="target@example.test",
        username="target",
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
    )
    existing = AccountLicense(
        id=uuid4(),
        user_id=target.id,
        level="office",
        starts=TODAY,
        ends=date(2026, 7, 1),
        own_limits={},
        revision=3,
        is_deleted=False,
    )
    db = Mock(spec=Session)
    monkeypatch.setattr(account_records, "confirm_server_admin_password", lambda *_a: identity.user)
    monkeypatch.setattr(account_records, "_lock_target_user", lambda *_a: target)
    monkeypatch.setattr(account_records, "_lock_account_license", lambda *_a: existing)

    client = TestClient(_app(identity, db))
    updated = client.put(
        f"/api/server/accounts/{target.id}/license",
        json={
            "level": "headquarters",
            "starts": str(TODAY),
            "ends": "2026-08-01",
            "own_limits": {},
            "revision": 2,
            "password": "ok-password",
        },
    )
    assert updated.status_code == 409
    assert updated.json()["detail"]["code"] == "stale_revision"

    deleted = client.request(
        "DELETE",
        f"/api/server/accounts/{target.id}/license",
        json={"revision": 2, "password": "ok-password"},
    )
    assert deleted.status_code == 409
    assert deleted.json()["detail"]["code"] == "stale_revision"
    db.commit.assert_not_called()


def test_disable_refused_while_target_owns_live_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: server admin disables an account that still owns a live organization (O3).
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    identity = _identity()
    target = User(
        id=uuid4(),
        email="owner@example.test",
        username="owner",
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
    )
    db = Mock(spec=Session)
    db.scalar.return_value = uuid4()  # owns a live organization
    monkeypatch.setattr(account_records, "confirm_server_admin_password", lambda *_a: identity.user)
    monkeypatch.setattr(account_records, "_lock_target_user", lambda *_a: target)

    response = TestClient(_app(identity, db)).post(
        f"/api/server/accounts/{target.id}/disable",
        json={"password": "ok-password", "reason": "Violation"},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "account_owns_organization"
    assert target.status == UserStatus.ACTIVE.value
    db.commit.assert_not_called()


def test_level_update_rejects_null_and_stale_revision(monkeypatch: pytest.MonkeyPatch) -> None:
    # Break: PUT /api/server/license-levels/{level} accepts null limits or stale revision.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    identity = _identity()
    db = Mock(spec=Session)
    client = TestClient(_app(identity, db))

    invalid = client.put(
        "/api/server/license-levels/office",
        json={"limits": {"seats": None}, "revision": 0, "password": "ok-password"},
    )
    assert invalid.status_code == 422
    assert "ok-password" not in invalid.text

    existing = LicenseLevel(id=uuid4(), level="office", limits={"seats": 30}, revision=2)
    db.scalar.return_value = existing
    monkeypatch.setattr(level_records, "confirm_server_admin_password", lambda *_a: identity.user)
    stale = client.put(
        "/api/server/license-levels/office",
        json={"limits": {"seats": 35}, "revision": 1, "password": "ok-password"},
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "stale_revision"
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    "query",
    [
        "seats=0",
        "seats=1001",
        "guests=-1",
        "unknown=1",
    ],
)
def test_level_preview_rejects_invalid_query_parameters(
    monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    # Break: preview accepts out-of-bounds or unknown query parameters.
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    db = Mock(spec=Session)
    response = TestClient(_app(_identity(), db)).get(
        f"/api/server/license-levels/office/preview?{query}"
    )
    assert response.status_code == 422
    db.execute.assert_not_called()

"""Unit contracts for ``/api/server`` maintenance routes without PostgreSQL."""

import ast
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.common.dependencies.auth import CurrentIdentity
from app.core.config import get_settings
from app.core.database import get_db
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.audit.models import AuditAction, SecurityEventOutcome
from app.systems.manage.backups import downloads
from app.systems.manage.backups.schemas import BackupRunResponse
from app.systems.server.access import get_server_identity
from app.systems.server.router import router as server_router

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


def _server_app(identity: CurrentIdentity, db: object) -> FastAPI:
    app = FastAPI()
    app.include_router(server_router, prefix="/api")
    app.dependency_overrides[get_server_identity] = lambda: identity
    app.dependency_overrides[get_db] = lambda: db
    return app


def _identity(
    *, cookie: bool = True, assurance_level: str = "aal2"
) -> CurrentIdentity:
    user = User(
        id=uuid4(),
        email="server-admin@example.test",
        username="server_admin",
        status=UserStatus.ACTIVE.value,
        supabase_user_id=uuid4(),
    )
    return CurrentIdentity(user, uuid4(), cookie, False, assurance_level)


def _maintenance_routes() -> dict[tuple[str, str], object]:
    app = FastAPI()
    app.include_router(server_router, prefix="/api")
    found: dict[tuple[str, str], object] = {}
    for included in app.routes:
        contexts = getattr(included, "effective_route_contexts", None)
        if contexts is not None:
            for context in contexts():
                route = context.original_route
                for method in getattr(route, "methods", set()) - {"HEAD"}:
                    found[(method, context.path)] = route
        else:
            path = getattr(included, "path", "")
            for method in getattr(included, "methods", set()) - {"HEAD"}:
                found[(method, path)] = included
    return found


def test_expected_server_maintenance_routes_exist_with_server_operation_ids() -> None:
    expected = {
        ("GET", "/api/server/backups/status"): "server_get_backup_status",
        ("PATCH", "/api/server/backups/status"): "server_update_backup_policy",
        ("POST", "/api/server/backups"): "server_queue_backup",
        ("GET", "/api/server/backups"): "server_list_backups",
        ("POST", "/api/server/backups/{run_id}/retry"): "server_retry_backup",
        ("GET", "/api/server/version"): "server_get_running_version",
        ("POST", "/api/server/backups/exports"): "server_queue_backup_export",
        ("GET", "/api/server/backups/exports/{export_id}"): "server_get_backup_export",
        (
            "POST",
            "/api/server/backups/exports/{export_id}/download-admission",
        ): "server_admit_backup_export_download",
        (
            "GET",
            "/api/server/backups/exports/{export_id}/content",
        ): "server_download_backup_export_content",
        ("GET", "/api/server/rules"): "server_get_rules",
        ("PATCH", "/api/server/rules"): "server_update_rules",
        ("GET", "/api/server/security-events"): "server_list_security_events",
        ("GET", "/api/server/audit-logs"): "server_list_audit_logs",
        ("GET", "/api/server/notifications"): "server_list_notifications",
        ("GET", "/api/server/notifications/unread-count"): "server_unread_notification_count",
        ("POST", "/api/server/notifications/read-all"): "server_mark_all_notifications_read",
        (
            "POST",
            "/api/server/notifications/{notification_id}/read",
        ): "server_mark_notification_read",
    }
    routes = _maintenance_routes()
    for key, operation_id in expected.items():
        assert key in routes, f"missing route {key}"
        assert routes[key].operation_id == operation_id  # type: ignore[attr-defined]


def test_maintenance_modules_never_reference_organization_dependencies() -> None:
    referenced: set[str] = set()
    for path in sorted(SERVER_DIR.glob("maintenance_*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and node.id in FORBIDDEN_ORG_CALLS:
                referenced.add(f"{path.name}:{node.id}")
            elif isinstance(node, ast.Attribute) and node.attr in FORBIDDEN_ORG_CALLS:
                referenced.add(f"{path.name}:{node.attr}")
    assert referenced == set()


def test_secret_export_routes_hide_validation_values() -> None:
    app = _server_app(_identity(), Mock())
    client = TestClient(app)
    passphrase = "too short secret value"
    created = client.post(
        "/api/server/backups/exports",
        headers={"Idempotency-Key": "export-key-1"},
        json={"backup_run_id": str(uuid4()), "passphrase": "short"},
    )
    assert created.status_code == 422
    assert created.headers["cache-control"] == "no-store"
    assert "short" not in created.text
    assert created.json()["detail"][0]["type"] == "invalid_request"

    admitted = client.post(
        f"/api/server/backups/exports/{uuid4()}/download-admission",
        json={"password": passphrase, "extra": "hidden"},
    )
    assert admitted.status_code == 422
    assert admitted.headers["cache-control"] == "no-store"
    assert passphrase not in admitted.text
    assert "hidden" not in admitted.text


def test_retry_route_requires_idempotency_key() -> None:
    app = _server_app(_identity(), Mock())
    client = TestClient(app)
    response = client.post(f"/api/server/backups/{uuid4()}/retry")
    assert response.status_code == 422


def test_retry_route_returns_201_backup_run_with_server_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.systems.server import maintenance_router

    identity = _identity()
    source_id, new_id = uuid4(), uuid4()
    now = datetime.now(UTC)
    queued = SimpleNamespace(
        id=new_id,
        installation_id="inst-1",
        name="Nightly",
        provenance="manual",
        state="queued",
        requested_at=now,
        started_at=None,
        finished_at=None,
        reconciled_at=None,
        schedule="daily",
        retention_days=30,
        snapshot_id=None,
        manifest_sha256=None,
        verified_at=None,
        failure_code=None,
        expired_at=None,
    )
    db = Mock()
    db.get.return_value = queued
    recorded: list[object] = []
    monkeypatch.setattr(maintenance_router, "_retry_backup", lambda *_a: (new_id, False))
    monkeypatch.setattr(
        maintenance_router, "append_security_event", lambda _db, payload: recorded.append(payload)
    )
    monkeypatch.setattr(maintenance_router.backups_service, "installation_id", lambda _db: "inst-1")

    client = TestClient(_server_app(identity, db))
    response = client.post(
        f"/api/server/backups/{source_id}/retry",
        headers={"Idempotency-Key": "retry-1"},
    )
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["location"] == f"/api/server/backups?run_id={new_id}"
    parsed = BackupRunResponse.model_validate(response.json())
    assert parsed.id == new_id and parsed.state == "queued"
    assert len(recorded) == 1
    event = recorded[0]
    assert event.event_type == "job.retry"  # type: ignore[attr-defined]
    assert event.outcome == SecurityEventOutcome.SUCCESS  # type: ignore[attr-defined]
    assert event.source == "jobs"  # type: ignore[attr-defined]
    assert event.operation_id == new_id  # type: ignore[attr-defined]
    assert event.subject_id == source_id  # type: ignore[attr-defined]
    assert event.actor_id == identity.user.id  # type: ignore[attr-defined]
    db.commit.assert_called_once()


@pytest.mark.parametrize(
    "patch",
    [
        {},
        {"mfa_require_admin": True},
        {"mfa_require_member": True},
        {"mfa_require_guest": True},
        {"mfa_grace_days": 5},
        {"ip_allow_list": ["127.0.0.1/32"]},
        {"unknown": 1},
        {"session_timeout_minutes": 20},
        {"session_timeout_minutes": True},
        {"session_timeout_minutes": None},
        {"password_min_length": 11},
        {"session_retention_days": 0},
        {"security_event_retention_days": 3651},
        {"login_failed_attempt_threshold": 0},
    ],
)
def test_platform_rules_update_rejects_invalid_and_organization_fields(
    patch: dict[str, object],
) -> None:
    from app.systems.manage.workspace.security_schemas import PlatformSecurityUpdate

    with pytest.raises(ValidationError):
        PlatformSecurityUpdate.model_validate({"revision": 1, **patch})


def test_platform_rules_update_accepts_partial_and_nullable_fields() -> None:
    from app.systems.manage.workspace.security_schemas import PlatformSecurityUpdate

    parsed = PlatformSecurityUpdate.model_validate(
        {
            "revision": 2,
            "session_timeout_minutes": 30,
            "session_absolute_lifetime_minutes": None,
            "session_concurrent_limit": None,
        }
    )
    assert parsed.revision == 2
    assert parsed.session_timeout_minutes == 30
    assert parsed.session_absolute_lifetime_minutes is None
    assert parsed.session_concurrent_limit is None


def test_security_events_rejects_inverted_range() -> None:
    client = TestClient(_server_app(_identity(), Mock()))
    response = client.get(
        "/api/server/security-events",
        params={
            "occurred_after": "2026-05-02T00:00:00Z",
            "occurred_before": "2026-05-01T00:00:00Z",
        },
    )
    assert response.status_code == 422


def test_audit_logs_rejects_request_path_sort() -> None:
    client = TestClient(_server_app(_identity(), Mock()))
    response = client.get("/api/server/audit-logs", params={"sort_by": "request_path"})
    assert response.status_code == 422


def test_notifications_rejects_ascending_sort_and_invalid_status() -> None:
    client = TestClient(_server_app(_identity(), Mock()))
    assert (
        client.get("/api/server/notifications", params={"sort_order": "asc"}).status_code == 422
    )
    assert client.get("/api/server/notifications", params={"status": "read"}).status_code == 422


def test_server_audit_and_event_schemas_omit_private_fields() -> None:
    from app.systems.server.maintenance_records import (
        ServerAuditLogResponse,
        ServerSecurityEventResponse,
        changed_field_names,
    )

    now = datetime.now(UTC)
    assert changed_field_names({"a": "secret", "b": 1}, {"b": 2, "c": "person"}) == ["a", "b", "c"]
    assert changed_field_names(None, {"password_min_length": 16}) == ["password_min_length"]
    assert changed_field_names({"email": "x@example.test"}, None) == ["email"]
    assert changed_field_names(None, None) == []

    event = ServerSecurityEventResponse(
        event_type="job.retry",
        outcome=SecurityEventOutcome.SUCCESS,
        source="jobs",
        occurred_at=now,
        operation_id=uuid4(),
        actor_id=uuid4(),
        subject_id=uuid4(),
        request_id=uuid4(),
        reason=None,
    )
    assert set(event.model_dump()) == {
        "event_type",
        "outcome",
        "source",
        "occurred_at",
        "operation_id",
        "actor_id",
        "subject_id",
        "request_id",
        "reason",
    }
    with pytest.raises(ValidationError):
        ServerSecurityEventResponse.model_validate({**event.model_dump(), "labels": {"a": "b"}})
    with pytest.raises(ValidationError):
        ServerSecurityEventResponse.model_validate({**event.model_dump(), "metadata": {"a": "b"}})

    audit = ServerAuditLogResponse(
        id=uuid4(),
        created_at=now,
        action=AuditAction.UPDATE,
        entity_type="platform_settings",
        entity_id=uuid4(),
        performed_by=uuid4(),
        changed_fields=["session_timeout_minutes"],
    )
    assert set(audit.model_dump()) == {
        "id",
        "created_at",
        "action",
        "entity_type",
        "entity_id",
        "performed_by",
        "changed_fields",
    }
    with pytest.raises(ValidationError):
        ServerAuditLogResponse.model_validate({**audit.model_dump(), "before": {"k": "v"}})


@pytest.mark.parametrize(
    ("case", "expected_status"),
    [
        ("valid", 200),
        ("non-cookie", 403),
        ("no-operator", 404),
        ("two-operators", 404),
        ("inactive", 401),
        ("aal1-claim", 403),
        ("revoked", 401),
        ("provider-mismatch", 401),
        ("cutoff", 401),
        ("expired-claim", 401),
    ],
)
def test_locked_identity_server_admin_path_rechecks_authority(
    monkeypatch: pytest.MonkeyPatch, case: str, expected_status: int
) -> None:
    identity = _identity(cookie=case != "non-cookie")
    now = datetime.now(UTC)
    provider_session_id = uuid4()
    issued_at = now - timedelta(minutes=5)
    actor = User(
        id=identity.user.id,
        email=identity.user.email,
        username=identity.user.username,
        status=UserStatus.DISABLED.value if case == "inactive" else UserStatus.ACTIVE.value,
        supabase_user_id=identity.user.supabase_user_id,
        tokens_valid_after=now - timedelta(minutes=1) if case == "cutoff" else None,
    )
    session = SimpleNamespace(
        id=identity.session_id,
        user_id=actor.id,
        provider_user_id=actor.supabase_user_id,
        provider_session_id=uuid4() if case == "provider-mismatch" else provider_session_id,
        revoked_at=now if case == "revoked" else None,
        created_at=now - timedelta(minutes=10),
        refreshed_at=now - timedelta(minutes=1),
        expires_at=now + timedelta(minutes=30),
    )
    claims = SimpleNamespace(
        user_id=actor.supabase_user_id,
        session_id=provider_session_id,
        assurance_level="aal1" if case == "aal1-claim" else "aal2",
        issued_at=issued_at,
        expires_at=(
            now - timedelta(seconds=1) if case == "expired-claim" else now + timedelta(minutes=10)
        ),
    )
    operators = (
        []
        if case == "no-operator"
        else [actor.id, uuid4()]
        if case == "two-operators"
        else [actor.id]
    )
    db = Mock()
    db.scalar.side_effect = [actor, session, now]
    db.scalars.return_value.all.return_value = operators
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(downloads, "get_server_identity", lambda *_a: identity)
    monkeypatch.setattr(
        downloads,
        "get_supabase_auth_client",
        lambda: SimpleNamespace(verify_access_token=lambda _tok: claims),
    )
    monkeypatch.setattr(
        downloads,
        "load_platform_policy",
        lambda _db: SimpleNamespace(
            session_timeout_minutes=60, session_absolute_lifetime_minutes=None
        ),
    )
    request = SimpleNamespace(cookies={"slateops_access": "tok"})

    if expected_status == 200:
        fresh, expiry = downloads.locked_identity(db, request, server_admin=True)  # type: ignore[arg-type]
        assert fresh is identity
        assert expiry > now
    else:
        with pytest.raises(HTTPException) as refused:
            downloads.locked_identity(db, request, server_admin=True)  # type: ignore[arg-type]
        assert refused.value.status_code == expected_status


@pytest.mark.parametrize("has_totp", [False, True])
def test_locked_identity_checks_verified_totp_without_extra_provider_call(
    monkeypatch: pytest.MonkeyPatch, has_totp: bool
) -> None:
    # Break: backup export download accepts aal2 without verified TOTP or refetches cache (X2).
    from app.core.integrations.supabase_auth import ProviderFactor, ProviderUser
    from app.systems.server import access as server_access

    identity = _identity(cookie=True)
    actor = identity.user
    now = datetime.now(UTC)
    provider_session_id = uuid4()
    factors = (ProviderFactor(uuid4(), "totp", "verified"),) if has_totp else ()
    cached_user = ProviderUser(
        actor.supabase_user_id, None, actor.email, factors=factors  # type: ignore[arg-type]
    )
    session = SimpleNamespace(
        id=identity.session_id,
        user_id=actor.id,
        provider_user_id=actor.supabase_user_id,
        provider_session_id=provider_session_id,
        revoked_at=None,
        created_at=now - timedelta(minutes=10),
        refreshed_at=now - timedelta(minutes=1),
        expires_at=now + timedelta(minutes=30),
    )
    claims = SimpleNamespace(
        user_id=actor.supabase_user_id,
        session_id=provider_session_id,
        assurance_level="aal2",
        issued_at=now - timedelta(minutes=5),
        expires_at=now + timedelta(minutes=10),
    )
    db = Mock()
    db.scalars.return_value.all.return_value = [actor.id]
    db.scalar.side_effect = [actor, session, now]
    client = Mock()
    client.verify_access_token.return_value = claims
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(server_access, "get_mfa_identity", lambda *_a: identity)
    monkeypatch.setattr(
        server_access, "recent_provider_user", lambda _pid: cached_user, raising=False
    )
    monkeypatch.setattr(server_access, "get_supabase_auth_client", lambda: client, raising=False)
    monkeypatch.setattr(downloads, "get_supabase_auth_client", lambda: client)
    monkeypatch.setattr(
        downloads,
        "load_platform_policy",
        lambda _db: SimpleNamespace(
            session_timeout_minutes=60, session_absolute_lifetime_minutes=None
        ),
    )
    request = SimpleNamespace(cookies={"slateops_access": "tok"})

    if has_totp:
        fresh, expiry = downloads.locked_identity(db, request, server_admin=True)  # type: ignore[arg-type]
        assert fresh is identity
        assert expiry > now
    else:
        with pytest.raises(HTTPException) as refused:
            downloads.locked_identity(db, request, server_admin=True)  # type: ignore[arg-type]
        assert refused.value.status_code == 403
        assert refused.value.detail["code"] == "mfa_required"  # type: ignore[index]
    client.get_admin_user.assert_not_called()

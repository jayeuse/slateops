"""Avatar route query validation without a database or storage provider."""

from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import Response
from fastapi.testclient import TestClient

from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.database import get_db
from app.systems.access.users import router as users_router
from app.systems.access.users.avatar_delivery import get_avatar_identity
from app.systems.platform.files.storage import get_storage
from tests.route_app_support import route_app


def _identity(user_id):
    return CurrentIdentity(
        user=SimpleNamespace(id=user_id),
        session_id=uuid4(),
        cookie_authenticated=False,
        setup_only=False,
    )


def test_only_the_two_thumbnail_sizes_are_served() -> None:
    application = route_app()
    user_id = uuid4()
    application.dependency_overrides[get_avatar_identity] = lambda: _identity(user_id)
    application.dependency_overrides[get_db] = lambda: Mock()
    application.dependency_overrides[get_storage] = lambda: Mock()
    try:
        with TestClient(application) as client:
            response = client.get(f"/api/users/{user_id}/avatar", params={"size": 1024})
    finally:
        application.dependency_overrides.clear()
    assert response.status_code == 422, response.text
    assert [error["loc"] for error in response.json()["detail"]] == [["query", "size"]]


@pytest.mark.parametrize("org", ["not-a-uuid", ""])
def test_avatar_query_rejects_malformed_selector(
    org: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    application = route_app()
    assert get_avatar_identity not in application.dependency_overrides
    user_id = uuid4()
    delivered: list[object] = []

    def deliver(*args: object, **kwargs: object) -> Response:
        delivered.append(args)
        return Response(status_code=200)

    monkeypatch.setattr(users_router, "deliver_avatar", deliver)
    application.dependency_overrides[get_account_identity] = lambda: _identity(user_id)
    application.dependency_overrides[get_db] = lambda: Mock()
    application.dependency_overrides[get_storage] = lambda: Mock()
    try:
        with TestClient(application) as client:
            refused = client.get(f"/api/users/{user_id}/avatar", params={"org": org})
    finally:
        application.dependency_overrides.clear()
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"][0]["loc"] == ["query", "org"]
    assert delivered == []


def test_avatar_query_accepts_a_valid_org_through_the_real_identity_dependency(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    application = route_app()
    assert get_avatar_identity not in application.dependency_overrides
    user_id = uuid4()
    delivered: list[object] = []

    def deliver(*args: object, **kwargs: object) -> Response:
        delivered.append(args)
        return Response(status_code=200)

    monkeypatch.setattr(users_router, "deliver_avatar", deliver)
    application.dependency_overrides[get_account_identity] = lambda: _identity(user_id)
    application.dependency_overrides[get_db] = lambda: Mock()
    application.dependency_overrides[get_storage] = lambda: Mock()
    try:
        with TestClient(application) as client:
            accepted = client.get(
                f"/api/users/{user_id}/avatar", params={"org": str(uuid4())}
            )
    finally:
        application.dependency_overrides.clear()
    assert accepted.status_code == 200, accepted.text
    assert len(delivered) == 1

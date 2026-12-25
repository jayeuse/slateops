"""The record query routes refuse unauthenticated requests and validate new filter operators."""

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.sandbox.records.query_schemas import QueryFilter
from tests.organization_scope_support import scoped_override
from tests.route_app_support import route_app


def test_query_requires_authentication() -> None:
    with TestClient(route_app()) as client:
        response = client.post("/api/records/query", json={})
    assert response.status_code == 401


def test_grouped_and_aggregate_queries_require_authentication() -> None:
    with TestClient(route_app()) as client:
        grouped = client.post("/api/records/grouped-query", json={})
        aggregate = client.post("/api/records/aggregate-query", json={})
    assert grouped.status_code == 401
    assert aggregate.status_code == 401


@pytest.mark.parametrize(
    ("kind", "operator", "value"),
    [
        ("date", "relative_date", "today"),
        ("date", "relative_date", "this_week"),
        ("datetime", "relative_date", "this_month"),
        ("date", "between", {"min": "2026-12-01", "max": "2026-12-31"}),
        ("datetime", "between", {"min": "2026-12-01", "max": None}),
        ("datetime", "between", {"min": None, "max": "2026-12-31"}),
        ("int", "between", {"min": 10, "max": 50}),
        ("number", "between", {"min": 1.5, "max": 1.5}),
        ("decimal", "between", {"min": "9007199254740992", "max": "9007199254740993"}),
        ("user", "eq", "me"),
        ("user", "neq", "me"),
        ("user", "in", ["me", str(uuid7())]),
    ],
)
def test_query_filter_accepts_relative_date_between_and_me(
    kind: str, operator: str, value: object
) -> None:
    parsed = QueryFilter.model_validate(
        {"field_id": uuid7(), "expected_type": kind, "operator": operator, "value": value}
    )
    assert parsed.operator == operator


@pytest.mark.parametrize(
    ("kind", "operator", "value"),
    [
        ("date", "relative_date", "last_week"),
        ("date", "relative_date", None),
        ("text", "relative_date", "today"),
        ("int", "relative_date", "today"),
        ("date", "relative_date", ["today"]),
        ("date", "between", {"min": None, "max": None}),
        ("date", "between", {}),
        ("date", "between", {"min": "2026-12-31", "max": "2026-12-01"}),
        ("datetime", "between", {"min": "2026-12-01T00:00:00Z", "max": "2026-12-02"}),
        ("date", "between", {"min": "2026-02-30", "max": None}),
        ("int", "between", {"min": 50, "max": 10}),
        ("int", "between", {"min": True, "max": 10}),
        ("number", "between", {"min": 5.5, "max": 2.5}),
        ("decimal", "between", {"min": "10.5", "max": "10.4"}),
        ("decimal", "between", {"min": 10, "max": 20}),
        ("text", "between", {"min": "a", "max": "z"}),
        ("select", "between", {"min": "a", "max": "z"}),
        ("int", "between", {"min": 1, "max": 2, "extra": 3}),
        ("int", "between", 10),
        ("int", "eq", {"min": 1, "max": 2}),
    ],
)
def test_query_filter_rejects_invalid_relative_date_and_between(
    kind: str, operator: str, value: object
) -> None:
    with pytest.raises(ValidationError):
        QueryFilter.model_validate(
            {"field_id": uuid7(), "expected_type": kind, "operator": operator, "value": value}
        )


@pytest.mark.parametrize(
    ("kind", "operator", "value"),
    [
        ("date", "relative_date", "last_year"),
        ("int", "between", {"min": 50, "max": 10}),
        ("date", "between", {"min": None, "max": None}),
    ],
)
def test_query_route_returns_422_for_invalid_relative_date_and_between(
    kind: str, operator: str, value: object
) -> None:
    app = route_app()
    actor = User(id=uuid7(), email="filter@example.test", username="filter_user", status="active")
    app.dependency_overrides[get_current_user] = scoped_override(lambda: actor)
    app.dependency_overrides[get_db] = lambda: None
    with TestClient(app) as client:
        response = client.post(
            "/api/records/query",
            json={
                "module_id": str(uuid7()),
                "definition": {
                    "version": 1,
                    "filters": [
                        {
                            "field_id": str(uuid7()),
                            "expected_type": kind,
                            "operator": operator,
                            "value": value,
                        }
                    ],
                },
            },
        )
    assert response.status_code == 422

"""Rule requests that the PostgreSQL rule tests share."""

from typing import Any
from uuid import UUID

from fastapi.testclient import TestClient


def create_and_enable_rule(client: TestClient, module_id: UUID, body: dict[str, Any]) -> UUID:
    created = client.post(f"/api/modules/{module_id}/automations", json=body)
    assert created.status_code == 201, created.text
    rule_id = UUID(created.json()["id"])
    updated_at = created.json()["updated_at"]
    enabled = client.patch(
        f"/api/automations/{rule_id}",
        json={"enabled": True},
        headers={"If-Match": f'"{updated_at}"'},
    )
    assert enabled.status_code == 200, enabled.text
    return rule_id

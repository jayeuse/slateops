"""Exact ordered payload objects shared by Sandbox test documents."""

from __future__ import annotations


def sandbox_document_payload(
    *,
    design: dict[str, object],
) -> dict[str, object]:
    return {
        "kind": "slateops-sandbox",
        "schemaVersion": 5,
        "design": design,
    }


def field_payload(
    field_id: str,
    name: str,
    field_type: str,
    *,
    config: dict[str, object],
) -> dict[str, object]:
    return {"id": field_id, "name": name, "type": field_type, "config": config}


def trigger_payload(
    trigger_id: str,
    name: str,
    *,
    enabled: bool,
    priority: int,
    trigger: dict[str, object],
    condition_group: dict[str, object],
    actions: list[dict[str, object]],
) -> dict[str, object]:
    """Version 4 trigger shape, kept only for the T2 runtime slice to delete."""
    return {
        "id": trigger_id,
        "name": name,
        "enabled": enabled,
        "priority": priority,
        "trigger": trigger,
        "conditionGroup": condition_group,
        "actions": actions,
    }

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

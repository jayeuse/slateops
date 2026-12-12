"""Publication live-state digest construction."""

import json
from hashlib import sha256

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxBinding
from app.systems.sandbox.publications.snapshot import (
    PublicationSnapshot,
    load_publication_snapshot,
)
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge


def live_state_digest(
    db: Session,
    bindings: list[SandboxBinding],
    timezone: str,
    *,
    snapshot: PublicationSnapshot | None = None,
    derived: list[list[object]] | None = None,
) -> str:
    if snapshot is None:
        snapshot = load_publication_snapshot(db, bindings)
    rows: list[dict[str, object]] = []
    for binding in bindings:
        target = snapshot.binding_target(binding)
        if target is None:
            rows.append(
                {
                    "kind": binding.kind,
                    "sandbox": binding.sandbox_id,
                    "bindingId": str(binding.id),
                    "bindingUpdated": binding.updated_at.isoformat(),
                    "bindingDeleted": binding.is_deleted,
                    "missing": True,
                }
            )
            continue
        rows.append(
            {
                "kind": binding.kind,
                "sandbox": binding.sandbox_id,
                "bindingId": str(binding.id),
                "bindingUpdated": binding.updated_at.isoformat(),
                "bindingDeleted": binding.is_deleted,
                "id": str(target.id),
                "updated": target.updated_at.isoformat(),
                "deleted": target.is_deleted,
            }
        )
    structural = {
        "departments": [
            (str(identifier), name, deleted, updated.isoformat())
            for identifier, name, deleted, updated in db.execute(
                select(
                    Department.id,
                    Department.department_name,
                    Department.is_deleted,
                    Department.updated_at,
                ).order_by(Department.id)
            )
        ],
        "modules": [
            (
                str(row.id),
                str(row.department_id),
                row.module_name,
                str(row.title_field_id) if row.title_field_id is not None else None,
                row.is_deleted,
                row.updated_at.isoformat(),
            )
            for row in db.execute(
                select(
                    Module.id,
                    Module.department_id,
                    Module.module_name,
                    Module.title_field_id,
                    Module.is_deleted,
                    Module.updated_at,
                ).order_by(Module.id)
            )
        ],
        "fields": [
            (
                str(row.id),
                str(row.module_id),
                row.name,
                row.type,
                row.position,
                row.required,
                row.config,
                row.audit_redacted,
                row.relationship_target_module_id and str(row.relationship_target_module_id),
                row.relationship_multiple_targets,
                row.relationship_multiple_sources,
                row.is_deleted,
                row.updated_at.isoformat(),
            )
            for row in db.execute(
                select(
                    Field.id,
                    Field.module_id,
                    Field.name,
                    Field.type,
                    Field.position,
                    Field.required,
                    Field.config,
                    Field.audit_redacted,
                    Field.relationship_target_module_id,
                    Field.relationship_multiple_targets,
                    Field.relationship_multiple_sources,
                    Field.is_deleted,
                    Field.updated_at,
                ).order_by(Field.id)
            )
        ],
        "records": [
            (str(identifier), str(module_id), deleted, _digest(data))
            for identifier, module_id, deleted, data in db.execute(
                select(Record.id, Record.module_id, Record.is_deleted, Record.data)
                .order_by(Record.id)
                .execution_options(yield_per=500)
            )
        ],
        "edges": [
            (
                str(row.id),
                str(row.field_id),
                str(row.source_record_id),
                str(row.target_record_id),
                row.is_deleted,
                row.updated_at.isoformat(),
            )
            for row in db.execute(
                select(
                    RelationshipEdge.id,
                    RelationshipEdge.field_id,
                    RelationshipEdge.source_record_id,
                    RelationshipEdge.target_record_id,
                    RelationshipEdge.is_deleted,
                    RelationshipEdge.updated_at,
                ).order_by(RelationshipEdge.id)
            )
        ],
    }
    payload: dict[str, object] = {"timezone": timezone, "bindings": rows, "live": structural}
    if derived:
        # SD25: only the links and targets of departments this publish renames or changes state.
        payload["derived"] = derived
    return _digest(payload)


def _digest(value: object) -> str:
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

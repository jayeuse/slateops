"""Bounded CSV conversion and creation through the ordinary record pipeline."""

import json
import re
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from decimal import Decimal
from hashlib import sha256
from math import isfinite
from types import SimpleNamespace
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.policy import service as policy_service
from app.systems.manage.audit.context import get_audit_context
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import require_records
from app.systems.sandbox.calculated import rollups, settle, settle_effects
from app.systems.sandbox.calculated.settle import RecordChange, record_cause, settle_records
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.evaluate import (
    GuardRefused,
    _active_module_guards,
    evaluate_guards_for_record,
    has_org_guards,
)
from app.systems.sandbox.guards.schemas import GuardError
from app.systems.sandbox.guards.status_paths import (
    active_module_status_paths,
    evaluate_status_paths_for_change,
)
from app.systems.sandbox.record_triggers.outbox import enqueue_record_event
from app.systems.sandbox.records.assignment_notifications import notify_record_assignments
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    RecordValidationIssue,
    prepare_record_creation,
)


@dataclass
class PreparedImportRow:
    row_number: int
    data: dict[str, Any]
    issues: list[RecordValidationIssue] = dataclass_field(default_factory=list)
    record_id: UUID | None = None


def creation_schema_digest(fields: list[Field]) -> str:
    schema = [
        {
            "id": str(field.id),
            "name": field.name,
            "type": field.type,
            "required": field.required,
            "position": field.position,
            "config": field.config,
        }
        for field in sorted(fields, key=lambda item: (item.position, str(item.id)))
        if not field.is_deleted and FieldType(field.type) is not FieldType.RELATIONSHIP
    ]
    return sha256(json.dumps(schema, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def selected_import_fields(
    fields: list[Field], mapping: list[tuple[int, UUID]], defaults: dict[str, Any]
) -> dict[int, Field]:
    active = {
        str(field.id): field
        for field in fields
        if not field.is_deleted
        and FieldType(field.type) not in {FieldType.RELATIONSHIP, FieldType.CALCULATED}
    }
    if any(str(field_id) not in active for _, field_id in mapping) or set(defaults) - active.keys():
        raise ValueError("Mapping and defaults must use active primitive fields in this module")
    return {column: active[str(field_id)] for column, field_id in mapping}


def _converted_cell(field: Field, cell: str) -> Any:
    kind = FieldType(field.type)
    if kind in {FieldType.TEXT, FieldType.LONG_TEXT, FieldType.EMAIL, FieldType.URL}:
        return cell
    if not cell.strip():
        return None
    if kind is FieldType.INTEGER:
        if re.fullmatch(r"[+-]?[0-9]+", cell.strip()) is None:
            raise ValueError("Integer must be a whole base-10 number")
        try:
            return int(cell.strip(), 10)
        except ValueError as error:
            raise ValueError("Integer must be a whole base-10 number") from error
    if kind is FieldType.NUMBER:
        try:
            number = float(cell)
        except ValueError as error:
            raise ValueError("Number must be finite") from error
        if not isfinite(number):
            raise ValueError("Number must be finite")
        return number
    if kind is FieldType.BOOLEAN:
        value = cell.strip().lower()
        if value not in {"true", "false"}:
            raise ValueError("Boolean must be true or false")
        return value == "true"
    if kind is FieldType.USER:
        try:
            return str(UUID(cell))
        except ValueError as error:
            raise ValueError("User must be a UUID") from error
    if kind is FieldType.SELECT:
        options = field.config.get("options", [])
        if not isinstance(options, list):
            raise ValueError("Select has invalid options")
        if any(isinstance(option, dict) and option.get("id") == cell for option in options):
            return cell
        matches = [
            option.get("id")
            for option in options
            if isinstance(option, dict) and option.get("label") == cell
        ]
        if len(matches) > 1:
            raise ValueError("Select label is ambiguous")
        if len(matches) != 1:
            raise ValueError("Select must match an option ID or label")
        return matches[0]
    # Decimal/date/datetime retain the existing canonical/ISO validation rules.
    return cell


def prepare_import_rows(
    db: Session,
    module_id: UUID,
    fields: list[Field],
    selected: dict[int, Field],
    rows: list[tuple[int, list[str]]],
    defaults: dict[str, Any],
) -> list[PreparedImportRow]:
    prepared = []
    for row_number, cells in rows:
        data = dict(defaults)
        issues: list[RecordValidationIssue] = []
        for column, field in selected.items():
            try:
                data[str(field.id)] = _converted_cell(field, cells[column])
            except ValueError as error:
                if len(issues) < 20:
                    issues.append(
                        RecordValidationIssue(
                            "ambiguous_select"
                            if str(error) == "Select label is ambiguous"
                            else "invalid_field_value",
                            field.id,
                            str(error),
                        )
                    )
        if issues:
            prepared.append(PreparedImportRow(row_number, {}, issues))
            continue
        try:
            normalized = prepare_record_creation(db, module_id, data, fields)
        except RecordValidationError as error:
            prepared.append(PreparedImportRow(row_number, {}, list(error.issues)))
        else:
            prepared.append(PreparedImportRow(row_number, normalized))
    return prepared


def evaluate_import_preview_guards(
    db: Session, module_id: UUID, fields: list[Field], rows: list[PreparedImportRow]
) -> None:
    """Evaluate formulas and active guards in memory on import preview (spec 4.2, 5)."""

    if not rows or not fields:
        return
    org_id = fields[0].org_id
    if not has_org_guards(db, org_id) or not rollups.has_feature(db, Feature.AUTOMATIONS):
        return
    mod_guards = _active_module_guards(db, org_id, [module_id]).get(module_id) or []
    status_paths = active_module_status_paths(db, org_id, [module_id]).get(module_id) or []
    if not mod_guards and not status_paths:
        return
    fields_by_id = {f.id: f for f in fields if not f.is_deleted}
    calc_fields = (
        [f for f in fields if not f.is_deleted and f.type == FieldType.CALCULATED]
        if mod_guards
        else []
    )
    rollup_answers: dict[tuple[str, str, str | None, str], Decimal | None] = {}
    if calc_fields:
        _lookups_by_mod, rollups_by_mod, _in, _out, _m = settle._collect_path_specs(calc_fields)
        rollup_answers = {
            (path.link, path.direction, path.field, fn): (Decimal(0) if fn == "COUNT" else None)
            for _f, path, fn in rollups_by_mod.get(module_id, ())
        }
    person = get_audit_context(db).performed_by
    group_cache: dict[UUID, frozenset[UUID]] = {}

    def _get_groups(uid: UUID) -> frozenset[UUID]:
        if uid not in group_cache:
            group_cache[uid] = policy_service.live_group_ids(db, uid)
        return group_cache[uid]

    placeholder_id = uuid7()
    for row in rows:
        if row.issues:
            continue
        errors: list[GuardError] = []
        if status_paths:
            preview_record = SimpleNamespace(
                id=placeholder_id, module_id=module_id, is_deleted=False, data=row.data
            )
            errors.extend(
                evaluate_status_paths_for_change(
                    status_paths,
                    preview_record,
                    created=True,
                    previous_data=None,
                    fields_by_id=fields_by_id,
                    person=person,
                    get_groups=_get_groups,
                )
            )
        if mod_guards:
            computed = (
                settle._compute_record_calculated(
                    calc_fields,
                    row.data,
                    lookups={},
                    rollup_answers=rollup_answers,
                )
                if calc_fields
                else {}
            )
            cond_errors, _warnings = evaluate_guards_for_record(
                mod_guards, placeholder_id, row.data, computed, fields_by_id
            )
            errors.extend(cond_errors)
        for err in errors:
            if len(row.issues) < 20:
                row.issues.append(
                    RecordValidationIssue("guard_refused", None, err.message)
                )


def create_import_records(db: Session, module_id: UUID, rows: list[PreparedImportRow]) -> None:
    """Attach each valid row and its event; the route owns the single commit."""

    # Edition limit (spec editions.md ED-5): the whole import or nothing.
    require_records(db, module_id, adding=sum(1 for row in rows if not row.issues))
    fields = settle_effects.module_fields_with_calculated_cache(db, module_id)
    for row in rows:
        if row.issues:
            continue
        try:
            with db.begin_nested():
                record = Record(org_id=fields[0].org_id, module_id=module_id, data=row.data)
                db.add(record)
                db.flush()
                event = enqueue_record_event(db, record, previous=None)
                notify_record_assignments(
                    db,
                    record,
                    previous=None,
                    fields=fields,
                )
                settle_records(
                    db,
                    [RecordChange(record=record, event=event, created=True)],
                    cause=record_cause(),
                    loaded_fields=fields,
                )
                row.record_id = record.id
        except GuardRefused as error:
            row.record_id = None
            for err in error.errors:
                if len(row.issues) < 20:
                    row.issues.append(
                        RecordValidationIssue("guard_refused", None, err.message)
                    )

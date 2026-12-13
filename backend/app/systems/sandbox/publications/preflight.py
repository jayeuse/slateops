"""Document-only publication blockers that prevent persistence failures."""

from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.schemas import SandboxDocument
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import validate_module_schema
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxBinding
from app.systems.sandbox.publications.rules import (
    _field_key,
    _field_type,
    operational_config,
    relationship_metadata,
)
from app.systems.sandbox.publications.schemas import PublicationBlocker


def structure_name_blockers(document: SandboxDocument) -> list[PublicationBlocker]:
    blockers: list[PublicationBlocker] = []
    department_names: set[str] = set()
    for department in document.design.departments:
        if department.closed:
            continue
        if department.name not in department_names:
            department_names.add(department.name)
            continue
        blockers.append(
            PublicationBlocker(
                code="department_name_conflict",
                message="Active department names must be unique",
                target_id=department.id,
            )
        )
    module_names: set[tuple[str, str]] = set()
    for module in document.design.modules:
        key = (module.department_id, module.name)
        if module.closed:
            continue
        if key not in module_names:
            module_names.add(key)
            continue
        blockers.append(
            PublicationBlocker(
                code="module_name_conflict",
                message="Active module names must be unique within a department",
                target_id=module.id,
            )
        )
    return blockers


def live_name_blockers(
    db: Session,
    document: SandboxDocument,
    bindings: dict[Any, dict[str, SandboxBinding]],
) -> list[PublicationBlocker]:
    blockers: list[PublicationBlocker] = []
    bound_department_ids = {
        binding.department_id
        for binding in bindings["department"].values()
        if binding.department_id is not None
    }
    bound_module_ids = {
        binding.module_id
        for binding in bindings["module"].values()
        if binding.module_id is not None
    }
    department_names = {
        department.name for department in document.design.departments if not department.closed
    }
    live_department_names: set[str] = set()
    if department_names:
        department_statement = select(Department.department_name).where(
            Department.department_name.in_(department_names),
            Department.is_deleted.is_(False),
        )
        if bound_department_ids:
            department_statement = department_statement.where(
                Department.id.not_in(bound_department_ids)
            )
        live_department_names = set(db.scalars(department_statement))
    for department in document.design.departments:
        if not department.closed and department.name in live_department_names:
            blockers.append(
                PublicationBlocker(
                    code="department_name_conflict",
                    message="Active department name is already in use",
                    target_id=department.id,
                )
            )
    candidate_module_pairs: set[tuple[Any, str]] = set()
    for module in document.design.modules:
        if module.closed:
            continue
        department_binding = bindings["department"].get(module.department_id)
        if department_binding is None or department_binding.department_id is None:
            continue
        candidate_module_pairs.add((department_binding.department_id, module.name))
    live_module_pairs: set[tuple[Any, str]] = set()
    if candidate_module_pairs:
        module_statement = select(Module.department_id, Module.module_name).where(
            tuple_(Module.department_id, Module.module_name).in_(candidate_module_pairs),
            Module.is_deleted.is_(False),
        )
        if bound_module_ids:
            module_statement = module_statement.where(Module.id.not_in(bound_module_ids))
        live_module_pairs = {
            (department_id, module_name)
            for department_id, module_name in db.execute(module_statement)
        }
    for module in document.design.modules:
        if module.closed:
            continue
        department_binding = bindings["department"].get(module.department_id)
        if (
            department_binding is not None
            and department_binding.department_id is not None
            and (department_binding.department_id, module.name) in live_module_pairs
        ):
            blockers.append(
                PublicationBlocker(
                    code="module_name_conflict",
                    message="Active module name is already in use within this department",
                    target_id=module.id,
                )
            )
    bound_live_module_ids: dict[str, UUID] = {}
    for module in document.design.modules:
        binding = bindings["module"].get(module.id)
        if module.closed or binding is None or binding.module_id is None:
            continue
        bound_live_module_ids[module.id] = binding.module_id
    candidate_field_names: set[tuple[UUID, str]] = set()
    for module in document.design.modules:
        live_module_id = bound_live_module_ids.get(module.id)
        if live_module_id is None or module.closed:
            continue
        for field in module.fields:
            if not field.closed:
                candidate_field_names.add((live_module_id, field.name))
    for relationship in document.design.relationships:
        live_module_id = bound_live_module_ids.get(relationship.source_module_id)
        if live_module_id is not None:
            candidate_field_names.add((live_module_id, relationship.name))
    live_unbound_names: dict[UUID, set[str]] = {}
    if candidate_field_names:
        for live_field in db.scalars(
            select(Field).where(
                tuple_(Field.module_id, Field.name).in_(candidate_field_names),
                Field.is_deleted.is_(False),
                Field.added_by_department_id.is_not(None),
            )
        ).all():
            live_unbound_names.setdefault(live_field.module_id, set()).add(live_field.name)
    for module in document.design.modules:
        if module.closed:
            continue
        live_module_id = bound_live_module_ids.get(module.id)
        unbound_names = live_unbound_names.get(live_module_id) if live_module_id else None
        if not unbound_names:
            continue
        for field in module.fields:
            if not field.closed and field.name in unbound_names:
                blockers.append(
                    PublicationBlocker(
                        code="field_name_conflict",
                        message="Rename this field or the field added in OpenView",
                        target_id=_field_key(module.id, field.id),
                    )
                )
    for relationship in document.design.relationships:
        live_module_id = bound_live_module_ids.get(relationship.source_module_id)
        unbound_names = live_unbound_names.get(live_module_id) if live_module_id else None
        if unbound_names and relationship.name in unbound_names:
            blockers.append(
                PublicationBlocker(
                    code="field_name_conflict",
                    message="Rename this field or the field added in OpenView",
                    target_id=relationship.id,
                )
            )
    return blockers


def module_schema_blockers(document: SandboxDocument) -> list[PublicationBlocker]:
    modules = {module.id: module for module in document.design.modules}
    relationships_by_source: dict[str, list[Any]] = {}
    for relationship in document.design.relationships:
        source = modules.get(relationship.source_module_id)
        target = modules.get(relationship.target_module_id)
        if source is None or target is None or source.closed or target.closed:
            continue
        relationships_by_source.setdefault(relationship.source_module_id, []).append(relationship)
    blockers: list[PublicationBlocker] = []
    for module in document.design.modules:
        if module.closed:
            continue
        try:
            fields = [
                Field(
                    module_id=uuid4(),
                    name=field.name,
                    type=FieldType(_field_type(field)),
                    position=position,
                    required=field.required,
                    config=operational_config(field),
                )
                for position, field in enumerate(item for item in module.fields if not item.closed)
            ]
            for relationship in relationships_by_source.get(module.id, []):
                multiple_targets, multiple_sources = relationship_metadata(relationship)
                fields.append(
                    Field(
                        module_id=uuid4(),
                        name=relationship.name,
                        type=FieldType.RELATIONSHIP,
                        position=len(fields),
                        required=False,
                        config={},
                        relationship_target_module_id=uuid4(),
                        relationship_multiple_targets=multiple_targets,
                        relationship_multiple_sources=multiple_sources,
                    )
                )
            validate_module_schema(fields)
        except ValueError as error:
            blockers.append(
                PublicationBlocker(
                    code="module_schema_invalid",
                    message=str(error),
                    target_id=module.id,
                )
            )
    return blockers

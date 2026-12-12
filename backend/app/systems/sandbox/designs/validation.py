"""Pure semantic validation for the portable Sandbox design document."""

from __future__ import annotations

from collections import Counter

from app.systems.sandbox.designs.mapping_validation import (
    fields_compatible,
    title_field_issue,
)
from app.systems.sandbox.designs.schemas import (
    DesignField,
    FieldMapping,
    SandboxDocument,
    ValidationIssue,
)
from app.systems.sandbox.designs.validation_indexes import (
    ValidationIndexes as _ValidationIndexes,
)
from app.systems.sandbox.designs.validation_indexes import (
    build_indexes as _build_indexes,
)


def validate_document(document: SandboxDocument | dict[str, object]) -> list[ValidationIssue]:
    """Return repairable semantic errors after strict schema validation."""

    parsed = document
    if not isinstance(parsed, SandboxDocument):
        parsed = SandboxDocument.model_validate(parsed)
    indexes = _build_indexes(parsed)
    issues: list[ValidationIssue] = []
    departments = {item.id for item in parsed.design.departments}
    for module in parsed.design.modules:
        if module.department_id not in departments:
            issues.append(
                _issue("module.department_missing", "Module department does not exist", module.id)
            )
        if title_issue := title_field_issue(module):
            issues.append(title_issue)
    for relationship in parsed.design.relationships:
        source_fields = indexes.fields.get(relationship.source_module_id, set())
        target_fields = indexes.fields.get(relationship.target_module_id, set())
        if relationship.source_module_id not in indexes.modules:
            issues.append(
                _issue(
                    "relationship.source_module_missing",
                    "Relationship source module does not exist",
                    relationship.id,
                )
            )
        if relationship.target_module_id not in indexes.modules:
            issues.append(
                _issue(
                    "relationship.target_module_missing",
                    "Relationship target module does not exist",
                    relationship.id,
                )
            )
        for mapping in relationship.field_mappings:
            if mapping.source_field_id not in source_fields:
                issues.append(
                    _issue(
                        "relationship.source_field_missing",
                        "Relationship mapping source field does not exist on its source module",
                        relationship.id,
                    )
                )
            if mapping.target_field_id not in target_fields:
                issues.append(
                    _issue(
                        "relationship.target_field_missing",
                        "Relationship mapping target field does not exist on its target module",
                        relationship.id,
                    )
                )
            elif mapping.source_field_id in source_fields:
                _validate_mapping(indexes, relationship.id, mapping, issues)
        _validate_duplicate_mappings(relationship.id, relationship.field_mappings, issues)
    for entity_id in {*departments, *indexes.modules} - set(parsed.design.layout):
        issues.append(
            _issue(
                "layout.entity_missing",
                "Layout is required for every department and module",
                entity_id,
            )
        )
    for entity_id in parsed.design.layout:
        if entity_id not in departments and entity_id not in indexes.modules:
            issues.append(
                _issue(
                    "layout.entity_missing",
                    "Layout references an unknown department or module",
                    entity_id,
                )
            )
    _validate_duplicate_ids(parsed, issues)
    _validate_relationship_pairs(parsed, issues)
    return issues


def _issue(code: str, message: str, target_id: str) -> ValidationIssue:
    return ValidationIssue(code=code, message=message, target_id=target_id)


def _validate_duplicate_ids(document: SandboxDocument, issues: list[ValidationIssue]) -> None:
    groups = (
        ("department", [item.id for item in document.design.departments]),
        ("module", [item.id for item in document.design.modules]),
        ("relationship", [item.id for item in document.design.relationships]),
    )
    for kind, values in groups:
        for duplicate in sorted(value for value, count in Counter(values).items() if count > 1):
            issues.append(_issue(f"{kind}.id_duplicate", f"Duplicate {kind} ID", duplicate))
    for module in document.design.modules:
        values = [field.id for field in module.fields]
        for _duplicate in sorted(value for value, count in Counter(values).items() if count > 1):
            issues.append(_issue("field.id_duplicate", "Duplicate field ID", module.id))


def _field(indexes: _ValidationIndexes, module_id: str, field_id: str) -> DesignField | None:
    return indexes.first_fields.get((module_id, field_id))


def _validate_mapping(
    indexes: _ValidationIndexes,
    relationship_id: str,
    mapping: FieldMapping,
    issues: list[ValidationIssue],
) -> None:
    relationship = indexes.first_relationships[relationship_id]
    source = _field(indexes, relationship.source_module_id, mapping.source_field_id)
    target = _field(indexes, relationship.target_module_id, mapping.target_field_id)
    if source is None or target is None:
        return
    if source.closed or target.closed:
        issues.append(
            _issue(
                "relationship.mapping_field_closed",
                "Relationship mappings cannot use closed fields",
                relationship_id,
            )
        )
        return
    if not fields_compatible(source, target):
        issues.append(
            _issue(
                "relationship.mapping_incompatible",
                "Relationship mapping field types are incompatible",
                relationship_id,
            )
        )


def _validate_duplicate_mappings(
    relationship_id: str, mappings: list[FieldMapping], issues: list[ValidationIssue]
) -> None:
    pairs: set[tuple[str, str]] = set()
    for mapping in mappings:
        pair = (mapping.source_field_id, mapping.target_field_id)
        if pair in pairs:
            issues.append(
                _issue(
                    "relationship.mapping_duplicate",
                    "Duplicate relationship field mapping",
                    relationship_id,
                )
            )
        pairs.add(pair)


def _validate_relationship_pairs(document: SandboxDocument, issues: list[ValidationIssue]) -> None:
    for relationship in document.design.relationships:
        if relationship.source_module_id == relationship.target_module_id:
            issues.append(
                _issue(
                    "relationship.self_link",
                    "A relationship cannot link a module to itself",
                    relationship.id,
                )
            )

"""Commit-free relationship edge staging and cardinality conflict checks (spec 4.2)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import Select, and_, or_, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.errors import (
    RelationshipConflict,
    RelationshipInvalid,
    RelationshipUnavailable,
)
from app.systems.sandbox.relationships.locking import (
    _active_entity,
    _for_update,
    is_deadlock_error,
    wait_briefly_for_locks,
)
from app.systems.sandbox.relationships.models import RelationshipEdge


def validate_dependencies(field: Field, source: Record, target: Record) -> None:
    """Validate active field/source/target types and module bindings."""

    _active_entity(field, "Relationship field")
    _active_entity(source, "Source record")
    _active_entity(target, "Target record")
    if FieldType(field.type) is not FieldType.RELATIONSHIP:
        raise RelationshipConflict("Field is not a relationship field")
    if source.id == target.id:
        raise RelationshipInvalid("Source and target records must differ")
    if source.module_id != field.module_id:
        raise RelationshipConflict("Source record module does not match field")
    if field.relationship_target_module_id != target.module_id:
        raise RelationshipConflict("Target record module does not match field")


def active_edge_statement(
    field_id: UUID, *, for_update: bool = True
) -> Select[RelationshipEdge]:
    """Select active edges for ``field_id`` in deterministic ID order."""

    statement = (
        select(RelationshipEdge)
        .where(
            RelationshipEdge.field_id == field_id,
            RelationshipEdge.is_deleted.is_(False),
        )
        .order_by(RelationshipEdge.id)
    )
    return _for_update(statement) if for_update else statement


def create_conflict(db: Session, field: Field, source_id: UUID, target_id: UUID) -> str | None:
    """One locked read answers the duplicate check and both cardinality checks.

    It locks the active edges each check reads, and reports the first failing
    check in the same order as separate reads: duplicate, source, then target.
    """

    single_target = field.relationship_multiple_targets is False
    single_source = field.relationship_multiple_sources is False
    duplicate = and_(
        RelationshipEdge.source_record_id == source_id,
        RelationshipEdge.target_record_id == target_id,
    )
    conditions = [duplicate]
    if single_target:
        conditions.append(RelationshipEdge.source_record_id == source_id)
    if single_source:
        conditions.append(RelationshipEdge.target_record_id == target_id)
    try:
        wait_briefly_for_locks(db)
        edges = list(db.scalars(active_edge_statement(field.id).where(or_(*conditions))))
    except OperationalError as error:
        if is_deadlock_error(error):
            raise
        if not db.in_nested_transaction():
            db.rollback()
        raise RelationshipUnavailable(
            "Relationship operation is temporarily unavailable"
        ) from error
    if any(e.source_record_id == source_id and e.target_record_id == target_id for e in edges):
        return "Relationship already exists"
    if single_target and any(edge.source_record_id == source_id for edge in edges):
        return "Source already has a relationship target"
    if single_source and any(edge.target_record_id == target_id for edge in edges):
        return "Target already has a relationship source"
    return None


def stage_edge(
    db: Session, field: Field, source: Record, target: Record
) -> RelationshipEdge:
    """Validate, check cardinality, and add a ``RelationshipEdge`` without committing."""

    validate_dependencies(field, source, target)
    conflict = create_conflict(db, field, source.id, target.id)
    if conflict is not None:
        raise RelationshipConflict(conflict)
    edge = RelationshipEdge(
        org_id=source.org_id,
        field_id=field.id,
        source_record_id=source.id,
        target_record_id=target.id,
        field=field,
        source_record=source,
        target_record=target,
    )
    db.add(edge)
    return edge

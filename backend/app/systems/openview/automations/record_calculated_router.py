"""Record calculated-field explanation endpoint for the record panel (spec 3.5, AC-7)."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.common.dependencies.auth import get_current_user
from app.common.expressions.grammar import ExpressionError, parse_stored, references
from app.core.database import get_db
from app.systems.access.policy.checks import can_read_module
from app.systems.access.users.models import User
from app.systems.openview.automations import service
from app.systems.openview.automations.schemas import (
    RecordCalculatedExplanation,
    RecordCalculatedField,
    RecordCalculatedLink,
    RecordCalculatedLinkedRecord,
    RecordCalculatedOperand,
    RecordCalculatedResponse,
)
from app.systems.sandbox.calculated import rollups, settle_effects
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.access import record_access
from app.systems.sandbox.records.display import record_title
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge

LINKED_RECORDS_LIMIT = 20


def _private_cache(response: Response) -> None:
    response.headers.update(service.CACHE)


router = APIRouter(tags=["automations"], dependencies=[Depends(_private_cache)])
ReadUser = Annotated[User, Depends(get_current_user)]
Database = Annotated[Session, Depends(get_db)]


def explain_record_calculated(db: Session, user: User, record: Record) -> RecordCalculatedResponse:
    """Build per-field values, operands, and access-scoped linked records (spec 3.5, AC-7)."""

    fields = service.active_fields(db, record.module_id)
    by_id = {f.id: f for f in fields}
    calc_fields = [f for f in fields if f.type == FieldType.CALCULATED]
    if not calc_fields:
        return RecordCalculatedResponse(record_id=record.id, fields=[])

    stored_values = {
        fid: val
        for (_rid, fid), val in rollups.fetch_existing_values(
            db, record.org_id, [record.id], [f.id for f in calc_fields]
        ).items()
    }
    parsed_nodes: dict[UUID, Any] = {}
    link_ids: set[UUID] = set()
    source_field_ids: set[UUID] = set()
    for field in calc_fields:
        if isinstance(field.config.get("repair"), dict):
            continue
        expr = field.config.get("expression")
        if not isinstance(expr, str):
            continue
        try:
            node = parse_stored(expr).node
        except ExpressionError:
            continue
        parsed_nodes[field.id] = node
        for path, _fn in rollups.parse_path_refs(node):
            link_ids.add(UUID(path.link))
            if path.field is not None:
                source_field_ids.add(UUID(path.field))

    links_by_id: dict[UUID, Field] = {}
    modules_by_id: dict[UUID, Module] = {}
    source_fields_by_id: dict[UUID, Field] = dict(by_id)
    if link_ids:
        for item in db.scalars(select(Field).where(Field.id.in_(sorted(link_ids)))).all():
            links_by_id[item.id] = item
        mod_ids = {
            mid
            for link in links_by_id.values()
            for mid in (link.module_id, link.relationship_target_module_id)
            if mid is not None
        }
        if mod_ids:
            for mod in db.scalars(select(Module).where(Module.id.in_(sorted(mod_ids)))).all():
                modules_by_id[mod.id] = mod
    if source_field_ids:
        missing = source_field_ids - source_fields_by_id.keys()
        if missing:
            for item in db.scalars(select(Field).where(Field.id.in_(sorted(missing)))).all():
                source_fields_by_id[item.id] = item

    readable_cache: dict[UUID, bool] = {}

    def _can_read(mod_id: UUID) -> bool:
        if mod_id not in readable_cache:
            readable_cache[mod_id] = can_read_module(db, user, mod_id)
        return readable_cache[mod_id]

    explained_fields: list[RecordCalculatedField] = []
    for field in calc_fields:
        repair = field.config.get("repair")
        if isinstance(repair, dict):
            explained_fields.append(
                RecordCalculatedField(
                    field_id=field.id,
                    name=field.name,
                    kind=str(field.config.get("kind", "formula")),
                    result_type=str(field.config.get("result_type", "decimal")),
                    value=None,
                    state="needs_repair",
                    repair_reason=str(repair.get("reason")) if repair.get("reason") else None,
                )
            )
            continue

        expr_node = parsed_nodes.get(field.id)
        operands: list[RecordCalculatedOperand] = []
        links_info: list[RecordCalculatedLink] = []
        if expr_node is not None:
            seen_ops: set[str] = set()
            for ref in references(expr_node):
                if not ref.startswith("f:") or ref in seen_ops:
                    continue
                seen_ops.add(ref)
                op_id = UUID(ref[2:])
                op_field = by_id.get(op_id)
                if op_field is None:
                    continue
                op_val = (
                    stored_values.get(op_id)
                    if op_field.type == FieldType.CALCULATED
                    else record.data.get(str(op_id))
                )
                operands.append(
                    RecordCalculatedOperand(field_id=op_id, label=op_field.name, value=op_val)
                )

            seen_paths: set[tuple[str, str, str | None, str | None]] = set()
            for path, fn in rollups.parse_path_refs(expr_node):
                pkey = (path.link, path.direction, path.field, fn)
                if pkey in seen_paths:
                    continue
                seen_paths.add(pkey)
                link = links_by_id.get(UUID(path.link))
                if link is None:
                    continue
                linked_mod_id = (
                    link.module_id
                    if path.direction == "in"
                    else link.relationship_target_module_id
                )
                if linked_mod_id is None:
                    continue
                linked_mod = modules_by_id.get(linked_mod_id)
                linked_mod_name = linked_mod.module_name if linked_mod is not None else ""
                group_col = (
                    RelationshipEdge.target_record_id
                    if path.direction == "in"
                    else RelationshipEdge.source_record_id
                )
                child_col = (
                    RelationshipEdge.source_record_id
                    if path.direction == "in"
                    else RelationshipEdge.target_record_id
                )
                edge_filter = (
                    RelationshipEdge.org_id == record.org_id,
                    RelationshipEdge.field_id == link.id,
                    RelationshipEdge.is_deleted.is_(False),
                    group_col == record.id,
                )
                live_record_join = and_(
                    Record.id == child_col,
                    Record.org_id == record.org_id,
                    Record.is_deleted.is_(False),
                )
                linked_count = int(
                    db.scalar(
                        select(func.count(Record.id))
                        .select_from(RelationshipEdge)
                        .join(Record, live_record_join)
                        .where(*edge_filter)
                    )
                    or 0
                )
                can_read = _can_read(linked_mod_id)
                linked_records: list[RecordCalculatedLinkedRecord] = []
                if can_read and linked_mod is not None and linked_count > 0:
                    recs = list(
                        db.scalars(
                            select(Record)
                            .join(RelationshipEdge, live_record_join)
                            .where(*edge_filter)
                            .order_by(Record.created_at, Record.id)
                            .limit(LINKED_RECORDS_LIMIT)
                        ).all()
                    )
                    linked_records = [
                        RecordCalculatedLinkedRecord(
                            id=rec.id, title=record_title(db, rec, linked_mod)
                        )
                        for rec in recs
                    ]
                agg_val: Any = None
                if fn is not None:
                    agg_map = rollups.fetch_rollup_aggregates(
                        db, record.org_id, [(path, fn)], [record.id], source_fields_by_id
                    )
                    agg_val = settle_effects.stored_decimal(
                        agg_map.get((record.id, path.link, path.direction, path.field, fn))
                    )
                links_info.append(
                    RecordCalculatedLink(
                        link_id=link.id,
                        link_name=(
                            link.name if can_read or path.direction == "out" else None
                        ),
                        linked_module_id=linked_mod_id if can_read else None,
                        linked_module_name=linked_mod_name if can_read else None,
                        function=fn,
                        aggregate_value=agg_val,
                        linked_count=linked_count,
                        can_read_linked_module=can_read,
                        linked_records=linked_records,
                    )
                )

        explained_fields.append(
            RecordCalculatedField(
                field_id=field.id,
                name=field.name,
                kind=str(field.config.get("kind", "formula")),
                result_type=str(field.config.get("result_type", "decimal")),
                value=stored_values.get(field.id),
                state="ok",
                explanation=RecordCalculatedExplanation(operands=operands, links=links_info),
            )
        )

    return RecordCalculatedResponse(record_id=record.id, fields=explained_fields)


@router.get(
    "/records/{record_id}/calculated",
    response_model=RecordCalculatedResponse,
    operation_id="get_record_calculated",
)
def get_record_calculated(
    record_id: UUID,
    user: ReadUser,
    db: Database,
) -> RecordCalculatedResponse:
    """Return calculated values and access-aware explanations for one record (spec 3.5)."""

    found = record_access(db, user, record_id)
    if found is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Record not found",
            headers=service.CACHE,
        )
    record, _granted = found
    return explain_record_calculated(db, user, record)

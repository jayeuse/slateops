"""Runtime condition evaluation (CO-1, CO-2, and CO-3) (spec 2.4, 3.3, S7 5.2)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import ExpressionError, PathRef, parse_stored
from app.systems.access.policy import service as policy_service
from app.systems.access.policy.models import Group
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.reach import keep_same_department
from app.systems.sandbox.calculated import settle_effects
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.evaluate import _compare_condition, _eval_stored_expr
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge


def _outgoing_path_refs(conditions: Sequence[Mapping[str, Any]]) -> list[PathRef]:
    refs: list[PathRef] = []
    for cond in conditions:
        left = cond.get("left")
        if not isinstance(left, str):
            continue
        try:
            node = parse_stored(left).node
        except ExpressionError:
            continue
        if isinstance(node, PathRef) and node.direction == "out" and node.field is not None:
            refs.append(node)
    return refs


def _load_outgoing_edges(
    db: Session,
    org_id: UUID,
    source_record_id: UUID,
    link_ids: Iterable[UUID],
) -> dict[UUID, RelationshipEdge]:
    unique = sorted(set(link_ids))
    if not unique:
        return {}
    rows = db.scalars(
        select(RelationshipEdge).where(
            RelationshipEdge.org_id == org_id,
            RelationshipEdge.source_record_id == source_record_id,
            RelationshipEdge.field_id.in_(unique),
            RelationshipEdge.is_deleted.is_(False),
        )
    ).all()
    edges: dict[UUID, RelationshipEdge] = {}
    for row in rows:
        edges.setdefault(row.field_id, row)
    return edges


def _load_target_records(
    db: Session,
    record_ids: Iterable[UUID],
    *,
    lock_share: bool,
) -> dict[UUID, Record]:
    unique = sorted(set(record_ids))
    if not unique:
        return {}
    stmt = (
        select(Record)
        .where(Record.id.in_(unique), Record.is_deleted.is_(False))
        .order_by(Record.id)
    )
    if lock_share:
        stmt = stmt.with_for_update(read=True)
    return {rec.id: rec for rec in db.scalars(stmt).all()}


def _load_fields_by_id(db: Session, field_ids: Iterable[UUID]) -> dict[UUID, Field]:
    unique = sorted(set(field_ids))
    if not unique:
        return {}
    return {
        field.id: field
        for field in db.scalars(select(Field).where(Field.id.in_(unique))).all()
    }


@dataclass(frozen=True, slots=True)
class WhoFacts:
    """Actor and stored User-field values used to evaluate CO-3 conditions (spec S7 5.2)."""

    person: UUID | None
    people: Mapping[str, Any]


def _parse_uuid(raw: Any) -> UUID | None:
    if isinstance(raw, UUID):
        return raw
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _live_group_ids_in_org(
    db: Session, org_id: UUID, group_ids: Iterable[UUID]
) -> set[UUID]:
    unique = sorted(set(group_ids))
    if not unique:
        return set()
    return set(
        db.scalars(
            select(Group.id).where(
                Group.org_id == org_id,
                Group.id.in_(unique),
                Group.is_deleted.is_(False),
            )
        ).all()
    )


def _evaluate_who_condition(
    cond: Mapping[str, Any],
    *,
    person: UUID | None,
    people: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
    person_group_ids: set[UUID] | None,
    live_groups: set[UUID] | None,
) -> tuple[bool, str | None]:
    who_op = cond.get("who")
    if person is None:
        return False, "no_person"
    if who_op in {"in_group", "not_in_group"}:
        gid = _parse_uuid(cond.get("group_id"))
        if gid is None:
            return False, None
        if who_op == "in_group":
            return gid in (person_group_ids or set()), None
        return (
            gid in (live_groups or set()) and gid not in (person_group_ids or set())
        ), None
    if who_op in {"is_field", "is_not_field"}:
        fid = _parse_uuid(cond.get("field_id"))
        if fid is None:
            return False, None
        field = fields_by_id.get(fid)
        if field is None or field.is_deleted or field.type != FieldType.USER:
            return False, None
        raw_val = people.get(str(fid))
        if not isinstance(raw_val, str) or raw_val == "":
            return False, None
        if who_op == "is_field":
            return raw_val == str(person), None
        return raw_val != str(person), None
    return False, None


def _json_condition_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    return value


def evaluate_conditions_with_details(
    db: Session,
    rule: Automation,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    *,
    own_calculated: Mapping[str, Any] | None = None,
    lock_targets: bool = True,
    who: WhoFacts | None = None,
) -> tuple[bool, list[dict[str, Any]]]:
    """Evaluate ``rule.conditions`` and return ``(overall_met, per_condition_details)``."""

    conditions = rule.conditions or []
    if not conditions:
        return True, []

    has_field_conditions = any("who" not in cond for cond in conditions)
    calc_values: Mapping[str, Any]
    if own_calculated is not None:
        calc_values = own_calculated
    elif not has_field_conditions:
        calc_values = {}
    else:
        own_calc_ids = [
            f.id
            for f in fields_by_id.values()
            if not f.is_deleted
            and f.type == FieldType.CALCULATED
            and f.config.get("repair") is None
        ]
        calc_values = (
            settle_effects.calculated_values(db, record.org_id, [record.id], own_calc_ids).get(
                record.id, {}
            )
            if own_calc_ids
            else {}
        )

    person = who.person if who is not None else None
    people = who.people if who is not None else {}
    group_cond_ids = [
        gid
        for cond in conditions
        if cond.get("who") in {"in_group", "not_in_group"}
        and (gid := _parse_uuid(cond.get("group_id"))) is not None
    ]
    not_in_group_ids = [
        gid
        for cond in conditions
        if cond.get("who") == "not_in_group"
        and (gid := _parse_uuid(cond.get("group_id"))) is not None
    ]
    person_group_ids: set[UUID] | None = None
    live_groups: set[UUID] | None = None
    if person is not None and group_cond_ids:
        person_group_ids = set(policy_service.live_group_ids(db, person))
        if not_in_group_ids:
            live_groups = _live_group_ids_in_org(db, record.org_id, not_in_group_ids)

    path_refs = _outgoing_path_refs(conditions)
    path_resolver = None
    if path_refs:
        link_ids: list[UUID] = []
        target_field_ids: list[UUID] = []
        for ref in path_refs:
            try:
                link_id = UUID(ref.link)
                target_fid = UUID(ref.field) if ref.field is not None else None
            except ValueError:
                continue
            link_field = fields_by_id.get(link_id)
            if (
                link_field is None
                or link_field.is_deleted
                or link_field.type != FieldType.RELATIONSHIP
                or link_field.relationship_multiple_targets
            ):
                continue
            link_ids.append(link_id)
            if target_fid is not None:
                target_field_ids.append(target_fid)

        edges = _load_outgoing_edges(db, record.org_id, record.id, link_ids)
        target_record_ids = sorted(
            {edge.target_record_id for edge in edges.values() if edge.target_record_id != record.id}
        )
        target_records = keep_same_department(
            db, record, _load_target_records(db, target_record_ids, lock_share=lock_targets)
        )
        if record.id in {edge.target_record_id for edge in edges.values()}:
            target_records[record.id] = record
        target_fields = _load_fields_by_id(db, target_field_ids)
        target_calc_ids = [
            f.id
            for f in target_fields.values()
            if not f.is_deleted
            and f.type == FieldType.CALCULATED
            and f.config.get("repair") is None
        ]
        target_calc_values = (
            settle_effects.calculated_values(
                db, record.org_id, list(target_records.keys()), target_calc_ids
            )
            if target_records and target_calc_ids
            else {}
        )

        def _resolve_path(path: PathRef) -> tuple[Any, FieldType | None]:
            if path.direction != "out" or path.field is None:
                return None, None
            try:
                lid = UUID(path.link)
                fid = UUID(path.field)
            except ValueError:
                return None, None
            edge = edges.get(lid)
            if edge is None:
                return None, None
            target_rec = target_records.get(edge.target_record_id)
            if target_rec is None or target_rec.is_deleted:
                return None, None
            target_field = target_fields.get(fid)
            if (
                target_field is None
                or target_field.is_deleted
                or target_field.module_id != target_rec.module_id
            ):
                return None, None
            if target_field.type == FieldType.CALCULATED:
                if target_field.config.get("repair") is not None:
                    return None, None
                val = target_calc_values.get(target_rec.id, {}).get(str(fid))
                return val, effective_type(target_field)
            return target_rec.data.get(str(fid)), effective_type(target_field)

        path_resolver = _resolve_path

    details: list[dict[str, Any]] = []
    outcomes: list[bool] = []
    for idx, cond in enumerate(conditions):
        if "who" in cond:
            met, reason = _evaluate_who_condition(
                cond,
                person=person,
                people=people,
                fields_by_id=fields_by_id,
                person_group_ids=person_group_ids,
                live_groups=live_groups,
            )
            outcomes.append(met)
            details.append({"index": idx, "met": met, "left_value": None, "reason": reason})
            continue
        left_expr = cond.get("left")
        left_val = None
        if isinstance(left_expr, str):
            left_val, _ = _eval_stored_expr(
                left_expr, record.data, calc_values, fields_by_id, path_resolver=path_resolver
            )
        met = _compare_condition(
            cond, record.data, calc_values, fields_by_id, path_resolver=path_resolver
        )
        outcomes.append(met)
        details.append(
            {
                "index": idx,
                "met": met,
                "left_value": _json_condition_value(left_val),
                "reason": None,
            }
        )
    overall = all(outcomes) if rule.match == "all" else any(outcomes)
    return overall, details


def evaluate_conditions(
    db: Session,
    rule: Automation,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    *,
    own_calculated: Mapping[str, Any] | None = None,
    lock_targets: bool = True,
    who: WhoFacts | None = None,
) -> bool:
    """Evaluate ``rule.conditions`` against ``record`` and any CO-2/CO-3 inputs."""

    overall, _details = evaluate_conditions_with_details(
        db,
        rule,
        record,
        fields_by_id,
        own_calculated=own_calculated,
        lock_targets=lock_targets,
        who=who,
    )
    return overall

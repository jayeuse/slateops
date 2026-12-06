"""SQL helpers, locking, and lookup/rollup evaluation for calculated fields (spec 4.1–4.4)."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from decimal import Decimal, InvalidOperation
from math import isfinite
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import Numeric, Select, and_, cast, event, func, literal_column, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.common.expressions.grammar import Binary, Call, Negate, Node, PathRef
from app.systems.manage.licensing.limits import has_feature as has_feature
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.locking import wait_briefly_for_locks
from app.systems.sandbox.relationships.models import RelationshipEdge

_CALC_CACHE_KEY = "slateops.org_calculated_fields"


def parse_path_refs(node: Node) -> list[tuple[PathRef, str | None]]:
    """Every link path in a tree, paired with its enclosing aggregate function (if any)."""

    found: list[tuple[PathRef, str | None]] = []

    def walk(item: Node) -> None:
        if isinstance(item, PathRef):
            found.append((item, None))
        elif isinstance(item, Negate):
            walk(item.operand)
        elif isinstance(item, Binary):
            walk(item.left)
            walk(item.right)
        elif isinstance(item, Call):
            if (
                item.function in {"SUM", "COUNT", "MIN", "MAX"}
                and len(item.arguments) == 1
                and isinstance(item.arguments[0], PathRef)
            ):
                found.append((item.arguments[0], item.function))
                return
            for arg in item.arguments:
                walk(arg)

    walk(node)
    return found


def has_rollup_or_lookup(fields: Sequence[Field]) -> bool:
    """True when any live calculated field is a rollup or lookup."""

    return any(
        not field.is_deleted
        and field.type == FieldType.CALCULATED
        and field.config.get("kind") in {"rollup", "lookup"}
        and field.config.get("repair") is None
        for field in fields
    )


def _info_dict(db: Session) -> dict[str, Any] | None:
    info = getattr(db, "info", None)
    return info if isinstance(info, dict) else None


def remember_org_calculated_fields(db: Session, org_id: UUID, fields: Sequence[Field]) -> None:
    """Cache the organization's live calculated fields for the active transaction."""

    info = _info_dict(db)
    tx = db.get_transaction() if info is not None and isinstance(db, Session) else None
    if info is None or tx is None:
        return
    info[_CALC_CACHE_KEY] = (tx, org_id, list(fields))


def recall_org_calculated_fields(db: Session, org_id: UUID) -> list[Field] | None:
    """Return cached live calculated fields for this transaction, or ``None``."""

    info = _info_dict(db)
    if info is None or not isinstance(db, Session):
        return None
    cached = info.get(_CALC_CACHE_KEY)
    if cached is None:
        return None
    tx, cached_org, fields = cached
    if tx is not db.get_transaction() or cached_org != org_id:
        info.pop(_CALC_CACHE_KEY, None)
        return None
    return list(fields)


def clear_org_calculated_cache(db: Session) -> None:
    info = _info_dict(db)
    if info is not None:
        info.pop(_CALC_CACHE_KEY, None)


@event.listens_for(Session, "after_commit")
def _clear_calc_after_commit(session: Session) -> None:
    if not session.in_nested_transaction():
        clear_org_calculated_cache(session)


@event.listens_for(Session, "after_rollback")
def _clear_calc_after_rollback(session: Session) -> None:
    clear_org_calculated_cache(session)


@event.listens_for(Session, "before_flush")
def _clear_calc_on_field_write(session: Session, _ctx: Any, _instances: Any) -> None:
    for item in (*session.new, *session.dirty, *session.deleted):
        if isinstance(item, Field):
            clear_org_calculated_cache(session)
            break


def org_calculated_fields(db: Session, org_id: UUID) -> list[Field]:
    """All live calculated fields of the organization, reusing the transaction cache."""

    cached = recall_org_calculated_fields(db, org_id)
    if cached is not None:
        return cached
    # A pending edge must stay pending here: its flush belongs to the caller's error mapping.
    with db.no_autoflush:
        fields = list(
            db.scalars(
                select(Field).where(
                    Field.org_id == org_id,
                    Field.type == FieldType.CALCULATED,
                    Field.is_deleted.is_(False),
                )
            ).all()
        )
    remember_org_calculated_fields(db, org_id, fields)
    return fields


def module_fields_map(db: Session, module_ids: Iterable[UUID]) -> dict[UUID, list[Field]]:
    """Load live fields for a set of modules in one statement."""

    unique_ids = sorted(set(module_ids))
    if not unique_ids:
        return {}
    by_module: dict[UUID, list[Field]] = {mid: [] for mid in unique_ids}
    for field in db.scalars(
        select(Field)
        .where(Field.module_id.in_(unique_ids), Field.is_deleted.is_(False))
        .order_by(Field.position, Field.id)
    ).all():
        by_module.setdefault(field.module_id, []).append(field)
    return by_module


def build_rollup_aggregate_statement(
    *,
    org_id: UUID,
    link_id: UUID,
    direction: str,
    function: str,
    source_field: Field | None,
    parent_ids: Iterable[UUID],
) -> Select[tuple[UUID, Any]]:
    """One aggregate SQL query over active ``relationship_edges`` joined to live ``records``.

    Formula sources read ``calculated_values``; stored sources read ``records.data``
    (spec 4.1 step 3). Full recompute, never a delta.
    """

    group_col = (
        RelationshipEdge.target_record_id
        if direction == "in"
        else RelationshipEdge.source_record_id
    )
    child_col = (
        RelationshipEdge.source_record_id
        if direction == "in"
        else RelationshipEdge.target_record_id
    )
    ids = sorted(set(parent_ids))
    if function == "COUNT":
        agg_expr: Any = func.count(Record.id)
    else:
        assert source_field is not None
        if source_field.type == FieldType.CALCULATED:
            raw_expr = cast(
                CalculatedValue.__table__.c.value.op("#>>")(literal_column("'{}'::text[]")),
                Numeric(),
            )
        else:
            raw_expr = cast(Record.data[str(source_field.id)].astext, Numeric())
        if function == "SUM":
            agg_expr = func.sum(raw_expr)
        elif function == "MIN":
            agg_expr = func.min(raw_expr)
        else:
            agg_expr = func.max(raw_expr)

    stmt = (
        select(group_col.label("parent_id"), agg_expr.label("agg_value"))
        .select_from(RelationshipEdge)
        .join(
            Record,
            and_(
                Record.id == child_col,
                Record.org_id == org_id,
                Record.is_deleted.is_(False),
            ),
        )
    )
    if (
        function != "COUNT"
        and source_field is not None
        and source_field.type == FieldType.CALCULATED
    ):
        stmt = stmt.outerjoin(
            CalculatedValue,
            and_(
                CalculatedValue.org_id == Record.org_id,
                CalculatedValue.record_id == Record.id,
                CalculatedValue.field_id == source_field.id,
            ),
        )
    return stmt.where(
        RelationshipEdge.org_id == org_id,
        RelationshipEdge.field_id == link_id,
        RelationshipEdge.is_deleted.is_(False),
        group_col.in_(ids),
    ).group_by(group_col)


def _to_decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value if value.is_finite() else None
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        return Decimal(str(value)) if isfinite(value) else None
    try:
        parsed = Decimal(str(value))
    except InvalidOperation:
        return None
    return parsed if parsed.is_finite() else None


def fetch_rollup_aggregates(
    db: Session,
    org_id: UUID,
    queries: Iterable[tuple[PathRef, str]],
    parent_ids: Iterable[UUID],
    fields_by_id: Mapping[UUID, Field],
) -> dict[tuple[UUID, str, str, str | None, str], Decimal | None]:
    """Execute one aggregate statement per distinct rollup term across all ``parent_ids``."""

    ids = sorted(set(parent_ids))
    if not ids:
        return {}
    results: dict[tuple[UUID, str, str, str | None, str], Decimal | None] = {}
    seen: set[tuple[str, str, str | None, str]] = set()
    for path, function in queries:
        key = (path.link, path.direction, path.field, function)
        if key in seen:
            continue
        seen.add(key)
        source_field = fields_by_id.get(UUID(path.field)) if path.field is not None else None
        if function != "COUNT" and source_field is None:
            continue
        stmt = build_rollup_aggregate_statement(
            org_id=org_id,
            link_id=UUID(path.link),
            direction=path.direction,
            function=function,
            source_field=source_field,
            parent_ids=ids,
        )
        rows = {row[0]: _to_decimal(row[1]) for row in db.execute(stmt).all()}
        default = Decimal(0) if function == "COUNT" else None
        for pid in ids:
            results[(pid, *key)] = rows.get(pid, default)
    return results


def discover_parent_ids(
    db: Session, org_id: UUID, child_ids: Iterable[UUID], in_link_ids: Iterable[UUID]
) -> set[UUID]:
    """Find live parent records linked to ``child_ids`` through ``in_link_ids``."""

    cids = sorted(set(child_ids))
    lids = sorted(set(in_link_ids))
    if not cids or not lids:
        return set()
    return set(
        db.scalars(
            select(RelationshipEdge.target_record_id)
            .join(
                Record,
                and_(
                    Record.id == RelationshipEdge.target_record_id,
                    Record.org_id == org_id,
                    Record.is_deleted.is_(False),
                ),
            )
            .where(
                RelationshipEdge.org_id == org_id,
                RelationshipEdge.field_id.in_(lids),
                RelationshipEdge.source_record_id.in_(cids),
                RelationshipEdge.is_deleted.is_(False),
            )
        ).all()
    )


def discover_out_source_ids(
    db: Session, org_id: UUID, target_ids: Iterable[UUID], out_link_ids: Iterable[UUID]
) -> set[UUID]:
    """Find live source records reading ``target_ids`` via ``out_link_ids`` (spec 4.1 step 4)."""

    tids = sorted(set(target_ids))
    lids = sorted(set(out_link_ids))
    if not tids or not lids:
        return set()
    return set(
        db.scalars(
            select(RelationshipEdge.source_record_id)
            .join(
                Record,
                and_(
                    Record.id == RelationshipEdge.source_record_id,
                    Record.org_id == org_id,
                    Record.is_deleted.is_(False),
                ),
            )
            .where(
                RelationshipEdge.org_id == org_id,
                RelationshipEdge.field_id.in_(lids),
                RelationshipEdge.target_record_id.in_(tids),
                RelationshipEdge.is_deleted.is_(False),
            )
        ).all()
    )


def lock_records_sorted(db: Session, record_ids: Iterable[UUID]) -> list[Record]:
    """Lock live records in ascending ID order after ``wait_briefly_for_locks``."""

    ids = sorted(set(record_ids))
    if not ids:
        return []
    wait_briefly_for_locks(db)
    return list(
        db.scalars(
            select(Record)
            .where(Record.id.in_(ids), Record.is_deleted.is_(False))
            .order_by(Record.id)
            .execution_options(populate_existing=True)
            .with_for_update()
        ).all()
    )


def compute_lookups(
    db: Session,
    org_id: UUID,
    records: Sequence[Record],
    lookup_fields_by_module: Mapping[UUID, list[tuple[Field, PathRef]]],
    source_fields_by_id: Mapping[UUID, Field],
) -> dict[UUID, dict[str, Any]]:
    """Batch-resolve lookup values for ``records`` over active edges to live target records."""

    relevant = [r for r in records if lookup_fields_by_module.get(r.module_id)]
    if not relevant:
        return {}
    link_ids = sorted(
        {UUID(path.link) for r in relevant for _f, path in lookup_fields_by_module[r.module_id]}
    )
    rec_ids = sorted({r.id for r in relevant})
    rows = db.execute(
        select(RelationshipEdge.source_record_id, RelationshipEdge.field_id, Record)
        .join(
            Record,
            and_(
                Record.id == RelationshipEdge.target_record_id,
                Record.org_id == org_id,
                Record.is_deleted.is_(False),
            ),
        )
        .where(
            RelationshipEdge.org_id == org_id,
            RelationshipEdge.field_id.in_(link_ids),
            RelationshipEdge.source_record_id.in_(rec_ids),
            RelationshipEdge.is_deleted.is_(False),
        )
    ).all()
    target_by_edge: dict[tuple[UUID, UUID], Record] = {
        (src_id, fld_id): target_rec for src_id, fld_id, target_rec in rows
    }
    formula_src_ids = sorted(
        {
            UUID(path.field)
            for r in relevant
            for _f, path in lookup_fields_by_module[r.module_id]
            if path.field is not None
            and (sf := source_fields_by_id.get(UUID(path.field))) is not None
            and sf.type == FieldType.CALCULATED
        }
    )
    calc_vals: dict[tuple[UUID, UUID], Any] = {}
    if formula_src_ids and target_by_edge:
        target_ids = sorted({rec.id for rec in target_by_edge.values()})
        for rid, fid, val in db.execute(
            select(CalculatedValue.record_id, CalculatedValue.field_id, CalculatedValue.value)
            .where(
                CalculatedValue.org_id == org_id,
                CalculatedValue.record_id.in_(target_ids),
                CalculatedValue.field_id.in_(formula_src_ids),
            )
        ).all():
            calc_vals[(rid, fid)] = val

    out: dict[UUID, dict[str, Any]] = {}
    for rec in relevant:
        rec_vals: dict[str, Any] = {}
        for field, path in lookup_fields_by_module[rec.module_id]:
            target = target_by_edge.get((rec.id, UUID(path.link)))
            if target is None or path.field is None:
                rec_vals[str(field.id)] = None
                continue
            src = source_fields_by_id.get(UUID(path.field))
            if src is None:
                rec_vals[str(field.id)] = None
            elif src.type == FieldType.CALCULATED:
                rec_vals[str(field.id)] = calc_vals.get((target.id, src.id))
            else:
                rec_vals[str(field.id)] = target.data.get(path.field)
        out[rec.id] = rec_vals
    return out


def fetch_existing_values(
    db: Session, org_id: UUID, record_ids: Iterable[UUID], field_ids: Iterable[UUID]
) -> dict[tuple[UUID, UUID], Any]:
    """Load existing ``CalculatedValue`` values for change detection before recompute."""

    rids = sorted(set(record_ids))
    fids = sorted(set(field_ids))
    if not rids or not fids:
        return {}
    return {
        (rid, fid): val
        for rid, fid, val in db.execute(
            select(CalculatedValue.record_id, CalculatedValue.field_id, CalculatedValue.value)
            .where(
                CalculatedValue.org_id == org_id,
                CalculatedValue.record_id.in_(rids),
                CalculatedValue.field_id.in_(fids),
            )
        ).all()
    }


def is_deadlock_error(error: OperationalError) -> bool:
    return getattr(getattr(error, "orig", None), "pgcode", None) == "40P01"


def run_with_deadlock_retry[T](
    db: Session,
    operation: Callable[[], T],
    *,
    unavailable_error: Callable[[OperationalError], Exception] | None = None,
) -> T:
    """Retry once after rollback on PostgreSQL deadlock ``40P01``; second failure -> 503 (Q8)."""

    for attempt in range(2):
        try:
            return operation()
        except OperationalError as error:
            db.rollback()
            if attempt == 0 and is_deadlock_error(error):
                continue
            if unavailable_error is not None:
                raise unavailable_error(error) from error
            raise HTTPException(
                status_code=503, detail="Record operation is temporarily unavailable"
            ) from error
    raise AssertionError("unreachable")

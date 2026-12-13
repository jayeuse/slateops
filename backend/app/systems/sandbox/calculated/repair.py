"""Needs repair for calculated fields (automations spec section 6, D16, Q9).

A close or a retype of a field, or a close of a module or a department, breaks
every live calculated field that reads the broken thing through a stored
``{f:<uuid>}`` reference. The seam names those readers, switches them off with a
stored ``config.repair`` reason and removes their stored values, so nothing
reads a stale value silently (D16). A lifecycle reopen clears the repair of
each field whose references are live again and recomputes its values in the
same transaction (Q9).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import (
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    PathRef,
    parse_stored,
    references,
)
from app.core.database.organization_scope import (
    bound_organization_column,
    session_organization,
)
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.repair import (
    automation_impacts,
    clear_automation_repairs,
)
from app.systems.sandbox.calculated import settle
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.service import condition_referenced_field_ids
from app.systems.sandbox.publications.schemas import PublicationChange

if TYPE_CHECKING:
    from app.systems.sandbox.lifecycle.schemas import LifecycleRowState
    from app.systems.sandbox.publications.models import SandboxBinding

RepairReason = Literal["field_closed", "field_retyped", "module_closed", "link_closed"]

# The fixed point stops after ten rounds: a longer chain keeps its last values
# instead of growing one close's repair work without bound (spec section 6).
MAX_ROUNDS = 10


@dataclass(frozen=True, slots=True)
class Dependent:
    """One live item a close switches off, with the reference that broke it."""

    kind: str  # "calculated_field"; S3's guards add kind "guard"
    id: UUID
    name: str
    reason: RepairReason
    field_id: UUID


def _org_filter(db: Session) -> UUID | ColumnElement[UUID]:
    """Explicit organization predicate for queries in this module (RLS is only the backstop)."""

    org_id = session_organization(db)
    return org_id if org_id is not None else bound_organization_column()


def repair_impacts(
    db: Session,
    closing_field_ids: Iterable[UUID],
    retyped_field_ids: Iterable[UUID],
    closing_module_ids: Iterable[UUID],
) -> list[Dependent]:
    """The live calculated fields the given closes break, as a fixed point.

    Callers may pass every closing field id, including the fields of closing
    modules; the reason follows the referenced field (``module_closed`` when its
    module closes, else ``field_closed`` or ``field_retyped``). A reader inside
    a closing module closes with it and is never listed. A reader of a repaired
    reader follows it, at most ``MAX_ROUNDS`` rounds, and names the operand that
    broke it, keeping that operand's reason (D16).
    """

    closing = set(closing_field_ids)
    retyped = set(retyped_field_ids)
    closing_modules = set(closing_module_ids)
    if not (closing or retyped or closing_modules):
        return []
    fields = list(db.scalars(select(Field).where(Field.org_id == _org_filter(db))).all())
    by_id = {item.id: item for item in fields}
    # Round zero: every field a caller closes or retypes, plus every field of a
    # closing module, whether or not the caller also listed its id.
    broken = closing | retyped
    broken.update(
        item.id
        for item in fields
        if item.module_id in closing_modules
        or item.relationship_target_module_id in closing_modules
    )
    subjects: dict[UUID, Field] = {}
    reads: dict[UUID, list[UUID]] = {}
    for item in fields:
        if item.is_deleted or item.type != FieldType.CALCULATED:
            continue
        if item.id in broken or item.module_id in closing_modules:
            continue
        subjects[item.id] = item
        reads[item.id] = _referenced_ids(item)
    repaired: set[UUID] = set()
    frontier = broken
    for _ in range(MAX_ROUNDS):
        found = [
            item.id
            for item in subjects.values()
            if item.id not in repaired and any(ref in frontier for ref in reads[item.id])
        ]
        if not found:
            break
        repaired.update(found)
        frontier = repaired
    reasons: dict[UUID, RepairReason] = {}

    def reason_of(field_id: UUID, visiting: set[UUID]) -> RepairReason:
        if field_id in reasons:
            return reasons[field_id]
        if field_id in visiting:
            # Saved fields never loop; the guard only keeps resolution finite.
            return "field_closed"
        visiting.add(field_id)
        outcome: RepairReason = "field_closed"
        for ref in reads[field_id]:
            if ref in broken:
                outcome = _direct_reason(ref, by_id, closing_modules, retyped)
                break
            if ref in repaired:
                outcome = reason_of(ref, visiting)
                break
        visiting.discard(field_id)
        reasons[field_id] = outcome
        return outcome

    impacts: list[Dependent] = []
    for item in subjects.values():
        if item.id not in repaired:
            continue
        operand = next(ref for ref in reads[item.id] if ref in broken or ref in repaired)
        impacts.append(
            Dependent(
                kind="calculated_field",
                id=item.id,
                name=item.name,
                reason=reason_of(item.id, set()),
                field_id=operand,
            )
        )
    guards = list(
        db.scalars(select(ModuleGuard).where(ModuleGuard.org_id == _org_filter(db))).all()
    )
    for guard in guards:
        if guard.is_deleted or guard.module_id in closing_modules:
            continue
        refs = condition_referenced_field_ids(guard)
        guard_operand = next((ref for ref in refs if ref in broken or ref in repaired), None)
        if guard_operand is None:
            continue
        guard_reason = (
            _direct_reason(guard_operand, by_id, closing_modules, retyped)
            if guard_operand in broken
            else reason_of(guard_operand, set())
        )
        impacts.append(
            Dependent(
                kind="guard",
                id=guard.id,
                name=guard.name,
                reason=guard_reason,
                field_id=guard_operand,
            )
        )
    for auto_impact in automation_impacts(
        db,
        _org_filter(db),
        closing_modules=closing_modules,
        broken=broken,
        repaired=repaired,
        direct_reason=lambda ref: _direct_reason(ref, by_id, closing_modules, retyped),
        calc_reason=lambda ref: reason_of(ref, set()),
    ):
        impacts.append(
            Dependent(
                kind="automation",
                id=auto_impact.id,
                name=auto_impact.name,
                reason=auto_impact.reason,
                field_id=auto_impact.field_id,
            )
        )
    return impacts


def apply_repairs(db: Session, impacts: Iterable[Dependent], actor_id: UUID | None) -> None:
    """Store each repair and remove the repaired field's value rows (D16).

    One audited field update per row — a new config dict, because the listener
    diffs the whole JSON column — and one ``db.delete`` per value row: the
    audit listener refuses bulk writes (spec 1.3). The caller owns the commit.
    """

    for impact in impacts:
        if impact.kind == "guard":
            guard = db.get(ModuleGuard, impact.id)
            if guard is None:
                continue
            guard.enabled = False
            guard.repair = {"reason": impact.reason, "field_id": str(impact.field_id)}
            if actor_id is not None:
                guard.performed_by = actor_id
            continue
        if impact.kind == "automation":
            rule = db.get(Automation, impact.id)
            if rule is None:
                continue
            rule.enabled = False
            rule.repair = {"reason": impact.reason, "field_id": str(impact.field_id)}
            if actor_id is not None:
                rule.performed_by = actor_id
            continue
        field = db.get(Field, impact.id)
        if field is None:
            continue
        config = dict(field.config)
        config["repair"] = {"reason": impact.reason, "field_id": str(impact.field_id)}
        field.config = config
        if actor_id is not None:
            field.performed_by = actor_id
        for row in db.scalars(
            select(CalculatedValue).where(
                CalculatedValue.org_id == field.org_id,
                CalculatedValue.field_id == field.id,
            )
        ).all():
            db.delete(row)


def clear_repairs(db: Session) -> list[Field]:
    """Clear the repair of each live calculated field whose references are live
    again, and recompute its values, in the caller's transaction (Q9).

    A reference is live again when its field row exists and is not deleted; a
    reference that is still closed keeps its reader in repair, with no values.
    """

    fields = list(db.scalars(select(Field).where(Field.org_id == _org_filter(db))).all())
    live_ids = {item.id for item in fields if not item.is_deleted}
    cleared: list[Field] = []
    for item in fields:
        if item.is_deleted or item.type != FieldType.CALCULATED:
            continue
        if not isinstance(item.config.get("repair"), dict):
            continue
        if any(ref not in live_ids for ref in _referenced_ids(item)):
            continue
        config = dict(item.config)
        config["repair"] = None
        item.config = config
        cleared.append(item)
    if cleared:
        db.flush()
        seen_modules: set[UUID] = set()
        for item in cleared:
            if item.module_id in seen_modules:
                continue
            seen_modules.add(item.module_id)
            settle.backfill_field(db, item)
    repaired_calc_ids = {
        item.id
        for item in fields
        if not item.is_deleted
        and item.type == FieldType.CALCULATED
        and isinstance(item.config.get("repair"), dict)
    }
    guards = list(
        db.scalars(select(ModuleGuard).where(ModuleGuard.org_id == _org_filter(db))).all()
    )
    for guard in guards:
        if guard.is_deleted or not isinstance(guard.repair, dict):
            continue
        refs = condition_referenced_field_ids(guard)
        if any(ref not in live_ids or ref in repaired_calc_ids for ref in refs):
            continue
        guard.repair = None
        guard.enabled = True
    clear_automation_repairs(db, _org_filter(db), live_ids, repaired_calc_ids)
    return cleared


def apply_close_repairs(
    db: Session, rows: Iterable[LifecycleRowState], actor_id: UUID | None
) -> None:
    """Repair the readers of what a lifecycle close closed, in the same
    transaction (spec 6; Q7 extends it to manager-added fields)."""

    closing_fields = {row.entity_id for row in rows if row.entity_type == "fields"}
    closing_modules = {row.entity_id for row in rows if row.entity_type == "modules"}
    apply_repairs(db, repair_impacts(db, closing_fields, set(), closing_modules), actor_id)


def publication_closing_ids(
    changes: Iterable[PublicationChange],
    bindings: Mapping[Any, Mapping[str, SandboxBinding]],
) -> tuple[set[UUID], set[UUID]]:
    """The live field and module ids a publication closes, from its changes.

    A department close names each of its modules and fields in the plan, so the
    module and field close changes cover every closing id (planner ``_plan_item``).
    """

    closing_fields: set[UUID] = set()
    closing_modules: set[UUID] = set()
    for change in changes:
        if change.action != "close":
            continue
        if change.kind in {"field", "relationship"}:
            binding = bindings[change.kind].get(change.sandbox_id)
            if binding is not None and binding.field_id is not None:
                closing_fields.add(binding.field_id)
        elif change.kind == "module":
            binding = bindings["module"].get(change.sandbox_id)
            if binding is not None and binding.module_id is not None:
                closing_modules.add(binding.module_id)
    return closing_fields, closing_modules


def publication_repair_changes(
    db: Session,
    changes: Iterable[PublicationChange],
    bindings: Mapping[Any, Mapping[str, SandboxBinding]],
) -> list[PublicationChange]:
    """The review entries of the calculated fields a publication breaks (AC-26, D16).

    The impact digest covers them, so a review approved before this seam still
    matches its publish, and a plan with no calculated field gains no entry.
    """

    closing_fields, closing_modules = publication_closing_ids(changes, bindings)
    return [
        PublicationChange(
            kind=(
                "automation"
                if item.kind == "automation"
                else "guard"
                if item.kind == "guard"
                else "calculated_field"
            ),
            action="needs_repair",
            sandbox_id=str(item.id),
            label=item.name,
        )
        for item in repair_impacts(db, closing_fields, set(), closing_modules)
    ]


def apply_publication_repairs(
    db: Session,
    changes: Iterable[PublicationChange],
    bindings: Mapping[Any, Mapping[str, SandboxBinding]],
    actor_id: UUID,
) -> None:
    """Switch off what the publication breaks, once its closes have landed (spec 6)."""

    closing_fields, closing_modules = publication_closing_ids(changes, bindings)
    apply_repairs(db, repair_impacts(db, closing_fields, set(), closing_modules), actor_id)


def _path_refs(node: Node) -> list[PathRef]:
    found: list[PathRef] = []
    if isinstance(node, PathRef):
        found.append(node)
    elif isinstance(node, Negate):
        found.extend(_path_refs(node.operand))
    elif isinstance(node, Binary):
        found.extend(_path_refs(node.left))
        found.extend(_path_refs(node.right))
    elif isinstance(node, Call):
        for argument in node.arguments:
            found.extend(_path_refs(argument))
    return found


def _referenced_ids(field: Field) -> list[UUID]:
    """Every field and link id a stored expression reads (spec section 2 and 6)."""

    expression = field.config.get("expression")
    if not isinstance(expression, str):
        return []
    try:
        node = parse_stored(expression).node
    except ExpressionError:
        # The save checked the stored form; a corrupt one reads nothing here.
        return []
    result: list[UUID] = []
    for key in references(node):
        if not key.startswith("f:"):
            continue
        try:
            result.append(UUID(key[2:]))
        except ValueError:
            continue
    for path in _path_refs(node):
        for raw in (path.link, path.field):
            if raw is None:
                continue
            try:
                result.append(UUID(raw))
            except ValueError:
                continue
    return result


def _direct_reason(
    ref: UUID,
    by_id: Mapping[UUID, Field],
    closing_modules: set[UUID],
    retyped: set[UUID],
) -> RepairReason:
    item = by_id.get(ref)
    if item is not None and (
        item.module_id in closing_modules
        or item.relationship_target_module_id in closing_modules
    ):
        return "module_closed"
    if ref in retyped:
        return "field_retyped"
    if item is not None and item.type == FieldType.RELATIONSHIP:
        return "link_closed"
    return "field_closed"

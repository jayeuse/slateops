"""Expression validation and field bookkeeping for the calculated-field routes (spec 3.2).

The router owns the access pipeline; this module owns what a validated expression
and a well-formed module need: the parse against the module's live fields, the
loop rules across the module's existing calculated fields, provenance, dense
positions and the field-in-use dependents.
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.expressions import paths
from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    Parsed,
    PathRef,
    Ref,
    check_graph,
    parse,
    parse_stored,
    references,
    stored_text,
)
from app.core.base_model import utc_now
from app.systems.openview.automations.schemas import CalculatedFieldPreview
from app.systems.sandbox.calculated import settle
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.models import Record

CACHE = {"Cache-Control": "private, no-store"}
# O4: one module holds at most 50 live calculated fields (spec 3.2 ``limit_reached``).
CALCULATED_FIELD_LIMIT = 50
# The staging step of lifecycle ``_apply_field_positions``: the unique active-position
# index never sees a duplicate while later fields move up one place.
POSITION_STAGE = 10_000_000
_NUMERIC_OPERANDS = frozenset({FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER})


def conflict(code: str, message: str, **extra: object) -> HTTPException:
    return HTTPException(409, detail={"code": code, "message": message, **extra}, headers=CACHE)


def expression_invalid(error: ExpressionError) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={
            "code": "expression_invalid",
            "message": error.message,
            "reason": error.reason,
            "reference": error.key,
        },
        headers=CACHE,
    )


def active_fields(db: Session, module_id: UUID) -> list[Field]:
    """The module's live fields in position order (the fake test session answers the
    same shape: every live field of the one module, sorted)."""

    return list(
        db.scalars(
            select(Field)
            .where(Field.module_id == module_id, Field.is_deleted.is_(False))
            .order_by(Field.position)
        )
    )


def name_in_use(fields: list[Field], name: str, *, excluding: UUID | None = None) -> bool:
    """Live names stay unique per module across Sandbox and manager fields (D5)."""

    return any(item.name == name and item.id != excluding for item in fields)


def calculated_count(fields: list[Field]) -> int:
    return sum(1 for item in fields if item.type == FieldType.CALCULATED)


class _StoredOrNamed:
    """Resolves both reference forms a request may carry: the editor's ``{Salary}``
    through :class:`paths.FieldResolver`, and the stored ``{f:<uuid>}`` of a live
    field (a client that echoes a stored expression keeps working)."""

    def __init__(self, module_id: UUID, fields: list[Field]) -> None:
        self._named = paths.FieldResolver(
            str(module_id),
            [
                paths.Field(id=str(item.id), name=item.name, module_id=str(item.module_id))
                for item in fields
            ],
            [],
            {},
        )
        self._by_id = {str(item.id): item for item in fields}

    def __call__(self, text: str) -> Ref:
        name = text.strip()
        if name.startswith("f:") and name[2:] in self._by_id:
            return Ref(name)
        return self._named(name)


def _resolver(module_id: UUID, fields: list[Field]) -> _StoredOrNamed:
    """S1 offers the module's own fields only: no manager links exist yet, so a link
    name resolves to nothing and a bare COUNT source is unknown (spec 2, D8)."""

    return _StoredOrNamed(module_id, fields)


def _refuse_unsupported(node: Node) -> None:
    """S1 computes formulas only: a link path or COUNT is a rollup and arrives with S2."""

    if isinstance(node, PathRef):
        raise ExpressionError(
            "", "path_not_supported", "reading through a link is not available yet"
        )
    if isinstance(node, Negate):
        _refuse_unsupported(node.operand)
    elif isinstance(node, Binary):
        _refuse_unsupported(node.left)
        _refuse_unsupported(node.right)
    elif isinstance(node, Call):
        if node.function == "COUNT":
            raise ExpressionError("", "path_not_supported", "COUNT is not available yet")
        for argument in node.arguments:
            _refuse_unsupported(argument)


def _require_numeric_operands(fields: list[Field], node: Node) -> None:
    """Operands are number, decimal and int fields, or the module's live formulas
    (spec 2, D8): a formula that needs repair computes nothing, so it is not a
    readable operand until it is fixed."""

    by_id = {str(item.id): item for item in fields}
    for key in references(node):
        if not key.startswith("f:"):
            continue
        item = by_id.get(key[2:])
        if item is None:
            raise ExpressionError(
                key, "unknown_column", f"the module has no field {{{key[2:]}}}"
            )
        if item.type == FieldType.CALCULATED and (
            item.config.get("kind") != "formula" or item.config.get("repair") is not None
        ):
            raise ExpressionError(
                key,
                "unknown_column",
                f"{{{item.name}}} needs repair before other fields can use it",
            )
        if effective_type(item) not in _NUMERIC_OPERANDS:
            raise ExpressionError(key, "not_numeric", f"{{{item.name}}} is not a number")


def _graph(
    fields: list[Field], *, excluding: UUID | None
) -> tuple[dict[str, Parsed], dict[str, str]]:
    """The module's existing formulas, keyed as their stored references name them."""

    graph: dict[str, Parsed] = {}
    names: dict[str, str] = {}
    for item in fields:
        if item.type != FieldType.CALCULATED or item.id == excluding:
            continue
        expression = item.config.get("expression")
        if not isinstance(expression, str) or item.config.get("kind") != "formula":
            continue
        try:
            graph[f"f:{item.id}"] = parse_stored(expression)
        except ExpressionError:
            # A corrupt stored form computes nothing (settle skips it), and a loop
            # cannot run through it: only live, well-formed expressions join the graph.
            continue
        names[f"f:{item.id}"] = item.name
    return graph, names


def calculated_config(
    module_id: UUID,
    fields: list[Field],
    expression: str,
    *,
    name: str,
    replacing: Field | None = None,
) -> dict[str, Any]:
    """Parse the editor form against the module's live fields and return the stored
    config (spec 1.1). ``kind`` and ``result_type`` are derived here, never read from
    the client; a valid expression clears ``repair``. Raises 422 ``expression_invalid``.
    """

    try:
        parsed = parse(expression, _resolver(module_id, fields), functions=FIELD_FUNCTIONS)
        _refuse_unsupported(parsed.node)
        _require_numeric_operands(fields, parsed.node)
        graph, names = _graph(fields, excluding=replacing.id if replacing is not None else None)
        key = f"f:{replacing.id}" if replacing is not None else "new"
        names[key] = name
        check_graph({**graph, key: parsed}, names)
    except ExpressionError as error:
        raise expression_invalid(error) from None
    return {
        "expression": stored_text(parsed.node),
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
    }


def dependents(fields: list[Field], target: Field) -> list[dict[str, Any]]:
    """Live calculated fields whose stored expression reads ``target`` (spec 3.2,
    section 6): a referenced field cannot close until its readers do."""

    key = f"f:{target.id}"
    found: list[dict[str, Any]] = []
    for item in fields:
        if item.id == target.id or item.type != FieldType.CALCULATED:
            continue
        expression = item.config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            reads = references(parse_stored(expression).node)
        except ExpressionError:
            continue
        if key in reads:
            found.append({"kind": "calculated_field", "id": str(item.id), "name": item.name})
    return found


def close_and_compact(db: Session, target: Field, fields: list[Field]) -> None:
    """Soft-close and keep the module's active positions dense from 0: later fields
    stage ``POSITION_STAGE`` up first, as lifecycle ``_apply_field_positions`` does."""

    target.is_deleted = True
    target.deleted_at = utc_now()
    later = [item for item in fields if item.id != target.id and item.position > target.position]
    for item in later:
        item.position += POSITION_STAGE
    db.flush()
    for item in later:
        item.position -= POSITION_STAGE + 1


def require_current_revision(field: Field, if_match: str | None) -> None:
    """An If-Match token is the ``updated_at`` the caller last read; it is required
    (spec 3.2), because a save without a version could erase a newer expression."""

    if if_match is None:
        raise HTTPException(428, detail="If-Match required", headers=CACHE)
    token = if_match.strip().removeprefix("W/").strip('"')
    try:
        revision = datetime.fromisoformat(token)
    except ValueError:
        revision = None
    if revision is None or revision.tzinfo is None or revision != field.updated_at:
        raise HTTPException(412, detail="Field changed", headers=CACHE)


def preview_value(
    db: Session, module_id: UUID, fields: list[Field], config: dict[str, Any], name: str
) -> CalculatedFieldPreview | None:
    """The first live record's value for the candidate expression, or ``None`` when the
    module holds no record (spec 3.2). Nothing is written: the candidate field is
    built unattached, only so ``compute_formulas`` can read its config."""

    record = db.scalar(
        select(Record)
        .where(Record.module_id == module_id, Record.is_deleted.is_(False))
        .order_by(Record.created_at, Record.id)
        .limit(1)
    )
    if record is None:
        return None
    candidate = Field(
        id=uuid7(),
        org_id=record.org_id,
        module_id=module_id,
        name=name,
        type=FieldType.CALCULATED,
        required=False,
        position=0,
        config=config,
    )
    live = [item for item in fields if item.type == FieldType.CALCULATED]
    values = settle.compute_formulas([*live, candidate], record.data, {})
    return CalculatedFieldPreview(record_id=record.id, value=values.get(str(candidate.id)))

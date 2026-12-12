"""Expression validation and field bookkeeping for the calculated-field routes (spec 3.2)."""

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, object_session

from app.common.expressions import paths
from app.common.expressions.grammar import (
    FORMULA_FUNCTIONS,
    ExpressionError,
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
from app.systems.manage.licensing.editions import Feature
from app.systems.openview.automations import operand_types
from app.systems.openview.automations.calculated_ops import (
    d9_warnings as d9_warnings,
)
from app.systems.openview.automations.calculated_ops import (
    dependents as dependents,
)
from app.systems.openview.automations.calculated_ops import (
    preview_value as preview_value,
)
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

CACHE = {"Cache-Control": "private, no-store"}
# O4: one module holds at most 50 live calculated fields (spec 3.2 ``limit_reached``).
CALCULATED_FIELD_LIMIT = 50
POSITION_STAGE = 10_000_000
_NUMERIC_OPERANDS = operand_types.NUMERIC_OPERANDS
_require_numeric_operands = operand_types.require_numeric_operands
_LOOKUP_RESULT_MAP: dict[FieldType, str] = {
    FieldType.TEXT: "text",
    FieldType.LONG_TEXT: "text",
    FieldType.EMAIL: "text",
    FieldType.URL: "text",
    FieldType.NUMBER: "number",
    FieldType.DECIMAL: "decimal",
    FieldType.INTEGER: "int",
    FieldType.BOOLEAN: "boolean",
    FieldType.DATE: "date",
    FieldType.DATETIME: "datetime",
    FieldType.SELECT: "select",
    FieldType.USER: "user",
}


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
    """The module's live fields in position order."""

    return list(
        db.scalars(
            select(Field)
            .where(Field.module_id == module_id, Field.is_deleted.is_(False))
            .order_by(Field.position)
        )
    )


def org_calculated_fields(db: Session, org_id: UUID) -> list[Field]:
    """All live calculated fields of the organization (for cross-module dependent checks)."""

    return [
        item
        for item in db.scalars(
            select(Field).where(
                Field.org_id == org_id,
                Field.type == FieldType.CALCULATED,
                Field.is_deleted.is_(False),
            )
        ).all()
        if item.type == FieldType.CALCULATED and not item.is_deleted
    ]


def department_link_context(
    db: Session, module: Module
) -> tuple[list[Field], list[Field], dict[UUID, Module]]:
    """Live links touching ``module.id``, all live fields of linked modules, and live modules."""

    dept_modules = {
        item.id: item
        for item in db.scalars(
            select(Module).where(
                Module.org_id == module.org_id,
                Module.department_id == module.department_id,
                Module.is_deleted.is_(False),
            )
        ).all()
        if not item.is_deleted
    }
    dept_modules.setdefault(module.id, module)
    # Include all live org modules so cross-dept link errors carry a specific reason.
    all_live_modules = {
        item.id: item
        for item in db.scalars(
            select(Module).where(Module.org_id == module.org_id, Module.is_deleted.is_(False))
        ).all()
        if not item.is_deleted
    }
    all_live_modules.update(dept_modules)
    all_org_fields = list(
        db.scalars(
            select(Field).where(Field.org_id == module.org_id, Field.is_deleted.is_(False))
        ).all()
    )
    links = [
        item
        for item in all_org_fields
        if not item.is_deleted
        and item.type == FieldType.RELATIONSHIP
        and (item.module_id == module.id or item.relationship_target_module_id == module.id)
        and item.module_id in all_live_modules
        and item.relationship_target_module_id in all_live_modules
    ]
    linked_mod_ids = {module.id}
    for link in links:
        linked_mod_ids.add(link.module_id)
        if link.relationship_target_module_id is not None:
            linked_mod_ids.add(link.relationship_target_module_id)
    linked_fields = [
        item
        for item in all_org_fields
        if not item.is_deleted and item.module_id in linked_mod_ids
    ]
    return links, linked_fields, all_live_modules


def name_in_use(fields: list[Field], name: str, *, excluding: UUID | None = None) -> bool:
    """Live names stay unique per module across Sandbox and manager fields (D5)."""

    return any(item.name == name and item.id != excluding for item in fields)


def calculated_count(fields: list[Field]) -> int:
    return sum(1 for item in fields if item.type == FieldType.CALCULATED)


class _StoredOrNamed:
    """Resolves editor names and stored ``{f:...}`` / ``{l:...}`` references."""

    def __init__(
        self,
        module_id: UUID,
        fields: Sequence[Field],
        *,
        links: Sequence[Field] = (),
        linked_fields: Sequence[Field] = (),
        modules: Mapping[UUID, Module] | None = None,
    ) -> None:
        combined = {str(item.id): item for item in fields}
        for item in linked_fields:
            combined.setdefault(str(item.id), item)
        path_fields = [
            paths.Field(id=str(item.id), name=item.name, module_id=str(item.module_id))
            for item in combined.values()
            if item.type != FieldType.RELATIONSHIP
        ]
        path_links = [
            paths.Link(
                id=str(link.id),
                name=link.name,
                source_module_id=str(link.module_id),
                target_module_id=str(link.relationship_target_module_id),
                multiple_targets=bool(link.relationship_multiple_targets),
            )
            for link in links
            if link.relationship_target_module_id is not None
        ]
        mod_names = {str(mid): mod.module_name for mid, mod in (modules or {}).items()}
        self.resolver = paths.FieldResolver(str(module_id), path_fields, path_links, mod_names)
        self._own_by_id = {str(item.id): item for item in fields}
        self._all_by_id = combined
        self._links_by_id = {str(link.id): link for link in links}
        self._module_id = module_id

    def __call__(self, text: str) -> Ref:
        name = text.strip()
        if name.startswith("f:") and name[2:] in self._own_by_id:
            return Ref(name)
        if name.startswith("l:"):
            parts = name[2:].split(":")
            link = self._links_by_id.get(parts[0])
            if link is not None:
                expected_dir: Literal["in", "out"] = (
                    "out" if link.module_id == self._module_id else "in"
                )
                other_mod = (
                    link.relationship_target_module_id
                    if expected_dir == "out"
                    else link.module_id
                )
                if len(parts) == 2 and parts[1] == expected_dir:
                    return PathRef(parts[0], expected_dir, None)
                if len(parts) == 3 and parts[1] == expected_dir:
                    field = self._all_by_id.get(parts[2])
                    if field is not None and field.module_id == other_mod:
                        return PathRef(parts[0], expected_dir, parts[2])
        return self.resolver(name)


def _formula_depends_on_link(field: Field, by_id: Mapping[str, Field], seen: set[str]) -> bool:
    fid = str(field.id)
    if fid in seen:
        return False
    seen.add(fid)
    if field.type != FieldType.CALCULATED:
        return False
    if field.config.get("kind") in {"rollup", "lookup"}:
        return True
    expr = field.config.get("expression")
    if not isinstance(expr, str):
        return False
    try:
        node = parse_stored(expr).node
    except ExpressionError:
        return False
    if rollups.parse_path_refs(node):
        return True
    return any(
        (dep := by_id.get(ref[2:])) is not None and _formula_depends_on_link(dep, by_id, seen)
        for ref in references(node)
        if ref.startswith("f:")
    )


def _validate_link_paths(
    module_id: UUID,
    node: Node,
    *,
    links: Sequence[Field],
    all_fields_by_id: Mapping[str, Field],
    modules: Mapping[UUID, Module] | None,
) -> tuple[str, str, str | None]:
    """Validate Q6, Q13, same-department, and operand types; return (kind, result_type, src_id)."""

    link_refs = rollups.parse_path_refs(node)
    if not link_refs:
        return "formula", "decimal", None
    links_by_id = {str(link.id): link for link in links}
    own_module = modules.get(module_id) if modules is not None else None
    for path, fn in link_refs:
        link = links_by_id.get(path.link)
        if link is None:
            raise ExpressionError(f"l:{path.link}", "unknown_column", "The link is unavailable")
        other_id = link.relationship_target_module_id if path.direction == "out" else link.module_id
        if modules is not None and own_module is not None and other_id is not None:
            other_mod = modules.get(other_id)
            if other_mod is None or other_mod.department_id != own_module.department_id:
                raise ExpressionError(
                    f"l:{path.link}",
                    "outside_department",
                    f"{{{link.name}}} links outside this department",
                )
        if path.field is None:
            continue
        src = all_fields_by_id.get(path.field)
        if src is None or src.type == FieldType.RELATIONSHIP:
            raise ExpressionError(f"f:{path.field}", "unknown_column", "Source field not found")
        if src.type == FieldType.CALCULATED:
            if src.config.get("repair") is not None:
                raise ExpressionError(
                    f"f:{src.id}",
                    "unknown_column",
                    f"{{{src.name}}} needs repair before other fields can use it",
                )
            if src.config.get("kind") != "formula" or _formula_depends_on_link(
                src, all_fields_by_id, set()
            ):
                raise ExpressionError(
                    f"l:{path.link}",
                    "one_hop",
                    "A rollup or lookup cannot read another rollup or lookup",
                )
        if fn is not None and effective_type(src) not in _NUMERIC_OPERANDS:
            raise ExpressionError(f"f:{src.id}", "not_numeric", f"{{{src.name}}} is not a number")

    if isinstance(node, PathRef):
        assert node.field is not None
        src = all_fields_by_id[node.field]
        eff = effective_type(src)
        mapped = _LOOKUP_RESULT_MAP.get(eff)
        if mapped is None:
            raise ExpressionError(
                f"f:{src.id}", "unsupported_type", f"{{{src.name}}} cannot be used as a lookup"
            )
        return "lookup", mapped, str(src.id)
    return "rollup", "decimal", None


def _graph(
    fields: Sequence[Field], *, excluding: UUID | None
) -> tuple[dict[str, Parsed], dict[str, str]]:
    graph: dict[str, Parsed] = {}
    names: dict[str, str] = {}
    for item in fields:
        if item.type != FieldType.CALCULATED or item.id == excluding:
            continue
        expression = item.config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            graph[f"f:{item.id}"] = parse_stored(expression)
        except ExpressionError:
            continue
        names[f"f:{item.id}"] = item.name
    return graph, names


def linked_module_ids_for_expression(
    module_id: UUID,
    fields: Sequence[Field],
    expression: str,
    *,
    links: Sequence[Field] = (),
    linked_fields: Sequence[Field] = (),
    modules: Mapping[UUID, Module] | None = None,
) -> list[UUID]:
    """Best-effort unlocked discovery of linked module IDs for sorted locking (spec 3.2)."""

    if not links:
        return []
    adapter = _StoredOrNamed(
        module_id, fields, links=links, linked_fields=linked_fields, modules=modules
    )
    try:
        parsed = parse(expression, adapter, functions=FORMULA_FUNCTIONS)
    except ExpressionError:
        return []
    links_by_id = {str(link.id): link for link in links}
    found: set[UUID] = set()
    for path, _fn in rollups.parse_path_refs(parsed.node):
        link = links_by_id.get(path.link)
        if link is None:
            continue
        other = link.relationship_target_module_id if path.direction == "out" else link.module_id
        if other is not None and other != module_id:
            found.add(other)
    return sorted(found)


def _session_from(
    modules: Mapping[UUID, Module] | None, fields: Sequence[Field]
) -> Session | None:
    for item in (*(modules or {}).values(), *fields):
        session = object_session(item)
        if session is not None:
            return session
    return None


def calculated_config(
    module_id: UUID,
    fields: list[Field],
    expression: str,
    *,
    name: str,
    replacing: Field | None = None,
    links: Sequence[Field] = (),
    linked_fields: Sequence[Field] = (),
    modules: Mapping[UUID, Module] | None = None,
    db: Session | None = None,
    allow_today: bool | None = None,
) -> dict[str, Any]:
    """Parse the editor form and return the stored config (spec 1.1)."""

    adapter = _StoredOrNamed(
        module_id, fields, links=links, linked_fields=linked_fields, modules=modules
    )
    all_fields_by_id = {str(item.id): item for item in (*fields, *linked_fields)}
    if allow_today is None:
        session = db or _session_from(modules, fields)
        allow_today = True if session is None else rollups.has_feature(session, Feature.AUTOMATIONS)
    try:
        parsed = parse(expression, adapter, functions=FORMULA_FUNCTIONS)
        paths.validate_paths(parsed.node, adapter.resolver)
        kind, result_type, source_field_id = _validate_link_paths(
            module_id, parsed.node, links=links, all_fields_by_id=all_fields_by_id, modules=modules
        )
        _require_numeric_operands(fields, parsed.node)
        operand_types.validate_time_rules(
            parsed.node,
            all_fields_by_id=all_fields_by_id,
            link_refs=rollups.parse_path_refs(parsed.node),
            allow_today=allow_today,
        )
        graph, names = _graph(fields, excluding=replacing.id if replacing is not None else None)
        key = f"f:{replacing.id}" if replacing is not None else "new"
        names[key] = name
        check_graph({**graph, key: parsed}, names)
    except ExpressionError as error:
        raise expression_invalid(error) from None
    config: dict[str, Any] = {
        "expression": stored_text(parsed.node),
        "kind": kind,
        "result_type": result_type,
        "repair": None,
    }
    if source_field_id is not None:
        config["source_field_id"] = source_field_id
    return config


def close_and_compact(db: Session, target: Field, fields: list[Field]) -> None:
    """Soft-close and keep the module's active positions dense from 0."""

    target.is_deleted = True
    target.deleted_at = utc_now()
    later = [item for item in fields if item.id != target.id and item.position > target.position]
    for item in later:
        item.position += POSITION_STAGE
    db.flush()
    for item in later:
        item.position -= POSITION_STAGE + 1


def require_current_revision(field: Field, if_match: str | None) -> None:
    if if_match is None:
        raise HTTPException(428, detail="If-Match required", headers=CACHE)
    token = if_match.strip().removeprefix("W/").strip('"')
    try:
        revision = datetime.fromisoformat(token)
    except ValueError:
        revision = None
    if revision is None or revision.tzinfo is None or revision != field.updated_at:
        raise HTTPException(412, detail="Field changed", headers=CACHE)

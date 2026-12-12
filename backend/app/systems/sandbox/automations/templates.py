"""Template token parsing, save-time resolution, and run-time rendering (spec 4.7, AC-E11)."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import ExpressionError, PathRef, Ref
from app.systems.sandbox.automations.reach import keep_same_department
from app.systems.sandbox.calculated import settle_effects
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.display import (
    UNAVAILABLE_OPTION,
    UNAVAILABLE_USER,
    FieldDisplayResolver,
)
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge


@dataclass(frozen=True, slots=True)
class TemplatePart:
    is_token: bool
    value: str


class TemplateInvalidError(ValueError):
    """Raised when a template string has malformed braces or an unresolvable token."""

    def __init__(self, token: str, message: str) -> None:
        super().__init__(message)
        self.token = token
        self.message = message


def parse_template(text: str) -> list[TemplatePart]:
    """Split a template string into plain text and ``{...}`` tokens."""

    parts: list[TemplatePart] = []
    idx = 0
    length = len(text)
    while idx < length:
        open_pos = text.find("{", idx)
        close_pos = text.find("}", idx)
        if close_pos != -1 and (open_pos == -1 or close_pos < open_pos):
            raise TemplateInvalidError("}", "Unexpected '}' in template")
        if open_pos == -1:
            if idx < length:
                parts.append(TemplatePart(False, text[idx:]))
            break
        if open_pos > idx:
            parts.append(TemplatePart(False, text[idx:open_pos]))
        end_pos = text.find("}", open_pos + 1)
        if end_pos == -1:
            raise TemplateInvalidError(
                text[open_pos:], "Template reference is missing a closing '}'"
            )
        raw_token = text[open_pos + 1 : end_pos]
        if "{" in raw_token:
            raise TemplateInvalidError(raw_token, "Nested '{' is not allowed in templates")
        token = raw_token.strip()
        if not token:
            raise TemplateInvalidError("", "Template reference '{}' cannot be empty")
        parts.append(TemplatePart(True, token))
        idx = end_pos + 1
    return parts


def _is_available_field(field: Field | None) -> bool:
    if field is None or field.is_deleted or field.type == FieldType.RELATIONSHIP:
        return False
    return not (field.type == FieldType.CALCULATED and field.config.get("repair") is not None)


def resolve_template(
    text: str,
    resolver: Callable[[str], Ref],
    *,
    fields_by_id: Mapping[str, Field],
    links_by_id: Mapping[str, Field],
) -> str:
    """Resolve ``{Field}`` / ``{Link -> Field}`` tokens into stored ``{f:...}`` / ``{l:...}``."""

    parts = parse_template(text)
    out: list[str] = []
    for part in parts:
        if not part.is_token:
            out.append(part.value)
            continue
        try:
            ref = resolver(part.value)
        except ExpressionError as error:
            raise TemplateInvalidError(
                part.value, f"Unknown template token {{{part.value}}}: {error.message}"
            ) from error

        if isinstance(ref, PathRef):
            if ref.direction != "out" or ref.field is None:
                raise TemplateInvalidError(
                    part.value,
                    f"Template token {{{part.value}}} must reference a single-valued linked field",
                )
            link = links_by_id.get(ref.link)
            if link is None or link.is_deleted or link.relationship_multiple_targets:
                raise TemplateInvalidError(
                    part.value,
                    f"Template link {{{part.value}}} must be an active single-valued link",
                )
            target_field = fields_by_id.get(ref.field)
            if not _is_available_field(target_field):
                raise TemplateInvalidError(
                    part.value, f"Template field {{{part.value}}} is unavailable"
                )
            out.append(f"{{l:{ref.link}:out:{ref.field}}}")
            continue

        if not ref.key.startswith("f:") or not _is_available_field(fields_by_id.get(ref.key[2:])):
            raise TemplateInvalidError(
                part.value, f"Template field {{{part.value}}} is unavailable"
            )
        out.append(f"{{{ref.key}}}")
    return "".join(out)


def parse_token_ref(token: str) -> tuple[str, UUID, UUID | None] | None:
    """Parse ``f:<uuid>`` or ``l:<link>:out:<field>`` into ``(kind, first_id, second_id)``."""

    if token.startswith("f:"):
        try:
            return ("own", UUID(token[2:]), None)
        except ValueError:
            return None
    if token.startswith("l:"):
        segments = token[2:].split(":")
        if len(segments) == 3 and segments[1] == "out":
            try:
                return ("link", UUID(segments[0]), UUID(segments[2]))
            except ValueError:
                return None
    return None


def template_referenced_ids(text: str) -> tuple[list[UUID], list[UUID]]:
    """Extract field UUIDs and link UUIDs from a stored template string."""

    field_ids: list[UUID] = []
    link_ids: list[UUID] = []
    try:
        parts = parse_template(text)
    except TemplateInvalidError:
        return field_ids, link_ids
    for part in parts:
        if not part.is_token:
            continue
        parsed = parse_token_ref(part.value)
        if parsed is None:
            continue
        kind, first_id, second_id = parsed
        if kind == "own":
            field_ids.append(first_id)
        elif second_id is not None:
            link_ids.append(first_id)
            field_ids.append(second_id)
    return field_ids, link_ids


def _format_field_value(
    field: Field, value: Any, display: FieldDisplayResolver | None
) -> str:
    if value is None:
        return ""
    if isinstance(value, Decimal):
        normalized = settle_effects.stored_decimal(value)
        value = normalized if normalized is not None else str(value)
    if display is not None:
        return display.label(field, value)
    etype = effective_type(field)
    if etype is FieldType.SELECT:
        for opt in field.config.get("options", []):
            if isinstance(opt, dict) and opt.get("id") == str(value):
                label = opt.get("label")
                if isinstance(label, str):
                    return label
        return UNAVAILABLE_OPTION
    if etype is FieldType.USER:
        return UNAVAILABLE_USER
    return str(value)


def _lookup_field_value(
    field_id: UUID,
    data: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
    calculated: Mapping[str, Any] | None,
    display: FieldDisplayResolver | None,
) -> str:
    field = fields_by_id.get(field_id)
    if not _is_available_field(field):
        return ""
    assert field is not None
    key = str(field_id)
    raw = (calculated or {}).get(key) if field.type == FieldType.CALCULATED else data.get(key)
    return _format_field_value(field, raw, display)


LinkedTemplateEntry = tuple[
    Mapping[str, Any], Mapping[UUID, Field], Mapping[str, Any], FieldDisplayResolver | None
]


def render_template(
    text: str,
    *,
    own_data: Mapping[str, Any],
    own_fields_by_id: Mapping[UUID, Field],
    own_calculated: Mapping[str, Any] | None = None,
    own_display: FieldDisplayResolver | None = None,
    linked: Mapping[UUID, LinkedTemplateEntry] | None = None,
    max_length: int | None = None,
) -> str:
    """Render a stored template into plain text, capped to ``max_length``."""

    try:
        parts = parse_template(text)
    except TemplateInvalidError:
        return text[:max_length] if max_length is not None else text

    out: list[str] = []
    for part in parts:
        if not part.is_token:
            out.append(part.value)
            continue
        parsed = parse_token_ref(part.value)
        if parsed is None:
            continue
        kind, first_id, second_id = parsed
        if kind == "own":
            out.append(
                _lookup_field_value(
                    first_id, own_data, own_fields_by_id, own_calculated, own_display
                )
            )
        elif second_id is not None and linked is not None:
            entry = linked.get(first_id)
            if entry is None:
                continue
            target_data, target_fields, target_calc, target_display = entry
            out.append(
                _lookup_field_value(
                    second_id, target_data, target_fields, target_calc, target_display
                )
            )
    rendered = "".join(out)
    return rendered[:max_length] if max_length is not None else rendered


def _display_for_fields(
    db: Session,
    module_id: UUID,
    fields: Sequence[Field],
    *,
    readers: frozenset[UUID] | None = None,
) -> FieldDisplayResolver | None:
    needed = [
        f
        for f in fields
        if not f.is_deleted and effective_type(f) in {FieldType.SELECT, FieldType.USER}
    ]
    if not needed:
        return None
    return FieldDisplayResolver(db, module_id, needed, readers=readers)


def load_template_context(
    db: Session,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    template_texts: Sequence[str],
    *,
    own_readers: frozenset[UUID] | None = None,
) -> tuple[FieldDisplayResolver | None, dict[UUID, LinkedTemplateEntry]]:
    """Read display resolvers and single-valued linked record data for ``template_texts``."""

    own_fids: set[UUID] = set()
    link_targets: dict[UUID, set[UUID]] = {}
    for raw in template_texts:
        try:
            parts = parse_template(raw)
        except TemplateInvalidError:
            continue
        for part in parts:
            if not part.is_token:
                continue
            parsed = parse_token_ref(part.value)
            if parsed is None:
                continue
            kind, first_id, second_id = parsed
            if kind == "own":
                own_fids.add(first_id)
            elif second_id is not None:
                link_field = fields_by_id.get(first_id)
                if (
                    link_field is not None
                    and not link_field.is_deleted
                    and link_field.type == FieldType.RELATIONSHIP
                    and not link_field.relationship_multiple_targets
                ):
                    link_targets.setdefault(first_id, set()).add(second_id)

    own_display = _display_for_fields(
        db,
        record.module_id,
        [fields_by_id[fid] for fid in own_fids if fid in fields_by_id],
        readers=own_readers,
    )
    if not link_targets:
        return own_display, {}

    edges: dict[UUID, RelationshipEdge] = {}
    for edge in db.scalars(
        select(RelationshipEdge).where(
            RelationshipEdge.org_id == record.org_id,
            RelationshipEdge.source_record_id == record.id,
            RelationshipEdge.field_id.in_(sorted(link_targets)),
            RelationshipEdge.is_deleted.is_(False),
        )
    ).all():
        edges.setdefault(edge.field_id, edge)
    if not edges:
        return own_display, {}

    target_record_ids = sorted({edge.target_record_id for edge in edges.values()})
    target_records = {
        rec.id: rec
        for rec in db.scalars(
            select(Record).where(Record.id.in_(target_record_ids), Record.is_deleted.is_(False))
        ).all()
    }
    target_records = keep_same_department(db, record, target_records)
    needed_field_ids = sorted({fid for fids in link_targets.values() for fid in fids})
    target_fields_by_id = (
        {
            f.id: f
            for f in db.scalars(select(Field).where(Field.id.in_(needed_field_ids))).all()
        }
        if needed_field_ids
        else {}
    )
    calc_ids = [
        f.id
        for f in target_fields_by_id.values()
        if not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("repair") is None
    ]
    target_calcs = (
        settle_effects.calculated_values(db, record.org_id, list(target_records), calc_ids)
        if target_records and calc_ids
        else {}
    )

    display_by_module: dict[UUID, FieldDisplayResolver | None] = {}
    linked_map: dict[UUID, LinkedTemplateEntry] = {}
    for link_id, edge in edges.items():
        target_rec = target_records.get(edge.target_record_id)
        if target_rec is None:
            continue
        mod_fields = {
            fid: target_fields_by_id[fid]
            for fid in link_targets.get(link_id, ())
            if fid in target_fields_by_id
            and target_fields_by_id[fid].module_id == target_rec.module_id
        }
        if target_rec.module_id not in display_by_module:
            display_by_module[target_rec.module_id] = _display_for_fields(
                db, target_rec.module_id, list(mod_fields.values())
            )
        linked_map[link_id] = (
            target_rec.data,
            mod_fields,
            target_calcs.get(target_rec.id, {}),
            display_by_module[target_rec.module_id],
        )
    return own_display, linked_map

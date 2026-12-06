"""Template token parsing and save-time resolution (spec 4.7, AC-E11)."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from uuid import UUID

from app.common.expressions.grammar import ExpressionError, PathRef, Ref
from app.systems.sandbox.fields.models import Field, FieldType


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
        if part.value.startswith("f:"):
            try:
                field_ids.append(UUID(part.value[2:]))
            except ValueError:
                continue
        elif part.value.startswith("l:"):
            segments = part.value[2:].split(":")
            if len(segments) == 3 and segments[1] == "out":
                try:
                    link_ids.append(UUID(segments[0]))
                    field_ids.append(UUID(segments[2]))
                except ValueError:
                    continue
    return field_ids, link_ids

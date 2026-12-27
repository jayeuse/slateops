"""Current, access-aware labels for stored field IDs."""

from collections.abc import Iterable, Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.policy.scope import module_reader_ids
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.models import User
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.schemas import RecordGuardWarning, RecordResponse

UNAVAILABLE_OPTION = "Unavailable option"
UNAVAILABLE_USER = "Unavailable user"


def _lookup_source_id(field: Field) -> UUID | None:
    if field.type != FieldType.CALCULATED or field.config.get("kind") != "lookup":
        return None
    raw = field.config.get("source_field_id")
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _options(source: Field) -> list[dict[str, str]]:
    return [
        {"id": option["id"], "label": option["label"]}
        for option in source.config.get("options", [])
        if isinstance(option, dict)
        and isinstance(option.get("id"), str)
        and isinstance(option.get("label"), str)
    ]


def select_source(db: Session | None, field: Field) -> Field:
    """The field that holds the options of a select: itself, or the source of a lookup."""

    if db is None or (source_id := _lookup_source_id(field)) is None:
        return field
    return db.get(Field, source_id) or field


def select_options_for(db: Session | None, field: Field) -> list[dict[str, str]]:
    return _options(select_source(db, field))


def label_readers(db: Session, module_id: UUID, fields: Iterable[Field]) -> frozenset[UUID] | None:
    """The module's readers when one of its fields holds a person, else ``None``.

    A record write reads them once and passes them to validation, assignment
    notifications and :class:`FieldDisplayResolver`.
    """

    if any(effective_type(field) is FieldType.USER for field in fields):
        return module_reader_ids(db, module_id)
    return None


class FieldDisplayResolver:
    """Resolve a bounded result set without a user lookup for each record.

    It keeps each field's type, so it labels values after a commit expires the
    fields. ``readers`` are the module's readers when the caller already read them.
    """

    def __init__(
        self,
        db: Session,
        module_id: UUID,
        fields: Iterable[Field],
        *,
        readers: frozenset[UUID] | None = None,
    ) -> None:
        by_id = {str(field.id): field for field in fields}
        # A calculated field labels its values as its result type (spec 7).
        self.types = {field_id: effective_type(field) for field_id, field in by_id.items()}
        lookup_sources: dict[UUID, Field] = {}
        needed_source_ids = {
            src_id
            for field_id, field in by_id.items()
            if self.types[field_id] in {FieldType.SELECT, FieldType.USER}
            and (src_id := _lookup_source_id(field)) is not None
        }
        if needed_source_ids:
            query = select(Field).where(Field.id.in_(sorted(needed_source_ids)))
            for item in db.scalars(query).all():
                lookup_sources[item.id] = item

        self.options: dict[str, dict[str, str]] = {}
        for field_id, field in by_id.items():
            if self.types[field_id] is FieldType.SELECT:
                source = field
                if (src_id := _lookup_source_id(field)) is not None and src_id in lookup_sources:
                    source = lookup_sources[src_id]
                self.options[field_id] = {
                    option["id"]: option["label"] for option in _options(source)
                }
        self.users: dict[str, str] = {}
        if FieldType.USER in self.types.values():
            if readers is None:
                readers = module_reader_ids(db, module_id)
            all_readers = set(readers)
            for src in lookup_sources.values():
                if effective_type(src) is FieldType.USER and src.module_id != module_id:
                    all_readers |= module_reader_ids(db, src.module_id)
            if all_readers:
                self.users = {
                    str(user_id): user_display_name(display_name, username)
                    for user_id, display_name, username in db.execute(
                        select(User.id, User.display_name, User.username).where(
                            User.id.in_(sorted(all_readers))
                        )
                    )
                }

    def label(self, field: Field, value: Any) -> str:
        return self._label(str(field.id), effective_type(field), value)

    def _label(self, field_id: str, field_type: FieldType, value: Any) -> str:
        if field_type is FieldType.SELECT:
            return self.options.get(field_id, {}).get(str(value), UNAVAILABLE_OPTION)
        if field_type is FieldType.USER:
            return self.users.get(str(value), UNAVAILABLE_USER)
        return str(value)

    def display_values(
        self, data: Mapping[str, Any], calculated: Mapping[str, Any] | None = None
    ) -> dict[str, str]:
        combined = {**data, **(calculated or {})}
        return {
            field_id: self._label(field_id, field_type, value)
            for field_id, value in combined.items()
            if (field_type := self.types.get(field_id)) in {FieldType.SELECT, FieldType.USER}
            and value is not None
        }


def displayed_record(
    record: Any,
    resolver: FieldDisplayResolver,
    *,
    calculated: Mapping[str, Any] | None = None,
    guard_warnings: Sequence[Mapping[str, Any] | RecordGuardWarning] | None = None,
) -> RecordResponse:
    response = RecordResponse.model_validate(record, from_attributes=True)
    calc_map = calculated if calculated is not None else getattr(record, "calculated", None)
    updates: dict[str, Any] = {"display_values": resolver.display_values(record.data, calc_map)}
    if guard_warnings is not None:
        updates["guard_warnings"] = [
            item
            if isinstance(item, RecordGuardWarning)
            else RecordGuardWarning.model_validate(item)
            for item in guard_warnings
        ]
    return response.model_copy(update=updates)


def record_title(db: Session, record: Record, module: Module) -> str:
    fallback = f"Record {str(record.id)[:8]}"
    if module.title_field_id is None:
        return fallback
    field = db.get(Field, module.title_field_id)
    if (
        field is None
        or field.module_id != module.id
        or field.is_deleted
        or FieldType(field.type)
        not in {
            FieldType.TEXT,
            FieldType.LONG_TEXT,
            FieldType.EMAIL,
            FieldType.URL,
            FieldType.INTEGER,
            FieldType.NUMBER,
            FieldType.DECIMAL,
            FieldType.SELECT,
        }
    ):
        return fallback
    value = record.data.get(str(field.id))
    if value is None or not str(value).strip():
        return fallback
    title = FieldDisplayResolver(db, module.id, (field,)).label(field, value)
    return fallback if title == UNAVAILABLE_OPTION or not title.strip() else title

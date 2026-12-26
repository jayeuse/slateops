"""One typed SQL compiler for interactive records and CSV snapshots."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from typing import cast as type_cast
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Numeric,
    String,
    and_,
    case,
    cast,
    func,
    literal,
    literal_column,
    or_,
    select,
    true,
    type_coerce,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Row
from sqlalchemy.orm import Session
from sqlalchemy.sql import Select
from sqlalchemy.sql.elements import ColumnElement

from app.common.listing.schemas import PaginationMetadata, StandardListResponse
from app.core.base_model import utc_now
from app.systems.access.policy.checks import module_hidden, module_level
from app.systems.access.users.models import User
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.designs.date_values import parse_datetime
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import validate_field_value
from app.systems.sandbox.guards.service import record_warnings_for_query_rows
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.display import (
    FieldDisplayResolver,
    displayed_record,
    select_options_for,
)
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.query_filters import (
    between_predicate,
    parse_between_bounds,
    relative_date_predicate,
    resolve_user_tokens,
    text_match_predicate,
)
from app.systems.sandbox.records.query_schemas import (
    SEARCHABLE_FIELD_TYPES,
    TEXT_LIKE_FIELD_TYPES,
    FieldReference,
    QueryDefinition,
    QueryFilter,
    RecordQuery,
)
from app.systems.sandbox.records.schemas import RecordResponse


@dataclass(frozen=True, slots=True)
class RecordProjection:
    id: UUID
    module_id: UUID
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    is_deleted: bool
    performed_by: UUID | None
    data: dict[str, Any]
    calculated: dict[str, Any]


def invalid_view(message: str = "A referenced field has changed; repair the view") -> HTTPException:
    return HTTPException(409, detail={"code": "view_invalid", "message": message})


def validate_definition(
    db: Session,
    module_id: UUID,
    definition: QueryDefinition,
    extra_references: Sequence[FieldReference] = (),
    *,
    reader: User,
) -> dict[UUID, Field]:
    """Validate a record query for one module that ``reader`` can read.

    Every record read path compiles through this check, so a module the reader
    cannot read is hidden from all of them.
    """

    if module_level(db, reader, module_id) is None:
        raise module_hidden()
    return validate_fields(db, module_id, definition, extra_references, reader=reader)


def validate_fields(
    db: Session,
    module_id: UUID,
    definition: QueryDefinition,
    extra_references: Sequence[FieldReference] = (),
    *,
    reader: User | None = None,
) -> dict[UUID, Field]:
    """Validate the field references of a record query, without an access check.

    Only a caller that acts as the workspace, such as a scheduled Report run, uses
    this directly. Every user read goes through :func:`validate_definition`.
    """

    if db.get(Module, module_id) is None:
        raise invalid_view("The module no longer exists")
    fields = {
        field.id: field for field in db.scalars(select(Field).where(Field.module_id == module_id))
    }
    for reference in [
        *definition.columns,
        *definition.filters,
        *definition.sort,
        *definition.search_fields,
    ]:
        field = fields.get(reference.field_id)
        # A calculated reference names the field's result type, never ``calculated``.
        if field is None or effective_type(field) != reference.expected_type:
            raise invalid_view()
    for reference in extra_references:
        field = fields.get(reference.field_id)
        if field is None or field.is_deleted or effective_type(field) != reference.expected_type:
            raise invalid_view()
    for reference in definition.search_fields:
        field = fields[reference.field_id]
        if field.is_deleted or effective_type(field) not in SEARCHABLE_FIELD_TYPES:
            raise invalid_view("Search fields must be active text or select fields")
    for predicate in definition.filters:
        comparison_value(fields[predicate.field_id], predicate, db=db, reader=reader)
    return fields


def comparison_value(
    field: Field,
    predicate: QueryFilter,
    *,
    db: Session | None = None,
    reader: User | None = None,
) -> Any:
    kind = effective_type(field)
    if predicate.operator in {"empty", "not_empty", "blank", "not_blank"}:
        return None
    if predicate.operator == "relative_date":
        return predicate.value
    if predicate.operator == "between":
        return parse_between_bounds(field, kind, predicate.value)
    if predicate.operator in {"contains", "prefix", "suffix"} and kind in (*TEXT_LIKE_FIELD_TYPES,):
        if not isinstance(predicate.value, str):
            raise HTTPException(422, detail="Filter value does not match the field type")
        return predicate.value
    # Filtering historical values must not enforce current input length/range/required rules.
    # A calculated field validates as its result type; its config holds no input rules,
    # and a looked-up select reads the options of its source.
    validator = Field(
        id=field.id,
        type=kind,
        required=False,
        config={"options": select_options_for(db, field)} if kind == FieldType.SELECT else {},
    )
    values = predicate.value if isinstance(predicate.value, list) else [predicate.value]
    if kind == FieldType.USER and predicate.operator in {"eq", "neq", "in"}:
        values = resolve_user_tokens(values, reader)
    try:
        normalized = [validate_field_value(validator, value) for value in values]
    except ValueError as error:
        if kind == FieldType.SELECT:
            raise invalid_view("A referenced select option is no longer valid") from error
        raise HTTPException(422, detail="Filter value does not match the field type") from error
    if kind in {FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER}:
        normalized = [Decimal(str(value)) for value in normalized]
    elif kind == FieldType.DATE:
        normalized = [date.fromisoformat(value) for value in normalized]
    elif kind == FieldType.DATETIME:
        normalized = [parse_datetime(value) for value in normalized]
    return normalized if isinstance(predicate.value, list) else normalized[0]


def field_expression(field: Field) -> ColumnElement[Any]:
    kind = effective_type(field)
    if field.type == FieldType.CALCULATED:
        # A stored value (D6) is read from the value table, never from ``records.data``.
        # ``#>> '{}'`` unquotes the whole JSONB value, as an indexed ``.astext`` would.
        value = (
            select(CalculatedValue.__table__.c.value.op("#>>")(literal_column("'{}'::text[]")))
            .where(
                CalculatedValue.org_id == Record.org_id,
                CalculatedValue.record_id == Record.id,
                CalculatedValue.field_id == field.id,
            )
            .correlate(Record)
            .scalar_subquery()
        )
    else:
        value = Record.data[str(field.id)].astext
    if kind in {FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER}:
        return cast(value, Numeric())
    if kind == FieldType.DATE:
        return cast(value, Date())
    if kind == FieldType.DATETIME:
        has_explicit_timezone = value.op("~")(r"(Z|[+-][0-9]{2}:[0-9]{2})$")
        return type_cast(
            ColumnElement[Any],
            case(
                (has_explicit_timezone, cast(value, DateTime(timezone=True))),
                else_=func.timezone("UTC", cast(value, DateTime(timezone=False))),
            ),
        )
    if kind == FieldType.BOOLEAN:
        return cast(value, Boolean())
    return type_cast(ColumnElement[Any], value)


def literal_pattern(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def compile_query(
    module_id: UUID,
    definition: QueryDefinition,
    fields: dict[UUID, Field],
    *,
    db: Session | None = None,
    reader: User | None = None,
    now: datetime | None = None,
) -> Select[Record]:
    statement = select(Record).where(Record.module_id == module_id)
    if definition.deleted != "include":
        statement = statement.where(Record.is_deleted.is_(definition.deleted == "only"))
    if definition.search:
        pattern = f"%{literal_pattern(definition.search)}%"
        search_conditions = [cast(Record.id, String).ilike(pattern, escape="\\")]
        for reference in definition.search_fields:
            field = fields[reference.field_id]
            expression = field_expression(field)
            if effective_type(field) == FieldType.SELECT:
                matching_ids = [
                    option["id"]
                    for option in select_options_for(db, field)
                    if definition.search.casefold() in option["label"].casefold()
                ]
                search_conditions.append(expression.in_(matching_ids))
            else:
                search_conditions.append(expression.ilike(pattern, escape="\\"))
        statement = statement.where(or_(*search_conditions))
    filter_conditions = []
    reference_now = now
    for predicate in definition.filters:
        field = fields[predicate.field_id]
        expression = field_expression(field)
        value = comparison_value(field, predicate, db=db, reader=reader)
        condition: ColumnElement[bool]
        match predicate.operator:
            case "empty":
                condition = expression.is_(None)
            case "not_empty":
                condition = expression.is_not(None)
            case "blank":
                condition = (
                    or_(expression.is_(None), func.btrim(expression) == "")
                    if effective_type(field) in SEARCHABLE_FIELD_TYPES
                    else expression.is_(None)
                )
            case "not_blank":
                condition = (
                    and_(expression.is_not(None), func.btrim(expression) != "")
                    if effective_type(field) in SEARCHABLE_FIELD_TYPES
                    else expression.is_not(None)
                )
            case "contains" | "prefix" | "suffix":
                condition = text_match_predicate(db, field, expression, predicate.operator, value)
            case "relative_date":
                if reference_now is None:
                    reference_now = utc_now()
                condition = relative_date_predicate(db, field, expression, value, reference_now)
            case "between":
                condition = between_predicate(db, field, expression, value)
            case "in":
                condition = expression.in_(value)
            case "eq":
                condition = expression == value
            case "neq":
                condition = expression != value
            case "lt":
                condition = expression < value
            case "lte":
                condition = expression <= value
            case "gt":
                condition = expression > value
            case "gte":
                condition = expression >= value
        filter_conditions.append(condition)
    if filter_conditions:
        statement = statement.where(
            and_(*filter_conditions) if definition.logic == "and" else or_(*filter_conditions)
        )
    return statement.order_by(*query_ordering(definition, fields))


def query_ordering(
    definition: QueryDefinition, fields: dict[UUID, Field]
) -> list[ColumnElement[Any]]:
    ordering: list[ColumnElement[Any]] = []
    for sort in definition.sort:
        expression = field_expression(fields[sort.field_id])
        ordering.append(
            (expression.desc() if sort.direction == "desc" else expression.asc()).nulls_last()
        )
    if not ordering:
        ordering.append(Record.created_at.asc().nulls_last())
    return [*ordering, Record.id.asc()]


def _record_data_projection(field_ids: Sequence[UUID]) -> ColumnElement[Any]:
    keys = tuple(dict.fromkeys(str(field_id) for field_id in field_ids))
    if not keys:
        return literal({}, type_=JSONB)

    entries = func.jsonb_each(Record.data).table_valued("key", "value").alias("record_data_keys")
    selected_data = (
        select(func.jsonb_object_agg(entries.c.key, entries.c.value))
        .select_from(entries)
        .where(entries.c.key.in_(keys))
        .correlate(Record)
        .scalar_subquery()
    )
    return type_coerce(
        func.coalesce(selected_data, literal({}, type_=JSONB)),
        JSONB,
    )


def _calculated_projection(field_ids: Sequence[UUID]) -> ColumnElement[Any]:
    """The requested calculated values of one record, from the value table (spec 7).

    The requested ids are not split by type here: a stored field has no value row, so
    only the requested calculated ids contribute a key.
    """

    ids = tuple(dict.fromkeys(field_ids))
    if not ids:
        return literal({}, type_=JSONB)

    selected_calculated = (
        select(func.jsonb_object_agg(cast(CalculatedValue.field_id, String), CalculatedValue.value))
        .where(
            CalculatedValue.org_id == Record.org_id,
            CalculatedValue.record_id == Record.id,
            CalculatedValue.field_id.in_(ids),
        )
        .correlate(Record)
        .scalar_subquery()
    )
    return type_coerce(
        func.coalesce(selected_calculated, literal({}, type_=JSONB)),
        JSONB,
    )


def projected_record_query(
    statement: Select[Record],
    definition: QueryDefinition,
    *,
    extra_field_ids: Sequence[UUID] = (),
) -> Select[*tuple[Any, ...]]:
    """Select Record metadata and only the definition's top-level JSON keys."""

    field_ids = [reference.field_id for reference in definition.columns]
    field_ids.extend(extra_field_ids)
    return statement.with_only_columns(
        Record.id.label("id"),
        Record.module_id.label("module_id"),
        Record.created_at.label("created_at"),
        Record.updated_at.label("updated_at"),
        Record.deleted_at.label("deleted_at"),
        Record.is_deleted.label("is_deleted"),
        Record.performed_by.label("performed_by"),
        _record_data_projection(field_ids).label("data"),
        _calculated_projection(field_ids).label("calculated"),
        maintain_column_froms=True,
    )


def projected_record(row: Row[*tuple[Any, ...]]) -> RecordProjection:
    return RecordProjection(
        id=row.id,
        module_id=row.module_id,
        created_at=row.created_at,
        updated_at=row.updated_at,
        deleted_at=row.deleted_at,
        is_deleted=row.is_deleted,
        performed_by=row.performed_by,
        data=row.data,
        calculated=row.calculated,
    )


def projected_value(row: RecordProjection | Record, field: Field) -> Any:
    """Read one field's value from a projection or a Record (spec 7).

    Export and Report capture read this helper, never ``row.data`` directly, so a
    calculated column shows its stored value. A Record carries none of those values.
    """

    if field.type == FieldType.CALCULATED:
        values: dict[str, Any] | None = getattr(row, "calculated", None)
        return (values or {}).get(str(field.id))
    return row.data.get(str(field.id))


def projected_record_response(
    row: Row[*tuple[Any, ...]],
    resolver: FieldDisplayResolver,
    *,
    guard_warnings: Sequence[dict[str, Any]] | None = None,
) -> RecordResponse:
    return displayed_record(projected_record(row), resolver, guard_warnings=guard_warnings)


def _filtered_page(
    db: Session, payload: RecordQuery, fields: dict[UUID, Field], *, reader: User
) -> tuple[int, list[Row[*tuple[Any, ...]]]]:
    # Reuse all matching IDs, not JSON values, for the exact total and page.
    matching = (
        compile_query(payload.module_id, payload.definition, fields, db=db, reader=reader)
        .with_only_columns(Record.id)
        .order_by(None)
        .cte("matching_record_ids")
        .prefix_with("MATERIALIZED", dialect="postgresql")
    )
    total = select(func.count().label("total")).select_from(matching).subquery("matching_total")
    paging_definition = payload.definition.model_copy(update={"filters": [], "search": None})
    statement = compile_query(
        payload.module_id, paging_definition, fields, db=db, reader=reader
    ).join(matching, Record.id == matching.c.id)
    page = (
        projected_record_query(statement, payload.definition)
        .add_columns(
            func.row_number()
            .over(order_by=query_ordering(payload.definition, fields))
            .label("position")
        )
        .limit(payload.limit)
        .offset(payload.offset)
        .subquery("record_page")
    )
    # The outer join retains the total even when the requested page is empty.
    rows = db.execute(
        select(total.c.total, *page.c)
        .select_from(total.outerjoin(page, true()))
        .order_by(page.c.position)
    ).all()
    return int(rows[0].total), [row for row in rows if row.id is not None]


def query_records(
    db: Session, payload: RecordQuery, *, reader: User
) -> StandardListResponse[RecordResponse]:
    fields = validate_definition(db, payload.module_id, payload.definition, reader=reader)
    if payload.definition.filters or payload.definition.search:
        total, rows = _filtered_page(db, payload, fields, reader=reader)
    else:
        statement = compile_query(
            payload.module_id, payload.definition, fields, db=db, reader=reader
        )
        total = (
            db.scalar(select(func.count()).select_from(statement.order_by(None).subquery())) or 0
        )
        projected_statement = projected_record_query(statement, payload.definition)
        rows = list(db.execute(projected_statement.limit(payload.limit).offset(payload.offset)))
    resolver = FieldDisplayResolver(db, payload.module_id, fields.values())
    warn_map = record_warnings_for_query_rows(db, payload.module_id, rows, fields)
    return StandardListResponse(
        items=[
            projected_record_response(row, resolver, guard_warnings=warn_map.get(row.id, []))
            for row in rows
        ],
        pagination=PaginationMetadata(
            limit=payload.limit,
            offset=payload.offset,
            count=len(rows),
            total=total,
            has_more=payload.offset + len(rows) < total,
        ),
    )

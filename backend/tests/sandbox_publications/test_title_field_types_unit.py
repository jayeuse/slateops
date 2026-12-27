"""Eight field types can be the title of a record; a formula, a date and a person cannot."""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import Mock
from uuid import UUID

import pytest
from sqlalchemy.orm import Session

from app.systems.sandbox.fields.models import TITLE_FIELD_TYPES, Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.executor import (
    PublicationError,
    _apply_title_fields,
    _field_key,
)
from app.systems.sandbox.records.display import record_title
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000d1001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000d1002")
FIELD_ID = UUID("018f0000-0000-7000-8000-0000000d1003")
RECORD_ID = UUID("018f0000-0000-7000-8000-0000000d1004")
OPTION_ID = "018f0000-0000-7000-8000-0000000d1005"

TITLES: dict[str, tuple[Any, str]] = {
    "text": ("Invoice", "Invoice"),
    "long_text": ("Long invoice", "Long invoice"),
    "email": ("ana@example.test", "ana@example.test"),
    "url": ("https://example.test", "https://example.test"),
    "int": (7, "7"),
    "number": (1.5, "1.5"),
    "decimal": ("2.50", "2.50"),
    "select": (OPTION_ID, "Open"),
}


def _field(kind: str) -> Field:
    options = [{"id": OPTION_ID, "label": "Open", "color": "gray"}]
    return Field(
        id=FIELD_ID,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name="Title",
        type=FieldType(kind),
        position=0,
        required=False,
        is_deleted=False,
        config={"options": options} if kind == "select" else {},
    )


def _module(title_field_id: UUID | None) -> Module:
    return Module(
        id=MODULE_ID,
        org_id=ORG_ID,
        module_name="Invoices",
        title_field_id=title_field_id,
        is_deleted=False,
    )


def test_the_list_holds_exactly_the_eight_title_types() -> None:
    assert sorted(TITLE_FIELD_TYPES) == sorted(TITLES)


@pytest.mark.parametrize("kind", [kind.value for kind in FieldType])
def test_a_publish_takes_only_a_title_type(kind: str) -> None:
    module = _module(None)
    design = SimpleNamespace(modules=[SimpleNamespace(id="invoices", title_field_id="title")])

    def publish() -> None:
        _apply_title_fields(
            SimpleNamespace(design=design),
            {"invoices": module},
            {_field_key("invoices", "title"): _field(kind)},
            RECORD_ID,
        )

    if kind in TITLES:
        publish()
        assert module.title_field_id == FIELD_ID
    else:
        with pytest.raises(PublicationError, match="Choose an active title field"):
            publish()
        assert module.title_field_id is None


@pytest.mark.parametrize("kind", [kind.value for kind in FieldType])
def test_a_record_shows_only_a_title_type(kind: str) -> None:
    value, title = TITLES.get(kind, ("2026-12-06", "Record 018f0000"))
    db = Mock()
    db.get.return_value = _field(kind)
    record = Record(id=RECORD_ID, module_id=MODULE_ID, data={str(FIELD_ID): value})

    assert record_title(cast(Session, db), record, _module(FIELD_ID)) == title

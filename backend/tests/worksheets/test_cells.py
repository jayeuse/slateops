"""Cell value conversion rules without PostgreSQL (K1, O4, X11, F6)."""

from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import TypeAdapter

from app.systems.openview.worksheets.cells import (
    LinkValue,
    UnlinkedValue,
    check_row_size,
    convert_cell,
    row_bytes,
)
from app.systems.openview.worksheets.structure import Column

NUMBER = "c1"
INTEGER = "c2"
DECIMAL = "c3"
TEXT = "c4"
LONG_TEXT = "c5"
EMAIL = "c6"
URL = "c7"
DATE = "c8"
DATETIME = "c9"
BOOLEAN = "c10"
SELECT = "c11"
LINK = "c12"
USER = "c13"

_COLUMN = TypeAdapter(Column)
_COLUMNS = TypeAdapter(list[Column]).validate_python(
    [
        {"key": NUMBER, "name": "Amount", "type": "number"},
        {"key": INTEGER, "name": "Count", "type": "int"},
        {
            "key": DECIMAL,
            "name": "Mark",
            "type": "decimal",
            "decimal": {"places": 2, "currency": False},
        },
        {"key": TEXT, "name": "Notes", "type": "text"},
        {"key": LONG_TEXT, "name": "Details", "type": "long_text"},
        {"key": EMAIL, "name": "Email address", "type": "email"},
        {"key": URL, "name": "Website", "type": "url"},
        {"key": DATE, "name": "Due date", "type": "date"},
        {"key": DATETIME, "name": "When", "type": "datetime"},
        {"key": BOOLEAN, "name": "Flag", "type": "boolean"},
        {
            "key": SELECT,
            "name": "Grade",
            "type": "select",
            "select": {"options": [{"id": "o1", "label": "Pass"}, {"id": "o2", "label": "Fail"}]},
        },
        {
            "key": LINK,
            "name": "Student",
            "type": "link",
            "link": {"moduleId": str(uuid4())},
        },
        {"key": USER, "name": "Owner", "type": "user"},
    ]
)
_COLUMN_BY_KEY = {column.key: column for column in _COLUMNS}
_READ_ONLY_COLUMNS = [
    _COLUMN.validate_python(
        {
            "key": "c20",
            "name": "Student no.",
            "type": "lookup",
            "lookup": {"linkKey": LINK, "fieldId": str(uuid4())},
        }
    ),
    _COLUMN.validate_python(
        {
            "key": "c21",
            "name": "Total",
            "type": "computed",
            "computed": {"expression": "{c1} + 1"},
        }
    ),
    _COLUMN.validate_python(
        {
            "key": "c22",
            "name": "From another sheet",
            "type": "sheet_lookup",
            "sheet_lookup": {
                "sourceWorksheetId": str(uuid4()),
                "sourceColumnKey": "c1",
                "linkKey": LINK,
                "sourceLinkKey": INTEGER,
            },
        }
    ),
]


def _convert(key: str, value: object, locale: str = "en-US") -> object:
    return convert_cell(None, None, key, _COLUMN_BY_KEY[key], value, locale)


def _refusal(key: str, value: object, locale: str = "en-US") -> dict[str, object]:
    with pytest.raises(HTTPException) as refused:
        _convert(key, value, locale)
    assert refused.value.status_code == 422
    detail = refused.value.detail
    assert isinstance(detail, dict)
    return detail


def _column_refusal(column: Column, value: object) -> dict[str, object]:
    with pytest.raises(HTTPException) as refused:
        convert_cell(None, None, column.key, column, value, "en-US")
    assert refused.value.status_code == 422
    detail = refused.value.detail
    assert isinstance(detail, dict)
    return detail


@pytest.mark.parametrize(
    ("locale", "text", "stored"),
    [
        ("en-US", "1.5", 1.5),
        ("en-US", "1234.5", 1234.5),
        ("en-US", "1,5", None),
        ("en-US", "1.234,5", None),
        ("de-DE", "1,5", 1.5),
        ("de-DE", "1.234,5", 1234.5),
        ("de-DE", "1.5", None),
        ("de-DE", "1234.5", None),
        *((locale, text, None) for locale in ("en-US", "de-DE")
          for text in ("NaN", "Infinity", "1e5000")),
    ],
)
def test_a_number_typed_as_text_follows_the_locale_strictly_and_stays_finite(
    locale: str, text: str, stored: float | None,
) -> None:
    if stored is None:
        assert _refusal(NUMBER, text, locale) == {
            "code": "cell_invalid",
            "message": "Enter a number",
            "key": NUMBER,
        }
    else:
        result = _convert(NUMBER, text, locale)
        assert result == stored and type(result) is type(stored)


@pytest.mark.parametrize(
    ("key", "value", "stored", "message"),
    [
        (INTEGER, 9007199254740991, 9007199254740991, None),
        (NUMBER, 9007199254740991, 9007199254740991, None),
        (NUMBER, -9007199254740991, -9007199254740991, None),
        (INTEGER, 9007199254740992, None, "The number is too large"),
        (NUMBER, 9007199254740992, None, "The number is too large"),
        (NUMBER, -9007199254740992, None, "The number is too large"),
        (NUMBER, 10**40, None, "Enter a number"),
        (DECIMAL, "1e37", "1" + "0" * 37, None),
        (DECIMAL, "1e38", None, "Enter a number"),
        (DECIMAL, "1e5000", None, "Enter a number"),
        (NUMBER, 1.23456789012345, 1.23456789012345, None),
        (NUMBER, 1.234567890123456, None, "Use at most 15 significant digits"),
    ],
    ids=[
        "largest-safe-integer",
        "whole-number-at-browser-precision",
        "lowest-safe-integer",
        "integer-past-browser-precision",
        "whole-number-past-browser-precision",
        "negative-integer-past-browser-precision",
        "huge-number",
        "largest-decimal-exponent",
        "decimal-past-largest-exponent",
        "huge-decimal",
        "fifteen-significant-digits",
        "sixteen-significant-digits",
    ],
)
def test_numbers_stay_within_what_a_browser_reads_exactly(
    key: str, value: object, stored: object, message: str | None,
) -> None:
    if message is None:
        result = _convert(key, value)
        assert result == stored and type(result) is type(stored)
    else:
        assert _refusal(key, value) == {
            "code": "cell_invalid",
            "message": message,
            "key": key,
        }


def test_a_number_too_small_to_keep_is_refused() -> None:
    assert _refusal(NUMBER, "1e-400") == {
        "code": "cell_invalid",
        "message": "Enter a number",
        "key": NUMBER,
    }
    assert _refusal(NUMBER, "1e-38") == {
        "code": "cell_invalid",
        "message": "Enter a number",
        "key": NUMBER,
    }
    smallest = _convert(NUMBER, "1e-37")
    assert smallest == 1e-37 and type(smallest) is float


def test_a_number_cell_refuses_booleans_and_non_numeric_values() -> None:
    for value in (True, False, [], "   ", "12.5.6"):
        assert _refusal(NUMBER, value) == {
            "code": "cell_invalid",
            "message": "Enter a number",
            "key": NUMBER,
        }
    assert _convert(NUMBER, 0) == 0
    assert _convert(NUMBER, "0") == 0


def test_int_cells_refuse_a_fraction_and_store_whole_numbers() -> None:
    assert _convert(INTEGER, "2") == 2
    assert _convert(INTEGER, 2.0) == 2
    assert _refusal(INTEGER, 1.5) == {
        "code": "cell_invalid",
        "message": "Enter a whole number",
        "key": INTEGER,
    }


def test_decimal_cells_store_a_canonical_decimal_string() -> None:
    assert _convert(DECIMAL, "12,5", "de-DE") == "12.5"
    assert _convert(DECIMAL, 1.5) == "1.5"
    assert _refusal(DECIMAL, "1e-37") == {
        "code": "cell_invalid",
        "message": "Not a valid Mark value",
        "key": DECIMAL,
    }


def test_read_only_columns_refuse_edits() -> None:
    for column in _READ_ONLY_COLUMNS:
        assert _column_refusal(column, "x") == {
            "code": "column_read_only",
            "message": f"{column.name} cannot be edited",
            "key": column.key,
        }


def test_none_stays_none_for_every_column_kind() -> None:
    assert _convert(NUMBER, None) is None
    assert _convert(TEXT, None) is None
    assert _convert(LINK, None) is None


def test_link_cells_convert_record_ids_and_unlinked_text() -> None:
    record_id = uuid4()
    linked = _convert(LINK, {"record_id": str(record_id)})
    assert isinstance(linked, LinkValue) and linked.record_id == record_id
    unlinked = _convert(LINK, {"unlinked": "Alice"})
    assert isinstance(unlinked, UnlinkedValue) and unlinked.text == "Alice"


def test_link_cells_refuse_other_shapes_and_invalid_ids() -> None:
    assert _refusal(LINK, {"record_id": "not-a-record"}) == {
        "code": "link_target_invalid",
        "message": "Choose a record",
        "key": LINK,
    }
    for value in (
        "Alice",
        {},
        {"record_id": str(uuid4()), "extra": 1},
        {"unlinked": "Alice", "extra": 1},
    ):
        assert _refusal(LINK, value) == {
            "code": "cell_invalid",
            "message": "Choose a record",
            "key": LINK,
        }


def test_unlinked_values_use_the_text_rule() -> None:
    assert _refusal(LINK, {"unlinked": None}) == {
        "code": "cell_invalid",
        "message": "Enter text",
        "key": LINK,
    }
    assert _refusal(LINK, {"unlinked": "x" * 4001}) == {
        "code": "worksheet_limit",
        "message": "A text cell holds at most 4,000 characters",
        "limit": "cell",
        "maximum": 4000,
    }


@pytest.mark.parametrize(
    ("key", "value"),
    [
        (TEXT, "hello"),
        (LONG_TEXT, "first\nsecond"),
        (EMAIL, "name@example.test"),
        (URL, "https://example.test/path"),
    ],
)
def test_text_cells_keep_their_text_when_it_passes_the_field_rule(
    key: str, value: str,
) -> None:
    result = _convert(key, value)
    assert result == value and type(result) is str


@pytest.mark.parametrize("key", [TEXT, LONG_TEXT, EMAIL, URL])
def test_text_cells_refuse_non_string_values(key: str) -> None:
    assert _refusal(key, 5) == {
        "code": "cell_invalid",
        "message": "Enter text",
        "key": key,
    }


def test_a_text_cell_is_limited_to_four_thousand_characters() -> None:
    longest = "x" * 4000
    assert _convert(TEXT, longest) == longest
    assert _refusal(TEXT, "x" * 4001) == {
        "code": "worksheet_limit",
        "message": "A text cell holds at most 4,000 characters",
        "limit": "cell",
        "maximum": 4000,
    }


@pytest.mark.parametrize(
    ("key", "value", "message"),
    [
        (EMAIL, "not an email", "Not a valid Email address value"),
        (URL, "ftp://example.test", "Not a valid Website value"),
    ],
)
def test_text_cells_refuse_values_that_fail_the_field_rule(
    key: str, value: str, message: str,
) -> None:
    assert _refusal(key, value) == {
        "code": "cell_invalid",
        "message": message,
        "key": key,
    }


def test_date_datetime_and_boolean_values_follow_the_field_rule() -> None:
    assert _convert(DATE, "2026-09-09") == "2026-09-09"
    assert _convert(DATETIME, "2026-09-09T12:00:00+08:00") == "2026-09-09T12:00:00+08:00"
    assert _convert(BOOLEAN, True) is True
    assert _refusal(DATE, "2026-02-30") == {
        "code": "cell_invalid",
        "message": "Not a valid Due date value",
        "key": DATE,
    }
    assert _refusal(DATETIME, {"not": "a timestamp"}) == {
        "code": "cell_invalid",
        "message": "Not a valid When value",
        "key": DATETIME,
    }
    assert _refusal(BOOLEAN, 1) == {
        "code": "cell_invalid",
        "message": "Not a valid Flag value",
        "key": BOOLEAN,
    }


def test_boolean_text_is_read_case_insensitively_and_refused_otherwise() -> None:
    assert _convert(BOOLEAN, " true ") is True
    assert _convert(BOOLEAN, "FaLsE") is False
    assert _refusal(BOOLEAN, "yes") == {
        "code": "cell_invalid",
        "message": "Not a valid Flag value",
        "key": BOOLEAN,
    }


def test_select_cells_accept_option_id_or_label_and_refuse_others() -> None:
    assert _convert(SELECT, "Pass") == "o1"
    assert _convert(SELECT, "o1") == "o1"
    assert _convert(SELECT, "Fail") == "o2"
    assert _refusal(SELECT, "Maybe") == {
        "code": "cell_invalid",
        "message": "Choose one of the Grade options",
        "key": SELECT,
    }


def test_a_user_cell_refuses_a_value_that_is_not_a_uuid() -> None:
    assert _refusal(USER, "stranger") == {
        "code": "cell_invalid",
        "message": "Choose a person",
        "key": USER,
    }


def test_a_user_cell_requires_visibility_and_returns_the_canonical_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.systems.openview.worksheets import cells as cells_module

    person_id = uuid4()
    db, actor = object(), object()
    calls: list[tuple[object, object, list[object]]] = []

    def visible(seen_db: object, seen_actor: object, candidates: object) -> set[object]:
        calls.append((seen_db, seen_actor, list(candidates)))
        return {person_id}

    monkeypatch.setattr(cells_module, "visible_person_ids", visible)
    result = convert_cell(
        db, actor, USER, _COLUMN_BY_KEY[USER], str(person_id).upper(), "en-US"
    )
    assert result == str(person_id)
    assert calls == [(db, actor, [person_id])]

    monkeypatch.setattr(cells_module, "visible_person_ids", lambda *_args: set())
    with pytest.raises(HTTPException) as refused:
        convert_cell(db, actor, USER, _COLUMN_BY_KEY[USER], str(person_id), "en-US")
    assert refused.value.status_code == 422
    assert refused.value.detail == {
        "code": "cell_invalid",
        "message": "Choose a person",
        "key": USER,
    }


def test_row_bytes_measure_compact_utf8_json() -> None:
    assert row_bytes({"c3": "x"}) == 10
    assert row_bytes({"c3": "é"}) == 11


def test_check_row_size_accepts_32_kib_and_refuses_one_byte_more() -> None:
    exact = {"c3": "x" * (32768 - 9)}
    assert row_bytes(exact) == 32768
    assert check_row_size(exact) == 32768
    too_big = {"c3": "x" * (32768 - 8)}
    assert row_bytes(too_big) == 32769
    with pytest.raises(HTTPException) as refused:
        check_row_size(too_big)
    assert refused.value.status_code == 422
    assert refused.value.detail == {
        "code": "worksheet_limit",
        "message": "A row holds at most 32 KiB of data",
        "limit": "row_size",
        "maximum": 32768,
    }

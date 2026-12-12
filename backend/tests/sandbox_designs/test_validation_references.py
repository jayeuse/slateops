"""Exact issues for Sandbox relationship and title references.

The Sandbox screen shows each issue as "Review: <message>", removes repeats by code, target and
message, and opens the target named by the issue (`page.tsx`, `issue-destination.ts`). Each row
therefore asserts the full (code, message, target) triple. The sample document is valid, so a row
lists every issue that its one defect causes.
"""

from collections.abc import Callable
from copy import deepcopy
from typing import Any

import pytest

from app.systems.sandbox.designs.validation import validate_document
from tests.sandbox_designs.fixtures import sample_document

Payload = dict[str, Any]
Change = Callable[[Payload], None]

REQUESTS = "sample-requests"
EQUIPMENT = "sample-equipment"
CUSTOMERS = "sample-customers"
TITLE = "sample-field-requests-title"


def _closed(module_index: int, field_index: int | None = None) -> Change:
    def change(payload: Payload) -> None:
        module = payload["design"]["modules"][module_index]
        if field_index is None:
            module["closed"] = True
        else:
            module["fields"][field_index]["closed"] = True

    return change


def _both(*changes: Change) -> Change:
    def change(payload: Payload) -> None:
        for item in changes:
            item(payload)

    return change


def _orphan_relationship(payload: Payload) -> None:
    payload["design"]["relationships"].append(
        {
            "id": "orphan",
            "name": "Orphan",
            "sourceModuleId": "missing-source",
            "targetModuleId": "missing-target",
            "cardinality": "many-to-many",
            "fieldMappings": [{"sourceFieldId": "a", "targetFieldId": "b"}] * 2,
        }
    )


def _mappings_with_one_closed_field(payload: Payload) -> None:
    payload["design"]["modules"][1]["fields"][3]["closed"] = True
    payload["design"]["relationships"][0]["fieldMappings"] = [
        {
            "sourceFieldId": "sample-field-requests-request-number",
            "targetFieldId": "sample-field-equipment-asset-tag",
        },
        {"sourceFieldId": TITLE, "targetFieldId": "sample-field-equipment-name"},
        {
            "sourceFieldId": "sample-field-requests-priority",
            "targetFieldId": "sample-field-equipment-location",
        },
    ]


def _title(
    field_type: str | None, config: Payload | None = None, *, closed: bool = False
) -> Change:
    def change(payload: Payload) -> None:
        module = payload["design"]["modules"][2]
        if field_type is None:
            module["titleFieldId"] = "missing-field"
            return
        module["fields"].append(
            {
                "id": "title-candidate",
                "name": "Title candidate",
                "type": field_type,
                "required": False,
                "closed": closed,
                "config": config,
            }
        )
        module["titleFieldId"] = "title-candidate"

    return change


_TITLE_INVALID = (
    "module.title_field_invalid",
    "Choose an active title field in this module",
    CUSTOMERS,
)


@pytest.mark.parametrize(
    ("change", "expected"),
    (
        pytest.param(
            _orphan_relationship,
            [
                (
                    "relationship.mapping_duplicate",
                    "Duplicate relationship field mapping",
                    "orphan",
                ),
                (
                    "relationship.source_field_missing",
                    "Relationship mapping source field does not exist on its source module",
                    "orphan",
                ),
                (
                    "relationship.source_field_missing",
                    "Relationship mapping source field does not exist on its source module",
                    "orphan",
                ),
                (
                    "relationship.source_module_missing",
                    "Relationship source module does not exist",
                    "orphan",
                ),
                (
                    "relationship.target_field_missing",
                    "Relationship mapping target field does not exist on its target module",
                    "orphan",
                ),
                (
                    "relationship.target_field_missing",
                    "Relationship mapping target field does not exist on its target module",
                    "orphan",
                ),
                (
                    "relationship.target_module_missing",
                    "Relationship target module does not exist",
                    "orphan",
                ),
            ],
            id="relationship-missing-modules-with-repeated-mapping",
        ),
        pytest.param(
            # Two distinct compatible mappings are not duplicates; the third uses a closed field.
            _mappings_with_one_closed_field,
            [
                (
                    "relationship.mapping_field_closed",
                    "Relationship mappings cannot use closed fields",
                    "sample-uses",
                )
            ],
            id="relationship-mapping-closed-field",
        ),
        pytest.param(_title(None), [_TITLE_INVALID], id="title-missing-field"),
        pytest.param(
            _title("Date", {"kind": "date", "defaultValue": None}),
            [_TITLE_INVALID],
            id="title-date-field",
        ),
        pytest.param(
            _title("Text", {"kind": "text", "defaultValue": ""}, closed=True),
            [_TITLE_INVALID],
            id="title-closed-field-in-open-module",
        ),
        pytest.param(
            # The Sandbox page refuses a closed title field even in a closed module.
            _both(_closed(2), _title("Text", {"kind": "text", "defaultValue": ""}, closed=True)),
            [_TITLE_INVALID],
            id="title-closed-field-in-closed-module",
        ),
    ),
)
def test_validation_reports_each_reference_defect_with_its_exact_issue(
    change: Change, expected: list[tuple[str, str, str]]
) -> None:
    payload = deepcopy(sample_document().model_dump(by_alias=True, mode="json"))
    change(payload)

    issues = validate_document(payload)

    assert sorted((issue.code, issue.message, issue.target_id) for issue in issues) == expected


@pytest.mark.parametrize(
    "change",
    (
        pytest.param(_title("Text", {"kind": "text", "defaultValue": ""}), id="title-text"),
        pytest.param(
            _title("Long text", {"kind": "long-text", "defaultValue": ""}), id="title-long-text"
        ),
        pytest.param(_title("Email", {"kind": "email", "defaultValue": ""}), id="title-email"),
        pytest.param(_title("URL", {"kind": "url", "defaultValue": ""}), id="title-url"),
        pytest.param(
            _title("Integer", {"kind": "integer", "defaultValue": None}), id="title-integer"
        ),
        pytest.param(_title("Number", {"kind": "number", "defaultValue": None}), id="title-number"),
        pytest.param(
            _title(
                "Select",
                {
                    "kind": "select",
                    "defaultValue": None,
                    "options": [{"id": "6f1c5a43-4f7e-4f6b-9a8e-2d3c4b5a6f70", "label": "Open"}],
                },
            ),
            id="title-select",
        ),
    ),
)
def test_validation_accepts_each_valid_reference(change: Change) -> None:
    payload = deepcopy(sample_document().model_dump(by_alias=True, mode="json"))
    change(payload)

    assert validate_document(payload) == []

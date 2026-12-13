from copy import deepcopy

import pytest
from pydantic import ValidationError

from app.systems.sandbox.designs.schemas import (
    SandboxDocument,
    ValidationIssue,
    VersionCreateRequest,
    VersionMetadataUpdateRequest,
)
from app.systems.sandbox.designs.validation import validate_document
from tests.sandbox_designs.fixtures import sample_document, sample_option_id


def _payload() -> dict[str, object]:
    return deepcopy(sample_document().model_dump(by_alias=True, mode="json"))


def test_schema_rejects_labels_over_80_characters() -> None:
    with pytest.raises(ValidationError):
        VersionCreateRequest.model_validate(
            {"expectedRevision": 1, "kind": "checkpoint", "label": "x" * 81}
        )
    with pytest.raises(ValidationError):
        VersionMetadataUpdateRequest.model_validate({"expectedRevision": 1, "label": "x" * 81})


def test_schema_rejects_a_document_with_more_than_5000_total_fields() -> None:
    payload = _payload()
    module = payload["design"]["modules"][0]
    field = module["fields"][0]
    module["fields"] = [
        {**field, "id": f"field-{index}", "name": f"Field {index}"} for index in range(5_001)
    ]

    with pytest.raises(ValidationError, match="5000"):
        SandboxDocument.model_validate(payload)


def test_validation_enforces_mapping_requiredness_ranges_steps_dates_and_text_lengths() -> None:
    payload = _payload()
    modules = payload["design"]["modules"]
    source = modules[0]
    target = modules[1]
    source["fields"] = [
        {
            "id": "source-number",
            "name": "Source number",
            "type": "Integer",
            "required": False,
            "closed": False,
            "config": {"kind": "integer", "defaultValue": 0, "min": 0, "max": 10, "step": 2},
        },
        {
            "id": "source-date",
            "name": "Source date",
            "type": "Date",
            "required": False,
            "closed": False,
            "config": {"kind": "date", "defaultValue": None, "earliest": "2024-01-01"},
        },
        {
            "id": "source-text",
            "name": "Source text",
            "type": "Text",
            "required": False,
            "closed": False,
            "config": {"kind": "text", "defaultValue": "", "maxLength": 80},
        },
    ]
    target["fields"] = [
        {
            "id": "target-number",
            "name": "Target number",
            "type": "Number",
            "required": True,
            "closed": False,
            "config": {"kind": "number", "defaultValue": None, "min": 1, "step": 3},
        },
        {
            "id": "target-date",
            "name": "Target date",
            "type": "Date",
            "required": False,
            "closed": False,
            "config": {"kind": "date", "defaultValue": None, "earliest": "2024-02-01"},
        },
        {
            "id": "target-text",
            "name": "Target text",
            "type": "Long text",
            "required": False,
            "closed": False,
            "config": {"kind": "long-text", "defaultValue": "", "maxLength": 40},
        },
    ]
    payload["design"]["relationships"][0]["fieldMappings"] = [
        {"sourceFieldId": "source-number", "targetFieldId": "target-number"},
        {"sourceFieldId": "source-date", "targetFieldId": "target-date"},
        {"sourceFieldId": "source-text", "targetFieldId": "target-text"},
    ]

    codes = {issue.code for issue in validate_document(payload)}

    assert "relationship.mapping_incompatible" in codes


_MAPPING_SOURCE_FIELDS = [
    {
        "id": "source-number",
        "name": "Source number",
        "type": "Integer",
        "required": False,
        "closed": False,
        "config": {"kind": "integer", "defaultValue": 0, "min": 0, "max": 10, "step": 2},
    },
    {
        "id": "source-date",
        "name": "Source date",
        "type": "Date",
        "required": False,
        "closed": False,
        "config": {"kind": "date", "defaultValue": None, "earliest": "2024-01-01"},
    },
    {
        "id": "source-text",
        "name": "Source text",
        "type": "Text",
        "required": False,
        "closed": False,
        "config": {"kind": "text", "defaultValue": "", "maxLength": 80},
    },
    {
        "id": "source-free-number",
        "name": "Source free number",
        "type": "Number",
        "required": False,
        "closed": False,
        "config": {"kind": "number", "defaultValue": None},
    },
    {
        "id": "source-whole-number",
        "name": "Source whole number",
        "type": "Integer",
        "required": False,
        "closed": False,
        "config": {"kind": "integer", "defaultValue": None},
    },
    {
        "id": "source-select",
        "name": "Source select",
        "type": "Select",
        "required": False,
        "closed": False,
        "config": {
            "kind": "select",
            "defaultValue": None,
            "options": [
                {"id": sample_option_id("source-select", "Open"), "label": "Open"},
                {"id": sample_option_id("source-select", "Closed"), "label": "Closed"},
            ],
        },
    },
    {
        "id": "source-email",
        "name": "Source email",
        "type": "Email",
        "required": False,
        "closed": False,
        "config": {"kind": "email", "defaultValue": ""},
    },
]
_MAPPING_TARGET_FIELDS = [
    {
        "id": "target-number",
        "name": "Target number",
        "type": "Number",
        "required": True,
        "closed": False,
        "config": {"kind": "number", "defaultValue": None, "min": 1, "step": 3},
    },
    {
        "id": "target-date",
        "name": "Target date",
        "type": "Date",
        "required": False,
        "closed": False,
        "config": {"kind": "date", "defaultValue": None, "earliest": "2024-02-01"},
    },
    {
        "id": "target-text",
        "name": "Target text",
        "type": "Long text",
        "required": False,
        "closed": False,
        "config": {"kind": "long-text", "defaultValue": "", "maxLength": 40},
    },
    {
        "id": "target-stepped-number",
        "name": "Target stepped number",
        "type": "Number",
        "required": False,
        "closed": False,
        "config": {"kind": "number", "defaultValue": None, "step": 1},
    },
    {
        "id": "target-select",
        "name": "Target select",
        "type": "Select",
        "required": False,
        "closed": False,
        "config": {
            "kind": "select",
            "defaultValue": None,
            "options": [{"id": sample_option_id("target-select", "Open"), "label": "Open"}],
        },
    },
    {
        "id": "target-email",
        "name": "Target email",
        "type": "Email",
        "required": False,
        "closed": False,
        "config": {"kind": "email", "defaultValue": ""},
    },
]


def _mapping_issues(source_field_id: str, target_field_id: str) -> list[ValidationIssue]:
    payload = _payload()
    modules = payload["design"]["modules"]
    modules[0]["fields"] = deepcopy(_MAPPING_SOURCE_FIELDS)
    modules[1]["fields"] = deepcopy(_MAPPING_TARGET_FIELDS)
    payload["design"]["relationships"][0]["fieldMappings"] = [
        {"sourceFieldId": source_field_id, "targetFieldId": target_field_id}
    ]
    return [
        issue
        for issue in validate_document(payload)
        if issue.code == "relationship.mapping_incompatible"
    ]


@pytest.mark.parametrize(
    ("source_field_id", "target_field_id"),
    (
        # An optional integer from 0 in steps of 2 into a required number from 1 in steps of 3.
        ("source-number", "target-number"),
        # Dates from 2024-01-01 into a field that starts at 2024-02-01.
        ("source-date", "target-date"),
        # Text up to 80 characters into long text that holds 40.
        ("source-text", "target-text"),
        # A number with no step can hold 0.5, which a field in steps of 1 refuses.
        ("source-free-number", "target-stepped-number"),
        # "Closed" has no option with the same label in the target.
        ("source-select", "target-select"),
    ),
    ids=(
        "requiredness-range-and-step",
        "earliest-date",
        "text-length",
        "free-number-into-stepped-number",
        "select-label-missing-in-target",
    ),
)
def test_validation_refuses_each_mapping_that_can_carry_an_invalid_value(
    source_field_id: str, target_field_id: str
) -> None:
    incompatible = _mapping_issues(source_field_id, target_field_id)

    assert incompatible == [
        ValidationIssue(
            code="relationship.mapping_incompatible",
            message="Relationship mapping field types are incompatible",
            targetId="sample-uses",
        )
    ]


@pytest.mark.parametrize(
    ("source_field_id", "target_field_id"),
    (
        # Email into email of the same kind and no length limit.
        ("source-email", "target-email"),
        # A whole number moves in steps of 1 even without a configured step.
        ("source-whole-number", "target-stepped-number"),
    ),
    ids=("email-into-email", "whole-number-into-steps-of-one"),
)
def test_validation_accepts_each_mapping_that_always_fits(
    source_field_id: str, target_field_id: str
) -> None:
    assert _mapping_issues(source_field_id, target_field_id) == []


OLDER_FORMAT_MESSAGE = "This design uses an older format and cannot be opened."


@pytest.mark.parametrize("schema_version", (1, 2, 3, 4))
def test_schema_refuses_an_older_document_format_with_one_clear_message(
    schema_version: int,
) -> None:
    payload = _payload()
    payload["schemaVersion"] = schema_version

    with pytest.raises(ValidationError) as refused:
        SandboxDocument.model_validate(payload)

    assert [error["msg"] for error in refused.value.errors()] == [OLDER_FORMAT_MESSAGE]

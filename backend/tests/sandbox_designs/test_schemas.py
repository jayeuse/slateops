import json

import pytest
from pydantic import ValidationError

from app.systems.sandbox.designs.schemas import DesignField, SandboxDocument
from tests.sandbox_designs.fixtures import sample_document


def test_extreme_finite_number_default_is_checked_without_float_overflow() -> None:
    field = DesignField.model_validate(
        {
            "id": "extreme-number",
            "name": "Extreme number",
            "type": "Number",
            "config": {
                "kind": "number",
                "defaultValue": 1e308,
                "step": 1e-308,
            },
        }
    )

    assert field.config.default_value == 1e308


def test_datetime_configuration_uses_instant_comparisons_for_designer_values() -> None:
    field = DesignField.model_validate(
        {
            "id": "scheduled-at",
            "name": "Scheduled at",
            "type": "Date/Time",
            "config": {
                "kind": "datetime",
                "defaultValue": "2025-12-31T19:30:00-05:00",
                "earliest": "2026-01-01T00:00Z",
                "latest": "2026-01-01T01:00Z",
            },
        }
    )

    assert field.config.default_value == "2025-12-31T19:30:00-05:00"

    with pytest.raises(ValueError, match="defaultValue"):
        DesignField.model_validate(
            {
                "id": "outside-window",
                "name": "Outside window",
                "type": "Date/Time",
                "config": {
                    "kind": "datetime",
                    "defaultValue": "2025-12-31T18:59:00-05:00",
                    "earliest": "2026-01-01T00:00Z",
                    "latest": "2026-01-01T01:00Z",
                },
            }
        )


def test_document_typed_values_reject_non_finite_json_numbers() -> None:
    payload = sample_document().model_dump(by_alias=True, mode="json")
    payload["design"]["modules"][0]["fields"].append(
        {
            "id": "budget-field",
            "name": "Budget",
            "type": "Number",
            "required": False,
            "closed": False,
            "config": {"kind": "number", "defaultValue": "NON_FINITE", "step": 1},
        }
    )
    raw = json.dumps(payload).replace('"NON_FINITE"', "1e400")

    with pytest.raises(
        ValidationError,
        match=r"design\.modules\.0\.fields\.4\.config\.number\.defaultValue\n"
        r"  Input should be a finite number",
    ):
        SandboxDocument.model_validate_json(raw)


def test_v5_document_has_no_triggers_or_scenarios() -> None:
    document = SandboxDocument.model_validate(
        {
            "kind": "slateops-sandbox",
            "schemaVersion": 5,
            "design": {
                "departments": [{"id": "department-1", "name": "Operations", "closed": False}],
                "modules": [],
                "relationships": [],
                "layout": {},
            },
        }
    )

    payload = document.model_dump(by_alias=True, mode="json")

    assert payload["schemaVersion"] == 5
    assert "triggers" not in payload
    assert "scenarios" not in payload


def test_v4_file_is_refused_with_the_older_format_message() -> None:
    with pytest.raises(ValidationError, match="older format"):
        SandboxDocument.model_validate(
            {
                "kind": "slateops-sandbox",
                "schemaVersion": 4,
                "design": {
                    "departments": [],
                    "modules": [],
                    "relationships": [],
                    "layout": {},
                },
            }
        )


def test_v5_document_rejects_trigger_and_scenario_keys() -> None:
    with pytest.raises(ValidationError):
        SandboxDocument.model_validate(
            {
                "kind": "slateops-sandbox",
                "schemaVersion": 5,
                "design": {
                    "departments": [],
                    "modules": [],
                    "relationships": [],
                    "layout": {},
                },
                "triggers": [],
                "scenarios": [],
            }
        )

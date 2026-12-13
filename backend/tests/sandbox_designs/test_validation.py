from collections.abc import Callable
from copy import deepcopy
from typing import Any

import pytest

from app.systems.sandbox.designs.validation import validate_document
from tests.sandbox_designs.fixtures import sample_document


def test_document_validation_reports_unknown_module_reference() -> None:
    document = {
        "kind": "slateops-sandbox",
        "schemaVersion": 5,
        "design": {
            "departments": [{"id": "department-1", "name": "Operations", "closed": False}],
            "modules": [],
            "relationships": [
                {
                    "id": "relationship-1",
                    "name": "Uses equipment",
                    "sourceModuleId": "module-missing",
                    "targetModuleId": "module-also-missing",
                    "cardinality": "one-to-many",
                    "fieldMappings": [],
                }
            ],
            "layout": {"department-1": {"x": 0, "y": 0, "width": 200, "height": 200}},
        },
    }

    issues = validate_document(document)

    assert {issue.code for issue in issues} == {
        "relationship.source_module_missing",
        "relationship.target_module_missing",
    }


def test_release_validation_rejects_invalid_runnable_mapping() -> None:
    payload = sample_document().model_dump(by_alias=True)
    payload["design"]["relationships"][0]["fieldMappings"] = [
        {
            "sourceFieldId": "sample-field-requests-request-number",
            "targetFieldId": "sample-field-equipment-name",
        },
        {
            "sourceFieldId": "sample-field-requests-request-number",
            "targetFieldId": "sample-field-equipment-name",
        },
    ]
    payload["design"]["modules"][1]["fields"][1]["closed"] = True

    codes = {issue.code for issue in validate_document(payload)}

    assert {
        "relationship.mapping_field_closed",
        "relationship.mapping_duplicate",
    } <= codes


def test_validation_reports_structural_duplicates_missing_layout_and_self_links() -> None:
    payload = sample_document().model_dump(by_alias=True, mode="json")
    design = payload["design"]
    design["departments"].append(deepcopy(design["departments"][0]))
    duplicated_module = deepcopy(design["modules"][0])
    duplicated_module["fields"].append(deepcopy(duplicated_module["fields"][0]))
    design["modules"].append(duplicated_module)
    design["modules"][2]["departmentId"] = "missing-department"
    design["relationships"][0]["fieldMappings"] = [
        {"sourceFieldId": "missing-source", "targetFieldId": "missing-target"}
    ]
    self_link = deepcopy(design["relationships"][0])
    self_link.update(
        {
            "id": "self-link",
            "sourceModuleId": "sample-requests",
            "targetModuleId": "sample-requests",
            "fieldMappings": [],
        }
    )
    design["relationships"].extend([self_link, deepcopy(self_link)])
    del design["layout"]["sample-customers"]
    design["layout"]["unknown-layout"] = {
        "x": 0,
        "y": 0,
        "width": 100,
        "height": 100,
    }

    codes = {issue.code for issue in validate_document(payload)}

    assert {
        "module.department_missing",
        "relationship.source_field_missing",
        "relationship.target_field_missing",
        "layout.entity_missing",
        "department.id_duplicate",
        "module.id_duplicate",
        "relationship.id_duplicate",
        "field.id_duplicate",
        "relationship.self_link",
    } <= codes


def _duplicate_department(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    design["departments"].append(deepcopy(design["departments"][0]))


def _duplicate_module(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    design["modules"].append(deepcopy(design["modules"][0]))


def _duplicate_field(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    fields = design["modules"][0]["fields"]
    fields.append(deepcopy(fields[0]))


def _missing_department(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    design["modules"][2]["departmentId"] = "missing-department"


def _missing_mapping_fields(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    design["relationships"][0]["fieldMappings"] = [
        {"sourceFieldId": "missing-source", "targetFieldId": "missing-target"}
    ]


def _self_links(count: int) -> Callable[[dict[str, Any], dict[str, Any]], None]:
    def add(design: dict[str, Any], _payload: dict[str, Any]) -> None:
        self_link = deepcopy(design["relationships"][0])
        self_link.update(
            {
                "id": "self-link",
                "sourceModuleId": "sample-requests",
                "targetModuleId": "sample-requests",
                "fieldMappings": [],
            }
        )
        design["relationships"].extend(deepcopy(self_link) for _ in range(count))

    return add


def _missing_layout(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    del design["layout"]["sample-customers"]


def _unknown_layout(design: dict[str, Any], _payload: dict[str, Any]) -> None:
    design["layout"]["unknown-layout"] = {"x": 0, "y": 0, "width": 100, "height": 100}


@pytest.mark.parametrize(
    ("defect", "expected"),
    (
        pytest.param(
            _duplicate_department,
            [("department.id_duplicate", "Duplicate department ID", "sample-operations")],
            id="duplicate-department",
        ),
        pytest.param(
            _duplicate_module,
            [("module.id_duplicate", "Duplicate module ID", "sample-requests")],
            id="duplicate-module",
        ),
        pytest.param(
            _duplicate_field,
            [("field.id_duplicate", "Duplicate field ID", "sample-requests")],
            id="duplicate-field",
        ),
        pytest.param(
            _missing_department,
            [("module.department_missing", "Module department does not exist", "sample-customers")],
            id="missing-department",
        ),
        pytest.param(
            _missing_mapping_fields,
            [
                (
                    "relationship.source_field_missing",
                    "Relationship mapping source field does not exist on its source module",
                    "sample-uses",
                ),
                (
                    "relationship.target_field_missing",
                    "Relationship mapping target field does not exist on its target module",
                    "sample-uses",
                ),
            ],
            id="missing-mapping-fields",
        ),
        pytest.param(
            _self_links(1),
            [
                (
                    "relationship.self_link",
                    "A relationship cannot link a module to itself",
                    "self-link",
                )
            ],
            id="self-link",
        ),
        pytest.param(
            _self_links(2),
            [("relationship.id_duplicate", "Duplicate relationship ID", "self-link")],
            id="duplicate-relationship",
        ),
        pytest.param(
            _missing_layout,
            [
                (
                    "layout.entity_missing",
                    "Layout is required for every department and module",
                    "sample-customers",
                )
            ],
            id="missing-layout",
        ),
        pytest.param(
            _unknown_layout,
            [
                (
                    "layout.entity_missing",
                    "Layout references an unknown department or module",
                    "unknown-layout",
                )
            ],
            id="unknown-layout",
        ),
    ),
)
def test_validation_reports_each_structural_defect_with_its_target(
    defect: Callable[[dict[str, Any], dict[str, Any]], None],
    expected: list[tuple[str, str, str]],
) -> None:
    payload = sample_document().model_dump(by_alias=True, mode="json")
    defect(payload["design"], payload)
    codes = {code for code, _message, _target in expected}

    issues = [issue for issue in validate_document(payload) if issue.code in codes]

    assert [(issue.code, issue.message, issue.target_id) for issue in issues] == expected


def test_validation_preserves_duplicate_lookup_precedence_and_issue_order() -> None:
    payload = sample_document().model_dump(by_alias=True, mode="json")
    design = payload["design"]
    repeated_field = {
        "id": "repeated-field",
        "name": "Repeated field",
        "type": "Text",
        "required": False,
        "closed": False,
        "config": {"kind": "text", "defaultValue": ""},
    }
    design["modules"].extend(
        {
            "id": "sample-aa",
            "departmentId": "sample-operations",
            "name": "Repeated module",
            "closed": False,
            "fields": [deepcopy(repeated_field), deepcopy(repeated_field)],
        }
        for _ in range(3)
    )
    design["layout"]["sample-aa"] = {"x": 0, "y": 0, "width": 100, "height": 100}
    duplicate_module = deepcopy(design["modules"][0])
    duplicate_module["closed"] = True
    duplicate_module["fields"] = [
        {
            "id": "sample-field-requests-request-number",
            "name": "Request number",
            "type": "Number",
            "required": True,
            "closed": False,
            "config": {"kind": "number", "defaultValue": None},
        },
        {
            "id": "last-only",
            "name": "Last only",
            "type": "Text",
            "required": False,
            "closed": False,
            "config": {"kind": "text", "defaultValue": ""},
        },
    ]
    design["modules"].append(duplicate_module)

    first_relationship = design["relationships"][0]
    first_relationship["fieldMappings"] = [
        {
            "sourceFieldId": "sample-field-requests-request-number",
            "targetFieldId": "sample-field-equipment-name",
        }
    ]
    second_relationship = deepcopy(first_relationship)
    second_relationship.update(
        {
            "sourceModuleId": "sample-customers",
            "cardinality": "one-to-one",
            "fieldMappings": [
                {
                    "sourceFieldId": "sample-field-customers-customer-id",
                    "targetFieldId": "sample-field-equipment-status",
                }
            ],
        }
    )
    design["relationships"].append(second_relationship)

    issues = validate_document(payload)

    assert [(issue.code, issue.message, issue.target_id) for issue in issues] == [
        ("module.id_duplicate", "Duplicate module ID", "sample-aa"),
        ("module.id_duplicate", "Duplicate module ID", "sample-requests"),
        ("relationship.id_duplicate", "Duplicate relationship ID", "sample-uses"),
        ("field.id_duplicate", "Duplicate field ID", "sample-aa"),
        ("field.id_duplicate", "Duplicate field ID", "sample-aa"),
        ("field.id_duplicate", "Duplicate field ID", "sample-aa"),
    ]

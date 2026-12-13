"""Unit tests for automation template parsing and token resolution (no DB, AC-E11)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations.templates import (
    TemplateInvalidError,
    parse_template,
    resolve_template,
    template_referenced_ids,
)
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f0001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f0002")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f0003")
RECEIVABLE_ID = UUID("018f0000-0000-7000-8000-0000000f0004")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType = FieldType.TEXT,
    *,
    module_id: UUID = PAYLIST_ID,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    multiple_sources: bool | None = None,
    config: dict[str, object] | None = None,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=False,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        relationship_multiple_sources=multiple_sources,
        created_at=NOW,
        updated_at=NOW,
    )


def _module(module_id: UUID, name: str) -> Module:
    return Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name=name,
        is_deleted=False,
        created_at=NOW,
        updated_at=NOW,
    )


def _adapter() -> tuple[calc_service._StoredOrNamed, dict[str, UUID]]:
    emp_id = uuid7()
    salary_id = uuid7()
    budget_id = uuid7()
    link_id = uuid7()
    many_link_id = uuid7()
    in_link_id = uuid7()
    repaired_id = uuid7()

    paylist_fields = [
        _field(emp_id, "Employee", FieldType.TEXT),
        _field(salary_id, "Salary", FieldType.DECIMAL),
        _field(
            repaired_id,
            "Broken",
            FieldType.CALCULATED,
            config={
                "kind": "formula",
                "result_type": "decimal",
                "repair": {"reason": "field_closed"},
            },
        ),
        _field(
            link_id,
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
        _field(
            many_link_id,
            "Grants",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=True,
            multiple_sources=True,
        ),
    ]
    receivable_fields = [
        _field(budget_id, "Budget", FieldType.DECIMAL, module_id=RECEIVABLE_ID),
        _field(
            in_link_id,
            "Origin",
            FieldType.RELATIONSHIP,
            module_id=RECEIVABLE_ID,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
    ]
    links = [paylist_fields[3], paylist_fields[4], receivable_fields[1]]
    modules = {
        PAYLIST_ID: _module(PAYLIST_ID, "Paylist"),
        RECEIVABLE_ID: _module(RECEIVABLE_ID, "Receivable"),
    }
    adapter = calc_service._StoredOrNamed(
        PAYLIST_ID,
        paylist_fields,
        links=links,
        linked_fields=receivable_fields,
        modules=modules,
    )
    return adapter, {
        "employee": emp_id,
        "salary": salary_id,
        "budget": budget_id,
        "link": link_id,
        "many_link": many_link_id,
        "in_link": in_link_id,
        "repaired": repaired_id,
    }


def test_parse_template_splits_text_and_tokens() -> None:
    parts = parse_template("Hi {Employee}, {Receivable → Budget}!")
    assert [(part.is_token, part.value) for part in parts] == [
        (False, "Hi "),
        (True, "Employee"),
        (False, ", "),
        (True, "Receivable → Budget"),
        (False, "!"),
    ]
    assert parse_template("Plain text only") == [parse_template("Plain text only")[0]]


@pytest.mark.parametrize(
    "raw",
    [
        pytest.param("Hello {Employee", id="unclosed"),
        pytest.param("Hello {}", id="empty-braces"),
        pytest.param("Hello {   }", id="blank-braces"),
        pytest.param("Hello {A {B}}", id="nested-brace"),
        pytest.param("Hello } world", id="stray-closing-brace"),
    ],
)
def test_parse_template_rejects_malformed_braces(raw: str) -> None:
    with pytest.raises(TemplateInvalidError):
        parse_template(raw)


def test_resolve_template_converts_names_and_preserves_stored_tokens() -> None:
    adapter, ids = _adapter()
    fields_by_id = {
        str(fid): _field(fid, "x")
        for fid in (ids["employee"], ids["salary"], ids["budget"])
    }
    links_by_id = {
        str(ids["link"]): _field(
            ids["link"],
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
        )
    }

    stored = resolve_template(
        "Pay {Employee}: {Receivable → Budget} (and {f:" + str(ids["salary"]) + "})",
        adapter,
        fields_by_id=fields_by_id,
        links_by_id=links_by_id,
    )

    assert stored == (
        f"Pay {{f:{ids['employee']}}}: {{l:{ids['link']}:out:{ids['budget']}}} "
        f"(and {{f:{ids['salary']}}})"
    )
    fids, lids = template_referenced_ids(stored)
    assert set(fids) == {ids["employee"], ids["salary"], ids["budget"]}
    assert lids == [ids["link"]]
    assert parse_template("") == []
    assert template_referenced_ids("{unclosed") == ([], [])
    assert template_referenced_ids("{f:bad}{l:bad:out:bad}") == ([], [])


@pytest.mark.parametrize(
    ("template", "expected_token"),
    [
        pytest.param("Unknown {Missing}", "Missing", id="unknown-field"),
        pytest.param("Link only {Receivable}", "Receivable", id="bare-link"),
        pytest.param("Multi {Grants → Budget}", "Grants → Budget", id="multi-target-link"),
        pytest.param("Incoming {Origin → Budget}", "Origin → Budget", id="incoming-link"),
        pytest.param("Broken {Broken}", "Broken", id="repaired-field"),
        pytest.param("Bad stored {f:not-a-uuid}", "f:not-a-uuid", id="bad-stored-id"),
    ],
)
def test_resolve_template_refuses_unknown_or_invalid_tokens(
    template: str, expected_token: str
) -> None:
    adapter, ids = _adapter()
    fields_by_id = {
        str(ids["employee"]): _field(ids["employee"], "Employee"),
        str(ids["salary"]): _field(ids["salary"], "Salary", FieldType.DECIMAL),
        str(ids["budget"]): _field(
            ids["budget"], "Budget", FieldType.DECIMAL, module_id=RECEIVABLE_ID
        ),
        str(ids["repaired"]): _field(
            ids["repaired"],
            "Broken",
            FieldType.CALCULATED,
            config={
                "kind": "formula",
                "result_type": "decimal",
                "repair": {"reason": "field_closed"},
            },
        ),
    }
    links_by_id = {
        str(ids["link"]): _field(
            ids["link"],
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
        ),
        str(ids["many_link"]): _field(
            ids["many_link"],
            "Grants",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=True,
        ),
        str(ids["in_link"]): _field(
            ids["in_link"],
            "Origin",
            FieldType.RELATIONSHIP,
            module_id=RECEIVABLE_ID,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
        ),
    }

    with pytest.raises(TemplateInvalidError) as err:
        resolve_template(template, adapter, fields_by_id=fields_by_id, links_by_id=links_by_id)
    assert expected_token in str(err.value)

"""E-U6 integration tests: Sandbox publish review and repair for rules (AC-20, D16).

Verifies:
- AC-20: Removing Salary in a Sandbox publish lists the formula, rollup, guard, and
  automation rule that use Salary in the publish review (``needs_repair``); after the
  publish they show Needs repair and are switched off (``enabled=False``).
- D16: Removing a ``create_record`` target module in a Sandbox publish lists and repairs
  the referencing rule with ``reason="module_closed"``.

Run only on the runner-owned disposable stack:

    python3 scripts/run_tests.py backend section api --layer integration \\
        --match test_publication_automation_repair
"""

from __future__ import annotations

from decimal import Decimal
from hashlib import sha256
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.designs.schemas import DesignField
from app.systems.sandbox.designs.service import read_document, replace_document
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.planner import PublicationPlan, publication_plan
from app.systems.sandbox.records.models import Record
from tests.sandbox_publications.support import (
    bound_department,
    bound_field,
    bound_module,
    publish_saved,
    publish_structure,
    publishable_document,
)

pytestmark = pytest.mark.integration

PAYLIST = "sample-requests"
EQUIPMENT = "sample-equipment"
SALARY_ID = "sample-field-requests-salary"
TAX_ID = "sample-field-requests-tax"
USES_LINK_ID = "sample-uses"


def _stored(value: Decimal) -> str:
    return _canonical_decimal(str(value), "value")


def _number(field_id: str, name: str) -> dict[str, object]:
    return {
        "id": field_id,
        "name": name,
        "type": "Number",
        "required": False,
        "closed": False,
        "config": {"kind": "number", "defaultValue": None},
    }


def _next_position(db: Session, module_id: UUID) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(Field)
            .where(Field.module_id == module_id, Field.is_deleted.is_(False))
        )
        or 0
    )


def _publish(db: Session, publisher_id: UUID, saved: Any, review: PublicationPlan) -> None:
    token = str(uuid7())
    publish_saved(
        db,
        publisher_id,
        saved,
        review,
        token_digest=sha256(f"preview-{token}".encode()).hexdigest(),
        idempotency_key=f"publication-{token}",
    )


def test_ac20_publish_review_and_apply_repair_formula_rollup_guard_and_rule(
    integration_owner_db: Session,
) -> None:
    """AC-20: removing Salary lists and repairs the formula, rollup, guard, and rule."""

    db = integration_owner_db
    document = publishable_document()
    paylist_design = next(m for m in document.design.modules if m.id == PAYLIST)
    paylist_design.fields.extend(
        [
            DesignField.model_validate(_number(SALARY_ID, "Salary")),
            DesignField.model_validate(_number(TAX_ID, "Tax")),
        ]
    )
    publisher, _ = publish_structure(db, document)
    paylist = bound_module(db, PAYLIST)
    equipment = bound_module(db, EQUIPMENT)
    department = bound_department(db, "sample-operations")
    salary = bound_field(db, "field", f"{PAYLIST}:{SALARY_ID}")
    tax = bound_field(db, "field", f"{PAYLIST}:{TAX_ID}")
    uses_link = bound_field(db, "relationship", USES_LINK_ID)

    # Salary carries no record data so Sandbox publish can close it directly.
    formula = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Double salary",
        type=FieldType.CALCULATED,
        required=False,
        position=_next_position(db, paylist.id),
        added_by_department_id=department.id,
        config={
            "expression": f"{{f:{salary.id}}} * 2",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    rollup = Field(
        org_id=equipment.org_id,
        module_id=equipment.id,
        name="Total salary",
        type=FieldType.CALCULATED,
        required=False,
        position=_next_position(db, equipment.id),
        added_by_department_id=department.id,
        config={
            "expression": f"SUM({{l:{uses_link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add_all([formula, rollup])
    db.flush()

    pay_rec = Record(org_id=paylist.org_id, module_id=paylist.id, data={})
    eq_rec = Record(org_id=equipment.org_id, module_id=equipment.id, data={})
    db.add_all([pay_rec, eq_rec])
    db.flush()
    db.add_all(
        [
            CalculatedValue(
                org_id=paylist.org_id,
                record_id=pay_rec.id,
                field_id=formula.id,
                value=_stored(Decimal("200")),
            ),
            CalculatedValue(
                org_id=equipment.org_id,
                record_id=eq_rec.id,
                field_id=rollup.id,
                value=_stored(Decimal("100")),
            ),
        ]
    )

    guard = ModuleGuard(
        org_id=paylist.org_id,
        module_id=paylist.id,
        added_by_department_id=department.id,
        name="Salary guard",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[{"left": f"{{f:{salary.id}}}", "operator": "<", "right": {"literal": "0"}}],
        message="Salary must not be negative",
        enabled=True,
        position=0,
    )
    rule = Automation(
        org_id=paylist.org_id,
        module_id=paylist.id,
        added_by_department_id=department.id,
        name="Salary rule",
        enabled=True,
        enabled_by=publisher.id,
        when_kind="field-changed",
        when_field_id=salary.id,
        when_condition=None,
        match="all",
        conditions=[],
        actions=[{"kind": "set_field", "field_id": str(tax.id), "value": {"copy": str(salary.id)}}],
        repair=None,
        position=0,
    )
    db.add_all([guard, rule])
    db.flush()

    current = read_document(db)
    next_doc = current.document.model_copy(deep=True)
    next_paylist = next(m for m in next_doc.design.modules if m.id == PAYLIST)
    next_paylist.fields = [f for f in next_paylist.fields if f.id != SALARY_ID]
    saved = replace_document(
        db, actor_id=publisher.id, expected_revision=current.revision, document=next_doc
    )
    review = publication_plan(db, saved.document)

    assert review.blockers == ()
    needs_repair = {
        (c.kind, c.sandbox_id, c.label)
        for c in review.changes
        if c.action == "needs_repair"
    }
    assert needs_repair == {
        ("calculated_field", str(formula.id), "Double salary"),
        ("calculated_field", str(rollup.id), "Total salary"),
        ("guard", str(guard.id), "Salary guard"),
        ("automation", str(rule.id), "Salary rule"),
    }

    _publish(db, publisher.id, saved, review)
    db.expire_all()

    assert db.get(Field, salary.id).is_deleted is True
    assert db.get(Field, formula.id).config["repair"] == {
        "reason": "field_closed",
        "field_id": str(salary.id),
    }
    assert db.get(Field, rollup.id).config["repair"] == {
        "reason": "field_closed",
        "field_id": str(salary.id),
    }
    assert db.get(CalculatedValue, (paylist.org_id, pay_rec.id, formula.id)) is None
    assert db.get(CalculatedValue, (equipment.org_id, eq_rec.id, rollup.id)) is None

    fresh_guard = db.get(ModuleGuard, guard.id)
    assert fresh_guard is not None
    assert fresh_guard.enabled is False
    assert fresh_guard.repair == {"reason": "field_closed", "field_id": str(salary.id)}

    fresh_rule = db.get(Automation, rule.id)
    assert fresh_rule is not None
    assert fresh_rule.enabled is False
    assert fresh_rule.repair == {"reason": "field_closed", "field_id": str(salary.id)}


def test_publish_closing_target_module_repairs_create_record_rule_with_module_closed(
    integration_owner_db: Session,
) -> None:
    """Spec 3.5: closing an AX-CR target module in Sandbox repairs the rule as module_closed."""

    db = integration_owner_db
    publisher, _ = publish_structure(db, publishable_document())
    paylist = bound_module(db, PAYLIST)
    equipment = bound_module(db, EQUIPMENT)
    department = bound_department(db, "sample-operations")

    link_to_paylist = Field(
        org_id=equipment.org_id,
        module_id=equipment.id,
        name="Paylist",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=_next_position(db, equipment.id),
        added_by_department_id=department.id,
        config={},
        relationship_target_module_id=paylist.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    db.add(link_to_paylist)
    db.flush()

    rule = Automation(
        org_id=paylist.org_id,
        module_id=paylist.id,
        added_by_department_id=department.id,
        name="Spawn equipment",
        enabled=True,
        enabled_by=publisher.id,
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "create_record",
                "module_id": str(equipment.id),
                "link_field_id": str(link_to_paylist.id),
                "values": [],
            }
        ],
        repair=None,
        position=0,
    )
    db.add(rule)
    db.flush()

    current = read_document(db)
    closing = current.document.model_copy(deep=True)
    next(m for m in closing.design.modules if m.id == EQUIPMENT).closed = True
    saved = replace_document(
        db, actor_id=publisher.id, expected_revision=current.revision, document=closing
    )
    review = publication_plan(db, saved.document)

    assert review.blockers == ()
    assert [
        (c.kind, c.sandbox_id, c.label)
        for c in review.changes
        if c.action == "needs_repair"
    ] == [("automation", str(rule.id), "Spawn equipment")]

    _publish(db, publisher.id, saved, review)
    db.expire_all()

    assert db.get(Module, equipment.id).is_deleted is True
    fresh_rule = db.get(Automation, rule.id)
    assert fresh_rule is not None
    assert fresh_rule.enabled is False
    assert fresh_rule.repair == {"reason": "module_closed", "field_id": str(link_to_paylist.id)}

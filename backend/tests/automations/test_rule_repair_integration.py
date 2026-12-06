"""E-U6 integration tests: lifecycle close, reopen, and module purge for rules (AC-E9, Q12).

Verifies:
- AC-E9, Q12: Closing a field a rule uses switches the rule off with ``repair`` set;
  reopening that field clears ``repair`` and leaves ``enabled=False``.
- Spec 3.5: Closing the rule's own module does not mark it for repair, and purging the
  module deletes the rule cleanly.

Run only on the runner-owned disposable stack:

    python3 scripts/run_tests.py backend section api --layer integration \\
        --match test_rule_repair
"""

from __future__ import annotations

import pytest
from sqlalchemy.orm import Session

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.lifecycle.schemas import LifecycleTargetType
from app.systems.sandbox.lifecycle.service import (
    close_lifecycle,
    purge_lifecycle,
    reopen_lifecycle,
)
from tests.calculated.test_repair_lifecycle_integration import _published_paylist

pytestmark = pytest.mark.integration


def test_ac_e9_lifecycle_field_close_repairs_rule_and_reopen_clears_staying_off(
    integration_owner_db: Session,
) -> None:
    """AC-E9, Q12: field close disables rule with repair; reopen clears repair and keeps it off."""

    world = _published_paylist(integration_owner_db)
    db = integration_owner_db
    rule = Automation(
        org_id=world.org_id,
        module_id=world.module.id,
        added_by_department_id=world.department.id,
        name="Take-home alert",
        enabled=True,
        when_kind="threshold-crossed",
        when_field_id=world.take_home.id,
        when_condition={
            "left": f"{{f:{world.take_home.id}}}",
            "operator": "<",
            "right": {"literal": "0"},
        },
        match="all",
        conditions=[],
        actions=[{"kind": "board_card", "title": "Negative take-home", "stage_id": None}],
        repair=None,
        position=0,
    )
    db.add(rule)
    db.commit()
    rule_id = rule.id

    close_lifecycle(db, LifecycleTargetType.FIELD, world.tax.id, None)
    db.expire_all()
    repaired = db.get(Automation, rule_id)
    assert repaired is not None
    assert repaired.enabled is False
    assert repaired.repair == {"reason": "field_closed", "field_id": str(world.take_home.id)}

    reopen_lifecycle(db, LifecycleTargetType.FIELD, world.tax.id, None)
    db.expire_all()
    restored = db.get(Automation, rule_id)
    assert restored is not None
    assert restored.repair is None
    assert restored.enabled is False


def test_module_close_skips_rule_repair_and_purge_removes_rule(
    integration_owner_db: Session,
) -> None:
    """Spec 3.5: a rule in a closing module is not listed for repair and purges with it."""

    world = _published_paylist(integration_owner_db)
    db = integration_owner_db
    rule = Automation(
        org_id=world.org_id,
        module_id=world.module.id,
        added_by_department_id=world.department.id,
        name="Paylist rule",
        enabled=True,
        when_kind="field-changed",
        when_field_id=world.salary.id,
        when_condition=None,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(world.tax.id),
                "value": {"copy": str(world.salary.id)},
            }
        ],
        repair=None,
        position=0,
    )
    db.add(rule)
    db.commit()
    rule_id = rule.id

    close_lifecycle(db, LifecycleTargetType.MODULE, world.module.id, None)
    db.expire_all()
    closed_mod_rule = db.get(Automation, rule_id)
    assert closed_mod_rule is not None
    assert closed_mod_rule.repair is None

    purge_lifecycle(db, LifecycleTargetType.MODULE, world.module.id, None)
    db.expire_all()
    assert db.get(Automation, rule_id) is None

"""E-U6 unit tests: automation rule dependency extraction and repair hooks (no DB).

Covers spec section 3.5, section 8 (E-U6), D16, AC-20, AC-E9, and Q12:
- Pure extraction of fields, links, target modules, channels, stages, and groups from rule JSON.
- ``repair_impacts`` includes live rules in open modules (direct, retype, link, target module,
  and fixed-point calculated field propagation) and skips deleted or closing-module rules.
- ``apply_repairs`` switches the rule off and stores ``{"reason", "field_id"}``.
- ``clear_repairs`` clears ``repair`` when all dependencies are live and keeps ``enabled=False``.
- ``publication_repair_changes`` and ``planner._finish`` handle ``automation`` and ``guard``.
"""

from __future__ import annotations

import importlib
import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.core.database.organization_scope import ORGANIZATION_SCOPE_KEY
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxBinding
from app.systems.sandbox.publications.planner import _finish
from app.systems.sandbox.publications.schemas import PublicationChange

CALC_REPAIR_MODULE = "app.systems.sandbox.calculated.repair"
AUTO_REPAIR_MODULE = "app.systems.sandbox.automations.repair"

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e0001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e0002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e0003")
TARGET_MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e0004")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000e0005")
NOW = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)


def _auto_repair() -> Any:
    try:
        return importlib.import_module(AUTO_REPAIR_MODULE)
    except ModuleNotFoundError as error:
        pytest.fail(f"{AUTO_REPAIR_MODULE} is missing: {error}", pytrace=False)


def _calc_repair() -> Any:
    return importlib.import_module(CALC_REPAIR_MODULE)


def _field(
    field_id: UUID, name: str, *, module_id: UUID = MODULE_ID,
    field_type: FieldType = FieldType.DECIMAL, position: int = 0,
    expression: str | None = None, repair: dict[str, str] | None = None,
    target_module_id: UUID | None = None, deleted: bool = False,
) -> Field:
    config: dict[str, Any] = (
        {"expression": expression, "kind": "formula", "result_type": "decimal", "repair": repair}
        if expression is not None
        else {}
    )
    return Field(
        id=field_id, org_id=ORG_ID, module_id=module_id, name=name, type=field_type,
        required=False, position=position, is_deleted=deleted, config=config,
        relationship_target_module_id=target_module_id, created_at=NOW, updated_at=NOW,
    )


def _module(module_id: UUID, name: str, *, deleted: bool = False) -> Module:
    return Module(
        id=module_id, org_id=ORG_ID, department_id=DEPT_ID,
        module_name=name, is_deleted=deleted, created_at=NOW, updated_at=NOW,
    )


def _rule(
    rule_id: UUID, name: str, *, module_id: UUID = MODULE_ID,
    when_kind: str = "record-created", when_field_id: UUID | None = None,
    when_condition: dict[str, Any] | None = None, conditions: list[dict[str, Any]] | None = None,
    actions: list[dict[str, Any]] | None = None, enabled: bool = True,
    repair: dict[str, Any] | None = None, deleted: bool = False,
) -> Automation:
    return Automation(
        id=rule_id, org_id=ORG_ID, module_id=module_id, added_by_department_id=DEPT_ID,
        name=name, enabled=enabled, when_kind=when_kind, when_field_id=when_field_id,
        when_condition=when_condition, match="all", conditions=conditions or [],
        actions=actions or [{"kind": "board_card", "title": "Ping", "stage_id": None}],
        repair=repair, position=0, is_deleted=deleted, created_at=NOW, updated_at=NOW,
    )


class _Rows:
    def __init__(self, rows: list[Any]) -> None:
        self._rows = list(rows)

    def all(self) -> list[Any]:
        return list(self._rows)

    def __iter__(self) -> Any:
        return iter(self._rows)


class _Session:
    def __init__(
        self, *, fields: list[Field], automations: list[Automation],
        modules: list[Module] | None = None, guards: list[ModuleGuard] | None = None,
    ) -> None:
        self.info = {ORGANIZATION_SCOPE_KEY: ORG_ID}
        self._fields, self._automations = list(fields), list(automations)
        self._modules, self._guards = list(modules or []), list(guards or [])
        self.statements: list[Any] = []

    def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> _Rows:
        self.statements.append(statement)
        descriptions = getattr(statement, "column_descriptions", ())
        entity = descriptions[0].get("entity") if descriptions else None
        if entity is Field:
            return _Rows([f for f in self._fields if not f.is_deleted])
        if entity is Automation:
            return _Rows(self._automations)
        if entity is Module:
            return _Rows(self._modules)
        if entity is ModuleGuard:
            return _Rows(self._guards)
        return _Rows([])

    def get(self, model: Any, ident: Any, *_a: Any, **_kw: Any) -> Any:
        if model is Automation:
            return next((a for a in self._automations if a.id == ident), None)
        if model is Field:
            return next((f for f in self._fields if f.id == ident), None)
        if model is ModuleGuard:
            return next((g for g in self._guards if g.id == ident), None)
        return None

    def delete(self, _instance: Any) -> None:
        return None

    def flush(self) -> None:
        return None


def test_extract_rule_dependencies_collects_all_json_refs_and_handles_corrupt_entries() -> None:
    """E-U6 pure extraction: collects every field, link, target module, channel, stage, group."""

    extract = _auto_repair().extract_rule_dependencies
    f_when, f_cond_l, f_cond_r = uuid7(), uuid7(), uuid7()
    f_link, f_linked_field = uuid7(), uuid7()
    f_set, f_copy, f_expr = uuid7(), uuid7(), uuid7()
    m_target, f_cr_link, f_cr_target = uuid7(), uuid7(), uuid7()
    f_cr_copy, f_cr_expr = uuid7(), uuid7()
    f_user, g_id, f_tpl_notify = uuid7(), uuid7(), uuid7()
    conv_id, f_tpl_post = uuid7(), uuid7()
    stage_id, f_tpl_card, f_tpl_desc = uuid7(), uuid7(), uuid7()

    rule = _rule(
        uuid7(),
        "Full rule",
        when_kind="threshold-crossed", when_field_id=f_when,
        when_condition={
            "left": f"{{f:{f_when}}}", "operator": "<", "right": f"{{f:{f_cond_r}}} * 0.1",
        },
        conditions=[
            {
                "left": f"{{l:{f_link}:out:{f_linked_field}}}",
                "operator": "=", "right": {"literal": "vip"},
            },
            {"left": f"-{{f:{f_cond_l}}} + 1", "operator": ">", "right": f"{{f:{f_cond_r}}}"},
        ],
        actions=[
            {"kind": "set_field", "field_id": str(f_set), "value": {"copy": str(f_copy)}},
            {
                "kind": "set_field", "field_id": str(f_set),
                "value": {"expression": f"ROUND({{f:{f_expr}}}, 2)"},
            },
            {
                "kind": "create_record", "module_id": str(m_target),
                "link_field_id": str(f_cr_link),
                "values": [
                    {"field_id": str(f_cr_target), "value": {"copy": str(f_cr_copy)}},
                    {
                        "field_id": str(f_cr_target),
                        "value": {"expression": f"{{f:{f_cr_expr}}} + 5"},
                    },
                ],
            },
            {
                "kind": "notify", "user_ids": [str(uuid7())], "group_ids": [str(g_id)],
                "user_field_ids": [str(f_user)], "message": f"Pay {{f:{f_tpl_notify}}}",
            },
            {
                "kind": "post", "conversation_id": str(conv_id),
                "message": f"Posted {{l:{f_link}:out:{f_tpl_post}}}",
            },
            {
                "kind": "board_card", "stage_id": str(stage_id),
                "title": f"Card {{f:{f_tpl_card}}}", "description": f"Note {{f:{f_tpl_desc}}}",
            },
        ],
    )

    deps = extract(rule)

    assert set(deps.field_ids) == {
        f_when, f_cond_r, f_link, f_linked_field, f_cond_l, f_set, f_copy, f_expr, f_cr_link,
        f_cr_target, f_cr_copy, f_cr_expr, f_user, f_tpl_notify, f_tpl_post, f_tpl_card, f_tpl_desc,
    }
    assert deps.module_ids == (m_target,)
    assert deps.conversation_ids == (conv_id,)
    assert deps.stage_ids == (stage_id,)
    assert deps.group_ids == (g_id,)

    corrupt = _rule(
        uuid7(), "Corrupt",
        conditions=[{"left": "not valid {{{", "operator": "=", "right": "{f:bad}"}],
        actions=[
            {"kind": "set_field", "field_id": "bad-uuid", "value": {"expression": "1 + ("}},
            {"kind": "notify", "group_ids": ["bad-uuid"], "user_field_ids": [], "message": "{bad"},
        ],
    )
    corrupt_deps = extract(corrupt)
    assert corrupt_deps.field_ids == ()
    assert corrupt_deps.group_ids == ()


def test_repair_impacts_and_apply_cover_field_retype_link_module_and_calc_fixed_point() -> None:
    """D16, AC-20: direct field close/retype, link close, target module close, calc fixed point."""

    repair = _calc_repair()
    salary_id, tax_id, take_home_id = uuid7(), uuid7(), uuid7()
    link_id, target_field_id, cr_link_id = uuid7(), uuid7(), uuid7()
    user_field_id, group_id, conv_id, stage_id = uuid7(), uuid7(), uuid7(), uuid7()

    fields = [
        _field(salary_id, "Salary", position=0),
        _field(tax_id, "Tax", position=1),
        _field(
            take_home_id, "Take-home pay", field_type=FieldType.CALCULATED,
            position=2, expression=f"{{f:{salary_id}}} - {{f:{tax_id}}}",
        ),
        _field(
            link_id, "Vendor", field_type=FieldType.RELATIONSHIP,
            position=3, target_module_id=TARGET_MODULE_ID,
        ),
        _field(target_field_id, "Vendor Email", module_id=TARGET_MODULE_ID, position=0),
        _field(
            cr_link_id, "Paylist", module_id=TARGET_MODULE_ID,
            field_type=FieldType.RELATIONSHIP, position=1, target_module_id=MODULE_ID,
        ),
        _field(user_field_id, "Owner", field_type=FieldType.USER, position=4),
    ]

    r_calc_id, r_retype_id, r_link_id = uuid7(), uuid7(), uuid7()
    r_mod_id, r_closed_mod_id, r_deleted_id = uuid7(), uuid7(), uuid7()
    rules = [
        _rule(
            r_calc_id, "Uses Take-home", when_kind="threshold-crossed",
            when_field_id=take_home_id,
            when_condition={
                "left": f"{{f:{take_home_id}}}", "operator": "<", "right": {"literal": 0},
            },
            actions=[
                {
                    "kind": "notify", "user_ids": [], "group_ids": [str(group_id)],
                    "user_field_ids": [str(user_field_id)], "message": "Alert",
                },
                {"kind": "post", "conversation_id": str(conv_id), "message": "Hi"},
                {"kind": "board_card", "stage_id": str(stage_id), "title": "Check"},
            ],
        ),
        _rule(
            r_retype_id, "Reads Salary",
            actions=[
                {"kind": "set_field", "field_id": str(tax_id), "value": {"copy": str(salary_id)}}
            ],
        ),
        _rule(
            r_link_id, "Reads Vendor link",
            conditions=[{
                "left": f"{{l:{link_id}:out:{target_field_id}}}",
                "operator": "not_empty", "right": None,
            }],
        ),
        _rule(
            r_mod_id, "Creates in Target",
            actions=[{
                "kind": "create_record", "module_id": str(TARGET_MODULE_ID),
                "link_field_id": str(cr_link_id), "values": [],
            }],
        ),
        _rule(
            r_closed_mod_id, "Inside closing module", module_id=TARGET_MODULE_ID,
            actions=[{"kind": "board_card", "stage_id": None, "title": "Close"}],
        ),
        _rule(
            r_deleted_id, "Already deleted", deleted=True,
            actions=[{"kind": "set_field", "field_id": str(tax_id), "value": {"literal": 1}}],
        ),
    ]
    db = _Session(fields=fields, automations=rules)

    # 1) Closing Tax breaks Take-home pay (calculated_field) -> cascades to r_calc_id.
    impacts = repair.repair_impacts(db, {tax_id}, set(), set())
    assert {(i.kind, i.id, i.reason, i.field_id) for i in impacts} == {
        ("calculated_field", take_home_id, "field_closed", tax_id),
        ("automation", r_calc_id, "field_closed", take_home_id),
        ("automation", r_retype_id, "field_closed", tax_id),
    }

    missing_rule = repair.Dependent("automation", uuid7(), "Missing", "field_closed", tax_id)
    repair.apply_repairs(
        db, [*[i for i in impacts if i.kind == "automation"], missing_rule], ACTOR_ID
    )
    assert rules[0].enabled is False
    assert rules[0].repair == {"reason": "field_closed", "field_id": str(take_home_id)}
    assert rules[0].performed_by == ACTOR_ID
    assert rules[2].enabled is True
    assert rules[2].repair is None

    # 2) Retyping Salary breaks r_retype_id with field_retyped.
    retype_impacts = repair.repair_impacts(db, set(), {salary_id}, set())
    auto_retypes = [i for i in retype_impacts if i.kind == "automation"]
    assert {(i.id, i.reason, i.field_id) for i in auto_retypes} == {
        (r_calc_id, "field_retyped", take_home_id),
        (r_retype_id, "field_retyped", salary_id),
    }

    # 3) Closing link_id gives link_closed on r_link_id.
    link_impacts = [
        item for item in repair.repair_impacts(db, {link_id}, set(), set())
        if item.kind == "automation"
    ]
    assert [(i.id, i.reason, i.field_id) for i in link_impacts] == [
        (r_link_id, "link_closed", link_id)
    ]

    # 4) Closing TARGET_MODULE_ID gives module_closed on r_link_id/r_mod_id and skips closed mod.
    mod_impacts = [
        item for item in repair.repair_impacts(db, set(), set(), {TARGET_MODULE_ID})
        if item.kind == "automation"
    ]
    assert {(i.id, i.reason) for i in mod_impacts} == {
        (r_link_id, "module_closed"),
        (r_mod_id, "module_closed"),
    }

    # 5) Closing unrelated group/channel/stage UUIDs as closing_field_ids does not break rules.
    assert repair.repair_impacts(db, {group_id, conv_id, stage_id}, set(), set()) == []


def test_repair_impacts_handles_closing_target_module_without_link_field_row() -> None:
    """Spec 3.5: closing an AX-CR target module yields module_closed even without link row."""

    repair = _calc_repair()
    cr_link_id, rule_id = uuid7(), uuid7()
    rule = _rule(
        rule_id, "Create target",
        actions=[{
            "kind": "create_record", "module_id": str(TARGET_MODULE_ID),
            "link_field_id": str(cr_link_id), "values": [],
        }],
    )
    db = _Session(fields=[], automations=[rule])

    impacts = repair.repair_impacts(db, set(), set(), {TARGET_MODULE_ID})

    assert [(i.kind, i.id, i.reason, i.field_id) for i in impacts] == [
        ("automation", rule_id, "module_closed", cr_link_id)
    ]


def test_clear_repairs_clears_rule_repair_and_keeps_rule_off_q12() -> None:
    """AC-E9, Q12: reopen clears repair when all deps are live and leaves enabled=False."""

    repair = _calc_repair()
    salary_id, tax_id, take_home_id, cr_link_id = uuid7(), uuid7(), uuid7(), uuid7()

    fields = [
        _field(salary_id, "Salary", position=0),
        _field(tax_id, "Tax", position=1, deleted=True),
        _field(
            take_home_id, "Take-home pay", field_type=FieldType.CALCULATED, position=2,
            expression=f"{{f:{salary_id}}} - {{f:{tax_id}}}",
            repair={"reason": "field_closed", "field_id": str(tax_id)},
        ),
        _field(
            cr_link_id, "Paylist", module_id=TARGET_MODULE_ID,
            field_type=FieldType.RELATIONSHIP, position=0, target_module_id=MODULE_ID,
        ),
    ]
    modules = [
        _module(MODULE_ID, "Paylist"),
        _module(TARGET_MODULE_ID, "Disbursements", deleted=True),
    ]
    r_ready = _rule(
        uuid7(), "Ready rule", enabled=False,
        repair={"reason": "field_closed", "field_id": str(salary_id)},
        actions=[{"kind": "set_field", "field_id": str(salary_id), "value": {"literal": 100}}],
    )
    r_blocked_calc = _rule(
        uuid7(), "Blocked by calc", enabled=False,
        repair={"reason": "field_closed", "field_id": str(take_home_id)},
        when_kind="field-changed", when_field_id=take_home_id,
    )
    r_blocked_mod = _rule(
        uuid7(), "Blocked by target module", enabled=False,
        repair={"reason": "module_closed", "field_id": str(cr_link_id)},
        actions=[{
            "kind": "create_record", "module_id": str(TARGET_MODULE_ID),
            "link_field_id": str(cr_link_id), "values": [],
        }],
    )

    db = _Session(
        fields=fields, automations=[r_ready, r_blocked_calc, r_blocked_mod], modules=modules
    )

    repair.clear_repairs(db)

    assert r_ready.repair is None
    assert r_ready.enabled is False
    assert r_blocked_calc.repair == {"reason": "field_closed", "field_id": str(take_home_id)}
    assert r_blocked_mod.repair == {"reason": "module_closed", "field_id": str(cr_link_id)}

    modules[1].is_deleted = False
    repair.clear_repairs(db)
    assert r_blocked_mod.repair is None
    assert r_blocked_mod.enabled is False


def test_publication_repair_changes_and_finish_support_automation_and_guard_kinds() -> None:
    """AC-20: publication_repair_changes emits kind='automation' and _finish handles it."""

    repair = _calc_repair()
    tax_id, rule_id = uuid7(), uuid7()
    tax = _field(tax_id, "Tax", position=0)
    rule = _rule(rule_id, "Tax alert", when_kind="field-changed", when_field_id=tax_id)
    guard = ModuleGuard(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, added_by_department_id=DEPT_ID,
        name="Tax positive", kind="condition", severity="refuse", match="all",
        conditions=[{"left": f"{{f:{tax_id}}}", "operator": "<", "right": {"literal": 0}}],
        message="No negative tax", enabled=True, position=0, is_deleted=False,
    )
    db = _Session(fields=[tax], automations=[rule], guards=[guard])
    changes = [PublicationChange(kind="field", action="close", sandbox_id="f-tax", label="Tax")]
    bindings = {
        "field": {
            "f-tax": SandboxBinding(
                org_id=ORG_ID, kind="field", sandbox_id="f-tax", field_id=tax_id
            )
        },
        "relationship": {},
        "module": {},
    }

    repairs = repair.publication_repair_changes(db, changes, bindings)

    assert {(c.kind, c.action, c.sandbox_id, c.label) for c in repairs} == {
        ("guard", "needs_repair", str(guard.id), "Tax positive"),
        ("automation", "needs_repair", str(rule_id), "Tax alert"),
    }

    plan = _finish([*changes, *repairs], [])
    assert plan.counts.fields == 1
    assert any(c.kind == "automation" and c.action == "needs_repair" for c in plan.changes)


def test_automation_repair_queries_carry_explicit_organization_filter() -> None:
    """All Automation and Module queries in repair hooks carry an explicit org_id filter."""

    repair = _calc_repair()
    tax_id, cr_link_id = uuid7(), uuid7()
    tax = _field(tax_id, "Tax", position=0)
    rule = _rule(
        uuid7(), "Create rule", repair={"reason": "field_closed", "field_id": str(tax_id)},
        enabled=False,
        actions=[{
            "kind": "create_record", "module_id": str(TARGET_MODULE_ID),
            "link_field_id": str(cr_link_id), "values": [],
        }],
    )
    db = _Session(fields=[tax], automations=[rule], modules=[_module(MODULE_ID, "Paylist")])

    repair.repair_impacts(db, {tax_id}, set(), set())
    repair.clear_repairs(db)

    assert len(db.statements) >= 4
    for statement in db.statements:
        compiled = str(statement.compile())
        where_clause = (
            re.split(r"\sWHERE\s", compiled, maxsplit=1)[-1]
            if re.search(r"\sWHERE\s", compiled)
            else ""
        )
        assert "org_id" in where_clause, f"Missing explicit org_id filter in: {compiled}"

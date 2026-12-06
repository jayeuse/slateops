"""Unit tests for automation template rendering (no DB, AC-E11)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.systems.sandbox.automations import templates as tpl_mod
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.display import (
    UNAVAILABLE_OPTION,
    UNAVAILABLE_USER,
    FieldDisplayResolver,
)

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f6001")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f6002")
RECEIVABLE_ID = UUID("018f0000-0000-7000-8000-0000000f6003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    module_id: UUID = PAYLIST_ID,
    deleted: bool = False,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=deleted,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        created_at=NOW,
        updated_at=NOW,
    )


class _StubDisplay:
    def __init__(self, options: dict[str, dict[str, str]], users: dict[str, str]) -> None:
        self.options = options
        self.users = users

    def label(self, field: Field, value: Any) -> str:
        if field.type == FieldType.SELECT or (
            field.type == FieldType.CALCULATED and field.config.get("result_type") == "select"
        ):
            return self.options.get(str(field.id), {}).get(str(value), UNAVAILABLE_OPTION)
        if field.type == FieldType.USER or (
            field.type == FieldType.CALCULATED and field.config.get("result_type") == "user"
        ):
            return self.users.get(str(value), UNAVAILABLE_USER)
        return str(value)


def test_render_template_formats_own_and_linked_display_values() -> None:
    emp_id = uuid7()
    status_id = uuid7()
    owner_id = uuid7()
    salary_id = uuid7()
    bonus_id = uuid7()
    date_id = uuid7()
    link_id = uuid7()
    budget_id = uuid7()
    dept_status_id = uuid7()
    owner_uid = uuid7()

    own_fields = {
        emp_id: _field(emp_id, "Employee", FieldType.TEXT),
        status_id: _field(
            status_id,
            "Status",
            FieldType.SELECT,
            config={"options": [{"id": "opt_app", "label": "Approved"}]},
        ),
        owner_id: _field(owner_id, "Owner", FieldType.USER),
        salary_id: _field(salary_id, "Salary", FieldType.NUMBER),
        bonus_id: _field(
            bonus_id,
            "Bonus",
            FieldType.CALCULATED,
            config={"kind": "formula", "result_type": "decimal"},
        ),
        date_id: _field(date_id, "Pay Date", FieldType.DATE),
        link_id: _field(
            link_id,
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
        ),
    }
    linked_fields = {
        budget_id: _field(budget_id, "Budget", FieldType.DECIMAL, module_id=RECEIVABLE_ID),
        dept_status_id: _field(
            dept_status_id,
            "State",
            FieldType.SELECT,
            module_id=RECEIVABLE_ID,
            config={"options": [{"id": "open", "label": "Open"}]},
        ),
    }
    own_display = _StubDisplay(
        options={str(status_id): {"opt_app": "Approved"}},
        users={str(owner_uid): "Mara Rivera"},
    )
    linked_display = _StubDisplay(
        options={str(dept_status_id): {"open": "Open"}},
        users={},
    )

    text = (
        f"{{f:{emp_id}}} ({{f:{owner_id}}}) -> {{f:{status_id}}}: "
        f"salary={{f:{salary_id}}}, bonus={{f:{bonus_id}}}, date={{f:{date_id}}}, "
        f"budget={{l:{link_id}:out:{budget_id}}}, state={{l:{link_id}:out:{dept_status_id}}}"
    )
    rendered = tpl_mod.render_template(
        text,
        own_data={
            str(emp_id): "@channel Ada",
            str(status_id): "opt_app",
            str(owner_id): str(owner_uid),
            str(salary_id): 1250,
            str(date_id): "2026-12-06",
        },
        own_fields_by_id=own_fields,
        own_calculated={str(bonus_id): Decimal("150.00")},
        own_display=cast(FieldDisplayResolver, own_display),
        linked={
            link_id: (
                {str(budget_id): "5000.5", str(dept_status_id): "open"},
                linked_fields,
                {},
                cast(FieldDisplayResolver, linked_display),
            )
        },
    )

    assert rendered == (
        "@channel Ada (Mara Rivera) -> Approved: "
        "salary=1250, bonus=150, date=2026-12-06, budget=5000.5, state=Open"
    )


@pytest.mark.parametrize(
    ("template_fn", "expected"),
    [
        pytest.param(lambda ids: f"Hi {{f:{ids['missing']}}}!", "Hi !", id="missing-value"),
        pytest.param(lambda ids: f"Old {{f:{ids['deleted']}}}!", "Old !", id="deleted-field"),
        pytest.param(lambda ids: f"Fix {{f:{ids['repaired']}}}!", "Fix !", id="repaired-field"),
        pytest.param(
            lambda ids: f"Link {{l:{ids['unlinked']}:out:{ids['target']}}}!",
            "Link !",
            id="missing-linked-record",
        ),
        pytest.param(
            lambda ids: f"Rel {{f:{ids['link']}}}!",
            "Rel !",
            id="relationship-token-empty",
        ),
    ],
)
def test_render_template_renders_empty_for_missing_or_unavailable_tokens(
    template_fn: Any, expected: str
) -> None:
    missing_id = uuid7()
    deleted_id = uuid7()
    repaired_id = uuid7()
    link_id = uuid7()
    unlinked_id = uuid7()
    target_id = uuid7()

    own_fields = {
        missing_id: _field(missing_id, "Missing", FieldType.TEXT),
        deleted_id: _field(deleted_id, "Deleted", FieldType.TEXT, deleted=True),
        repaired_id: _field(
            repaired_id,
            "Broken",
            FieldType.CALCULATED,
            config={
                "kind": "formula",
                "result_type": "decimal",
                "repair": {"reason": "field_closed"},
            },
        ),
        link_id: _field(
            link_id,
            "Link",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
        ),
    }
    ids = {
        "missing": missing_id,
        "deleted": deleted_id,
        "repaired": repaired_id,
        "link": link_id,
        "unlinked": unlinked_id,
        "target": target_id,
    }
    rendered = tpl_mod.render_template(
        template_fn(ids),
        own_data={str(deleted_id): "still there"},
        own_fields_by_id=own_fields,
        own_calculated={str(repaired_id): "99"},
        linked={},
    )
    assert rendered == expected


def test_render_template_truncates_to_max_length_and_falls_back_for_select_and_user() -> None:
    sel_id = uuid7()
    user_id = uuid7()
    text_id = uuid7()
    uid = uuid7()

    fields = {
        sel_id: _field(
            sel_id,
            "Status",
            FieldType.SELECT,
            config={"options": [{"id": "s1", "label": "Pending"}]},
        ),
        user_id: _field(user_id, "Assignee", FieldType.USER),
        text_id: _field(text_id, "Notes", FieldType.TEXT),
    }
    rendered = tpl_mod.render_template(
        f"{{f:{sel_id}}} / {{f:{user_id}}} / {{f:{text_id}}}",
        own_data={
            str(sel_id): "s1",
            str(user_id): str(uid),
            str(text_id): "X" * 50,
        },
        own_fields_by_id=fields,
        own_display=None,
        max_length=35,
    )
    assert rendered == f"Pending / {UNAVAILABLE_USER} / XXXXXXX"[:35]
    assert len(rendered) == 35
    # Invalid syntax falls back safely to truncated raw text; unknown tokens render fallback.
    assert tpl_mod.render_template("{bad", own_data={}, own_fields_by_id={}, max_length=3) == "{ba"
    assert (
        tpl_mod.render_template(
            f"{{f:{sel_id}}}|{{bad:token}}|{{f:not-a-uuid}}",
            own_data={str(sel_id): "unknown"},
            own_fields_by_id=fields,
        )
        == f"{UNAVAILABLE_OPTION}||"
    )


def test_load_template_context_fetches_linked_records_calculated_and_display(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace
    from unittest.mock import Mock

    from sqlalchemy.orm import Session

    from app.systems.sandbox.records.models import Record
    from app.systems.sandbox.relationships.models import RelationshipEdge

    sel_id = uuid7()
    link_id = uuid7()
    target_calc_id = uuid7()
    target_sel_id = uuid7()
    target_rec_id = uuid7()
    rec_id = uuid7()

    own_fields = {
        sel_id: _field(
            sel_id,
            "Status",
            FieldType.SELECT,
            config={"options": [{"id": "ok", "label": "OK"}]},
        ),
        link_id: _field(
            link_id,
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
        ),
    }
    target_fields = [
        _field(
            target_calc_id,
            "Total",
            FieldType.CALCULATED,
            module_id=RECEIVABLE_ID,
            config={"kind": "formula", "result_type": "decimal"},
        ),
        _field(
            target_sel_id,
            "State",
            FieldType.SELECT,
            module_id=RECEIVABLE_ID,
            config={"options": [{"id": "open", "label": "Open"}]},
        ),
    ]
    edge = RelationshipEdge(
        id=uuid7(),
        org_id=ORG_ID,
        field_id=link_id,
        source_record_id=rec_id,
        target_record_id=target_rec_id,
        is_deleted=False,
    )
    target_rec = Record(
        id=target_rec_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        data={str(target_sel_id): "open"},
    )
    rec = Record(
        id=rec_id,
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        data={str(sel_id): "ok"},
    )

    scalars_results = iter([[edge], [target_rec], target_fields])
    db = Mock(spec=Session)
    db.scalars.side_effect = lambda *_a, **_kw: SimpleNamespace(all=lambda: next(scalars_results))
    monkeypatch.setattr(
        tpl_mod.settle_effects,
        "calculated_values",
        lambda *_a, **_kw: {target_rec_id: {str(target_calc_id): "42.5"}},
    )
    # Department reach has its own unit tests (test_rule_reach_unit.py).
    monkeypatch.setattr(tpl_mod, "keep_same_department", lambda _db, _source, found: found)

    template = (
        f"{{f:{sel_id}}} -> {{l:{link_id}:out:{target_calc_id}}} "
        f"({{l:{link_id}:out:{target_sel_id}}})"
    )
    own_display, linked = tpl_mod.load_template_context(db, rec, own_fields, [template])
    assert own_display is not None
    assert link_id in linked
    rendered = tpl_mod.render_template(
        template,
        own_data=rec.data,
        own_fields_by_id=own_fields,
        own_display=own_display,
        linked=linked,
    )
    assert rendered == "OK -> 42.5 (Open)"

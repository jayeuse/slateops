"""Every pack automation must be valid for the create-automation API (TR-12).

The sample engine creates the pack rules through POST
``/api/modules/{module_id}/automations`` after the structure is published.
These tests prove, per pack, that each definition resolves to a body the
``AutomationCreateRequest`` schema accepts, starts off (no ``enabled`` key),
and references only modules, fields and option labels the pack declares.
"""

from __future__ import annotations

from datetime import date

import pytest

from app.systems.sandbox.automations.schemas import AutomationCreateRequest
from operations.sample.blueprint import SampleDataset, _option_id
from operations.sample.packs import automation_kit
from operations.sample.packs.automation_kit import PackAutomation, resolve_payload
from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.scenario import build_dataset

# Automations kept per pack after the weekly/daily schedule rules were dropped:
# school 7, clinic 7, nonprofit 9, local-government 7, fmcg-distributor 7,
# manufacturer 7, harbor 6.
EXPECTED_AUTOMATION_COUNTS = {
    "school": 7,
    "clinic": 7,
    "nonprofit": 9,
    "local_government": 7,
    "fmcg_distributor": 7,
    "manufacturer": 7,
    "harbor": 6,
}

EXPECTED_DROPPED_SCHEDULES = {
    "school": ("weekly-maintenance-review",),
    "clinic": ("weekly-maintenance-review",),
    "nonprofit": ("weekly-payment-run",),
    "local_government": ("weekly-materials-hold-review",),
    "fmcg_distributor": ("weekly-a-item-count",),
    "manufacturer": ("weekly-parts-review",),
    "harbor": ("daily-stock-review", "weekly-maintenance-review"),
}


def _rules(pack_key: str) -> tuple[PackAutomation, ...]:
    from operations.sample.packs.clinic import automations as clinic
    from operations.sample.packs.fmcg_distributor import automations as fmcg_distributor
    from operations.sample.packs.harbor import automations as harbor
    from operations.sample.packs.local_government import automations as local_government
    from operations.sample.packs.manufacturer import automations as manufacturer
    from operations.sample.packs.nonprofit import automations as nonprofit
    from operations.sample.packs.school import automations as school

    modules = {
        "school": school,
        "clinic": clinic,
        "nonprofit": nonprofit,
        "local_government": local_government,
        "fmcg_distributor": fmcg_distributor,
        "manufacturer": manufacturer,
        "harbor": harbor,
    }
    return modules[pack_key].AUTOMATIONS


def _dataset(pack_key: str) -> SampleDataset:
    return build_dataset(
        "small", 42, anchor_date=date(2026, 9, 29), organization=get_pack(pack_key)
    )


@pytest.mark.parametrize("pack_key", pack_keys())
def test_pack_automations_are_valid_create_requests_created_off(pack_key: str) -> None:
    pack = get_pack(pack_key)
    dataset = _dataset(pack_key)
    rules = _rules(pack_key)

    assert len(rules) == EXPECTED_AUTOMATION_COUNTS[pack_key]
    assert {rule.key for rule in rules} == set(pack.generators.automation_keys)
    assert not any(key in EXPECTED_DROPPED_SCHEDULES[pack_key] for key in rules)

    modules = {module.key: module for module in pack.catalog.modules}
    for rule in rules:
        assert rule.module_key in modules, rule.key
        fields = {field.key: field for field in modules[rule.module_key].fields}
        assert rule.action_field_key in fields, rule.key
        for field_key, _operator, value in rule.conditions:
            assert field_key in fields, rule.key
            if isinstance(value, str):
                assert value in (fields[field_key].options or ()), rule.key
        if rule.when[0] in ("changed", "threshold"):
            assert rule.when[1] in fields, rule.key
        if isinstance(rule.action_value, str):
            assert rule.action_value in (fields[rule.action_field_key].options or ()), rule.key

        payload = resolve_payload(rule, pack, dataset.seed, dataset.field_ids)
        AutomationCreateRequest.model_validate(payload)
        assert "enabled" not in payload
        assert payload["when_kind"] in (
            "record-created", "field-changed", "threshold-crossed",
        )
        assert payload["actions"] and all(
            action["kind"] == "set_field" for action in payload["actions"]
        )


def test_automation_kit_resolves_select_options_to_live_ids() -> None:
    pack = get_pack("local_government")
    dataset = _dataset("local_government")
    rule = next(
        item for item in _rules("local_government") if item.key == "drainage-request-priority"
    )

    payload = resolve_payload(rule, pack, dataset.seed, dataset.field_ids)

    assert payload["when_kind"] == "record-created"
    assert payload["match"] == "any"
    assert len(payload["conditions"]) == 2
    expected_option = _option_id(
        dataset.seed, "service_requests", "priority", "High", pack,
    )
    assert payload["actions"][0]["value"] == {"literal": expected_option}
    validated = AutomationCreateRequest.model_validate(payload)
    assert validated.match == "any"


def test_kit_rejects_an_unknown_when_shape() -> None:
    pack = get_pack("school")
    dataset = _dataset("school")
    bad = automation_kit.PackAutomation(
        key="bad", name="Bad", module_key="students", when=("weekly",),
        action_field_key="fee_required",
    )
    with pytest.raises(ValueError, match="Unknown automation when"):
        resolve_payload(bad, pack, dataset.seed, dataset.field_ids)

"""Shared shape for sample-pack automation definitions (trigger removal T4).

Each pack declares its kept rules as data: module and field keys plus option
labels, never live ids. Population resolves the same definitions twice: once
against the generated document (offline candidate checks) and once against
the published live ids (the OpenView create-automation API). A plain string
value names a Select option label; booleans and numbers are literals.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from operations.sample.blueprint import _option_id
from operations.sample.packs.interface import OrganizationPack


@dataclass(frozen=True)
class PackAutomation:
    """One kept pack rule as an automation definition."""

    key: str
    name: str
    module_key: str
    # ("created",) | ("changed", field_key) | ("threshold", field_key, operator, value)
    when: tuple[Any, ...]
    match: str = "all"
    # Each condition is (field_key, operator, value).
    conditions: tuple[tuple[str, str, Any], ...] = ()
    action_field_key: str = ""
    action_value: Any = True


@dataclass(frozen=True)
class ResolvedPackAutomation:
    """One automation with live-or-document ids, ready for the create route."""

    key: str
    module_key: str
    payload: dict[str, Any]


def _literal(
    organization: OrganizationPack,
    seed: int,
    module_key: str,
    field_key: str,
    value: Any,
) -> Any:
    if isinstance(value, str):
        return _option_id(seed, module_key, field_key, value, organization)
    return value


def resolve_payload(
    rule: PackAutomation,
    organization: OrganizationPack,
    seed: int,
    field_ids: Mapping[str, Mapping[str, str]],
) -> dict[str, Any]:
    """Build the AutomationCreateRequest body for one rule (module id stays out)."""
    module_fields = field_ids[rule.module_key]
    payload: dict[str, Any] = {"name": rule.name, "match": rule.match}
    kind = rule.when[0]
    if kind == "created":
        payload["when_kind"] = "record-created"
    elif kind == "changed":
        payload["when_kind"] = "field-changed"
        payload["when_field_id"] = module_fields[rule.when[1]]
    elif kind == "threshold":
        _field_key, operator, value = rule.when[1], rule.when[2], rule.when[3]
        field_id = module_fields[_field_key]
        payload["when_kind"] = "threshold-crossed"
        payload["when_field_id"] = field_id
        payload["when_condition"] = {
            "left": f"{{f:{field_id}}}",
            "operator": operator,
            "right": {
                "literal": _literal(organization, seed, rule.module_key, _field_key, value)
            },
        }
    else:
        raise ValueError(f"Unknown automation when kind for {rule.key}")
    payload["conditions"] = [
        {
            "left": f"{{f:{module_fields[field_key]}}}",
            "operator": operator,
            "right": {
                "literal": _literal(organization, seed, rule.module_key, field_key, value)
            },
        }
        for field_key, operator, value in rule.conditions
    ]
    payload["actions"] = [
        {
            "kind": "set_field",
            "field_id": module_fields[rule.action_field_key],
            "value": {
                "literal": _literal(
                    organization, seed, rule.module_key, rule.action_field_key,
                    rule.action_value,
                )
            },
        }
    ]
    return payload


def resolve_automations(
    rules: tuple[PackAutomation, ...],
    organization: OrganizationPack,
    seed: int,
    field_ids: Mapping[str, Mapping[str, str]],
) -> list[ResolvedPackAutomation]:
    """Resolve every rule against one id mapping (document or published live ids)."""
    return [
        ResolvedPackAutomation(
            rule.key, rule.module_key,
            resolve_payload(rule, organization, seed, field_ids),
        )
        for rule in rules
    ]


def automation_module_map(rules: tuple[PackAutomation, ...]) -> dict[str, str]:
    """Map each automation key to its module key."""
    return {rule.key: rule.module_key for rule in rules}

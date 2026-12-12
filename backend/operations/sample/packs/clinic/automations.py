"""Clinic automations created through the OpenView create-automation API.

Seven kept rules; the weekly maintenance review had no automation equivalent
(time spec excludes schedules that act on every record) and was dropped.

The research's create-record automations become a flag on the same record plus
a planned human step (plan rule 5): a finished visit is flagged ready to claim
and a claims specialist creates the claim; a fridge excursion flags an incident
report that the quality officer files; a lot below 20 flags a reorder; a
device out of service flags a work order.
"""

from __future__ import annotations

from typing import Any

from operations.sample.blueprint import SampleDataset, _option_id
from operations.sample.packs.automation_kit import (
    PackAutomation,
    ResolvedPackAutomation,
    resolve_automations,
)
from operations.sample.packs.interface import OrganizationPack
from operations.sample.population.run import SamplePopulationError

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="critical-result-callback",
        name="Flag a critical result for a call-back",
        module_key="lab_results",
        when=("created",),
        conditions=(("flag", "=", "Critical high"),),
        action_field_key="callback_required",
    ),
    PackAutomation(
        key="fridge-excursion-incident",
        name="Flag a fridge excursion for an incident report",
        module_key="temperature_logs",
        when=("created",),
        conditions=(("max_c", ">", 8),),
        action_field_key="incident_required",
    ),
    PackAutomation(
        key="severe-incident-root-cause",
        name="Flag a severe incident for root-cause analysis",
        module_key="incident_reports",
        when=("created",),
        conditions=(("harm", "=", "Severe"),),
        action_field_key="rca_required",
    ),
    PackAutomation(
        key="finished-visit-ready-to-claim",
        name="Mark a finished visit ready to claim",
        module_key="encounters",
        when=("changed", "status"),
        conditions=(("status", "=", "Finished"),),
        action_field_key="claim_required",
    ),
    PackAutomation(
        key="denied-claim-work-queue",
        name="Send a denied claim to the denials queue",
        module_key="claims",
        when=("changed", "status"),
        conditions=(("status", "=", "Denied"),),
        action_field_key="denial_queue",
    ),
    PackAutomation(
        key="low-lot-reorder",
        name="Flag a lot below 20 units for reorder",
        module_key="stock_lots",
        when=("threshold", "qty_on_hand", "<", 20),
        conditions=(("qty_on_hand", "<", 20),),
        action_field_key="reorder_required",
    ),
    PackAutomation(
        key="device-out-of-service-work-order",
        name="Flag a device out of service for a work order",
        module_key="equipment",
        when=("changed", "status"),
        conditions=(("status", "=", "Out of service"),),
        action_field_key="work_order_required",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:3]
PATCH_KEYS = AUTOMATION_KEYS[3:]
DROPPED_SCHEDULE_KEYS = ("weekly-maintenance-review",)

# Record, field and new value: each record starts in a state the change moves out of.
_MUTATIONS: dict[str, tuple[str, str, str | int]] = {
    "finished-visit-ready-to-claim": ("encounters:000003", "status", "Finished"),
    "denied-claim-work-queue": ("claims:000003", "status", "Denied"),
    "low-lot-reorder": ("stock_lots:000003", "qty_on_hand", 12),
    "device-out-of-service-work-order": ("equipment:000004", "status", "Out of service"),
}


def build_automations(
    organization: OrganizationPack,
    seed: int,
    field_ids: dict[str, dict[str, str]] | Any,
) -> list[ResolvedPackAutomation]:
    """Resolve every kept rule against one id mapping (document or live ids)."""
    return resolve_automations(AUTOMATIONS, organization, seed, field_ids)


def automation_mutation(dataset: SampleDataset, key: str) -> tuple[str, str, Any]:
    """The record, live field key and new value that exercises one patch rule."""
    if key not in _MUTATIONS:
        raise SamplePopulationError("Unknown Clinic automation mutation")
    logical_id, field_key, value = _MUTATIONS[key]
    module_key = logical_id.split(":", maxsplit=1)[0]
    if field_key == "status":
        return logical_id, field_key, _option_id(
            dataset.seed, module_key, field_key, str(value), dataset.organization
        )
    return logical_id, field_key, value

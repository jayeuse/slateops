"""City government automations created through the OpenView create-automation API.

Seven kept rules; the weekly materials review had no automation equivalent
(time spec excludes schedules that act on every record) and was dropped.

The research's create-record automations become a flag on the same record plus
a planned human step (plan rule 5): an assessed application is flagged for an
order of payment that the assessor issues; a failed inspection flags a notice
the inspector drafts; an ordinance approved on third reading flags the
transmittal the clerk sends to the mayor.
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

COMPETITIVE_BIDDING_ABC = 2_000_000  # Above the small value cap of a first-class city.

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="drainage-request-priority",
        name="Raise drainage and flooding requests to high priority",
        module_key="service_requests",
        when=("created",),
        match="any",
        conditions=(
            ("service_type", "=", "Clogged drainage or canal"),
            ("service_type", "=", "Street flooding"),
        ),
        action_field_key="priority",
        action_value="High",
    ),
    PackAutomation(
        key="failed-inspection-notice",
        name="Flag a failed inspection for a notice of violation",
        module_key="business_inspections",
        when=("created",),
        conditions=(("status", "=", "Failed"),),
        action_field_key="notice_required",
    ),
    PackAutomation(
        key="delayed-registration-posting",
        name="Flag a delayed registration for the 10-day posting",
        module_key="civil_registry",
        when=("created",),
        conditions=(("timeliness", "=", "Delayed"),),
        action_field_key="posting_required",
    ),
    PackAutomation(
        key="assessed-application-payment-order",
        name="Flag an assessed application for its order of payment",
        module_key="permit_applications",
        when=("changed", "status"),
        conditions=(("status", "=", "Assessed"),),
        action_field_key="oop_required",
    ),
    PackAutomation(
        key="complex-permit-sla-breach",
        name="Mark a complex permit past 7 working days as breached",
        module_key="building_permits",
        when=("threshold", "days_pending", ">", 7),
        conditions=(
            ("days_pending", ">", 7),
            ("complexity", "=", "Complex"),
        ),
        action_field_key="sla_flag",
        action_value="Breached",
    ),
    PackAutomation(
        key="large-request-competitive-bidding",
        name="Recommend competitive bidding above the small value cap",
        module_key="purchase_requests",
        when=("threshold", "abc_amount", ">=", COMPETITIVE_BIDDING_ABC),
        conditions=(("abc_amount", ">=", COMPETITIVE_BIDDING_ABC),),
        action_field_key="recommended_mode",
        action_value="Competitive bidding",
    ),
    PackAutomation(
        key="third-reading-transmittal",
        name="Flag a measure approved on third reading for transmittal",
        module_key="legislative_measures",
        when=("changed", "status"),
        conditions=(("status", "=", "Approved on third reading"),),
        action_field_key="transmittal_required",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:3]
PATCH_KEYS = AUTOMATION_KEYS[3:]
DROPPED_SCHEDULE_KEYS = ("weekly-materials-hold-review",)

# Record, field and new value: each record starts in a state the change moves out of.
_MUTATIONS: dict[str, tuple[str, str, str | int]] = {
    "assessed-application-payment-order": ("permit_applications:000003", "status", "Assessed"),
    "complex-permit-sla-breach": ("building_permits:000003", "days_pending", 9),
    "large-request-competitive-bidding": ("purchase_requests:000003", "abc_amount", 2_400_000),
    "third-reading-transmittal": (
        "legislative_measures:000003", "status", "Approved on third reading",
    ),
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
        raise SamplePopulationError("Unknown city government automation mutation")
    logical_id, field_key, value = _MUTATIONS[key]
    module_key = logical_id.split(":", maxsplit=1)[0]
    if field_key == "status":
        return logical_id, field_key, _option_id(
            dataset.seed, module_key, field_key, str(value), dataset.organization
        )
    return logical_id, field_key, value

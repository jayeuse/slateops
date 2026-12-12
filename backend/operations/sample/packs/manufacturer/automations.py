"""Sauce plant automations created through the OpenView create-automation API.

Seven kept rules; the weekly parts review had no automation equivalent (time
spec excludes schedules that act on every record) and was dropped.

The research's create-record automations become a flag on the same record plus
a planned human step (plan rule 5): a rejected receipt flags the NCR a QA
technician opens; a critical NCR flags the CAPA the QA manager opens; a
breakdown of 30 minutes or more flags the corrective work order the maintenance
planner raises. The pH rule publishes as it is.
"""

from __future__ import annotations

from typing import Any

from operations.sample.blueprint import SampleDataset
from operations.sample.packs.automation_kit import (
    PackAutomation,
    ResolvedPackAutomation,
    resolve_automations,
)
from operations.sample.packs.interface import OrganizationPack
from operations.sample.population.run import SamplePopulationError

PH_ACTION_LIMIT = 4.4  # Below the 4.6 legal limit for acidified foods (research §6).
OEE_REVIEW = 55
REORDER_TOTES = 6
VARIANCE_REVIEW = 500
BREAKDOWN_MINUTES = 30

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="rejected-lot-ncr",
        name="Flag a rejected receipt for an NCR",
        module_key="material_lots",
        when=("created",),
        conditions=(("status", "=", "Rejected"),),
        action_field_key="ncr_required",
    ),
    PackAutomation(
        key="critical-ncr-capa",
        name="Flag a critical nonconformance for a CAPA",
        module_key="ncrs",
        when=("created",),
        conditions=(("severity", "=", "Critical"),),
        action_field_key="capa_required",
    ),
    PackAutomation(
        key="breakdown-work-order",
        name="Flag a breakdown of 30 minutes or more for a work order",
        module_key="downtime_events",
        when=("created",),
        conditions=(
            ("loss_category", "=", "Breakdown"),
            ("duration_min", ">=", BREAKDOWN_MINUTES),
        ),
        action_field_key="mwo_required",
    ),
    PackAutomation(
        key="batch-ph-qa-hold",
        name="Put a batch above pH 4.40 on QA hold",
        module_key="batch_records",
        when=("threshold", "equilibrium_ph", ">", PH_ACTION_LIMIT),
        conditions=(("equilibrium_ph", ">", PH_ACTION_LIMIT),),
        action_field_key="status",
        action_value="QA hold",
    ),
    PackAutomation(
        key="low-oee-review",
        name="Flag a shift below 55% OEE for review",
        module_key="shift_reports",
        when=("threshold", "oee_pct", "<", OEE_REVIEW),
        conditions=(("oee_pct", "<", OEE_REVIEW),),
        action_field_key="needs_review",
    ),
    PackAutomation(
        key="paste-tote-reorder",
        name="Flag paste totes below 6 on hand for reorder",
        module_key="materials",
        when=("threshold", "on_hand", "<", REORDER_TOTES),
        conditions=(
            ("on_hand", "<", REORDER_TOTES),
            ("uom", "=", "tote"),
        ),
        action_field_key="reorder_needed",
    ),
    PackAutomation(
        key="price-variance-exception",
        name="Send a price variance over $500 to match review",
        module_key="supplier_invoices",
        when=("threshold", "price_variance", ">", VARIANCE_REVIEW),
        conditions=(("price_variance", ">", VARIANCE_REVIEW),),
        action_field_key="match_exception",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:3]
PATCH_KEYS = AUTOMATION_KEYS[3:]
DROPPED_SCHEDULE_KEYS = ("weekly-parts-review",)

# Record, field and new value: each record starts in a state the change moves out of.
_MUTATIONS: dict[str, tuple[str, str, str | int | float]] = {
    "batch-ph-qa-hold": ("batch_records:000003", "equilibrium_ph", 4.47),
    "low-oee-review": ("shift_reports:000003", "oee_pct", 48.5),
    "paste-tote-reorder": ("materials:000003", "on_hand", 4),
    "price-variance-exception": ("supplier_invoices:000003", "price_variance", 812.4),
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
        raise SamplePopulationError("Unknown sauce plant automation mutation")
    logical_id, field_key, value = _MUTATIONS[key]
    return logical_id, field_key, value

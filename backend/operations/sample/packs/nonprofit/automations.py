"""Nonprofit automations created through the OpenView create-automation API.

Nine kept rules; the weekly payment run had no automation equivalent (time
spec excludes schedules that act on every record) and was dropped.

The research's create-record automations become a flag on the same record plus
a planned human step (plan rule 5): a newly awarded grant is flagged for fund
setup and the grants accountant opens the Fund; a disputed distribution flags
a feedback case that the accountability officer logs.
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
from operations.sample.packs.nonprofit.catalog_fields import AWARDED, SAFEGUARDING
from operations.sample.population.run import SamplePopulationError

MAJOR_GIFT = 50_000  # Pesos: the Executive Director calls to thank the donor.
THREE_QUOTES = 50_000  # Pesos: the procurement manual asks for three quotations.

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="major-gift-thank-you-call",
        name="Ask the Executive Director to thank a major donor",
        module_key="donations",
        when=("created",),
        conditions=(("amount", ">=", MAJOR_GIFT),),
        action_field_key="major_gift_call",
    ),
    PackAutomation(
        key="missing-consent-follow-up",
        name="Follow up a registration without consent",
        module_key="beneficiaries",
        when=("created",),
        conditions=(("consent_recorded", "=", False),),
        action_field_key="consent_followup",
    ),
    PackAutomation(
        key="safeguarding-referral",
        name="Refer a safeguarding concern to the focal point",
        module_key="feedback_cases",
        when=("created",),
        conditions=(("category", "=", SAFEGUARDING),),
        action_field_key="restricted_handling",
    ),
    PackAutomation(
        key="off-track-result",
        name="Flag a result below 70% of target",
        module_key="indicator_results",
        when=("created",),
        conditions=(("pct_of_target", "<", 70),),
        action_field_key="off_track",
    ),
    PackAutomation(
        key="three-quotes-needed",
        name="Ask for three quotes on a large request",
        module_key="purchase_requests",
        when=("created",),
        conditions=(("estimated_cost", ">=", THREE_QUOTES),),
        action_field_key="three_quotes",
    ),
    PackAutomation(
        key="grant-awarded-fund-setup",
        name="Flag a newly awarded grant for fund setup",
        module_key="grant_awards",
        when=("changed", "status"),
        conditions=(("status", "=", AWARDED),),
        action_field_key="fund_setup",
    ),
    PackAutomation(
        key="budget-line-overspend",
        name="Alert when a budget line passes 90% spent",
        module_key="budget_lines",
        when=("threshold", "burn_rate", ">=", 90),
        conditions=(("burn_rate", ">=", 90),),
        action_field_key="overspend_alert",
    ),
    PackAutomation(
        key="disputed-distribution-feedback",
        name="Flag a disputed distribution for a feedback case",
        module_key="assistance",
        when=("changed", "status"),
        conditions=(("status", "=", "Disputed"),),
        action_field_key="feedback_required",
    ),
    PackAutomation(
        key="advance-ready-to-close",
        name="Flag a fully liquidated advance for closing",
        module_key="cash_advances",
        when=("threshold", "balance", "<=", 0),
        conditions=(("balance", "<=", 0),),
        action_field_key="ready_to_close",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:5]
PATCH_KEYS = AUTOMATION_KEYS[5:]
DROPPED_SCHEDULE_KEYS = ("weekly-payment-run",)

# Record, field and new value: each record starts in a state the change moves out of.
_MUTATIONS: dict[str, tuple[str, str, str | int]] = {
    "grant-awarded-fund-setup": ("grant_awards:000004", "status", AWARDED),
    "budget-line-overspend": ("budget_lines:000004", "burn_rate", 93),
    "disputed-distribution-feedback": ("assistance:000004", "status", "Disputed"),
    "advance-ready-to-close": ("cash_advances:000004", "balance", 0),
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
        raise SamplePopulationError("Unknown Fairhaven automation mutation")
    logical_id, field_key, value = _MUTATIONS[key]
    module_key = logical_id.split(":", maxsplit=1)[0]
    if field_key == "status":
        return logical_id, field_key, _option_id(
            dataset.seed, module_key, field_key, str(value), dataset.organization
        )
    return logical_id, field_key, value

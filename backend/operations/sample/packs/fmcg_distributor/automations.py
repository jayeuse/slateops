"""Distributor automations created through the OpenView create-automation API.

Seven kept rules; the weekly A-item count review had no automation equivalent
(time spec excludes schedules that act on every record) and was dropped.

The research's create-record automations become a flag on the same record plus
a planned human step (plan rule 5): a receipt posted with a discrepancy is
flagged for a short-delivery claim that the claims officer files; an invoice 30
days past due is flagged for a follow-up that the collector logs. Status
changes stay with people, so rules set checkboxes only.
"""

from __future__ import annotations

from typing import Any

from operations.sample.blueprint import SampleDataset, _option_id
from operations.sample.packs.automation_kit import (
    PackAutomation,
    ResolvedPackAutomation,
    resolve_automations,
)
from operations.sample.packs.fmcg_distributor.catalog_fields import NEAR_EXPIRY
from operations.sample.packs.interface import OrganizationPack
from operations.sample.population.run import SamplePopulationError

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="large-credit-order-check",
        name="Flag a large credit order for a credit check",
        module_key="sales_orders",
        when=("created",),
        conditions=(
            ("order_total", ">=", 50_000),
            ("payment_terms", "!=", "Cash on delivery"),
        ),
        action_field_key="credit_check_required",
    ),
    PackAutomation(
        key="large-po-approval",
        name="Flag a purchase order of ₱500,000 or more for approval",
        module_key="purchase_orders",
        when=("created",),
        conditions=(("po_total", ">=", 500_000),),
        action_field_key="approval_required",
    ),
    PackAutomation(
        key="count-variance-recount",
        name="Flag a count variance over 2% for a recount",
        module_key="stock_counts",
        when=("created",),
        match="any",
        conditions=(
            ("variance_pct", ">", 2),
            ("variance_pct", "<", -2),
        ),
        action_field_key="recount_required",
    ),
    PackAutomation(
        key="receipt-discrepancy-claim",
        name="Flag a receipt posted with a discrepancy for a claim",
        module_key="goods_receipts",
        when=("changed", "status"),
        conditions=(("status", "=", "Posted with discrepancy"),),
        action_field_key="claim_required",
    ),
    PackAutomation(
        key="near-expiry-alert",
        name="Flag a lot that moves into near expiry",
        module_key="stock_lots",
        when=("changed", "expiry_band"),
        conditions=(("expiry_band", "=", NEAR_EXPIRY),),
        action_field_key="near_expiry_alert",
    ),
    PackAutomation(
        key="invoice-past-due-follow-up",
        name="Flag an invoice more than 30 days past due for a follow-up",
        module_key="sales_invoices",
        when=("threshold", "days_past_due", ">", 30),
        conditions=(("days_past_due", ">", 30),),
        action_field_key="followup_required",
    ),
    PackAutomation(
        key="van-cash-shortage",
        name="Flag a van tour short by more than ₱500 for review",
        module_key="route_tours",
        when=("threshold", "cash_variance", "<", -500),
        conditions=(("cash_variance", "<", -500),),
        action_field_key="variance_review",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:3]
PATCH_KEYS = AUTOMATION_KEYS[3:]
DROPPED_SCHEDULE_KEYS = ("weekly-a-item-count",)

# Record, field and new value: each record starts in a state the change moves out of.
_MUTATIONS: dict[str, tuple[str, str, str | int]] = {
    "receipt-discrepancy-claim": ("goods_receipts:000003", "status", "Posted with discrepancy"),
    "near-expiry-alert": ("stock_lots:000003", "expiry_band", NEAR_EXPIRY),
    "invoice-past-due-follow-up": ("sales_invoices:000004", "days_past_due", 34),
    "van-cash-shortage": ("route_tours:000003", "cash_variance", -1_250),
}
_CHOICES = frozenset({"status", "expiry_band"})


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
        raise SamplePopulationError("Unknown distributor automation mutation")
    logical_id, field_key, value = _MUTATIONS[key]
    module_key = logical_id.split(":", maxsplit=1)[0]
    if field_key in _CHOICES:
        return logical_id, field_key, _option_id(
            dataset.seed, module_key, field_key, str(value), dataset.organization
        )
    return logical_id, field_key, value

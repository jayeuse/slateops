"""Harbor automations created through the OpenView create-automation API.

Six kept rules; the daily stock review and the weekly maintenance review had
no automation equivalent (time spec excludes schedules that act on every
record) and were dropped.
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

AUTOMATIONS: tuple[PackAutomation, ...] = (
    PackAutomation(
        key="order-created-confirmation",
        name="Confirm qualified sales orders",
        module_key="sales_orders",
        when=("created",),
        conditions=(
            ("status", "=", "Draft"),
            ("total", ">=", 5_000),
        ),
        action_field_key="status",
        action_value="Confirmed",
    ),
    PackAutomation(
        key="urgent-request-created",
        name="Start urgent requests",
        module_key="service_requests",
        when=("created",),
        conditions=(
            ("status", "=", "Open"),
            ("priority", "=", "Urgent"),
        ),
        action_field_key="status",
        action_value="In progress",
    ),
    PackAutomation(
        key="quote-value-changed",
        name="Flag high value quotes",
        module_key="quotes",
        when=("changed", "total"),
        conditions=(("total", ">=", 5_000),),
        action_field_key="accepted",
    ),
    PackAutomation(
        key="work-order-state-changed",
        name="Mark work orders for follow-up",
        module_key="work_orders",
        when=("changed", "status"),
        match="any",
        conditions=(
            ("status", "=", "Scheduled"),
            ("status", "=", "Overdue"),
        ),
        action_field_key="follow_up",
    ),
    PackAutomation(
        key="large-invoice-threshold",
        name="Review large invoices",
        module_key="invoices",
        when=("threshold", "total", ">", 10_000),
        conditions=(("total", ">", 10_000),),
        action_field_key="review_required",
    ),
    PackAutomation(
        key="large-movement-threshold",
        name="Count large stock receipts",
        module_key="stock_movements",
        when=("threshold", "quantity", ">=", 20),
        conditions=(("quantity", ">=", 20),),
        action_field_key="cycle_count",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:2]
PATCH_KEYS = AUTOMATION_KEYS[2:6]
DROPPED_SCHEDULE_KEYS = ("daily-stock-review", "weekly-maintenance-review")


def build_automations(
    organization: OrganizationPack,
    seed: int,
    field_ids: dict[str, dict[str, str]] | Any,
) -> list[ResolvedPackAutomation]:
    """Resolve every kept rule against one id mapping (document or live ids)."""
    return resolve_automations(AUTOMATIONS, organization, seed, field_ids)


def automation_mutation(dataset: SampleDataset, key: str) -> tuple[str, str, Any]:
    """The record, live field key and new value that exercises one patch rule."""
    from operations.sample.population.automations import _module_defaults, _select_option_id

    if key == "quote-value-changed":
        sample = next(item for item in dataset.records if item.logical_id == "quotes:000001")
        current = sample.data.get(dataset.field_ids["quotes"]["total"], 0)
        if isinstance(current, bool) or not isinstance(current, (int, float)):
            raise SamplePopulationError("Quote automation input is not numeric")
        return sample.logical_id, "total", max(current + 1, 5_001)
    if key == "work-order-state-changed":
        sample = next(
            item for item in dataset.records if item.logical_id == "work_orders:000001"
        )
        current = sample.data.get(dataset.field_ids["work_orders"]["status"])
        target = _select_option_id(dataset, "work_orders", "status", "Scheduled")
        alternative = _select_option_id(dataset, "work_orders", "status", "Overdue")
        return sample.logical_id, "status", alternative if current == target else target
    if key == "large-invoice-threshold":
        total_key, status_key = "total", "status"
        defaults = _module_defaults(dataset, "invoices")
        total_id = dataset.field_ids["invoices"][total_key]
        status_id = dataset.field_ids["invoices"][status_key]
        cancelled = _select_option_id(dataset, "invoices", "status", "Cancelled")
        paid = _select_option_id(dataset, "invoices", "status", "Paid")
        for sample in dataset.records:
            if sample.module_key != "invoices" or sample.logical_id == "invoices:000001":
                continue
            total = sample.data.get(total_id, defaults.get(total_id))
            status = sample.data.get(status_id, defaults.get(status_id))
            if (
                isinstance(total, (int, float))
                and not isinstance(total, bool)
                and total <= 10_000
                and status not in {cancelled, paid}
            ):
                return sample.logical_id, total_key, 10_001
        raise SamplePopulationError("No non-cancelled open invoice exercises the threshold rule")
    if key == "large-movement-threshold":
        return "stock_movements:000001", "quantity", 20
    raise SamplePopulationError("Unknown record automation mutation")

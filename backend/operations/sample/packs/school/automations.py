"""School automations created through the OpenView create-automation API.

Seven kept rules; the weekly maintenance review had no automation equivalent
(time spec excludes schedules that act on every record) and was dropped.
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
        key="attendance-unexplained-parent-contact",
        name="Prepare an attendance contact",
        module_key="attendance_exceptions",
        when=("created",),
        conditions=(("attendance_code", "=", "N — Reason not yet established"),),
        action_field_key="parent_contact_required",
    ),
    PackAutomation(
        key="clinic-sent-home-attendance",
        name="Prepare a sent-home attendance record",
        module_key="clinic_visits",
        when=("created",),
        conditions=(("disposition", "=", "Sent home"),),
        action_field_key="attendance_required",
    ),
    PackAutomation(
        key="academic-alert-parent-contact",
        name="Prepare an academic alert contact",
        module_key="academic_alerts",
        when=("created",),
        conditions=(),
        action_field_key="parent_contact_required",
    ),
    PackAutomation(
        key="application-enrolled-student-required",
        name="Prepare an enrolled pupil record",
        module_key="applications",
        when=("changed", "status"),
        conditions=(("status", "=", "Enrolled"),),
        action_field_key="student_required",
    ),
    PackAutomation(
        key="attendance-five-day-guidance-required",
        name="Flag five-day attendance follow-up",
        module_key="attendance_exceptions",
        when=("threshold", "consecutive_days_absent", ">=", 5),
        conditions=(("consecutive_days_absent", ">=", 5),),
        action_field_key="guidance_required",
    ),
    PackAutomation(
        key="fee-assessment-past-due-collection-required",
        name="Prepare a past-due fee follow-up",
        module_key="fee_assessments",
        when=("changed", "status"),
        conditions=(("status", "=", "Past due"),),
        action_field_key="collection_required",
    ),
    PackAutomation(
        key="student-enrolled-fee-required",
        name="Prepare an enrolled pupil fee assessment",
        module_key="students",
        when=("changed", "status"),
        conditions=(("status", "=", "Enrolled"),),
        action_field_key="fee_required",
    ),
)

AUTOMATION_KEYS = tuple(rule.key for rule in AUTOMATIONS)
RECORD_CREATED_KEYS = AUTOMATION_KEYS[:3]
PATCH_KEYS = AUTOMATION_KEYS[3:]
DROPPED_SCHEDULE_KEYS = ("weekly-maintenance-review",)


def build_automations(
    organization: OrganizationPack,
    seed: int,
    field_ids: dict[str, dict[str, str]] | Any,
) -> list[ResolvedPackAutomation]:
    """Resolve every kept rule against one id mapping (document or live ids)."""
    return resolve_automations(AUTOMATIONS, organization, seed, field_ids)


def automation_mutation(dataset: SampleDataset, key: str) -> tuple[str, str, Any]:
    """The record, live field key and new value that exercises one patch rule."""
    seed, organization = dataset.seed, dataset.organization
    if key == "application-enrolled-student-required":
        return (
            "applications:000002",
            "status",
            _option_id(seed, "applications", "status", "Enrolled", organization),
        )
    if key == "attendance-five-day-guidance-required":
        return ("attendance_exceptions:000003", "consecutive_days_absent", 5)
    if key == "fee-assessment-past-due-collection-required":
        return (
            "fee_assessments:000003",
            "status",
            _option_id(seed, "fee_assessments", "status", "Past due", organization),
        )
    if key == "student-enrolled-fee-required":
        return (
            "students:000002",
            "status",
            _option_id(seed, "students", "status", "Enrolled", organization),
        )
    raise SamplePopulationError("Unknown School automation mutation")

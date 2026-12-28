"""Every Comms control journey operation is planned for the Harbor sample run."""

from datetime import date

import pytest

from operations.sample.controls.actions import plan_controls
from tests.operations.sample.sample_datasets import sample_dataset


@pytest.fixture(scope="module")
def planned_operations() -> frozenset[str]:
    dataset = sample_dataset("small", 83, date(2026, 10, 2), "harbor")
    return frozenset(
        str(row.values.get("operation")) for row in plan_controls(dataset)
    )


@pytest.mark.parametrize(
    "expected",
    [
        pytest.param({"access_grants_roundtrip"}, id="test_access_grant_journey_is_planned"),
        pytest.param(
            {"direct_candidates", "partner_direct_candidates"},
            id="test_both_organization_candidate_journeys_are_planned",
        ),
        pytest.param(
            {"configuration_roundtrip", "partner_configuration_roundtrip"},
            id="test_both_organization_configuration_journeys_are_planned",
        ),
        pytest.param(
            {"jobs_roundtrip", "partner_jobs_roundtrip"},
            id="test_both_organization_job_journeys_are_planned",
        ),
        pytest.param(
            {"moderation_roundtrip", "partner_moderation_roundtrip"},
            id="test_both_organization_moderation_journeys_are_planned",
        ),
        pytest.param(
            {"notification_roundtrip", "partner_notification_roundtrip"},
            id="test_comms_notification_controls_are_planned_for_both_organizations",
        ),
        pytest.param(
            {"link_preview_default_off", "partner_link_preview_default_off"},
            id="test_both_organization_default_off_preview_journeys_are_planned",
        ),
    ],
)
def test_comms_control_operations_are_planned(
    planned_operations: frozenset[str], expected: set[str]
) -> None:
    assert expected <= planned_operations

"""Stack-free contracts of the backup policy update request schema."""

import pytest
from pydantic import ValidationError

from app.systems.manage.backups.schemas import BackupPolicyUpdate


@pytest.mark.parametrize(
    ("payload", "loc", "error_type"),
    [
        pytest.param({"revision": 1}, (), "value_error", id="no-change"),
        pytest.param(
            {"revision": True, "schedule": "daily"}, ("revision",), "int_type", id="bool-revision"
        ),
        pytest.param(
            {"revision": "1", "schedule": "daily"}, ("revision",), "int_type", id="text-revision"
        ),
        pytest.param(
            {"revision": 1, "schedule": "hourly"}, ("schedule",), "literal_error", id="schedule"
        ),
        pytest.param(
            {"revision": 1, "retention_days": 14},
            ("retention_days",),
            "literal_error",
            id="retention",
        ),
        pytest.param(
            {"revision": 1, "retention_days": "7"},
            ("retention_days",),
            "value_error",
            id="text-retention",
        ),
        pytest.param(
            {"revision": 1, "schedule": None}, (), "value_error", id="null-schedule"
        ),
        pytest.param(
            {"revision": 1, "installation_id": "foreign"},
            ("installation_id",),
            "extra_forbidden",
            id="extra-field",
        ),
    ],
)
def test_policy_update_refuses_invalid_input(
    payload: dict[str, object], loc: tuple[str, ...], error_type: str
) -> None:
    with pytest.raises(ValidationError) as refused:
        BackupPolicyUpdate.model_validate(payload)
    assert [(error["loc"], error["type"]) for error in refused.value.errors()] == [
        (loc, error_type)
    ]


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param({"revision": 1, "schedule": "disabled"}, id="schedule-disabled"),
        pytest.param({"revision": 1, "schedule": "daily"}, id="schedule-daily"),
        pytest.param({"revision": 1, "schedule": "weekly"}, id="schedule-weekly"),
        pytest.param({"revision": 1, "retention_days": 7}, id="retention-7"),
        pytest.param({"revision": 1, "retention_days": 30}, id="retention-30"),
        pytest.param({"revision": 1, "retention_days": 90}, id="retention-90"),
        pytest.param(
            {"revision": 1, "schedule": "daily", "retention_days": 7}, id="schedule-and-retention"
        ),
    ],
)
def test_policy_update_accepts_the_neighbour_of_each_bound(
    payload: dict[str, object],
) -> None:
    policy = BackupPolicyUpdate.model_validate(payload)
    assert policy.revision == payload["revision"]
    assert policy.schedule == payload.get("schedule")
    assert policy.retention_days == payload.get("retention_days")

"""Sample automations are created off, switched on, and prove their effects."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import date
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

from operations.sample.blueprint import SampleDataset
from operations.sample.client import SampleClient
from operations.sample.history import plan_history
from operations.sample.packs.automation_kit import ResolvedPackAutomation
from operations.sample.packs.registry import pack_keys
from operations.sample.population.activity import rule_candidates
from operations.sample.population.automations import (
    _candidate_records,
    _wait_automation,
    create_sample_automations,
    exercise_automations,
    resolved_automations,
    validate_automation_candidates,
)
from operations.sample.population.run import SamplePopulationError
from tests.operations.sample.sample_datasets import sample_dataset


def _live_ids(dataset: SampleDataset) -> dict[str, str]:
    return {
        f"{module}:{field}": f"live-{module}-{field}"
        for module, fields in dataset.field_ids.items()
        for field in fields
    }


def _modules(dataset: SampleDataset) -> dict[str, dict[str, str]]:
    return {key: {"id": str(uuid4())} for key in dataset.module_ids}


def test_automation_record_edit_uses_the_read_revision_like_the_frontend(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from operations.sample.population import automations as workflow

    dataset = sample_dataset()
    blueprint = dataset.organization.blueprint
    key = blueprint.patch_automation_keys[0]
    dataset = replace(
        dataset,
        organization=replace(
            dataset.organization,
            blueprint=replace(
                blueprint,
                record_created_automation_keys=(),
                patch_automation_keys=(key,),
            ),
        ),
    )
    logical_id, changed_field, _ = dataset.organization.blueprint.automation_mutation(
        dataset, key
    )
    sample = next(row for row in dataset.records if row.logical_id == logical_id)
    record_id, actor_id = str(uuid4()), str(uuid4())
    revision = "2026-10-02T02:15:30.987654Z"
    current = {
        "id": record_id,
        "module_id": dataset.module_ids[sample.module_key],
        "updated_at": revision,
        "data": {},
    }
    edits: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(200, headers={"Set-Cookie": "slateops_csrf=fixture; Path=/"})
        if request.method == "GET" and request.url.path.startswith("/api/automations/"):
            return httpx.Response(
                200,
                json={"items": [], "limit": 50, "offset": 0, "count": 0, "total": 0,
                      "hasMore": False},
            )
        if request.method == "GET":
            return httpx.Response(200, json=current)
        assert request.method == "PATCH"
        assert request.headers.get("If-Match") == f'"{revision}"'
        edits.append(request)
        return httpx.Response(200, json=current, headers={"X-Request-ID": str(uuid4())})

    monkeypatch.setattr(
        workflow, "_wait_automation", lambda *args, **kwargs: {"automation_key": key}
    )
    live = _live_ids(dataset)
    with SampleClient(
        "https://api.example.test",
        "https://workspace.example.test",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        client.login("operator@example.test", "fixture-password-only")
        _, mutations = exercise_automations(
            client,
            dataset,
            {logical_id: current},
            {sample.module_key: {"id": current["module_id"]}},
            live,
            {sample.creator_key: actor_id},
            {sample.creator_key: client},
            {key: str(uuid4())},
        )
    assert len(edits) == 1
    assert mutations[0]["actor_id"] == actor_id


@pytest.mark.parametrize("organization", pack_keys())
def test_generated_small_dataset_has_real_records_for_created_automations(
    organization: str,
) -> None:
    dataset = sample_dataset("small", 42, date(2026, 9, 29), organization)

    validate_automation_candidates(dataset)


@pytest.mark.parametrize("match", ("all", "any"))
def test_unconditional_school_rule_candidates_match_engine_group_semantics(match: str) -> None:
    dataset = sample_dataset(pack="school")
    item = resolved_automations(dataset)["academic-alert-parent-contact"]
    assert item.payload["conditions"] == []
    probed = item if match == "all" else replace(item, payload={**item.payload, "match": "any"})
    academic_ids = {
        record.logical_id for record in dataset.records if record.module_key == "academic_alerts"
    }
    # The engine's empty all group matches every record; its empty any group matches none.
    assert {record.logical_id for record in _candidate_records(dataset, probed)} == (
        academic_ids if match == "all" else set()
    )
    assert set(rule_candidates(dataset, plan_history(dataset))) >= academic_ids


def _wait_fixture() -> tuple[SampleDataset, ResolvedPackAutomation, str, str, str]:
    dataset = sample_dataset(pack="harbor")
    item = resolved_automations(dataset)["large-movement-threshold"]
    record_id, automation_id, run_id = str(uuid4()), str(uuid4()), str(uuid4())
    return dataset, item, record_id, automation_id, run_id


def test_automation_readback_requires_succeeded_run_and_action_result(tmp_path: Path) -> None:
    dataset, item, record_id, automation_id, run_id = _wait_fixture()
    polls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal polls
        if request.url.path == "/api/auth/login":
            return httpx.Response(200, headers={"Set-Cookie": "slateops_csrf=fixture; Path=/"})
        if request.url.path == f"/api/automations/{automation_id}/runs":
            polls += 1
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": run_id,
                            "state": "succeeded",
                            "summary": [{"kind": "set_field", "outcome": "applied"}],
                        }
                    ],
                    "limit": 50,
                    "offset": 0,
                    "count": 1,
                    "total": 1,
                    "hasMore": False,
                },
            )
        if request.url.path == f"/api/records/{record_id}":
            return httpx.Response(
                200, json={"id": record_id, "data": {"live-stock_movements-quantity": 20}}
            )
        raise AssertionError(f"unexpected request: {request.url.path}")

    with SampleClient(
        "http://api.example.test",
        "http://app.example.test",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        client.login("operator@example.test", "fixture-password-only")
        evidence = _wait_automation(
            client,
            "large-movement-threshold",
            item,
            automation_id,
            target_logical_ids=["stock_movements:000001"],
            target_field_id="live-stock_movements-quantity",
            expected_value=20,
            records={"stock_movements:000001": {"id": record_id}},
            timeout=5.0,
        )

    assert evidence["run_ids"] == [run_id]
    assert evidence["successful_runs"] == 1
    assert evidence["actions_applied"] == 1
    assert polls >= 1


def test_matching_record_value_without_succeeded_run_is_not_completion(tmp_path: Path) -> None:
    dataset, item, record_id, automation_id, _run_id = _wait_fixture()
    run_polls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal run_polls
        if request.url.path == "/api/auth/login":
            return httpx.Response(200, headers={"Set-Cookie": "slateops_csrf=fixture; Path=/"})
        if request.url.path == f"/api/automations/{automation_id}/runs":
            run_polls += 1
            return httpx.Response(
                200,
                json={"items": [], "limit": 50, "offset": 0, "count": 0, "total": 0,
                      "hasMore": False},
            )
        if request.url.path == f"/api/records/{record_id}":
            return httpx.Response(
                200, json={"id": record_id, "data": {"live-stock_movements-quantity": 20}}
            )
        raise AssertionError(f"unexpected request: {request.url.path}")

    with SampleClient(
        "http://api.example.test",
        "http://app.example.test",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        client.login("operator@example.test", "fixture-password-only")
        with pytest.raises(SamplePopulationError, match="did not produce"):
            _wait_automation(
                client,
                "large-movement-threshold",
                item,
                automation_id,
                target_logical_ids=["stock_movements:000001"],
                target_field_id="live-stock_movements-quantity",
                expected_value=20,
                records={"stock_movements:000001": {"id": record_id}},
                timeout=0.05,
            )

    assert run_polls >= 1


def test_create_sample_automations_starts_off_then_switches_on(tmp_path: Path) -> None:
    dataset = sample_dataset(pack="school")
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(200, headers={"Set-Cookie": "slateops_csrf=fixture; Path=/"})
        calls.append((request.method, request.url.path))
        body = json.loads(request.content)
        if request.method == "POST":
            assert "enabled" not in body
            created_id = str(uuid4())
            return httpx.Response(
                201,
                json={**body, "id": created_id, "enabled": False, "module_id": "module-id",
                      "updated_at": "2026-10-02T02:15:30.987654Z"},
            )
        assert body == {"enabled": True}
        assert request.headers.get("If-Match") == '"2026-10-02T02:15:30.987654Z"'
        return httpx.Response(200, json={"enabled": True})

    live = _live_ids(dataset)
    with SampleClient(
        "http://api.example.test",
        "http://app.example.test",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        client.login("operator@example.test", "fixture-password-only")
        created = create_sample_automations(
            client, dataset, _modules(dataset), live
        )

    pack = dataset.organization
    assert set(created) == set(pack.generators.automation_keys)
    posts = [call for call in calls if call[0] == "POST"]
    patches = [call for call in calls if call[0] == "PATCH"]
    assert len(posts) == len(pack.generators.automation_keys)
    assert len(patches) == len(pack.generators.automation_keys)


def test_create_sample_automations_refuses_a_pool_that_stays_on(tmp_path: Path) -> None:
    dataset = sample_dataset(pack="school")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(200, headers={"Set-Cookie": "slateops_csrf=fixture; Path=/"})
        return httpx.Response(
            201, json={"id": str(uuid4()), "enabled": True, "updated_at": "2026-10-02T00:00:00Z"}
        )

    with SampleClient(
        "http://api.example.test",
        "http://app.example.test",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        client.login("operator@example.test", "fixture-password-only")
        with pytest.raises(SamplePopulationError, match="switched off"):
            create_sample_automations(client, dataset, _modules(dataset), _live_ids(dataset))


def test_rule_candidates_cover_created_automation_inputs() -> None:
    dataset = sample_dataset(pack="school")
    candidates = rule_candidates(dataset, plan_history(dataset))

    assert candidates
    for _logical_id, (field_id, value) in candidates.items():
        assert isinstance(field_id, str) and value is not None

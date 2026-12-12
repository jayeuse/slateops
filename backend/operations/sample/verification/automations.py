"""Read back the authored automation rules: their runs, results and audited updates."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from operations.sample.client import SampleClient
from operations.sample.packs.interface import OrganizationPack
from operations.sample.packs.registry import default_pack
from operations.sample.verification.core import SampleVerificationError, list_all_rows


def automation_evidence_issues(
    evidence: list[dict[str, Any]],
    runs: Mapping[str, list[Mapping[str, Any]]],
    record_data: Mapping[str, Mapping[str, Any]],
) -> list[str]:
    """Every exercised automation needs a succeeded run that applied its action."""
    issues: list[str] = []
    for item in evidence:
        if item.get("enabled") is False:
            continue
        run_ids = item.get("run_ids")
        if not isinstance(run_ids, list) or not run_ids:
            issues.append("an exercised automation has no recorded execution")
            continue
        by_id = {str(run.get("id")): run for run in runs.get(str(item.get("automation_key")), [])}
        for run_id in run_ids:
            run = by_id.get(str(run_id), {})
            if run.get("state") != "succeeded" or _applied_actions(run) < 1:
                issues.append(
                    "a recorded automation execution is missing or did not apply its action"
                )
        for logical in item.get("target_logical_ids", [item.get("target_logical_id")]):
            if logical is None:
                continue
            data = record_data.get(str(logical), {})
            if data.get(str(item.get("target_field_id"))) != item.get("expected_value"):
                issues.append("an automation target no longer contains the expected result")
    return issues


def _applied_actions(run: Mapping[str, Any]) -> int:
    summary = run.get("summary")
    if not isinstance(summary, list):
        return 0
    return sum(
        1 for item in summary if isinstance(item, Mapping) and item.get("outcome") == "applied"
    )


def verify_automations(
    client: SampleClient,
    manifest: Mapping[str, Any],
    *,
    organization: OrganizationPack | None = None,
) -> tuple[dict[str, int], list[str]]:
    """Prove each kept automation ran, set its value, and audited its patch edits."""
    pack = organization or default_pack()
    evidence = manifest.get("automation_evidence", [])
    mutations = manifest.get("mutation_evidence", [])
    automation_ids = manifest.get("mappings", {}).get("automations", {})
    issues: list[str] = []
    if not isinstance(evidence, list) or len(evidence) != len(pack.generators.automation_keys):
        return {}, ["automation evidence must cover all authored rules"]
    if not isinstance(mutations, list) or len(mutations) != len(
        pack.blueprint.patch_automation_keys
    ):
        issues.append("automation evidence must include the authored record updates")
        mutations = []
    runs: dict[str, list[Mapping[str, Any]]] = {}
    for item in evidence:
        if item.get("enabled") is False:
            continue
        automation_id = automation_ids.get(item.get("automation_key"))
        if not automation_id:
            issues.append("automation ID mapping is missing")
            continue
        try:
            runs[str(item.get("automation_key"))] = list_all_rows(
                client, f"/api/automations/{automation_id}/runs", page_size=50
            )
        except SampleVerificationError:
            issues.append("automation run history could not be read")
    record_data: dict[str, Mapping[str, Any]] = {}
    record_ids = manifest["mappings"].get("records", {})
    for item in evidence:
        if item.get("enabled") is False:
            continue
        for logical in item.get("target_logical_ids", [item.get("target_logical_id")]):
            if not logical:
                continue
            record_id = record_ids.get(logical)
            if not record_id:
                issues.append("automation target mapping is missing")
                continue
            response = client.request("GET", f"/api/records/{record_id}")
            if response.status_code != 200:
                issues.append("automation target readback failed")
                continue
            data = response.json().get("data")
            if isinstance(data, dict):
                record_data[logical] = data
    issues.extend(automation_evidence_issues(evidence, runs, record_data))
    matches = 0
    for mutation in mutations:
        rows = list_all_rows(
            client,
            "/api/audit-logs",
            params={
                "entity_type": "records",
                "entity_id": mutation.get("record_id"),
                "created_after": manifest["started_at"],
                "created_before": manifest["finished_at"],
            },
        )
        if mutation.get("request_id") and any(
            row.get("entity_id") == mutation.get("record_id")
            and row.get("performed_by") == mutation.get("actor_id")
            and row.get("action") == "update"
            and row.get("request_id") == mutation["request_id"]
            and row.get("request_method") == "PATCH"
            and row.get("request_path") == mutation.get("request_path")
            for row in rows
        ):
            matches += 1
        else:
            issues.append(
                "an authored record update lacks matching actor and request audit evidence"
            )
    return {"automation_runs": sum(len(rows) for rows in runs.values()),
            "record_update_audit_matches": matches}, issues

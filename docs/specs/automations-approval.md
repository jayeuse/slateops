# Automations: cross-department approval and starter automations (S8, S9)

> **Status: built, in review (2026-12-12), PR 4 of the Automations plan ([plan](../plans/automations.md): D14, D17, AC-18, AC-25).**

## Outcome

S8: a department's automation may create a record in **another** department's module, but only after a manager of that department approves it. S9: organization templates create starter automations (off) in the new departments, in place of their retiring triggers.

## Decisions

| ID | Decision |
|---|---|
| A1 | Only the **create record** action (AX-CR) may target another department's module. Set-field acts on the record's own module. Notify, post and Board-card actions keep the department reach of D13 and are still refused for other departments, at save and at run time. |
| A2 | An approval is a row `automation_approvals` (`org_id`, `automation_id`, `department_id` = the target department, `fingerprint`, `approved_by`, `approved_at`), unique on (`automation_id`, `department_id`). The row exists = approved. Withdrawing deletes it. Both are audited (use `AuditSession`). |
| A3 | `fingerprint` = SHA-256 hex of the canonical JSON (sorted keys, no spaces) of the list of the automation's create-record actions whose target module belongs to that department, in stored order. A change to any such action, or to the target module's department, changes it. |
| A4 | Saving an automation whose cross-department fingerprint set differs from the stored one deletes every approval of that automation and switches it off (`enabled=false`, `enabled_by=null`). Saves that leave the cross part unchanged keep approvals. Deleting the automation deletes its approvals. |
| A5 | Switching on (PATCH `enabled=true`) an automation with cross-department actions needs a current approval (matching fingerprint) from **every** target department, else 409 `approval_required` with the departments still missing. |
| A6 | Run time: before a cross-department create runs, the engine re-checks the approval row, its fingerprint, and that the target module is active and still in that department. Otherwise the run state is `refused` with message "Waiting for <Department> approval". Nothing is written. |
| A7 | Who approves or withdraws: department `manage` on the **target** department, or an admin, through `app/systems/access/policy/scope.py` (`require_department_manage`). The source department's managers cannot approve for another department unless they also manage it. |
| A8 | Approving sends the fingerprint the approver reviewed; a mismatch is 409 `approval_stale` and writes nothing (the automation changed after the page loaded). Withdrawing also switches the automation off. |
| A9 | What the target manager sees: the automation's name, its source department and module, and **only** its cross-department actions (target module name, link field name, the values it copies). Not its When, If or other actions. |
| A10 | Reach checks stay: the target module must be active and in the same organization. An approval never widens what the automation's own `write` rules allow beyond "create a record in that module", and creating still goes through the guards and the target module's own write rules as the system actor (as AX-CR does today). |
| A11 | A `schedule` or `date-reached` automation may not target another department: saving one whose create-record target is foreign is refused as `outside_department` with "Scheduled workflows can only create records in this department". `record-created`, `field-changed` and `threshold-crossed` keep the approval path. |

## API (all under the existing automations router, feature gate `AUTOMATIONS`)

| Route | Meaning |
|---|---|
| `GET /openview/departments/{department_id}/automation-approvals` | The target department's approval list: pending and approved automations from other departments that target it. Needs department `manage` on `department_id`. Items: `automation_id`, `automation_name`, `source_department_id`, `source_department_name`, `source_module_name`, `state` (`waiting` or `approved`), `fingerprint`, `actions` (the A9 summary), `approved_by_name`, `approved_at`. |
| `POST /openview/departments/{department_id}/automation-approvals/{automation_id}/approve` | Body `{fingerprint}`. 200 returns the item. 409 `approval_stale`. 404 when the automation does not target the department. |
| `DELETE /openview/departments/{department_id}/automation-approvals/{automation_id}` | Withdraw. 204. Switches the automation off. |
| Existing `AutomationResponse` | Adds `approvals`: list of `{department_id, department_name, state}` (`waiting` or `approved`), empty when there are no cross-department actions. |

## Acceptance criteria

| ID | Criterion |
|---|---|
| AP-1 (AC-18) | Payroll's automation "create a Disbursement in Finance" saves, stays off, and shows "Waiting for Finance approval". |
| AP-2 | A Finance manager approves it; the owner can then switch it on. A Payroll manager who does not manage Finance cannot approve (403). |
| AP-3 | Editing the Finance action (target, link, or a copied value) clears the approval and switches it off. Editing the When, If or a same-department action keeps it. |
| AP-4 | Finance withdraws the approval; the automation is off and shows "Waiting for Finance approval" again. |
| AP-5 | Switching on without approval is 409 `approval_required`. Approving with a stale fingerprint is 409 `approval_stale`. |
| AP-6 | A run with the approval missing or stale ends `refused` with "Waiting for Finance approval" and writes nothing. |
| AP-7 | A manager of a third department, and a member with only module-level `manage`, cannot list, approve or withdraw (403/404 as the department's other manage routes do). Another organization's ids give 404. |
| AP-8 | Notify, post and Board actions aimed at another department are still refused at save (`outside_department`). |
| AP-9 | The Finance manager's list shows only the cross-department actions (A9). |
| AP-10 (AC-25) | Applying an organization template creates its starter automations, off, in the new departments, once each (applying again does not duplicate them). |
| AP-11 | The frontend: the automation row shows "Waiting for Finance approval" with the department named; the target department's Automations section lists approvals with Approve and Withdraw; at 390px the list does not scroll sideways. |
| AP-12 | Saving a `schedule` or `date-reached` automation that creates a record in another department is refused: 422 `outside_department`, "Scheduled workflows can only create records in this department". `record-created`, `field-changed` and `threshold-crossed` still save and need approval. |

## S9 design rule

Starter automations are plain automations created off. Choose the smallest route: the frontend applies the template through the existing publish, then creates the starter automations through the existing OpenView create-automation API for each new department module, off, skipping any whose name already exists on the module (so a second apply adds none). No new backend table. The delegate that builds S9 records the chosen route in the pull request.

## Security review

S8 changes who can switch on a write across departments and handles approver input. A `webapp-security-review` pass covers A5 to A8, the audit entries, the org isolation (AP-7) and the fingerprint check.

## Built API shapes

Built on the existing automations routers; the OpenAPI paths below are the source of truth. "openview" in the table above is the same router under `/api`.

`AutomationResponse` gains `approvals` (empty when the automation has no cross-department create actions):

```json
{
  "id": "0190a000-0000-7000-8000-000000000001",
  "name": "Create disbursement",
  "enabled": false,
  "approvals": [
    {
      "department_id": "0190a000-0000-7000-8000-000000000002",
      "department_name": "Finance",
      "state": "waiting"
    }
  ]
}
```

Each create-record action in `AutomationResponse.actions` carries `"cross_department": true` when its target module is in another department. A `PATCH` body accepts the same key and ignores it.

`GET /api/departments/{department_id}/automation-approvals` (200; 403 without target-department `manage`; 404 for another organization):

```json
{
  "items": [
    {
      "automation_id": "0190a000-0000-7000-8000-000000000001",
      "automation_name": "Create disbursement",
      "source_department_id": "0190a000-0000-7000-8000-000000000003",
      "source_department_name": "Payroll",
      "source_module_name": "Paylists",
      "state": "waiting",
      "fingerprint": "d2f3…64 hex…9a1c",
      "actions": [
        {
          "index": 0,
          "module_id": "0190a000-0000-7000-8000-000000000004",
          "module_name": "Disbursements",
          "link_field_id": "0190a000-0000-7000-8000-000000000005",
          "link_field_name": "Paylist",
          "values": [
            {
              "field_id": "0190a000-0000-7000-8000-000000000006",
              "field_name": "Amount",
              "value": {"copy": "0190a000-0000-7000-8000-000000000007"},
              "source_field_id": "0190a000-0000-7000-8000-000000000007",
              "source_field_name": "Take-home"
            },
            {
              "field_id": "0190a000-0000-7000-8000-000000000008",
              "field_name": "Note",
              "value": {"literal": "From Payroll"},
              "source_field_id": null,
              "source_field_name": null
            }
          ]
        }
      ],
      "approved_by_name": null,
      "approved_at": null
    }
  ]
}
```

`value` is the stored value spec: `{"literal": …}`, `{"copy": "<source field id>"}` or `{"expression": "<stored expression>"}`. `actions` lists only the create-record actions that target this department, in stored order (A9).

`POST /api/departments/{department_id}/automation-approvals/{automation_id}/approve`:

```json
{"fingerprint": "d2f3…64 hex…9a1c"}
```

- 200: the same item with `"state": "approved"`, the approver's display name or username in `approved_by_name`, and `approved_at` set.
- 409 `approval_stale`: `{"detail":{"code":"approval_stale","message":"The automation changed after you reviewed it"}}`.
- 404 when the automation does not target that department or belongs to another organization; 403 without target-department `manage`.

`DELETE /api/departments/{department_id}/automation-approvals/{automation_id}`: 204. Deletes the approval row and switches the automation off.

Errors from the automation routes that drive the approval UI:

```json
{
  "detail": {
    "code": "approval_required",
    "message": "Waiting for Finance approval",
    "departments": [{"id": "0190a000-0000-7000-8000-000000000002", "name": "Finance"}]
  }
}
```

`GET /api/modules/{module_id}/automation-targets` gains `department_id` and `department_name` on every module and lists live modules of every department in the organization, so the editor can offer a cross-department target:

```json
{
  "modules": [
    {
      "id": "0190a000-0000-7000-8000-000000000004",
      "name": "Disbursements",
      "department_id": "0190a000-0000-7000-8000-000000000002",
      "department_name": "Finance",
      "fields": [{"id": "…", "name": "Amount", "type": "decimal", "required": true, "options": null}],
      "links_to_this": [{"id": "…", "name": "Paylist", "multiple_targets": false, "multiple_sources": false}]
    }
  ],
  "channels": [],
  "board": null,
  "groups": [],
  "people": [],
  "time_zone": "Asia/Manila"
}
```

Only `modules` crosses the department boundary; `channels`, `board`, `groups` and `people` stay the source department's (AP-8). A cross-department `notify`, `post` or `board_card` action stays 422 `automation_invalid` with `reason: "outside_department"`.

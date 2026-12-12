# Automations: status paths and "who made the change" (S7)

> **Status: in progress (2026-12-07).**

Technical contract for slice S7 of the [automations plan](../plans/automations.md) (PR 3, with S6 in [automations-time](automations-time.md)). It delivers GD-3 and CO-3 and covers AC-23, plus the slice criteria AC-SP1 to AC-SP14 below. The plan's decisions D1 to D18 are fixed; this spec builds on the guard contract in [automations-calculated-fields](automations-calculated-fields.md) and the rules contract in [automations-engine](automations-engine.md). Labels: **[O]** observed in code on `feat/automations-pr3` (base `abc3f132`), **[P]** proposed here. IDs in this spec use the prefix SP (criteria AC-SP, units SP-U, questions SQ) so they do not collide with the engine (AC-E, E-U, Q) or time spec.

## 1. Outcome and scope

A department manager adds a **status path** to a module: for one select field, the list of allowed moves (from value → to value) and who may make each move. Every record write checks it. A move that is not listed, or a person who is not allowed, is refused with a message that names the allowed moves. A rule condition can test **who made the change**: a group, or the person in a User field.

The status path is an access control ("who may"). It is security-relevant and fails closed: when the server cannot establish the person, a move restricted to people is refused.

In scope: the `status_path` guard kind, its evaluation in the `settle_records` guard step, the "who" rule condition (CO-3), the person on queued events, the guard editor and rule condition editor changes.

Preserved:

- Guards of kind `condition` and `required_when` keep their behaviour, routes, messages and screens [O: `guards/evaluate.py:272-308`].
- `settle_records` keeps its signature and step order [O: `calculated/settle.py:248-296`]. Status paths are evaluated inside its step 7, beside the other guards, so D10 holds: one `GuardRefused` lists every failed guard.
- Every write path keeps its refusal shape: the record routes answer 409 `guard_refused` [O: `evaluate.py:434-443`], batch change returns a per-record `guard_refused` item [O: `records/batch_router.py:119-128`], import adds a row issue [O: `records/importing.py:235-241`], a rule run is `failed` "Refused by guard <name>" and a retiring trigger run is `failed` [O: engine spec 3.3; `record_triggers/runner.py:147-150`].
- Rules keep CO-1 and CO-2 conditions, Try, and run states.

Excluded: CO-3 in guard conditions (the status path is the guard form of "who"), "who" conditions on retiring triggers, a "set field to the person who made the change" action, a bypass for any role, more than one status path per field, field-level write locks other than SP-D7, and a publish-review entry for a removed select option (SQ5).

## 2. Current state: the actor and the previous values on every write path

### 2.1 Who reaches the guard evaluator

The guard step receives no person today [O: `evaluate_settle_step(db, org_id, changes, computed_by_record, changed_dependents, loaded_fields)`, `evaluate.py:446-466`]. The person is known in the audit context of the session:

- A request binds it: `get_current_identity` calls `set_audit_actor(db, user.id)` [O: `common/dependencies/auth.py:207-208`; `manage/audit/context.py:27-28`]. The audit listener stamps it on audited rows [O: `manage/audit/listeners.py:70-72, 228-239`].
- A retiring trigger sets `AuditContext(performed_by=None, actor_label="Trigger: …")` before its writes [O: `record_triggers/runner.py:489-498`].
- A rule sets `AuditContext(performed_by=None, actor_label="Automation: …")` before its writes [O: `automations/engine.py:127-133`].
- A session that never bound a person gets `AuditContext()` with `performed_by=None` [O: `manage/audit/context.py:18-25`].

| Write path | Code | Calls `settle_records` with | Person in the audit context | `previous_data` |
|---|---|---|---|---|
| UI or API create | `records/router.py:342-373` | `RecordChange(record, previous_data=None, event)` via `settle_or_409` | the caller (`RecordWriteUser = get_current_user`, `router.py:56`) | `None` |
| UI or API edit | `records/router.py:376-427` | `RecordChange(record, previous_data=previous, event)` | the caller | the stored data before the merge (`router.py:410`) |
| Delete | `records/router.py:430-454` | `RecordChange(record, previous_data=None)` | the caller | `None` (record deleted: guards skip it, `evaluate.py:459`) |
| Restore | `records/router.py:456-482` | `RecordChange(record, previous_data=None)` | the caller | `None` (data unchanged since the delete) |
| Batch change | `records/batch_router.py:66-115` | one `RecordChange(record, previous_data=previous, event)` per item, in a savepoint | the caller | per item (`batch_router.py:85`) |
| Import (preview) | `records/importing.py:163-206` | no settle; `evaluate_guards_for_record` in memory | the caller, an admin (`import_router.py:32`, `Admin = require_admin`) | none |
| Import (write) | `records/importing.py:209-241` | `RecordChange(record, previous_data=None, event)` per row, in a savepoint | the admin caller | `None` |
| Link create, unlink, assign | `relationships/mutations.py:196, 248, 305, 355` | `RecordChange(record=source)` with `old_parent_ids` | the caller | `None` (no `record.data` change) |
| Rule action (AX-SF, AX-CR) | `automations/engine.py:265-310` | source with `previous_data=applied.source_previous`; created records with `None` | none (`engine.py:127-133`) | as applied |
| Retiring-trigger action | `record_triggers/runner.py:125-143` | `RecordChange(record, previous_data=previous, event=child_event)` | none (`runner.py:489-498`) | as applied |
| Rollup dependents (D6b) | `calculated/settle.py:470-482` | not a `RecordChange`; `changed_dependents` | inherited from the write | calculated values only; stored data unchanged |
| API tokens | — | — | Bearer and cookie credentials resolve to the same `User` through one `_resolve_identity`; both at once are refused [O: `auth.py:163-177`]. No separate token identity exists | — |
| Sheets | — | — | [O] No sheet route writes `records.data`. Every `RecordChange(` and `enqueue_record_event(` site in `app/` is a row above; a grep for `record.data =` and `Record(` finds no other writer except the lifecycle key strip (base `abc3f132`). Sheets read records | — |
| Lifecycle purge key strip | `lifecycle/execution.py:306-312` | no settle, no guards | the purge actor | — (removes a purged field's key only) |

### 2.2 Previous values

`RecordChange.previous_data` carries the stored data before an edit [O: `settle.py:43-50`], but the guard step reads only `c.record.data` [O: `evaluate.py:456-460`]. Creation, delete, restore and link changes all pass `previous_data=None`, and `event` can be `None` (Desk, depth stop) [O: `record_triggers/outbox.py:27-33`; `engine.py:278, 290`]. So `previous_data is None` does not mean "created".

### 2.3 The person on queued events

`RecordTriggerEvent` inherits `performed_by` from `BaseModel` but is not audited [O: `record_triggers/models.py:184`], so the listener never stamps it, and `enqueue_record_event` does not set it [O: `outbox.py:47-61`]. Events carry `values` and `previous_values` [O: `outbox.py:52-53`]. No schema change is needed to store the person: the column exists, with `ON DELETE SET NULL` [O: `core/base_model.py:48-52`].

### 2.4 Needs repair for guards

`repair_impacts` lists a guard when `condition_referenced_field_ids` returns a closed, retyped or repaired field [O: `calculated/repair.py:165-187`; `guards/service.py:77-99`]. `apply_repairs` sets `enabled = False` and `repair` [O: `repair.py:218-226`]; `clear_repairs` clears `repair` and sets `enabled = True` when every reference is live [O: `repair.py:294-301`]. The evaluator loads only `enabled AND repair IS NULL` guards [O: `evaluate.py:321-329`], and `has_org_guards` looks only for enabled guards [O: `evaluate.py:111-118`]. For an access control this would fail open; SP-D9 changes it for status paths only.

### 2.5 Select options and user values

A select value is the option UUID; options are `{id, label}` with unique ids and labels [O: `fields/validation.py:135-165, 405-413`]. A rename keeps the id. A publish cannot remove an option that a live record holds: `validate_change_impact` revalidates every live value [O: `fields/impact.py:15-60`]. A user value is one user UUID string [O: `fields/validation.py:415-421`]. A select `defaultValue` fills a new record's missing value [O: `records/mutation_validation.py:52-53`].

## 3. Decisions

| ID | Decision |
|---|---|
| SP-D1 | A status path is a `module_guards` row with `kind = 'status_path'` (reuse the guard model, routes, list, editor panel, Needs repair, audit and purge). Severity is always `refuse`. |
| SP-D2 | The person is read in one place, `get_audit_context(db).performed_by`, by the status-path evaluator and by `enqueue_record_event`. `None` means **no person**. No signature of `settle_records` or of a write route changes. |
| SP-D3 | "Who" is judged on **stored values before the save**: the User fields named in a move are read from `previous_data`. A save that sets Approver to me and Status to Approved is judged on the old Approver. |
| SP-D4 | A move is `{from, to, who}`. `from` is an option id or `null` (empty: a new record or a record with no status). `to` is an option id or `null` (clear). Unlisted moves are refused. |
| SP-D5 | `who` = `{group_ids, user_field_ids, except_user_field_ids}`. Allowed when (both positive lists are empty, or the person is a live member of a listed live group, or the person is the stored value of a listed User field) **and** the person is not the stored value of any `except` field. Any non-empty list makes the move **restricted to people**; a restricted move refuses no person. |
| SP-D6 | A move from empty (`from = null`) may name groups only (no User fields): a new record has no stored values to judge, and the creator writes every field. Save refuses it with 422 `start_person_field`. |
| SP-D7 | An `except` User field is fixed once it has a value: a save that changes a non-empty stored value of an `except` field of a live status path is refused by that path ("<Field> cannot change after it is set"). Without this, the requester edits Requested by and then approves. |
| SP-D8 | No bypass: admins, department managers, imports and automations follow the path. The editor says so. To correct a record, a manager switches the path off (audited) and back on. |
| SP-D9 | A status path in Needs repair **refuses every change of its field** until it is fixed or deleted; it is not switched off in effect. It keeps `enabled = false` in the row (the existing check `repair IS NULL OR enabled IS FALSE` holds) and the evaluator loads it by `repair IS NOT NULL`. A manager's explicit "off" (`enabled = false`, `repair IS NULL`) stops it. |
| SP-D10 | One live status path per (module, field) (partial unique index). |
| SP-D11 | CO-3 is its own condition shape (not `left/operator/right`), so no generic compare can turn "no person" into true. With no person every CO-3 operator is **not met**, negations included, and the run says why. |
| SP-D12 | The event person: `enqueue_record_event` and the D6b dependent events stamp `performed_by` from the audit context; child events from rule and trigger actions get `None`. A deleted user becomes `NULL` (FK `SET NULL`) and reads as no person. |

## 4. Status path

### 4.1 Stored shape (`module_guards`, kind `status_path`)

| Column | Rule for `status_path` |
|---|---|
| `kind` | `'status_path'` |
| `severity` | `'refuse'` (check) |
| `conditions` | `[]` (check allows 0 only for this kind) |
| `required_field_id` | `NULL` |
| `status_field_id` | new; composite FK `fields`, `RESTRICT`; a live stored `select` field of the guard's module |
| `moves` | new jsonb; 1 to 50 moves |
| `message` | set by the server to the path name (the column stays required); refusal text is built at run time (4.4) |
| `match` | `'all'` (unused) |

Move object (stored and API form):

```json
{"from": "<option uuid>" | null,
 "to": "<option uuid>" | null,
 "who": {"group_ids": ["<uuid>"], "user_field_ids": ["<uuid>"], "except_user_field_ids": ["<uuid>"]}}
```

AC-23 stored, with options Draft (D), Submitted (S), Approved (A), User fields Approver (AP) and Requested by (RB):

```json
[{"from": null, "to": "D", "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []}},
 {"from": "D", "to": "S", "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []}},
 {"from": "S", "to": "A", "who": {"group_ids": [], "user_field_ids": ["AP"], "except_user_field_ids": ["RB"]}}]
```

### 4.2 Save validation (`guards/status_paths.py` [P], called from `validate_guard_definition`)

Under the existing guard route locks (department `manage`, fresh access) [O: `guards_router.py`]. 422 `guard_invalid` with a `reason`:

| Check | `reason` |
|---|---|
| `status_field_id` is a live, stored (not calculated, not lookup) `select` field of the module | `status_field_invalid` |
| Every `from`/`to` option id is a current option of that field; `from` ≠ `to`; no duplicate (`from`, `to`) pair; 1 to 50 moves | `move_invalid` |
| Every `user_field_ids` and `except_user_field_ids` entry is a live stored `user` field of the module; at most 5 per list | `user_field_invalid` |
| Every `group_ids` entry passes `manageable_group_clause` for the editor [O: `access/policy/scope.py:421`; as AX-NT, `validate_actions.py:222-235`]; at most 10 | `group_not_manageable` |
| A move with `from = null` names no User field (SP-D6) | `start_person_field` |
| When the field has a `defaultValue`, a move `null → defaultValue` exists | `default_not_allowed` |

409 `status_path_exists` when the field already has a live status path (SP-D10). The guard limit (50 per module) counts status paths.

### 4.3 Evaluation (step 7 of `settle_records`)

`evaluate_settle_step` [O: `evaluate.py:446-466`] calls the new `evaluate_status_paths(db, org_id, changes, loaded_fields)` before `evaluate_settled_guards` and passes its errors into the same `GuardRefused` (one message lists every failed guard, D10). `has_org_guards` [O: `evaluate.py:97-122`] also returns true for a live status path in repair. `_active_module_guards` excludes `kind = 'status_path'`, so the condition evaluator never sees one.

Two early returns must not skip status paths [O]: `evaluate_settled_guards` returns `[]` when the modules have no condition guard (`evaluate.py:372-374`), and `evaluate_import_preview_guards` returns when the module has none (`importing.py:173-178`). SP-U3 restructures both so that status-path errors are raised (settle) or added (preview) even on a module whose only guard is a status path. The refusal combines both error lists before the single `raise GuardRefused`.

For each `RecordChange` that is not deleted, of a module with a live status path (`is_deleted = false AND (enabled OR repair IS NOT NULL)`):

1. **Classify.** A change is a *create* when `RecordChange.created` is true (new field, default `false`, set by the create route, import and AX-CR; SP-U2). An *edit* has `previous_data` not `None`. Anything else (restore, link change, rollup dependent) is **no move**: skip.
2. **Old and new status.** Create: old = empty, new = `record.data[status]`. Edit: old = `previous_data[status]`, new = `record.data[status]`. Equal values (both empty included): no move, but step 5 still runs.
3. **Repair.** Path in repair and a move exists: refuse "Status path <name> needs repair; ask a department manager" (SP-D9).
4. **Move.** Find the move with `from = old` and `to = new`. None: refuse (4.4). Found: let `person = get_audit_context(db).performed_by`. When `who` is restricted (SP-D5) and `person is None`: refuse. Else test groups (the person's live group ids through a new read helper `live_group_ids(db, user_id)` in `access/policy/service.py` beside `group_member_ids`, with the predicates of `checks.py:165-174`: member and group not deleted, bound organization; one call per settle, cached), then User fields on `previous_data` (create: no User field can exist, SP-D6), then `except` fields on `previous_data`. Not allowed: refuse.
5. **Fixed fields** (edit only, SP-D7). For each `except` field of the path: `previous_data[f]` non-empty and `record.data[f]` different → refuse "<Field> cannot change after it is set (status path <name>)".

An empty-status create (no value, no default) is no move. Clearing a status is the move `X → null`, refused unless listed (SQ2).

### 4.4 Refusal message

`GuardError(guard_id, record_id, message)` with a message built from current labels (renames show at once), at most 300 characters:

Every refusal ends with the allowed moves from the old value, so each one names the allowed moves (AC-23):

- Unlisted: "<Name>: Draft → Approved is not allowed. From Draft: Submitted." (no listed moves from the old value: "From Draft: no moves.")
- Person: "<Name>: Submitted → Approved only by the person in Approver, never the person in Requested by. From Submitted: Approved."
- Group: "… only by members of a permitted group …". The message never names a group: group names and members are administrator and manager data, and the writer may not see them.
- No person: "<Name>: Submitted → Approved needs a person; automations cannot make it. From Submitted: Approved."
- Fixed field and repair messages (4.3 steps 3 and 5) end with the same list.
- Labels: empty is "(empty)", an option id with no current option is "(removed option)".

The 409 detail keeps the existing `guard_refused` shape [O: `guards/schemas.py:53-75`]; `guard_refusal_message` names the path for runs [O: `evaluate.py:469-483`].

### 4.5 Import preview

`evaluate_import_preview_guards` [O: `importing.py:163-206`] also runs the create check (4.3 steps 1, 2, 4) for each valid row with the admin as the person, and adds the refusal as a row issue `guard_refused`. The write phase refuses the same rows through `settle_records`.

### 4.6 Removed or renamed option, and repair

- Rename: no effect (ids). Messages and the editor show the new label.
- Removed option: a publish can remove it only when no live record holds it (2.5), so no record can be at or move to it. A move naming it can never match; nothing opens (fail closed). The editor shows "(removed option)" on that move and refuses to save until it is changed or removed. No repair (SQ5).
- `condition_referenced_field_ids` [O: `guards/service.py:77-99`] also returns `status_field_id` and every User field id in `moves`, so the publish review, `apply_repairs`, `apply_close_repairs` and `clear_repairs` cover status paths with no new code there. A closed group is not a field: it simply has no live members (fail closed).
- `clear_repairs` [O: `repair.py:294-301`] keeps its behaviour: once every reference is live, the path is enforced again.
- A manager fixes a path by saving it: the guard `PATCH` revalidates the definition and clears `repair` when the structure changes or the guard is switched on while in repair [O: `guards_router.py:294-305`]. SP-U3 adds `status_field_id` and `moves` to `structure_changed` and to that validation call. Or the manager deletes the path (soft delete, audited).

## 5. CO-3: who made the change (rule condition)

### 5.1 Shape

A condition list item is either the existing `{left, operator, right}` or [P]:

```json
{"who": "in_group" | "not_in_group", "group_id": "<uuid>"}
{"who": "is_field" | "is_not_field", "field_id": "<uuid>"}
```

`AutomationConditionInput` becomes a union of the two shapes (`extra="forbid"` on both). Save (`automations/validate.py`): `group_id` passes `manageable_group_clause` for the editor (422 `group_not_manageable`); `field_id` is a live stored `user` field of the rule's module (422 `field_unavailable`). CO-3 is refused in `when_condition` (422 `automation_invalid`, reason `who_not_allowed_in_when`). The condition limit (10) counts it. `automations/repair.py` lists `field_id` as a referenced field.

### 5.2 Evaluation

`evaluate_conditions_with_details` [O: `automations/conditions.py:97-224`] gains `who: WhoFacts | None` with `person: UUID | None` and `people: Mapping[str, Any]` (the User field values to read).

| Source | `person` | `people` |
|---|---|---|
| Engine, `field-changed` (incl. threshold) | `event.performed_by` | `event.previous_values` (SP-D3) |
| Engine, `record-created` | `event.performed_by` | `event.values` |
| Try (`trials.py:179`) | the person trying | `record.data` |

Results: no person → **not met** for all four operators. `in_group`: live member of the live group. `not_in_group`: the group is live and the person is not a member; a deleted or missing group → not met. `is_field`: `people[field] == str(person)`. `is_not_field`: the value is non-empty and differs; an empty field → not met. Each detail item adds `"reason": "no_person" | null`.

The engine's skip message [O: `engine.py:193-199`] becomes "Conditions not met: no person made this change" when a CO-3 condition failed for `no_person`; otherwise unchanged. Try shows "Tried as you" beside CO-3 rows; the trial response adds `who_as: "<display name>"` when the rule has a CO-3 condition.

### 5.3 The person on events (SP-D12)

- `enqueue_record_event` [O: `outbox.py:27-61`] sets `performed_by=get_audit_context(db).performed_by`.
- `enqueue_child_field_event` and `enqueue_child_created_event` [O: `outbox.py:64-124`] set `performed_by=None` explicitly.
- `emit_dependent_effects` [O: `settle_effects.py:123-192`] sets `performed_by` on its D6b events from the audit context: a person's paylist save gives the Receivable's Remaining event that person; a rule's write gives none.
- A schedule event has no person.

## 6. Schema changes (for the parent's single PR 3 migration)

| Change | Detail |
|---|---|
| `module_guards.status_field_id` | `uuid NULL`; composite FK `(org_id, status_field_id) → fields(org_id, id)` `ON DELETE RESTRICT`, name `fk_module_guards_status_field_id_fields` |
| `module_guards.moves` | `jsonb NULL` |
| `ck_module_guards_kind` | `kind IN ('condition', 'required_when', 'status_path')` |
| `ck_module_guards_conditions` | `jsonb_typeof(conditions) = 'array' AND ((kind = 'status_path' AND jsonb_array_length(conditions) = 0) OR (kind <> 'status_path' AND jsonb_array_length(conditions) BETWEEN 1 AND 10))` |
| New `ck_module_guards_status_path` | `(kind = 'status_path') = (status_field_id IS NOT NULL AND moves IS NOT NULL) AND (kind <> 'status_path' OR (severity = 'refuse' AND required_field_id IS NULL AND jsonb_typeof(moves) = 'array' AND jsonb_array_length(moves) BETWEEN 1 AND 50))` |
| New index `uq_module_guards_status_path_field_active` | unique `(module_id, status_field_id) WHERE is_deleted IS FALSE AND kind = 'status_path'` |
| `ck_module_guards_required_field`, `ck_module_guards_repair_disabled` | unchanged (`required_field_id IS NULL` already holds for `kind <> 'required_when'`) |
| `record_trigger_events.performed_by` | none: the column exists (2.3) |
| `automations.conditions` | none: the jsonb holds the new shape |
| New tables | none; RLS, grants and `model_registry.py` unchanged |

Reset and purge lists: no new table, so `operations/reset/models.py` and the purge delete order are unchanged. The new FK needs two purge edits [O]:

- `lifecycle/planning_scope.py:313-318`: the FIELD scope selects `ModuleGuard` where `required_field_id == field.id` **or** `status_field_id == field.id`.
- `lifecycle/batch_dependencies.py:377-390`: add `"status_field_id"` and `"moves"` to the guard state fingerprint keys.

User field ids in `moves` have no FK, as condition refs today; repair covers them (4.6).

## 7. API

Same routes as guards [O: `openview/automations/guards_router.py`]: `GET/POST /api/modules/{module_id}/guards`, `GET/PATCH/DELETE /api/guards/{guard_id}`; same locks, `If-Match`, 403/404, edition gate.

- `GuardCreateRequest`: `kind` adds `"status_path"`; `conditions` defaults to `[]` (non-status kinds still need 1 to 10, checked in validation); `message` optional for `status_path`; new `status_field_id: UUID | None`, `moves: list[StatusMove] | None` (`max_length=50`). `severity` must be `"refuse"` for `status_path` (422 otherwise).
- `GuardUpdateRequest`: the same new fields; changing `kind` to or from `status_path` is refused (422 `kind_change_not_allowed`): delete and add instead.
- `GuardResponse`: adds `status_field_id`, `moves`.
- `StatusMove`: `{from: UUID | None, to: UUID | None, who: {group_ids, user_field_ids, except_user_field_ids}}`, `extra="forbid"`, lists default `[]`.
- Groups for the editor: reuse `GET /api/modules/{module_id}/automation-targets` `groups` [O: engine spec 6]. No new route.
- Rules: `AutomationConditionInput` union (5.1); `TrialConditionResult` adds `reason`, `TrialResponse` adds `who_as`.

Route obligations: `frontend/api-route-manifest.json` is unchanged (no new path); the sample control `operations/sample/controls/guards.py` adds one status-path create and one refused move.

## 8. UI

Layout follows `ui-ux-pro-max`; visual treatment follows `impeccable`. No new visual concept: the existing guard side panel (`AutomationSheetFrame`), radio groups, `NativeSelect`, chips and condition rows.

### 8.1 Guard editor (`guard-editor.tsx`, 1,063 lines [O])

- The "Rule" radio group [O: `guard-editor.tsx:298-314`] gains a third item "Allow status moves" (`status_path`). When selected: the severity group and the message input hide (always refuse), and the conditions block is replaced by the status-path block. Kind cannot change after the first save (the radio is disabled in edit mode for this kind).
- New `components/status-path-moves.tsx` [P] holds the block, so the editor gains only the mount:
  1. "Status field": `NativeSelect` of the module's stored select fields. A field that already has a path is disabled with "(has a status path)".
  2. Move rows in reading order: "From" select (options plus "(empty)") → "To" select (options plus "(empty)"), then "Who": "Anyone who can edit records" (default) or "Only": group chips and "the person in <User field>" chips, plus "Never the person in <User field>" chips. A "(empty)" From hides the User field chips (SP-D6). Buttons "Add move" and "Remove move <n>".
  3. One line under the block heading: "Applies to everyone, including admins and department managers. Automations can make only moves open to anyone."
  4. Below the moves: the sentence preview from `guard-words.ts` (8.3).
- Errors map from `reason` to the row (`move_invalid`, `start_person_field`, `default_not_allowed` on the From of the default's row).
- Starts from presets [O: `domain/guard-presets.ts`]: add "Approval path" (Draft → Submitted → Approved), which fills moves when the module has a select field with those labels; otherwise it fills the field picker only.

### 8.2 Rule condition editor (`condition-rows.tsx`, 600 lines [O])

- New prop `allowWho` (true from `rule-editor.tsx`, false from `guard-editor.tsx`). When true, the left operand menu adds "Who made the change". The row then shows an operator select ("is in group", "is not in group", "is the person in", "is not the person in") and a group or User field select.
- The rule sentence (`domain/rule-words.ts`) reads "and the change was made by the person in Approver".
- The Try panel (`rule-try-panel.tsx`) shows "Tried as you" on CO-3 rows; a CO-3 row with `reason: "no_person"` never appears in Try.
- The runs list shows the new message text as is.

### 8.3 Words and data layer

- `domain/guard-words.ts` (718 lines [O]): `statusPathSentenceParts(guard, fields, groups)` → "Status: (empty) → Draft by anyone; Draft → Submitted by anyone; Submitted → Approved only by the person in Approver, never the person in Requested by".
- `adapters/guards-api.ts`: the strict Zod schemas add the kind, `status_field_id`, `moves` and the new reasons. `adapters/rules-api.ts`: the condition union, `reason`, `who_as`.
- The guard list row in `module-automations.tsx` uses the new sentence for this kind; "Needs repair" text stays, with the extra line "Status changes are refused until this is fixed." (SP-D9).
- At 390px the panel is full screen; each move row stacks From, To and Who, controls ≥ 44px, no sideways scroll.

## 9. Acceptance criteria

Start state: Payroll department; module Requests with select Status (Draft, Submitted, Approved, Rejected), User fields Approver and Requested by; manager M (department `manage`), members A and B with `write`, admin X, group Leads (A is a member). Status path P = the AC-23 moves (4.1).

| ID | Criterion |
|---|---|
| AC-23 | With P: B (Requested by = B, Approver = A) moves D → S; A moves S → A and it succeeds. B moving S → A, A moving D → A, and anyone moving A → D are refused with a message that names the allowed moves; nothing changes |
| AC-SP1 | Create: Status empty, default unset → allowed; Status = Draft → allowed; Status = Submitted → refused ("From (empty): Draft") |
| AC-SP2 | Same save sets Approver = B and Status S → A, by B (Requested by = C): refused, judged on the stored Approver A (SP-D3) |
| AC-SP3 | B edits Requested by from B to C: refused "Requested by cannot change after it is set"; setting it when empty is allowed (SP-D7) |
| AC-SP4 | Clearing Status from Submitted is refused; after adding the move Submitted → (empty), it is allowed |
| AC-SP5 | X (admin) and M (manager) moving S → A while not the Approver are refused (SP-D8) |
| AC-SP6 | Batch change of three records, one with a refused move: that item returns `guard_refused` with the message; the other two save |
| AC-SP7 | Import by X: a row with Status = Approved is refused in preview and in the write, with the message; rows with Draft import |
| AC-SP8 | A rule and a retiring trigger that set Status S → A: the run is `failed` "Refused by guard P"; a rule that sets D → S succeeds |
| AC-SP9 | A restore of a record at Approved, and a link or unlink on it, are not refused by P |
| AC-SP10 | Saving P with a User field on a move from (empty) → 422 `start_person_field`; a second path on Status → 409 `status_path_exists`; a group outside M's departments → 422 `group_not_manageable`; Status default Draft with no (empty) → Draft move → 422 `default_not_allowed` |
| AC-SP11 | An admin closes Approver in a publish: the review lists P; after the publish P shows "Needs repair" and every Status change is refused; reopening Approver clears the repair and P enforces again (SP-D9) |
| AC-SP12 | Renaming the Approved option changes the refusal text at once; a path whose move names a removed option shows "(removed option)" and cannot be saved unchanged |
| AC-SP13 | A rule "When Status changes, if the change was made by the person in Approver → notify Requested by": runs for A's save; is `skipped` for B's; is `skipped` "Conditions not met: no person made this change" when another rule made the change; "is not the person in Requested by" is also not met with no person |
| AC-SP14 | On a D6b event caused by A's save, a CO-3 "is in group Leads" is met; on one caused by a rule it is not. Try on that rule shows "Tried as you" and evaluates as the person trying |

## 10. Work units

At most three run at once. Backend units precede the frontend data layer only by contract.

| # | Unit | Write scope | Criteria | Depends on | Proof |
|---|---|---|---|---|---|
| SP-U1 | Schema (parent folds into the PR 3 revision) | `guards/models.py` (columns, checks, index); `lifecycle/planning_scope.py`, `lifecycle/batch_dependencies.py` (6) | AC-SP10 (unique) | — | `alembic upgrade head` + `alembic check` (parent) |
| SP-U2 | Create marker | `calculated/settle.py` (`RecordChange.created`, one field), `records/router.py:368`, `records/importing.py:230`, `automations/engine.py:287` (`created=True`) | — | — | covered by SP-U3 tests |
| SP-U3 | Status-path save and evaluation | new `guards/status_paths.py` (validation 4.2, evaluation 4.3, messages 4.4, groups cache), `guards/schemas.py`, `guards/service.py` (`validate_guard_definition` dispatch, `condition_referenced_field_ids`), `guards/evaluate.py` (`evaluate_settle_step` call, `has_org_guards`, `_active_module_guards` exclusion, the early return at 372-374), `records/importing.py` (preview call and the early return at 173-178), `openview/automations/guards_router.py` (`structure_changed`, validation call), `access/policy/service.py` (`live_group_ids`) | AC-23, AC-SP1 to AC-SP12 | SP-U1, SP-U2 | `tests/guards/test_status_path_integration.py` (route writes); `tests/guards/test_status_path_unit.py` (move matching, messages) |
| SP-U4 | Write-path refusals | tests only, plus fixes found | AC-SP6, AC-SP7, AC-SP8, AC-SP9 | SP-U3 | `tests/guards/test_status_path_write_paths_integration.py` |
| SP-U5 | Event person and CO-3 | `record_triggers/outbox.py` (stamp), `calculated/settle_effects.py` (D6b stamp), `automations/schemas.py` (union, trial fields), `automations/validate.py` (5.1), `automations/conditions.py` (`WhoFacts`, 5.2), `automations/engine.py` (pass facts, message), `automations/trials.py` (as the person trying), `automations/repair.py` (field refs) | AC-SP13, AC-SP14 | SP-U1 | `tests/automations/test_rule_who_integration.py` |
| SP-U6 | Frontend data layer and words | `guards-api.ts`, `rules-api.ts`, `guard-words.ts`, `rule-words.ts`, `guard-presets.ts`; isolated tests | sentences | SP-U3, SP-U5 contracts | `frontend/tests/isolated/openview/status-path-words.spec.ts` |
| SP-U7 | Editors | `status-path-moves.tsx` (new), `guard-editor.tsx` (radio item, mount), `condition-rows.tsx` (`allowWho`), `rule-editor.tsx` (prop), `rule-try-panel.tsx` ("Tried as you"), `module-automations.tsx` (row sentence, repair line) | AC-23 (UI), AC-SP12 (UI) | SP-U6 | `frontend/tests/http/openview-guards.spec.ts` (status path case incl. 390×844); `openview-rules.spec.ts` (CO-3 row) |
| SP-U8 | Sample control and docs (parent) | `operations/sample/controls/guards.py`; `docs/architecture/08` and `14` (the status path as an authorization control); glossary row "Status path"; `CHANGELOG.md`; `docs/README.md` row; plan status | — | all | sample control test; docs none |

File-size cautions: `guards/evaluate.py` is 483 lines, `calculated/settle.py` 497, `records/router.py` 482, `record_triggers/runner.py` 498. SP-U3 adds at most a few lines to `evaluate.py` and none to `runner.py`; SP-U2 adds one field and three call-site keywords. Logic lives in `guards/status_paths.py`. `guard-editor.tsx` gains only the radio item, the mount and kind wiring.

Parallel lanes: SP-U1 and SP-U2 first (small), then SP-U3 and SP-U5 together (no shared file: SP-U3 owns `guards/` and `importing.py`, SP-U5 owns `automations/`, `outbox.py`, `settle_effects.py`; SP-U2 owns the `engine.py:287` line before SP-U5 starts). SP-U6 follows the backend contracts; SP-U4 runs while SP-U6 builds.

## 11. Test placement

Person binding in tests [O]: the integration session starts with `AuditContext()` and no person (`tests/conftest.py:357-361`), and route tests override `get_current_user` (`tests/guards/test_guards_unit.py:497`), so `set_audit_actor` (`auth.py:208`) never runs. Every status-path and CO-3 route test binds the person with a local override that calls `set_audit_actor(db, actor.id)` before it returns the actor (move it to `tests/guards/conftest.py` when the second file needs it). One test (the bearer row below) goes through the real identity resolution, so the production binding is proven once.

Backend integration tests use `pytest.mark.integration`; focused runs with `python3 scripts/run_tests.py backend section api --layer integration --match <name>`; unit tests with `uv run pytest --no-cov <file> -k <name>`. CI runs the full suites.

| Criterion | File | Layer | Narrowest test |
|---|---|---|---|
| Move matching, SP-D5 rules, messages, labels | `tests/guards/test_status_path_unit.py` | unit | table of (old, new, person, previous) → allowed or message |
| AC-23, AC-SP1 to AC-SP5, AC-SP10 to AC-SP12 | `tests/guards/test_status_path_integration.py` | integration | `POST`/`PATCH /api/records` as A, B, M, X; guard routes for the 422/409 codes; publish close and reopen for AC-SP11 |
| AC-SP6 batch | `tests/guards/test_status_path_write_paths_integration.py::test_batch_refuses_only_the_bad_move` | integration | `PATCH /api/records/batch` |
| AC-SP7 import | `…::test_import_preview_and_write_refuse_a_start_value` | integration | `POST /api/records/import` preview, then import |
| AC-SP8 rule and trigger | `…::test_rule_and_trigger_cannot_make_a_person_move` | integration | `execute_claim` with one rule and one trigger |
| AC-SP9 restore, link | `…::test_restore_and_link_are_not_moves` | integration | restore route; relationship create and unlink |
| API tokens | `…::test_bearer_session_is_judged_as_its_user` | integration | the same edit with a bearer session |
| AC-SP13, AC-SP14 | `tests/automations/test_rule_who_integration.py` | integration | `execute_claim`; trial route |
| Sentences | `frontend/tests/isolated/openview/status-path-words.spec.ts` | isolated | `statusPathSentenceParts` |
| Editor, 390px | `frontend/tests/http/openview-guards.spec.ts`, `openview-rules.spec.ts` | http | add P through the panel; add a CO-3 row |

Refusal tests per write path: create and edit (AC-23, AC-SP1), batch (AC-SP6), import preview and write (AC-SP7), rule action and retiring-trigger action (AC-SP8), API bearer session (above). Sheets have no record write path (2.1); the lifecycle key strip removes only a purged field's key and is out of reach of a move.

Test ledger: new tests need no row. A changed assertion in an existing guard test (for example a `conditions` length message) gets its row, checked by `scripts/assertion_guard.py --base main`.

## 12. Security notes

The `webapp-security-review` pass applies: S7 adds an authorization control and takes untrusted input (moves, group and field ids).

| Risk | Control | Evidence |
|---|---|---|
| Parallel permission check (`backend/AGENTS.md`: every decision through `scope.py`) | The path runs only after the write path's own `require_module_access(WRITE)` and can only **narrow** a write, never grant one. Group membership comes from a policy read helper (`live_group_ids` in `access/policy/service.py`), not a query in `guards/` | AC-SP5, AC-23 |
| Group disclosure | Refusals never name a group (4.4) | unit message table |
| Spoofed person: client sends a user id | The person comes only from the server audit context bound by `get_current_identity` (SP-D2); no request field names a person | AC-SP5, bearer test |
| Fail open with no person (automation, trigger, schedule, worker) | `None` refuses every restricted move; CO-3 is not met for every operator (SP-D5, SP-D11) | AC-SP8, AC-SP13 |
| Self-approval in one save | User fields judged on stored values (SP-D3) | AC-SP2 |
| Self-approval in two saves (edit Requested by, then approve) | `except` fields fixed once set (SP-D7) | AC-SP3 |
| Creator writes the Approver on create | Start moves name groups only (SP-D6) | AC-SP10 |
| Repair switches the control off | A path in repair refuses every change of its field (SP-D9) | AC-SP11 |
| Manager widens moves for another department's people | Groups must pass `manageable_group_clause`; the editor needs department `manage` under fresh-access locks [O: guard routes] | AC-SP10 |
| Role bypass expectations | No bypass; stated in the editor (SP-D8) | AC-SP5 |
| Cross-organization | Group membership read in the bound organization; `module_guards` keeps `org_id`, composite FKs, RLS | migration check |
| Message disclosure | The message names options and field names the writer can already read, never people | AC-23 |
| Control weakened (SEC-R6) | This adds a control; any later change that skips step 7 for a write path weakens it and is P1 | review |

Residual risks (owner: the department manager who configures the path; revisit when a real report arrives):

- R1: Anyone with `write` can set a positive User field (Approver) to themselves while not in an `except` field, then approve. The path is as strong as write access to its User fields. Use an `except` field (AC-23 pattern) or a group.
- R2: Requested by is filled by the creator, so a creator can name someone else. A "set to the person who made the change" action is excluded (Later).
- R3: A new write path that builds `RecordChange` without `created` or `previous_data` skips the move check (default "no move"). SP-U4's per-path tests are the guard; a reviewer checks every new `RecordChange(` site.

## 13. Resolved questions

Decided on 2026-12-07 by the design role under delegated authority; part of the contract.

| ID | Decision | Reason |
|---|---|---|
| SQ1 | Start values: moves from (empty). Anyone or listed groups; no User fields. The field default must be an allowed start | A new record has no stored values to judge (SP-D6); a default that is not allowed would refuse every create |
| SQ2 | Clearing the status is the move `X → (empty)`, refused unless listed | Clearing then re-setting would skip the path |
| SQ3 | Admins and department managers have no bypass; the editor says so; correction = switch the path off and on (audited) | A "who may" control with a silent bypass is not a control; off/on leaves an audit trail |
| SQ4 | Renamed option: no effect (ids); messages use current labels | Option ids are stable UUIDs (2.5) |
| SQ5 | Removed option: no repair and no review entry; moves naming it can never match and the editor flags "(removed option)" | A publish removes only options no live record holds (2.5), so nothing opens; a review entry needs the planned config, which the repair seam does not receive |
| SQ6 | One status path per field | Two paths on one field would need an and/or rule nobody asked for |
| SQ7 | CO-3 with no person is not met for all operators, and the run says "no person made this change" | It must not silently pass; negations included |
| SQ8 | CO-3 reads User fields from `previous_values` on field-changed events and `values` on record-created events | The same "stored before the save" rule as status paths |
| SQ9 | D6b events carry the person of the save that caused them | They are part of that person's save; rule-caused changes carry none |
| SQ10 | Try evaluates CO-3 as the person trying, labelled "Tried as you" | No event exists; this is deterministic and visible |
| SQ11 | No CO-3 in guard conditions or When | The status path is the guard form; a When test on the person adds a second place for one rule |

# Automations: rules engine and outside actions (S4, S5)

> **Status: in progress (2026-12-06), PR #148.**

Technical contract for slices S4 and S5 of the [automations plan](../plans/automations.md) (PR 2). The plan's decisions D1 to D18 are fixed; this spec says how to build them on top of the S1 to S3 contract in [automations-calculated-fields](automations-calculated-fields.md) and its [screens spec](automations-calculated-fields-ui.md). It covers AC-11 (automation and trigger writes), AC-12 to AC-17, AC-19, AC-20 and the rules part of AC-24, plus engine criteria AC-E1 to AC-E13. Labels: **[O]** observed in code on `feat/automations-pr2` (base `c526379a`), **[P]** proposed here.

## 1. Outcome and scope

A department manager writes a rule on a module: **When** something happens to a record → **If** conditions hold → **Then** ordered actions run. A rule starts off, can be tried on one record without writing anything, and keeps a run list. Rules run on the trigger event queue after the retiring triggers.

In scope: the definition and run tables, the engine in the shared queue, the actions AX-SF and AX-CR (S4) and AX-NT, AX-CM and AX-BC (S5), "Try on one record", Needs repair, the Rules section of the module Automations tab, and the department index (D3).

Preserved:

- Retiring triggers keep their matching, ordering, runs and retries [O: `record_triggers/runner.py`]. One change only: their write phase runs in a savepoint, so a guard refusal fails the trigger runs instead of retrying the event (AC-11).
- The queue keeps its claim order per record, five attempts, leases, `depth` stop at 10 and `action_budget` 100 [O: `execution.py`, `outbox.py`]. Rules share depth and budget with triggers (D11).
- Calculated recompute, D6b events and guards keep the `settle_records` seam [O: `calculated/settle.py`]. Every rule write goes through it.
- Guards, calculated fields and links keep their routes and screens.

Excluded (later PRs): a "record deleted" event, webhooks and email, guard outcomes inside Try. S6 to S8 are built: date-reached and new schedules, "who made the change" conditions and status paths, and cross-department approval. Since S8, a create-record action may target another department's module once that department approves it ([approval spec](automations-approval.md)); notify, post and Board actions stay department-only at save and at run time.

## 2. Data model

All three tables live in `backend/app/systems/sandbox/automations/models.py` [P], carry `org_id` with composite foreign keys, get the `organization_rows` RLS policy and the runtime grants by hand in the revision as `9a4f2c8e1b0d_module_guards.py` does [O] (`backend/migrations/AGENTS.md`, `postgres-patterns`), and register in `core/database/model_registry.py`. One revision `<rev>_automations.py` with `down_revision = "9a4f2c8e1b0d"` (current head [O]).

### 2.1 `automations` (definitions, audited `BaseModel`)

| Column | Rule |
|---|---|
| `module_id` | composite FK `modules`, `RESTRICT`. Owner department = the module's **current** department (D2), as for guards |
| `added_by_department_id` | composite FK `departments`; provenance only, as `module_guards` [O] |
| `name` | 1 to 120 chars; unique per module among live rows (partial index) |
| `enabled` | bool, default `false` (D12); check `repair IS NULL OR enabled IS FALSE` |
| `enabled_by` | FK `users`, nullable; the person who last switched it on; the Comms poster (Q5) |
| `when_kind` | `record-created`, `field-changed`, `threshold-crossed` (check) |
| `when_field_id` | composite FK `fields`, nullable; required for `threshold-crossed`; optional for `field-changed` (null = any field) |
| `when_condition` | jsonb, null unless `threshold-crossed`: one condition object (2.4) whose `left` is `{f:<when_field_id>}` |
| `match` | `all` or `any` |
| `conditions` | jsonb array, 0 to 10 condition objects (2.4) |
| `actions` | jsonb array, 1 to 10 action objects (section 4), order = run order |
| `repair` | jsonb, null or `{"reason", "field_id"}`, same codes as guards |
| `position` | int ≥ 0; run order inside a module (Q2) |

Indexes: `(org_id, module_id) WHERE NOT is_deleted`, `(org_id, enabled) WHERE NOT is_deleted`. Delete is soft. Limits (O4, Q3): 50 live rules per module, 10 conditions, 10 actions.

### 2.2 `automation_runs` (queue support, `Base`, `__audit_enabled__ = False`)

One row per event and rule whose When matched, like `record_trigger_runs` [O].

| Column | Rule |
|---|---|
| `id`, `created_at` | UUIDv7, `now()` |
| `event_id` | composite FK `record_trigger_events`, `RESTRICT` |
| `automation_id` | composite FK `automations`, `RESTRICT` |
| `record_id` | uuid, the event's record (no FK: purge order stays simple) |
| `state` | `succeeded`, `failed`, `stopped_loop`, `skipped`, `refused` (check) |
| `message` | text ≤ 500, nullable: the reason in words |
| `summary` | jsonb list, one item per action (section 4.6) |

Unique `(event_id, automation_id)` (AC-E1). Index `(org_id, automation_id, created_at, id)` for the run list. Not audited, as the queue (D6a precedent): the record, notification and card writes keep their own audit.

### 2.3 `automation_posts` (Comms outbox, `Base`, unaudited)

| Column | Rule |
|---|---|
| `run_id` | composite FK `automation_runs`, `CASCADE` |
| `action_index` | int |
| `conversation_id`, `author_id` | the channel and the poster |
| `client_key` | `uuid5(AUTOMATION_POST_NS, f"{run_id}:{action_index}")`; unique |
| `body` | text ≤ 1,000 (rendered) |
| `state` | `pending`, `sent`, `failed` |
| `attempts`, `next_attempt_at`, `message_id`, `failure` | delivery bookkeeping |

Index `(org_id, state, next_attempt_at, id) WHERE state = 'pending'`.

### 2.4 Condition object

The guard shape [O: `guards/schemas.py` `GuardConditionInput`], stored form only: `{left, operator, right}`. `left` is `{f:<uuid>}` or, for CO-2, one single-valued outgoing path `{l:<link uuid>:out:<field uuid>}` (the linked record's stored or calculated field). `right` is `{"literal": v}`, a stored expression over the same record (`{f:…}` refs, numbers, `+ - * /`, `ROUND MIN MAX`), or null for `empty`/`not_empty`. Operators `< <= = != > >= empty not_empty`. Calculated fields are allowed on both sides (they are read from the value table).

### 2.5 Other schema changes

| Change | Where |
|---|---|
| `NotificationKind.AUTOMATION_NOTICE = "automation-notice"`; `ck_in_app_notifications_reference` gains `(kind = 'automation-notice' AND subject_type = 'automation_run' AND work_id IS NULL AND org_id IS NOT NULL)`; partial unique index `(subject_id, recipient_id) WHERE kind = 'automation-notice'` | `platform/scheduling/models.py`, same revision |
| `PublicationChange.kind` gains `"automation"`; `Dependent.kind` gains `"automation"` | `publications/schemas.py`, `calculated/repair.py` |
| Reset tool: add the three tables to the three lists in `operations/reset/models.py` (entity list, delete order before `record_trigger_runs`/`record_trigger_events`, the truncate statement) | E-U1 |
| Lifecycle purge: add `automation_posts`, `automation_runs`, `automations` to `model_by_table` and the delete order before `record_trigger_events` and `modules`; load them in `lifecycle/planning_scope.py` `_load_scope` and in `lifecycle/batch_dependencies.py` beside the `record_trigger_*` tuples [O], with automation-notice notifications under `in_app_notifications` | E-U1 |

### 2.6 Retention

[O] `trim_trigger_events` deletes an event only when no `record_trigger_runs` row and no child event references it; runs go first (`platform/scheduling/retention.py`).

[P] Add `trim_automation_runs`: delete runs (posts cascade) older than 90 days whose posts are not `pending`, in the same batch style. `trim_trigger_events` adds `~exists(AutomationRun.event_id == event.id)`. 90 days matches unread notifications, so a notification's message lives as long as the notification can. A notification whose run is gone is hidden by the read filter (4.3).

## 3. Execution

### 3.1 Where it runs

`execute_claim` (`runner.py`, 458 lines) gains three calls only; logic lives in new modules under `sandbox/automations/` (`engine.py`, `when.py`, `conditions.py`, `plan.py`, `apply.py`, `templates.py`, `delivery.py`, `repair.py`), each under 500 lines.

Order per claimed event (D11, AC-E2):

1. Lock as today, then additionally lock (FOR SHARE, key share, sorted with the event's module in one statement) every live module that an enabled rule of this module targets with AX-CR. Order stays modules → fields → records [O: `_share_module` docstring].
2. **Trigger phase** (unchanged logic) inside `db.begin_nested()`. A `GuardRefused` from its `settle_records` rolls the savepoint back; each matched trigger then gets a `failed` run with `details = {"reason": "guard_refused", "message": "Refused by guard <name>"}`, the others `skipped`.
3. **Rule phase**: `run_automations(db, event, root, fields)` when `has_feature(Feature.AUTOMATIONS)`. Rules of the event's module, `enabled`, `repair IS NULL`, not deleted, ordered `position, created_at, id` (Q2), locked FOR SHARE. Schedule events are skipped (no schedule When in S4).
4. Settle the event's state as today.

`_terminalize` (`execution.py`) also writes a `failed` run ("Stopped after 5 failed attempts") for each enabled rule whose When matches the event and has no run yet. When-matching is pure (3.2), so this needs no record lock.

### 3.2 When

| `when_kind` | Matches when |
|---|---|
| `record-created` | `event.event_kind == "record-created"` |
| `field-changed` | `event.event_kind == "field-changed"` and (`when_field_id` is null or its id is in `changed_field_ids`) |
| `threshold-crossed` | `field-changed`, the field id is in `changed_field_ids`, `when_condition` holds on `event.values` and does not hold on `event.previous_values` |

[O] D6b events carry `values = data ∪ new calculated values` and the old values in `previous_values` (`settle_effects.emit_dependent_effects`), so a calculated field (Remaining) can be the When field. "One per crossing" (AC-15) follows: the next save that keeps Remaining below the limit does not match. The right side "10% of Budget" is the stored expression `{f:<budget>} * 0.1`, evaluated on each side's values.

A When that does not match writes **no** run row (Q8).

### 3.3 One rule

For each matching rule, inside `db.begin_nested()`:

1. Create the run row (state decided at the end) and flush, so its id exists for notifications and posts.
2. Set the audit context: `AuditContext(performed_by=None, actor_label=f"Automation: {name}"[:100], request_method="AUTOMATION", request_path=f"/internal/automations/{id}")` (AC-14, AC-19). No per-user identity runs a rule.
3. Conditions on the record's current state: `record.data` plus its calculated values (`settle_effects.calculated_values`), after earlier rules of this event. Not met: state `skipped`, message "Conditions not met".
4. **Loop stop** (AC-17): when `event.depth >= 10` or `root.action_budget < len(actions)`, write nothing; state `stopped_loop`, message "Stopped: loop (10 steps)" or "Stopped: loop (action limit)". Retiring triggers keep their own behaviour, and they share the counters, so a mixed chain stops at the same limit.
5. `plan = plan_actions(db, rule, record, ctx)` (section 5), then `apply_plan(db, plan, ctx)`.
6. Child events with `root_event_id = event.root_event_id or event.id`, `depth = event.depth + 1`, the shared budget:
   - a changed source record: `enqueue_child_field_event` [O];
   - a created record: new `enqueue_child_created_event` in `outbox.py` (same fields, `event_kind = "record-created"`). Never `enqueue_record_event`, which starts a new root (depth 0, budget 100).
7. `settle_records(db, changes, cause=SettleCause(root_id, event.depth + 1, root.action_budget), loaded_fields=…, locked_record_ids={source and created ids})`, with `RecordChange.event` set to each child event.
8. State `succeeded`; `root.action_budget` drops by the applied action count (4.6).

Failure inside the savepoint (AC-11, AC-E3):

| Error | Run state and message | Event |
|---|---|---|
| `GuardRefused` | `failed`, "Refused by guard <name>" (names looked up from `GuardError.guard_id`, joined with ", ") | continues with the next rule |
| `RecordValidationError`, `RelationshipConflict`, a stale target (deleted field, archived stage with no active stage) | `failed`, the error message | continues |
| Reach check fails (D13, 4.8) | `refused`, "Outside the department" | continues |
| Anything else (`OperationalError`, lock timeout, deadlock) | — | propagates: the whole claim rolls back and retries (5 attempts) [O: `worker._run_claim`] |

Each handled error rolls the savepoint back, then writes the run row again with its state in the outer transaction. Idempotence: the unique `(event_id, automation_id)` key, and a retry restarts from a rolled-back transaction, so no notification, card or post from a failed attempt survives (AC-E1).

### 3.4 Lock order

Modules (sorted) → fields → the event record (FOR UPDATE) → records the rule reads (linked records for CO-2, FOR SHARE) → parents in `settle_records` (sorted) → Board stage (FOR UPDATE, `active_stage`) [O]. Other writers can take these in another order (a record-card insert takes a key-share lock on its record after the stage lock). PostgreSQL then aborts one side; a route answers 503 or retries, and the runner retries the event (5 attempts).

### 3.5 Needs repair (D16, AC-20)

`automations/repair.py` [P] lists the field ids a rule reads: When field, condition refs and path link ids, set-field targets and expression refs, copy sources, AX-CR link and value fields, user-field recipients, and template tokens. It also lists AX-CR target module ids.

| Change | Effect |
|---|---|
| A referenced field closes or is retyped, or its module closes | `enabled = false`, `repair = {reason, field_id}` |
| The rule's own module closes | The rule closes with it (not listed), as guards [O] |
| An AX-CR target module closes | Repair, reason `module_closed` |
| A referenced calculated field goes into repair | Repair, with that field's reason (the fixed point in `repair_impacts`) |

Hooks (one line each in `calculated/repair.py`): `repair_impacts` appends `automation_impacts(...)`; `apply_repairs` handles kind `automation`; `clear_repairs` clears `repair` when every reference is live and leaves `enabled` false (Q12). The publish review lists them through `publication_repair_changes` (kind `automation`), and lifecycle close uses `apply_close_repairs` [O], so `planner.py` and `lifecycle/execution.py` gain no code. Frontend: the publication change schema in `sandbox/state/api.ts` is strict and lists neither `calculated_field`, `guard` nor action `needs_repair` [O]; E-U8 adds them and `automation`, and `publish-change-groups.tsx` gets the group "Department items that will need repair".

### 3.6 Editions

Routes use `feature_gate(Feature.AUTOMATIONS)` (403 `edition_required`), as guards [O]. On Desk no event is queued [O: `enqueue_record_event`], and `run_automations` also checks `has_feature` (AC-E8).

### 3.7 Department ownership after a manager leaves (AC-19)

Nothing in a run reads the editor's access. The rule belongs to the module's department; any person with department `manage` (or an admin) edits it. M loses `manage` → M's next write is 403, and the rule keeps running. The only person link is `enabled_by` for Comms posts (Q5).

## 4. Actions

Common shape: `{"kind": "set_field"|"create_record"|"notify"|"post"|"board_card", …}`. Value specs: `{"literal": v}`, `{"copy": "<field uuid>"}` (a field of the source record, stored or calculated), or `{"expression": "<stored>"}` (numeric targets only; same-record refs and calculated fields; the S1 grammar without path refs, Q6). Templates are section 4.7.

### 4.1 AX-SF set field (S4, AC-13)

`{kind: "set_field", field_id, value}`. Target: a live stored field of the rule's own module; not `calculated`, not `relationship` (save: 422 `target_not_writable`). Apply as the trigger action does [O: `runner._apply_actions`]: `validate_field_value`, `validate_live_user_assignments` for user fields, skip when unchanged. An expression evaluates with `common/expressions/evaluate.py` and the result stores as a plain value (frozen, D7). A null result (missing operand, divide by zero) leaves the field unchanged, outcome `skipped`, as a trigger skips a missing value [O].

### 4.2 AX-CR create record (S4, AC-14)

`{kind: "create_record", module_id, link_field_id, values: [{field_id, value}]}`.

| Rule | Detail |
|---|---|
| Target module | Live, in the owner department, or another department of the same organization with a current approval (D13, D14, S8; missing or stale approval: save runs off, run `refused` "Waiting for <Department> approval") |
| Link | `link_field_id` is a live relationship field **on the target module** whose target module is the rule's module. The new record is the edge source, the triggering record the edge target ("Disbursement → Paylist") |
| Values | Each `field_id` is a stored, non-relationship field of the target module, at most once |
| Write path | `require_records(db, module_id)` (edition record limit [O: `licensing/limits.py`]; over the limit = `failed`), `prepare_record_creation(db, module_id, data, fields)` [O: `mutation_validation.py`], `db.add(Record)`, flush, then `stage_edge(db, field, source=new, target=record)` |
| `stage_edge` | New commit-free helper in `relationships/edges.py` holding `_validate_dependencies` + `_create_conflict` + the `RelationshipEdge` build; `create_relationship` calls it (`mutations.py` is at 481 lines) |
| Side effects | `notify_record_assignments`, child created event (3.3 step 6), `settle_records` (rollups on the source see the new link) |
| Errors | A required field without value: `failed` with the validation message. A one-to-one link already used: `failed`, "<record> already has a linked <module>" |

### 4.3 AX-NT notify (S5, AC-15)

`{kind: "notify", user_ids: [], group_ids: [], user_field_ids: [], message}`. At least one recipient source; `message` template ≤ 300.

- Save: `user_ids` must be readers of the module (`module_reader_statement`), `group_ids` must pass `manageable_group_clause` for the editor [O: `scope.py`], `user_field_ids` are user fields of the module.
- Run: recipients = users ∪ live group members ∪ user-field values, **intersected with `module_reader_statement(record.module_id)`** at run time (AC-15), sorted, capped at 50 (the summary says "50 of 73"). Each recipient gets one `InAppNotification(kind="automation-notice", subject_type="automation_run", subject_id=run.id)`. The plan de-duplicates recipients across all notify actions of the run; the partial unique index is only a backstop.
- The row holds no text [O: "source reference without private content"]. The rendered message lives in the run's `summary` with the action's `recipient_ids`.
- Read filter: `notification_sources.additional_notification_ids` adds a clause joining `AutomationRun` → `Record` with `module_filter(db, user, READ, Record.module_id)`, as `record-assigned` does [O]. A person who loses read stops seeing it.
- Response: new variant `kind: "automation-notice"` with `record_id`, `module_id`, `automation_name`, `message` (the first notify message whose `recipient_ids` holds the reader). Put the builder in new `platform/scheduling/automation_notifications.py`; `notification_router.py` (487 lines) gains only the dispatch line.
- Frontend: the union in `shared/adapters/notifications-api.ts` is `.strict()` [O], so U8 adds the variant before the backend can emit it (both ship in PR 2), plus `platform/helpers/notification-kind.ts`.

### 4.4 AX-CM post (S5, AC-15, AC-16)

`{kind: "post", conversation_id, message}`, template ≤ 1,000.

- Reach (save and run): conversation `kind = 'channel'`, `scope = 'department'`, `department_id` = owner department, not deleted. Other channels are not offered and a stored one is `refused` at run time (AC-16).
- [O] `send_message` owns its commit and needs a user author (`comms_messages.author_id` NOT NULL). So the rule writes an `automation_posts` row in its savepoint; the Comms jobs worker delivers it after the event commits.
- Author: `enabled_by` (Q5). Switching a rule with a post action on requires that `authorize_send` passes for the editor on each channel (409 `poster_cannot_post`). A save by another person that changes any post action of an enabled rule makes the saver the poster (same check), so a post never carries words its author did not approve. The body starts with "Automation: <name> — " so readers see it is automated.
- Delivery (`automations/delivery.py`, `deliver_automation_posts(engine, org, *, publish, limit=20)`): a new lane `("automation-posts", …)` beside `("schedules", …)` in `comms/jobs/worker.py` [O], so it gets the Comms `publish`. Per post, like `schedule_worker.py` [O]: `request_events` context, one `AuditSession`, `send_message(author_id, conversation_id, SendMessageCommand(client_key, body), authorize=lambda _: authorize_send(...))`. Mentions are explicit command fields [O], so template text never mentions anyone.
  - Sent → `sent`, `message_id`.
  - Comms refusal (`HTTPException` 403/404, `InvalidSend`) → `failed` with the code; the run list shows "Post failed: <person> cannot post in #<channel>".
  - Rate limit or database error → `attempts += 1`, backoff `2**attempts` s, `failed` after 5.
  - After commit, `take_committed_events` then `publish(events)`, so Realtime readers see the post.
  - A retry replays through the same `client_key` [O: `_find_original`], so a post appears once.

### 4.5 AX-BC Board card (S5, AC-16)

`{kind: "board_card", title, description?, stage_id?}`: an **objective** card (a record card hits `uq_board_cards_board_record_active` on the second run [O]).

- Board: the owner department's Board (`Board.scope = 'department'`, `department_id`, active) [O: `department_boards.py`]. No board id is stored, so another department's Board cannot be chosen (AC-16). Missing or archived → `refused`.
- Stage: `stage_id` when active on that Board, else the first active stage by position; none → `failed`.
- Write: `BoardCard(kind="objective", title, description)`, `place(db, item, stage.id, None)` [O: no commit]. `write_board` is not called: it needs a user; reach is the structural check above.

### 4.6 Summary and budget

`summary` items: `{index, kind, outcome: "applied"|"unchanged"|"skipped", detail}`. `detail` holds the field and value, the created record id, the recipient count and `recipient_ids`, the message, the post id, or the card id. Budget cost: one per applied action (a notify with at least one recipient counts once).

### 4.7 Templates (AC-E11)

`templates.py`: the text is split on `{…}` tokens. The editor sends `{Field}` and `{Link → Field}` names; the save resolves them with the expression field resolver (`common/expressions/paths.py` `FieldResolver`) to stored `{f:<uuid>}` and `{l:<link>:out:<uuid>}` tokens, so renames are safe. An unknown name is 422 `template_invalid` with the name. Rendering uses the display value (select label, user display name, number in the region format of the record API, date ISO) through the existing `records/display.py` helpers. A missing value renders empty. Output is plain text, truncated to the action's limit. No expressions, no loops, no HTML.

### 4.8 Reach (D13)

| Target | Save (422 `outside_department`) and run (`refused`) |
|---|---|
| AX-SF field | Field of the rule's module |
| AX-CR module | Live module whose current department is the owner department, or a foreign department with a current approval (S8) |
| AX-NT people | Readers of the module (intersection at run time) |
| AX-CM channel | Department-scope channel of the owner department |
| AX-BC Board | Resolved from the owner department, never stored |

## 5. Try on one record (AC-12, AC-E7)

`plan_actions(db, rule, record, ctx) -> Plan` reads only: no `db.add`, no flush, no attribute writes on ORM rows. It returns the full effect list: field changes (old → new), the record to create (module, values, link), resolved recipients, rendered messages, channel and Board targets, and any refusal. `apply_plan` is the only writer, so Try and the runner share one decision path.

`POST /api/modules/{module_id}/automation-trials`, body `{automation: AutomationDefinition, record_id}`. It accepts an unsaved draft, so the editor tries before saving (Q7). Steps: validate the definition exactly as save does (same 422s); `require_module_access(READ)` on the record's module and record live in that module; evaluate conditions; `plan_actions`; `db.rollback()` at the end, so it writes nothing even by accident: no audit row, event, notification, post or card. The When step is not evaluated (no event exists); the response says so.

```json
{"when": "not_evaluated", "conditions_met": true,
 "conditions": [{"index": 0, "met": true, "left_value": "Approved"}],
 "actions": [
   {"index": 0, "kind": "set_field", "field_id": "…", "from": "1200", "to": "180"},
   {"index": 1, "kind": "create_record", "module_id": "…", "values": {"<field id>": "1020"}, "link_field_id": "…"},
   {"index": 2, "kind": "notify", "recipient_count": 2, "recipients": [{"id": "…", "name": "Mara"}], "message": "…"},
   {"index": 3, "kind": "post", "channel_name": "payroll", "message": "…"},
   {"index": 4, "kind": "board_card", "stage_name": "To do", "title": "…"}],
 "refusals": [{"index": 3, "code": "outside_department", "message": "…"}],
 "guards_note": "Guards run when the rule runs."}
```

## 6. Routes and schemas

Router `openview/automations/rules_router.py`, schemas `sandbox/automations/schemas.py`, validation `sandbox/automations/validate.py`. Dependencies as `guards_router.py` [O]: `_private_cache` (`Cache-Control: private, no-store`), `feature_gate(Feature.AUTOMATIONS)`, `_managed_module` + `_lock_department_module` (fresh READ access, department row FOR SHARE, module FOR UPDATE, `require_department_manage`), and `_database_errors`. Module-level `manage` and readers get 403; a hidden module 404.

| Method and path | operationId | Request | Success | Errors |
|---|---|---|---|---|
| `GET /api/modules/{module_id}/automations` | `list_module_automations` | `StandardListRequest`, sort `position`/`name` | `200 StandardListResponse[AutomationResponse]` | 403, 404 |
| `POST /api/modules/{module_id}/automations` | `create_module_automation` | `AutomationCreate` (no `enabled`: starts off) | `201`, `Location: /api/automations/{id}` | 409 `name_conflict`, 409 `limit_reached`, 422 `automation_invalid` |
| `GET /api/automations/{automation_id}` | `read_automation` | — | `200` | 404 |
| `PATCH /api/automations/{automation_id}` | `update_automation` | `AutomationUpdate` (any field, incl. `enabled`), `If-Match: <updated_at>` | `200` | 412, 428, 409 `automation_needs_repair` (enable in repair), 409 `poster_cannot_post`, 422 |
| `DELETE /api/automations/{automation_id}` | `close_automation` | — | `204` (soft) | 404 |
| `GET /api/automations/{automation_id}/runs` | `list_automation_runs` | `StandardListRequest`, sort `created_at` (default desc), filter `state` | `200 StandardListResponse[AutomationRunResponse]` | 403, 404 |
| `POST /api/modules/{module_id}/automation-trials` | `try_module_automation` | `{automation, record_id}` | `200 TrialResponse` | 404 record hidden, 422 |
| `GET /api/modules/{module_id}/automation-targets` | `list_automation_targets` | — | `200 {modules: [{id, name, fields, links_to_this}], channels: [{id, name}], board: {id, stages: [{id, name}]} \| null, groups: [{id, name}], people: [{id, name}]}` | 403, 404 |
| `GET /api/departments/{department_id}/automations` | `list_department_automations` | `StandardListRequest`, sort `name`/`module` | `200 StandardListResponse[AutomationResponse]` | 403 (needs department `manage`), 404 |

`AutomationResponse`: `id, module_id, module_name, name, enabled, enabled_by, when_kind, when_field_id, when_condition, match, conditions, actions, repair, position, last_run: {state, created_at} | null, created_at, updated_at, performed_by`. `AutomationRunResponse`: `id, created_at, record_id, record_title` (title only when the caller reads the module; else null), `state, message, summary, posts: [{state, failure}]`.

Errors are the guards shape: `{"detail": {"code": "automation_invalid", "message", "path": "actions[2].field_id", "reason"}}` with `reason` one of `target_not_writable`, `outside_department`, `field_unavailable`, `link_not_to_this_module`, `recipient_not_reader`, `group_not_manageable`, `template_invalid`, `expression_invalid`, `limit_reached`. Pydantic validation stays 422 [`fastapi-api-design` rule 7].

Every write re-runs the validation of the whole definition under the locks (reach checked at save, D13). A `PATCH` that saves a valid definition clears `repair`; it does not switch the rule on.

Route obligations:

- `frontend/api-route-manifest.json`: one entry per route with its adapter (`openview/adapters/rules-api.ts`).
- `backend/operations/sample/controls/automations.py`: a sample-run control modeled on `guards.py` [O], covering list, create, update, try, runs, targets, department list and close.
- `backend/AGENTS.md` API bullet: add rules to the D4 OpenView `automations` exception.

## 7. UI

Layout follows `ui-ux-pro-max`; visual treatment follows `impeccable` later. Permission boolean: `canManageCalculated` [O: screens spec section 0]. When it is false, nothing renders. Desk: the section shows "Available in Office", as guards do.

### 7.1 Rules section

`module-automations.tsx` (701 lines [O]) renders a fourth section after Calculated fields, Links and Guards. New `components/module-rules-section.tsx` holds it; `module-automations.tsx` gains the mount only.

- Heading "Rules", button "+ Rule" (accessible name "Add rule").
- Row: one sentence from `domain/rule-words.ts` `ruleSentenceParts` (the `SentencePart` pattern of `guard-words.ts` and `trigger-sentence.tsx` [O]), for example "When a Paylist's Status changes to Approved → create a Disbursement linked to it". After it: an On/Off badge, "Needs repair" (text) when `repair` is set, the last run state and time, then buttons "Edit <name>" and "Delete <name>".
- Empty: "No rules yet" with "+ Rule" in the same place. Loading: delayed skeleton rows. Error: "Rules could not load." and "Try again".

### 7.2 Editor

`components/rule-editor.tsx` in `AutomationSheetFrame` (`automation-sheet.tsx` [O]): right side panel, full screen below 640px, pinned action bar. Order:

| # | Element | Contract |
|---|---|---|
| 1 | Title | "New rule for <module>" / "Edit <name>" |
| 2 | Start from an example | Chips while untouched (create only), from `domain/rule-presets.ts`: "Set a value when a record is created", "Create a linked record when Status changes", "Notify when a value drops below a limit", "Post in a channel when a record is created". They fill the draft only |
| 3 | Name | Input, required |
| 4 | When | Picker: "A <module> is created", "<field> changes", "<field> crosses a limit"; field picker (calculated fields included); for a limit, operator plus value or field expression ("10% of Budget" builds `{Budget} * 0.1`) |
| 5 | If | Condition rows reused from the guard editor: extract `ConditionRows` from `guard-editor.tsx` (1,457 lines) into `components/condition-rows.tsx`, used by both. Adds "Linked record field" operands from single-valued outgoing links. "All / any" toggle |
| 6 | Then | Ordered action list: "Add action" menu with the five kinds, "Move up", "Move down", "Remove action <n>". One editor per kind in `components/rule-action-editors.tsx`: set field (field picker, then value: fixed, copy, or the calculated-field Build/Write expression editor [O: `calculated-builder.tsx`]); create record (module of this department, link picker filtered to links into this module, value rows); notify (people, groups, "the person in <User field>", message); post (department channels only, message); Board card (stage, title, description) |
| 7 | Templates | `components/template-text-input.tsx`: text area plus "Insert a field" chips that insert `{Field}` / `{Link → Field}` |
| 8 | Try on one record | `components/rule-try-panel.tsx`: record picker (search on the module's records), "Try", then the would-be results in the order of the actions, the refusals, and the note "Guards run when the rule runs." It sends the current draft |
| 9 | Enabled | Switch, off on create (D12). On save with posts it shows "Posts in #<channel> as you". Disabled while in repair, with the reason |
| 10 | Runs | `components/rule-runs-panel.tsx` (edit mode): state label ("Succeeded", "Failed", "Stopped: loop", "Skipped: conditions not met", "Refused: outside the department"), record title, message, time; load more (offset) |
| 11 | Actions | "Cancel", then "Add rule" / "Save changes" |

At 390px the panel is full screen, rows stack one control per line, every control is at least 44px, and the page does not scroll sideways (AC-24).

### 7.3 Department index (D3)

`components/department-automations.tsx` in the OpenView department page, managers only: every module of the department (the sidebar's list), each with its rules as rows with the same sentence and state, linking to `?section=views&module=<id>&tab=automations`, or "No rules yet". Each module has **Add a rule**, which opens that tab with the new-rule panel (`&add=rule`, removed once used). With more rules still to load, only modules with a loaded rule show. Data: `list_department_automations`.

### 7.4 Data layer

`adapters/rules-api.ts` (Zod schemas for section 6), query keys in `openview-queries.ts` (`rules(moduleId)`, `ruleRuns(id)`, `ruleTargets(moduleId)`, `departmentRules(departmentId)`). Mutations invalidate `rules` and `departmentRules`. Try is a mutation, never cached. No SSE entity is added: the backend publishes only listed entities [O: `platform/events/models.py`], and guards also refresh by mutation; the runs list refetches when opened and by "Refresh".

## 8. Work units

Each unit names its criteria and narrowest proof. At most three units run at once.

| # | Unit | Write scope | Criteria | Depends on | Proof |
|---|---|---|---|---|---|
| E-U1 | Schema | `sandbox/automations/models.py`, `model_registry.py`, revision, `platform/scheduling/models.py` (kind, check, index), `operations/reset/models.py`, `lifecycle/execution.py`, `planning_scope.py`, `batch_dependencies.py` (purge lists) | AC-E1 (key) | — | `alembic upgrade head` + `alembic check`; reset dry-run lists the tables |
| E-U2 | Definitions and routes | `automations/schemas.py`, `validate.py`, `templates.py` (parse/resolve only), `openview/automations/rules_router.py`, `app/main.py` | AC-12 (starts off), AC-16 (save refusal), AC-19, AC-E10, AC-E12 | E-U1 | `tests/automations/test_rule_routes_integration.py` |
| E-U3 | Engine S4 | `automations/engine.py`, `when.py`, `conditions.py`, `plan.py`, `apply.py`; `record_triggers/runner.py` (calls and trigger savepoint), `execution.py` (`_terminalize`), `outbox.py` (`enqueue_child_created_event`), `relationships/edges.py` + `mutations.py` (use `stage_edge`), `guards/evaluate.py` (optional path resolver for CO-2) | AC-11, AC-13, AC-14, AC-17, AC-19, AC-E1 to AC-E3 | E-U2 | `tests/automations/test_rule_engine_integration.py` |
| E-U4 | Outside actions S5 | `apply.py`/`plan.py` (notify, post, card parts), `templates.py` (render), `automations/delivery.py`, `comms/jobs/worker.py` (lane), `platform/scheduling/notification_sources.py`, `automation_notifications.py`, `notification_router.py` (dispatch line) | AC-15, AC-16, AC-E4 to AC-E6, AC-E11 | E-U3 | `tests/automations/test_rule_outside_actions_integration.py` |
| E-U5 | Try | trial route in `rules_router.py`, `plan.py` read-only guarantee | AC-12, AC-E7 | E-U4 | `tests/automations/test_rule_trial_integration.py` |
| E-U6 | Repair | `automations/repair.py`, hooks in `calculated/repair.py` (`repair_impacts`, `apply_repairs`, `clear_repairs`), `publications/schemas.py` | AC-20, AC-E9 | E-U2 | `tests/sandbox_publications/test_publication_automation_repair_integration.py` |
| E-U7 | Retention | `platform/scheduling/retention.py` | AC-E13 | E-U1 | `tests/scheduling/test_automation_retention_integration.py` |
| E-U8 | Frontend data layer | `rules-api.ts`, `openview-queries.ts`, `domain/rule-words.ts`, `domain/rule-presets.ts`, `notifications-api.ts`, `notification-kind.ts`, `sandbox/state/api.ts` and `publish-change-groups.tsx` (3.5), `frontend/api-route-manifest.json`, isolated tests | AC-E11 (sentences) | E-U2 contract | `tests/isolated/openview/rule-words.spec.ts` |
| E-U9 | Editor | `condition-rows.tsx` (extraction), `guard-editor.tsx` (uses it), `rule-editor.tsx`, `rule-action-editors.tsx`, `template-text-input.tsx`, `rule-try-panel.tsx` | AC-12 | E-U8 | http spec |
| E-U10 | Section, runs, index, wiring | `module-rules-section.tsx`, `module-automations.tsx` (mount), `rule-runs-panel.tsx`, `department-automations.tsx`, `server-backed-views-workspace.tsx` (wiring only) | AC-17 (label), AC-20 (badge), AC-24 | E-U8, E-U9 props | http spec |
| E-U11 | http specs | `frontend/tests/http/openview-rules.spec.ts` and its mock helper | AC-12, AC-14, AC-16, AC-17, AC-20, AC-24 | E-U10 | the spec |
| E-U12 | Sample control | `backend/operations/sample/controls/automations.py` and its registration | route coverage | E-U5 | sample control test beside `test_sample_control_guards.py` |
| E-U13 | Docs | `docs/architecture/03`, `06`, `08`, `14` (rule paths), `backend/AGENTS.md` bullet, glossary rows "Automation" and "Trigger", `CHANGELOG.md`, plan status | — | all | none (docs only) |

Parallel lanes: after E-U2, run E-U3, E-U6 and E-U8 together (no shared files: E-U6 touches `calculated/repair.py`, E-U3 does not). E-U7 joins any free lane after E-U1. E-U9 follows E-U8 while E-U4 runs. Caution for E-U13: `21-glossary.md` holds the owner's uncommitted edits; add rows only after the owner commits them, and never overwrite them.

### Engine criteria

| ID | Criterion |
|---|---|
| AC-E1 | One run per event and rule. A claim that fails after the rule phase and retries leaves exactly one run, one notification per person, one card and one post |
| AC-E2 | On one event, triggers run first, then rules in `position, created_at, id` order. A rule sees the values that earlier rules wrote |
| AC-E3 | A guard refuses rule A's write: A's run is `failed` "Refused by guard <name>", nothing A wrote remains, and rule B on the same event still runs. A trigger write refused by a guard gives `failed` trigger runs and no retry |
| AC-E4 | A stored post to a channel that has moved to another department, or a create in a module that has moved, gives `refused`; nothing is written for that rule |
| AC-E5 | A notify recipient who cannot read the module gets nothing; a recipient who later loses read no longer sees the notification |
| AC-E6 | A post is sent once even when delivery runs twice. When the poster can no longer post, the post is `failed` and the run list says why |
| AC-E7 | A trial on a draft returns the planned effects and writes no row in any table (audit, events, runs, notifications, posts, cards, records) |
| AC-E8 | On Desk every rule route answers 403 `edition_required`, and a queued event runs no rule |
| AC-E9 | Removing a field a rule uses switches the rule off with "Needs repair"; a reopen clears the repair and the rule stays off |
| AC-E10 | The 51st rule on a module, an 11th action, an action on another department's module and a calculated target are refused at save with the 422 or 409 code |
| AC-E11 | Templates render `{Field}` and `{Link → Field}` as display values, empty for a missing value, and never mention anyone |
| AC-E12 | The department index lists the rules of every module of that department for a department manager and refuses a module-level manager |
| AC-E13 | Retention deletes runs and posts older than 90 days before their events, and never a run with a pending post |

## 9. Test placement and security

Backend integration tests use `pytest.mark.integration` and run focused with `python3 scripts/run_tests.py backend section api --layer integration --match <name>`; unit tests with `uv run pytest --no-cov <file> -k <name>`. CI runs the full suites.

| Criterion | File | Layer |
|---|---|---|
| When matching, threshold crossing, condition compare, template parse and render, sentence parts | `tests/automations/test_rule_when_unit.py`, `test_rule_templates_unit.py`; `frontend/tests/isolated/openview/rule-words.spec.ts` | unit, isolated |
| AC-12 (off on create), AC-16 (save refusal), AC-19, AC-E10, AC-E12, AC-E8 | `tests/automations/test_rule_routes_integration.py` | integration |
| AC-11 rules and triggers, AC-13, AC-14, AC-17, AC-E1 to AC-E3 | `tests/automations/test_rule_engine_integration.py` (call `execute_claim` directly; failure retry through `worker._run_claim`) | integration |
| AC-15, AC-16 run time, AC-E4 to AC-E6, AC-E11 | `tests/automations/test_rule_outside_actions_integration.py` | integration |
| AC-12 Try, AC-E7 | `tests/automations/test_rule_trial_integration.py` (row counts of every touched table before and after) | integration |
| AC-20, AC-E9 | `tests/sandbox_publications/test_publication_automation_repair_integration.py` | integration |
| AC-E13 | `tests/scheduling/test_automation_retention_integration.py` | integration |
| Editor, Try panel, runs list, "Stopped: loop" label, Needs repair badge, AC-24 at 390×844 | `frontend/tests/http/openview-rules.spec.ts` | http |

Test ledger: new tests that replace or weaken no assertion need no ledger row; a changed assertion in the trigger runner tests (savepoint behaviour) gets its row in `docs/plans/test-ledger.md`, checked by `scripts/assertion_guard.py --base main`.

Security notes for the `webapp-security-review` pass (S4 and S5 change authorization and take untrusted input):

| Risk | Control | Evidence |
|---|---|---|
| Authorization: a module manager or reader edits rules | Department `manage` through `require_department_manage` under fresh-access locks, on every route incl. runs, targets and trials | route tests for member, module `manage`, guest |
| Reach bypass: a stored id points outside the department (D13) | Save validation under locks, then a structural check on every run (module department, channel department, Board by department, never a client id) | AC-16, AC-E4 |
| Confused deputy: the rule writes with more power than its editor | The editor can only name targets inside the department they manage; the rule writes as "Automation: <name>" with no user, and only inside the department | AC-19 test, audit label assert |
| Notification leak | Run-time reader intersection plus read-time `module_filter`; the row holds no text | AC-15, AC-E5 |
| Trial disclosure | Needs department `manage` and module read; reads only that record; rolls back | AC-E7 |
| Template injection | Tokens resolve to stored ids at save; render is plain text, length-capped; mentions only through explicit command fields; Comms and Boards render text, not HTML [assumption: E-U4 checks both renderers] | AC-E11 |
| Posting as a person | Only `enabled_by`, who consented by switching the rule on; prefix "Automation: <name> — "; `authorize_send` on every delivery | AC-E6 |
| Loop and fan-out | Shared depth 10 and budget 100, all-or-nothing per rule; 10 actions, 50 recipients, 50 rules per module | AC-17 |
| Cross-organization | `org_id`, composite FKs and RLS on the three tables; worker per organization [O] | migration check |
| Retention | Runs, posts and messages leave after 90 days; notifications without a run hide | AC-E13 |

## 10. Resolved questions

Decided on 2026-12-06 by the work lead (delegated authority); part of the contract.

| ID | Decision | Reason |
|---|---|---|
| Q1 | When kinds are record-created, field-changed (optional field) and threshold-crossed; no schedule | The queue emits only these subjects for records [O]; schedules are S6 |
| Q2 | (Plan O2) Rules run by `position`, then `created_at`, then `id`, after all triggers | Matches the trigger order rule; D11 |
| Q3 | (Plan O4) 50 rules per module, 10 conditions, 10 actions, 50 recipients per notify, templates 300 / 1,000 / 200 characters (notify / post / card title) | Enough for the researched rules |
| Q4 | A rule on a depth-10 event, or without budget for all its actions, writes nothing and records `stopped_loop` | All-or-nothing keeps a run explainable; triggers keep their own behaviour |
| Q5 | Comms posts are authored by `enabled_by` and prefixed with the rule name | `author_id` is a required user [O]; a system user would touch every Comms reader. If the poster loses posting rights, the post fails and the run says so; switching the rule on again changes the poster |
| Q6 | Set-field expressions use same-record fields and calculated fields, no link paths | Q13 of the S1 spec: a linked value comes through a lookup field |
| Q7 | Try is `POST /api/modules/{id}/automation-trials` with a draft body, not `POST …/automations/{id}/try` | A noun path (`fastapi-api-design` rule 1), and the editor can try before the first save |
| Q8 | A When that does not match writes no run row; a matched When with unmet conditions writes `skipped` | Keeps the run list about this rule |
| Q9 | CO-2 reads a single-valued outgoing link path in a condition's `left`; `guards/evaluate.py` takes an optional path resolver, and guards keep passing none | The brief asks for link paths; guards stay unchanged |
| Q10 | AX-CR links through a relationship field on the target module that points to the source module | Matches "Disbursement linked to the paylist" and the existing edge direction rules |
| Q11 | AX-BC creates objective cards only | A record card is unique per Board and record [O] |
| Q12 | A reopen clears the repair, and the rule stays off | Turning a rule back on is a person's decision (safer than the guard behaviour) |
| Q13 | Run-time reach failures are `refused`, not repair | D16 repair covers fields, links and modules; a moved channel or archived Board is a run-time fact |
| Q14 | Runs keep 90 days for every event state; events wait for their runs | The notification message lives in the run |
| Q15 | The trigger phase runs in a savepoint and a guard refusal fails its runs without retry | AC-11 names retiring-trigger writes; a refusal is deterministic, so retrying wastes attempts |
| Q16 | The department index (D3) is in PR 2, as a read-only list | S4 lists it in the plan; the S1 spec deferred it here |
| Q17 | Notification text lives in the run summary; the notification row stays content-free | Keeps the notification table rule [O] |
| Q18 | AX-CM delivery is a post-commit outbox, delivered by the Comms jobs worker | `send_message` owns its commit [O]; the outbox keeps the event transaction atomic |
| Q19 | Rule runs set `db.info[AUDIT_CONTEXT_KEY]` to `AuditContext(performed_by=None, actor_label=f"Automation: {name}"[:100], request_method="AUTOMATION", request_path=f"/internal/automations/{id}")` | `AuditSession` listeners already read `AuditContext` from `db.info` to set both `AuditLog.actor_label` and `performed_by=None`, matching `record_triggers/runner.py` with no `AuditSession` changes |
| Q19 | (E-U8) `automation-notice` accepts optional `message` and renders `"Automation: <name>"` linking to `?section=views&module=<id>&tab=automations`; `rules-queries.ts` holds query options; `rule-presets.ts` exposes the 3 starter examples | Matches the strict `.strict()` schema while never requiring message text on the row, and keeps rule schemas out of the Comms/shell bundle |
| Q19 | `PublicationCounts` excludes `guard` and `automation` `needs_repair` items; `clear_repairs` leaves `enabled = false` and checks target modules | Keeps the `PublicationCounts` wire shape fixed while letting `publication_plan` review guards and rules; matches Q12 and D16 |
| Q20 | (E-U9) Set-field expressions use a single input with `{Field}` chips (`RuleExpressionInput`); create mode shows a disabled off switch labeled `"Off until you turn it on"`; `RuleTryPanel` shows `"Not available yet"` only on 404 and substitutes `"Draft rule"` when trying an unnamed draft | Matches Q6 same-record numeric grammar without embedding the calculated-field Build/Write panel, enforces D12 on create, and lets managers test an unsaved draft before naming it |
| Q21 | (E-U4) Run summary `detail["summary"]` stores `"Notified <n> people"` / `"Notified 50 of <total> people"`, `"Posted in #<channel>"`, and `"Added a card"`; `AutomationPost.failure` stores `"Post failed: <person> cannot post in #<channel>"`; empty rendered `board_card` title fails the run instead of hitting `ck_board_cards_kind_columns`; Comms worker lane is named `"automation_posts"` | Keeps `AutomationRunResponse` compatible with the `.strict()` frontend schema, satisfies `_CAUSE_LIST` (`[a-z_]+`) in `observability.py`, and avoids DB check violations on blank templates |
| Q21 | (E-U10) In `module-automations.tsx`, `ModuleRulesSection` sits full-width below the 3-column grid (Calculated fields, Links, Guards); `AppNavigation` reuses `auditDepartmentsFor` for the department `"Automations"` link (zero added shell bytes); `DepartmentAutomations` redirects non-department-managers and shows `EditionPreview` on Desk | Preserves the 3-column PR 1 layout while giving rule rows width for switch/Runs/Edit/Delete controls, keeps `/comms` cold JS within budget, and protects D3 access and Desk gating |

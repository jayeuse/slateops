# Automations: calculated fields, links and guards (S1 to S3)

> **Status: in progress (2026-12-06), PR #147. S1 to S3 backend built.**
>
> **Note (2026-12-13, PR #156):** PR #156 removed record triggers ([trigger removal](../plans/trigger-removal.md)). The "record triggers keep their matching" preserved behavior below is superseded.

Technical contract for slices S1 to S3 of the [automations plan](../plans/automations.md). The plan's decisions D1 to D18 are fixed; this spec says how to build them. It covers AC-3 to AC-11, AC-24 (the 390px part for the calculated-field editor) and AC-26. Labels: **[O]** observed in code at `f1366b47`, **[P]** proposed here, **[A]** assumption that an implementer checks first.

## Outcome and preserved behavior

Department managers add formula, rollup and lookup fields and in-department links from OpenView, and add guards that refuse or warn on save. Stored values follow every record write in the same transaction.

Preserved:

- Sheets behave as today: `openview/worksheets/expression.py` keeps its public names and `tests/worksheets/test_worksheet_expression*.py` pass unchanged.
- Record triggers are removed by PR #156 (note above); their matching is gone with them.
- Relationship access stays: link writes need `write` on the source module and `read` on the target ([03-domain-architecture](../architecture/03-domain-architecture.md), relationships paragraph).
- Record reads keep the projection contract of [06-data-architecture § Record reads and projections](../architecture/06-data-architecture.md#record-reads-and-projections).
- Admins keep sole control of Sandbox structure, lifecycle and cross-department links.

Excluded: automations (S4+), date functions (S6), status paths (S7), the department Automations index, lifecycle preview listing of dependents, search indexing of calculated values.

## 1. Data model and migration

### 1.1 Calculated field: a new field type

[P] Add `FieldType.CALCULATED = "calculated"` (`sandbox/fields/models.py`) and extend `ck_fields_type`. A new type fails closed at every consumer that switches on type, where a config flag on a `number` field would pass silently. Consumers to update (each one either refuses or handles the type):

| Site | Change |
|---|---|
| `fields/validation.py` `field_config`, `validate_record_data`, `validate_field_value` | Calculated config schema; refuse any value for the type |
| `records/mutation_validation.py` `validate_record_mutation` | Issue `calculated_field_read_only` (422) when `data` names a calculated field, like the relationship rule there |
| `records/importing.py` `selected_import_fields` | Refuse a mapping or default to a calculated field |
| `record_triggers/runner.py` `_apply_actions` | Skip a calculated target, as it skips relationship |
| `records/query.py` `field_expression`, `_record_data_projection` | Read the value table (section 7) |
| `records/query.py` `validate_fields`, `comparison_value`; `export.py` `format_cell`, `xlsx_cell`; `grouping.py` `_typed_group_value`; `display.py` | Use one helper `effective_type(field)` (the `result_type` for a calculated field) [A: the list comes from files that use `FieldType.`; grep `FieldType.` and `field.type` under `records/` and `openview/` and route each hit through the helper] |
| `publications/executor.py` `_apply_title_fields`, `records/display.py` `record_title` | Not allowed as a title field (allowlist unchanged) [O] |
| `platform/search/query.py` (line 199) | No change: search skips calculated values (known item) |
| `openview/worksheets/candidates.py`, `projection.py` lookup | Section 7 |

[P] `fields.config` for the type:

```json
{"expression": "<stored form>", "kind": "formula|rollup|lookup",
 "result_type": "number|decimal|int|text|date|datetime|select|user|boolean",
 "source_field_id": "<uuid, lookups only>", "repair": null}
```

`kind` and `result_type` come from the parsed tree, never from the client. `repair` is `null` or `{"reason": "field_closed|field_retyped|module_closed|link_closed", "field_id": "<uuid>"}`. A config write is an audited field update [O: `Field` inherits `BaseModel`].

### 1.2 Department ownership and provenance

[P] Add `fields.added_by_department_id` (nullable, composite FK `(org_id, added_by_department_id)` to `departments`, `RESTRICT`). Not-null means "added in OpenView". It cannot live in `config`, because `ck_fields_relationship_metadata` forces `config = '{}'` on relationship rows [O]. A check: `added_by_department_id IS NULL OR type IN ('calculated', 'relationship')`. D2 ownership is the module's **current** department; the column only records provenance for the Sandbox label (AC-5).

### 1.3 Value table (D6, D6a)

[P] `calculated_values` in `sandbox/calculated/models.py`, inheriting `Base` with `__audit_enabled__ = False`:

| Column | Type | Rule |
|---|---|---|
| `org_id` | uuid | FK `organizations`, part of the key |
| `record_id` | uuid | composite FK to `records (org_id, id)`, `ON DELETE CASCADE` |
| `field_id` | uuid | composite FK to `fields (org_id, id)`, `ON DELETE CASCADE` |
| `value` | jsonb, nullable | Same JSON shape the record stores for `result_type` [A: decimals as the record stores them; check `validate_field_value`] |
| `computed_at` | timestamptz | server default `now()` |

Primary key `(org_id, record_id, field_id)`; index `(org_id, field_id)` for module-wide sort and the repair clean-up. RLS policy added by hand in the revision, following the `POLICIES` of root `e46611902f25` ([06-data-architecture § Organizations and row-level security](../architecture/06-data-architecture.md#organizations-and-row-level-security)).

Read and write contract [P]: record `data` never carries a calculated key, in any response. Responses carry values in a separate `calculated` object (3.5), and projections in a separate projected column (section 7). Reason: the frontend sends `data` back on edit (`openview/adapters/records-api.ts` `updateOpenViewRecord` "Replaces the active values") [O], and section 1.1 refuses calculated keys in `data`.

Precedents for an unaudited derived table: `ReportRunRow` (`openview/reports/models.py`, "the run's audit row holds the row count", decision D9) and `ReportRunEligibleUser`; `WorksheetRealtimeGrant` is the precedent for `Base` plus `ON DELETE CASCADE`. Cascade lets lifecycle purge (`lifecycle/execution.py` `_purge_instances`) remove values with no code change [O: purge deletes records and fields through `db.delete`].

[O] `reject_bulk_mutations` (`manage/audit/listeners.py`) refuses every non-select ORM execute on `AuditSession`, unaudited tables included. Value writes are therefore per-row ORM: `db.get(CalculatedValue, key)`, then set or `db.add`; deletes are `db.delete(row)`. A backfill uses `db.add_all` plus `flush` in chunks of 500.

### 1.4 Manager-added links (D4, D5)

[P] A link is a normal `type = 'relationship'` field row with `added_by_department_id` set and no `SandboxBinding`. Both modules must be in the same department at creation. Edges are ordinary `relationship_edges` rows and use the existing routes.

### 1.5 Guard storage (S3)

[P] `record_guards` in `sandbox/guards/models.py`, inheriting `BaseModel` (audited, like other definitions):

| Column | Rule |
|---|---|
| `org_id`, `module_id` | composite FK to `modules`, `RESTRICT`; unique `(org_id, id)` |
| `name` | 1 to 120 chars; unique per module among live guards (partial index) |
| `mode` | `refuse` or `warn` (check) |
| `kind` | `condition` or `required_when` (check) |
| `match` | `all` or `any` |
| `conditions` | jsonb list, 1 to 10 items `{left, operator, right}`. `left` is a stored expression or a single field reference; `right` is a stored expression or `{"literal": value}` typed by `left`'s field type (a select option id, a user id, a date, text), validated like `records/query.py` `comparison_value` and compared like `record_triggers/runner.py` `_compare` [O: both exist]. Operators `< <= = != > >= empty not_empty`; "Status = failed" is `{left: "{f:<status>}", operator: "=", right: {"literal": "<option id>"}}` |
| `required_field_id` | uuid, set only for `required_when` (check) |
| `message` | 1 to 200 chars |
| `enabled` | bool; `false` while `repair_reason` is set |
| `repair_reason` | nullable text, same codes as 1.1 |

Delete is soft (`is_deleted`). Purge [P]: `_purge_instances` (`lifecycle/execution.py`) deletes from a fixed entity list [O], so add `record_guards` to `model_by_table` and the delete order before `modules`, and load the rows in `lifecycle/planning_scope.py` `_load_scope` [A].

### 1.6 Sandbox publish and unbound fields (D5, AC-5)

Observed facts:

1. `stage_bound_names_and_positions` (`publications/structure_mutations.py`) loops only over `bindings`, so it leaves unbound fields' names and positions alone [O].
2. `_plan_removed_items` (`publications/planner.py`) closes only bound items [O].
3. `_apply_fields` and `_apply_relationships` (`publications/executor.py`) give bound fields dense positions `0..n-1` from the design alone [O].
4. `_validate_schemas` → `validate_module_schema` (`fields/validation.py`) requires all active positions of a module to be contiguous from 0 and names unique [O].
5. `live_name_blockers` (`publications/preflight.py`) checks department and module names, not field names [O].

So D5's assumption fails: a module with a manager field breaks the next publish that adds or removes a field (position collision at `flush`, or "positions must be contiguous"), and a design field with the manager field's name collides on `uq_fields_module_name_active`. Both surface outside the executor's `try`. Minimal change [P]:

- `stage_bound_names_and_positions`: also add `10_000_000` to the position of every live unbound field in the bound modules (names stay).
- New `place_unbound_fields(db, modules, actor_id)` in `structure_mutations.py`, called once in `apply_publication` after `_apply_relationships`: per live module, place live unbound fields after the bound ones, keeping their previous order.
- `live_name_blockers`: add blocker `field_name_conflict` when a design field or link name equals a live unbound field name in that module. The admin renames one side.

`executor.py` gains one line (494 → 495). Lifecycle field moves (`_apply_field_positions`) already work from the full plan [A: `plan.field_positions` lists every live field of the module; check `lifecycle/planning.py`].

## 2. Expression engine (D8)

[P] Move the grammar to `backend/app/common/expressions/`:

| File | Content |
|---|---|
| `grammar.py` | Tokens, `_Parser`, nodes (`Number`, `Ref`, `Negate`, `Binary`, `Call`, `Parsed`), limits, `stored_text`, `renamed`, `references`, `ExpressionError` |
| `paths.py` | `PathRef` node and the field resolver |
| `evaluate.py` | Python `Decimal` evaluator |

`openview/worksheets/expression.py` keeps the sheet-only parts (`_Resolver` for `c…` keys, `check_expressions`, `_graph`, `_saved_form`) and re-exports the moved names, so its eight importers (`structure_save.py`, `compile.py`, `projection.py`, `sheet_lookup_*`, `create_sources.py`, `export.py`, `from_sheet.py`) and the tests do not change. Sheets keep compiling to SQL (`compile.py`) [O]; fields evaluate in Python on save, because their values are stored.

Grammar change [P]: the parser takes a `resolve` callable and a `functions` set. Sheets pass today's set; fields pass `SUM AVERAGE MIN MAX ROUND COUNT`. `COUNT` and path references are refused for sheets.

Field references:

| Editor form | Stored form | Node |
|---|---|---|
| `{Salary}` | `{f:<field uuid>}` | `Ref("f:<uuid>")` |
| `{Receivable → Budget}` (link on this module) | `{l:<link uuid>:out:<field uuid>}` | `PathRef(link, "out", field)` |
| `SUM({Paylists → Salary})` (link on the other module, pointing here) | `{l:<link uuid>:in:<field uuid>}` inside `SUM` | `Call("SUM", (PathRef(link, "in", field),))` |
| `COUNT({Paylists})` | `{l:<link uuid>:in}` | `PathRef(link, "in", None)` |

An incoming link shows in the editor as the source module's name, or "<module> via <link name>" when two links come from one module. Renames are safe because the stored form holds ids [O: the sheet design stores keys].

Rules [P]:

- One hop only. A rollup or lookup source must be a stored field or a formula; never another rollup or lookup. This bounds a write to one parent level.
- A multi-valued path (`in`, or `out` with `relationship_multiple_targets`) must be the only argument of `SUM COUNT MIN MAX`. A single-valued `out` path may be used directly (lookup). A lookup is a whole expression that is one single-valued path; `result_type` is the source field's type.
- Formula references stay in one record; formulas may use other calculated fields of the record. The sheet `_graph` rules apply: no loops, chain at most 10, expanded size at most 2,000 nodes.
- Both linked modules must be live and in the module's department (D4).
- Limits: the sheet limits (`MAX_NODES`, `MAX_DEPTH`, characters). O4: measure in S1 and record the formula length limit here.

Evaluator API [P]:

```python
def evaluate(node: Node, values: Callable[[str], Decimal | None],
             rollup: Callable[[PathRef, str], Decimal | None]) -> Decimal | None
```

A missing operand gives `None`; division by zero gives `None`; `ROUND` uses `ROUND_HALF_UP` [A: match `compile.py`'s SQL `round`]. Lookups bypass the evaluator and copy the source value.

## 3. Routes

All routes are under `/api`, use route-local `HTTPException` details, and set `Cache-Control: private, no-store`. They are the D4 exception to "fields only change through the Sandbox publish" (`backend/AGENTS.md` API conventions): only `type = 'calculated'` rows and manager links, never Sandbox-bound fields. Update that bullet in `backend/AGENTS.md` in S1.

### 3.1 Access check

[P] Add `require_department_manage(db, actor, department_id)` to `access/policy/checks.py`, reading `effective_levels(db, actor).department_level(department_id) == AccessLevel.MANAGE` (admins pass through `unrestricted`). This is the rule `charts/service.py` `locked_source` applies today [O]; module-level `manage` does not count [O: `EffectiveAccess.department_level` reads department rows only]. Writes first call `require_fresh_module_access(..., level=READ)` for the module (access locks before structure locks, as in `locked_source`), then lock the department row `FOR SHARE` and the module row(s) `FOR UPDATE` with `lock_modules` (sorted) — never `FOR SHARE` first, because two concurrent writers upgrading a share lock deadlock — then call `require_department_manage`. A failure is `403 {"detail":"Forbidden"}`; a module the user cannot read is `404` (`module_hidden`). A guest never passes (guests are capped at `read`).

### 3.2 Calculated fields (S1)

| Method and path | Request | Success | Errors |
|---|---|---|---|
| `POST /api/modules/{module_id}/calculated-field-checks` | `{name?, expression}` (editor form, `extra="forbid"`) | `200 {expression, kind, result_type, preview: {record_id, value} \| null, warnings: [{code, module_id, module_name}]}` | `422 {"detail":{"code":"expression_invalid","message","reason","reference"}}` |
| `POST /api/modules/{module_id}/calculated-fields` | `{name, expression}` | `201` `FieldResponse`, `Location: /api/fields/{id}` | `409 field_name_conflict`, `409 limit_reached`, `422 expression_invalid` |
| `PATCH /api/calculated-fields/{field_id}` | `{name?, expression?}`, `If-Match: <updated_at>` | `200` `FieldResponse` | `412`, `428`, `409 field_name_conflict`, `422 expression_invalid` |
| `DELETE /api/calculated-fields/{field_id}` | — | `204` (soft close) | `409 {"detail":{"code":"field_in_use","message","dependents":[{kind,id,name}]}}` |

The check route writes nothing. The `readers_cannot_read_source` warning (D9, AC-8) lists each linked module where `module_reader_ids(db, linked) ⊉ module_reader_ids(db, this)` (`access/policy/readers.py`). `PATCH` that saves a valid expression clears `repair`. Create and `PATCH` backfill every live record of the module in the same transaction (AC-3), under the module row lock, which every record write already takes [O: `records/router.py` `_lock_active_module`]. A rollup also locks the source module (both through `lock_modules`, sorted), because a concurrent child save cannot see the uncommitted field and would skip its parent. Positions: a new field takes position = the count of active fields (appended); a delete moves each later active field up by one, staging with `+10_000_000` first as `lifecycle/execution.py` `_apply_field_positions` does [O], so `validate_module_schema`'s dense positions hold.

`FieldResponse` (`fields/schemas.py`) gains `added_by_department_id: UUID | None` (additive).

### 3.3 Links (S2)

| Method and path | Request | Success | Errors |
|---|---|---|---|
| `POST /api/modules/{module_id}/links` | `{name, target_module_id, multiple_targets, multiple_sources}` | `201` `FieldResponse` | `404` target hidden; `409 link_outside_department`; `409 field_name_conflict` |
| `DELETE /api/links/{field_id}` | — | `204` | `409 field_in_use`; `409 not_manager_link` for a bound field |

The target list in the editor is `GET /api/modules?department_id=<own>` [A: filter exists; else filter client-side from the module list]. Edges use the existing `/api/relationships` routes.

### 3.4 Guards (S3)

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/modules/{module_id}/guards` (`StandardListRequest`, sort `position`/`name`) | `200 StandardListResponse[GuardResponse]` | `403`, `404` |
| `POST /api/modules/{module_id}/guards` | `201` `GuardResponse` | `422 guard_invalid` |
| `PATCH /api/guards/{guard_id}` (`If-Match`) | `200` | `412`, `428`, `422` |
| `DELETE /api/guards/{guard_id}` | `204` | — |

Reading the guard list needs department `manage` too (the Automations tab is managers-only, AC-4).

### 3.5 Record reads

[P] `RecordResponse` gains `calculated: {field_id: value}` and `guard_warnings: [{guard_id, message}]` (empty until S3). `data` stays free of calculated keys (section 1.3 contract). `GET /api/records/{record_id}/calculated` (S2) returns, per calculated field, `{value, state: "ok"|"needs_repair", explanation}` for the record panel (AC-7): operands with labels and values, the link name, the linked count, and up to 20 linked records `{id, title}` only when the caller can read the linked module; otherwise the count only.

## 4. Recompute pipeline

### 4.1 One post-write seam

[P] `sandbox/calculated/settle.py`:

```python
def settle_records(db, changes: Sequence[RecordChange], *, cause: SettleCause) -> Settled
# RecordChange: record, previous_data | None, event | None, old_parent_ids = ()
# Settled: warnings; raises GuardRefused (S3)
```

S1 builds steps 1 and 6; S2 adds 2 to 5; S3 adds 7 inside the same function, so each write path is edited once:

1. Recompute formulas and lookups of each changed record (topological order from `_graph`) and write value rows.
2. Find parents: through every `in`-rollup on another module that reads this module, the active edges of the record plus `old_parent_ids`. Discover them unlocked (as `assign_relationship` does).
3. Lock parents with one `SELECT … FOR UPDATE ORDER BY id` after `wait_briefly_for_locks` (`relationships/locking.py`), then recompute each parent's rollups with one aggregate over `relationship_edges` (`ix_relationship_edges_active_target`) joined to live `records`, reading `calculated_values` for formula sources. Full recompute, never a delta.
4. (S2) Lookup and `out`-path fan-out: when a written record is the target of a link that other records read through an `out` path (a lookup such as "Billing class from the linked Patient"; a formula reads another record's field through a lookup field on its own module, because the U1 grammar allows an `out` path only as a whole-expression lookup), recompute those source records too. This locks target before sources, the reverse of step 3 (see Q8).
5. For each record or parent whose value changed: D6b event (4.4) and an SSE invalidation (4.5).
6. Skip fields with `repair` set.
7. Guards (section 5).

### 4.2 Every record write path

| Path | Function | Hook [P] |
|---|---|---|
| Create | `records/router.py` `create_record` | After `enqueue_record_event`, before `_commit` |
| Edit | `records/router.py` `update_record` | Same, inside `if payload.data is not None` |
| Delete | `records/router.py` `delete_record` | After the soft delete (parents only; no event exists) |
| Restore | `records/router.py` `restore_record` | After the restore |
| Batch change | `records/batch_router.py` `_update_item` | Inside the item savepoint, after `enqueue_record_event`; parents pre-locked (4.3) |
| Import | `records/importing.py` `create_import_records` | Per row after `enqueue_record_event`; import creates no edges [O], so no parents |
| Import preview | `records/import_router.py` `import_records` (`mode=preview`) | Formulas and guards evaluated in memory, no writes (S3) |
| Link create | `relationships/mutations.py` `create_relationship` | Before `_commit_response`; child is the edge source |
| Link remove | `relationships/mutations.py` `unlink_relationship` | Before `_commit`; `old_parent_ids=[target]` |
| Relink | `relationships/mutations.py` `assign_relationship` | Before commit; old target already locked as `extra_records` [O] |
| Trigger set-field | `record_triggers/runner.py` `execute_claim` | In the `for record, previous in changed.values()` loop: collect all, then one `settle_records` call |
| Lifecycle close/reopen | `lifecycle/execution.py` `_execute` | No recompute; mark dependents for repair (section 6) |
| Lifecycle purge | `_purge_instances` | Values cascade; no hook |
| Sandbox publish | `publications/executor.py` | No record writes [O: `_assert_no_record_or_edge_changes`]; repair only |

[O] `RelationshipEdge(` is built only in `relationships/mutations.py` (`create_relationship`, `assign_relationship`); edges are soft-deleted only there (`unlink_relationship`, `assign_relationship` twice) and hard-deleted in lifecycle purge, so the link list above is complete. Sheet rows (`worksheets/row_writes.py`) write `WorksheetRow`, not records.

### 4.3 Lock order

[O] Today: module rows (sorted, or the one module) → field → records sorted by id in one statement (`_lock_relationship_rows`); record writes lock the module row `FOR UPDATE` before the record; the runner takes the module `FOR SHARE` and its records `FOR UPDATE`.

[P] Order is module → (field) → changed records → parents sorted by id. Parents are always in another module of the same department. Cases:

- Single create, edit, delete and restore: one child, then its parents sorted. Writers of one child module wait on its module row, so they never interleave.
- Link create, remove and relink: parents are the edge target and the old target, already locked in the sorted record statement [O]. The seam re-locks nothing it holds.
- Batch: link values never change in a batch, so after `_lock_active_module` the route reads the parents of all item records through their active edges and locks them sorted before the item loop. Without this, two batches in two child modules with items in opposite parent order deadlock.
- Runner: one sorted parent lock for all changed records of the event.
- Remaining risk: two different child modules writing parents in opposite order across a batch and a runner event. PostgreSQL's deadlock detector aborts one; `lock_timeout` 2s maps to `503` (existing `RelationshipUnavailable` path), and the runner retries the event (5 attempts) [O].

AC-6 parallel saves: the second save waits on the parent lock; its aggregate is a new statement under READ COMMITTED, so it sees the first save's committed child [O: `core/database` sets no isolation level, so PostgreSQL's default READ COMMITTED applies].

### 4.4 D6b events

[P] `enqueue_record_event` returns the event it added (today `None`). The seam adds, for each parent whose value changed, one `RecordTriggerEvent(event_kind="field-changed", changed_field_ids=[calc ids], values=data ∪ calculated values, previous_values=…, root_event_id=cause.root_id, depth=cause.depth + 1, action_budget=cause.budget)`, following `enqueue_child_field_event` (`record_triggers/outbox.py`): no event at depth ≥ 10 or with no budget. A formula change on the record itself joins that record's own event (`changed_field_ids` gains the calc id). The feature gate `has_feature(Feature.AUTOMATIONS)` applies as in `enqueue_record_event` [O].

Cause by path: create, edit, batch, import: the record's own event (depth 0). Runner: the claimed event (`depth` of the child event it creates, plus one). Delete, restore and link writes enqueue no record event today [O], so the parent event becomes a root (depth 0, budget 100) [P; open question Q3].

### 4.5 SSE

[P] A parent value change has no audited row, so the audit listener queues no invalidation. The seam appends `event_for_entity("records", entity_id=parent.id, module_id=parent.module_id)` (`platform/events/models.py`) to `session.info[REALTIME_INVALIDATION_KEY]`, which `broadcast_committed_changes` sends after commit [O]. Savepoint rollback already restores that list (`remember_savepoint_invalidations`) [O].

## 5. Guards (D10)

Evaluation [P], step 7 of the seam, after every recompute and flush:

1. Guards of each changed record's module, against its data and calculated values.
2. Guards of each parent whose calculated value changed.
3. `condition` guards fail when the conditions hold (`match` all/any): "Remaining < 0" refuses when Remaining < 0. `required_when` fails when the conditions hold and `required_field_id` is empty.
4. Collect every failure. Any `refuse` raises `GuardRefused(failures)`; warnings ride along.
5. A guard with a `null` operand does not fail (an unknown value is not proof).

Error shape (route-local, `409`), modeled on record validation:

```json
{"detail": {"code": "guard_refused", "message": "Refused by a guard",
  "errors": [{"code": "guard_refused", "guard_id": "…", "record_id": "…", "message": "Budget exceeded"}],
  "warnings": [{"guard_id": "…", "record_id": "…", "message": "…"}], "truncated": false}}
```

Per path: single routes roll back and return the shape above; batch maps it to `RecordBatchInvalid(errors=[{code: "guard_refused", field_id: null, message}])` for that item (the savepoint rolls back); import preview and import mark the row with issue `guard_refused`; link routes map `GuardRefused` in `relationships/router.py` `_raise_service_error`. Successful writes return `guard_warnings` beside the record (create, edit, batch item); the record read evaluates `warn` guards again, so the Receivable shows the warning while it holds (AC-10).

Coverage: S3 covers create, edit, batch, import, link create/remove/relink, delete and restore. Delete, restore and link writes are not in D10's list (Q1). S4 covers the runner (AC-11, "Refused by guard <name>").

## 6. Needs repair (D16)

[P] `sandbox/calculated/repair.py`:

- `repair_impacts(db, closing_field_ids, retyped_field_ids, closing_module_ids) -> list[Dependent]`: calculated fields whose expression references them (stored form ids), guards whose conditions or `required_field_id` reference them, and calculated fields that read through a closing link.
- `apply_repairs(db, impacts, actor_id)`: sets `config.repair` (audited field update), deletes that field's value rows, sets guards `enabled=false` with `repair_reason`. Each newly repaired item can make others depend on a now-repaired field; repeat until stable (at most 10 rounds).

Triggers:

| When | Where | Effect |
|---|---|---|
| Publish review | `planner.py` `publication_plan`: one call adding `PublicationChange(kind="calculated_field"\|"guard", action="needs_repair", label)` for fields the plan closes or retypes and modules it closes | The review lists them (AC-26); the impact digest covers them, so the review and the publish agree [O: `plan.impact_digest`] |
| Publish | `executor.py` one call after `close_removed_structure` | `apply_repairs` |
| Lifecycle close of department, module or field | `lifecycle/execution.py` `_execute`, one call [A: `_execute` sees the closing ids in `plan.rows`] | `apply_repairs`; a reopen clears repair where every reference is live again (Q9) |
| Manager deletes a calculated field or link that others use | Routes 3.2 and 3.3 | `409 field_in_use` with the dependents; nothing changes |

`PublicationChange.kind` gains two values [A: check the frontend `publish-change-groups.tsx` renders unknown kinds; add a group "Department items that will need repair"]. `planner.py` is at 495 lines and `executor.py` at 494: each hook is one line, logic stays in `repair.py`.

## 7. Read paths (D9)

A calculated value follows record access; no new check [P]:

| Read | Change [P] |
|---|---|
| Record GET and list (`records/router.py`) | Fill `calculated` with one query per page |
| Query, sort and filter (`records/query.py`) | `field_expression` for a calculated field returns a correlated scalar subquery on `calculated_values` (by `org_id`, `record_id`, `field_id`), cast as today by `result_type`. `compile_query` and `query_ordering` then work unchanged (AC-9) |
| Projections: views, grouped and windowed results, CSV/Excel export, report capture | `projected_record_query` adds a second projected column `calculated` (`jsonb_object_agg` over `calculated_values` for the requested ids); `RecordProjection` gains `calculated`. Export (`export.py` line 206) and reports (`run_service.py` lines 253, 267) read `row.data.get(...)` [O]; replace those reads with one helper `projected_value(row, field)`. Report snapshots freeze the value at run time |
| Charts and aggregates (`aggregation.py`, `grouping.py`, `windowing.py`) | Covered by `field_expression` [O: they call it] |
| Sheet lookup columns (`worksheets/projection.py` line 206, `link.data[...]`) | For a calculated source, read the value table; `candidates.py` offers it [A: check `sheet_lookup_save.py` type allowlist] |
| Display labels | A `select` or `user` lookup resolves labels with the source field (`FieldDisplayResolver`) |

Editor warning: the check route (3.2) returns `readers_cannot_read_source` (AC-8).

## 8. Frontend

Skill notes: layout decisions follow `ui-ux-pro-max` (structure and interaction only); `impeccable` styles inside them later.

| Piece | Where | Behavior |
|---|---|---|
| "+ Calculated field" | `openview/components/live-record-results.tsx`, last header cell before "Updated" | Shown only with department `manage` from `/api/auth/me` entries (admins always). Opens the editor |
| Editor | New `openview/components/calculated-field-editor.tsx`; the expression input is extracted from `sheet-computed-field.tsx` into `expression-editor.tsx`, which both use | Name, expression with insert buttons (fields; S2: links and `SUM COUNT MIN MAX`), live check through 3.2 (debounced), preview value, D9 warning under the expression, server refusal marking the reference. Desktop: dialog. At 390px: the bottom panel that `sheet-row-form.tsx` uses (D3, AC-24); the table keeps its pinned first column |
| Calculated columns | Same table | Read-only cells; in-place edit (`record-inplace-field.tsx`) skips them; header shows "Needs repair" and cells are empty while in repair (AC-26) |
| Calculated block | `openview/components/record-details-controls.tsx` | Rows "Remaining 955,000 = Budget 1,000,000 − 3 linked paylists" and the linked list from `/api/records/{id}/calculated` (AC-7); guard warnings above the block (S3) |
| Automations tab | `module-page-switch.tsx` (fourth tab, `?tab=automations`, view `"automations"`), page in `server-backed-views-workspace.tsx` | Managers only (AC-4). PR 1 holds the guard list and guard editor (bottom panel at 390px) |
| Sandbox label | `sandbox/components/designer-properties.tsx` [A: the module inspector] | Live unbound fields listed read-only with "Added in OpenView by <department>" (AC-5) |

States: the editor shows a skeleton while the field list loads, an inline error with retry on load failure, and the server message on refusal. An empty Automations tab shows the guard list structure with "No guards yet" and "+ Guard". Reads use TanStack Query keys next to `openview-queries.ts`; a create or delete invalidates the module's fields and records queries; SSE `records` invalidations refresh the parent (4.5).

## 9. Test placement

Backend integration tests need `pytest.mark.integration` and run with `python3 scripts/run_tests.py backend section api --layer integration --match <name>`. Unit tests: `cd backend && uv run pytest --no-cov <file> -k <name>`. Frontend: `python3 scripts/run_tests.py frontend section <section> --layer isolated|http --match <title>` [A: the openview specs fall under a listed section; else run `npx playwright test <file>` from `frontend/`].

| Criterion | Test file (new unless noted) | Layer |
|---|---|---|
| D8 sheets unchanged | `tests/worksheets/test_worksheet_expression*.py` (existing, unchanged) | unit |
| D8 parser and evaluator | `tests/expressions/test_field_expressions.py` | unit |
| AC-3 add, backfill, read-only, edit recompute | `tests/calculated/test_calculated_fields_integration.py` | integration |
| AC-4 refusal (member, module `manage`) | same file | integration |
| AC-4 hidden controls | `frontend/tests/http/openview-calculated-fields.spec.ts` | http |
| AC-26, D5 publish safety | `tests/sandbox_publications/test_publication_calculated_integration.py` | integration |
| AC-5 link, out-of-department refusal, publish keeps it | `tests/calculated/test_department_links_integration.py`, Sandbox label in the http spec | integration, http |
| AC-6 rollup on add, edit, relink, delete; parallel saves | `tests/calculated/test_rollup_recompute_integration.py` (parallel case with `tests/race_support.py`) | integration |
| AC-7 Calculated block | `frontend/tests/http/openview-calculated-fields.spec.ts` | http |
| AC-8 reader sees value; editor warning | `test_rollup_recompute_integration.py`; warning text in the http spec | integration, http |
| AC-9 sort, filter, chart by stored value | `tests/record_queries/test_calculated_query_integration.py` | integration |
| D6b events, depth, budget | `tests/sandbox_record_triggers/test_calculated_events_integration.py` | integration |
| AC-10 refuse/warn on edit and new save | `tests/guards/test_guards_integration.py` | integration |
| AC-11 two guards, batch, import | same file, one test per path | integration |
| AC-24 390px editor | `openview-calculated-fields.spec.ts` (phone project) | http |
| Expression names in the editor | `frontend/tests/isolated/openview/expression-names.spec.ts` (extend) | isolated |

## 10. Work units

Order follows dependencies; units in the same row can run in parallel because their write scopes do not overlap.

| # | Unit | Write scope | Depends on | Parallel with |
|---|---|---|---|---|
| U1 | Shared expressions | `backend/app/common/expressions/`, `openview/worksheets/expression.py`, `tests/expressions/` | — | U2 |
| U2 | Schema: field type, provenance column, `calculated_values`, migration | `sandbox/fields/models.py`, `sandbox/calculated/models.py`, `core/database/model_registry.py`, one revision in `backend/migrations/versions/`, `fields/schemas.py` | — | U1 |
| U3 | Validation fail-closed sites (1.1 table) | `fields/validation.py`, `records/mutation_validation.py`, `records/importing.py` (mapping only), `record_triggers/runner.py` (`_apply_actions` skip only) | U2 | U4 |
| U4 | Publish safety (1.6) | `publications/structure_mutations.py`, `publications/preflight.py`, one line in `publications/executor.py`, its tests | U2 | U3 |
| U5 | Seam steps 1 and 6, calculated routes, access helper, backfill; one `SettleRefused` catch per write route (S3 only raises it) | `sandbox/calculated/settle.py`, `openview/automations/` (router, schemas), `access/policy/checks.py`, hooks and catches in `records/router.py`, `batch_router.py`, `importing.py`, `import_router.py`, `runner.py`, `app/main.py` | U1, U3 | — |
| U6 | Read paths (section 7), `effective_type` helper, `calculated` and `guard_warnings` in `RecordResponse` | `records/query.py`, `records/router.py` read functions only, `records/schemas.py`, `records/display.py`, `records/export.py`, `export_xlsx.py`, `grouping.py`, `openview/reports/run_service.py`, `worksheets/projection.py`, `worksheets/candidates.py` | U5 | U7 |
| U7 | Repair (section 6) | `sandbox/calculated/repair.py`, one line each in `planner.py`, `executor.py`, `lifecycle/execution.py`, `tests/sandbox_publications/` new file | U5 | U6 |
| U8 | S1 frontend: header button, editor, columns, repair state, publish review group | `openview/components/live-record-results.tsx`, `calculated-field-editor.tsx`, `expression-editor.tsx`, `sheet-computed-field.tsx`, `openview/adapters/`, `sandbox/components/publish-change-groups.tsx`, http spec | U5 (contract only) | U6, U7 |
| U9 | Links: routes, seam steps 2 to 5, locks, events, SSE, `GET /api/records/{id}/calculated` | `openview/automations/links_router.py`, `openview/automations/record_calculated_router.py`, `settle.py`, `relationships/mutations.py`, `batch_router.py` (parent pre-lock), `record_triggers/outbox.py`, `relationships/router.py` | U5 | U10 |
| U10 | S2 frontend: link editor, path inserts, Calculated block, Sandbox label | `record-details-controls.tsx`, `calculated-field-editor.tsx`, `sandbox/components/designer-properties.tsx`, http spec | U8, U9 contract | U9 |
| U11 | Guards backend | `sandbox/guards/`, `openview/automations/guards_router.py`, `settle.py` step 7, `records/import_router.py` preview, migration revision, `lifecycle/execution.py` (purge list), `lifecycle/planning_scope.py` | U9, U7 | U12 |
| U12 | Guards frontend: Automations tab | `module-page-switch.tsx`, `server-backed-views-workspace.tsx` (tab wiring only), new `module-automations.tsx`, http spec | U11 contract | U11 |
| U13 | Docs | `docs/architecture/03-domain-architecture.md`, `06-data-architecture.md`, `08-authentication-authorization.md`, `backend/AGENTS.md` field bullet, glossary rows (Calculated field, Formula, Rollup, Lookup, Guard, Needs repair), `CHANGELOG.md`. Caution: `21-glossary.md` holds the owner's uncommitted work; add rows only after the owner commits it, and never overwrite it | U12 | — |

Each slice gets one `webapp-security-review` pass (S1, S2) per the plan; S3 is covered by S2's pass unless the guard routes change access.

## 11. Security notes

- Expressions are untrusted input: parsed to an allowlisted tree with length, node and depth limits before any work [O: sheet parser]; Python evaluation of a fixed node set, never `eval`; SQL reads bind every id.
- Authorization: department `manage` through `scope.py`, checked again under the fresh-access locks; a manager can only reference modules in their department, and every path is checked again at save.
- D9 disclosure is accepted by the owner; the warning and the "count only" panel limit it. Linked record titles need read on the linked module.
- No cross-organization reach: every new table carries `org_id`, composite FKs and RLS.
- Resource use: backfill and rollup cost are bounded by O1 and O4 measurements.

## Resolved questions

Decided on 2026-12-06 (Q4 by the owner; the rest by the parent, as the proposals in the evidence, with Q8 and Q9 settled as below). Each line is now part of the contract.

| ID | Decision |
|---|---|
| Q1 | Guards also run on delete, restore and link writes, because a relink changes a parent's rollup. |
| Q2 | The section 1.6 fix is accepted: stage unbound positions, `place_unbound_fields` after `_apply_relationships`, and the `field_name_conflict` publish blocker. |
| Q3 | A parent event caused by a delete, restore or link write starts a new root: depth 0, budget 100. |
| Q4 | Desk gets calculated fields and links; guards need Office (`has_feature(Feature.AUTOMATIONS)`). On Desk, guard routes answer 403 `edition_required`, existing guards are not evaluated, and the Automations tab shows "Available in Office". Calculated fields and links are not gated. |
| Q5 | A publish that moves a module to another department lists each manager link and calculated field it affects in the review; after the publish they are in Needs repair. |
| Q6 | A rollup or lookup may not read another rollup or lookup (one hop). |
| Q7 | An admin may close a manager-added field in lifecycle, with repair as for Sandbox fields. |
| Q8 | Recompute in the same transaction, locking sources in sorted order. A deadlock aborts one save with a retry inside the route (once); a second failure answers 503. The queue with "Updating…" stays an O1 fallback. |
| Q9 | A department reopen clears Needs repair on each item whose references are live again, in the same transaction as the reopen. |
| Q10 | `close_rules.py` `unmanaged_field_blockers` (`module_has_unmanaged_fields`) refuses every publish on a bound module that holds a live field without a binding. It is relaxed for manager-added fields (`added_by_department_id IS NOT NULL`); a live unbound field without provenance still blocks. `close_rules.py` joins the U4 write scope. |
| Q11 | `place_unbound_fields` identifies unbound fields by `added_by_department_id IS NOT NULL` (the only unbound live fields that can reach it after Q10). |
| Q12 | `field_name_conflict` carries the design field's Sandbox id as `target_id`, so the review can attach it to that field. |
| Q13 | Formulas cannot use an `out` path inside arithmetic. A single-valued `out` path is a whole-expression lookup only (U1 grammar, `path_usage`); a formula reads the value through a lookup field on its own module. |

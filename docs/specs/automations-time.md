# Automations: time (S6)

> **Status: in progress (2026-12-07).**

Technical contract for slice S6 of the [automations plan](../plans/automations.md) (PR 3): EV-2 (date reached), EV-3 (monthly and day-of-month schedules, with daily and weekly), CF-4 (`TODAY()` and `DAYS(a, b)`), and the daily check of D15. It builds on the S4/S5 contract in [automations-engine](automations-engine.md) and the S1 to S3 contract in [automations-calculated-fields](automations-calculated-fields.md). It covers AC-21, AC-22 and the time criteria AC-T1 to AC-T17. Labels: **[O]** observed in code on `feat/automations-pr3` (base `abc3f132`), **[P]** proposed here, **[A]** assumption that the named unit checks first.

The status-paths slice (S7) is specified separately in `automations-status-paths.md` and ships in the same pull request. Section 9 lists the files both slices touch.

## 1. Outcome and scope

1. A rule can run when a date field is reached: on the date, or N days before or after it ("30 days before Expiry", "1 day after Expiry").
2. A rule can run on a schedule: every day, every week on one weekday, or every month on fixed days (1 to 28 and "last day"), at a time of day in the organization's time zone.
3. Formulas accept `TODAY()` and `DAYS(a, b)`.
4. A daily check, once per organization day, recomputes the date-based calculated values and queues the date-reached runs that are due.

Preserved:

- Retiring triggers keep their schedule events, matching, exact-minute firing and runs [O: `record_triggers/outbox.py:196-257`, `runner.py:224-276`]. No trigger code path changes, except that `_terminalize` ignores the new event kinds (4.6).
- The queue keeps its per-record claim order, leases, 5 attempts, depth stop 10 and budget 100 [O: `execution.py:35-91`, `models.py:142-147`]. Every new event is a root (depth 0, budget 100).
- Rules on record-created, field-changed and threshold-crossed events run exactly as today [O: `automations/when.py:14-42`, `engine.py:385-425`].
- Sheets keep their functions: `SHEET_FUNCTIONS` does not gain `DAYS` or `TODAY` [O: `common/expressions/grammar.py:40-42`].
- Calculated values stay unaudited and fully derived (D6, D6a) [O: `calculated/models.py:1-7`].

Excluded:

- A schedule that acts on every matching record (the retiring-trigger schedule mode, [O: `runner.py:254-276`]). Date-reached rules cover record-level time work. Add it when a real case arrives.
- `TODAY()` or `DAYS()` in set-field expressions, condition expressions, sheets, rollups and lookups (3.3).
- Time-of-day offsets ("2 hours after"), a per-rule time zone, a selectable daily-check time, hourly schedules.
- Rerunning every occurrence that the server missed (5.4).

## 2. Current state

| Fact | Evidence |
|---|---|
| `TODAY` and `DAYS` do not exist. The function set is `SUM AVERAGE MIN MAX ROUND COUNT`; the evaluator is Decimal-only | [O] `common/expressions/grammar.py:38-48`, `evaluate.py:28-93` |
| Formula operands must be numeric; a date field is refused with `not_numeric` | [O] `openview/automations/service.py:322-341` |
| Dates are stored in `records.data` as ISO strings (`YYYY-MM-DD`, ISO datetime) | [O] `fields/validation.py:195-216`, `designs/date_values.py:14-61` |
| The organization time zone is `organizations.timezone` (`WorkspaceProfile.timezone`), read as `select(WorkspaceProfile.timezone).where(WorkspaceProfile.id == org_id)` | [O] `manage/workspace/models.py:109`, `records/aggregation.py:46-55` |
| Retiring triggers copy the zone into `record_triggers.workspace_timezone` at publish | [O] `record_triggers/models.py:106`, `publications/trigger_mutations.py:62` |
| Trigger schedules fire only in the exact local minute (`schedule_time == local.strftime("%H:%M")`). A server that is off at that minute skips the run. `schedule_key` (unique, 120 chars) stops duplicates | [O] `outbox.py:213-243`, `models.py:206` |
| A schedule event pages the module's records in chunks of 100 (`SCHEDULE_RECORD_CHUNK`) up to a record-id snapshot (`schedule_upper_record_id`), keeps a cursor, and requeues itself with `release_schedule_continuation` while budget is left. One budget of 100 covers the whole event | [O] `runner.py:37`, `224-251`, `62-72`; `execution.py:141-148`, `outbox.py:221-237` |
| Lane 0 of the trigger worker reads schedule definitions every 30 s (`_DEFINITIONS_SECONDS`), wakes at the next due minute and calls `enqueue_due_schedules` | [O] `record_triggers/worker.py:41-42`, `186-201`, `262-306`, `308-321` |
| The trigger worker and `enqueue_due_schedules` do nothing without `Feature.AUTOMATIONS` (Desk) | [O] `worker.py:308-312`, `outbox.py:199-200` |
| The platform scheduler hands due trigger work to the trigger lanes; it runs reports, posts, reminders and Comms, not triggers | [O] `platform/scheduling/worker.py:1-9`, `due_probe.py:103-118` |
| `next_due_after` (report schedules) finds the next wall-clock occurrence over 370 days, with `fold=0` and the DST gap shift; it supports one `month_day` 1 to 31 and no "last day" | [O] `platform/scheduling/materializer.py:28-67` |
| The claim keeps one record's events in id order; events with `record_id IS NULL` keep the plain due order. Ids are UUIDv7 and the `uuid6` generator is monotonic in a process | [O] `execution.py:35-66`; `uuid6.uuid7` source |
| `when_kind` has three values; `when_matches` returns false for any other event kind | [O] `automations/models.py` `ck_automations_when_kind`, `when.py:21-31` |
| `automation_runs.record_id` is NOT NULL; `(event_id, automation_id)` is unique | [O] `automations/models.py` (`record_id`, `uq_automation_runs_event_automation`) |
| `run_automations` and `terminalize_automations` skip events without a record | [O] `engine.py:387`, `430` |
| `_run_trigger_phase` writes a `skipped` trigger run for each non-matching trigger on any non-schedule event, and `_terminalize` writes `failed` trigger runs for every non-schedule trigger | [O] `runner.py:104-107`, `execution.py:151-212` |
| `record_trigger_events` is unaudited; its checks allow three kinds and require `scheduled_trigger_id` on `schedule` | [O] `record_triggers/models.py:150-179`, `184` |
| Events are trimmed after 30 days (succeeded) or 90 days (failed); automation runs after 90 days | [O] `platform/scheduling/retention.py:39`, `52-53`, `93-116` |
| Guard warnings are computed when records are read, not stored | [O] `records/query.py:464-467`, `guards/service.py:102` |
| Calculated fields work on Desk; their D6b events need `Feature.AUTOMATIONS` | [O] no `feature_gate` in `openview/automations/router.py`; `settle_effects.py:143` |
| A closed or retyped `when_field_id` already puts a rule in repair | [O] `automations/repair.py:125-135`, `206-239` |
| Files near the 500-line limit: `runner.py` 498, `plan.py` 499, `settle.py` 497, `rollups.py` 493, `openview/automations/service.py` 491, `platform/scheduling/worker.py` 481, `engine.py` 455, `validate_actions.py` 455 | [O] `wc -l` |

## 3. Formulas: `TODAY()` and `DAYS(a, b)` (CF-4)

### 3.1 Grammar [P]

- `Function` gains `"DAYS"` and `"TODAY"`. New `TIME_FUNCTIONS = {"DAYS", "TODAY"}` and `FORMULA_FUNCTIONS = FIELD_FUNCTIONS | TIME_FUNCTIONS`. Only calculated formulas parse with `FORMULA_FUNCTIONS`. Sheets, set-field expressions and condition expressions keep their sets.
- `TODAY()` takes no arguments and is legal only as an argument of `DAYS` (reason `today_outside_days`, "TODAY() works only inside DAYS()").
- `DAYS(a, b)` takes exactly two arguments. Each argument is a reference to a date or datetime field of the same record, or `TODAY()`. A path, a number or arithmetic is refused (reason `days_needs_dates`).
- `DAYS(a, b)` = the number of days from `a` to `b` (`b − a`). `DAYS({Due date}, TODAY())` is positive when the due date has passed (the plan's CF-4 example "Days past due").
- The result is a number. `result_type` stays numeric, so sort, filter, chart, guards and conditions work unchanged.
- `references()` and `renamed()` treat `DAYS` arguments as ordinary references, so renames stay safe [A: T-U2 checks `grammar.py:401-435`].

### 3.2 Evaluation [P]

- `evaluate(node, values, rollup, *, dates=None, today=None)`. `dates(key)` returns the `date` of a date reference: a `date` field's ISO date, or a `datetime` field's local date in the organization time zone. `today` is the organization's date.
- A missing operand or a missing `today` gives `None`, as for numbers. A `DAYS` call is evaluated before the numeric path, so `DAYS(...) + 1` works.
- **One definition of "today"**: new `sandbox/calculated/clock.py` with `organization_zone(db) -> ZoneInfo` and `organization_today(db, *, now: datetime | None = None) -> date`. It reads `WorkspaceProfile.timezone` for the bound organization once per transaction (cached in `db.info`). `now` defaults to `utc_now()`. Tests use a fixed clock by passing `now` or by patching `clock.utc_now`. A record save and the daily check both use this function. The daily check passes the date stored on its event (4.3), so one check uses one date even when it runs past midnight.
- Formulas are evaluated in two places: `compute_formulas` (`settle.py:75-113`, the formulas-only path) and `_compute_record_calculated` (`settle.py:136-195`, used when the organization has any rollup or lookup, and by `backfill_field` [O: `settle_effects.py:280-355`]). Both move, with `_topological_order`, to new `calculated/formulas.py` (pure), and both gain `today: date | None`. `settle.py` imports them, so it gets shorter.
- `parse_stored` (`grammar.py:364`) defaults to `FIELD_FUNCTIONS` and has 10 callers in automations, calculated and repair code [O: grep]. Its default becomes `FORMULA_FUNCTIONS`: stored text was validated at save, so every reader (graph, repair, rename, conditions) accepts a stored `DAYS(...)`. The allow-lists apply only in `parse(...)` at save. Sheets keep their own `parse_stored` (`worksheets/expression.py:101`). Callers pass `organization_today(db)` only when a formula of the module is time-based, so saves without time formulas do no extra query.
- **Time-based field**: a formula that calls `TODAY()`, or that reads a time-based formula of the same record. `formulas.py` exposes `time_based_ids(fields) -> set[str]`.

### 3.3 Save rules [P]

New `openview/automations/operand_types.py` takes `_require_numeric_operands` out of `service.py` (net shorter) and adds:

| Rule | Error (422 `expression_invalid`, `reason`) |
|---|---|
| A date or datetime field is allowed only as a `DAYS` argument | `not_numeric` (as today) |
| A rollup or a lookup cannot read a time-based field. The daily check recomputes only the record's own formulas, so a rollup over "Days past due" would go stale without notice | `time_based_source`, "{Days past due} changes every day, so a rollup or lookup cannot read it" |
| `TODAY()` on Desk. The daily check runs on the automation queue, which Desk does not run | `office_only`, "TODAY() is available in Office" |

`DAYS({Start}, {End})` without `TODAY()` is not time-based. It recomputes on save and works on Desk.

### 3.4 Events from time-based values (D6b refinement)

- **On save**: a time-based value that changes joins the record's own event, as any formula does [O: settle seam, calculated-fields spec 4.5].
- **Daily check**: the recompute queues **no** field-changed events. Reason: "Days past due" changes on every record every day. One event per changed value (D6b) would queue one event per record per day and run every rule on it. A rule that must act when time passes uses the date-reached When (section 5).
- To keep this honest, a rule cannot use a time-based field as its When field for field-changed or threshold-crossed (422 `automation_invalid`, path `when_field_id`, reason `when_time_based`, "{Days past due} changes every day. Use “A date is reached” instead."). Conditions can read a time-based field. They read the value of the latest save or daily check.

## 4. The daily check (D15)

### 4.1 Who needs one

A module needs a daily check when it has at least one enabled, unrepaired date-reached rule, or at least one live time-based formula. The check is per module, so one large module does not hold up the others.

### 4.2 Enqueue [P]

New `sandbox/automations/time_enqueue.py`, `enqueue_time_work(db, *, now) -> int`. It returns 0 without `Feature.AUTOMATIONS`. It is called from the trigger worker's lane 0 in `_refresh_definitions`, inside the existing per-organization `AuditSession`, in its own `try` and session per organization, followed by `db.commit()`. A failing organization is logged (`automation_time_enqueue_failed`) and stops neither the others nor the schedule definitions that `_refresh_definitions` reads. When it queued anything, the worker calls `self.hand(frozenset({org_id}))`. `_refresh_definitions` runs at start (`_refresh_at = 0.0`) and at least every 30 s [O: `worker.py:278-306`]. The worker gains about five lines (481 → about 486).

For each module that needs a check:

1. `today = organization_today(db, now=now)`.
2. Key `daily:{module_id}:{today:%Y-%m-%d}:{stamp}` in `schedule_key`, where `stamp` is the whole-second `updated_at` of the module's newest enabled date-reached rule, or `0` when it has none. A rule that is switched on or saved while on therefore gets its own check at the next refresh (TQ17).
3. If no event holds the key, add `RecordTriggerEvent(event_kind="daily-check", module_id, record_id=None, automation_id=None, values={"today": "<iso date>"}, depth=0, action_budget=100, schedule_upper_record_id=<newest live record id>, state=pending, next_attempt_at=now)`. Duplicates are caught with a savepoint and `IntegrityError`, as in `outbox.py:244-256` [O].

The key holds the state: "checked today" means today's key exists. A missed day heals itself, because the first refresh after start finds no key for today. Old keys are trimmed with their events and are never read again. No other state table is needed, and nothing is audited (D6a): `record_trigger_events` is unaudited [O: `models.py:184`].

The check therefore runs within about 30 s after local midnight, or within 30 s after the server starts.

### 4.3 Run [P]

New `sandbox/automations/time_check.py`, `run_daily_check(db, event, root)`. It is called through the dispatch in 4.6.

1. Lock the module (key share) and its fields, as `execute_claim` does [O: `runner.py:48-50`].
2. Take the next chunk of 100 live records with `id > schedule_cursor_record_id` and `id <= schedule_upper_record_id`, ordered by id, `FOR UPDATE`. This is the same paging as the trigger schedule [O: `runner.py:224-251`].
3. **Recompute**: for each record, compute the time-based formulas with `formulas.compute_record_calculated(..., today=event.values["today"])`. No link answers are needed: a time-based field reads no link (3.3). Compare them with the stored values and write only the changed rows with `write_value` (one ORM row each). Queue no events and run no guards: guard warnings are computed at read [O: `records/query.py:464`].
4. **Date-reached**: load the module's enabled, unrepaired date-reached rules (`position, created_at, id`) and the marks of this chunk (one query: `automation_date_marks` where `automation_id IN rules` and `record_id IN chunk`). For each record and rule:
   - `d` = the record's date value (3.2); skip a record without one.
   - `target = d + when_offset_days`.
   - The run is due when `target <= today` and the mark is missing, or the mark's `target_on != target`.
5. Sort the due pairs by `(record_id, target, rule position, rule created_at, rule id)`. For each pair, in that order, set `id=uuid7()` explicitly (so the order never depends on flush order), upsert the mark (`target_on = target`) and add `RecordTriggerEvent(event_kind="date-reached", module_id, record_id, automation_id=rule.id, values={"date": d, "target": target}, depth=0, action_budget=100, schedule_key="d:{rule}:{record}:{target}" (86 characters), next_attempt_at=now)`.
6. **Bound**: stop the chunk early, at a record boundary, after 500 queued events. Set the cursor to the last finished record. More records left → `release_schedule_continuation(event)` [O: `execution.py:141-148`]; else `succeeded`, and clear `values`.

Each chunk is one transaction under one lease (`LEASE_SECONDS = 120`). A retry restarts from the committed cursor. The marks and the unique `schedule_key` stop double queuing.

**Ordering (decision 3)**: one record's due runs are queued in one transaction in target-date order. UUIDv7 ids rise in creation order, and the claim runs one record's events in id order [O: `execution.py:57-66`]. So "Near expiry" (target 2026-03-01) always runs before "Expired" (target 2026-04-01), on the same day or on different days. The child field-changed events of both runs come after both date-reached events. So when both are due at once, the final Status is Expired (AC-T2).

### 4.4 The once-ledger (decision 1, refined)

New table `automation_date_marks` (5.6). There is one row per rule and record. `target_on` holds the last target date the rule was queued for.

- **Refinement, with reason**: the decision keys "once" on rule + record + date value. The row stores the **target** (`date value + offset`) instead. While the rule is unchanged, these are the same thing, because the offset is fixed. A changed date still re-arms the rule. In addition, an edit to the rule's offset or field re-arms it, with no bulk delete of marks (`AuditSession` rejects bulk ORM deletes [O: `backend/AGENTS.md`]).
- Known limit: moving a date back to a value the rule already ran for does not run it again while that run's event is still kept (30 or 90 days), because the event key is rule + record + target.
- The ledger has no retention. Runs and events are trimmed after 30 or 90 days [O: `retention.py:39`, `52-53`]. If "already ran" lived there, a record still past its date would run again after the trim. The table holds at most rules × records rows. Purge removes the rows by cascade.
- The mark is written when the run is queued, not when it runs. A run that fails five times stays failed and is not queued again for that target; the run list shows the failure. A rule switched off between queuing and running loses that target (5.3 step 2). Conditions are judged once, when the run executes, not again on later days.

### 4.5 Catch-up (decision 2)

A rule that is switched on, or saved while on, is checked at the next refresh (about 30 s): the key's `stamp` changes (4.2). The marks stop a second run for a record and target that already ran, and the recompute writes only changed values. A record that is created or edited with a date already past its target is due at the module's next check, which is the next midnight unless a rule changes first. "Try on one record" says "Due: runs at the next daily check" (7).

### 4.6 Dispatch and terminal failure [P]

- `ClaimedTriggerEvent` gains `event_kind: str = ""`, and `claim_due_events` fills it (`execution.py`).
- New `TIME_EVENT_KINDS = ("daily-check", "date-reached", "rule-schedule")` in `record_triggers/models.py`.
- `TriggerWorker._run_claim` picks `execute_time_claim` (new `automations/time_run.py`) for those kinds and `execute_claim` for the others. `runner.py` (498 lines) does not change.
- `execute_time_claim(db, claim)`: `locked_claim`, then `_locked_root`-equivalent (the event is its own root), then dispatch: `daily-check` → `run_daily_check`, `date-reached` → `run_date_reached` (5.3), `rule-schedule` → `run_scheduled_rule` (6.3). It returns True / False like `execute_claim`.
- `_terminalize` (`execution.py:151-212`) selects no trigger definitions for `TIME_EVENT_KINDS`, so no failed trigger runs appear. `terminalize_automations` (`engine.py:426-455`) writes one `failed` run ("Stopped after 5 failed attempts") for `date-reached` and `rule-schedule` events on `event.automation_id`, with `record_id = event.record_id` (null for schedules). A failed `daily-check` writes no run. The worker logs it as today (`sandbox_trigger_event_failed`), and the next day's check covers its records.

## 5. Date reached (EV-2, AC-21)

### 5.1 Definition [P]

`when_kind = "date-reached"`, `when_field_id` = a live **stored** `date` or `datetime` field of the rule's module, `when_offset_days` = an integer from −365 to 365 (negative = before, 0 = on the date). Calculated fields cannot be the date: none has a date result in this PR.

| Error (422 `automation_invalid`) | Path, reason |
|---|---|
| Field is not a stored date or datetime | `when_field_id`, `not_a_date` |
| Offset out of range | `when_offset_days`, `offset_out_of_range` |

All conditions and actions of S4/S5 are allowed. The rule has a source record.

### 5.2 When matching

`when_matches` returns False for date-reached and schedule rules on every record event. That is already so [O: `when.py:21-31`]; T-U4 adds a unit test so it stays so.

### 5.3 Run [P]

`run_date_reached(db, event, root)` in `time_run.py`:

1. `lock_event_modules(db, event)` (it already covers AX-CR targets for non-schedule events [O: `engine.py:78-91`]), lock the fields, then lock the record `FOR UPDATE`.
2. Load `event.automation_id`. If it is missing, deleted, off, in repair, or no longer date-reached, write **no** run and finish the event. The rule changed after the run was queued.
3. If the record is deleted, write no run.
4. Recompute the target from the record's current value. If it is not the event's `target`, or it is after `organization_today(db)`, write a `skipped` run, "The date changed before the rule ran". The next check decides again from the mark.
5. Otherwise call the engine's per-rule path: `_run_one_rule` becomes the public `run_one_rule` in `engine.py`. It handles conditions, the loop stop, plan, apply, child events, settle and every failure state [O: `engine.py:159-373`]. The audit label is "Automation: <name>" [O: `engine.py:126-133`].

### 5.4 Missed days

When the server is off for one or more days, the first check after start is queued for **today** only (4.2). Its due rule (`target <= today`, no matching mark) catches up every target in the gap, each run once, in target order. A time-based formula jumps straight to today's value.

## 6. Schedules (EV-1 schedule part, EV-3, AC-22)

### 6.1 Definition [P]

`when_kind = "schedule"`, `schedule` jsonb:

```json
{"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]}
{"cadence": "weekly",  "time": "08:00", "weekday": 1}
{"cadence": "daily",   "time": "08:00"}
```

- `time` is `HH:MM` (minutes 00 to 59). `weekday` is ISO 1 (Monday) to 7. `month_days` holds 1 to 31 distinct items from integers 1 to 28 and `"last"`.
- Days 29 to 31 are refused, with "Choose 1 to 28, or Last day, so the rule runs every month". This avoids months with no run.
- The zone is the organization's time zone at the moment of each check. It is not stored on the rule, so a zone change takes effect at once.

### 6.2 Occurrences and missed runs [P]

New pure `automations/time_schedule.py`:

- `occurrences(schedule, zone, after, before)` lists the wall-clock instants in that range.
- `latest_occurrence(schedule, zone, at) -> datetime | None` gives the last instant at or before `at`, within 32 days.
- `next_occurrences(schedule, zone, after, count=3)`.

They use the `next_due_after` method: walk the local days, `datetime.combine(day, time).replace(tzinfo=zone, fold=0).astimezone(UTC)` [O: `materializer.py:56-66`]. A repeated wall time takes the earlier instant, and a skipped one moves forward by the gap. "last" = `calendar.monthrange(y, m)[1]`.

Enqueue, in `enqueue_time_work` (4.2), for each enabled, unrepaired schedule rule:

1. `at = latest_occurrence(schedule, zone, now)`.
2. Skip when `at` is None, `at < now − 24 h`, or `at < rule.updated_at`. The last check means an occurrence from before the rule was switched on or last saved never runs.
3. Key `s:{rule_id}:{at:%Y-%m-%dT%H:%MZ}` (57 characters). If no event holds it, add `RecordTriggerEvent(event_kind="rule-schedule", module_id, record_id=None, automation_id=rule.id, depth=0, action_budget=100, next_attempt_at=now)`.

Decision on **missed runs**: a missed occurrence runs once when the server is back within 24 hours, and older ones are skipped. A run late by days ("Release payroll" two days late) is more harmful than a missed one, and the run list shows the gap. Trimmed keys are never read: only an occurrence of the last 24 h is checked, and events live at least 30 days. The rule row is never written by the schedule, so there are no daily audit entries for the rule.

Timing: lane 0 refreshes at least every 30 s, so a run starts between `HH:MM:00` and about `HH:MM:30`.

### 6.3 What a scheduled rule can do (no source record) [P]

A scheduled rule runs **once per occurrence**. It has no source record. It copies only the trigger parts that fit: cadence, local time and weekday, a unique occurrence key, and one budget of 100 per event.

| Part | Scheduled rule | Save error (422 `automation_invalid`, reason `needs_record`) |
|---|---|---|
| Conditions | none (`conditions = []`) | any condition |
| Set field (AX-SF) | not allowed | the action |
| Create record (AX-CR) | allowed; `link_field_id` must be null; values `literal` only | a link, a `copy` or `expression` value |
| Notify (AX-NT) | `user_ids`, `group_ids`; recipients still intersected with the module's readers at run time | `user_field_ids` |
| Post (AX-CM), Board card (AX-BC) | allowed | — |
| Templates | plain text, no `{Field}` tokens | any token |

`run_scheduled_rule(db, event, root)`:

1. Lock the module and the AX-CR targets (key share, sorted).
2. Load the rule. If it is off, deleted, in repair or no longer a schedule, write no run.
3. Write one `AutomationRun` with `record_id = NULL` and set the audit label "Automation: <name>".
4. Plan with new `automations/time_plan.py` `plan_scheduled_actions(db, rule, ctx) -> Plan`, which builds the `plan_types.py` items. Then `apply_plan(..., record=None)`.
5. Created records get a child created event (depth 1) and `settle_records`, as S4 [O: `engine.py:276-306`]. Failures map to run states as in engine spec 3.3.

[A: T-U5 checks whether `plan_outside.py` builders and `apply_plan` accept `record=None`. If they do not, the record-free parts move into `time_plan.py`, and `plan.py` (499 lines) is not edited.]

## 7. Try on one record (AC-12 for time rules)

`POST /api/modules/{module_id}/automation-trials` keeps its path. `record_id` becomes optional: it is required unless `when_kind = "schedule"` (422 `record_required`). The response gains, with `when` still `"not_evaluated"`:

```json
{"date": {"field_id": "…", "value": "2026-03-31", "target": "2026-03-01",
          "status": "waiting|due|ran"}, "next_runs": null}
{"date": null, "next_runs": ["2027-02-15T00:00:00Z", "2027-02-28T00:00:00Z", "2027-03-15T00:00:00Z"]}
```

`status`: `waiting` (the target is after today), `due` (it runs at the next daily check), `ran` (the mark holds this target). A record without a date returns `"value": null` and no status. A schedule trial plans the record-free actions and returns the next three runs (UTC; the editor shows them in the organization's zone). As today, the trial rolls back and writes nothing [O: engine spec 5].

## 8. Schema changes (for the parent's single migration)

### 8.1 `automations`

| Change | Detail |
|---|---|
| `ck_automations_when_kind` | `when_kind IN ('record-created', 'field-changed', 'threshold-crossed', 'date-reached', 'schedule')` |
| New `when_offset_days` | `Integer`, nullable; check `when_offset_days BETWEEN -365 AND 365` |
| New `schedule` | `JSONB`, nullable |
| `ck_automations_when_shape` (rewrite) | record-created: field, condition, offset, schedule all null. field-changed: condition, offset, schedule null. threshold-crossed: field not null, condition object, offset and schedule null. date-reached: field not null, offset not null, condition and schedule null. schedule: field, condition, offset null, `jsonb_typeof(schedule) = 'object'` |
| New `ck_automations_schedule_conditions` | `when_kind <> 'schedule' OR jsonb_array_length(conditions) = 0` |
| New partial index `ix_automations_time_active` | `(org_id, module_id) WHERE is_deleted IS FALSE AND enabled AND when_kind IN ('date-reached', 'schedule')` |

### 8.2 `record_trigger_events`

| Change | Detail |
|---|---|
| New `automation_id` | `uuid`, nullable, **no FK**. A FK to `automations` would make events wait for rules in the purge order (engine spec 2.5). Events are purged by module |
| `ck_record_trigger_events_kind` | adds `'daily-check'`, `'date-reached'`, `'rule-schedule'` |
| `ck_record_trigger_events_subject` (rewrite) | `schedule`: `scheduled_trigger_id` not null, `automation_id` null. `record-created`/`field-changed`: trigger and automation null, record not null. `date-reached`: record and automation not null, trigger null. `rule-schedule`: automation not null, record and trigger null. `daily-check`: record, trigger and automation null |
| `ck_record_trigger_events_schedule_progress` | first branch becomes `event_kind IN ('schedule', 'daily-check')` |
| `ck_record_trigger_events_root_depth`, `_budget`, `_lease`, the index `ix_record_trigger_events_due` | unchanged; every time event is a root |

### 8.3 `automation_runs`

`record_id` becomes nullable (scheduled runs). No other change.

### 8.4 New `automation_date_marks` (`Base`, `__audit_enabled__ = False`)

| Column | Rule |
|---|---|
| `org_id` | FK `organizations`, `RESTRICT`; part of the primary key |
| `automation_id` | composite FK `(org_id, automation_id)` → `automations`, `ON DELETE CASCADE` |
| `record_id` | composite FK `(org_id, record_id)` → `records`, `ON DELETE CASCADE` |
| `target_on` | `Date`, not null |
| `marked_at` | timestamptz, `now()` |

Primary key `(org_id, automation_id, record_id)`; `UniqueConstraint("org_id", "automation_id", "record_id")` is the key itself (D09 pair rule is met by the composite FKs). RLS `organization_rows` policy and runtime grants by hand in the revision, as `9a4f2c8e1b0d_module_guards.py` [O: engine spec 2]. Register in `core/database/model_registry.py`.

### 8.5 Lists

| List | Change |
|---|---|
| `operations/reset/models.py` | add `automation_date_marks` in the same three places as `calculated_values` [O: `reset/models.py:36`, `246`, `329`]: the entity list, the delete order (before `automation_runs`, `automations` and `records`), and the truncate statement |
| Lifecycle purge (`lifecycle/execution.py`, `planning_scope.py`, `batch_dependencies.py`) | no change. `calculated_values` is the precedent: it is in none of those files and leaves by its `ON DELETE CASCADE` keys [O: grep]. The marks cascade from `records` and `automations` the same way |
| Retention (`platform/scheduling/retention.py`) | no change: marks have no retention (4.4); time events use `trim_trigger_events`, and date-reached and schedule runs use `trim_automation_runs` |
| Frontend publication or notification schemas | no change |

No other table changes. `fields.config` gains no key: "time-based" is derived from the expression (3.2).

## 9. Routes, schemas and UI

### 9.1 Backend contract [P]

No new route. Changes:

- `AutomationCreate` / `AutomationUpdate` / `AutomationResponse` (`automations/schemas.py`): `when_kind` adds the two values; add `when_offset_days: int | None`, `schedule: ScheduleSpec | None` (strict model: `cadence`, `time`, `weekday`, `month_days`). `AutomationRunResponse.record_id` becomes `UUID | None`.
- Validation in new `automations/validate_time.py`: the 5.1 and 6.1 rules, the 6.3 `needs_record` rules, and the 3.4 `when_time_based` rule. `validate.py` gains one call, `validate_time_rule(...)`.
- `GET /api/modules/{id}/automation-targets` adds `time_zone: str` (for the editor caption and the next-run times).
- Trial body: `record_id: UUID | None`; response: `date`, `next_runs` (7).
- `frontend/api-route-manifest.json`: no new entry. The sample control `operations/sample/controls/automations.py` adds one date-reached and one schedule create.

### 9.2 UI [P]

The UI follows the S4 side-panel editor (`AutomationSheetFrame`, `rule-editor.tsx` [O]). There are no new visual concepts. Layout follows `ui-ux-pro-max`, visual treatment `impeccable`.

**When** (`rule-editor.tsx:493-508` radio group [O]) gains two options. Their controls live in new `components/rule-when-time.tsx`, so `rule-editor.tsx` (1,496 lines) gains only the radio items and the mount.

| Option label | Controls |
|---|---|
| "A date is reached" | Date field picker (date and datetime fields only). Then a number "days" with the select "before" / "after", or "On the date" (0). Caption under it: "Runs once per record, at the first daily check on or after that day." |
| "On a schedule" | "Every day" / "Every week" (weekday select) / "Every month" (day toggle chips 1 to 28 and "Last day"). Then the time input. Caption: "Times are in <organization time zone>." |

With "On a schedule":

- The **If** section is replaced in place by the line "A scheduled rule runs once, not for a record, so it has no conditions."
- The **Then** "Add action" menu offers Create record, Notify, Post and Board card. Create record hides the link picker and offers fixed values only. Notify hides "the person in <User field>". The template inputs hide the "Insert a field" chips (`rule-action-editors.tsx`, `template-text-input.tsx`, through one `recordless` prop).
- A draft that holds now-invalid parts (a condition, a set-field action) shows each one with "Not available on a schedule" and blocks saving until it is removed. This uses the server's `needs_record` path, so the editor needs no second rule list.

A field-changed or threshold-crossed When field picker leaves out time-based fields and shows the server message if one is stored.

**Sentences** (`domain/rule-words.ts`, used by the section rows and the department index):

| Definition | Sentence |
|---|---|
| date-reached, −30 | "When a Product's Expiry is 30 days away" |
| date-reached, 0 | "When a Product's Expiry is reached" |
| date-reached, +1 | "When a Product's Expiry is 1 day past" |
| schedule daily | "Every day at 08:00" |
| schedule weekly | "Every Monday at 08:00" |
| schedule monthly | "On the 15th and the last day of each month at 08:00" |

**Run list** (`rule-runs-panel.tsx`): a run with no record shows "Scheduled run" in place of the record title. A date-reached skip shows its message.

**Try panel** (`rule-try-panel.tsx`): for a date rule, after the record picker, the line "Expiry 2026-03-31 → runs on 2026-03-01" plus the status: "Waiting", "Due: runs at the next daily check" or "Already ran for this date". For a schedule, it hides the record picker and shows "Next runs" with three times in the organization's zone, then the planned actions.

**Department index** (`department-automations.tsx`): no change beyond the sentences.

At 390 px the new controls stack one per line at 44 px or more, and the page does not scroll sideways (AC-24).

**Data layer** (`adapters/rules-api.ts`):

- `whenKindSchema` (`rules-api.ts:13`) adds the two values.
- Add `when_offset_days` and `schedule`; make the run `record_id` (`rules-api.ts:313`) nullable; add `time_zone`, `date` and `next_runs`.
- These schemas are strict [O], so T-U7 lands before or with the backend units that emit the new values. All ship in one pull request.

## 10. Acceptance criteria

Start state for AC-T1 to AC-T5: organization zone `Asia/Manila`. Module Products with the stored date field Expiry and the select Status (Active, Near expiry, Expired). Product P with Expiry 2026-03-31 and Status Active. Rule A "30 days before Expiry → set Status = Near expiry" (target 2026-03-01). Rule B "1 day after Expiry → set Status = Expired" (target 2026-04-01). Both rules are on. "Check on D" means the daily check of local date D, run with a fixed clock.

| ID | Criterion |
|---|---|
| AC-T1 | Check on 2026-02-28: no run. Check on 2026-03-01: A runs once and Status = Near expiry. Checks on 2026-03-02 to 2026-03-31: no run. Check on 2026-04-01: B runs once and Status = Expired. Check on 2026-04-02: no run. (AC-21) |
| AC-T2 | Both due at once: with A and B on and the 2026-04-05 check done, P is created on 2026-04-05 with Expiry 2026-03-31. The check on 2026-04-06 queues A's event before B's. A runs first. The final Status is Expired, and both runs show `succeeded`, A earlier than B |
| AC-T3 | Re-arm: after A ran, Expiry is changed on 2026-03-10 to 2026-06-30. A runs again at the check on 2026-05-31 (new target), not before. If Expiry changes after A's event is queued and before it runs, the run is `skipped` with "The date changed before the rule ran" |
| AC-T4 | Catch-up: a third date rule on Products, switched on during 2026-04-05 after that day's check, is queued within about 30 s and runs for P; rules that already ran for P do not run again. A record without an Expiry value gets no run |
| AC-T5 | Once is durable: after A ran on 2026-03-01, retention removes its event and run after 90 days. The check on 2026-06-15 does not run A again for P |
| AC-T6 | A formula "Days past due = DAYS({Due date}, TODAY())" on a record with Due date 2026-03-01, saved at 2026-03-05T03:00Z, stores 4. At 2026-03-05T16:30Z (00:30 on 2026-03-06 in Manila) the check stores 5. A record list sorted by Days past due uses the stored values. (AC-21 second sentence) |
| AC-T7 | The daily check that changes Days past due on 300 records queues no field-changed event and writes no audit entry. A rule "When Days past due changes" or "crosses 30" is refused at save with `when_time_based` |
| AC-T8 | A rollup or lookup that reads Days past due is refused with `time_based_source`. On Desk, a formula with `TODAY()` is refused with `office_only`, and `DAYS({Start}, {End})` is accepted. A sheet column with `DAYS` or `TODAY` is refused, and the sheet tests pass unchanged. `TODAY() + 1` is refused with `today_outside_days` |
| AC-T9 | A schedule "on the 15th and the last day of the month at 08:00" in `Asia/Manila` runs on 2027-02-15, 2027-02-28, 2028-02-15 and 2028-02-29, each between 08:00:00 and 08:01 local, once per occurrence. A rule in `America/New_York` at 02:30 on 2027-03-14 (a DST gap) runs at 03:30 local. A month day of 29 to 31 is refused at save. (AC-22) |
| AC-T10 | Missed runs: the server is off on 2027-02-15 from 07:00 to 09:30. The 08:00 occurrence runs once at about 09:30. If the server is off from 07:00 on the 15th to 10:00 on the 16th, that occurrence does not run. A rule saved at 08:10 does not run for 08:00 that day. When the server is off for all of 2026-03-01, the check on 2026-03-02 runs once and runs A for P (target 2026-03-01) |
| AC-T11 | A schedule rule with a condition, a set-field action, a create-record link or a copied value, a user-field recipient, or a `{Field}` token is refused at save with `needs_record` and the path of each part. A valid one ("post in #payroll and add the card Release payroll") writes one run with no record per occurrence, one post and one card |
| AC-T12 | A daily check on a module of 250 records commits in three chunks (100, 100, 50) and queues at most 500 events per chunk. A chunk that fails after queuing and is retried queues each date-reached event once (key and mark) |
| AC-T13 | Closing the date field of a date-reached rule, or retyping it from date to text, switches the rule off with "Needs repair". Reopening the field clears the repair, and the rule stays off (Q12) |
| AC-T14 | Try on P for rule A on 2026-02-20 shows "Expiry 2026-03-31 → runs on 2026-03-01", status "Waiting", and the set-field result. On 2026-03-02 before the first run, it shows "Due". After the run, it shows "Already ran for this date". Try on a schedule shows the next three runs in Manila time. No row is written in any table |
| AC-T15 | A date-reached or scheduled run writes audit entries labeled "Automation: <name>" with no person. The run list shows "Scheduled run" for a schedule run. The check itself writes no audit entry |
| AC-T16 | On Desk, no `daily-check`, `date-reached` or `rule-schedule` event is queued, and the rule routes answer 403 `edition_required` (as today) |
| AC-T17 | A rule switched off after its event was queued writes no run when the event is claimed. A date-reached or schedule event that fails five times leaves one `failed` run ("Stopped after 5 failed attempts") and no failed trigger runs |

## 11. Work units

At most three units run at once. Backend tests: `python3 scripts/run_tests.py backend section api --layer integration --match <name>`; unit tests: `uv run pytest --no-cov <file> -k <name>`.

| # | Unit | Write scope | Criteria | Depends on | Narrowest test |
|---|---|---|---|---|---|
| T-U1 | Models for section 8 (the parent generates the one revision) | `sandbox/automations/models.py` (columns, checks, index, `AutomationDateMark`), `record_triggers/models.py` (column, checks, `TIME_EVENT_KINDS`), `model_registry.py`, `operations/reset/models.py` | schema of AC-T12, AC-T17 | — | `alembic upgrade head` and `alembic check` (parent); reset dry-run lists the table |
| T-U2 | Time formulas | `common/expressions/grammar.py`, `evaluate.py`, new `calculated/clock.py`, new `calculated/formulas.py` (moved `compute_formulas`, `_compute_record_calculated`, `_topological_order`), `calculated/settle.py` (imports, pass today), `settle_effects.py` `backfill_field` (pass today), new `openview/automations/operand_types.py`, `service.py` (uses it) | AC-T6 (save part), AC-T8 | — (no schema) | `tests/expressions/test_expression_time_unit.py`; `tests/automations/test_time_formula_integration.py` |
| T-U3 | Rule definitions | `automations/schemas.py` (time fields, `ScheduleSpec`, nullable run `record_id`), new `validate_time.py`, `validate.py` (one call), `rules_router.py` (targets `time_zone`) | AC-T7 (save part), AC-T9 (month days), AC-T11 (save part), AC-T16 | T-U1, T-U2 (`time_based_ids`) | `tests/automations/test_rule_time_routes_integration.py` |
| T-U4 | Daily check and date-reached | new `time_enqueue.py` (daily part), `time_check.py`, `time_run.py` (dispatch, `run_date_reached`), `engine.py` (`run_one_rule` public; terminalize for time kinds), `record_triggers/execution.py` (claim kind, `_terminalize`), `record_triggers/worker.py` (dispatch, enqueue in `_refresh_definitions`) | AC-21, AC-T1 to AC-T7, AC-T10 (daily part), AC-T12, AC-T13, AC-T15, AC-T17 | T-U1, T-U2, T-U3 | `tests/automations/test_time_daily_check_integration.py` (fixed clock; call `enqueue_time_work` and `execute_time_claim` directly); `test_rule_when_unit.py` (time kinds never match) |
| T-U5 | Schedules | new `time_schedule.py`, `time_enqueue.py` (schedule part), `time_plan.py`, `time_run.py` (`run_scheduled_rule`), `apply.py` (`record=None` only if needed, 6.3 [A]) | AC-22, AC-T9, AC-T10 (schedule part), AC-T11 (run part) | T-U4 (dispatch, enqueue file) | `tests/automations/test_time_schedule_unit.py` (occurrences, Feb, leap, DST, 24 h window); `test_time_schedule_integration.py` |
| T-U6 | Try | `automations/trials.py`, trial schemas in `schemas.py` | AC-T14 | T-U4, T-U5 helpers | `tests/automations/test_rule_trial_integration.py` (new time cases; row counts before and after) |
| T-U7 | Frontend data layer | `adapters/rules-api.ts`, `domain/rule-words.ts`, isolated tests | sentences of 9.2 | T-U3 contract | `frontend/tests/isolated/openview/rule-words.spec.ts` (time cases) |
| T-U8 | Editor, try, runs | new `components/rule-when-time.tsx`, `rule-editor.tsx` (radio items, mount, If replacement), `rule-action-editors.tsx` and `template-text-input.tsx` (`recordless`), `rule-try-panel.tsx`, `rule-runs-panel.tsx` | AC-T11 (UI), AC-T14 (UI), AC-24 | T-U7 | `frontend/tests/http/openview-rules-time.spec.ts` (1440 and 390 widths) |
| T-U9 | Docs and sample control | `operations/sample/controls/automations.py`, `docs/architecture/03`, `06`, `14` (time paths), `CHANGELOG.md`, plan status | — | all | sample control test; docs need none |

Parallel plan, with the status-paths units: T-U1 starts at once (models only). T-U2 starts once SP-U2 (one field in `settle.py`) is in. T-U3, then T-U4 and T-U7 together, then T-U5 and T-U8, then T-U6 and T-U9.

**Files shared with S7** (from `automations-status-paths.md` section on units; serialize the edits, keep the hunks small, the parent merges):

| File | This spec | S7 | Order |
|---|---|---|---|
| `calculated/settle.py` | T-U2 (extraction) | SP-U2 (`RecordChange.created`) | SP-U2 first (one field), then T-U2 |
| `automations/engine.py` | T-U4 (`run_one_rule`, terminalize) | SP-U2 (line 287), SP-U5 (facts) | SP-U2, then T-U4 and SP-U5 one after the other |
| `calculated/settle_effects.py` | T-U2 (`backfill_field`) | SP-U5 (D6b stamp) | either order, separate hunks |
| `automations/schemas.py`, `validate.py`, `trials.py` | T-U3, T-U6 | SP-U5 | SP-U5 first, then T-U3 and T-U6 |
| `rules-api.ts`, `rule-words.ts`, `rule-editor.tsx`, `rule-try-panel.tsx` | T-U7, T-U8 | SP-U6, SP-U7 | SP-U6/SP-U7 first, then T-U7/T-U8 |

T-U1 models touch no S7 file (S7 changes `guards/models.py`). The parent owns the one migration (section 8 lists this slice's part), `docs/README.md` (row for this spec), and `docs/architecture/21-glossary.md`. The glossary holds the owner's uncommitted edits, so add rows only after they are committed. The new glossary rows are "Date reached", "Scheduled rule" and "Daily check".

Line budget: `runner.py`, `plan.py` and `rollups.py` are not edited. `settle.py` and `openview/automations/service.py` get shorter through the T-U2 extractions. `worker.py` gains about 8 lines (to about 489). Every new module stays under 500 lines.

Test ledger: the new tests replace no assertion. If T-U2 changes an assertion in the expression or sheet tests, it adds a row in `docs/plans/test-ledger.md` (`scripts/assertion_guard.py --base main`).

## 12. Security notes

S6 changes no access rule and takes one new untrusted input: the schedule and offset values, and the formula functions. A `webapp-security-review` pass is needed only if a review finds otherwise.

| Risk | Control | Evidence |
|---|---|---|
| Fan-out from the check (many runs at once) | 100 records and 500 events per chunk; each event a root with depth 10 and budget 100; one run per rule, record and target | AC-T12 |
| A scheduled rule acts outside the department | The S4/S5 reach checks at save and at run time apply unchanged; notify recipients intersected with the module readers | engine AC-16, AC-E4, AC-E5 |
| A stale run after a rule change | The run reloads the rule and the record date under locks (5.3, 6.3) | AC-T3, AC-T17 |
| Cross-organization | `org_id`, composite FKs and RLS on `automation_date_marks`; the worker binds one organization per pass [O] | migration check |
| Parser abuse | Fixed node set; `DAYS` takes only references or `TODAY()`; the existing node and length limits apply [O: `grammar.py:211-221`] | AC-T8 |

## 13. Resolved questions

Decided on 2026-12-07 by the design role. Part of the contract.

| ID | Decision | Reason |
|---|---|---|
| TQ1 | "Once" is stored as rule + record + **target date** in `automation_date_marks`, with no retention | Same as the brief's key while the rule is unchanged. A When edit re-arms with no bulk delete. Events and runs are trimmed, so a ledger there would rerun old records |
| TQ2 | Superseded by TQ17 for rules; a created or edited record still waits for the module's next check | — |
| TQ17 | Switching a date rule on, or saving it while on, queues the module's check again (the key carries the newest rule's `updated_at`) | A rule that does nothing until midnight reads as broken; marks keep runs once only (parent decision) |
| TQ3 | Due runs are queued per record in target-date order in one transaction; the claim's id order runs them | Gives Near expiry before Expired, and Expired as the final state when both are due |
| TQ4 | A scheduled rule runs once per occurrence with no record: no conditions, no set field, create-record without link and with fixed values, notify people and groups, post and card, plain templates | The plan's example ("Release payroll") is once per occurrence; the record-level case is date reached. The per-record trigger mode needs a per-record budget and fans out |
| TQ5 | The daily recompute queues no field-changed events; a time-based field cannot be a field-changed or threshold-crossed When field | One event per record per day for "Days past due"; date reached covers the case (D6b refinement) |
| TQ6 | Chunks of 100 records, at most 500 queued events per chunk, continuation through the existing schedule cursor | Matches `SCHEDULE_RECORD_CHUNK` and the 120 s lease |
| TQ7 | Missed days: the next check runs once for today and catches up every due target. Missed schedule occurrences run once if at most 24 h late, else they are skipped | A late payroll run is worse than a missed one; daily marks make the date catch-up exact |
| TQ8 | The daily check runs at the first lane-0 refresh after local midnight (within about 30 s) | Time-based values are right for the whole day; no new setting |
| TQ9 | `TODAY()` only inside `DAYS()`; `DAYS(a, b) = b − a` in days; result numeric; formulas only; Office only for `TODAY()` | Smallest grammar that meets CF-4. The check runs on the automation queue, which Desk does not run |
| TQ10 | A rollup or lookup cannot read a time-based field | The check recomputes only the record's own formulas; refusing beats a silently stale parent |
| TQ11 | Try for a date rule reports target and status; Try for a schedule needs no record and returns the next three runs | No event exists in Try; this shows what the rule would do and when |
| TQ12 | Needs repair for a closed or retyped date field uses the existing `when_field_id` dependency | Already covered [O: `repair.py:134`]; only a test is added |
| TQ13 | Retention: marks have none; time events and runs use the existing trims | Marks are bounded by rules × records and cascade at purge |
| TQ14 | Time runs use the S4 audit context "Automation: <name>" with no person; the check writes only unaudited tables | Same as Q19 of the engine spec; D6a |
| TQ15 | Month days are 1 to 28 plus "last"; the zone is read from the organization at each check | No month without a run; a zone change applies at once |
| TQ16 | Time events reuse `record_trigger_events` with three new kinds and a plain `automation_id`; dispatch is in the worker, not in `runner.py` | Reuses leases, retries, cursor and continuation; `runner.py` is at 498 lines; a plain uuid keeps the purge order |

Known items, not acted on: a record added already past its date waits until the next midnight; a zone change between two checks can make one day's check run twice or not at all for that local date (the marks keep date-reached runs exact).

# Automations plan

> **Status: in progress (2026-12-07), PR #146 to #149 and PR 4. PR 1 to PR 3 (S0 to S7) are built and merged into this branch (#147, #148, #149); PR 4 (S8, S9) is built, see [automations-approval](../specs/automations-approval.md).**

## Outcome

Department managers make their records do work without a person: values that calculate themselves, checks on save, and rules that act when something happens. Everything lives in OpenView and belongs to a department. Automations replace record triggers in the product. Triggers keep running but retire: nobody creates new ones.

**Main example (payroll).** The Payroll department has a Receivable module (Name, Budget) and a Paylist module (Employee, Salary, Tax, Take-home pay). Each paylist links to one receivable.

- Receivable "Salary for Employees" has Budget 1,000,000. Three paylists link to it.
- Remaining = Budget − SUM(Salary of the linked paylists). It updates when a paylist is added, edited, relinked or deleted.
- Take-home pay = Salary − Tax. Tax is bracket math, stored when the paylist is created.
- A guard on the Receivable, "Remaining < 0", warns or refuses a paylist save that overspends the budget, as the guard's author chose.
- When Remaining drops below 10% of Budget, the payroll manager gets a notification and #payroll gets a post.

The [sample organization research](sample-organization-research/) holds about 60 more rules from seven organization types. Its gap table ([sample-organization-packs.md](sample-organization-packs.md#product-gaps-found-by-the-research)) is the second source of cases.

## Current state (observed in code)

| Area | What exists | Source |
|---|---|---|
| Record triggers | Events: record created, field changed, threshold crossed, schedule (daily or weekly). Conditions: all or any, field against a fixed value or a field of the same record. Only the set-field action on the same record publishes; values are a fixed value or a field copy, with no math. | `sandbox/designs/schemas.py`, `sandbox/publications/rules.py` (`trigger_action_unsupported`) |
| Trigger storage | `RecordTrigger` rows exist only through a Sandbox publish (`publication_id`, `published_version_id` are required). | `sandbox/record_triggers/models.py` |
| Event queue | `RecordTriggerEvent` with per-record order, leases, 5 attempts, `root_event_id`, `depth` (stops at 10), `action_budget`. Runs are listed per trigger. Changes use the system actor with `actor_label`. | `record_triggers/execution.py`, `outbox.py`, `runner.py` |
| Expressions | Sheet computed columns: `+ - * /`, `SUM AVERAGE MIN MAX ROUND`, `{Name}` keys, same row only, computed per request. | `openview/worksheets/expression.py` |
| Relationships | Fields of type relationship, one-to-one, one-to-many, many-to-many, inside or across departments. Read both modules to see a link. | `sandbox/relationships/` |
| Field changes | Departments, modules and fields have GET routes only; the Sandbox publish is the only writer. A publish closes only items bound to a Sandbox id (`_plan_removed_items`). | `backend/AGENTS.md`, `publications/planner.py` |
| Manager powers | Department `manage` already gives charts, department audit and group members. | `access/policy/scope.py`, `delegation.py` |
| Templates | Organization templates create triggers; department templates do not. | `frontend/.../sandbox/domain/templates.ts`, `template-merge.ts` |

## Terms

Add these rows to the glossary in the slice that ships each one.

| Term | Meaning |
|---|---|
| Automation | A department rule: When (trigger) → If (conditions) → Then (actions). Replaces "trigger" as the feature name. |
| Trigger | Only the "When" step of an automation. The old Sandbox feature is "retiring trigger". |
| Calculated field | A module field whose value comes from a formula, a rollup or a lookup. People cannot type into it. |
| Formula | A calculated field from fields of the same record. |
| Rollup | A calculated field from the linked records: SUM, COUNT, MIN, MAX. |
| Lookup | A calculated field that shows one field of a linked record. |
| Guard | A check that runs when a record is saved. It warns or refuses. |
| Status path | A guard that lists the allowed status moves and who may make each one. |
| Needs repair | An automation, guard or calculated field that was switched off because a field, link or module it uses changed. |

## Decisions

| ID | Decision |
|---|---|
| D1 | Automations replace triggers in the product. Triggers retire: a "Retiring" label, "New trigger" off, organization templates create none. Existing triggers keep running and stay editable. Sandbox import and History restore keep their triggers. This work removes no trigger code. (PR #156 finished the retirement: record triggers are removed, not converted; see [trigger removal](trigger-removal.md).) |
| D2 | An automation, guard, calculated field or department link belongs to a **department**, not a person. Department-level `manage` and admins edit them; module-level `manage` is not enough (same rule as charts). |
| D3 | Placement, all in OpenView: calculated fields from "+ Calculated field" in the module's Records table header; rules and guards in a new **Automations** tab on the module page (after Records, Reports, Sheets); the department index in an OpenView **Automations** section; a **Calculated** block on the record panel. At 390px the editors open as a bottom panel, as the Sheets row form does. |
| D4 | Managers add calculated fields and links between two modules of their **own** department. Links across departments stay with admins in the Sandbox. This changes the rule "the Sandbox publish is the only writer of fields" for these two kinds only. |
| D5 | A manager-added field or link is a normal `fields` row with the same access and lifecycle rules. It has no Sandbox binding. Observed: a publish closes only bound items (`_plan_removed_items`). Assumption, proved by AC-5: the executor's name and position staging (`stage_bound_names_and_positions`) also leaves unbound fields alone. The Sandbox shows it read-only with "Added in OpenView by <department>". Field names stay unique per module across both places. |
| D6 | Calculated values are **stored and recomputed**, never typed. They live in a separate support table (record, field, value), with `org_id` and RLS, not in record data. A formula recomputes in the same transaction as its record's save. A rollup recomputes the linked parent in the same transaction, under the parent's row lock. Date-based values recompute once a day (D15). Stored values let views sort, filter and chart them, and let guards and conditions read them. |
| D6a | Audit: the value table is not audited, like the other derived support tables. The value always follows from audited source data, so adding a formula or the daily date check writes no audit entries. A paylist save that changes the Receivable's Remaining needs no `write` on Receivable, because it changes no record. |
| D6b | Events: a recompute that changes a value queues one "field changed" event for that record, at the depth of the change that caused it plus one, inside the same action budget. AX-NT on "Remaining < 10%" depends on this. |
| D7 | Live versus frozen: a calculated field is always live. A value that must not change later (tax at creation) comes from the "set field" action with math, which stores a plain value. |
| D8 | One expression language for formulas, set-field math and conditions. It grows from the sheet parser (moved to a shared place, `{Name}` keys, renames safe) with link paths (`{Receivable → Budget}`), rollup functions over a link, and date functions (`TODAY()`, `DAYS(a, b)`). Sheets keep using it unchanged. |
| D9 | A calculated value follows the access of the record it is on: anyone who can read the record sees it, like any other field. A rollup can therefore show a total of records that a reader cannot open (Budget − Remaining reveals total salaries). The calculated-field editor warns about this when the rollup or lookup reads a module that some readers of this module cannot read. |
| D10 | Guards run synchronously in every record write: create, edit, batch change, import, automation actions and retiring-trigger actions. They run **after** calculated values recompute in the same transaction, and they include the guards of every parent whose rollup the write changed. If any guard refuses, the write fails and the message lists every failed guard; warnings show with it. A warned write succeeds, and the record shows the warning while the condition holds. |
| D11 | Automations use the **same event queue** as triggers. For each event, triggers run first, then automations. They share the depth stop (10) and the action budget, so one loop guard covers both. Automation definitions have their own tables. |
| D12 | An automation starts **off**. "Try on one record" shows what it would change and send, and writes nothing. A run list, an off switch and audit entries "Automation: <name>" stay on the same page. |
| D13 | Reach: actions write only to modules of the owning department, notify only people who can read the record's module, post only in the department's channels, and add cards only to the department Board. Checked when saved and again on every run. |
| D14 | An action on another department's module needs approval from a manager of that department. The approval belongs to the department. Any change to the cross-department part clears it and switches the automation off. The target department can withdraw it from its Automations section. |
| D15 | Time: the scheduling worker checks "date reached" triggers and recomputes date-based calculated values once a day, at the organization's time zone. Schedules add monthly and fixed days of the month (for example the 15th and the last day). |
| D16 | Needs repair: when a field, link or module that an item uses is closed, removed or changes type, the item switches off and shows "Needs repair". A calculated field in repair shows no value. The Sandbox publish review lists the department items it would break. Nothing fails silently. S1 builds this for calculated fields; S2, S3 and S4 extend it to links, guards and automations. |
| D17 | Organization templates get starter automations in place of their triggers. |
| D18 | Four pull requests, grouped by slices (see Slices). |

## Capabilities

Core items only. Later and excluded items are at the end.

| ID | Capability | Example |
|---|---|---|
| CF-1 | Formula field | Take-home pay = {Salary} − {Tax} |
| CF-2 | Rollup field (SUM, COUNT, MIN, MAX over a link) | Remaining = {Budget} − SUM({Paylists → Salary}) |
| CF-3 | Lookup field | Billing class from the linked Patient |
| CF-4 | Date math in formulas | Days past due = DAYS({Due date}, TODAY()) |
| LK-1 | Manager-added link inside the department | Paylist → Receivable |
| EV-1 | Existing events: record created, field changed, threshold crossed, daily and weekly schedule | — |
| EV-2 | Date reached: N days before or after a date field | Invoice 30 days past due |
| EV-3 | Monthly and day-of-month schedules | Payroll on the 15th and the last day |
| CO-1 | Existing: field against a fixed value or another field of the same record, all or any | Qty on hand < {Reorder level} |
| CO-2 | Field against a linked record's field or a calculated field | {Receivable → Status} = Closed |
| CO-3 | Who made the change: a group, or the person in a User field | Approver is not the Requester |
| AX-SF | Set field with math (frozen value) | Tax = bracket formula |
| AX-CR | Create a record in a department module, linked to the source, with copied values | Approved paylist → Disbursement |
| AX-NT | Notify a person, a group, or the person in a User field | Notify the Approver |
| AX-CM | Post in a department Comms channel | #payroll: "Budget below 10%" |
| AX-BC | Create a card on the department Board | "Release payroll" |
| GD-1 | Refuse or warn on a condition, including calculated fields | Receivable: Remaining < 0 |
| GD-2 | Required when | Corrective action required when Status = failed |
| GD-3 | Status path: allowed moves and who may make each one | Only the Approver sets Approved, never on their own request |
| RT-1 | Retire triggers (D1); finished by PR #156 ([trigger removal](trigger-removal.md)) | — |
| ST-1 | Starter automations in organization templates (D17) | — |

## Acceptance criteria

Start state for the payroll criteria: the Payroll department with Receivable and Paylist as above, a manager M with department `manage`, a member W with `write` on both modules, and a reader R with `read` on Receivable only.

| ID | Criterion |
|---|---|
| AC-1 | In the Sandbox, Triggers shows "Retiring" and a note that points to OpenView → Automations. "New trigger" is not offered. Existing triggers still run and can be edited. |
| AC-2 | Applying an organization template creates no triggers. Import and History restore still bring back stored triggers. |
| AC-3 | M adds the formula field Take-home pay = {Salary} − {Tax} from the Paylist table header. Every existing paylist shows its value at once. W cannot type into it. A Salary edit updates it in the same save. |
| AC-4 | W, and a member with only module-level `manage`, do not see "+ Calculated field" or the Automations tab. A direct API call from them is refused. |
| AC-5 | M links Paylist → Receivable from OpenView. A link to another department's module is not offered to M. The Sandbox shows the link read-only with "Added in OpenView by Payroll". The next Sandbox publish leaves it open. |
| AC-6 | M adds the rollup Remaining. With three paylists of 15,000 the Receivable shows 955,000. Adding, editing, relinking or deleting a paylist updates Remaining in the same save. Two parallel paylist saves on one receivable give the correct total. |
| AC-7 | The Receivable's record panel shows "Remaining 955,000 = Budget 1,000,000 − 3 linked paylists" and lists the three paylists. |
| AC-8 | R, who reads Receivable but not Paylist, sees Remaining as a number. When M adds the Remaining rollup, the editor warns that some Receivable readers cannot read Paylist. |
| AC-9 | Views can sort, filter and chart by Remaining and Take-home pay. |
| AC-10 | A Receivable guard "Remaining < 0", set to refuse: with Remaining 20,000, W saves a 15,000 paylist and it succeeds; W then saves a 10,000 paylist, and it is refused with the guard's message and changes nothing. W edits a paylist from 15,000 to 16,000 and the guard reads the new total. Set to warn, the overspending save succeeds and the Receivable shows the warning while Remaining stays below 0. |
| AC-11 | Two guards fail on one save, one refuse and one warn: the save is refused and the message lists both. The same guards apply to batch change and import (S3), and to automation and retiring-trigger writes, where the run fails with "Refused by guard <name>" (S4). |
| AC-12 | A new automation is off. "Try on one record" shows the fields it would set, the records it would create and the messages it would send, and writes nothing. |
| AC-13 | "When a paylist is created → set Tax = <bracket formula>" stores Tax on create. A later change to the formula does not change old paylists. |
| AC-14 | "When a paylist's Status changes to Approved → create a Disbursement linked to it, Amount = {Take-home pay}" creates one linked Disbursement per approval. The audit shows "Automation: <name>". |
| AC-15 | "When Remaining < 10% of Budget → notify the payroll manager and post in #payroll" sends one notification and one post per crossing. A person who cannot read Receivable gets no notification. |
| AC-16 | "Create a Board card" adds a card to the Payroll Board only. Choosing another department's Board or channel is not offered, and a stored one is refused at run time. |
| AC-17 | Two automations that set each other's fields stop at the shared depth limit. The run list shows "Stopped: loop". A retiring trigger and an automation in the same chain share that limit. |
| AC-18 | An automation that writes to a Finance module stays off with "Waiting for Finance approval". A Finance manager approves it, and it can be switched on. Editing its Finance action clears the approval and switches it off. Finance can withdraw the approval. |
| AC-19 | M loses department `manage`. The department's automations keep running, because they belong to the department. M can no longer edit them. |
| AC-20 | An admin publishes a Sandbox change that removes Salary. The publish review lists the formula, the rollup, the guard and the automations that use Salary. After the publish they show "Needs repair" and are off. |
| AC-21 | "When Due date is 30 days past → set Aging = Overdue" runs once per record, on the first daily check after the date. A formula with `TODAY()` shows the value from the latest daily check. |
| AC-22 | A schedule "on the 15th and the last day of the month at 08:00" runs on those days in the organization's time zone, including February. |
| AC-23 | A status path "Draft → Submitted → Approved; only the person in Approver, never the person in Requested by, sets Approved" refuses any other move or person with a message that names the allowed moves. |
| AC-24 | At 390px the calculated-field editor opens as a bottom panel. The Records list (two lines per row, no table) shows the calculated value in the row, the Automations tab lists the calculated fields, and the page does not scroll sideways. |
| AC-25 | Applying an organization template creates its starter automations, off, in the new departments. |
| AC-26 | An admin removes Tax. A field that holds no record data goes through a Sandbox publish, and the review lists Take-home pay; a field that holds data closes through lifecycle (a publish refuses it today, `close_has_live_dependencies`). Either way, Take-home pay then shows "Needs repair" and no value. |

## Slices

Every slice updates the glossary rows and the architecture documents that its behavior changes, and adds a changelog line.

| Slice | Delivers | Criteria | Depends on | Narrowest proof |
|---|---|---|---|---|
| S0 Retire triggers | RT-1 | AC-1, AC-2 | — | Frontend isolated test for the organization templates (`templates.ts`) and the dialog's trigger count; one http spec for the Sandbox Triggers page |
| S1 Shared expressions and formula fields | D8 parser move, CF-1, the value table, calculated-field editor in the Records table, Calculated block, the manager write route (D4, D5), recompute on save (D6), Needs repair for calculated fields (D16) | AC-3, AC-4, AC-26 | — | Parser unit tests (sheets tests stay green); integration tests for recompute on save, the access refusal and the publish review; one http spec for the editor |
| S2 Links, rollups and lookups | LK-1, CF-2, CF-3, the D9 warning, the parent row lock, D6b events | AC-5 to AC-9 | S1 | Integration tests for relink, delete, parallel saves, sort and filter by a stored value, and publish leaving the link open; http spec for the Calculated block |
| S3 Guards | GD-1, GD-2, D10 in every write path | AC-10, AC-11 | S2 | Integration test for each write path (create, edit, batch, import) |
| S4 Automation engine | Definition tables, Automations tab and department index, CO-1, CO-2, AX-SF, AX-CR, start off, Try on one record, run list, audit label, reach (D13), shared queue and loop guard (D11), Needs repair (D16) | AC-11 (automation and trigger writes), AC-12 to AC-14, AC-17, AC-19, AC-20 | S3 | Runner integration tests (order, depth, budget, reach at run time); http spec for the editor and Try on one record |
| S5 Outside actions | AX-NT, AX-CM, AX-BC with recipient checks | AC-15, AC-16 | S4 | Integration tests for each action's access check; one http journey |
| S6 Time | EV-2, EV-3, CF-4, the daily check (D15) | AC-21, AC-22 | S4 | Scheduler tests with a fixed clock, month ends and time zones |
| S7 Status paths | GD-3, CO-3 | AC-23 | S3 | Integration tests for allowed and refused moves and people |
| S8 Cross-department approval | D14 | AC-18 | S4 | Integration tests for approve, change-clears and withdraw |
| S9 Starter automations | ST-1 | AC-25 | S4, S5 | Template test that the new departments get the automations, off |

AC-24 (390px) is part of the http specs of S1 and S4.

S1, S2, S4, S5 and S8 change access rules or handle untrusted input (formulas), so each one gets a `webapp-security-review` pass.

**Pull requests.** The slices ship in four pull requests (D18): PR 1 is S0 to S3 (trigger retirement, calculated fields, links and guards), PR 2 is S4 and S5 (automations and their actions), PR 3 is S6 and S7 (time and status paths), PR 4 is S8 and S9 (approval and starter automations). Between PR 1 and PR 2 nobody can create a new rule; nothing is deployed, so only testing is affected.

S0 is independent and small and ships first. S1 to S3 already solve the payroll values and the over-budget check. S4 and S5 solve the actions.

## Later

These have one real case each. Add them when a real request arrives.

- Bucket field: a number mapped to a choice (Days past due 45 → "31–60").
- Update linked records as an action (Receivable status → "Exhausted").
- "Linked record changed" trigger. Rollups cover most of this case.
- Hiding a calculated value from readers who cannot read its source modules (field-level read rule). D9 shows the value and warns instead.

## Excluded

- Removing trigger code and tables (later work, after automations replace every live trigger).
- A "record deleted" trigger, nested condition groups, outgoing webhooks and email.
- Overriding a calculated value by hand. It would break the "always correct" rule.
- Links across departments by managers.
- Automations in the Sandbox Test view.

## Open items

| ID | Item |
|---|---|
| O1 | Measure the rollup recompute on a parent with many children (for example 5,000 paylists) in S2. If it misses the save budget, recompute in the queue and show "Updating…" on the parent. |
| O2 | Rules for the order of several automations on one event: by priority, then by creation time, as triggers do now. Confirm in S4. |
| O3 | Tax brackets as a formula work with `MIN` and `MAX` but read badly. A tax-table module with a lookup is a possible later item if managers find the formula too hard. |
| O4 | The exact limits: automations per department, actions per automation (triggers allow 20), and formula length. Set them in S1 and S4 from measurements. |

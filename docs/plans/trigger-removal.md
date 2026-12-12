# Trigger removal plan (PR 5)

> **Status: proposed (2026-12-12).** Follows the [Automations plan](automations.md) (D1: triggers retire and keep running). This plan ends that: every record rule runs as an automation, and the trigger feature is gone.

## Outcome

After PR 5 a person can no longer create, edit, see or run a record trigger. Every record rule is an automation (When, If, Then) owned by a department. The Sandbox is for structure only (departments, modules, fields, links), with Build and History. Existing triggers in an installation are converted to automations by the upgrade, so nothing that ran before stops without a note.

Success test: `rg -i "record_trigger|RecordTrigger|sandbox/triggers|trigger-runs|TRIGGER_WORKERS"` finds only migrations, the changelog, and the read paths that old audit rows still need (T5). The word "trigger" stays as the automation vocabulary for the When step (glossary), and for SQL, Radix and CI triggers; none of those is touched.

## Keep, and not doing

Keep:
- The record event queue (depth stop 10, action budget 100, per-record order, leases, 5 attempts, retention). Automations run on it today (D11).
- Calculated values, guards, the D6b dependent events, the guard seam in every write path.
- Old audit rows. They keep their `Trigger: <name>` labels and `record_trigger_*` entity names, and the audit viewer still renders them.
- Sandbox Build and History, templates, import and export of structure.

Not doing:
- Any new automation capability. Section "Parity" lists five accepted losses instead.
- Converting triggers that cannot be expressed (T0 lists them). They are reported, not guessed.
- Renaming the word "trigger" where it means the When step of an automation, or the SQL, UI and CI uses.

## Current state (observed, from a read of the code)

Sources: three inventories of this branch (backend, frontend, tests/docs/data), summarized here. Paths are under `backend/app/systems/sandbox/` unless noted.

| Area | Finding |
|---|---|
| Authoring | Triggers are authored only in the Sandbox (admin only) and become live rows through publish: `record_triggers`, `record_trigger_conditions`, `record_trigger_actions`, bound by `sandbox_bindings` (`kind = trigger`). Only `set-field` actions on the same module publish. Events: record created, field changed, threshold crossed, daily or weekly schedule. |
| Run | `record_triggers/runner.py` runs the trigger phase, then `automations/engine.py` runs automations on the same event. `worker.py` lanes claim from one queue (`TRIGGER_WORKERS`). Trigger schedules are enqueued by `outbox.enqueue_due_schedules`. |
| Shared queue | `record_trigger_events` also holds every automation event, including `daily-check`, `date-reached` and `rule-schedule`. `automation_runs.event_id` references it. The write hooks (`enqueue_record_event` in `records/router.py`, `batch_router.py`, `importing.py`), the calculated seam (`calculated/settle*.py`), the claim code (`execution.py`), retention, the due probe and the work signals all serve both features. |
| Stored copies | The Sandbox document (`schema_version` 4) has `triggers[]` and `scenarios[]`. Draft, checkpoints, published versions, history and export bundles carry them. `sandbox_versions.snapshot` has a check that demands version 4. |
| Frontend | The Triggers section (`trigger-studio`, `trigger-rail`, list, sentence, draft hook), the Test section (built entirely from triggers), `?section=triggers`, `?rule=`, `?status=off`, one API call (`GET /api/sandbox/trigger-runs`), the parser branch for `triggers`, publish-review groups and help text. |
| Samples | The seven sample packs each define about eight set-field triggers (school and clinic: 3 created, 4 changed, 1 weekly schedule). |
| Release | Triggers shipped in 1.0.0 and 1.0.1, and editions list "automations (triggers)". Installed customers can hold live triggers. This is why T0 converts and does not just drop. |

## Parity

Automations already do, or exceed, everything a trigger does, with five differences that this plan accepts and records.

| Trigger capability | Automations |
|---|---|
| Events (created, changed, threshold) | Same, plus date reached and monthly schedules |
| Conditions (all or any, field versus value or field) | Same, plus links and "who made the change" |
| Actions (published: set-field on the same module) | Superset: set-field with math, create linked record, notify, post, Board card |
| Run list, off switch, try | Run list, off switch, "Try on one record" (richer) |
| Audit label | `Automation: <name>` replaces `Trigger: <name>` |

Accepted losses (decision D-T5):
1. **Schedule that acts on every matching record.** Time spec §1 excludes it. Replacement: a "date reached" rule or an event rule. Schedule triggers are not converted (T0).
2. **Versioning through Sandbox publish and History.** Automations are live rows. Replacement: the run list and the audit entries.
3. **Authoring.** Admin in the Sandbox becomes department manager in OpenView.
4. **Order.** `priority` plus `execution_position` becomes automation `position`. T0 keeps the old order.
5. **Limits.** 20 conditions and 20 actions per trigger become 10 and 10 per automation. T0 converts only triggers that fit, and reports the rest.

## Decisions

| ID | Decision |
|---|---|
| D-T1 | **Convert, then drop.** An upgrade migration converts each live, convertible trigger to an automation, then a later migration drops the trigger tables. Counterargument: nothing was meant to be deployed, so a plain drop is simpler. Answer: 1.0.1 shipped with triggers, and a silent stop of a rule that moves money or notifies people is worse than 200 lines of conversion. |
| D-T2 | **What converts.** Event kinds record created, field changed and threshold crossed, with set-field actions (literal or copy), the conditions as stored, and the `enabled` flag kept (these were already live and admin-approved, so they do not start off). The automation belongs to the module's department, `enabled_by` is empty, the order follows `priority`, then `execution_position`. A trigger that does not fit (schedule kind, over a limit, a field or module now closed) is not converted. |
| D-T3 | **Unconverted triggers are reported, never lost silently.** The migration writes one line per trigger to the migration log and stores the full definition as JSON in a new small table `retired_triggers` (`org_id`, `module_id`, `name`, `definition`, `reason`, `retired_at`, with RLS). Admins get the rows through one read-only download route in Manage (no screen). The table is not part of the product after one release and is dropped by a later cleanup. Counterargument: a new table for a feature we remove. Answer: it is the only way to keep the data an admin may need, and it needs no UI beyond a download. |
| D-T4 | **Stored Sandbox documents.** Document `schema_version` goes from 4 to 5 and drops `triggers[]` and `scenarios[]`. The reader accepts 4 and 5; for 4 it strips `triggers` and `scenarios` and says so ("3 retired triggers were not imported"). This covers import, History restore, old checkpoints and bundles, with no backfill of stored versions. The `sandbox_versions` check is widened to 4 or 5. |
| D-T5 | The five accepted losses above. |
| D-T6 | **Remove the Test section and scenarios.** The Sandbox Test view is built entirely from triggers, and automations are excluded from it (plan "Excluded"). "Try on one record" covers testing. Counterargument: scenarios might test structure. Answer: they only run triggers today. Owner may overrule; only T4 changes. |
| D-T7 | **Queue keeps its data, loses the name.** The last migration renames `record_trigger_events` to `record_events` (with its indexes, constraints and RLS policy), and drops `scheduled_trigger_id`. The Python package becomes `record_events/`. Counterargument: renaming a hot table risks the foreign key from `automation_runs`. Answer: a rename is metadata only in PostgreSQL, keys follow it, and it is a separate migration so it can be reverted alone. |
| D-T8 | **Settings and signals.** `TRIGGER_WORKERS` becomes `AUTOMATION_WORKERS`, and the old name still works for one release (alias, with a log line). Health key `record_triggers` becomes `automations`; `work_triggers` becomes `work_events`. |
| D-T9 | **Edition limits.** The `triggers` count in `licensing/limits.py` becomes an `automations` count under the same edition limit. The `Feature.AUTOMATIONS` gate is unchanged. |
| D-T10 | **Retired routes are absent.** `GET /api/sandbox/trigger-runs`, `?section=triggers`, `?rule=` and `?status=off` return the exported 404 or are ignored as unknown parameters. No redirects (frontend rule). `?section=trigger` and the old aliases fall back to Build, as today. |
| D-T11 | **Audit readers keep old labels.** Old rows with `Trigger: <name>` and `record_trigger_*` entities still render. New writes never produce them. |
| D-T12 | **Samples.** The seven sample packs lose `triggers.py` and instead create the same rules as automations, off, through the S9 starter route. |

## Acceptance criteria

| ID | Criterion |
|---|---|
| TR-1 | Upgrading an installation with three live triggers (one per convertible event kind) gives three automations on the right modules, enabled as before, in the old order, with the same actions and conditions. Writing a record then produces the same field changes as before the upgrade. |
| TR-2 | A weekly schedule trigger, a trigger over the limits, and a trigger on a closed field are not converted. Each has a row in `retired_triggers` and a line in the migration log. Admins can download the rows. |
| TR-3 | The Sandbox shows Build and History only. No Triggers or Test tab, no "Retiring" note, no New trigger. `?section=triggers` opens Build. |
| TR-4 | Importing a bundle, restoring a version or opening a checkpoint that holds triggers succeeds, shows how many triggers were not imported, and saves a version 5 document. |
| TR-5 | Publishing a design never reads or writes triggers. The publish review has no trigger group. Closing a module or field is no longer blocked by trigger rows. |
| TR-6 | Record writes (create, edit, batch, import, delete, restore) still enqueue one event and run automations in order, with the depth stop 10 and budget 100 unchanged. |
| TR-7 | The scheduler claims and runs `daily-check`, `date-reached` and `rule-schedule` events with the old trigger code absent. |
| TR-8 | `GET /api/sandbox/trigger-runs` answers 404. The OpenAPI snapshot and the frontend route manifest have no trigger path. |
| TR-9 | The five trigger tables and the `trigger` binding kind are gone. The queue table is `record_events`, with RLS and the old rows intact. |
| TR-10 | Old audit rows still render their `Trigger:` labels and entities. New writes by automations show `Automation: <name>`. |
| TR-11 | Edition limits count automations. A Core edition without `AUTOMATIONS` still blocks the worker and the routes. |
| TR-12 | Sample organizations create their rules as automations, off. |
| TR-13 | `AUTOMATION_WORKERS` sets the lane count, and `TRIGGER_WORKERS` still works for one release with a log line. |
| TR-14 | The grep gate in "Outcome" passes. |

## Slices

Each slice is atomic and keeps the product working. Backend and frontend tests never run together (rule zero).

| Slice | Delivers | Criteria | Depends on | Narrowest proof |
|---|---|---|---|---|
| T0 Convert | Data migration and its report table; the mapping function is a pure module with unit tests | TR-1, TR-2 | — | Unit tests of the mapping (each event kind, condition shape, limits, closed field); an integration test that migrates a seeded database with three triggers and a schedule trigger |
| T1 Stop publishing triggers | Document version 5 and the v4 reader; publish planner, executor, snapshot, live state, close rules, locks and rules lose triggers; bindings stop creating `trigger` rows; import and restore strip with a notice | TR-4, TR-5 | T0 | Integration tests for import, restore and publish; schema unit tests |
| T2 Queue without the trigger phase | The runner runs automations only; trigger schedules and `enqueue_due_schedules` removed; the worker keeps the time lane; `record_trigger_runs` writes stop | TR-6, TR-7 | T1 | The shared-queue tests listed in "Tests" below, rewritten to automations only |
| T3 Sandbox UI | Triggers section, nav, aliases, `?rule=`, `?status=off`, help, build-summary row, review groups, issue routing, versions diff | TR-3 | T1 | One http spec for the two sections and the 404 fallback; isolated tests for the parser and notices |
| T4 Test view and scenarios | `test_runs` backend, `/api/sandbox/tests`, Test section, scenarios in the document | TR-3 | T3 | OpenAPI and manifest checks; remaining Sandbox journeys |
| T5 Surfaces | Edition limits, health key, retention trims, purge and lifecycle dependency checks, reset lists, audit readers keep old labels, sample packs, OpenAPI, route manifest, docs and glossary | TR-8, TR-10, TR-11, TR-12 | T2, T4 | Contract snapshot, reset parity, sample population tests, limits tests |
| T6 Drop and rename | Migration drops the five trigger tables, the `trigger` binding kind and `scheduled_trigger_id`; renames the queue table to `record_events`; code package and settings, health and signal names renamed | TR-9, TR-13, TR-14 | T5 | Migration tests (upgrade from head, RLS, the `automation_runs` key), the grep gate, worker lane tests |

Pull requests: PR 5 ships as three stacked pull requests, as PRs 1 to 4 did: **5a = T0 to T2** (backend), **5b = T3 and T4** (frontend), **5c = T5 and T6** (surfaces and drop). Counterargument: one pull request is simpler to review as a whole. Answer: the diff deletes about 350 files; three pulls keep each review to one layer and let CI catch a mistake in the data step before the code removal builds on it.

A `webapp-security-review` pass covers T0 (it writes automations with a state the engine will run), T1 (import is untrusted input) and T6 (RLS on the renamed table).

## Tests

R3's inventory (counts not tallied) is the work list. Rules:
- **Delete with the feature (trigger-only):** `backend/tests/sandbox_record_triggers/` (keep its queue harness if still used), `calculated/test_calculated_trigger_actions_unit.py`, `sandbox_test_runs/test_evaluator_trigger_parity.py`, `sandbox_publications/test_publication_trigger_order_integration.py`, the sample trigger population tests, and the frontend `trigger-*.spec.ts`, `try-this-trigger.spec.ts`, `sandbox-triggers.spec.ts`.
- **Keep a replacement (shared behavior):** claim order per record, leases and retries, depth 10 and budget 100, `stopped_loop`, guard refusal on writes, no event after a failed write, notification fan-out, dependent events (D6b), purge also removing automation history, keyset paging for the remaining lists, edition limits, worker claims with the feature off. Most already exist in `backend/tests/automations/` and the calculated tests; each deleted file's row in the test ledger names the owner test that keeps the behavior.
- **Edit (mixed):** `sandbox_designs` schema and validation tests, `test_concurrency_integration`, template and merge specs, Sandbox header, sweep, history and workspace specs, `helpers/sandbox-api.ts`, Manage health and audit specs.
- **Do not touch (false positives):** SQL and audit database triggers (`supabase-foundation`, `06-data-architecture` function list, `boards/post_models.py`), Radix and tab triggers, CI `on:` triggers, "trigger" used as an ordinary verb.
- Every removed assertion needs a ledger row (`assertion_guard.py --base <base>`). The coverage gate changes with the deleted package; set `COVERAGE_BASE_REF` as the repository's coverage rules require.

## Documents to change

| Kind | Documents |
|---|---|
| Current behavior (must change) | Architecture 03, 04, 05, 06, 10, 11, 14 and 18 (sections on the Sandbox, workers, retention, work signals, the trigger lane); `docs/specs/sandbox-ux-redesign.md`, `sandbox-relayout.md`, `sandbox-followup-pass.md`, `schema-redesign.md`, `sample-pack-realism.md` (mark the trigger and Test parts superseded; the files stay for Build and History); `sample-organization-packs.md`; the glossary |
| This plan's own family | `automations.md` D1 and RT-1 get a note that PR 5 finished the retirement; `automations-engine.md`, `automations-time.md` lose their "retiring trigger" preserved-behavior paragraphs |
| History (do not rewrite) | `CHANGELOG.md` old lines, performance and concurrency plans that mention trigger lanes (change only if names change) |
| New | `docs/README.md` index row for this plan; a CHANGELOG line per pull request; an upgrade note in the release notes: "Triggers became automations; export your design before upgrading; read `retired_triggers` for any trigger that could not convert" |

The glossary has uncommitted edits by the owner. The slice that changes it waits for them to land, or edits a copy based on them.

## Risks

| Risk | Handling |
|---|---|
| Conversion changes behavior (rule order, an off rule turning on) | TR-1 pins order and the `enabled` flag; the conversion runs inside one transaction per organization and logs counts |
| The migration runs on an installation with live events in flight | T0 only reads trigger tables and writes automations; the queue is untouched until T2, and T2 drains `scheduled_trigger_id` events by the existing claim rules before T6 drops the column |
| Removing the trigger phase silently skips a shared step | TR-6 and TR-7 run the whole write path and the time lane end to end; the replacement list in "Tests" is explicit |
| Strict document parser rejects old bundles | D-T4 keeps a v4 reader; a test imports a real v4 bundle with triggers |
| Frontend removal ahead of backend leaves phantom health, purge and audit rows | T5 changes both sides in one slice, after T2 and T4 |
| Sample population and fullstack tests still assert trigger vectors | T5 owns them; sample counts for local-government, fmcg-distributor and manufacturer are measured then |
| Rename of the queue table | Separate migration (T6), reversible, with a migration test for the `automation_runs` key |

## Open items

| ID | Item |
|---|---|
| O1 | Ask the owner how many installations hold live triggers. The plan assumes some do; with none, T0 shrinks to the guard test, and `retired_triggers` is not needed. |
| O2 | Confirm D-T6 (remove the Test section and scenarios). Default: remove. |
| O3 | Count triggers per sample pack for local-government, fmcg-distributor and manufacturer (not enumerated yet). |
| O4 | How long `TRIGGER_WORKERS` keeps working (default: one release). |

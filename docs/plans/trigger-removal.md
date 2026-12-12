# Trigger removal plan (PR 5)

> **Status: approved (2026-12-12), PR #156.** Follows the [Automations plan](automations.md) (D1: triggers retire and keep running). This plan ends that: every record rule runs as an automation, and the trigger feature is gone.

## Outcome

After PR 5 a person can no longer create, edit, see or run a record trigger. Every record rule is an automation (When, If, Then) owned by a department. The Sandbox is for structure only (departments, modules, fields, links), with Build and History. Nobody uses the system in production, so existing triggers are dropped, not converted.

Success test: `rg -i "record_trigger|RecordTrigger|sandbox/triggers|trigger-runs|TRIGGER_WORKERS"` finds only migrations, the changelog, and the read paths that old audit rows still need (T5). The word "trigger" stays as the automation vocabulary for the When step (glossary), and for SQL, Radix and CI triggers; none of those is touched.

## Keep, and not doing

Keep:
- The record event queue (depth stop 10, action budget 100, per-record order, leases, 5 attempts, retention). Automations run on it today (D11).
- Calculated values, guards, the D6b dependent events, the guard seam in every write path.
- Old audit rows. They keep their `Trigger: <name>` labels and `record_trigger_*` entity names, and the audit viewer still renders them.
- Sandbox Build and History, templates, import and export of structure.

Not doing:
- Any new automation capability. Section "Parity" lists five accepted losses instead.
- Converting existing triggers to automations (decision D-T1).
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
| Release | Triggers shipped in 1.0.0 and 1.0.1, but the owner confirms that nobody uses the system in production. Only development and sample data hold triggers. |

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
1. **Schedule that acts on every matching record.** Time spec §1 excludes it. Replacement: a "date reached" rule or an event rule. Nothing is converted (D-T1).
2. **Versioning through Sandbox publish and History.** Automations are live rows. Replacement: the run list and the audit entries.
3. **Authoring.** Admin in the Sandbox becomes department manager in OpenView.
4. **Order.** `priority` plus `execution_position` becomes automation `position`. Nothing is converted, so the order does not carry over.
5. **Limits.** 20 conditions and 20 actions per trigger become 10 and 10 per automation. Nothing is converted.

## Decisions

| ID | Decision |
|---|---|
| D-T1 | **Drop, no conversion.** Nobody uses the system in production, so the trigger tables are dropped with their rows. The owner chose this over converting. Counterargument: v1.0.1 shipped triggers, so a stray installation could lose rules. Answer: the owner confirms none exists; the release note tells admins to export their design first, and a lost rule can be rebuilt as an automation. |
| D-T2 | **Stored Sandbox documents.** Document `schema_version` goes from 4 to 5 and drops `triggers[]` and `scenarios[]`. One migration strips both keys from every stored draft and version (a JSONB update, no Python mapping), sets version 5, and widens the checks to 4 or 5. An imported file or restored bundle at version 4 is refused with the existing "older format" message. |
| D-T3 | **Development and sample data.** Dropping the tables clears the old trigger rows. The seven sample packs are rewritten to create automations (D-T12), and the owner re-runs the sample population. The owner runs any full application-data reset; this plan never runs one. |
| D-T4 | **No archive table.** Nothing is kept from dropped triggers except old audit rows (D-T11). |
| D-T5 | The five accepted losses above. |
| D-T6 | **Remove the Test section and scenarios.** The Sandbox Test view is built entirely from triggers, and automations are excluded from it (plan "Excluded"). "Try on one record" covers testing. Counterargument: scenarios might test structure. Answer: they only run triggers today. Owner confirmed the default (remove). |
| D-T7 | **Queue keeps its data, loses the name.** The last migration renames `record_trigger_events` to `record_events` (with its indexes, constraints and RLS policy), and drops `scheduled_trigger_id`. The Python package becomes `record_events/`. Counterargument: renaming a hot table risks the foreign key from `automation_runs`. Answer: a rename is metadata only in PostgreSQL, keys follow it, and it is a separate migration so it can be reverted alone. |
| D-T8 | **Settings and signals.** `TRIGGER_WORKERS` becomes `AUTOMATION_WORKERS` with no alias, because nobody has the old name set in production. Health key `record_triggers` becomes `automations`; `work_triggers` becomes `work_events`. |
| D-T9 | **Edition limits.** The `triggers` count in `licensing/limits.py` becomes an `automations` count under the same edition limit. The `Feature.AUTOMATIONS` gate is unchanged. |
| D-T10 | **Retired routes are absent.** `GET /api/sandbox/trigger-runs`, `?section=triggers`, `?rule=` and `?status=off` return the exported 404 or are ignored as unknown parameters. No redirects (frontend rule). `?section=trigger` and the old aliases fall back to Build, as today. |
| D-T11 | **Audit readers keep old labels.** Old rows with `Trigger: <name>` and `record_trigger_*` entities still render. New writes never produce them. |
| D-T12 | **Samples.** The seven sample packs lose `triggers.py` and instead create the same rules as automations, off, through the OpenView create-automation API. |

## Acceptance criteria

| ID | Criterion |
|---|---|
| TR-1 | The migration strips `triggers` and `scenarios` from every stored draft and version, sets version 5, and leaves the rest of each document intact. |
| TR-2 | Writing a record still runs automations in order after the trigger phase is removed (see TR-6). |
| TR-3 | The Sandbox shows Build and History only. No Triggers or Test tab, no "Retiring" note, no New trigger. `?section=triggers` opens Build. |
| TR-4 | Importing a version 4 file is refused with the older-format message. A stored version, now version 5, restores and exports normally. |
| TR-5 | Publishing a design never reads or writes triggers. The publish review has no trigger group. Closing a module or field is no longer blocked by trigger rows. |
| TR-6 | Record writes (create, edit, batch, import, delete, restore) still enqueue one event and run automations in order, with the depth stop 10 and budget 100 unchanged. |
| TR-7 | The scheduler claims and runs `daily-check`, `date-reached` and `rule-schedule` events with the old trigger code absent. |
| TR-8 | `GET /api/sandbox/trigger-runs` answers 404. The OpenAPI snapshot and the frontend route manifest have no trigger path. |
| TR-9 | The five trigger tables and the `trigger` binding kind are gone. The queue table is `record_events`, with RLS and the old rows intact. |
| TR-10 | Old audit rows still render their `Trigger:` labels and entities. New writes by automations show `Automation: <name>`. |
| TR-11 | Edition limits count automations. A Core edition without `AUTOMATIONS` still blocks the worker and the routes. |
| TR-12 | Sample organizations create their rules as automations, off. |
| TR-13 | `AUTOMATION_WORKERS` sets the lane count. |
| TR-14 | The grep gate in "Outcome" passes. |

## Slices

Each slice is atomic and keeps the product working. Backend and frontend tests never run together (rule zero).

| Slice | Delivers | Criteria | Depends on | Narrowest proof |
|---|---|---|---|---|
| T1 Documents, publish and Test (backend) | Document version 5 and the JSONB migration; the publish planner, executor, snapshot, live state, close rules, locks and rules lose triggers; bindings stop creating `trigger` rows; `test_runs`, `/api/sandbox/tests` and scenarios removed; a version 4 file is refused | TR-1, TR-4, TR-5 | — | Migration test (strip and widen), schema unit tests, publish and import integration tests |
| T2 Queue without the trigger phase | The runner runs automations only; trigger schedules and `enqueue_due_schedules` removed; the worker keeps the time lane; `record_trigger_runs` writes stop; the `trigger-runs` route removed | TR-6, TR-7, TR-8 | T1 | The shared-queue tests listed in "Tests", rewritten to automations only |
| T3 Sandbox UI | The Triggers and Test sections, nav, aliases, `?rule=`, `?status=off`, help, build-summary row, review groups, issue routing, versions diff, parser branch, scenarios | TR-3 | T1 | One http spec for the two sections and the 404 fallback; isolated tests for the parser and the v4 refusal |
| T4 Samples | The seven sample packs create automations, off, instead of triggers | TR-12 | T2 | Sample population and control tests |
| T5 Surfaces | Edition limits, health key, retention trims, purge and lifecycle dependency checks, reset lists, audit readers keep old labels, OpenAPI, route manifest, docs | TR-8, TR-10, TR-11 | T2, T3, T4 | Contract snapshot, reset parity, limits tests |
| T6 Drop and rename | Migration drops the five trigger tables, the `trigger` binding kind and `scheduled_trigger_id`; renames the queue table to `record_events`; code package and settings, health and signal names renamed | TR-9, TR-13, TR-14 | T5 | Migration tests (upgrade from head, RLS, the `automation_runs` key), the grep gate, worker lane tests |

Pull requests: PR 5 ships as three stacked pull requests, as PRs 1 to 4 did: **5a = T1 and T2** (backend), **5b = T3** (frontend), **5c = T4 to T6** (samples, surfaces and drop). All three merge into the Automations branch (#146). Counterargument: one pull request is simpler to review as a whole. Answer: the diff deletes about 350 files; three pulls keep each review to one layer and let CI catch a mistake in the document migration before the runtime removal builds on it.

A `webapp-security-review` pass covers T1 (import is untrusted input) and T6 (RLS on the renamed table).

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
| New | `docs/README.md` index row for this plan; a CHANGELOG line per pull request; a release note: "Triggers are removed; automations replace them. Export your design before upgrading." |

The glossary has uncommitted edits by the owner. The owner said to leave it as it is. PR 5 does not touch it. The glossary change waits for the owner's edits to land.

## Risks

| Risk | Handling |
|---|---|
| Stored documents lose data they should keep | TR-1 strips only `triggers` and `scenarios`; a migration test compares the rest of each document before and after |
| Live events in flight when the code changes | T2 drains `scheduled_trigger_id` events by the existing claim rules before T6 drops the column |
| Removing the trigger phase silently skips a shared step | TR-6 and TR-7 run the whole write path and the time lane end to end; the replacement list in "Tests" is explicit |
| Strict parser rejects old files | D-T2 refuses version 4 files on purpose with the older-format message; a test covers the message |
| Frontend removal ahead of backend leaves phantom health, purge and audit rows | T5 changes both sides in one slice, after T2 and T4 |
| Sample population and fullstack tests still assert trigger vectors | T4 owns them; the trigger count for local-government, fmcg-distributor and manufacturer is measured then |
| Rename of the queue table | Separate migration (T6), reversible, with a migration test for the `automation_runs` key |

## Open items

| ID | Item |
|---|---|
| O1 | Closed: nobody uses the system in production (owner). |
| O2 | Closed: remove the Test section and scenarios (owner default). |
| O3 | Count triggers per sample pack for local-government, fmcg-distributor and manufacturer (measured in T4). |
| O4 | Closed: no `TRIGGER_WORKERS` alias. |

# Codebase consolidation, Part 2: server rules with several copies

> **Status: done (2026-12-27).** All 14 cards are merged. The owner approved all six groups, with a report after each group.

This plan replaces the Part 2 cards of [codebase-consolidation](codebase-consolidation.md). The rules, the steps for one PR and the card IDs of that plan still apply. Card text before this check: `git show 35559aea:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** each server rule in this part has one shared part, and every copy uses it.
- **Keep:** each status code, error code, message, header, lock order and audit entry. The only changes that a user or an API client can see are in "What changes".
- **Not doing:** new features, new endpoints, database migrations, a global error envelope, and changes to who may do what.
- **Assumption:** the counts below come from a read of the code at `35559aea`. They are the state before the first card.

### What changes

| Card | Change |
|---|---|
| R9b | The confirm fields for a permanent delete look the same in all six places. In the record form they go from 44px to 32px on desktop |
| R14 | A direct conversation sorts and searches by the username of a person with no display name. This is in the API only: no screen uses that search. A name of only spaces counts as empty (D15) |
| All others | Nothing |

### Criteria for every card

| ID | Criterion | Proof |
|---|---|---|
| P2-1 | The public API does not change | `tests/contracts/test_openapi_snapshot.py` passes, and the snapshot file has no diff |
| P2-2 | No existing assertion changes | `python3 scripts/assertion_guard.py --base <base-ref>` passes with no new row in the test ledger |
| P2-3 | The copies are gone | The count command of the card gives the "after" number |
| P2-4 | A shared part has its own test | A test of the shared part passes. For a refactor, tests of the old behavior pass before the change and after it |
| P2-5 | A bug fix is proven | The new test fails first, for the intended reason |
| P2-6 | The static checks pass | Ruff, mypy, and 500 lines or less in each backend file |
| P2-7 | The PR is ready | Every CI check is green |

**Security review:** R9a, R13a and R13b touch protected controls. Read the reference section of `SECURITY.md` first, and review the diff once against its Controls table. If a difference between copies looks like a weakness, stop and tell the owner in private (SEC-R1).

**Weekly mutation check:** four files that change have a recorded baseline: `core/database/session.py`, `core/integrations/supabase_auth.py`, `access/auth/request_security.py` and `openview/views/router.py`. New code there gets unit tests. Read the next weekly result after the merge.

### Stop and ask

1. An existing assertion fails, or it needs a change.
2. Two copies give different results, and the card does not name the difference.
3. The shared part needs a mode switch for one caller. Leave that caller as it is and report it.
4. A card needs a migration, a new permission rule, or a change to the public API.

Ask when the problem appears, not at the end of the part.

## Order

One card is one PR. Report to the owner after each group, then continue.

| Group | Card | Size | After | State |
|---|---|---|---|---|
| 1. Scheduled work | R8a One worker session | S | | Merged: #276 |
| | R8b One claim and retry flow | M | R8a | Merged: #277 |
| 2. Permanent delete | R9a One switch check and error reply | S | | Merged: #278 |
| | R9b One set of confirm fields | M | D16 | Merged: #279 |
| 3. Edit conflicts | R10a Match by time | S | | Merged: #280 |
| | R10b Match of sheets and rows | S | | Merged: #281 |
| | R10c Match in Comms | S | | Merged: #282 |
| | R10d "Someone changed this first" reply | S | | Merged: #283 |
| 4. Automations | R11 Shared locks and database errors | M | | Merged: #284 |
| | R12 Shared condition types | S | R11 | Merged: #285 |
| 5. Sign-in | R13a One authenticator check | S | | Merged: #286 |
| | R13b One token reader and one reply | S | R13a | Merged: #287 |
| 6. Names and titles | R14 One rule for the name of a person | M | D15 | Merged: #288 |
| | R18 One list of title field types | S | | Merged: #289 |

## Decisions

The owner accepted both defaults on 2026-12-27.

| ID | Question | Default | Blocks |
|---|---|---|---|
| D15 | Does a name of only spaces count as empty? | Yes. The people list and the session list already do this. D3 uses the same rule for required text | R14 |
| D16 | Do the six delete forms get one look for their fields? | Yes: the shared `Field`, `FieldLabel` and `Input`. Each form keeps its own prompt and buttons | R9b |

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| R8a | Put the helper in `manage/audit/context.py` | `core/database/session.py` already imports that file, so it would make an import loop. The helper goes in `session.py` |
| R8b | One claim function replaces six copies | Three batch claims are the same. The three Comms claims differ in lookup, lock and refusal, so they share only the step that starts an attempt |
| R8b | The new check in the export worker closes a race | Nothing sets a future start time for an export. The check is dropped |
| R9a | Use one switch check at every site | Files and Comms send another header or check in another order. They keep their own check |
| R10b | One helper does the whole match | The 428 comes before the lock and the 412 after it. They stay two steps |
| R10c | All Comms sites share one response block | Three of the six blocks have their own public description. They stay |
| R12 | The Sandbox stops importing from OpenView | About 20 other imports stay. The card now covers the type sets and the private names only |
| R13a | Add a property | A test uses a plain object as the person. A function works for it without a change |
| R13b | Put both helpers in `common/dependencies/auth.py` | That file has 497 of 500 lines. The token reader goes in `access/auth/request_security.py` |
| R14 | One site trims the name | Two sites trim it |
| R14 | Users see that Comms search finds the person | No screen uses that search |

## Cards

Paths start at `backend/app/systems/` unless they start with `core/`, `common/` or `frontend/`. Test paths start at `backend/tests/`. Run each count command in `backend/`.

### Group 1. Scheduled work

#### R8a. One worker session

Nine background workers build the same database session with an audit label.

- **Do:** Add `worker_audit_session(engine, *, method, path, org_id=None, performed_by=None, actor_label=None)` in `core/database/session.py`. Each module keeps its `_session` function, and its body becomes one call. Tests replace that name in four files.
- **Keep:** The label, method and path of each worker. The four Comms workers and `sandbox/automations/delivery.py` bind an organization; the four platform workers do not.
- **Done when:**
  - R8a-1: a session with an organization reads only the rows of that organization.
  - R8a-2: a write in each kind of session gives an audit entry with the same person, label, method and path as before.
- **Count:** `git grep -nE "db = AuditSession\(engine\)" -- app`: 9 before, 0 after.
- **Tests:** `platform_scheduling/`, `comms/jobs/`, `comms/previews/test_preview_jobs.py`, `automations/test_post_delivery_unit.py`, `files/test_file_capacity.py`.
- **Evidence:** V2#5

#### R8b. One claim and retry flow

Reports, posts and reminders each hold the same code to take a due job, to lock it again, and to retry it.

- **Do:** Add `platform/scheduling/claims.py` with `claim_due_kind` (3 batch claims), `start_attempt` (6 claims), `locked_claim` (3), `fail_work_claim(..., retry_code)` (3) and `close_work` for the block that ends a job and clears its lease. The public functions keep their names and call these.
- **Keep:** Five attempts, a lease of two minutes, a wait of `min(2**attempts, 300)` seconds, and a batch of 20. The codes `run_failed`, `publication_failed`, `delivery_failed`, `attempts_exhausted`, `unavailable` and `preview_unavailable`. A report that runs out of attempts sends its notice in the same transaction. The Comms claims keep their lookup, lock and refusal. `record_events/` and automation posts use other tables and stay.
- **Done when:**
  - R8b-1: two workers claim at the same time, and each job goes to one worker only.
  - R8b-2: a job whose lease ended is claimed again, and the old worker can no longer finish it.
  - R8b-3: attempt 1 waits 2 seconds; after attempt 5 the job is `failed` with its code.
  - R8b-4: each of the three kinds keeps its own retry code.
- **Count:** `git grep -nF "min(2**work.attempt_count, 300)" -- app`: 3 before, 1 after. `git grep -nE "lease_expires_at = .*LEASE_DURATION" -- app`: 6 before, 1 after.
- **Tests:** `platform_scheduling/`, `comms/jobs/`, `comms/previews/`, `reports/test_schedule_routes.py`, `boards/test_post_schedule_work.py`.
- **Evidence:** V2#5

### Group 2. Permanent delete

#### R9a. One switch check and one error reply

- **Do:** In `sandbox/lifecycle/purge_support.py`, add `require_purge_enabled(settings)` and `lifecycle_http_error(exc)`. The check replaces 4 copies (Sandbox, Boards, events, reports). The reply replaces 5 copies (Boards, events, reports, two in Files). Each router reads the settings itself and passes them in, because about 14 test files replace `get_settings` in the router.
- **Keep:** The order of the checks in each route. The Sandbox reply adds `blockers`, so it stays. Files and Comms keep their own check. Each `rollback` stays where it is.
- **Done when:**
  - R9a-1: with the switch off, the preview and the delete of each target answer 403 with code `purge_disabled`, and nothing is deleted.
  - R9a-2: a wrong name, a wrong password and an old preview each give the same status and code as before.
  - R9a-3: the switch is read again after the password check.
- **Count:** `git grep -nE "^def (_mapped|_error|_error_response)\(.*LifecycleError" -- app`: 6 before, 1 after.
- **Tests:** `lifecycle/`, `lifecycle_integration/`, `boards/test_permanent_delete.py`, `boards/test_board_attachment_purge.py`, `files/test_purge_integration.py`, `reports/test_report_lifecycle_race.py`.
- **Evidence:** V2#7. **Security review.**

#### R9b. One set of confirm fields

- **Do:** Add `LifecycleConfirmFields` beside `LifecyclePurgeReview` in `frontend/src/components/systems/shared/`: the name field and the password field. Use it in the six forms (board, board file, event, record, report, Sandbox item). The record form first gets its own commit for bug V6B4.
- **Keep:** The label words, `autoComplete` (`off` and `current-password`), the exact name match, the prompt, the buttons and the reasons on them. The Sandbox dialog also uses the fields to close an item.
- **Done when:**
  - R9b-1: at 1440px the two fields of the record form are 32px high; at 390px they are 44px.
  - R9b-2: in each form the delete button works only with the exact name and a password.
  - R9b-3: the screens look right in a browser at 1440x900 and 390x844.
- **Count:** `git grep -n "Administrator password" -- ../frontend/src`: 6 before, 1 after.
- **Tests:** `boards-live-calendar`, `boards-live-management`, `openview-reports`, `openview-views-api` and `sandbox-relationship-mappings` in `frontend/tests/http/`.
- **Evidence:** V6#2, bug V6B4

### Group 3. Edit conflicts

These cards own the check that stops one person from overwriting the newer work of another.

#### R10a. Match by time

- **Do:** Add `require_updated_at_match(updated_at, if_match, *, changed, headers=None)` in `common/`. The four functions for records, calculated fields, guards and automations keep their names and call it.
- **Keep:** The 412 words of each caller. Records send no cache header, and the other three do.
- **Done when:** R10a-1: no value gives 428. A value that is not a date, has no time zone, or is old gives 412. The current value passes, also with `W/` and quotes.
- **Count:** `git grep -nF 'removeprefix("W/")' -- app`: 4 before, 1 after.
- **Tests:** `calculated/test_automations_service_unit.py`, `guards/test_guards_service_unit.py`, `automations/test_rule_routes_unit.py`, `record_queries/`.
- **Evidence:** V2#8

#### R10b. Match of sheets and rows

- **Do:** In `openview/worksheets/`, use one `require_if_match(value)` for the 428 at 3 sites and one `row_etag(row_id, revision)` at 2 sites.
- **Keep:** The order: 428, lock, check access again, 412. `worksheet_changed` and `row_changed` stay different. Groups in `access/policy/` have another reply and stay.
- **Done when:** R10b-1: a delete of a row that changed gives 412 `row_changed`, and the row stays. R10b-2: a save of a sheet that changed gives 412 `worksheet_changed`.
- **Count:** `git grep -nF '"precondition_required"' -- app`: 3 before, 1 after.
- **Tests:** `worksheets/`.
- **Evidence:** V2#8

#### R10c. Match in Comms

- **Do:** Share `quoted_digest(data: bytes)` at the 10 sites that build a version tag, one `require_if_match(value, expected, changed=...)` at 4 sites, and one `VERSIONED` response at 3 sites (threads, moderation, settings).
- **Keep:** The bytes that each site hashes, so each tag stays the same. The words "Configuration changed", "Thread changed" and "Resource changed". The other three `VERSIONED` blocks have their own description in the public API and stay.
- **Done when:**
  - R10c-1: tests with fixed input and a fixed expected tag pass on the old code and on the new code, for a thread, a template, a message and a report.
  - R10c-2: an old tag gives 412, and no tag gives 428, for a channel, a setting, a thread and a report.
- **Count:** `git grep -nF '"comms_precondition_required"' -- app`: 4 before, 1 after.
- **Tests:** `comms/routes/`, `comms/jobs/`.
- **Evidence:** V2#8

#### R10d. "Someone changed this first" reply

- **Do:** Server: one `stale_revision(label, current_revision, headers=None)` for views, dashboards, charts, reports, report schedules and boards. Screens: one `parseStaleRevisionConflict(error)` in `openview/adapters/views-schemas.ts` for views, reports, dashboards and schedules.
- **Keep:** Status 409, the code, the revision number and the words of each caller. Charts keep their cache header. A report that changes during a run has its own words and stays. Kanban, events, posts and attachments have other replies and stay.
- **Done when:** R10d-1: for each of the six, a save with an old revision answers 409 `stale_revision` with the current number and the same words, and nothing is saved. R10d-2: each screen shows the same message as before.
- **Count:** `git grep -n '"stale_revision"' -- app/systems/openview app/systems/boards/router.py`: 9 before, 2 after.
- **Tests:** `charts/`, `dashboards/`, `reports/`, `views/`, and the four adapter specs in `frontend/tests/isolated/openview/`.
- **Evidence:** V2#16, V1#28

### Group 4. Automations

#### R11. Shared locks and database errors

- **Do:** Add `openview/automations/_routing.py` with `managed_module` (4 copies), `lock_department_module` (3 copies and one inline copy) and `database_errors(db, save=..., unavailable=...)` (3 copies). The routers keep the private names as aliases.
- **Keep:** The lock order: department, then modules. `create_module_link` keeps its own checks. The list of extra modules stays an optional argument. The approvals router has another rule and stays.
- **Test setup:** 22 lines in 5 test files replace functions in the router. They must point to `_routing.py`. The assertions stay.
- **Done when:**
  - R11-1: a hidden module gives 404, and a person who may read but not manage gets 403, on each router.
  - R11-2: a module that closes during the lock gives 404, and nothing is saved.
  - R11-3: a database conflict gives 409 and an outage gives 503, each with the words of its router and the cache header.
- **Count:** `git grep -nE "def _(database_errors|managed_module|lock_department_module)" -- app/systems/openview/automations`: 10 before, 0 after.
- **Tests:** `automations/`, `guards/`, `calculated/`.
- **Evidence:** V2#6

#### R12. Shared condition types

- **Do:** Put the numeric, text and date type sets in `sandbox/fields/`, with public `types_compatible` and `validate_literal`. Guards, automations and calculated fields import them.
- **Keep:** Guards answer `guard_invalid` with no path. Automations answer `automation_invalid` with a path and a reason. The two flows for the right side of a condition stay apart: there are two of them, they answer differently, and no bug was found.
- **Done when:** R12-1: a table test covers each pair of types, and passes on the old code and on the new code. R12-2: automations use no private name of the guards.
- **Count:** `git grep -nE "guard_service\._" -- app`: 4 before, 0 after.
- **Tests:** `guards/`, `automations/test_rule_validate_unit.py`, `calculated/`.
- **Evidence:** V2#9

### Group 5. Sign-in

#### R13a. One authenticator check

- **Do:** Add the function `has_verified_totp(provider_user)` in `core/integrations/supabase_auth.py`. Use it at 10 sites.
- **Keep:** Each gate stays separate, with its own level check and its own reply. The search for one factor by ID in `mfa.py` stays.
- **Done when:** R13a-1: only a factor that is of type `totp` and `verified` counts; none, another type, and `unverified` do not. R13a-2: every test of the sign-in gates passes without a change.
- **Count:** `git grep -nF 'factor.factor_type == "totp" and factor.status == "verified"' -- app`: 10 before, 1 after.
- **Tests:** `auth/`, `events/`, `access/test_user_security_http_integration.py`, `workspace/test_workspace_security_integration.py`.
- **Evidence:** V5#1. **Security review.**

#### R13b. One token reader and one reply

- **Do:** Add `identity_access_token(request, identity) -> str | None` in `access/auth/request_security.py` (5 sites) and `mfa_required_error()` in `common/dependencies/auth.py` (5 sites).
- **Keep:** Each caller keeps its own refusal when there is no token. `_resolve_identity` and `get_event_principal` stay separate. The reply in `access/users/security.py` has other words and stays.
- **Done when:** R13b-1: a change of password, email and authenticator works with a cookie and with a bearer token. R13b-2: a request with both, or with none, is refused as before.
- **Count:** `git grep -nF '"Complete multi-factor authentication to continue"' -- app`: 5 before, 1 after.
- **Tests:** `auth/`, `events/`.
- **Evidence:** V2#20. **Security review.**

### Group 6. Names and titles

#### R14. One rule for the name of a person

- **Do:** Add `user_display_name_sql()` and `user_display_name(display_name, username)` in `access/users/`. Replace 14 copies in queries and 18 in Python. Fix bug V2B7 in `comms/conversations/reads.py` as its own commit.
- **Keep:** `boards/activity_router.py` shows the username on purpose. Both functions treat the same characters as a space.
- **Done when:**
  - R14-1: a person with the name "Ana Cruz" shows as "Ana Cruz". A person with no name, an empty name or only spaces shows as the username. The query and the Python function agree on each case.
  - R14-2: `GET /api/comms/conversations?search=<username>` finds the direct conversation with a person who has no display name.
- **Count:** `git grep -nE "coalesce\(func\.nullif\((func\.trim\()?User\.display_name" -- app`: 14 before, 1 after. `git grep -nE "display_name or ([a-z_]+\.)?username" -- app`: 18 before, 0 after.
- **Tests:** `comms/routes/test_structure_routes.py`, `access/`, `boards/`, `search/`, `worksheets/`, `automations/`.
- **Evidence:** V2#3, bug V2B7

#### R18. One list of title field types

- **Do:** Add `TITLE_FIELD_TYPES` as a tuple in `sandbox/fields/models.py`. Use it at 6 sites: audit labels, global search, publish, record titles, sheet links and the reopen check.
- **Keep:** The same 8 types. `sandbox/designs/mapping_validation.py` uses the words of the design. `boards/card_summary.py` has another list on purpose.
- **Done when:** R18-1: a test names the 8 types and fails when one is added or removed. R18-2: a calculated field, a date and a person still cannot be a title.
- **Count:** `git grep -nE "FieldType\.LONG_TEXT,$|\"long_text\", \"email\", \"url\", \"int\"" -- app`: 7 before, 2 after. The two are the new list and the text types in `records/query_schemas.py`.
- **Tests:** `search/`, `audit/`, `lifecycle/test_title_field_lifecycle_integration.py`, `sandbox_publications/`, `worksheets/test_worksheet_rows_query.py`.
- **Evidence:** V5#3

## Main risk

These copies work today, so a mistake can break something that is correct now. The groups are small for that reason. If a card needs more test changes than this plan names, stop and ask before the next card.

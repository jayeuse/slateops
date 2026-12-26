# Codebase consolidation

> **Status: in progress (2026-12-26). Only Part 1 is approved.** Parts 2 to 8 record every other finding, so that none is lost. Do not start them without a new go-ahead from the owner. No code change is merged yet, and code work is paused.

## Problem

One rule is often written in many places. Some copies have drifted apart, and that causes bugs. For example, 18 screens each hold their own code to refresh a list when data changes, and one of them reads the data twice.

An audit read the frontend, the server, the operations code, and the tests at commit `de1da98e` (PR #239). A second reviewer checked each finding. It confirmed 170 repeated patterns and 38 bugs.

## Outcome

1. Each repeated rule has one shared part, and every copy uses it.
2. Users see no change, except the bug fixes that a card names.
3. Every assertion in the existing tests stays the same.

**Excluded:** redesigns, new features, new services, and database changes.

A new shared part needs all three points under "Test for 'consolidate or leave'" in [frontend-consolidation](frontend-consolidation.md). An existing shared part comes before a new one. The "Leave as is" table in that plan still applies.

## What this file does not hold

Five cards of Part 1, two bugs, and decision D1 are not here. Rule SEC-R1 keeps their details out of a public repository. The owner has them with the full evidence for each card. An evidence number such as `V2#5` points to that evidence. This file is the only state log for all other cards.

## State

States: not started, in progress, PR open, merged, dropped. Add the PR number.

| Order | Card | State |
|---|---|---|
| 1 | Private items | Merged: #241 to #245, #252 |
| 2 | R1 Test sign-in helper | Merged: #246 |
| 3 | R2a Fake calendar server | Merged: #247 |
| 4 | R2b Calculated-field survival test | Merged: #248 |
| 5 | R2c Workspace replies | Merged: #249 |
| 6 | R2d Sign-in replies | Merged: #250 |
| 7 | R2e Shared test base | Merged: #251 |
| 8 | R4 Live updates of lists | PR open: #253 |
| 9 | R5 Refresh helper | Not started; after R4 |
| 10 | R6 Focus after Load more | Not started; after R5 |
| 11 | R7a Access-lost check | Not started |
| 12 | R7b Sign-in-refused check | Not started; after R7a |
| 13 | R7c Group errors and stale revision | Not started; after R7b |
| | **Stop.** The owner checks the result and decides on Part 2 | |

## Rules

`AGENTS.md` holds the rules for tests, security, and pull requests. These rules are special to this plan:

1. **One concern per PR**, on one branch at a time.
2. **Verify first.** The findings come from reading the code. No run reproduced them. If a claim is wrong, drop it and write the reason in the state table.
3. **Line numbers move.** They come from `de1da98e`. Search again before you edit.
4. **Keep each difference that is there on purpose.** The `Keep` lines name them.
5. **A bug is fixed in the card that owns its rule**, as its own commit, with a test that fails first.
6. **Test setup may change, but assertions may not.** If a test fails after a setup change, stop and report it. It can be a real defect.
7. If a shared part needs a mode switch for one caller, leave that caller as it is.

### Steps for one PR

1. Read the card and the nearest `AGENTS.md`. Search for the copies again.
2. Compare each copy with the shared part. Decide for each difference: on purpose, or drift.
3. For a bug, write the test and see it fail for the intended reason. For a refactor, the existing tests are the proof. Add a test only for a new shared part.
4. Replace the copies in small steps. Then search again: the old pattern is gone, except in the kept files.
5. Run the checks that `AGENTS.md` asks for. Check a visible change in a browser.
6. Open the PR, read the CI result, and update the state table.

### Search commands

| Card | Command | Result at `de1da98e` |
|---|---|---|
| R1 | `git grep -n "with_live_session(" -- backend/tests` | 24 lines, one is the helper |
| R2c | `git grep -lE '(\*\*/api/workspace"\|=== "/api/workspace")' -- frontend/tests` | 43 files, 29 without `wireWorkspace` |
| R4 | `git grep -n "let subscribing = true" -- frontend/src` | 18 lines |
| R5 | `git grep -nE "revert: true\|cancelRefetch" -- frontend/src` | 62 lines; ten copies belong to R5 |
| R6 | `git grep -nE "(endFocusRef\|EndFocusRef) = useRef" -- frontend/src` | 11 lines in nine files |
| R7a | `git grep -nE "401.*403.*404" -- frontend/src` | 35 lines in 27 files; 32 in 23 files are copies |
| R7b | `git grep -n "ip_not_allowed" -- frontend/src` | 16 lines |

In a terminal, write `|` in place of `\|`.

## Part 1 (approved)

### Test setup

These cards change no product code.

#### R1. The test sign-in helper sets the audit user

- **Branch:** `test/live-session-audit-user`.
- **Change:** in `backend/tests/live_session_support.py:49-56`, the replacement for `get_current_user` calls `set_audit_actor(db, actor.id)` before it returns the user. The real code does this for each request. Then delete the five local `bound_user` workarounds:
  - `backend/tests/automations/test_rule_who_integration.py:89` (its name is `_bound_user`)
  - `backend/tests/automations/test_rule_time_routes_integration.py:71`
  - `backend/tests/automations/test_time_daily_check_integration.py:88`
  - `backend/tests/guards/test_status_path_integration.py:72`
  - `backend/tests/guards/test_status_path_write_paths_integration.py:91`
- **Optional:** the same one-time call in `backend/tests/charts/chart_route_support.py:47`.
- **Tests:** all are database tests, so CI runs them. Locally, run ruff and `pytest --collect-only` on the changed files.
- **Done when:** R1-1: these five workarounds are gone. `backend/tests/comms/routes/test_realtime_grant_routes.py` has a different `bound_user` helper that stays. R1-2: no assertion changed. R1-3: the backend run in CI is green.
- **Evidence:** V4#1

#### R2a. One fake calendar server

- **Branch:** `test/calendar-fake`.
- **Change:** new `frontend/tests/http/helpers/board-calendar-shared.ts` with the event, the card, the card change, and the common routes. `board-calendar-api.ts` and `my-calendar-api.ts` use it. My Calendar then gets the four card rules that it skips today: `last_tab`, `calendar_date_required`, cleared stage and rank, and the new title.
- **Keep:** repeating events stay available on the board calendar. Each helper keeps its own journey data.
- **Tests:** `boards-calendar-*.spec.ts`, `boards-live-calendar.spec.ts`, `boards-my-calendar.spec.ts`.
- **Done when:** R2a-1: both helpers refuse the same card changes. R2a-2: no spec assertion changed.
- **Evidence:** V4#2

#### R2b. The calculated-field survival test uses the existing fake

- **Branch:** `test/calculated-survival-fake`.
- **Change:** `frontend/tests/http/openview-calculated-survival.spec.ts` uses `installCalculatedFieldsApi`. Delete its local `installCalculatedApi`. Add a small hook to hold the next query, if the test needs one.
- **Done when:** R2b-1: the test sees the real format: `{f:<id>}` expressions and the result type `decimal`. R2b-2: no assertion changed.
- **Evidence:** V4#3

#### R2c. Workspace replies come from `wireWorkspace`

- **Branch:** `test/workspace-replies`.
- **Change:** use `wireWorkspace` from `frontend/tests/helpers/wire.ts:123`. First commit, eight files: `sandbox-api.ts`, `access-api.ts`, `manage-security.ts`, `board-calendar-api.ts`, `my-calendar-api.ts`, `boards-api.ts`, `profile-regional.spec.ts`, and `boards-live-management.spec.ts`. Second commit: the other files of the 29 that have no `wireWorkspace`.
- **Keep:** the values that a test checks, as overrides. Keep the two extra invitation fields only in `access-api.ts`. Keep a partial reply if the test is about a partial reply.
- **Watch:** the shell now gets a valid brand. A test can then show a name or a logo that was missing before.
- **Done when:** R2c-1: each workspace reply passes the real schemas, except where a test wants a bad reply. R2c-2: no assertion changed.
- **Evidence:** V4#4

#### R2d. Sign-in replies carry the organization and its owner

- **Branch:** `test/session-replies`.
- **Change:**
  1. `authMeBody` in `frontend/tests/http/helpers/test.ts:61` sets `owner` to true for an administrator if the test gives no value.
  2. New `installMultiOrgSession` in the same file for the six tests that switch organizations.
  3. Add `organization_id` to the 34 session replies in 21 files.
- **Check first:** `isolated/security/auth-api.spec.ts:150` and `:324` possibly test an old server on purpose. Search also for a test that needs an administrator who is not the owner.
- **Done when:** R2d-1: only tests of an old server leave out `organization_id`. R2d-2: no assertion changed.
- **Evidence:** V4#5

#### R2e. Seven specs use the shared test base

- **Branch:** `test/shared-base`.
- **Change:** import `test` and `expect` from `./helpers/test` in `field-focus`, `light-fills`, `overlay-motion`, `openview-charts`, `openview-dashboards`, `openview-saved-charts`, and `boards-live-management` (all in `frontend/tests/http/`).
- **Done when:** R2e-1: no HTTP spec imports the value `test` from `@playwright/test`. R2e-2: no assertion changed.
- **Evidence:** V4#6

### Shared parts

#### R4. One hook for live updates of long lists

- **Branch:** `refactor/list-live-updates`. Bugs: V1B8, V6B7.
- **Shared part:** new `useInfiniteListLiveUpdates(notifyUpdate, accepts, options)` beside `frontend/src/components/systems/shared/adapters/use-invalidation-refresh.ts`. A small base part owns the subscription and its opening guard. `use-invalidation-refresh.ts` can use the same base part.
- **Order:** write the shared part with an isolated test. Move the 14 simple lists. Then move `record-links-panel.tsx`, `server-backed-views-workspace.tsx`, and `files.tsx` to the base part. Then fix the two bugs, each as its own commit: `platform/components/files.tsx:731` and `frontend/src/components/help/help-panel.tsx:44`.
- **Keep:**
  - The `ownable` value of each list. `backup-history-list.tsx` always passes false. `report-copy-panel.tsx` listens only to `resync`. `server-backed-board-record-links.tsx` uses both values.
  - The pause while hidden in `dashboard-widget-card.tsx`, and while off in `server-backed-views-workspace.tsx`. Both catch up later.
  - The direct callers: Kanban drag, both calendars, `comms-attention.tsx`, and `server-backed-boards.tsx`.
- **Users see:** nothing. Files sends one request less when it opens. V6B7 is dropped: Help already sends one request, because its second read joins the first.
- **Tests:** a new isolated test for the opening guard. HTTP specs in CI: `openview-record-appears-in`, `openview-sheet-open`, `boards-live-attachments`, `access-paging`, `platform-library-files`, `platform-report-notifications`.
- **Done when:** R4-1: `let subscribing = true` is in one file only. R4-2: Files reads once on open with a live event stream. R4-3: each kept difference is still in the diff.
- **Evidence:** V1#1

#### R5. One helper: cancel first reads, then refresh

- **Branch:** `refactor/query-refresh`, after R4.
- **Shared part:** new `frontend/src/lib/query-refresh.ts` with `refreshQueriesAfterEvent(client, queryKey, { predicate, cancelRefetch })`. It cancels reads that have no data yet, then marks the queries as old.
- **Copies:** ten in nine files. The evidence lists them. Three of them subscribe to `workspace_profiles`; share that part only if it stays simple.
- **Keep:** `cancelRefetch: false` in `platform-queries.ts:379` and `files.tsx:714`. Without it, each event sends two requests. The other eight keep the default.
- **Users see:** nothing.
- **Tests:** an isolated test for the helper with both values. HTTP specs in CI: `platform-report-notifications`, `platform-library-files`, `openview-views-api`, `boards-live-calendar`.
- **Done when:** R5-1: `revert: true` for this purpose is only in the helper. R5-2: both `cancelRefetch: false` callers keep it.
- **Evidence:** V1#3

#### R6. Focus after Load more has one owner

- **Branch:** `refactor/load-more-focus`, after R5. Bug: V1B7.
- **Shared part:** `onFocusItem` of `useInfiniteList` (`frontend/src/components/ui/use-infinite-list.ts:512-580`). It exists already, and every list passes it.
- **Test first:** delay page 2, press Load more, move to another control, then let page 2 arrive. Focus must stay. Use one list, for example `record-files-panel.tsx`.
- **Change:** delete the 11 local copies in nine OpenView files.
- **Special case:** the search list in `record-links-panel.tsx:492-506`. Its new rows show only after a second query. Keep the wanted ID in `pendingPickerFocusRef`, and focus the row when it appears. Clear it on a new search, on an error, and when the user moves focus.
- **Keep:** `focusFirst` in `sheet-appears-in.tsx:425-432`. Do not change the hook to `useLayoutEffect`.
- **Not in this card:** the `pendingFocusId` pattern in Access and Manage tables. Card F12 has it.
- **Users see:** focus no longer jumps back after the user moves away. In a dialog, focus moves to the first new row one frame later.
- **Tests:** HTTP specs in CI: `openview-record-appears-in`, `openview-sheet-open`, `openview-record-links-busy`, `openview-reports`, `openview-rules`, `openview-views-api`.
- **Done when:** R6-1: the search command above finds nothing. R6-2: the new focus test passes. R6-3: the search list still focuses its first new row.
- **Evidence:** V1#2

#### R7a. One access-lost check

- **Branch:** `refactor/access-loss-check`. Bug: V1B3.
- **Shared part:** `isAccessLossStatus` in `frontend/src/lib/infinite-list-state.ts:189`. Add `isApiAccessLoss(error)` and `isTransientApiError(error)` to `frontend/src/lib/api-errors.ts`.
- **Change:** 32 lines in 23 files, and five checks for a temporary error in four files.
- **Fix, test first:** `boards/hooks/use-server-board-events.ts:182`. After a 408 or 429, the calendar keeps its events and says that the read failed. The same bug entry names two more gaps in `loadNextPage`: no `signal`, and no error reference.
- **Keep:** `sandbox-history-access.ts:94`, `use-card-sheet.ts:53`, `use-record-import.ts:233`, and the two error shapes in `comms/state/runtime.ts:196`.
- **Users see:** the right calendar message after a 408 or 429.
- **Done when:** R7a-1: the search finds only the kept places. R7a-2: the calendar test passes for 408 and 429, and 403 still clears the events.
- **Evidence:** V1#4

#### R7b. One sign-in-refused check

- **Branch:** `refactor/admission-refusal`, after R7a.
- **Shared part:** `isAdmissionRefusal(error)` and `isAdmissionRefusalCode(status, code)` in `frontend/src/lib/api-errors.ts`, for `mfa_required` and `ip_not_allowed` with status 403.
- **Change:** ten places in nine files.
- **Check first:** seven places do not check the status today. Confirm in the server code that both codes come only with 403.
- **Keep:** `app/auth/change-password/page.tsx:33` checks `mfa_required` alone.
- **Users see:** nothing.
- **Done when:** R7b-1: `ip_not_allowed` is only in the shared file, in types, and in texts. R7b-2: an isolated test covers both codes and a wrong status.
- **Evidence:** V3#7

#### R7c. Group errors and the stale-revision check

- **Branch:** `fix/group-error-message`, after R7b. Bug: V3B4.
- **Commit 1, test first:** `groupErrorMessage` in `frontend/src/components/systems/access/helpers/groups.ts:515` returns the license message when `isEditionRefusal(error)` is true.
- **Commit 2:** new `isStaleRevision(error)` in `lib/api-errors.ts` for five places in four files. It reads the code from `error.code` and from `details.code`.
- **Keep:** the two message helpers for people and for groups stay separate.
- **Users see:** a group manager on an expired license reads that the workspace is read-only.
- **Done when:** R7c-1: the new test passes. R7c-2: the five places use the shared check.
- **Evidence:** V3#10

**Stop after R7c.** Report the merged PRs, the dropped claims, the measured line change, and new findings.

## Parts 2 to 8 (not approved)

**Do not start these.** The order is a proposal, with high risk first. Line counts are estimates.

### Part 2: server, high risk (not approved)

#### R8a. One worker session helper

- **Do:** Add `worker_audit_session(engine, *, method, path, org_id=None, performed_by=None, actor_label=None)` in `manage/audit/context.py`. Replace the 9 `_session` copies.
- **Keep:** The Comms workers call `scope_session` and pass an author; three platform workers have no organization argument; two retention workers add `actor_label`.
- **Size:** M, about 60 lines. **Evidence:** V2#5

#### R8b. One claim, lease, retry and cancel flow for scheduled work

- **Do:** Add `claim_due_kind`, `locked_claim`, `fail_work_claim` and `cancel_work` in `platform/scheduling/service.py`. Replace 6 claims, 3 locked claims, 3 backoffs, 3 UTC helpers, 3 cancels.
- **Keep:** Failure codes differ on purpose (`attempts_exhausted`, unavailable, `preview_unavailable`). `schedule_worker` has manual=True and StaleClaim. `claim_due_work` notifies on exhaustion.
- **Users see:** None. The export worker also gains the `next_attempt_at` check, which closes a race.
- **Size:** M, about 90 lines. **After:** R8a. **Evidence:** V2#5

#### R9a. Permanent delete: one switch check and one error mapping

- **Do:** Extend `sandbox/lifecycle/purge_support.py` with `require_purge_enabled()` and `lifecycle_http_error(exc)`. Use them in the 5 mappers and 9 routers.
- **Keep:** Each router keeps the order of its checks. Read SECURITY.md first.
- **Size:** M, about 85 lines. **Evidence:** V2#7

#### R9b. Permanent delete: one confirm form

- **Do:** Add LifecycleConfirmFields beside LifecyclePurgeReview in `shared/lifecycle-purge-review.tsx`. Replace 6 forms.
- **Keep:** `autoComplete` off and current-password; exact-name match; each form keeps its own prompt and footer.
- **Users see:** The OpenView record form goes from 44px to 32px fields on desktop.
- **Size:** M, about 130 lines. **After:** R9a. **Evidence:** V6#2, bug V6B4

#### R10a. If-Match by time stamp

- **Do:** Add `require_updated_at_match(...)` and use it at the 4 Family A sites.
- **Keep:** Each caller keeps its text and headers for status 412.
- **Size:** S, about 30 lines. **Evidence:** V2#8

#### R10b. If-Match by id and revision

- **Do:** Add `require_etag_match(...)` and `row_etag(row)` in `openview/worksheets/serializers.py` for the 3 sheet sites.
- **Keep:** `worksheet_changed` and `row_changed` stay different. `access/policy/service.py` has a text detail and stays separate.
- **Size:** S, about 25 lines. **Evidence:** V2#8

#### R10c. Comms ETag helpers

- **Do:** Share `etag_digest`, `require_if_match` and `VERSIONED_RESPONSES` between the Comms sites.
- **Keep:** Do not change the tuple format in `thread_state.py:143`, because that changes stored ETags. Each caller keeps its text for status 412.
- **Size:** S, about 35 lines. **Evidence:** V2#8

#### R10d. Conflict and stale-revision replies

- **Do:** Server: small `stale_revision(label, current_revision, headers=None)`. Screens: small `parseStaleRevisionConflict(error)` in `openview/adapters/views-schemas.ts`.
- **Keep:** No global error envelope. Charts and automations pass their own cache header. `reports/router.py:344` has its own message. The missing `isEditionRefusal` in calculated fields is on purpose.
- **Size:** S, about 70 lines. **Evidence:** V2#16, V1#28

#### R11. Automation routers share lock and database-error helpers

- **Do:** New `openview/automations/_routing.py`: `managed_module`, `lock_department_module`, `database_errors`.
- **Keep:** `create_module_link` keeps its own 404, 422 and 409 checks (`links_router.py:83-102`). `router.py` keeps its extra-module 403. The lock order does not change.
- **Size:** S-M, about 95 lines. **Evidence:** V2#6

#### R12. Guards and automations share condition checks

- **Do:** Move the type sets, `_types_compatible`, `_validate_literal` and one `validate_condition_rhs` into `sandbox/fields` or `common/expressions`, so sandbox no longer imports from openview.
- **Keep:** `guard_invalid` has no path; `automation_invalid` has path and reason.
- **Size:** M, about 65 lines. **After:** R11. **Evidence:** V2#9

#### R13a. One read-only check for a verified authenticator

- **Do:** Add the property ProviderUser.has_verified_totp in `core/integrations/supabase_auth.py`. Use it at 10 sites.
- **Keep:** The six security gates stay separate, and each keeps its own check.
- **Size:** S, about 25 lines. **Evidence:** V5#1

#### R13b. One post-sign-in token reader and one mfa_required reply

- **Do:** Add `identity_access_token(request, identity)` and `mfa_required_error()` in `common/dependencies/auth.py`.
- **Keep:** Keep `_resolve_identity` and `get_event_principal` separate.
- **Size:** S, about 25 lines. **After:** R13a. **Evidence:** V2#20

#### R14. One rule for the shown name of a person

- **Do:** Add `user_display_name_sql()` and `user_display_name()` in `access/users/eligibility.py`. Replace about 30 copies.
- **Keep:** `boards/activity_router.py:92` returns the username on purpose. Decide once if a name of only spaces counts as empty; today one site trims.
- **Users see:** Comms search finds a person who has only a username.
- **Size:** S, about 20 lines. **Evidence:** V2#3, bug V2B7

#### R18. One list of field types that can be a title

- **Do:** Add `TITLE_FIELD_TYPES` in `sandbox/fields/models.py`. Use it at 6 sites.
- **Keep:** `sandbox/designs/mapping_validation.py:21-23` uses design words and stays separate.
- **Size:** S, about 35 lines. **Evidence:** V5#3

### Part 3: screens, high risk (not approved)

#### R15a. OpenView data formats have one home

- **Do:** Export the shared schemas from `openview/adapters/views-schemas.ts`; reuse `validateMeasure` and `inclusiveDays`. Parse the field type through `fieldSchema`.
- **Keep:** Keep `dashboard-widget-config.ts` light: comms-js-budget.spec.ts guards its bundle. `listReadableRelationshipFields` returns one page on purpose; do not merge it with `listDepartmentLinks`.
- **Size:** M, about 205 lines. **Evidence:** V1#6, V1#34

#### R15b. Export downloads have one check

- **Do:** New `fetchVerifiedExport(...)` in `lib/export-download.ts` for records and sheets. Then look at the other downloads.
- **Keep:** `exportOpenViewRecords` keeps its `trackOpenViewRead` wrapper.
- **Size:** S, about 60 lines. **After:** R7b. **Evidence:** V1#7

#### R16. One format for the my-account reply

- **Do:** Export the shared schemas from `lib/auth-api.ts` and build `profileSchema` from them.
- **Keep:** Profile-only fields stay in `profile-api.ts`. Decide .strict() once: today a new server field breaks Settings and Profile but not sign-in.
- **Size:** S, about 25 lines. **Evidence:** V6#4

#### R17a. Boards error texts have one table

- **Do:** New `boards/adapters/board-errors.ts` with a Map of common codes, the recurring-event refusals and `safeBoardError(...)`. Export the No stages sentence from `boards/domain/card-menu.ts:107`.
- **Keep:** The `board_archived` words differ per adapter; keep the overrides (D9).
- **Size:** M, about 126 lines. **After:** D9. **Evidence:** V1#9, V6#8

#### R17b. Boards link and time formats have one home

- **Do:** New `boards/adapters/board-common-schemas.ts`: uuid, revision, `utcTimestamp`, `linkUrl`, links.
- **Keep:** The link rules are a security control: copy them exactly.
- **Size:** S, about 45 lines. **Evidence:** V1#23

#### R21. Notification row: bell and inbox share one part

- **Do:** Export NotificationTime and NotificationBody from `platform/components/notification-items.tsx`; delete the unused non-compact branch.
- **Keep:** Keep `text-sm/6` from PR #239 (2066075c). The inbox keeps its own list and focus code. Bell and inbox differ on purpose in the points that the evidence lists.
- **Users see:** The bell line Checking title grows from 20px to 24px.
- **Size:** S-M, about 95 lines. **Evidence:** V3#9

#### R22a. Boards: remove the two unused hooks

- **Do:** Delete `useServerBoardActivity` and `useServerBoardPosts` with their unused helpers.
- **Keep:** `server-backed-board-posts.tsx` still imports five names from `use-server-board-posts.ts`. Three isolated specs import parts of both files, so this removes tests: needs D6.
- **Size:** S, about 250 lines. **After:** D6. **Evidence:** V1#12

#### R22b. Boards: live hooks use TanStack Query; calendars share their data

- **Do:** Move `useServerBoardEvents`, `useServerBoardPostAuthorLabels` and `useServerBoardsResource` to TanStack Query. Then extract `useCalendarSourceRecords` and the status and reference helpers.
- **Keep:** Keep last-good data after a failure, request order and focus return. Do not merge the two calendar screens.
- **Size:** L, about 180 lines. **After:** R7a, R22a. **Evidence:** V1#12, V1#19

### Part 4: operations and installer (not approved)

#### R19a. Tests compare installer rules across languages

- **Do:** Keep the copies. Add parity tests in `packaging/engine/tests` (`test_answers.py`, `test_contract.py`) that read the PowerShell and shell patterns.
- **Keep:** `Mdns.ps1:28`, `joblog.py:16` and `restore_installation.py:44` differ on purpose.
- **Users see:** None for valid input.
- **Size:** S. **Evidence:** V3#2

#### R19b. Tests compare the job list and the container flags

- **Do:** Remove export-trust from `Exec.ps1:15` and Exec.Tests.ps1:117. Add a test that compares the jobs with `cli.py`, and one that compares the bridge flags of `host.py` and `engine/backups.py`.
- **Keep:** `host.py`, `packaging/engine` and `packaging/backup` stay standalone. The missing Host header in `compose.py` is not a bug.
- **Size:** S. **Evidence:** V3#5, V3#18

#### R20. One reader for sign-in accounts

- **Do:** Add ResetAuth.iter_accounts() in `operations/reset/auth.py` for its 3 users.
- **Keep:** Stop on duplicate IDs and on an empty email, as the reset does today.
- **Size:** S, about 35 lines. **Evidence:** V3#6

#### R23. Storage names, limits and listing have one home

- **Do:** Export the bucket names; import `MAX_BYTES` and `LOGO_BYTES`; one iterative listing with both the seen-names check and the folder cap in `operations/storage/listing.py`.
- **Keep:** SupabaseStorage in app/ stays separate from the reset client.
- **Size:** M, about 60 lines. **After:** R20. **Evidence:** V3#8

#### O1. Windows data-folder rules have one home

- **Do:** Initialize-DataFolder calls Test-DataFolderChoice; move the patterns to `Common.ps1`; reuse one Test-StateFolder result.
- **Keep:** `Mdns.ps1:28` and `Checks.ps1:265` differ on purpose.
- **Size:** S, about 30 lines. **Evidence:** V3#19, bug V3B8

#### O2. Reset lists its tables once

- **Do:** Build the lock statement from `(alembic_version, *APPLICATION_TABLES)`.
- **Keep:** Never build it from `DELETE_ORDER`: preserved tables must stay locked.
- **Size:** S, about 110 lines. **Evidence:** V3#21

#### O3. Small helpers in packaging, release scripts and operations

- **Do:** Move `_folder`, `_json_tail` and `_unescape` to `packaging/engine/core.py`; share `_ActionsFormatter`; export `LOCAL_ENVIRONMENTS`; add drift tests for the constants that must stay copied.
- **Keep:** sys.path.insert stays in runnable scripts. Two scripts allow the test environment on purpose.
- **Size:** S, about 73 lines. **After:** D8. **Evidence:** V3#25, V3#26, V3#27

#### O4. CI steps as local composite actions

- **Do:** Move the repeated Python, Node, cosign and Inno Setup steps to .github/actions/.
- **Keep:** An exact uv version in release builds can be on purpose. Needs D7.
- **Size:** M, about 180 lines. **After:** D7. **Evidence:** V3#23

#### R32a. Sample packs share their builders

- **Do:** New `operations/sample/packs/builders.py` for `_field`, `_choice`, `_peso`, `_guest`, `build_automations` and the holidays.
- **Keep:** Differences pass as arguments. The holiday lists differ today (11 or 13 dates): ask which is right.
- **Size:** M, about 700 lines. **Evidence:** V3#11

#### R32b. Sample controls share the route call, UUID check and app rules

- **Do:** `call_route` and `require_uuid` in `phases/actions.py`; use scope.rank; export `SIMPLE_FIELD_KINDS`; reuse `_canonical_document`.
- **Keep:** Controls check the product from outside. Do not copy a product bug into the check.
- **Size:** S-M, about 330 lines. **After:** R32a. **Evidence:** V3#12, V3#20

### Part 5: medium risk (not approved)

#### R24. End-of-list block takes the list itself

- **Do:** Let InfiniteListEnd accept list, with optional overrides.
- **Keep:** `rule-runs-panel.tsx:446` and `record-links-panel.tsx:1096` pass their own values.
- **Size:** M, about 450 lines. **After:** R6. **Evidence:** V1#8

#### R25a. One loop that reads all pages

- **Do:** New `collectAllPages(read, { pageSize, maxPages, onOverflow })` in `lib/list-pagination.ts` for 14 loops.
- **Keep:** Each caller keeps its policy: throw or stop.
- **Size:** S-M, about 115 lines. **Evidence:** V1#13

#### R25b. One check for a list page

- **Do:** Export `checkedWirePaginationSchema` and `isValidListPage`.
- **Keep:** `board-files-api.ts` and `board-record-links-api.ts` have no total on purpose.
- **Users see:** None for valid replies.
- **Size:** M, about 130 lines. **After:** R25a. **Evidence:** V1#15, V3#15, bug V3B7

#### R26. One screen-size hook

- **Do:** New `useMediaQuery(query, serverMatch)` in `lib/use-media-query.ts` for 26 files or more.
- **Keep:** The first-render value differs on purpose. Check the hydration of each caller.
- **Users see:** Comms no longer flashes the phone layout on desktop.
- **Size:** S-M, about 220 lines. **Evidence:** V1#10, bug V6B3

#### R27. Dates follow the workspace region

- **Do:** Let the formatters in `lib/date-time-display.ts` accept no region; export `createWorkspaceDateTimeFormat`. Then fix the Comms tools, Sandbox History and the Number widget.
- **Keep:** Keep Unavailable in `people.ts` and the short month in `message-timeline.tsx` (D13).
- **Users see:** The three bug fixes show dates and numbers in the workspace format.
- **Size:** S-M, about 110 lines. **Evidence:** V1#5, bug V1B1, bug V1B2, bug V1B9

#### R28. Password failure, sign-out and recheck helpers

- **Do:** `best_effort_sign_out` in `provider_sessions.py`; one failure recorder with commit as an argument; `verify_actor_password` in `sandbox/lifecycle/password.py`.
- **Keep:** `provider_login.py` must not commit there. Each route keeps its scope and its error words. Read SECURITY.md first.
- **Size:** S, about 90 lines. **Evidence:** V5#4, V5#5, V5#10

#### R29. One search for the scrolling parent

- **Do:** Export `findScrollParent` from `components/ui/use-infinite-list.ts` or `infinite-list.tsx` for 12 copies.
- **Keep:** `board-card-checklist.tsx:307` looks for a tab panel on purpose.
- **Size:** S, about 70 lines. **After:** R24. **Evidence:** V1#14

#### R30a. Filter bar overflow, reference chip and date text

- **Do:** Export `partitionPinnedFilterKeys`, ReferenceFilterChip and `dateRangeSummary` from `shared/components/filter-bar.tsx`.
- **Keep:** Through and To stay different.
- **Users see:** An open pinned filter no longer shows twice on narrow screens.
- **Size:** M, about 130 lines. **Evidence:** V3#13, bug V3B6

#### R30b. Copy buttons share one safe helper

- **Do:** Move `useCopyText` to `lib/use-copy-text.ts`; add `copyTextWithFeedback` in `lib/feedback.ts`; use them in 8 toast copies and the unguarded calls.
- **Keep:** `live-usage.tsx` tracks which row was copied. Two OpenView places show an inline notice.
- **Users see:** A clear message when the browser blocks copying.
- **Size:** S, about 75 lines. **Evidence:** V3#14, V6#3, bug V3B5, bug V6B2

#### R30c. Shared table shell

- **Do:** VirtualizedDataTable for three tables; TableSpacerRow for the others.
- **Keep:** Audit and Jobs keep their extra rows and focus code.
- **Size:** M, about 80 lines. **Evidence:** V3#16

#### R31. One helper for do-not-cache headers

- **Do:** New `common/dependencies/headers.py`: `private_no_store` and `no_store`.
- **Keep:** Each route keeps its exact value: router tests check it.
- **Size:** S, about 85 lines. **Evidence:** V2#4

### Part 6: bugs and rules without a row (not approved)

#### X1. Calculated fields work in record filters and search

- **Do:** Use `effective_type()` at the 5 record-query sites and one `select_options_for(db, field)`.
- **Keep:** Stored fields behave as today.
- **Users see:** Filters, search and blank checks work on calculated fields.
- **Size:** S-M. **Evidence:** V2#2, bug V2B1, bug V2B2, bug V2B3

#### X2. Calculated fields work in sheets

- **Do:** Same rule at the 4 sheet sites.
- **Users see:** Calculated lookups compute, show and export in sheets.
- **Size:** S-M. **After:** X1. **Evidence:** V2#2, bug V2B4

#### X3. Calculated fields work in chart filters

- **Do:** Use `openViewEffectiveFieldType(field)` in `chart-query.ts`, `chart-filter-controls.tsx` and `dashboard-chart-builder.tsx`; reuse `selectOptions` from `record-form.ts`.
- **Keep:** First check that the server sends options for calculated select fields (not checked in the audit).
- **Users see:** Chart filters show the right operators and inputs.
- **Size:** S-M, about 35 lines. **After:** X1. **Evidence:** V1#20, bug V1B5

#### X4. Invited people who are active elsewhere can join a group

- **Do:** Fix `_pending_users` in `access/policy/service.py:187-204`.
- **Keep:** Only people with a pending membership in this organization.
- **Users see:** The 409 error goes away.
- **Size:** S. **Evidence:** bug V5B1

#### X5. Report links show a retry after a server error

- **Do:** `module-reports.tsx:163-179` and `report-copy-panel.tsx:457-473`: tell a missing report from a failed read; use ReadError.
- **Keep:** A missing report still says it is not available.
- **Users see:** A Try again button and the error reference.
- **Size:** S. **Evidence:** bug V1B4

#### X6. Select boxes: no phone zoom, clear error look

- **Do:** `native-select.tsx:26` uses text-base md:text-sm; `select.tsx:10` gets the aria-invalid look.
- **Keep:** Control height stays 44px and 32px.
- **Users see:** No page zoom on iPhone; a red border on invalid boxes in two themes.
- **Size:** S. **Evidence:** bug V3B1, bug V3B2

#### X7. Password length counts the same on screen and server

- **Do:** One `hasValidPasswordLength` in `lib/password-change.ts`; `useErrorText` on two pages. A temporary password also has a 72-byte limit.
- **Keep:** Password error words stay (owner decision). SignedOutPanel stays (SO-O2, SO-O3).
- **Users see:** The form refuses at once what the server would refuse.
- **Size:** S, about 25 lines. **Evidence:** V3#4, bug V3B3

#### X8. Both invitation routes give the same errors

- **Do:** One `create_invitation_response(...)` for both routes.
- **Keep:** Conflict stays 409.
- **Users see:** 503 when email is not set up and 502 when sending fails, instead of 409.
- **Size:** S, about 20 lines. **Evidence:** V2#11, bug V2B8

#### X9. Quiet hours use one rule

- **Do:** `history_replay.py` calls `stored_values()`. One `minutesSinceMidnight` in `lib/date-time-display.ts`.
- **Keep:** Each key is still read with the same tolerance.
- **Users see:** A half-set quiet period is dropped in history too.
- **Size:** S, about 27 lines. **Evidence:** V2#12, V1#30, bug V2B9, bug V1B10

#### X10. Sandbox and live fields use the same checks

- **Do:** Export `valid_url` from `sandbox/fields/validation.py` and use it in designs.
- **Keep:** Needs D3 for text of only spaces.
- **Users see:** The Sandbox refuses bad links before publish.
- **Size:** S-M, about 35 lines. **After:** D3. **Evidence:** V2#10, bug V2B5, bug V2B6

#### X11. Notifications of expired posts

- **Do:** Use `published_expiry` in the notification query, if D4 says so.
- **Keep:** Suspected only: no test says what is right.
- **Users see:** Authors and managers keep these notifications.
- **Size:** S, about 5 lines. **After:** D4. **Evidence:** V2#31, bug V2B11

#### X12. Comms thread title is the same everywhere

- **Do:** New `threadTitle(thread, messages)` in `comms/domain/view-model.ts`.
- **Keep:** Needs D11 for the order of name and first message.
- **Users see:** The header list shows the same title as the sidebar.
- **Size:** S, about 10 lines. **After:** D11. **Evidence:** V6#10, bug V6B5

#### X13. Failed reads use the shared error block

- **Do:** ReadError at 6 sites; Alert with reference in 4 more places and `board-event-lifecycle-dialogs.tsx:161-168`.
- **Keep:** 5 sites are exempt by the Leave as is table.
- **Users see:** A bordered error block with a reference at these places.
- **Size:** S, about 60 lines. **After:** R17a. **Evidence:** V6#1, V3#28, bug V6B1

#### X14. Dialogs: discard question and close button

- **Do:** The Sandbox discard dialog uses ConfirmDialog; share the two copies in `server-backed-boards.tsx`; extend `useDiscardGuard` for 5 overlays; DialogCloseButton at 7 sites.
- **Keep:** Two OpenView navigation dialogs and the in-row close buttons stay. Needs D9 and D10 for words and look.
- **Users see:** Button words in Boards; look of 7 close buttons.
- **Size:** M, about 135 lines. **After:** D9, D10. **Evidence:** V1#22, V6#5, V3#29, bug V1B6

#### X15. Sandbox date checks and limits have one home

- **Do:** Export `validDate` and `validDateTime` from `sandbox/domain/date-values.ts`; derive `SANDBOX_LIMITS` from `SANDBOX_DOCUMENT_LIMITS`.
- **Keep:** The 2 MiB value has no user today.
- **Users see:** An impossible date is refused at once.
- **Size:** S, about 39 lines. **Evidence:** V6#6, V6#11, bug V6B6

### Part 7: small and low risk (not approved)

#### M1. Same-rule constants

- **Do:** Import each value from its owner; add `MAX_CONTENT_LINKS` and `INSTALLATION_ID_PATTERN`.
- **Keep:** Logo and avatar limits stay separate. A constraint text in a model must not change, or Alembic needs a migration.
- **Size:** M, about 48 lines. **After:** D8. **Evidence:** V2#13, V5#8, V5#9

#### M2. List queries use the shared list helper

- **Do:** TimeList extends StandardListRequest; four lists use the capped count.
- **Keep:** Exact record counts stay (older owner decision K61). Needs D5.
- **Users see:** Four lists stop counting at 10,000.
- **Size:** M, about 65 lines. **After:** D5. **Evidence:** V2#14

#### M3. Record events have one builder

- **Do:** `build_record_event`, the depth and budget constants, `finish_record_event` and `lock_module_fields`.
- **Keep:** The event path and the timed path stay separate.
- **Size:** S, about 70 lines. **Evidence:** V2#15, V5#7

#### M4. Database helpers: LIKE text, snapshot, advisory lock

- **Do:** Export `escape_like`; add `repeatable_read_session` and `advisory_xact_lock` in `core/database/organization_scope.py`.
- **Keep:** The error for a missing person differs per caller.
- **Size:** S, about 55 lines. **After:** D8. **Evidence:** V2#17, V2#18, V2#23

#### M5. Board attachments use the shared download

- **Do:** Reuse `read_content` and `record_download` with a source argument.
- **Keep:** `visible_file` and `expire_all` before the recheck stay. Read SECURITY.md first.
- **Size:** S, about 25 lines. **Evidence:** V2#19

#### M6. Calculated engine helpers

- **Do:** One transaction cache, one cached loader, one formula loop, one decimal helper, `path_refs` and `uses_function`.
- **Keep:** `clock.py` supports test doubles.
- **Users see:** A value that is not a finite number gives an empty result.
- **Size:** M, about 179 lines. **After:** X1. **Evidence:** V2#21, V2#25, V2#26, V2#27, V2#36

#### M7. Record helpers

- **Do:** `close_and_compact`, `after_record_write`, `parse_range_bound`, UUID helpers, `format_group_key` and `select_option_label`.
- **Keep:** The importer normalizes UUIDs on purpose. Batch and import run inside savepoints.
- **Size:** S, about 102 lines. **After:** D8. **Evidence:** V2#22, V2#29, V2#37, V2#38, V2#39, V2#46

#### M8. Export helpers

- **Do:** BoundedCsvWriter and `slug_component`.
- **Keep:** The fallback names differ.
- **Size:** S, about 30 lines. **Evidence:** V2#28, V2#45

#### M9. Sheet helpers

- **Do:** `check_graph` gets nouns; one `require_owner`.
- **Keep:** The words columns and computed columns stay.
- **Size:** S, about 35 lines. **Evidence:** V2#24, V2#47

#### M10. Boards server helpers

- **Do:** `apply_event_definition_update`, `require_any_tab` and `validate_date_window`.
- **Keep:** Error codes stay.
- **Size:** M, about 53 lines. **Evidence:** V2#30, V2#43

#### M11. Comms server helpers

- **Do:** `load_readable_records`, `validate_trimmed_text`, shared mute and scope schemas, `lock_actor_membership` and `conversation_scope`.
- **Keep:** MuteOff keeps its default in replies. Check the differences between Boards and Comms first.
- **Size:** S, about 86 lines. **After:** D8. **Evidence:** V2#32, V2#33, V2#35, V2#42, V2#48

#### M12. Access server helpers

- **Do:** `_authenticate`, `_with_session`, `avatar_url`, local helpers, `smtp_configured`, `session_fernet`, `require_current_membership` and `membership_view`.
- **Keep:** Do not import access code into `core/readiness.py`. Read SECURITY.md first.
- **Size:** S, about 97 lines. **After:** R13b. **Evidence:** V2#34, V2#40, V2#41, V2#50, V5#12, V5#14, V5#15, V5#16

#### M13. Manage and shared text helpers

- **Do:** `trim_text` and an IdempotencyKey type.
- **Keep:** `manage/workspace/schemas.py` turns empty into none.
- **Size:** S, about 14 lines. **Evidence:** V2#44, V2#49

#### M14. Digest, automation message, local time and derived targets

- **Do:** `canonical_json_sha256`, `http_error_message`, `wall_instant` and `DERIVED_TARGETS`.
- **Keep:** Never change the bytes of a stored digest. `locks.py` leaves out Group on purpose (SD19).
- **Size:** S, about 45 lines. **After:** D8. **Evidence:** V5#6, V5#11, V5#13, V5#17

#### F1. OpenView filter words and field-type sets

- **Do:** Share `EMPTY_OPERATORS`, one operator label helper, the type sets, `calculatedInRepair` and the sentence parts.
- **Keep:** The allowed-operator tables differ on purpose. Charts and Reports keep their words (D12).
- **Size:** S, about 220 lines. **After:** X3. **Evidence:** V1#11, V1#17, V1#25, V1#26

#### F2. One expression parser core

- **Do:** New `openview/domain/expression-core.ts` with the noun and functions as arguments.
- **Keep:** Sheets allow local separators. The limits match the server.
- **Size:** M, about 140 lines. **Evidence:** V1#18

#### F3. Dashboard snapshot timing

- **Do:** One `useSnapshotCadenceLifecycle`; stop joining keys with a pipe character.
- **Keep:** The pause and refusal rules (D23) stay.
- **Size:** S, about 25 lines. **Evidence:** V1#24

#### F4. File size, notices and time zones

- **Do:** Comms uses `formatFileSize`, `lib/feedback.ts` and one `canonicalIanaTimezone`.
- **Keep:** Manage sizes use units of 1,000 on purpose.
- **Users see:** Comms sizes read 42 bytes and 1 KB (D12).
- **Size:** S, about 46 lines. **After:** D12. **Evidence:** V1#27, V1#31, V1#32

#### F5. Query strings use one helper

- **Do:** `queryString()` at 51 sites; `replaceUrlParams` in `lib/query-string.ts`.
- **Keep:** Some adapters keep an empty search or return the object. `replaceState` needs a null state for Next.js.
- **Size:** M, about 105 lines. **Evidence:** V1#16, V3#31

#### F6. Error text state uses useErrorText

- **Do:** 22 sites in 16 files.
- **Keep:** Sites that get a ready message and reference stay.
- **Size:** S, about 30 lines. **Evidence:** V1#21

#### F7. Boards check boxes use the shared parts

- **Do:** 10 inputs use Checkbox or RadioGroup.
- **Keep:** Two color swatches stay.
- **Users see:** Same look and focus ring everywhere in Boards.
- **Size:** S-M, about 50 lines. **After:** D10. **Evidence:** V1#29

#### F8. Small screen helpers

- **Do:** `isUuid`, `isRecord`, WEEKDAYS, count text, access level names, the unavailable sentence and `boxesOverlap`.
- **Keep:** Three UUID checks are stricter on purpose.
- **Users see:** Counts of 1,000 or more get a comma in some places.
- **Size:** S, about 155 lines. **After:** D8. **Evidence:** V1#33, V3#22, V6#7, V6#9, V6#13

#### F9. Status dots, card header and skeleton parts

- **Do:** A neutral tone and PersonStatusWord; rename ManageCardHeader; `fileTileClassName` and SkeletonTextarea.
- **Keep:** `files.tsx:1258` has a 24px inset. Broad skeleton work is deferred.
- **Size:** S, about 60 lines. **After:** D8. **Evidence:** V3#17, V3#30, V6#12

#### F10. Delete nine unused exports

- **Do:** Delete only the nine names in the evidence, after a new search.
- **Keep:** 26 exports that tests use stay.
- **Size:** S, about 140 lines. **Evidence:** V6#14

#### F11. One select box and no old wrapper file

- **Do:** Pick one select component (D2), then remove `shared/components/ui.tsx`.
- **Keep:** Action adds tooltips by itself. Toggle is 44px on desktop today.
- **Users see:** Depends on D2.
- **Size:** L, about 130 lines. **After:** D2, X6. **Evidence:** V3#3, V1#35, V3#24

#### F12. Focus after Load more in Access and Manage tables

- **Do:** Check if `useInfiniteList` can own the focus of a row that the table has not drawn yet; if yes, remove the `pendingFocusId` copies in 10 virtualized files.
- **Keep:** The tables draw only visible rows, so `onFocusItem` alone can find no row. `audit.tsx` has `SYSTEM_FOCUS_ID`; `security-events-view.tsx` waits for a closed detail. If the hook needs a mode switch, drop this item.
- **Size:** M. **After:** R6. **Evidence:** the audit list of row R6

### Part 8: test cleanup (not approved)

#### K1. Tests that can hide a lost claim or a closed socket

- **Do:** Use `fakeRealtimeSockets`; share `drain_claims`, which checks the result.
- **Keep:** Assertions stay.
- **Size:** S, about 105 lines. **Evidence:** V4#7, V4#8

#### K2. License and password fakes

- **Do:** `install_edition` in `licensing/support.py`; extend `patch_password_boundary`.
- **Keep:** `test_concurrency_integration.py` keeps its own classes.
- **Size:** S-M, about 105 lines. **Evidence:** V4#9, V4#11

#### K3. List pages and catalog fakes

- **Do:** First the 9 files with local wrappers; the rest only when other work touches them.
- **Keep:** 75 and 35 files are too many for one PR.
- **Size:** M, about 330 lines. **After:** R2c. **Evidence:** V4#10, V4#12

#### K4. Small screen-test helpers

- **Do:** One barrier helper, `installFetch` in 4 Boards specs, `openViewField`, `systemStatusBody`, `installCommsWorld` and `openAdvanced`.
- **Keep:** api-fetch-session and auth-api specs stay local.
- **Size:** S, about 270 lines. **Evidence:** V4#13, V4#14, V4#15, V4#16, V4#18

#### K5. Small server-test helpers

- **Do:** `git_support.py`, `compose_support.py`, `calculated/support.py` and helpers.ok.
- **Keep:** `backend/tests` and `tests/tooling` stay separate.
- **Size:** S, about 64 lines. **Evidence:** V4#17, V4#19, V4#20, V4#21

#### K6. Route tests start a lighter app

- **Do:** `route_app()` in 14 files, `rbac/support.py` first.
- **Keep:** Tests that need the full start-up stay.
- **Size:** S. **Evidence:** V4#22

## Bugs

Only the bugs of the R4, R6 and R7 cards are in Part 1. Each other bug stays open until the owner approves its card.

| Bug | What is wrong | Card |
|---|---|---|
| V1B1 | Comms Tools timestamps ignore workspace timezone and personal date/time preferences | R27 |
| V1B2 | Sandbox History timestamps ignore workspace timezone and personal date/time preferences | R27 |
| V1B3 | Board Calendar shows access-denial message on `408`/`429` while keeping old events on screen (plus `loadNextPage` missing `signal` and `reference`) | R7a |
| V1B4 | Deep-linked Reports and Report copies turn `500`/network failures into "not available" with no retry or error reference | X5 |
| V1B5 | Chart filters and field-switcher break calculated fields by using `field.type` instead of `openViewEffectiveFieldType(field)` | X3 |
| V1B6 | Sandbox "Discard draft changes?" modal is a `<Dialog>` instead of an `AlertDialog` (`role="alertdialog"`) | X14 |
| V1B7 | OpenView local `endFocusRef` workarounds steal focus if the user moves away while `Load more` is in flight | R6 |
| V1B8 | Platform Library Files sends one redundant read on mount when SSE is already connected | R4 |
| V1B9 | Dashboard Number widget formats numbers with browser locale instead of workspace locale | R27 |
| V1B10 | Comms quiet-hours helper `minuteIn` can return `NaN` on missing `Intl` parts | X9 |
| V2B1 | Filtering a lookup-select calculated field fails with 409 `view_invalid` (and `contains` breaks on option UUIDs) | X1 |
| V2B2 | Searching a lookup-select calculated field matches raw option UUIDs instead of labels | X1 |
| V2B3 | `blank` / `not_blank` filters treat empty or whitespace-only calculated text values as non-blank | X1 |
| V2B4 | Worksheets mishandle calculated lookup source fields in structure save, projection, and export | X2 |
| V2B5 | Sandbox design URL validation accepts malformed URLs that live field validation rejects | X10 |
| V2B6 | Required text fields accept whitespace-only strings live but reject them in Sandbox designs | X10 |
| V2B7 | Comms DM conversation search/sort ignores `username` when peer has no `display_name` | R14 |
| V2B8 | `POST /api/auth/invitations` returns 409 instead of 503/502 on email-provider failures | X8 |
| V2B9 | Comms settings history replay/restore keeps half-configured quiet hours | X9 |
| V2B11 | `POST_PUBLISH` notifications vanish for authors and Board managers after post expiry even though the post remains readable | X11 |
| V3B1 | iOS Safari focus zoom on `<NativeSelect>` | X6 |
| V3B2 | Missing `aria-invalid` border/ring on `<Select>` outside Slate `.slim-ui` | X6 |
| V3B3 | Password length counted in UTF-16 code units vs server Unicode code points, plus 72-byte temporary password mismatch | X7 |
| V3B4 | Wrong error copy for delegated group managers when license is read-only | R7c |
| V3B5 | Uncaught `TypeError` copying backup snapshot ID when Clipboard API is unavailable | R30b |
| V3B6 | Open pinned filter stays listed in narrow-screen "Add filter" overflow menu | R30a |
| V3B7 | Weak pagination upper-bound check in workspace-logo adapter | R25b |
| V3B8 | Redundant state-tree ACL walk in Windows Save report | O1 |
| V5B1 | Adding an already-active multi-organization user with a pending org invitation to a group fails with 409 | X4 |
| V6B1 | Kanban card read failure drops its D1.4 `ErrorReference` and omits destructive `Alert` | X13 |
| V6B2 | Uncaught `TypeError` on "Copy link" in 7 Boards surfaces when `navigator.clipboard` is unavailable | R30b |
| V6B3 | First-paint mobile layout flash on desktop in Comms panel layout and Comms Settings dialog | R26 |
| V6B4 | OpenView record purge confirmation inputs stay 44px on `xl` desktop (`min-h-11` raw `<input>`) instead of 32px `--control-height` | R9b |
| V6B5 | Comms thread titles use opposite precedence in the header popover vs sidebar/Threads view (and can render blank) | X12 |
| V6B6 | Sandbox `Date/Time` validation accepts rolled-over calendar dates (`2026-02-31T10:00`) when no range is set, disagreeing with `document-parser.ts` | X15 |
| V6B7 | Help panel's `AdministratorContacts` starts a redundant read/invalidation on mount when SSE is already connected | R4 |

## Open decisions

None of these blocks a card of Part 1 in this file. The default applies if the owner says so.

| ID | Question | Default | Blocks |
|---|---|---|---|
| D2 | Which select box stays: `Select` or `NativeSelect`? | Decide with a screen comparison | F11 |
| D3 | Is a required text of only spaces valid? | No | X10 |
| D4 | Do authors keep notifications of expired posts? | Yes | X11 |
| D5 | May four lists stop their count at 10,000? | Yes, like the other lists | M2 |
| D6 | May the tests of two unused Boards hooks go with the hooks? | Yes, after a new search | R22a |
| D7 | May a PR change the CI workflow files? | No | O4 |
| D8 | May one PR hold several tiny helpers of one area, with one commit each? | Yes | O3, M1, M4, M7, M11, M14, F8, F9 |
| D9 | Boards words: one text for an archived board, and "Cancel" or "Keep editing" | Keep the current words | R17a, X14 |
| D10 | One look for close buttons and check boxes? | Yes, the shared look | X14, F7 |
| D11 | Comms thread title: name first, or first message first? | The order of the sidebar | X12 |
| D12 | May Comms file sizes use the words of the shared helper? Do charts and reports keep their operator words? | Yes to both | F4, F1 |
| D13 | Does the short month in `message-timeline.tsx` stay? | Yes | R27 |
| D14 | The sample holiday lists have 11 or 13 dates. Which one is right? | Ask the owner | R32a |

## Not doing, and not covered

- **Not doing:** moving helpers out of 140 test files. It hides no defect, and the diff is too large. Move a helper only when other work changes that file.
- **Deferred before this audit:** loading skeletons, the repeated "pending, try, catch" blocks, and the split of `server-backed-views-workspace.tsx`.

The audit did not open these parts in full, so more copies can exist there:

| Area | Not opened |
|---|---|
| Screens | Most of `designer.tsx`, `board-calendar-chips.tsx`, `board-calendar-month.tsx`, `board-card-fields.tsx`, and some files in `openview/domain/` |
| Server | Some files in `sandbox/` and `manage/` were only searched |
| Tests | All were searched. Most were not opened |
| Operations | Most sample control files, `sample/population`, `sample/verification`, `infra/windows/boot-test`, `wizard/*.iss`, several `.Tests.ps1` files, and `packaging/backup/tests` |

## Main risk

Many merges change working code, and users see almost nothing. Part 1 therefore holds only rules that already drifted, and tests that can hide a defect. After R7c, the owner decides again with real numbers.

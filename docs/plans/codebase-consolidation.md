# Codebase consolidation

> **Status: in progress (2026-12-27). Part 1, Part 2, Part 3 and Part 6 are done.** The other parts record every other finding, so that none is lost. Do not start them without a new go-ahead from the owner.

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

Five cards of Part 1, two bugs, and decision D1 are not here. Rule SEC-R1 keeps their details out of a public repository. The owner has them with the full evidence for each card. An evidence number such as `V2#5` points to that evidence. This file is the state log for all other cards, except the cards of Parts 2, 3, 4, 5, 7 and 8. Those plans hold their own state.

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
| 8 | R4 Live updates of lists | Merged: #253 |
| 9 | R5 Refresh helper | Merged: #254 |
| 10 | R6 Focus after Load more | Merged: #255 |
| 11 | R7a Access-lost check | Merged: #256 |
| 12 | R7b Sign-in-refused check | Merged: #257 |
| 13 | R7c Group errors and stale revision | Merged: #258 |
| 14 | X1 Calculated fields in filters and search | Merged: #259 |
| 15 | X2 Calculated fields in sheets | Merged: #260 |
| 16 | X3 Calculated fields in chart filters | Merged: #261 |
| 17 | X4 Pending people in a group | Merged: #262 |
| 18 | X5 Report links after a server error | Merged: #263 |
| 19 | X6 Select boxes | Merged: #264 |
| 20 | X7 Password length | Merged: #265 |
| 21 | X8 Invitation errors | Merged: #274. The owner approved that a test in `test_mfa_observations_integration.py` now expects 502 in place of 409 |
| 22 | X9 Quiet hours | Dropped: a test shows that a restore already refuses a half-set quiet period (422) and that history shows it as it was; `minuteIn` cannot return `NaN` in a browser |
| 23 | X10 Sandbox and live field checks | Merged: #266 |
| 24 | X11 Notifications of expired posts | Merged: #267 |
| 25 | X12 Comms thread title | Merged: #268 |
| 26 | R17a Boards error texts (X13 needs it) | Merged: #269 |
| 27 | X13 Failed reads | Merged: #270 |
| 28 | X14 Dialogs | Merged: #271, #275. The owner approved that tests in `sandbox-sweep.spec.ts` and `sandbox-relationship-mappings.spec.ts` now expect the shared dialog |
| 29 | X15 Sandbox dates and limits | Merged: #272 |
| | **Stop.** The owner checks the result and decides on the other parts | |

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

## Part 1 (done)

The state table lists the PR of each card. Full text of the cards: `git show 2944357a:docs/plans/codebase-consolidation.md`.

Two results differ from the plan. V6B7 was dropped, because Help already sent one request. Card F12 still has the `pendingFocusId` pattern of the Access and Manage tables.

## Parts 2 to 8

**Only Part 2, Part 3, Part 6 and card R17a are approved. Do not start the others.**

### Part 2: server, high risk (done)

[codebase-consolidation-part-2](codebase-consolidation-part-2.md) holds cards R8a, R8b, R9a, R9b, R10a to R10d, R11, R12, R13a, R13b, R14 and R18, with their criteria, order and state.

### Part 3: screens, high risk (done)

[codebase-consolidation-part-3](codebase-consolidation-part-3.md) holds cards R15a, R15b, R16, R17b, R21, R22a and R22b, with their criteria, order and state. Card R17a is done: #269.

### Parts 4, 5, 7 and 8: common contract

Each part has its own plan. The owner approves each part. The proposed order is 5, 8, 7, 4: the visible fixes come first, the test helpers come before the automation code that they protect, and the installer is last.

| Part | Plan | Pull requests | State |
|---|---|---|---|
| 5 | [Rules that many screens and routes repeat](codebase-consolidation-part-5.md) | 11 | not approved |
| 8 | [Test helpers](codebase-consolidation-part-8.md) | 6 | not approved |
| 7 | [Small helpers](codebase-consolidation-part-7.md) | 14 | not approved |
| 4 | [Operations, installer and sample data](codebase-consolidation-part-4.md) | 8 | not approved |

The counts in these plans come from a read of the code at `3d016fd4c`. Card text before that check: `git show 3d016fd4c:docs/plans/codebase-consolidation.md`.

**Criteria for every card of these parts:**

| ID | Criterion | Proof |
|---|---|---|
| C-1 | One concern in each PR, one commit for each card | The commit list |
| C-2 | No existing assertion changes, except where a decision names it | `python3 scripts/assertion_guard.py --base <base-ref>` |
| C-3 | The copies are gone | The count command of the card gives the "after" number. If not, the PR names each copy that stays, and why |
| C-4 | A shared part has its own test | For a refactor, the test passes on the old code and on the new code. For a fix, it fails first |
| C-5 | The static checks and the focused tests pass | The commands in `AGENTS.md`, for the side that changed. Never both sides at the same time |
| C-6 | A changed screen works | A person or an agent opens it at 1440x900 and 390x844 on the development stack, with a testing account |
| C-7 | A protected control is as strict as before | One review of the diff against the Controls table of `SECURITY.md`, for the cards marked "Security review" |
| C-8 | The PR merges only when each CI check is green | The check list of the last commit |

**Two copies.** The test "consolidate or leave" asks for three copies, or two with a bug. Decision D19 lets a card join two copies with the same body, but only into a file that already owns the rule. A card never adds a new file for two copies.

**Work without the owner.** When one of these things happens, **park the card**: leave it unmerged, write the reason in the state column, and continue with the next card that does not depend on it.

1. An existing assertion fails or needs a change that no decision names.
2. Two copies give different results, and the card does not name the difference.
3. The shared part needs a switch for one caller. First leave that caller as it is. Park the card only if fewer than two callers remain.
4. The card needs a new API field, a database change, or a change to a CI workflow.
5. The same CI check fails twice for the same reason. Do not run it again until it passes by chance.

Stop all work, and wait for the owner, when a copy looks like a security weakness (tell the owner in private, SEC-R1), when a merged card broke `main`, or when three cards in a row are parked. No release, version bump or publish is part of this work. Report after each part.

### Part 6: bugs and rules without a row (approved)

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

- **Do:** The field settings and the design check use the live link rule (`lib/http-url.ts`). The document parsers stay wider: they also read saved designs, so a narrower rule there would lock a design that holds such a link.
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

- **Do:** ReadError at 6 sites: Kanban card, Board settings, the Comms first load (2), access grants, the Threads and Pinned messages popovers. Alert with reference in `board-event-lifecycle-dialogs.tsx:161-168` and 3 more places: file review, record source dialog, link search. The audit's list of sites was not at hand, so the rule in Leave as is chose them.
- **Keep:** 5 sites are exempt by the Leave as is table.
- **Users see:** A bordered error block with a reference at these places.
- **Size:** S, about 60 lines. **After:** R17a. **Evidence:** V6#1, V3#28, bug V6B1

#### X14. Dialogs: discard question and close button

- **Do:** The Sandbox discard dialog uses ConfirmDialog; share the two copies in `server-backed-boards.tsx`; use `useDiscardGuard` in 5 overlays (new board, post, event, report, automation editors); DialogCloseButton at 7 sites.
- **Keep:** Two OpenView navigation dialogs and the in-row close buttons stay. Board settings keeps its own discard: it also resets the draft. Needs D9 and D10 for words and look.
- **Users see:** Button words in Boards; look of 7 close buttons.
- **Size:** M, about 135 lines. **After:** D9, D10. **Evidence:** V1#22, V6#5, V3#29, bug V1B6

#### X15. Sandbox date checks and limits have one home

- **Do:** Export `validDate` and `validDateTime` from `sandbox/domain/date-values.ts`; derive `SANDBOX_LIMITS` from `SANDBOX_DOCUMENT_LIMITS`.
- **Keep:** The 2 MiB value has no user today.
- **Users see:** An impossible date is refused at once.
- **Size:** S, about 39 lines. **Evidence:** V6#6, V6#11, bug V6B6

## Bugs

The bugs of the R4, R6 and R7 cards were in Part 1. The state table shows which cards are done.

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
| V3B7 | Weak pagination upper-bound check in workspace-logo adapter | Already fixed |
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

The owner accepted the defaults of D3, D4, D9, D10, D11 and D13 on 2026-12-26. The other defaults apply if the owner says so.

| ID | Question | Default | Blocks |
|---|---|---|---|
| D2 | Which select box stays: `Select` or `NativeSelect`? | Decide with a screen comparison | F11 |
| D3 | Is a required text of only spaces valid? | No | X10 |
| D4 | Do authors keep notifications of expired posts? | Yes | X11 |
| D5 | May four lists stop their count at 10,000? | No longer needed: M2 is dropped | |
| D6 | May the tests of two unused Boards hooks go with the hooks? | Yes, after a new search | R22a |
| D7 | May a PR change the CI workflow files? | No, so O4 is dropped | O4 |
| D8 | May one PR hold several tiny helpers of one area, with one commit each? | Yes | Part 7, O3 |
| D9 | Boards words: one text for an archived board, and "Cancel" or "Keep editing" | Keep the current words | R17a, X14 |
| D10 | One look for close buttons and check boxes? | Yes, the shared look | X14, F7 |
| D11 | Comms thread title: name first, or first message first? | The order of the sidebar | X12 |
| D12 | May Comms file sizes use the words of the shared helper? Do charts and reports keep their operator words? | Yes to both | F4, F1 |
| D13 | Does the short month in `message-timeline.tsx` stay? | Yes | R27 |
| D14 | The sample packs have different holiday lists. Which one is right? | Each pack keeps its own list, so the sample data does not change | R32a |
| D19 | May a card join two copies with the same body and no bug? | Yes, but only into a file that already owns the rule. The cost is a few small changes that fix nothing today | Parts 4, 5, 7 and 8 |
| D20 | May the unknown job `export-trust` go from the Windows job list, with the one test line that expects it? | Yes | R19b |
| D21 | F10 had nine names, and the list is lost. May the names of the new search go? | Yes, after one more search | F10 |

## Not doing, and not covered

- **Not doing:** moving helpers out of 140 test files. It hides no defect, and the diff is too large. Move a helper only when other work changes that file.
- **Deferred before this audit:** loading skeletons, the repeated "pending, try, catch" blocks, and the split of `server-backed-views-workspace.tsx` (now in [openview-workspace-split](openview-workspace-split.md)).

The audit did not open these parts in full, so more copies can exist there:

| Area | Not opened |
|---|---|
| Screens | Most of `designer.tsx`, `board-calendar-chips.tsx`, `board-calendar-month.tsx`, `board-card-fields.tsx`, and some files in `openview/domain/` |
| Server | Some files in `sandbox/` and `manage/` were only searched |
| Tests | All were searched. Most were not opened |
| Operations | Most sample control files, `sample/population`, `sample/verification`, `infra/windows/boot-test`, `wizard/*.iss`, several `.Tests.ps1` files, and `packaging/backup/tests` |

## Main risk

Many merges change working code, and users see almost nothing. Part 1 therefore holds only rules that already drifted, and tests that can hide a defect. After R7c, the owner decides again with real numbers.

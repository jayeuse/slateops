# Codebase consolidation, Part 3: screen rules with several copies

> **Status: in progress (2026-12-27).** Seven cards in four groups. The owner approved all seven, with a report after each group.

This plan replaces the Part 3 cards of [codebase-consolidation](codebase-consolidation.md). The rules, the steps for one PR and the card IDs of that plan still apply. Card R17a is done (#269). Card text before this check: `git show 69cd92022:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** each screen rule in this part has one shared part, and every copy uses it. Code that no screen uses is gone.
- **Keep:** each request, address, message, error reference, refusal and focus move. The only change that a user can see is in "What changes".
- **Not doing:** server changes, new features, redesigns, one merged calendar screen, and a new way to load data in Boards (see D17).
- **Assumption:** the counts below come from a read of the code at `69cd92022`. No test ran for this plan.

### What changes

| Card | Change |
|---|---|
| R21 | In the bell, the line "Checking title…" is 24px high in place of 20px, as in the inbox |
| All others | Nothing |

### Criteria for every card

| ID | Criterion | Proof |
|---|---|---|
| P3-1 | The server is not touched | The PR has no file in `backend/` |
| P3-2 | No existing assertion changes | `python3 scripts/assertion_guard.py --base <base-ref>` passes. Only R22a adds rows to the test ledger |
| P3-3 | The copies are gone | The count command of the card gives the "after" number |
| P3-4 | A shared part has its own test | An isolated test passes. For a refactor, the tests of the old behavior pass before the change and after it |
| P3-5 | The static checks pass | `npm run check` in `frontend/` |
| P3-6 | The first load stays small | `comms-js-budget.spec.ts` passes in CI. Its limit does not change |
| P3-7 | The screens work | A person opens each changed screen at 1440x900 and 390x844 on the development stack |
| P3-8 | The PR is ready | Every CI check is green |

**Security review:** R15b, R16 and R17b touch protected controls. Read the reference section of `SECURITY.md` first, and review the diff once against its Controls table. If a difference between copies looks like a weakness, stop and tell the owner in private (SEC-R1).

### Stop and ask

1. An existing assertion fails, or it needs a change that the card does not name.
2. Two copies give different results, and the card does not name the difference.
3. The shared part needs a mode switch for one caller. Leave that caller as it is and report it.
4. A card needs a server change or a higher limit in the first-load test.

Ask when the problem appears, not at the end of the part.

## Order

One card is one PR. Report to the owner after each group, then continue. The riskiest card is last.

| Group | Card | Size | After | State |
|---|---|---|---|---|
| 1. OpenView | R15a One saved-filter format | M | | Merged: #290 |
| | R15b One check for export files | S | D18 | PR open: #291 |
| 2. Account and notifications | R16 One my-account format | S | | PR open: #292 |
| | R21 One notification row | S | | PR open: #293 |
| 3. Boards formats and unused code | R17b One link rule | S | | Not started |
| | R22a Remove unused code | M | D6 | Not started |
| 4. Boards calendars | R22b Shared calendar reads | S | D17, D18 | Not started |

## Decisions

The owner accepted the three defaults on 2026-12-27.

| ID | Question | Default | Blocks |
|---|---|---|---|
| D6 | May the tests of the two unused Boards hooks go with the hooks? | Yes, for the tests that check only unused code. Each one first needs a named test of the live screen that protects the same behavior. The other tests stay | R22a |
| D17 | How much of R22b? | Only the reads that both calendars repeat. The other choice also moves three live hooks to TanStack Query. That rewrites code that works, and tests that check its steps would have to go | R22b |
| D18 | R15b and R22b have only two copies each, with no difference. The test "consolidate or leave" asks for three copies, or two with a bug. Do them as an exception? | Yes. R15b is a safety check on a download, so a fix in one copy only would be a risk. R22b is small. The other choice is to drop both | R15b, R22b |

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| R15a | Parse the field type through `fieldSchema` | `getOpenViewDataSourceField` already does. Dropped |
| R15a | Export the shared schemas | About 15 files also hold a one-line `uuid` or `timestamp`. These are not a product rule. They stay |
| R15b | Then look at the other downloads | Reports, audit, support file, Comms, Files, Sandbox and import each check other headers, names or sizes. They stay |
| R16 | Decide `.strict()` once | A test in `profile.spec.ts` needs Profile to refuse an unknown field, so that private data never shows. Profile stays strict and sign-in stays open. No decision is needed |
| R17b | One home for all formats | The post editor holds a third copy of the link rule. It joins. One-line formats in other Boards files stay |
| R21 | Bell and inbox share one part | Only the inbox shows the scheduled time, and only the bell closes when a link opens. The shared part takes both as content, not as a mode |
| R22a | Delete both hooks with their helpers | The live author labels use some helpers. The post list has its own copy of the page loader, and the tests check the unused copy. The live screen takes the tested loader, so those tests stay and protect real code |
| R22b | Three hooks, then the calendars | Two concerns. D17 decides on the first |

## Cards

Paths start at `frontend/src/components/systems/` unless they start with `lib/`, `profile/` or `tests/`. `lib/` is `frontend/src/lib/`, `profile/` is `frontend/src/components/profile/`, and `tests/` is `frontend/tests/`. Run each count command in `frontend/`.

### Group 1. OpenView

#### R15a. One saved-filter format

The list of 13 field types is written five times. The format of a saved filter, sort and column is written three times.

- **Do:** Export the field type list, the field reference, the filter and the sort formats from `openview/adapters/views-schemas.ts`. Use them in `analytics-api.ts`, `reports-api.ts`, `dashboard-widget-config.ts` and `calculated-fields-api.ts`. Use one `validateMeasure` and one `inclusiveDays` in place of three copies each. `window-api.ts` takes the shared record format and `inclusiveDays`.
- **Keep:**
  - `dashboard-widget-config.ts` imports nothing new that is heavy. It already loads `views-schemas.ts`.
  - Reports keep their own limits (1 to 100 fields) and their own refusal of "me". The widget format had its own text for a bad query. No screen shows it and no test reads it, so it goes.
  - The three texts for a date window that is too long stay.
  - The type lists in `domain/` are other rules (text types, order types). They stay.
  - `listReadableRelationshipFields` reads one page on purpose.
- **Done when:**
  - R15a-1: a table test sends each of the 13 types and one unknown type through a view, a report, a chart and an aggregate. The 13 pass and the unknown one is refused.
  - R15a-2: "count" with a measure is refused, "sum" of a text field is refused, and "distinct" of a text field passes, for a widget and for an aggregate.
  - R15a-3: a window of 366 days passes and a window of 367 days is refused, for a widget, an aggregate and a calendar window.
- **Count:** `git grep -nE '^  "long_text",$' -- src/components/systems/openview/adapters`: 5 before, 1 after. `git grep -nF 'Count does not accept a measure field' -- src`: 3 before, 1 after. `git grep -nF 'display_values: z.record' -- src/components/systems/openview/adapters`: 3 before, 1 after.
- **Tests:** `tests/isolated/openview/` (`analytics-api`, `aggregate-calendar-api`, `reports-api`, `calculated-field-wire`, `guards-record-mapping`), `tests/isolated/contracts/`, `openview-dashboards` and `openview-reports` in `tests/http/`.
- **Evidence:** V1#6, V1#34

#### R15b. One check for export files

Records and sheets check a downloaded file in the same way: status, type, name, no-store, nosniff and 8 MB.

- **Do:** Add `readVerifiedExport(response, format, signal)` in `lib/export-download.ts`. The format (`csv`, `xlsx` or `json`) sets the type and the file ending. `exportOpenViewRecords` and `exportWorksheet` send their own request, so that the route list test still finds it, and give the reply to the shared part.
- **Keep:** The record export stays inside `trackOpenViewRead`. The sheet template stays a `.json` file. A refusal keeps its status, code and reference, never the words of the server. A refusal that asks for a second sign-in step checks the session again, but not after a cancel.
- **Done when:** R15b-1: a table test of the shared part refuses a wrong status, type, name, ending, a name with `..`, a missing no-store, a missing nosniff, and a file of more than 8 MB. R15b-2: a CSV, an Excel file and a sheet template download in a browser with the right name.
- **Count:** `git grep -nF 'A-Za-z0-9_.-]{0,179}' -- src`: 2 before, 1 after.
- **Tests:** `records-export-api` and `worksheets-api` in `tests/isolated/openview/`, `worksheets-contract` in `tests/isolated/contracts/`.
- **Evidence:** V1#7. **Security review.**

### Group 2. Account and notifications

#### R16. One my-account format

Sign-in and Profile read the same reply, `/auth/me`, and each one describes it.

- **Do:** Export the role, access level, access entry and membership formats from `lib/auth-api.ts`. Build `profileSchema` from them.
- **Keep:** Profile refuses an unknown field, also inside a membership or an access entry. Sign-in ignores it. Sign-in keeps its default values for `owner`, `operator` and `password_change_required`; Profile needs them in the reply. Profile checks that `expires_at` is a date; sign-in takes any text. Fields that only Profile reads stay in `profile-api.ts`. Sign-in refuses an organization with an empty name, and Profile now does too. No person can see this: sign-in reads the reply first.
- **Done when:** R16-1: a test sends one unknown field at each level. Profile refuses each reply and sign-in accepts it. R16-2: a reply with no `owner` passes sign-in and is refused by Profile.
- **Count:** `git grep -nF 'z.enum(["admin", "member", "guest"])' -- src/lib/auth-api.ts src/components/profile`: 4 before, 1 after.
- **Tests:** `tests/isolated/shell/profile-api.spec.ts`, `profile`, `account-settings` and `access-memberships` in `tests/http/`.
- **Evidence:** V6#4. **Security review.**

#### R21. One notification row

- **Do:** Export `NotificationTime` and `NotificationBody` from `platform/components/notification-items.tsx`. The inbox uses them. Delete the branch of the bell list that is not compact, because no screen uses it.
- **Keep:** The scheduled time shows only in the inbox: the caller gives that line to the shared part. The bell closes when a person opens a link: the caller gives `onNavigate`. The inbox keeps its list, focus and commands. The text size `text-sm/6` from #239 stays. The loading skeleton keeps its two sizes, because both are in use.
- **Done when:** R21-1: at 1440px and 390px the bell and the inbox look as before, except the "Checking title…" line in the bell, which is 24px high. R21-2: a refused title, a failed title with "Try again", and "Mark as read" work in both places. R21-3: the bell shows no scheduled time.
- **Count:** `git grep -nE '^(export )?function Notification(Time|Body)\(' -- src`: 3 before, 2 after. `git grep -nF 'Checking title' -- src`: 2 before, 1 after.
- **Tests:** `tests/isolated/platform/notification-items.spec.ts`, `tests/http/platform-report-notifications.spec.ts`.
- **Evidence:** V3#9

### Group 3. Boards formats and unused code

#### R17b. One link rule

- **Do:** Add `boards/adapters/board-common-schemas.ts` with `uuid`, `revision`, the UTC time, `linkUrl` and `links`. Events and posts import them. `validPostLinks` in `post-editor-state.ts` uses `links`.
- **Keep:** The link rules are a security control, so the shared part is an exact copy: `http` or `https` only, no sign-in data in the address, no control characters, 2,048 characters, 20 links. One difference is known: the post editor looks for control characters before it cuts the spaces at the ends, and the shared rule cuts first. So a tab at the end of an address is cut, not refused. The event editor keeps its own messages, one for each problem.
- **Done when:** R17b-1: a table test of good and bad addresses gives the same answer for an event, a post and the post editor. It passes on the old code and on the new code. If another address gives a different answer, stop (rule 2 of "Stop and ask").
- **Count:** `git grep -nF 'parsed.href.length <= 2048' -- src/components/systems/boards`: 3 before, 1 after.
- **Tests:** `board-events-api`, `board-posts-api`, `post-editor-state` and `live-posts` in `tests/isolated/boards/`, `boards-content-contract` in `tests/isolated/contracts/`.
- **Evidence:** V1#23. **Security review.**

#### R22a. Remove unused code

No screen uses `useServerBoardActivity` or `useServerBoardPosts`. The live screens use the shared list in their place.

- **Do:** Three commits:
  1. The live post list calls `loadPostList` in `use-server-board-posts.ts`, and its own copy goes. `loadPostList` gets the cancel signal that the live copy has.
  2. Delete `use-server-board-activity.ts`.
  3. Delete `useServerBoardPosts`, `transitionPostFeed` and `postFeedKey`.
- **Keep:** The author labels hook and its helpers, `postFeedFailure`, `normalizePublishedPostSearch`, and the tests of the page loader. The live list sends the same requests in the same order.
- **Test removal:** Only the tests of the deleted state code go, in `live-activity`, `live-posts` and `error-references`. They cover a refusal, a late answer, a change of board, person or search, and a short failure. Before a test goes, find the test of the live screen that fails when that behavior breaks. If there is none, write it first. Then add the ledger row and correct the row in `tests/behavior-maps/boards.md`.
- **Done when:** R22a-1: each removed test has a ledger row that names a live test, and that test was read, not only found by name. R22a-2: Published, Scheduled, Drafts and Archived show the right posts and totals in a browser. R22a-3: a refused read of posts and of Activity clears the rows.
- **Count:** `git grep -nE 'function useServerBoard(Activity|Posts)\(' -- src`: 2 before, 0 after. `git grep -nE 'const DRAFT_COLLECTION_LIMIT' -- src`: 2 before, 1 after.
- **Tests:** `tests/isolated/boards/`, `boards-live-posts`, `boards-live-management` and `boards-route-cutover` in `tests/http/`.
- **Evidence:** V1#12

### Group 4. Boards calendars

#### R22b. Shared calendar reads

The board calendar and My calendar read record sources with the same code, and both work out "loading, ready or error" with the same code.

- **Do:** Add `useCalendarSourceRecords({ sources, hidden, window })` in `boards/hooks/`. It gives the items, the status and the error reference of each visible source, and a retry. Add one `readStatus(query)` for the four places that repeat it. Both calendar hooks use them.
- **Keep:** A hidden source is not read. A failed source keeps its own reference and its own retry, and the other calendars stay on screen. The order of the items stays. The two screens, their due cards and their event reads stay separate.
- **Done when:** R22b-1: one failed source shows an error with its reference on both calendars, the other items stay, and Retry reads only that source. R22b-2: a source that a person hides sends no request.
- **Count:** `git grep -nF 'sourceRecordsOptions(source, window' -- src`: 2 before, 1 after. `git grep -nE 'isError \? "error" : [a-zA-Z]+\.isSuccess' -- src/components/systems/boards`: 4 before, 1 after.
- **Tests:** `boards-calendar-sources`, `boards-calendar-views`, `boards-live-calendar` and `boards-my-calendar` in `tests/http/`, `calendar-items` in `tests/isolated/boards/`.
- **Evidence:** V1#12, V1#19

## Main risk

These copies work today, so a mistake can break something that is correct now. Two cards need the most care: R22a removes tests, and R16 guards private data. If a card needs more test changes than this plan names, stop and ask before the next card.

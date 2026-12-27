# Codebase consolidation, Part 5: rules that many screens and routes repeat

> **Status: done (2026-12-27).** All eleven cards are merged, with the defaults of all decisions.

This plan replaces the Part 5 cards of [codebase-consolidation](codebase-consolidation.md). The common contract, criteria C-1 to C-8 and the rules for work without the owner are in [that plan](codebase-consolidation.md#parts-4-5-7-and-8-common-contract). Card text before this check: `git show 3d016fd4c:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** the end of a list, the page loader, the screen-size check, the copy button, the pinned filters and the "do not store" header each have one home.
- **Keep:** each request, limit, message, header value and focus move, except the six fixes below.
- **Not doing:** new screens, new list types, one format for all dates, and changes to when a password failure counts.

### What users see

| Fix | Where | Card |
|---|---|---|
| Comms Tools shows times in the workspace time zone and format (V1B1) | Comms | R27 |
| Sandbox History shows times in the workspace time zone and format (V1B2) | Sandbox | R27 |
| The Number widget writes numbers in the workspace format (V1B9) | Dashboards | R27 |
| An open pinned filter no longer shows twice on a narrow screen (V3B6) | Jobs, Live usage | R30a |
| A clear message shows when the browser blocks copying (V3B5, V6B2) | Boards, Comms, Backups | R30b |

## Order

One card is one PR. The bug fixes are first.

| Order | Card | Size | After | State |
|---|---|---|---|---|
| 1 | R27 Dates and numbers in the workspace format | S-M | | done, #302 |
| 2 | R30b One safe copy helper | S | | done, #303 |
| 3 | R30a Pinned filters | M | | done, #304 |
| 4 | R26 One screen-size hook | S-M | | done, #305 |
| 5 | R24 End-of-list block takes the list | M | | done, #306 |
| 6 | R29 One search for the scrolling parent | S | R24 | done, #307 |
| 7 | R25a One loop that reads all pages | S-M | | done, #308 |
| 8 | R25b One check for a list page | M | R25a | done, #309 |
| 9 | R30c Shared table shell | M | | done, #310 |
| 10 | R31 One "do not store" helper | S | | done, #311 |
| 11 | R28 One sign-out helper | S | | done, #312 |

## Decisions

D19 of the main plan (join two equal copies: yes) applies here. A "go" also accepts the five fixes above. The owner can reverse one result of this check: R28 keeps two of its three parts out.

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| R24 | `record-links-panel.tsx` passes its own values | It now uses the normal list. The callers with their own values are `sign-in-history`, `overview-blocks`, `backup-history-list`, `live-usage`, `system-health-timeline`, `department-automations` and `rule-runs-panel` |
| R25b | Fixes bug V3B7 (logo list) | Already fixed. The shared check exists in `lib/list-pagination.ts`, and 12 adapters use it. The other adapters join |
| R26 | 26 files or more, and a phone layout that flashes on a desktop (V6B3) | 34 places in 32 files. 30 of them are the same hook. The flash does not reach the screen on the old code, so there is no visible fix |
| R28 | One failure recorder with "commit" as an argument, and one password check | Both would need a switch for one caller, and the three password callers have different errors. Dropped. Only the sign-out helper stays |
| R30a | Share the reference chip | The rule already lives in `lib/reference-search.ts`. The two date summaries differ by one word ("Through" and "To"), so they stay. Only the pinned-filter rule and its bug remain |
| R30b | 8 toast copies and the unguarded calls | 9 unguarded calls: 7 in Boards, 1 in Comms, 1 in Backups. The others already handle a failure |

## Cards

Run each count command in `frontend/`, and the ones of R28 and R31 in `backend/`.

### R27. Dates and numbers in the workspace format

- **Do:** Let the formatters in `lib/date-time-display.ts` work before the region is known, so that the callers do not each write that fallback. Then one commit for each bug: Comms Tools, Sandbox History, the Number widget.
- **Keep:** "Unavailable" for a bad date in `people.ts` and in the other places that show it. The short month in `message-timeline.tsx` (D13). `components/ui/chart.tsx` keeps its own default.
- **Done when:** R27-1: with the workspace in `Asia/Manila` and the browser in `America/New_York`, Comms Tools and Sandbox History show Manila time. The test fails first. R27-2: with a German workspace, the Number widget shows `1.234`. The test fails first.
- **Count:** `git grep -nP 'toLocaleString\(\)' -- src`: 8 before, 1 after (`chart.tsx`).

### R30b. One safe copy helper

- **Do:** `copyText` and `useCopyText` live in `lib/copy-text.ts`. `copyTextWithFeedback` in `lib/feedback.ts` copies and shows the notice. The 9 unguarded calls use them.
- **Keep:** The success words of each place. `live-usage.tsx` tracks which row was copied. OpenView shows its notice inside the page.
- **Done when:** R30b-1: with no `navigator.clipboard`, "Copy link" on a Boards card, the Comms list and a backup shows an error message, and the page has no error. The test fails first.
- **Count:** `git grep -nP '^\s+(void )?navigator\.clipboard\s*$|void navigator\.clipboard\.writeText' -- src`: 9 before, 0 after.

### R30a. Pinned filters

- **Do:** Add `partitionPinnedFilterKeys` to `shared/components/filter-bar.tsx`. The 7 toolbars use it. Jobs and Live usage get the check that they miss.
- **Keep:** The order of the pinned filters. "Through" and "To" stay different words.
- **Done when:** R30a-1: at 390px in Jobs and in Live usage, an open pinned filter is not in "Add filter". The test fails first. R30a-2: a table test of the shared rule covers active, open, first and no filter.
- **Count:** `git grep -nF 'key !== firstInactivePinned' -- src`: 7 before, 0 after (the shared rule needs one check, not two).

### R26. One screen-size hook

- **Do:** Add `useMediaQuery(query, serverMatch)` in `lib/use-media-query.ts`. The 30 copies use it, and so do the Comms panel and the Comms settings dialog.
- **Keep:** The first value of each caller. It differs on purpose: "desktop" starts as yes, "phone" and "reduced motion" start as no. `theme-provider.tsx`, and code that reads the size once, stay.
- **Done when:** R26-1: at 1440px Comms and its settings open in the desktop layout. The browser tests pass with no change. R26-2: the PR lists each caller with its first value before and after, and all are equal. R26-3: no hydration warning on any changed route.
- **Count:** `git grep -nF 'addEventListener("change"' -- src`: 34 before. After: 5. The hook, `theme-provider.tsx` (2), `use-infinite-rows.ts` (it also follows printing) and `live-usage.tsx` (it picks a scroll container).

### R24. End-of-list block takes the list

40 places each pass the same 12 to 16 values from one list object.

- **Do:** `InfiniteListEnd` accepts `list` and `itemCount`. A caller can still give its own `onRefresh`.
- **Keep:** The words, the focus and the retry of each list. A caller with its own state keeps the separate values, so the block needs no mode.
- **Done when:** R24-1: the list tests pass with no change. R24-2: Load more, Retry and "New items" work in one list of each area in a browser.
- **Count:** `git grep -nP 'loadMoreButtonRef=\{\w+\.loadMoreButtonRef\}' -- src`: 40 before, 2 or fewer after.

### R29. One search for the scrolling parent

- **Do:** Export `findScrollParent` from `components/ui/infinite-list.tsx`. The other 11 copies use it.
- **Keep:** `board-card-checklist.tsx` looks for a tab panel on purpose. A copy that starts at the parent, not at the element, still starts there.
- **Done when:** R29-1: a long list in a panel, in a dialog and in the page loads its next batch in a browser.
- **Count:** `git grep -nF '(auto|scroll)/' -- src`: 12 before, 1 after.

### R25a. One loop that reads all pages

- **Do:** Add `collectAllPages(read, { pageSize, maxPages, onOverflow })` in `lib/list-pagination.ts` for 14 loops.
- **Keep:** Each caller keeps its limit and what happens there: Boards and "all fields" stop with an error; links, checks, shares and drafts stop in silence. Each caller keeps its cancel signal and how it counts the offset.
- **Done when:** R25a-1: a table test covers one page, many pages, an empty page, a cancel, and the limit with both results. R25a-2: the requests of each caller are the same as before.
- **Count:** `git grep -nP 'for \(let page = 0; page < ' -- src`: 12 before, 1 after. The other two loops are in `add-access.ts` and `use-server-board-posts.ts`.

### R25b. One check for a list page

- **Do:** The adapters that write the check by hand use the checks of `lib/list-pagination.ts`. The four Boards page formats become one.
- **Keep:** `board-files-api.ts` and `board-record-links-api.ts` have no total on purpose. An adapter with a stricter check keeps the extra line.
- **Done when:** R25b-1: a table test sends a wrong count, a wrong offset, a page over the total and a false "has more" to each changed adapter, on the old and the new code. If the results differ, park that adapter.
- **Count:** `git grep -nP '\.count [!=]==? ?\S*items\.length' -- src`: 20 before, 14 after. The lists left either check less than the shared rule (charts, dashboards, logos, system health), check more (jobs), give each problem its own message (record window, aggregates), or also refuse a repeated person. Joining them would change what they refuse.

### R30c. Shared table shell

- **Do:** One shell for the Groups, People and Sessions tables: head, visible rows and the empty space above and below. Audit and Jobs use only the empty-space row.
- **Keep:** The columns, the row height, the sticky head, and the focus and extra rows of Audit and Jobs.
- **Done when:** R30c-1: with 200 rows, scrolling and arrow keys work as before in the three tables. R30c-2: the layout tests pass with no change.
- **Stop:** if the shell needs a switch for one table, that table stays as it is.

### R31. One "do not store" helper

- **Do:** Add `private_no_store` and `no_store` in `common/dependencies/headers.py`. 41 small functions go.
- **Keep:** The exact value of each route: 34 send `private, no-store` and 7 send `no-store`. Seven of the 34 take the value from a constant `CACHE`, which error replies also use. That constant stays, and the shared helper has the same value.
- **Done when:** R31-1: the router tests that read the header pass with no change. R31-2: the API description file does not change.
- **Count:** `git grep -nP '^def _?(private|private_cache|no_store)\(response: Response\)' -- app`: 41 before, 2 after.

### R28. One sign-out helper

After some steps, the server closes the session at the sign-in provider and ignores a failure. Eight places write this by hand.

- **Do:** Add `best_effort_sign_out(client, access_token, *, scope)` in `provider_signout.py` (`provider_sessions.py` imports `mfa.py`, which needs the helper). The scope has no default, so each caller must name it.
- **Keep:** The scope of each caller: `local` or `global`, as today. The order of the steps, each database commit, and `mfa.py` line 163, which is another rule.
- **Done when:** R28-1: a table test shows the two ignored errors, and shows that any other error still passes through. R28-2: the PR lists the scope of the 8 callers before and after.
- **Count:** `git grep -nP -A1 'except \(InvalidProviderCredentials, SupabaseAuthUnavailable\):' -- app | grep -cE 'pass$'`: 9 before, 2 after.
- **Security review.** Read the reference section of `SECURITY.md` first.

## Main risk

R24, R26 and R31 touch many files in one PR. Each change is small and equal, but one missed difference can hide in the crowd. So the PR must list each caller that differs, and a caller that does not fit stays as it is.

# Codebase consolidation, Part 7: small helpers

> **Status: done (2026-12-27).** All 14 rows are merged, with the defaults of all decisions. Two check boxes of F7 wait for the owner. F11 waits for the owner.

This plan replaces the Part 7 cards of [codebase-consolidation](codebase-consolidation.md). The common contract, criteria C-1 to C-8 and the rules for work without the owner are in [that plan](codebase-consolidation.md#parts-4-5-7-and-8-common-contract). Card text before this check: `git show 3d016fd4c:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** small rules that several files repeat have one home, and code that nothing uses is gone.
- **Keep:** each reply, error code, stored value, limit and request.
- **Not doing:** joining things that only look alike. Two limits with the same number can be two rules.

### What users see

| Change | Card |
|---|---|
| Comms shows a file size as `42 bytes` and `1 KB`, like the rest of the product. Today it shows `42 B` and `1.0 KB` | F4 |
| Check boxes in Boards get the shared look and focus ring | F7 |
| A dashboard can filter by a text with a `\|` in it, if the test proves that this fails today | F3 |

## Order

One row is one PR. A row with several cards has one commit for each card (D8).

| Order | Card | Size | After | State |
|---|---|---|---|---|
| 1 | F3 and F10 Unused code | S | D21 | done, #319 |
| 2 | F1 and F2 OpenView words and type sets | S | | done, #320 |
| 3 | F8 Small screen helpers | S | | done, #321 |
| 4 | F6 Sandbox error state | S | | done, #322 |
| 5 | F5 Query strings | S | | done, #323 |
| 6 | F4 File size and time zone | S | D12 | done, #324 |
| 7 | F7 Boards check boxes | S-M | D10 | done, #325 (two places wait) |
| 8 | M1, M4, M13 and M14 Shared server helpers | S | | done, #326 |
| 9 | M3, M6 and M7 Automations and calculated fields | M | Part 8, K1 | done, #327 |
| 10 | M8 and M9 Exports and sheets | S | | done, #328 |
| 11 | M10 and M11 Error replies | S | | done, #329 |
| 12 | M5 Board downloads | S | | done, #330 |
| 13 | M12 Sign-in and email helpers | S | | done, #331 |
| 14 | F12 Focus after Load more in tables | M | | done, #332 (seven tables) |
| | F11 One select box | L | D2 | waits for the owner |
| | M2 Capped list counts | | | dropped by this check |
| | F9 Status dots and card header | | | dropped by this check |

## Decisions

| ID | Question | Default | Blocks |
|---|---|---|---|
| D2 | Which select box stays: `Select` or `NativeSelect`? | Wait. The owner must compare the two on a screen. No card needs the answer | F11 |
| D12 | May Comms file sizes use the shared words? Do charts and reports keep their operator words? | Yes to both | F4, F1 |
| D19 | May a card join two copies with the same body and no bug? | Yes, but only into a file that already owns the rule | Most rows |
| D21 | F10 had nine names, and the list is lost. A new search gives the names in the card. Delete them? | Yes, after one more search before the edit | F10 |

D10 is accepted. D8 has the default "Yes" in the main plan. The owner can reverse two results of this check: M2 and F9 are dropped.

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| M1 | Import each value from its owner | Most equal numbers are different rules. For example, 8 MB is a limit of Comms exports, record exports, sheets and charts. Only two are one rule: the length of an actor name, and the pattern of an installation ID |
| M2 | Four lists stop their count at 10,000 | An exact count is not a copy of a rule. Two of the replies have no field to say that a count is capped, so the change would alter the API. The shared list format would also add search to eight Comms routes. Dropped, and D5 with it |
| M6 | A value that is not finite gives an empty result | The code already does this. No visible change |
| M9 | One `check_graph` for records and sheets | The errors differ. They stay. Only one double function remains |
| M11 | Shared schemas for mute, scope and lock | The bodies differ. Only the date check is equal |
| M14 | One digest helper | Four places have the same bytes. The others use other separators or defaults, and a stored digest must never change. They stay |
| F2 | One core for the two expression readers | The two readers share only two small functions. A shared core would need a mode. Reduced to those two |
| F3 | One timing part for two hooks | One of the two hooks has no user since a records widget loads as a person scrolls. Delete it. Then no copy is left. The test proved the `\|` fault: the page of the dashboard failed |
| F5 | 51 places | Most of them read an address. 6 build a request by hand |
| F6 | 22 places in 16 files | Most get a ready message, and stay. The Sandbox has the same small wrapper nine times |
| F8 | Counts of 1,000 or more get a comma | Not needed. Only copies with the same result join, so nothing changes on screen |
| F9 | Shared dot, header and skeleton parts | The dots have different sizes and meanings, and the two card headers are two parts with one name. Dropped |


### Items of the old cards that need a word

The old card texts name more items than the search for equal code found. This table gives each one a result. For "Not checked", the card compares the copies first. It joins them only if they are equal, and the PR writes the result.

| Card | Item | Result |
|---|---|---|
| M1 | `MAX_CONTENT_LINKS` | Joined: four equal limits in the event and post formats |
| M3 | `build_record_event` | Stays. Each kind of event fills other fields |
| M3 | Depth and budget constants, `lock_module_fields` | Joined |
| M6 | `uses_function` | Joined: two equal walks in `formulas.py` |
| M6 | Decimal helper | Stays. One takes any value, the other takes only text and numbers |
| M6 | Cached loader | Joined: calculated fields and checks use one `TransactionCache` |
| M6 | Formula loop | Stays. The two loops handle a missing value and an error in other ways |
| M7 | `close_and_compact` | Joined: three equal copies |
| M7 | `after_record_write`, `parse_range_bound`, `select_option_label` | Stay. No equal copy exists |
| M8 | `slug_component` | Joined: two equal copies |
| M9 | `require_owner` | Done already. One is left |
| M10 | `apply_event_definition_update`, `require_any_tab` | Stay. The steps and the error parts differ between a card and an event |
| M10 | `validate_date_window` | Stays. The two checks have other rules and other words |
| M11 | Mute schemas | Stay. One needs a time with a zone and has no default |
| M11 | Scope schemas | Stay. Joining them can change the API description |
| M11 | `load_readable_records`, `lock_actor_membership`, `conversation_scope` | Stay. No equal copy exists |
| M12 | `avatar_url` | Joined: six places build the same address |
| M12 | `require_current_membership`, `membership_view` | Done already. All callers found use them |
| M12 | `_authenticate`, `_with_session`, local helpers | Stay. No equal copy exists |
| M13 | IdempotencyKey type | Joined: three headers with the same rule. The report and publish routes have other rules, and stay |
| M14 | `http_error_message` | Joined: three equal copies |
| M14 | `DERIVED_TARGETS` | Joined: `planning.py` uses the list of `sync.py`. The list in the workspace model stays |
| F5 | `replaceUrlParams` | Joined: five places write the address in the same way |
| F8 | WEEKDAYS | Joined: two equal lists |
| F8 | Access level names | Joined for People and Profile. Boards and Comms use other words, and stay |
| F8 | The "unavailable" sentence | Stays. Each one names its own action |
| F9 | `fileTileClassName`, SkeletonTextarea | Stay. There are not three equal copies |

## Cards

### Screens

Run each count command in `frontend/`.

#### F3 and F10. Unused code

- **Do:** Commit 1: a test with a dashboard filter that holds `|`. The hook joins its keys with `|` and splits them again, so such a filter can break it. If the test fails, use a list and not a joined text. If it passes, drop this part. Commit 2: delete `useDashboardRecordSnapshot`, `useSnapshotRead` and `dashboardRecordSnapshotOptions`. Commit 3: delete `mergeFields`, `recordFilesOptions`, `compareTestValues`, `differentValue`, `initialPeople`, `initialRoles`, `useSampleState`, `useSampleStorage`, `useSampleTransaction`, `useSampleRuntime`, and five types in `lib/api.ts`: `ListResponse`, `RecordEntity`, `RelationshipAvailability`, `LifecycleReopenRequest` and `AuditLog`.
- **Keep:** `BreadcrumbEllipsis` and `CardFooter`: they belong to the standard parts. `listWorkspaceLogoFiles`: the list of API routes names it. Every other type stays. A name that a test uses stays. No name outside this list goes.
- **Done when:** F10-1: a search for each deleted name in `src` and `tests` finds nothing. F10-2: `npm run check` and all isolated tests pass. F3-1: a dashboard with timed refresh still refreshes, and stops while the tab is hidden.

#### F1 and F2. OpenView words and type sets

- **Do:** One set of number types, one set of "is empty" operators, one `isCalculatedInRepair`, and one helper each for `formatLiteral`, `normalizeFields` and `joinedParts`, in `openview/domain/`. The two expression readers share `isWordPart` and `isAsciiDigit`.
- **Keep:** The sheet sets also hold `computed`, so they stay. Charts and reports keep their words. The tables of allowed operators differ on purpose.
- **Done when:** F1-1: the sentences of checks and rules are the same for each operator and field type. The tests pass with no change.
- **Count:** `git grep -nP 'const (NUMERIC_TYPES|NUMERIC_OPERAND_TYPES|EMPTY_OPERATORS|VALUELESS\w*)\b' -- src`. 10 before, 3 after (one of each, and the sheet set).

#### F8. Small screen helpers

- **Do:** One UUID check for the copies with the same pattern, one `isRecord`, one `boxesOverlap`, one `counted` for the copies with the same body, one list of weekdays, one set of level names for People and Profile, and one `subscribeQuery` if R26 left any.
- **Keep:** A stricter or looser pattern stays, for example the ones that check the version digit. A helper that writes 1,000 with a comma stays separate from one that does not.
- **Done when:** F8-1: a table test covers each shared helper.
- **Count:** `git grep -nF '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i' -- src`: 10 before, 1 after. `git grep -nP 'function (isRecord|overlaps|boxesOverlap)\(' -- src`: 7 before, 2 after.

#### F6. Sandbox error state

- **Do:** Add `useReadyErrorText` in `lib/use-error-text.ts`: it takes a message and a reference that are ready. The nine Sandbox copies use it.
- **Keep:** `useErrorText` does not change. Other files that keep the state in another way stay.
- **Done when:** F6-1: an error in the Sandbox still shows its reference. The error-reference tests pass with no change.
- **Count:** `git grep -nF 'message ? { message, reference } : null' -- src`: 9 before, 1 after.

#### F5. Query strings

- **Do:** The adapters that build a request address by hand use `queryString()`. The five places that write the page address use one `replaceAddress(url)` in `lib/query-string.ts`.
- **Keep:** Code that reads the address of the page stays, and so does an adapter that sends an empty value on purpose.
- **Done when:** F5-1: a test compares the address of each changed request before and after, with and without optional values.
- **Count:** `git grep -nF 'new URLSearchParams()' -- src`: 11 before, 6 after. The sixth writes the address of a Boards page. `git grep -nF '${url.pathname}${url.search}${url.hash}' -- src`: 5 before, 1 after.

#### F4. File size and time zone

- **Do:** Comms uses `formatFileSize` of `shared/adapters/files-api.ts`. The report schedule uses one `canonicalIanaTimezone`.
- **Keep:** Sizes in Manage that use units of 1,000 stay.
- **Done when:** F4-1: a file of 42 bytes shows `42 bytes`, and one of 1,024 bytes shows `1 KB`, in the composer and in a message. A Comms test that expects the old words is a stop, because C-2 forbids the edit.
- **Count:** `git grep -nP 'function (canonicalIanaTimezone|formatFileSize)' -- src`: 4 before, 2 after.

#### F7. Boards check boxes

- **Do:** The raw check boxes and radio buttons in Boards use the shared `Checkbox` and `RadioGroup`.
- **Keep:** The two color swatches and the loading skeleton. The names that a screen reader says, and the size of the touch area on a phone.
- **Done when:** F7-1: keyboard and touch work in each changed place at 1440px and 390px. F7-2: the accessibility tests pass.
- **Count:** `git grep -nP 'type="(checkbox|radio)"' -- src/components/systems/boards`: 13 before, 3 or fewer after.
- **Result:** 5 after, in five files. The event editor and the label filter on a phone keep their own boxes. `boards-phone-targets.spec.ts` measures each check box itself, and the shared box is 16px inside a row of 44px. The owner must decide whether that test may measure the row.

#### F12. Focus after Load more in tables

15 files hold `pendingFocusId`. The shared list cannot see a row that a table has not drawn yet.

- **Do:** First a small trial in one table (Groups): the shared list keeps the ID, and the table says when the row is on screen. If this works with no mode, move the other tables, one commit each.
- **Keep:** Focus never moves if the person has already gone to another place. Audit and Security events have their own extra targets.
- **Done when:** F12-1: with the keyboard only, Load more puts the focus on the first new row in each changed table.
- **Stop:** if the trial needs a mode, drop the card and write the reason.

- **Result:** Groups, People, Backup history, Jobs, Audit, Search and saved versions share `usePendingFocus`. Five places keep their own step: Security events and Sessions do not scroll when they focus, and Files, notifications and OpenView wait some frames for the row, each in its own way. One shared step for them needs a mode.

#### F11. One select box (waits)

The product has two select boxes. Which one stays changes how 59 files look on a phone. The owner compares both on a screen first (D2). The old wrapper file `shared/components/ui.tsx` goes in the same card.

### Server

Run each count command in `backend/`.

#### M1, M4, M13 and M14. Shared server helpers

- **Do:** One commit each. M1: one `ACTOR_LABEL_LENGTH` and one installation ID pattern. M4: export `escape_like`; add one read-only snapshot helper and one lock helper. M13: one `trim_text` for the validators with the same body, and one `IdempotencyKey` type. M14: one `canonical_json_sha256` for the four places with the same bytes, one `wall_instant` and one `http_error_message`.
- **Keep:** M4: the error for a missing person differs, so the caller raises it. The two locks that try once and go on are another rule. M13: a validator that also refuses characters, or turns an empty text into none, stays. M14: every other digest stays.
- **Done when:** M4-1: a search for `50%`, `a_b` and `c\d` finds only those texts, for each changed search. M14-1: a test holds the digest of one fixed value, written down from the old code. M14-2: a clock change day in New York gives the same times as before.
- **Count:** `git grep -nP 'replace\(.%., ' -- app`: 9 before, 1 after. `git grep -nF 'isolation_level="REPEATABLE READ"' -- app`: 5 before, 1 after. `git grep -nP '^ACTOR_LABEL_LENGTH = ' -- app`: 2 before, 1 after.

#### M3, M6 and M7. Automations and calculated fields

- **Do:** One commit each. M3: one `record_outer_run`, one audit-context helper, one "finish a timed event", one `lock_module_fields`, and constants for the depth 10 and the budget 100. M6: one `is_deadlock_error`, one `path_refs`, one `parse_uuid`, one transaction cache, one `uses_function`. M7: one `close_and_compact`, one group key, and one "groups that a person may manage".
- **Keep:** The event path and the timed path stay separate. `clock.py` still takes a fake clock in tests.
- **Done when:** M3-1: the automation, calculated-field and check tests pass with no change, on PostgreSQL.
- **Count:** `git grep -nP 'def (_info_dict|_?is_deadlock_error|_path_refs|_record_outer_run)\(' -- app`: 9 before, 4 after.

#### M8 and M9. Exports and sheets

- **Do:** M8: one `BoundedCsvWriter` for records, reports and sheets, and one `slug_component`. M9: `lock_sheet_for_read` and `lock_source` become one.
- **Keep:** The limits and the refusal of each export. The Comms and Audit exports write other formats, and stay.
- **Done when:** M8-1: an export of 8 MB passes and one byte more is refused, for the three exports. M8-2: the bytes of a small export of each kind are the same as before.
- **Count:** `git grep -nP 'csv\.writer\(' -- app`: 5 before, 3 after.

#### M10 and M11. Error replies

- **Do:** One `conflict(code, message, **extra)` for the five equal copies in Boards, dashboards, reports, schedules and views. The two copies in charts and automations, which also send a header, become one. One `ordered_dates` in Comms.
- **Keep:** Each code, text, status and header. The Boards event copy leaves out an empty revision, so it joins only the post copy, which does the same.
- **Done when:** M10-1: the route tests of a conflict pass with no change. M10-2: the API description file does not change.
- **Count:** `git grep -nP 'def _?conflict\(code: str' -- app`: 9 before, 3 after.

#### M5. Board downloads

- **Do:** Board attachments use `read_content` and `record_download` of `platform/files/delivery.py`, with the source as an argument.
- **Keep:** Each check that Boards makes before and after it reads the file, in the same order. The audit line keeps its source.
- **Done when:** M5-1: a person who loses access while the file loads still gets nothing. M5-2: a file with other bytes than its digest is refused.
- **Stop:** if the two paths do not make the same checks, tell the owner in private and park the card (SEC-R1).
- **Security review.**

#### M12. Sign-in and email helpers

- **Do:** One `smtp_configured`, one `avatar_url`, and one `session_cipher` for the three sign-in places.
- **Keep:** `manage/backups/exports.py` protects an export passphrase with the same key. That is another rule, so its two reads stay. `core/` does not import access code. The refusal of each caller when the key is wrong.
- **Done when:** M12-1: a value that the old code wrote can be read by the new code. M12-2: the sign-in and second-step tests pass with no change.
- **Count:** `git grep -nP 'def (email|smtp)_configured' -- app`: 2 before, 1 after. `git grep -nF 'supabase_session_encryption_key.get_secret_value' -- app`: 5 before, 3 after.
- **Security review.**

## Main risk

The gain of each card is small, so the danger is work for its own sake. This check dropped two cards and cut seven down to the copies that are really equal. If a card saves nothing once the exceptions are out, drop it and write the reason.

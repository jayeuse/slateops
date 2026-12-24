# Frontend consolidation

> **Status: done (2026-12-23), PR #164, #165, #167 to #174, #179, #180, #182, #183, #184, #186, #187.** Steps 1 to 12 and 14 to 16 are merged; the owner dropped step 13. Compacted on 2026-12-24. Full text: `git show dc99657d:docs/plans/frontend-consolidation.md`.

## Problem

One small rule ("every confirmation has a close button and shows Cancel first") changed 50 source files and 37 test files in PR #163, because each screen built its own copy of the modal. An audit of `frontend/src` found the same cause in other patterns: a screen got small parts (`AlertDialogTitle`, `Alert`, `Button`) and assembled the full pattern by hand, so the rule lived in every screen and the copies drifted.

## Outcome

1. A pattern that has one rule for the whole product has one owner component or function.
2. A change to that rule edits the owner, not the screens.
3. A lint rule stops a new hand-built copy.

A shared component does not remove all multi-file edits: a title such as "Delete group?" is content and stays in its screen.

## Test for "consolidate or leave"

Consolidate only when all three are true:

1. The copies follow one product rule. They do not only look alike.
2. There are three or more callers, or two callers with a proven difference that is a bug.
3. The owner needs no mode switch (`variant="access"`) to serve its callers.

Correct: 77 blocks show "message plus Retry" with one meaning, so one `ReadError` owns them.
Wrong: the emoji picker and the group member picker both list items to pick, so one `UniversalPicker` serves both.

## Findings

Paths are under `frontend/src`; `ui/` is `components/ui/`. The sizes that the audit counted are in the full text.

| ID | Pattern built by hand | Owner | Step |
|---|---|---|---|
| F1 | Confirmation modal | `ui/confirm-dialog.tsx` | 2, 3 |
| F2 | "Discard changes?" question | `DiscardChangesDialog`, a preset of F1 | 2, 3 |
| F3 | Read error with a "Try again" button | `ui/read-error.tsx` | 4, 5 |
| F4 | Field error text under a control | `ui/field.tsx`, with the look in Q7 | 7 |
| F5 | Settings row, row note, row error, save footer | `ui/settings-row.tsx`, `ui/save-footer.tsx` | 6 |
| F6 | Page fields of a list response (`has_more`, …) | `lib/list-pagination-schema.ts` | 8 |
| F7 | Query string builder | `lib/query-string.ts` | 8 |
| F8 | "Save this file" (create link, click, release) | `lib/save-file.ts` | 9 |
| F9 | Warning before the tab closes | `components/use-before-unload.ts` | 9 |
| F10 | 23 unused exports | none: deleted | 1 |
| F11 | Toolbar and row parts that lived in Access but serve other systems | `systems/shared/components/` | 10 |
| F12 | `shared` imported OpenView, and OpenView imported `shared` | `systems/openview/components/record-sheet.tsx` | 10 |
| F13 | Sandbox code in two folders that imported each other | `systems/sandbox/canvas/`; `DepartmentMark` is in `systems/shared/components/` | 11 |
| F14 | Automation editor frame: sheet, discard question, stale notice, start cards | `automation-editor-shell.tsx`, `start-cards.tsx` (OpenView) | 12 |
| F15 | File upload, check, download logic | none: two copies that work | 13, dropped |
| F16 | Table card, header and desktop rows | `ui/data-table.tsx` | 14 |
| F17 | Menu item height | `ui/menu-item.ts` | 15 |
| F18 | Button and field size set by class | `--control-height` in `globals.css` | 16 |
| F19 | Two select components, both a native `<select>` | not decided; see [Open items](#open-items) | none |

## Leave as is

| Item | Reason |
|---|---|
| Emoji, group member and record link pickers | Different selection rules; one picker would need modes |
| Edit conflict (409) handling per system | Access, Boards and imports recover in different ways |
| Sign-in, password and email error texts | The wording is a security decision |
| `sizeText` in Manage (units of 1,000) and `formatFileSize` (units of 1,024) | Different units on purpose |
| Response schemas per resource | Each one checks its own backend contract |
| Board attachments, sheet grid, import tables | One caller each |
| `rule-words.ts`, `live-usage.tsx`, `globals.css` | Long, but one responsibility |
| Six modals with special content: Kanban stage, one-time secret, version restore, and the delete modals of guards, rules and calculated fields | They use the primitive directly, on an allowlist. The three delete modals load or test their content as a separate part |
| Error blocks with a warning color, a conditional button, two or more buttons, or a special button name (about 22) | The difference has a meaning |
| Sheet widths and dialog footer margins | Each value belongs to its layout |

## Pull requests

### Core: PR 1 to 9

| Step | Content | Pull request |
|---|---|---|
| 1 | Delete the unused exports (F10) | #164 |
| 2 | `ConfirmDialog` and its test replace the 4 local wrappers | #165 |
| 3 | The 25 simple copies use `ConfirmDialog`; lint rule with the allowlist | #167 |
| 4 | `ReadError` moves to `ui/`; Access, Manage, Settings, Profile and Boards use it | #171 |
| 5 | OpenView, Comms, Platform and Sandbox use `ReadError`; lint rule | #172 |
| 6 | One set of settings rows and one save footer | #174 |
| 7a, 7b, 7c | One field error that also connects `aria-describedby` | #173 |
| 8 | List page fields and query strings | #169 |
| 9 | File save helper and tab-close warning | #168 |

### Later: PR 10 to 16

| Step | Content | Pull request |
|---|---|---|
| 15 | Menu item height default | #179 |
| 16 | The shared controls take 44px below 1280px and 32px from 1280px from `--control-height`; then the hand-written sizes leave the pages, with a lint rule | #183, #184 |
| 14 | Shared table parts for People, Groups, Security, Audit and Jobs. Phone rows, empty states and the place of a read error differ on purpose and stay in their screens | #180 |
| 12 | Automation editor frame. The connection editor asks no discard question, so it keeps its own sheet | #182 |
| 10 | The list toolbar, the row button and the error code filter move to `shared`; the record panel moves to OpenView, so `shared` imports nothing from OpenView. API code that other systems read from Access stays there | #186 |
| 11 | The canvas and its inspector move to the Sandbox folder | #187 |
| 13 | File logic for record files and library files | Dropped: two copies that work |

### `ConfirmDialog` contract

The props are in `ui/confirm-dialog.tsx`. Keep these three rules:

- `pending`, `locked` and `disabledReason` are three facts. Some screens lock the modal while a different action runs, so `pending` alone cannot drive the lock.
- `tone` is required and has no default.
- There is no `className`. The owner always sets `slim-ui`.

## Acceptance criteria

| ID | Criterion | Held by |
|---|---|---|
| FC-1 | Only `ui/confirm-dialog.tsx` and the allowlist build on `ui/alert-dialog`; a framed form may import `AlertDialogFooter` | Lint: `no-restricted-imports` |
| FC-2 | No destructive `Alert` in `src` contains only a message and one plain retry button | Lint: `slateops/read-error-owner` |
| FC-3 | The page fields of a list, the `beforeunload` listener and an assignment to `.download` each have one owner; `eslint.config.mjs` names two other files that listen to `beforeunload`, with the reason | Lint: `no-restricted-syntax` |
| FC-4 | Steps 2, 3, 4, 5 and 8 change no existing test except exact markup, import paths and the button name in Q6 | The diff of each pull request |
| FC-5 | Each owner has a test for its contract | CI |
| FC-6 | A trial edit of the footer order of a simple confirmation changes one source file | No recorded result; the footer is only in `ui/confirm-dialog.tsx` |
| FC-7 | The deleted wrappers and unused exports have zero references | Search |

## Stop new copies

1. **Lint.** Each rule in `frontend/eslint.config.mjs` has a message that names the owner. Keep all `no-restricted-syntax` patterns in one config block: a second block for the same files replaces the first one.
2. **One line in `frontend/AGENTS.md`** (Styling): search for the owner before you assemble a pattern, and make the owner when a third screen needs it.

## Bugs found by the audit

PR #170 fixed all six, each with a test.

| ID | Bug |
|---|---|
| B1 | Report filters used a plain text box for number and date values |
| B2 | The board calendar dropped its shown data after a timeout or a "too many requests" reply |
| B3 | Manage did not warn when the tab closed during a save |
| B4 | The Sandbox lifecycle dialog did not submit with Enter |
| B5 | A guard form used two words, "guard" and "check", for one thing |
| B6 | Empty values were "blank" in guards and "empty" in rules |

## Decisions (owner, 2026-12-23)

| ID | Decision |
|---|---|
| Q1 | The core, steps 1 to 9, is approved. After the owner checked its result, the owner approved steps 15, 16, 14 and 12, in that order; steps 10 and 11 followed |
| Q2 | When two copies differ, the `DESIGN.md` rule wins. If it has no rule, ask the owner |
| Q3 | Every simple confirmation gets the 32px desktop buttons |
| Q4 | The audit bugs go in one PR (#170) |
| Q5 | `DESIGN.md` names the owner component beside each rule |
| Q6 | The button that reads again after a failure says "Try again" everywhere |
| Q7 | A field error uses the look of the automation editors: 12px text in `danger-text` with a small alert icon, under the field |

## Open items

- F19: `Select` and `NativeSelect` are both a native `<select>`, with about 60 and 116 uses. The plan put the choice after step 16, and no decision is recorded.

Change these only when other work touches the file:

- Hand-written "pending, try, catch" blocks (about 90 in 50 files). They work, and each has its own focus rule. New code uses `useMutation`.
- `server-backed-views-workspace.tsx` (5,873 lines). A split has a high risk because of its request-order guards. Take out one dialog at a time.
- Loading skeletons (142 in 33 files) and local error texts (55 functions).
- "More actions" menu buttons (20 in 19 files).

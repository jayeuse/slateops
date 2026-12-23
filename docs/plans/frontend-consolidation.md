# Frontend consolidation

> **Status: steps 1 to 9 are merged (2026-12-23). The owner approved steps 15, 16, 14 and 12, in that order.**

## Problem

One small rule ("every confirmation has a close button and shows Cancel first") changed 50 source files and 37 test files in PR #163. 29 of the 50 source files changed because each screen builds its own copy of the modal. The other 21 changed only their wording.

An audit of all 850 files in `frontend/src` found the same cause in other patterns. Copied code is not the cause: exact copies are about 1% of the code. The cause is that a screen gets small parts (`AlertDialogTitle`, `Alert`, `Button`) and assembles the full pattern by hand. The rule then lives in every screen, and the copies drift. The audit of the modals found the drift: 8 of them left the close button on while the action ran.

## Outcome

1. A pattern that has one rule for the whole product has one owner component or function.
2. A change to that rule edits the owner, not the screens.
3. A lint rule stops a new hand-built copy.

**What stays:** behavior, wording (except Q6), the look (except the 32px buttons in Q3 and the field errors in Q7), wire contracts, focus order, permissions, and the four themes. **Not in this plan:** a redesign, a new library, a Storybook, a general form framework, and work on the backend.

A shared component does not remove all multi-file edits. A title such as "Delete group?" is content and stays in its screen. For PR #163, a shared modal would have reduced 50 source files to about 22.

## Test for "consolidate or leave"

Consolidate only when all three are true:

1. The copies follow one product rule. They do not only look alike.
2. There are three or more callers, or two callers with a proven difference that is a bug.
3. The owner needs no mode switch (`variant="access"`) to serve its callers.

Correct: 77 blocks show "message plus Retry" with one meaning, so one `ReadError` owns them.
Wrong: the emoji picker and the group member picker both list items to pick, so one `UniversalPicker` serves both.

## Findings

Counts are places / files in `frontend/src`, from searches on the PR #163 branch.

| ID | Pattern built by hand | Size | Owner after this plan | Risk | PR |
|---|---|---|---|---|---|
| F1 | Confirmation modal | 35 / 30: 4 local wrappers, 25 simple copies, 6 with special content | `ui/confirm-dialog.tsx` | Low | 2, 3 |
| F2 | "Discard changes?" question | about 25 / 24 | `DiscardChangesDialog`, a preset of F1 | Low | 2, 3 |
| F3 | Read error with Retry | about 100 / 70, of which 77 / 58 fit one owner | `ui/read-error.tsx`, moved from Access | Low | 4, 5 |
| F4 | Field error text under a control | four forms: `FieldError` 22 / 15, `FieldInlineAlert` 41 / 10, red text by hand about 88 / 53, `role="alert"` paragraphs 9 / 6 | `ui/field.tsx`, with the look in Q7 | Medium | 7 |
| F5 | Settings row, row note, row error, save footer | 2 copies of each (Settings, Manage) | `ui/settings-row.tsx`, `ui/save-footer.tsx` | Low | 6 |
| F6 | Page fields of a list response (`has_more`, …) | 37 / 31 | `lib/list-pagination-schema.ts` | Low | 8 |
| F7 | Query string builder | 12 / 12 (11 `queryString`, 1 `queryPath`) | `lib/query-string.ts` | Low | 8 |
| F8 | "Save this file" (create link, click, release) | 14 / 14 | `lib/save-file.ts` | Low | 9 |
| F9 | Warning before the tab closes | 9 / 9 | `components/use-before-unload.ts` | Low | 9 |
| F10 | Unused exports | 23 | none: delete | Low | 1 |
| F11 | Toolbar and row parts that live in Access but serve 3 other systems | 14 importing files outside Access | `systems/shared/components/` | Low | 10 |
| F12 | `shared` imports OpenView, and OpenView imports `shared` | 1 file (`record-sheet.tsx`) | `openview/components/` | Low | 10 |
| F13 | Sandbox code in two folders that import each other | 12 files, about 5,000 lines | `systems/sandbox/canvas/`; `DepartmentMark` goes to `shared` | Low | 11 |
| F14 | Automation editor frame: discard, stale version, start cards | 3 editors of about 1,500 to 1,600 lines | `AutomationEditorShell`, `StaleConflictNotice`, `StartCards` | Medium | 12 |
| F15 | File upload, check, download logic | 2 copies, about 250 lines | `useManagedFiles` | Medium | 13 |
| F16 | Table plus phone list plus pages | 5 screens | `ui/data-table.tsx`, for the parts that match | Medium | 14 |
| F17 | Menu item height: the default is 32px, and most items add the 44px touch size by hand | 104 items / 38; about 80 set a height | the default in `ui/dropdown-menu.tsx` | Low | 15 |
| F18 | Button size set by class | about 888 / 238 | decide after a measured census | **High** | 16 |
| F19 | Two select components, both a native `<select>` | `Select` 61 / 19, `NativeSelect` 117 / 52 | `NativeSelect` | High | after 16 |

**Why F18 is last.** It is the largest number, but it is not a mechanical edit. `globals.css` keeps the 44px touch size by the class name `min-h-11`, and `.slim-ui` reduces controls to 32px from 1280px. If a refactor removes the class, the size can change with no error.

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

**Change only when other work touches the file:**

- Hand-written "pending, try, catch" blocks (about 90 in 50 files). They work, and each has its own focus rule. New code uses `useMutation`.
- `server-backed-views-workspace.tsx` (5,873 lines). A split has a high risk because of its request-order guards. Take out one dialog at a time.
- Loading skeletons (142 in 33 files) and local error texts (55 functions).
- "More actions" menu buttons (20 in 19 files). Their size is part of F18.

## Pull requests

Each PR has one concern, is green alone, and can be reverted alone. "Files" is an estimate of source files.

### Core: PR 1 to 9

The six faults that the audit found are in #170.

| Step | Content | Files | Pull request |
|---|---|---|---|
| 1 | Delete the unused exports (F10, list below). | 15 | #164 |
| 2 | Add `ConfirmDialog` and its test. Replace the 4 wrappers at their 21 call sites, and delete the wrappers. | 25 | #165 |
| 3 | Move the 25 simple copies to `ConfirmDialog`. Turn on the lint rule with the allowlist. | 24 | #167 |
| 4 | Move `ReadError` to `ui/` with its test. Convert Access, Manage, Settings, Profile and Boards. | 40 | #171 |
| 5 | Convert OpenView, Comms, Platform and Sandbox. Turn on the lint rule. | 27 | #172 |
| 6 | One set of settings rows and one save footer (F5), with their test. | 12 | #174 |
| 7a, 7b, 7c | One field error that also connects `aria-describedby` (F4): first OpenView editors, then the rest of OpenView, then the other systems. | 20 to 30 each | #173 |
| 8 | List page fields and query strings (F6, F7). No visible change. | 40 | #169 |
| 9 | File save helper and tab-close warning (F8, F9). | 23 | #168 |

F10 deletes `compactId`, `SkeletonField`, `SkeletonKpi`, `SkeletonWell`, `SkeletonIconButton`, `SkeletonCountLine`, `SkeletonHereBadge`, `RecordSheetTitleSkeleton`, `CommsEditorSkeleton`, `EditSheet`, `SettingSelect`, `SectionHeading`, `SummaryItem`, `GRID_CELLS`, `GANTT_ZOOMS`, `OVERVIEW_WINDOWS`, `mergeScope`, `meetingValue`, `valueBeforeLimit`, `CommsClientStateProvider`, `useOpenViewDepartmentPicker`, `workspaceLogoFilesOptions` and `prefetchManageAudit`. The sample data hooks and `BreadcrumbEllipsis` stay: the hooks are in files that only tests load, and `BreadcrumbEllipsis` is part of a standard set.

**Stop after PR 9.** Measure the result, and decide again on the rest.

### Later: PR 10 to 16

| Step | Content | State |
|---|---|---|
| 15 | Menu item height default (F17), owner `ui/menu-item.ts` | #179 |
| 16 | Census of rendered control sizes: 4,539 controls. The rule is 44px below 1280px and 32px from 1280px; 753 of 860 buttons set it by hand. The owner approved two pull requests: first the shared parts take the rule from `--control-height`, and Comms, Platform and the sign-in pages follow; then the hand-written sizes go from the other pages, with a lint rule | #183, #184 |
| 14 | Shared table parts for People, Groups, Security, Audit and Jobs, owner `ui/data-table.tsx`: the card, the header and the desktop rows. Phone rows, empty states and the place of a read error differ on purpose and stay in their screens | #180 |
| 12 | Automation editor frame, owners `automation-editor-shell.tsx` (sheet, discard question, stale notice) and `start-cards.tsx`. The connection editor asks no discard question, so it keeps its own sheet | #182 |
| 10 | The list toolbar (`list-toolbar.tsx`), the row button and the error code filter move from Access to `systems/shared/components/`. The record panel moves from `shared` to OpenView, so `shared` imports nothing from OpenView. API code that other systems read from Access stays there | #186 |
| 11 | The canvas and its inspector move to `systems/sandbox/canvas/`. `DepartmentMark`, which other systems show, moves to `systems/shared/components/` | #187 |
| 13 | File logic for record files and library files | Dropped: two copies that work |

### `ConfirmDialog` contract

```tsx
<ConfirmDialog
  open={open}
  title="Delete group?"
  description={<>Members of <b>{name}</b> lose the access it gives.</>}
  confirmLabel="Delete group"
  onConfirm={remove}
  onCancel={close}
  tone="destructive"          // or "neutral"; required, no default
  cancelLabel="Cancel"        // default
  pending={pending}           // this action runs: shows pendingLabel
  locked={pending || busy}    // turns off Cancel, X and Escape; default: pending
  pendingLabel="Deleting…"
  disabledReason={reason}     // why the action waits
  error={error}
  errorReference={reference}
  initialFocus={focusTarget}  // default: Cancel, or the extra content
  finalFocus={focusTarget}    // the full Base UI type, also true and false
  onOpenChangeComplete={done}
>
  {/* optional extra content, for example a checkbox */}
</ConfirmDialog>
```

`pending`, `locked` and `disabledReason` are three facts. Six screens lock the modal while a different action runs, so `pending` alone cannot drive the lock.

There is no `className`. The owner always sets `slim-ui`. `DESIGN.md` makes this the product grammar, but a page adopts it only in its own layout pass. **This is one visible change:** 10 modals do not set it now (Settings 2, Comms 2, saved views 2, record delete, sheet row delete, sheet archive or delete, uncertain save). From 1280px their buttons go from 44px to 32px, as in the other modals. Below 1280px nothing changes.

## Rules for every PR

1. **A pure move keeps the existing tests.** The roles and names stay the same. If a test must change, the PR names it and says why. The known exceptions are in FC-4.
2. **One owner, no forwarding layer.** Delete the old wrapper in the same PR. Do not keep an alias.
3. **Differences are listed, not hidden.** If two copies behave differently, the PR description names the one that wins.
4. **Bugs are separate commits** with their own failing test first.
5. **Tests:** fast checks and the specs of the changed screens run locally. CI runs the full suites.
6. **Update `DESIGN.md` in the same PR** (Q5).
7. **Do not move assertions into helpers in bulk.** 149 places find a modal by its role, and they continue to work. A move counts as a removed assertion and needs a row in the test ledger.

## Proof

No test owns these contracts now. Each test exists before the first screen moves. (`table-pagination.spec.ts` and `access-paging.spec.ts` already own table pages.)

| Contract | Check | PR |
|---|---|---|
| Field | Label, hint and error connect to the control | 7a |
| Button | Size at 390px and 1440px, inside and outside `.slim-ui` | 16 |
| Confirmation | Cancel, X and Escape are off while locked; focus returns; Cancel comes before the action | 2 |
| Read error | It is announced; Retry calls once; the reference shows | 4 |
| Settings row | One column at 390px, two at 1440px | 6 |

## Acceptance criteria

| ID | Criterion | Check |
|---|---|---|
| FC-1 | Only `ui/confirm-dialog.tsx` and the allowlist import `ui/alert-dialog` | Lint |
| FC-2 | No destructive `Alert` in `src` contains only a message and one plain Retry button | Lint, custom rule |
| FC-3 | `has_more: z.boolean()`, the `beforeunload` listener and an assignment to `.download` each exist in one file | Lint |
| FC-4 | PR 2, 3, 4, 5 and 8 change no existing test except these: `system-health-view.spec.ts` (PR 4, exact markup), `comms-feedback.spec.ts` (PR 5, exact markup), `access-contract.spec.ts` (PR 8, import path), and the locators that find a button named "Retry" (Q6) | PR diff |
| FC-5 | Each owner has a test for the contract above | CI |
| FC-6 | A trial edit of the footer order of a simple confirmation changes one source file | Trial, not committed |
| FC-7 | The deleted wrappers and unused exports have zero references | Search |

## Stop new copies

1. **Lint.** Each rule has a message that names the owner, and turns on in the PR that removes the last copy.
   - FC-1: the built-in `no-restricted-imports`.
   - FC-2: a small rule in `frontend/eslint-rules/`, like `field-parts-in-root`. The built-in rule cannot tell a Retry button from other buttons in an alert.
   - FC-3: the built-in `no-restricted-syntax`, with all patterns in one config block. A second block for the same files replaces the first one.
2. **One line in `frontend/AGENTS.md`** (limit 1,500 words, now 1,414): "Before you assemble a pattern from `ui/` parts, search `components/ui/` and `systems/shared/` for its owner. If a third screen needs the same pattern, make the owner in that PR."

## Bugs found by the audit

These are small and independent. Each needs a failing test first. They go in one separate PR after PR 3 (Q4).

| ID | Bug |
|---|---|
| B1 | Report filters use a plain text box for number and date values |
| B2 | The board calendar drops its shown data after a timeout or a "too many requests" reply; the other board lists keep it |
| B3 | Manage does not warn when the tab closes during a save, but it does block links |
| B4 | The Sandbox lifecycle dialog does not submit with Enter |
| B5 | A guard form uses two words, "guard" and "check", for one thing |
| B6 | Empty values read "blank" in guards and "empty" in rules |

## Risks

| Risk | Control |
|---|---|
| A large change with little that a user sees | Stop after PR 9 and measure |
| A quiet change in size or focus | The Proof tests; the one planned size change is named above. `ReadError` sets a 32px desktop height now, so PR 4 compares the button size on each converted page |
| Conflicts with feature work | Small PRs; convert one system at a time; PR 12 waits |
| A shared component collects options for every caller | The three-part test above; special cases use the primitive |

## Decisions (owner, 2026-12-23)

| ID | Decision |
|---|---|
| Q1 | The core, PR 1 to 9, is approved. After PR 9 the owner checks the result, before any later PR. After the check, the owner approved steps 15, 16, 14 and 12, in that order |
| Q2 | When two copies differ, the `DESIGN.md` rule wins. If it has no rule, ask the owner |
| Q3 | Every simple confirmation gets the 32px desktop buttons |
| Q4 | The audit bugs go in one PR, after PR 3 |
| Q5 | `DESIGN.md` is part of the refactor. Each PR names the owner component beside its rule in `DESIGN.md`, and removes text that describes the old copies |
| Q6 | The button that reads again after a failure says "Try again" everywhere. PR 4 and 5 change "Retry", and the tests that look for it |
| Q7 | A field error uses the look of the automation editors: 12px text in `danger-text` with a small alert icon, under the field |

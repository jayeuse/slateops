# Split of the OpenView records screen

> **Status: done (2026-12-27).** All three cards are merged: #298, #299 and #300.

Before this plan, `server-backed-views-workspace.tsx` held 6,200 lines. One component, `ServerBackedViewsWorkspace`, held about 5,700 of them. The file now holds about 5,040. [frontend-consolidation](frontend-consolidation.md) left it alone because of its request-order guards, and [codebase-consolidation](codebase-consolidation.md) deferred the split.

Two earlier decisions touch this file:

| Decision | What it says | This plan |
|---|---|---|
| OD15 in [openview-relayout](../specs/openview-relayout.md) | Take out only the header, toolbar and record sheet. The state stays where it is | OD15 set the limits of that redesign. The automations came later. V1 and V3 follow OD15. **V2 goes past it, because the automations state moves too.** The owner approved this (D19) |
| Open items in [frontend-consolidation](frontend-consolidation.md) | Take out one dialog at a time | V3 follows it. V2 goes past it |

## Contract

- **Outcome:** a change to automations, or to a saved view dialog, no longer needs work inside the main screen file. The rule "put this saved view in the list" has one copy.
- **Keep:** each request, its order, address, message, error code, focus move, and unsaved change. Nothing changes for users.
- **Not doing:** a redesign, server changes, a state library, a shared context for the whole screen, or a split only to make the file shorter.
- **Assumption:** the numbers below come from a read of the code at `79fda4631`. No test ran for this plan.

## What the measurement says

A part is a good cut when few of its values are used outside it. "Gives out" counts those values. "Takes in" counts the values that it needs from the rest of the screen.

| Part of the component | Lines | Gives out | Takes in | Decision |
|---|---|---|---|---|
| Automations (calculated fields, connections, checks, workflows) | 926 | 9 (8 after V2) | 28 | Move out: V2 |
| Save dialog | 170 | 0 | 15 | Move out: V3 |
| Archived views dialog | 75 | 0 | 11 | Move out: V3 |
| Saved view commands, header buttons and all saved view dialogs together | 955 | 2 | 50 | Stay, except the two dialogs of V3 |
| Reports dialog and address | 133 | 5 | 24 | Stay |
| Record reads | 554 | 19 | 27 | Stay |
| Changes to rows in the list | 479 | 22 | 22 | Stay |
| Unsaved view changes | 356 | 22 | 22 | Stay |
| Open record | 191 | 15 | 15 | Stay |

The parts that stay share the same draft, list and request guards. If they move, each one needs long lists of values from the others. The code then becomes harder to follow, not easier.

After the three cards the file has about 5,000 lines. It is still large, because it is one screen with one shared state. The gain is that work on automations or on a dialog has its own file, not that the main file is small.

## Criteria for every card

| ID | Criterion | Proof |
|---|---|---|
| V-1 | The server is not touched | The PR has no file in `backend/` |
| V-2 | No existing assertion changes | `python3 scripts/assertion_guard.py --base <base-ref>` passes |
| V-3 | The moved code is the same code | The diff review finds only moved lines, imports and the new interface |
| V-4 | Hooks and effects keep their order | A new hook is called at the place where its code was, or the PR names each effect that moved and why it is safe |
| V-5 | The first load stays small | `comms-js-budget.spec.ts` passes. Its limit does not change |
| V-6 | The screen works | A person opens it at 1440x900 and 390x844 on the development stack |
| V-7 | The PR is ready | `npm run check` and every CI check are green |

### Stop and ask

1. An existing assertion fails, or needs a change.
2. A moved part needs a request guard (`editRevision`, `draftRef`, `dirtyRef`, `deepLinkRequest`) that this plan does not name.
3. A card needs a higher limit in the first-load test.

## Cards

One card is one PR. The order is V1, V3, V2, so that the riskiest card starts from a settled file. Paths start at `frontend/src/components/systems/openview/`.

| Card | Size | State |
|---|---|---|
| V1 One rule to put a saved view in the list | S | Merged: #298 |
| V3 The two saved view dialogs in their own file | S | Merged: #299 |
| V2 Automations in their own files | L | Merged: #300 |

### V1. One rule to put a saved view in the list

After a save, reload, archive, restore, default change, copy or deep link, the screen puts the new version of a view in the list. The same check and update is written eight times: seven times in the same form, and one time in a longer form for the default change.

- **Do:** Add `withSavedView(workspace, view)` beside `upsertSavedView` in `domain/server-view-draft.ts`. It changes the list only when the list is still for the same module. `acceptSavedView(view, false)` in the component uses it, and also updates the view from a deep link when it is the same view. A conflict, a reload, an archive, a restore and a copy call `acceptSavedView`. The deep link read uses `withSavedView` directly: `acceptSavedView` is new on each render, and an effect that depends on it would cancel its own read.
- **Keep:** The default change first clears the old default in the list, so it keeps its own update. A reload after a conflict and a deep link always set the linked view. They keep that extra step.
- **Known difference:** a copy does not update the linked view today. A copy has a new ID, so the shared rule does nothing there.
- **Done when:** V1-1: the seven equal places use the shared rule, and it has an isolated test. V1-2: a late save of module A does not change the list of module B. The new test passes on the old code too.
- **Count:** `git grep -nF 'upsertSavedView(previous.views, ' -- src` in `frontend/`: 7 before, 0 after. The rule itself is in `withSavedView`.
- **Tests:** `saved-view-list` in `tests/isolated/openview/`, and `openview-views-api` in `tests/http/`.

### V2. Automations in their own files

- **Do:** Move the reads, the open editors, the commands and the "show the new column" steps to `hooks/use-module-automations.ts`. Move the list, the editors, the delete dialogs and the runs panel to `components/module-automations-panels.tsx`. The main file gets back eight values: the three counts, the calculated fields, the connections, and the add, edit and delete commands of a calculated field.
- **Interface:** The hook takes in 21 values, such as the open module, its fields, the visible columns and the right to manage. This is the cost of the card. `automationsActive` stays in the main file, because `otherViewActive` needs it and the hook needs both.
- **Keep:** Each read starts only in the cases where it starts today. A lost access hides the data at once. Each editor gives focus back to the button that opened it. The editors stay mounted in the same place, so a refused read does not drop an unsaved draft. The address `add=rule` opens the panel one time.
- **Done when:** V2-1: no import from an automations, checks, connections or calculated-field command file stays in the main file, except types and column helpers. V2-2: the tests below pass with no change.
- **Tests:** `openview-calculated-fields`, `openview-calculated-links`, `openview-calculated-survival`, `openview-calculation-builder`, `openview-connection-builder`, `openview-guards`, `openview-guard-builder`, `openview-rules`, `openview-rules-smoke`, `openview-rules-time`, `openview-workflow-builder`, `openview-automation-approvals`, `openview-query-cache` and `openview-views-api` in `tests/http/`.

### V3. The two saved view dialogs in their own file

- **Do:** Move the save dialog and the archived views dialog to `components/saved-view-dialogs.tsx`. They get their values and commands from the main file.
- **Keep:** The state and the save command stay in the main file, with `editRevision`, `draftRef` and `dirtyRef`. The two short confirmations stay too.
- **Done when:** V3-1: the new file sends no request and holds no saved view state. V3-2: a save, a conflict, a reload, an archive and a restore work in a browser.
- **Tests:** `openview-views-api` in `tests/http/`.

## Decision

The owner chose the default on 2026-12-27.

| ID | Question | Default | Other choice |
|---|---|---|---|
| D19 | How much of the split? V2 also needs a yes to go past OD15 | All three cards | V1 and V3 only. This keeps OD15 and has a low risk, but automations stay in the main file |

## Main risk

V2 moves about 900 lines of working code, and users see nothing. A read that starts too early, or an effect that runs in another order, can break an open editor. Criterion V-4 and the 14 test files are the guard. If a problem appears, one revert removes the card, because each card is one PR.

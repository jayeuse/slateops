# Automations: builders for non-technical users (UX)

> **Status: in progress (2026-12-12). UX1 (Check builder, #150), UX2 (Workflow builder, #151), UX3 (Calculation builder, #152) UX4 (Connection builder, names everywhere) and UX5 (the Advanced switch removed; one view per builder) built.**

Presentation redesign of the four Automations builders (calculated field, link, guard, rule) so a person with weak tech skills finishes a common setup alone. The engine, payloads, `rule-words.ts`, `guard-words.ts` and the Build to Write round trip (AC-B2, AC-B3 of [automations-calculated-fields-ui](automations-calculated-fields-ui.md)) do not change.

## 1. Outcome

A first-time manager opens any builder, knows the next action in 5 seconds, and finishes a common setup (for example "Net pay = Gross pay minus Deductions", or "Block saving when Amount is over 50,000") in under 2 minutes with no wrong turn. Every change shows on a sample record at once.

Not doing: new engine capabilities, new routes, a node canvas, a new preference table, changes to the department Automations map, S8 and S9.

## 2. Names (one vocabulary in every builder)

| Today | Now | One line shown under it |
|---|---|---|
| Automations (sidebar) | Automations | Things that work out values or act for you |
| Calculated field | Calculation | A number worked out for you |
| Link | Connection | Connect records of two modules |
| Guard | Check | Stops or warns when a save looks wrong |
| Rule | Workflow | When something happens, does something for you |
| Formula type, Start with, Add step | (removed) | The sentence is the form |
| Value source, Compare to | The value is, Compared with | |
| Target module, cardinality radios | Connect to, one picture | |
| Allow status moves | Only allow these status changes | Check kind |

Block names, same icon and color in every builder: **When** (Zap), **If** (Filter), **Then** (Play). A calculation has **Then** only ("Work out"), a connection has a picture block, a check has **If** and **Then** (what happens).

## 3. Contract

| ID | Criterion |
|---|---|
| UX-1 | Given a builder opens, then the first screen shows 3 to 6 outcome cards plus "Start blank", at most 7 interactive elements outside the sample record. |
| UX-2 | Given a card is clicked, then the blocks fill with this module's real fields and the builder opens on its preview. |
| UX-3 | Given no block is complete, then the first empty block is active, later blocks are dimmed, and Save is disabled. No default saves anything. |
| UX-4 | Given a field slot is active, then valid fields on the sample record show a ring and the rest are dimmed; clicking one fills the slot; a keyboard user reaches each as a button; a searchable list is the fallback. The cue is a static ring plus dimming; a pulse only under `motion-safe`. |
| UX-5 | Every field reference shows its sample value from the existing value formatters. When the module has no records, sample values are labeled "Sample" and nothing is written. |
| UX-6 | Check: the sample record shows the real "Can't save" or warning banner with the user's message the moment the condition matches; a switch "Show a record that passes / fails" picks the sample. |
| UX-7 | Workflow: the sample record shows before and after for each Then block. |
| UX-8 | Connection: the user picks one of three pictures ("one to one", "one to many", "many to many") drawn with the real module names; the link is created on the module that holds the "many", whichever module the builder was opened from. |
| UX-9 | Multiple conditions, any/all, extra actions, schedules and Write mode sit behind "More options", closed by default. Each builder has one view; "More options" holds Name, On, the kind of check, comparing two fields or adding conditions (Check), Write (Calculation), Compare to (Workflow). |
| UX-10 | There is no "Advanced" switch and no stored preference. A stored check or workflow that needs the rarer controls opens the same view with those controls shown in place (conditions in the If block, status moves in their own block, a field or formula limit in the When block). |
| UX-11 | Every capability reachable today stays reachable (list in the PR description). |
| UX-12 | Reduced motion (device or Appearance) shows no animation in any new element. |

## 4. Verified facts (decisions that follow from code)

- Rule preview: `POST /modules/{id}/automation-trials` takes an unsaved draft and an optional `record_id`, writes nothing. UX-7 uses it. A module with no records uses the existing "sample" trial path or a client-built sample record.
- Check preview: no dry-run route exists. UX-6 evaluates client-side for conditions over the sample record's own fields. A condition that needs linked or rolled-up values shows "Preview needs a saved record" and keeps Save available. No backend change.
- Connection: `POST /modules/{module_id}/links` takes the owning module in the path and a same-department target, so the "many" side can own the link from either screen.
- Sample record: first live record the person can read, else a built record from field types. Linked-record titles keep the existing read check.

## 5. Layout decisions

- The sheet widens from 1280px: builder left, sample record right. Below 1280px the record sits above the builder as a compact strip that shows only the fields the builder touches. At 390px the sheet is full screen (today's rule).
- First screen: a card grid (2 columns on desktop, 1 on phone). Second screen: the block chain on the left, the record on the right.
- Block states: empty (dashed outline, "+"), active, done (shows its sentence, "Change" opens it), dimmed.
- The live sentence stays at the top and is the main way to edit: each underlined word opens the single choice it stands for.

## 6. Slices (each stacked on `docs/automations-plan`, one PR each)

| Slice | Content | Gate |
|---|---|---|
| UX1 | Shared frame (wide sheet, block chain, sample record, field picker, outcome cards, More options) and the **Check** builder end to end | Owner reviews it live before UX2 starts |
| UX2 | Workflow builder | |
| UX3 | Calculation builder | |
| UX4 | Connection builder, department page words, empty states, naming everywhere | |

Proof per slice: isolated tests for sentence and sample-value logic; http specs for the journey (card, pick by pointing, save) and a count test that fails above 7 interactive elements on first open; existing payload tests unchanged; before and after screenshots at 1440 and 390; ledger rows for assertions that move with renamed labels.

## 7. Known limits

- Check preview is client-side only for the record's own fields.
- A person who knew "Guard" or "Rule" finds them as "Check" and "Workflow"; the old Write mode stays under "More options".
- "Automatic action" was dropped as a name: every automation acts automatically. "Workflow" names the When, If, Then chain (owner decision, 2026-12-12).

# Automations: calculated-field screens (S1 frontend)

> **Status: in progress (2026-12-06), PR #147. S1 screens built.**

UI structure contract for slice S1 of the [automations plan](../plans/automations.md): units U8, the S1 part of U10 and the shell of U12 in the [calculated-fields spec](automations-calculated-fields.md). It covers AC-3, AC-4, AC-24 and AC-26 on screen. The routes of spec 3.2 are built (`backend/app/systems/openview/automations/`). Labels: **[O]** observed in code on `feat/automations-pr1`, **[P]** proposed here.

This spec supersedes two lines of the calculated-fields spec for S1: section 8 and U12 put the Automations tab in S3 with guards only. In S1 the tab ships with the calculated-fields list, and the guard list joins it in S3.

## 0. Prerequisite and permission

- **U8a (prerequisite, outside this spec):** the type must survive the parsers first. Today `fieldTypeSchema` in `views-schemas.ts` has no `"calculated"` and `fieldSchema` is `.strict()` [O], so a calculated field throws `ApiContractError`. The 15-file list in the frontend inventory (section "Minimal set") is that unit. `OpenViewDataSourceField` already carries `config` and `updatedAt` [O: `views-schemas.ts:383`, `:415`], which the editor needs.
- **Permission:** one boolean, `canManageCalculated = canManageOpenView(identity.data, source?.departmentId)`, called **without** `moduleId` [O: `manage-access.ts:36`]. Without `moduleId`, a module-level `manage` entry does not count, and admins pass. Do not reuse `canManageViews` (`server-backed-views-workspace.tsx:729`): it passes `moduleId` and is the module-level check that AC-4 forbids. When the boolean is false, nothing in this spec renders (no disabled control, no tab, no column menu).

## 1. Surfaces and entry points

Which layouts render a table header [O]: the **table** layout at 768px and wider (`live-record-results.tsx:345-392`), and the **grouped** view once a group is picked: the workspace renders `LiveRecordResults` under the group list (`server-backed-views-workspace.tsx:3794-3889`); before a pick, only group buttons show. The **grid** and **gallery** card layouts and the whole page below 768px (`NARROW_QUERY`, a two-line `<ul aria-label="Records">`) have no header and no pinned column. So the header button is a shortcut, and the Automations tab is the one home that every layout and width reaches.

| Surface | Component to change | Who sees it | 1440px | 390px |
|---|---|---|---|---|
| "+ Calculated field" header shortcut | `live-record-results.tsx`: a trailing `<TableHead>` after the last field column, before "Updated"; a matching empty `<TableCell />` in each row | Department managers and admins | Ghost button, visible text "+ Calculated field", accessible name "Add calculated field" (the tab's button too); opens the editor as a **right side panel** like the record details panel | Not rendered (no header). The tab is the path |
| Calculated column header menu (new) | `live-record-results.tsx`: a calculated field's `<TableHead>` renders a menu button instead of plain `{field.name}` for managers. No column menu exists today [O] | Managers. Others see the plain name plus the read-only mark (section 3) | `DropdownMenu`: "Edit formula", "Delete" | Not rendered |
| Automations tab | `module-page-switch.tsx`: a fourth link "Automations" after Sheets, with a count of calculated fields; new `module-automations.tsx` holds the tab's page | Managers only. The link is absent for others | Page band with the section "Calculated fields": list plus "+ Calculated field" | Same list, one column; the switch sits under the title (DC12) [O]; the editor opens full screen below 640px |
| Calculated block on record details | `shared/components/record-sheet.tsx` `detailsRows`: calculated fields leave the main `<dl>` and render in a second `<dl>` under the heading "Calculated" | Everyone who can read the record | Rows: name, value | Same; the row grid stacks as today [O: `sm:grid-cols-[9rem_…]`] |
| Sandbox | None in S1. The "Added in OpenView by <department>" label is U10 (S2). The publish-review group "Department items that will need repair" stays in calculated-fields spec section 6 and U8 | — | — | — |

**Editor container.** One presentation at every width (`components/automation-sheet.tsx`), matching the record details panel (`server-backed-views-workspace.tsx`): a right side panel (`SheetContent` with `sm:w-[min(92vw,40rem)]`, full screen below 640px) with a fixed header, a scrolling body, and a pinned bottom action bar.

**Tab address and fallback.** `domain/model.ts` adds `"automations"` to the `tab` union (`:40`), the parser (`:63-130`) and the serializer (`:166-168`) [O: the parser rejects unknown tab values at `:99`]. The workspace computes `automationsActive` like `sheetsActive` (`:3180`): `tab === "automations" && moduleId && requestedModule === moduleId && canManageCalculated`. A non-manager who opens `?tab=automations` sees the Records view, and the URL is replaced with the Records address.

**Editions (Q4).** Calculated fields are not gated, so on Desk the tab shows the calculated-fields list in full. "Available in Office" belongs to the guard section, which arrives in S3.

## 2. The editor

New `openview/components/calculated-field-editor.tsx`. Field order, top to bottom:

| # | Element | Contract |
|---|---|---|
| 1 | Title | Create: "New calculated field for everyone on <module>". Edit: "Edit <field> for everyone on <module>". `DialogTitle`, so it is the dialog's accessible name. Description line: "Everyone who can open a <module> record sees this value." |
| 2 | Name | `Input` with a visible label "Name", required, 150 characters. A `409 field_name_conflict` shows under this input, linked by `aria-describedby`, with `aria-invalid` |
| 3 | Expression | The extracted `expression-editor.tsx` (below): label "Expression", textarea, mark layer, then two chip groups: "Insert a field" and "Insert a function" (`SUM AVERAGE MIN MAX ROUND`; the sheet list `EXPRESSION_FUNCTIONS` [O]). `COUNT` is not offered: S1 refuses it (`path_not_supported`) |
| 4 | Result line | `aria-live="polite"`. States: "Checking…" (only after 400 ms in flight); "Example: <record title> → 12,750"; "Example: <record title> → blank" for `value: null`; "The example shows here once <module> has a record." for `preview: null`; a local syntax problem with its words |
| 5 | Warning area | Under the result line, `role="status"`, one line per `warnings[]` entry (D9 `readers_cannot_read_source`). Empty and not rendered in S1, because the route returns `warnings: []` until rollups exist [O: `router.py:169`]. The slot is in the layout now so S2 adds no structure |
| 6 | Refusal | A server refusal (`422`, `409`, `412`) in `role="alert"`, next to the field it names |
| 7 | Actions | Sticky bar: "Cancel" (outline), then "Add field" on create or "Save changes" on edit. The primary button names its result |

**Operand chips.** The "Insert a field" group lists only operands that the backend accepts [O: `service.py:141-164`]: live fields of type `number`, `decimal`, `int`, and calculated fields whose `config.kind === "formula"` and `config.repair === null`. In edit mode, the field itself is left out. A function chip wraps the selection [O: sheet editor].

**Live check.** A debounced (400 ms) `POST /api/modules/{id}/calculated-field-checks` with `{name, expression}` runs once the expression is not empty and passes the local syntax check. It omits `name` while Name is empty: `name` has `min_length=1`, and an empty one gets the generic 422 [O: `schemas.py`]. A newer keystroke aborts the older request. The local check reuses `checkExpression` from `domain/sheet-expression.ts`, with field ids as column keys, so syntax errors show at once and without a request. The server is the authority for everything else.

**Named example.** The check returns `preview: {record_id, value}` for the module's **first record by creation time** [O: `service.py:278-283`]. That record may not be on the loaded page, and the response has no title. Proposed backend addition (go-ahead list): `preview.record_title`, filled by the existing `record_title` display helper. Until then, the editor looks for the id in the loaded rows. If the id is not there, the line is "Example (first <module> record) → 12,750". The value arrives as a JSON string (a `Decimal`). Format it with the region number format of the table [O: `formatOpenViewFieldValue`], for `result_type`. After save, every row fills from the record reads.

**Refusal marking.** `422 {code: "expression_invalid", message, reason, reference}` [O: `service.py:55-65`]. Mapping:

| `reason` | `reference` | Marked |
|---|---|---|
| `not_numeric`, `unknown_column` (field id or formula in repair) | `f:<uuid>` | The typed `{Name}` of that field id, through the field list; the message shows below |
| `unknown_column`, `syntax`, `path_usage`, `path_not_supported`, `loop`, `chain_too_deep`, `too_large`, `too_long` | `""` | Nothing marked. The message shows below. For `unknown_column` with an empty reference, the sheet fallback applies: mark each typed `{Name}` that the message names [O: `sheet-computed-field.tsx`] |

Typed text stays after a refusal.

**Decimal mark.** The field route parses the editor form with `decimal_mark="."` and `,` as the argument separator [O: `grammar.py:319`, `:133`]. In S1 the editor uses `.` in every locale and does not call `decimalMarkOf`. See question O3.

**`expression-editor.tsx` extraction.** Extract only the presentational part of `sheet-computed-field.tsx`: textarea, mark layer, insert-at-caret, the two chip groups and slots for the result line and the refusal. Props: `text`, `onChange`, `markedNames`, `insertables: {label, snippet}[]`, `functions`, `result: ReactNode`, `refusal: string | null`, `invalid`, `label`. Checking and preview are injected: sheets check on the client with row 1, fields check on the server. `SheetComputedField` keeps `useExpressionColumns`, `checkExpression` and its preview, and renders the new component. `openview-sheet-computed.spec.ts` and `expression-names.spec.ts` stay green and unchanged.

**Stored to editor form.** `config.expression` is stored as `{f:<uuid>}` [O]. A new pure function `calculatedEditorExpression(stored, fields)` in `domain/calculated-expression.ts` maps each id to `{Name}`, and an unknown id to `{Removed field}`, which the server then refuses. On edit, the editor sends `expression` only when the text changed, and `name` only when the name changed.

**Focus and keyboard.**

- On open, focus moves to Name (create) or to Expression (edit, and "Fix formula" from a repair state).
- Escape and Cancel close the editor. When the text has changed, they first ask "Discard changes?" with "Discard" and "Keep editing".
- Enter in Name submits. Ctrl/Cmd+Enter in Expression submits; plain Enter stays a new line.
- After a save, or on close, focus returns to the control that opened the editor. That control is the header button, the column menu button or the list row button. After create, focus goes to the new column header.
- A pending save blocks a second one.
- Every chip is at least 44×44 px below the `xl` breakpoint [O: the sheet chip class].

**Conflicts.** `PATCH` sends `If-Match: <updatedAt>`. `412` shows "Someone changed this field. Reload it to see their version." with "Reload field", which refetches the field and keeps the typed text in the input. `428` is a client defect and shows the generic error.

## 2b. Build and Write (proposed 2026-12-06)

Owner request after hands-on: typing an expression is hard. The editor gets pickers like the Sandbox trigger steps, and the typed expression stays for people who prefer it.

**One state, two views.** The expression text is the only state. A segmented control "Build | Write" switches the view; the live example line and the refusal area show in both.

| Rule | Contract |
|---|---|
| Default view | Create opens Build. Edit opens Build when the stored expression fits the builder shape (below), else Write with the line "The builder cannot show this formula." |
| Build to Write | Always lossless: the rows print as editor text with explicit parentheses, left to right, so the rows and the server's math precedence give the same result: `(({Total} * {Units ordered}) - {Tax})`. |
| Write to Build | Only when the text fits the shape. The live check returns the stored id form (`expression`); the builder reads that, never the typed names, so no second name parser exists. A text that does not fit stays as typed and the Build control shows "Not available for this formula" with the reason in words. The builder never rewrites typed text. |
| Shape | One row chain: first operand, then any number of steps "operator operand". Operators `+ - × ÷`. An operand is a field of this record, a number, or a linked total ("Total of Paylists → Salary", "Number of Paylists", smallest, largest). A second choice at the top, "Show a value from a linked record", is the lookup: one link, one field, nothing else. |
| Options | Operands come only from `operandOptions` and `linkInsertables`, so the builder never offers what the server refuses (`COUNT` of an outgoing link, a repaired formula, the field itself). |
| Labels | Rows read as a sentence: "Remaining = [Budget] [minus] [Total of Paylists → Salary]". The result type shows under the rows. |
| Touch | Every control is at least 44 px below `xl`; at 390 px the rows stack one control per line inside the bottom panel. |
| Keyboard | Row controls tab in reading order; "Add step" and "Remove step <n>" have names; the focus moves to the new row. |

Acceptance: **AC-B1** a manager builds `Total * Units ordered - Tax` from pickers alone and the live example shows the value; **AC-B2** switching Build to Write shows the explicit-parenthesis text and back loses nothing; **AC-B3** `a + b * c` typed in Write does not open in Build and the text stays unchanged; **AC-B4** the lookup choice offers only single-valued outgoing links; **AC-B5** at 390 px the builder fits the bottom panel without sideways scroll; **AC-B6** the typed-expression path of the S1 specs still works through Write.

## 2c. Examples and next step

- **Link editor header sentence (`AC-N1`).** Replace the static `"Connects <module> to another module in <dept>."` description with the live `linkSentenceParts` output (`SentencePartsText`) following every target module and multiplicity radio edit, while keeping the `"Where it shows"` line under `Name`.
- **Link next step (`AC-N2`).** After `createDepartmentLink` succeeds, the link panel stays open in the same frame with title `"Link added"`, the live sentence, primary button `"Add a total on <Target>"` (omitted when the manager lacks department manage access on the target), and secondary button `"Done"`. `"Done"` closes via `requestClose`. `"Add a total on <Target>"` closes via `requestClose`, stores a one-shot `pendingCalculatedDraft` in workspace state, and opens `?section=views&module=<targetModuleId>&tab=automations`; after the module switches, the workspace consumes `pendingCalculatedDraft` once and opens the calculated-field editor in create mode, Build view, prefilled with Name `"Total of <Source module>"`, formula type `"Calculate a value"`, and first operand `SUM` over the new link targeting the source module's first `number`/`decimal`/`int` field (or empty when none exists).
- **Start from an example chips (`AC-N3`).** In create mode while the formula/form is empty and untouched, show `"Start from an example:"` chips (`min-h-11` below `xl`, accessible name `"Start from example: <label>"`) that set draft state only, leave every control editable, never save, never overwrite a non-empty formula/form, and disappear once the manager changes anything. Calculated-field Build view offers `"A minus B"`, `"Remaining after linked totals"` (hidden when no link with a numeric field exists), `"Total of linked records"` (when an aggregate link exists), and `"Show a field from a linked record"` (when a lookup link exists). Guard editor offers `"Limit a number"` (condition, Refuse, `<first number field> > <empty>`, message `"<Field> is too high"`), `"Require a field when…"` (`required_when` with one condition row), and `"Warn when a value is low"` (Warn, `<`).

## 3. Calculated column and cell states

| State | Header (table and grouped, 768px+) | Cells | Card and phone row | Details row |
|---|---|---|---|---|
| Normal | Name, then a small "calculator" icon with `aria-label="Calculated"`. Managers also get a menu button (accessible name "<field> options") | Formatted value; no in-place control (`record-inplace-field.tsx` skips the type) | Value, as other fields | Value |
| Empty (`value` null) | As normal | "—" [O: the table's empty mark] | Left out of the two filled details [O] | "—" |
| Needs repair (`config.repair` set) | Name plus a "Needs repair" badge (text, not color only). The manager menu has "Fix formula" as its first item | Empty "—" for every row; no stale value | "—" | "Needs repair" text |
| Read-only affordance | The icon and `aria-label="Calculated"` on the header. Cells have no hover edit treatment | Click opens the record, as any cell [O: `opensRecord`] | — | No in-place control; the edit form leaves the field out (U8a) |

**Edit and delete** live in two places: the calculated column header menu ("Edit formula" or "Fix formula", "Delete") and each row of the Automations list ("Edit" and "Delete", each named "<action> <field>"). A Needs-repair field whose column is hidden from the view is always reachable from the list.

**Delete confirmation.** `AlertDialog` titled "Delete <field>?", with the text "<field> leaves every view and record on <module> for everyone." Then "Delete field" (destructive) and "Cancel". On `409 field_in_use` [O: `router.py:294`], the dialog stays open, the primary button goes away, and the body shows "<field> is used by:" with a list of `dependents[].name`. Each item is a button "Edit <name>". On `204`, the dialog closes and a status line says "<field> deleted."

## 4. States per surface

| Surface | Loading | Empty | Error | Non-manager |
|---|---|---|---|---|
| Header shortcut | Not shown until `identity` and fields resolve (no layout shift: the cell is the last one) | The shortcut is shown on an empty table too | — | Not rendered |
| Automations list | Skeleton rows that match the list row (name, formula text, state) after a 300 ms delay, inside the page frame | "No calculated fields yet", with "+ Calculated field" in the same place as the populated header | "Calculated fields could not load." with "Try again" (refetches the field query) | Tab and page not rendered; URL falls back (section 1) |
| Details block | Part of the record's loading state [O] | Not rendered when the module has no calculated field | The record's error state | Rendered for every reader (D9) |
| Editor | Field chips show skeleton chips while the field list loads | No numeric fields: "<module> has no number fields yet." under the chips; functions remain | Field list failed: inline "Fields could not load." with "Try again". Check failed (network or 5xx): "The example could not be checked." with "Check again"; Save still allowed, the server decides | Not reachable |

**List row.** Each row shows the name, the formula in editor form (one line, truncated, full text in the `title` attribute and the accessible description), a "Needs repair" badge when in repair, and "Edit" and "Delete". At 1440px it is one full-width list in the page band. Rows sort by field position, as in the table.

## 5. Data flow

**Reads.** Calculated fields are fields: `allFieldsOptions(moduleId)` [O: `openview-queries.ts:245`] filtered to `type === "calculated"`. The tab count is the length of that list. No new list endpoint and no new cached query.

**Check.** A new adapter `adapters/calculated-fields-api.ts` with `checkCalculatedField`, `createCalculatedField`, `updateCalculatedField` (sends `If-Match`) and `deleteCalculatedField`. Each uses `apiFetch` with Zod schemas for the 3.2 shapes and error details. The check runs as `useQuery` with key `openViewKeys.calculatedCheck(moduleId, name, expression)` = `["openview", "calculated-check", moduleId, {name, expression}]`, `staleTime: 0`, `gcTime: 0`, `retry: false`, and the query's `signal` aborts older requests. The key goes in `openview-queries.ts`.

**Mutations and invalidation.**

| Mutation | After success |
|---|---|
| Create (201) | 1. Await `invalidateQueries` for `moduleFieldKeys(moduleId)` [O: `:116`], so `fields` holds the new id. 2. `updateDefinition` appends `{fieldId, expectedType: config.result_type}` to `definition.columns`; the backend compares `effective_type(field)`, the `result_type`, never `"calculated"` [O: `records/query.py:118-122`]. Other places that set `expectedType: field.type` (`:1460`, `:2195`) need the same mapping (U8a) [O: `:1862`]. 3. `updatePresentationFieldVisibility(id, true)` [O: `:2222`]. 4. Bump `setRecordChanges` [O: `:455`, `:2073`] so the record page refetches with values. The order matters: `displayFields` drops ids that are not in `fields` or `definition.columns` [O: `:1341`]. When `columnFieldIds` already holds 20, step 3 returns unchanged [O: `:2232`]. The status line then says "<field> added. Show it from Columns." |
| Update (200) | `moduleFieldKeys(moduleId)`; `setRecordChanges` (values were backfilled) |
| Delete (204) | `moduleFieldKeys(moduleId)`; `setRecordChanges`. See question O5 for saved views that still name the field |

Records refresh through the `recordInvalidation` counter [O: `use-server-views-resource.ts:75-85`].

**The added column is a draft change [P].** On a saved view, steps 2 and 3 mark the view as changed, like a manual Columns change [O]. The manager saves it, or the change stays temporary. The editor does not save the view. See question O2.

**SSE.** A field create, update, delete or repair is an audited `fields` change. `fields` is in `CATALOG_ENTITIES` [O: `openview-queries.ts:341`], so other tabs refresh the field reads (`openViewKeysForEntity`) and the record counter (`invalidatesRecords`). Recomputed values on a record save arrive as `records` invalidations (calculated-fields spec 4.5). An open editor keeps its typed text through an invalidation: its draft is local state, and only the operand chips and the stored text for an untouched edit re-derive.

## 6. Test plan

Phone width: there is no phone Playwright project [O: `playwright.config.ts`]. Phone cases call `page.setViewportSize({ width: 390, height: 844 })`, as `boards-phone-targets.spec.ts:111` does. Locators use roles and accessible names only.

| Criterion | File (new unless noted) | Layer | Asserts |
|---|---|---|---|
| AC-3 add from header | `tests/http/openview-calculated-fields.spec.ts` | http | As a department manager: button "Add calculated field" in the Paylist table header opens dialog "New calculated field for everyone on Paylist". Type the name, click chip "{Salary}", type " - ", click "{Tax}". Status shows "Example: <title> → …". Click "Add field". Column header "Take-home pay" is in the table, and cells show the mocked values. No in-place control named "Edit Take-home pay" exists |
| AC-3 recompute on Salary edit | backend `test_calculated_fields_integration.py` (calculated-fields spec 9) | integration | Not a UI concern |
| AC-4 hidden controls | same http spec | http | Two identities: a member with department `write`, and a member with module-level `manage` only. No button "Add calculated field", no link "Automations" in navigation "<module> page", no "Take-home pay options" button. `?tab=automations` shows the Records view. The API refusal is backend integration |
| AC-24 phone | same http spec, `setViewportSize` 390×844 | http | Link "Automations" → button "Add calculated field" → a right side panel like the record details panel, full screen below 640px. The panel's bottom edge equals the viewport height and its width equals 390. `document.documentElement.scrollWidth <= clientWidth` on Records and on the tab. Records shows list "Records" (no table) |
| AC-26 Needs repair | same http spec | http | A mocked field with `config.repair` shows the "Needs repair" text in its column header and "—" cells. The Automations list row shows "Needs repair". Its "Edit Take-home pay" opens the editor with focus in "Expression" |
| Delete with dependents | same http spec | http | One example of the `409 field_in_use` class: the dialog lists the dependent and offers "Edit <name>" |
| Refusal marking | same http spec | http | One example of the `422` class: `not_numeric` with `f:<uuid>` marks the name, and the alert shows the message |
| Stored↔editor form, operand filter, reference→name | `tests/isolated/openview/calculated-expression.spec.ts` | isolated | Pure functions of `domain/calculated-expression.ts`; the reason/reference table of section 2 |
| Department-level predicate | `tests/isolated/openview/manage-access.spec.ts` (extend if present, else new) | isolated | `canManageOpenView(me, dept)` is false for module-only `manage` and true for department `manage` and for admins |

## 7. Work units

Write scopes do not overlap. `server-backed-views-workspace.tsx` and `domain/model.ts` belong to U8e only; the other units deliver components with props.

| Unit | Write scope | Depends on | Note |
|---|---|---|---|
| U8a Type survival (inventory "Minimal set") | The 15 files listed there | Backend contract | Prerequisite |
| U8b Data layer | New `adapters/calculated-fields-api.ts`; `adapters/openview-queries.ts` (one key); new `domain/calculated-expression.ts`; `tests/isolated/openview/calculated-expression.spec.ts` | U8a | — |
| U8c Editor | New `components/expression-editor.tsx`; `components/sheet-computed-field.tsx` (uses it); new `components/calculated-field-editor.tsx`; new `components/calculated-field-delete-dialog.tsx` | U8b | Props in, callbacks out |
| U8d Table header and column states | `components/live-record-results.tsx` (props `onAddCalculated`, `onEditCalculated`, `onDeleteCalculated`, all `null` for non-managers); `shared/components/record-sheet.tsx` (Calculated block, the U10 S1 part) | U8a | Callbacks only |
| U12a Automations tab shell and list | `components/module-page-switch.tsx` (fourth link, optional `automationsHref`); new `components/module-automations.tsx` (list, states; S3 adds guards here) | U8b | Props only |
| U8e Workspace wiring | `components/server-backed-views-workspace.tsx` (permission boolean, editor mount, after-create column steps, tab activation and fallback); `domain/model.ts` (`tab` union, parser, serializer) | U8c, U8d, U12a | Wiring |
| U8f http spec | New `tests/http/openview-calculated-fields.spec.ts` and its mock helper | U8e | AC-3, AC-4, AC-24, AC-26 |

U8c, U8d and U12a can run in parallel after U8b.

**Backend go-ahead list (separate approval):** `preview.record_title: str | null` on the check response (additive), filled by the `record_title` display helper.

## 8. Open questions

| ID | Question | Evidence |
|---|---|---|
| O1 | AC-24 says "the Records table keeps its pinned first column", but below 768px Records renders a two-line list, with no table and no pinned column [O: `live-record-results.tsx:250`]. Proposed wording: "Records keeps its phone list, and the page does not scroll sideways." | Plan AC-24; inventory section 5 |
| O2 | Should the new column be saved into the current saved view, or stay a draft change? A department manager can be below `manage` on the module through a module entry (`openViewLevel` prefers the module entry [O: `manage-access.ts:25-31`]). Then that manager cannot save views, and the column stays temporary | `canManageViews` at `:729` |
| O3 | Should the field editor accept the locale decimal mark (`,`) as sheets do? The route parses with `decimal_mark="."` [O] | `grammar.py:319` |
| O4 | Should the named example use a record from the current view (needs a `record_id` input on the check route) instead of the module's first record by creation time? | `service.py:278-283` |
| O5 | After a delete, saved views whose `definition.columns` or `columnFieldIds` still name the closed field: does the server drop the id, refuse the view, or ignore it? Not confirmed in code here; `displayFields` hides it on the client [O] | `:1341` |
| O6 | Should the shortcut also appear in card layouts and on phones (for example in Columns)? Here the tab is the only path there | Section 1 |

## Resolved questions

Decided on 2026-12-06 by the parent; each line is part of the contract.

| ID | Decision |
|---|---|
| O1 | AC-24 is reworded in the plan: at 390px Records is a two-line list with no table, so the checks are the bottom-panel editor, the value in the row and no sideways page scroll. |
| O2 | After a create, the new column is added through the existing visible-columns function the view already uses. It saves only when the person can save views; otherwise it stays an unsaved change of the current page, as for any person who shows a column today. No new rule. |
| O3 | The editor accepts "." as the decimal mark only in S1. |
| O4 | The example stays the module's first record. No backend addition: the editor names the record only when it is on the loaded page, and otherwise says "Example (first <module> record)". |
| O5 | A deleted field in a saved view follows the existing handling of a closed field in a view. U8e verifies it with one test and adds nothing new. |
| O6 | The "+ Calculated field" shortcut stays in the table header only. Card layouts and phones reach the editor through the Automations tab. |


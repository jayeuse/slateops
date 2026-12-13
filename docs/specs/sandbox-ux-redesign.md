# Sandbox UX redesign: find, build fast, see what happens


> **Status: done (2026-11-11), PR #100, #101, #102, #103.** Approved by the owner on 2026-11-10 (APR-0001), with OQ-1 to OQ-3 option (a) and UXD-2 as the EXIT-3 exception. Compacted on 2026-11-26 (TASK-0130). Full text: `git show 731947c9:docs/specs/sandbox-ux-redesign.md`.
> **Note (2026-12-13, PR #156):** the rule-authoring and Test parts of this spec are superseded: PR #156 retired them ([removal](../plans/trigger-removal.md)). The rest (Build, History, publish) still stands.

## Outcome

An administrator finds create controls at the element, adds elements one after another with the structure in view, and publishes structure. PR #100 built the original sections (later removed), PR #101 the save queue, PR #102 the create surface, PR #103 setup choices, the type warning and the template department. Code: `frontend/src/components/systems/sandbox/` (`components/`, `domain/`). No backend change.

Groups: FIND, FAST and FIT (the owner's concerns); TRIG and TEST covered the removed areas. FIT lives in `docs/specs/sandbox-department-setup.md`.

## Preserved behavior

- S4: the Sandbox is hidden from non-administrators; a direct link shows "Sandbox is not available to your account."
- The `sandbox-relayout.md` grammar; R1 to R3, D1 and D3 of `sandbox-ui-ux-pass.md`; autosave, Undo/Redo, the publish contract and section URLs.

## Requirements

| ID | Requirement |
| --- | --- |
| FIND-1 | Each create action (department, module, field, relationship) is one pointer move from the element it adds to, on the canvas and in the Structure tree. |
| FIND-2 | The create action of the selected element is visible without opening a panel; others show on hover or focus. |
| FIND-3 | Names say result and parent ("Add field to Orders"). |
| FIND-4 | Every create action is reachable by keyboard from the Structure tree or the selected element. |
| FIND-5 | At 390px each create action is reachable from the pane that shows the parent, with 44px targets. |
| FIND-6 | Duplicate is reachable from the element on the canvas. |
| FAST-1 | After a create, the next sibling can be added at once without reselecting the parent; Escape or an empty name ends the flow and creates nothing. |
| FAST-2 | Type and Required are set while naming a field; a non-Text type costs at most one more action. |
| FAST-3 | Reference structure (1 department, 2 modules × 3 fields, 1 relationship): 6 pointer clicks or fewer all Text, 12 with six non-Text fields, and a keyboard-only path. |
| FAST-4 | The relationship name is prefilled from its two modules. |
| FAST-5 | Changing the type of a field that the latest published version has (matched on module id and field id) warns at once, with the choice to keep the old type. |
| FAST-6 | Each create is one Undo step, with inline feedback. |
| FAST-7 | Add one department from the six organization templates, with its modules, fields and internal relationships, structure only and without replacing anything. |
| FIT-1 | A department with no live binding has its setup choices on itself in Build; the closed control shows how many items are cleared. |
| FIT-2 | The review dialog stays the only list of what a publish creates. |
| FIT-3 | Build and the review edit the same draft `setup` value. |
| FIT-4 | A department created by the entry, a template merge or Duplicate starts from the default setup, never from the source's value. |

## Decisions

| ID | Decision |
| --- | --- |
| UXD-2 | Bounded EXIT-3 exception (owner-approved): one canvas "Add department" plus at most two create controls for the selected element; all default-visible controls within baseline +1 (nothing selected) and +2 (element selected). |
| UXD-3 | Create controls may sit on or beside canvas frames and cards. |
| UXD-4 | The speed target is FAST-3. |
| UXD-5 | Department starting points that add (FAST-7) are in scope; module templates and new template content are out. |
| UXD-6 | Operators per type are a client rule; explicit Save stays (D1). |
| UXD-8 | Type, Required and choices set at create are saved by the create; later edits keep the per-row "Save field changes". |
| UXD-9 | FAST-5 is a browser check against `GET /sandbox/versions/{id}` (A3). |
| UXD-10 | Setup choices sit on the department in Build; the review stays the one list. |
| OQ-2 | Owner chose (a): a misfit operator is a client flag, not a publish blocker. |
| A1 | Frontend-only save queue for the entry (N1). |
| A2 | Frontend-only template department merge from `SANDBOX_ORGANIZATION_TEMPLATES`: new ids, internal relationships only, structure only, name and limit checks, one change and one Undo step. |
| A3 | FAST-5 is frontend-only; no published version, or a missing field, gives no warning. |

## Build rules

**Element bar.** A screen-scale bar on the canvas: a department shows `+ Module` (and `Setup` when new); a module or field shows `+ Field` and `Connect`. It is visible for the selected element and on pointer rest or row focus for others. At 390px the selected element's bar is pinned to the canvas bottom with 44px controls. The canvas item menu (right-click, long press) matches the tree menu and adds "Connect…" for an open module.

**The entry.** One popover for departments, modules and fields. Enter adds and keeps the parent and focus; an empty name, Escape or Done ends it. Field types are 11 one-click choices with the screen words of `fieldTypeLabel` (C8).

- **N1, save queue.** Adds queue; one `PUT /api/sandbox/document` at a time; a 409 keeps queued adds in the conflict draft. An edit waits for an empty queue and holds the page during its save. Other draft actions wait with "Saving…".
- **N2, checks before the add.** The entry refuses an invalid add in place: `buildField` rules, names of 80 characters or fewer, document limits, and a name already in use (trimmed, case-insensitive, in publish scopes). A choice reason shows under Choices.
- **N3, one change per add.** An add writes the element and its layout box in one change and one Undo step.
- **N6, relationship name.** `Connect` prefills "Orders to Customers", checked case-insensitively against the source module's field names and outgoing relationship names; a clash adds " 2", then " 3". A typed clash is refused in place.

**Setup choices.** On a new department, `Setup` opens four checkboxes (Groups, Dashboard, Category, Channel) and "Board · always created"; closed, it reads "Setup · 1 cleared". N13: new departments start from the default (FIT-4).

## States

| ID | State |
| --- | --- |
| B1 | Build, nothing selected: toolbar "Add department", tree add items. |
| B2 | Element pointed or focused: its element bar. |
| B3 | Department selected: `+ Module` (and `Setup` when new). |
| B4 | Module or field selected: `+ Field`, `Connect`; Properties without create buttons. |
| B5 | Entry open; B5c save refused; B5d add refused, reason under the name or Choices. |
| B6 | Connect open: grouped targets, prefilled name, dashed target card. |
| B7 | Type change warning with "Keep Number". |
| B8 | Add from a template dialog. |
| B9 | Setup open: four checkboxes, Board as text, SD14 line when Category is cleared. |
| B10 | Build at 390: pinned bar; entry and popovers as bottom sheets. |
| B11 | Canvas item menu. |
| B12 | Empty design (unchanged). |

## Acceptance criteria

PR #103 records a QA pass of every PR4 criterion and a smoke pass across PR1 to PR4; earlier criteria have no per-criterion result.

| ID | Criterion | Result |
| --- | --- | --- |
| UX-C1 | Pointing at a department shows its add-module control one pointer move away. | not recorded |
| UX-C2 | A selected module shows "Add field" and "Connect", named for it. | not recorded |
| UX-C3 | A field can be added from the Structure tree by keyboard only. | not recorded |
| UX-C4 | At 390 a module is added from the pane that shows the department, 44px targets. | not recorded |
| UX-C5 | Default-visible controls stay within baseline +1 / +2; helper words not above baseline. | not recorded |
| UX-C6 | Two modules are added in a row without reselecting the department; Escape on empty creates nothing. | not recorded |
| UX-C7 | Reference structure all Text: 6 clicks or fewer, 10 names or fewer. | not recorded |
| UX-C8 | With six non-Text fields: 12 clicks or fewer, types set at create. | not recorded |
| UX-C9 | Keyboard only: 0 clicks after focus enters Build. | not recorded |
| UX-C10 | Connect prefills the name from both modules; the source is the starting module. | not recorded |
| UX-C11 | Changing a published Number field to Text warns at once with "Keep Number". | met (PR #103) |
| UX-C12 | Create, Undo, Redo work with no page alert. | not recorded |
| UX-C13 | A template department keeps existing elements, takes a free name, and adds structure only. | met (PR #103) |
| UX-C29 | Setup is on a new department, absent on a published one, and shows "1" cleared. | met (PR #103) |
| UX-C30 | Build and the review edit the same setup value. | met (PR #103) |
| UX-C31 | Non-administrators see no Sandbox (S4). | not recorded |
| UX-C32 | No page scroll from 1280px or sideways at 390. | not recorded |
| UX-C34 | Duplicate, template merge and the entry each start from the default setup. | met (PR #103) |

## Where each capability goes

Build: the Properties create buttons and the inline create form moved to the toolbar, the element bar, the entry and Connect; the default value and cardinality stay in Properties.

## Open items

- Browser Back and Forward do not wait for the save queue (N1).
- FAST-5 gives no warning for a field missing from the latest published version; the publish blocker decides.

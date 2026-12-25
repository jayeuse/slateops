---
name: Slate Operations
description: A slate each organization themes. Three looks, one layout, the same words.
colors:
  ground: "#eceef1"
  surface: "#f7f8fa"
  surface-raised: "#f9fafb"
  surface-overlay: "#f9fafb"
  surface-sunken: "#e2e5e9"
  surface-hover: "#d3d8de"
  ink: "#0f1115"
  ink-muted: "#454d59"
  rule: "#d9dde3"
  rule-strong: "#c2c9d1"
  control-edge: "#7b8491"
  action: "#2563eb"
  action-ink: "#ffffff"
  action-text: "#1d4ed8"
  action-tint: "#eef3fe"
  flow: "#0f766e"
  flow-ink: "#ffffff"
  flow-text: "#0f766e"
  flow-tint: "#e7f5f3"
  flow-rule: "#b7dfd9"
  warn: "#a36600"
  warn-ink: "#ffffff"
  warn-text: "#8a5300"
  warn-tint: "#fcf2de"
  warn-rule: "#f2d3a0"
  danger: "#d92d20"
  danger-ink: "#ffffff"
  danger-text: "#b42318"
  danger-tint: "#fef3f2"
  danger-rule: "#fecdca"
  focus: "#2563eb"
  canvas-background: "#e8eaee"
  canvas-grid: "#d2d7dd"
  canvas-grid-major: "#b9c0c9"
  canvas-edge: "#7d8694"
  dept-1: "#8e79b8"
  dept-2: "#3e8f8a"
  dept-3: "#c08a3e"
  dept-4: "#c0677e"
typography:
  headline:
    fontFamily: "Schibsted Grotesk, Geist, sans-serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title-lg:
    fontFamily: "Geist, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: "28px"
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Geist, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "24px"
  body:
    fontFamily: "Geist, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  control:
    fontFamily: "Geist, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: "20px"
  label:
    fontFamily: "Geist, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "16px"
  code:
    fontFamily: "Geist Mono, monospace"
  canvas-department:
    fontFamily: "Schibsted Grotesk, Geist, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    letterSpacing: "-0.02em"
  canvas-table:
    fontFamily: "Geist, sans-serif"
    fontSize: "13px"
    fontWeight: 600
  canvas-field:
    fontFamily: "Geist, sans-serif"
    fontSize: "12px"
    fontWeight: 400
  canvas-type:
    fontFamily: "Geist Mono, monospace"
    fontSize: "12px"
    fontWeight: 400
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  canvas-department: "14px"
  canvas-node: "10px"
  canvas-label: "6px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  card: "20px"
  canvas-unit: "24px"
  section: "28px"
  target: "44px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.action-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    height: "32px"
  button-secondary:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    height: "32px"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    height: "32px"
  button-outline-hover:
    backgroundColor: "{colors.surface-sunken}"
  button-ghost:
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    height: "32px"
  button-ghost-hover:
    backgroundColor: "{colors.surface-sunken}"
  button-destructive:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.danger-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    height: "32px"
  button-sm:
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "32px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "32px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "{spacing.card}"
  badge-default:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
  badge-success:
    backgroundColor: "{colors.flow-tint}"
    textColor: "{colors.flow-text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
  badge-warning:
    backgroundColor: "{colors.warn-tint}"
    textColor: "{colors.warn-text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
  badge-destructive:
    backgroundColor: "{colors.danger-tint}"
    textColor: "{colors.danger-text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
  badge-outline:
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
  tabs-list:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.lg}"
    padding: "4px"
  tabs-trigger-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
  alert-warning:
    backgroundColor: "{colors.warn-tint}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "16px"
  alert-destructive:
    backgroundColor: "{colors.danger-tint}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "16px"
  alert-success:
    backgroundColor: "{colors.flow-tint}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "16px"
  nav-item-active:
    backgroundColor: "transparent"
    textColor: "{colors.action-text}"
    typography: "{typography.control}"
    height: "32px"
  canvas-module:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.canvas-node}"
    width: "232px"
  canvas-module-header:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.canvas-table}"
    height: "34px"
  canvas-field-row:
    textColor: "{colors.ink}"
    typography: "{typography.canvas-field}"
    height: "26px"
  radio-card:
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "12px"
  radio-card-selected:
    backgroundColor: "{colors.action-tint}"
    textColor: "{colors.action-text}"
  summary-block:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "10px 12px"
  badge-level-manager:
    backgroundColor: "{colors.action-tint}"
    textColor: "{colors.action-text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
---

# Design System: Slate Operations

## Overview

**Creative North Star: "The Themeable Slate"**

The product name is **Slate Operations**; the short form **Slate Ops** appears only where space is tight, such as the mobile header. The name sets no visual identity: "Slate" is also the default look. Slate Operations has no fixed identity. It is a slate that each organization themes. The owner picks one look for the whole organization in Manage > Organization > Organization look, and each person then picks System (the device's color mode), Light, or Dark. There are three looks, each with a light and a dark mode: **Slate** (the default), **Whiteboard**, and **Stockroom**. A look changes color, type, materials, shapes, and motion. It never changes layout, behavior, or words. The Sandbox is where the looks differ most: the owner's own departments and modules, drawn large as an ERD-style canvas, in the look the owner chose.

The system is built as a token contract plus a short list of named skin places. `frontend/src/app/globals.css` defines the contract and the Slate values on `:root` and `.dark`. Each other look lives in `frontend/src/app/themes/<look>.css`. It overrides the same token names on `:root[data-theme="<look>"]` and adds a few rules on the skin places. `[data-theme-preview="<look>"]` scopes a look's tokens to one element, for the look picker. The frontmatter above mirrors Slate light only, as a machine-readable default. The stylesheets are normative for every look and mode. When the two disagree, the stylesheets win.

Density is calm and practical: 14px body text, 36px buttons, hairline rules, and one action color. The system refuses one brand world imposed on every business. It also refuses the grey template that looks like nobody's business. The three looks answer both: Slate is a quiet, familiar default, and the other two are workplace materials that a Philippine MSME back office knows (a planning whiteboard, steel shelving and kraft boxes).

**Key Characteristics:**

- One markup and one set of words for every look; the look is tokens plus skin places.
- Four signals with one meaning each: action, flow, warn, danger.
- Department identity color is always beside the department name, never alone.
- Every look passes WCAG AA in light and dark, checked by `npm run check`.
- Motion explains where things came from and went: short, directional, and token-timed per look. Reduced motion keeps fades and color but removes travel.

### The three looks

| Look            | Selector and file                 | Type (`--font-ui` / `--font-code`)      | Radius (`--radius`) | Material                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | --------------------------------- | --------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slate (default) | `:root`, `.dark` in `globals.css` | Geist / Geist Mono, Schibsted Grotesk titles | 8px            | The same look as the website and the film: calm neutral surfaces (neutral grays in dark, not blue-leaning ones), precise hairlines, flat cards with a rule edge, titles in Schibsted Grotesk. On the canvas: a 3px department-color top edge, mono field types, dashed action-blue relationships and solid handoffs with arrowheads. No page pattern and no canvas frame.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Whiteboard      | `themes/whiteboard.css`           | Atkinson Hyperlegible Next / Geist Mono | 6px                 | The planning board. The plain grey ground, Atkinson Hyperlegible Next, 6px corners, and one 28 by 2px marker line under each page title that takes no space. Sizes, edges, weights and lift are Slate's. On the canvas: faint pastel tints on department heads and module headers, neutral module bodies, Slate's 1px edges and 1.6px lines, no canvas frame. Dark is a slate chalkboard. |
| Stockroom       | `themes/stockroom.css`            | Archivo (width axis) / Geist Mono       | 2px                 | Steel shelving and warm kraft boxes. A warm grey page and sidebar, Archivo with its width axis, 2px corners, and a faint brown tint on neutral labels and module headers. Sizes, edges, weights and lift are Slate's; the light palette and warm dark follow N22. On the canvas: neutral department frames and module bodies, field types in Archivo, Slate's 1px edges and 1.6px lines, no steel bars. |

The workspace stores the organization look; each account stores its color mode, motion, and keyboard shortcut preferences. Text size and page density stay device-local. Browser storage caches the look under `slateops-org-theme`, color mode under `slateops-theme`, and reduced motion under `slateops-motion`; `public/theme-init.js` applies them before paint, then the server preferences reconcile them through `lib/appearance-preferences.ts`.

### Named Rules

**The Look-Only Rule.** A look changes color, type, materials, shapes, and motion. It never adds, removes, or reorders DOM, and it never changes a word. `frontend/tests/http/theme-parity.spec.ts` compares the element count and `textContent` across the three looks.

Correct: `[data-theme="stockroom"] [data-slot="badge"]:is([data-variant="secondary"], [data-variant="outline"]) { background-color: var(--sr-label-fill); }`

Wrong: `{theme === "stockroom" && <span>Labelled</span>}` (theme-only markup, and a new word).

**The Skin Place Rule.** A look restyles only through tokens and the named hooks. A new skin place is a shared hook that every look can use, added to the component once. The hooks are:

- **Shell:** `data-skin="page"` on `main#main-content`, `data-skin="topbar"` on the app header, and `data-slot="sidebar"`, `data-slot="sidebar-container"`, and `data-slot="sidebar-inner"` on the sidebar.
- **Type:** `data-slot="page-title"` (one per page, on its h1), `section-title` (a heading for a part of a page that is not a card), `card-title`, `empty-title`, `field-label`, and `table-head`. A hand-made title or panel without its hook does not change with the look, so use the shared component or add the hook.
- **Containers:** `data-slot="card"`, `card-header`, `dialog-content`, `sheet-content`, and `dropdown-menu-content`.
- **Controls:** `data-slot="button"` (with `data-variant` and `data-size`), `input`, `select`, and `textarea`.
- **Status and navigation:** `data-slot="badge"` (with `data-variant`), `alert` (with `data-variant`), `tabs-list`, and `tabs-trigger` (with `data-active`).
- **Tables:** `data-slot="table-body"`, `table-row`, `table-cell`, and `table-head`.
- **Canvas:** `data-skin="canvas-frame"`; on cells `data-sandbox-kind`, `data-sandbox-body`, `data-sandbox-part`, `data-sandbox-line`, and `data-sandbox-edge-kind`; state attributes `data-selected`, `data-feedback`, `data-sandbox-pressed`, and `data-trace`.

Correct: `[data-theme="stockroom"] .sandbox-ui svg [data-sandbox-part="field-type"] { font-family: var(--font-ui), sans-serif; }`

Wrong: `<Card className={theme === "whiteboard" ? "shadow-lg border-0" : ""}>` (a class switched per look).

**The Full Dark Rule.** Every token that a look's light block sets, its dark block sets too. The light block outranks Slate's `.dark` block, so a missing dark value leaks the light value into dark mode. The contrast guard fails on a missing token.

Correct: `--sr-kraft` is set in both `:root[data-theme="stockroom"]` and `.dark[data-theme="stockroom"]`.

Wrong: a look sets `--canvas-module-fill` in light only, and dark mode shows a white card on a dark canvas.

**The Add-Only Skin Rule.** The look stylesheets are unlayered CSS, so a skin rule beats every Tailwind utility, including a call site's own class. A property that an instance may override (card edge and lift, outline-button edge and ink, radius, text ink, fill) therefore comes from a token that the base class reads: `--card-edge`, `--card-lift`, `--button-edge`, `--button-ink`, `--data-ink`, `--radius`. An unlayered skin rule only adds what no instance sets: pseudo-elements, page and canvas patterns, border widths and styles, and type (width, weight, tracking, face).

Correct: the Whiteboard block sets `--button-edge: var(--rule)`, and the outline variant reads it. A call site's `border-danger-rule` still wins.

Wrong: `[data-theme="stockroom"] [data-slot="button"][data-variant="outline"] { border-color: var(--action); color: var(--action); }` (every outline button turns blue, and no call site can change it back).

**The Advanced Last Rule.** A panel shows the controls that its common task needs. Every other control goes in one closed **Advanced** block (`AdvancedSection`), the last block of the panel. Advanced remembers its state for each viewer, and when closed its header counts the controls whose value differs from the default ("Advanced · 2 set"). An error inside a closed Advanced block opens it for that render (`forceOpen`) without storing the choice, so the person sees the field that failed. Lifecycle actions (Close, Reopen, Delete, Delete forever) always live in Advanced. A control that applies only in one case appears only in that case.

Correct: The module panel shows the name, the field list, and "Add field", then "Advanced · 1 set" (closed).

Wrong: The module panel opens with "Close module" above "Move module to department", "Record title field", and the field list.

**The Four Moments Rule.** Every action gives feedback before (a risky action states its consequence in one line, and a disabled control states why), during (the control shows its pending label and keeps its width; only the affected item locks), and after, through the lowest channel the person can see: inline when the result is visible, a toast (with Undo when the action can be undone) when it is not, a dialog only before an action that cannot be undone or that changes the live workspace, and a page alert only for a blocking state. Errors appear next to the control that failed, or inside the open dialog.

Correct: Deleting a department removes it from the list and shows the toast "Department deleted · Undo".

Wrong: Renaming a module shows the page alert "Products saved in the design.", which stays until another message replaces it.

**The Few Words Rule.** A label has three words or fewer. A helper line is one sentence of twelve words or fewer, and only for a consequence, a limit, or an error. A sentence that explains how to use a control means the control needs fixing. A fact appears in one place. Numbers, marks, and state chips replace sentences, and guidance for a first visit lives in empty states and the Help drawer.

Correct: An automation rule with no conditions shows "Always".

Wrong: "No condition filter is configured." shown twice, once in the flow and once in the summary.

**The One Selection Rule.** Selection reads the same everywhere in the Sandbox: the selected row or step takes the selected ink tint (`bg-tint-selected`) and hover the hover tint (`bg-tint-hover`), with no blue edge or ring. Where a selection links two panels, the settings section adds a thin `--ink-muted` rule. Blue stays for focus rings and primary actions.

Correct: Condition 1 in the flow is tinted, and its settings block has a thin grey rule.

Wrong: the flow card has a blue border and the settings block a blue ring.

**The Kept Edits Rule.** Edits that wait for an explicit Save belong to the page, not to the panel that shows them. Moving between sections, Back, and Forward keep them; leaving the page asks Save, Discard, or Stay; a reload keeps them in session storage and offers them back once with "Restore unsaved changes?" (Restore, Discard). While that prompt waits, Review & Publish waits, so nothing is typed over the kept edits; the prompt's Discard has Undo, which offers them again. If newer edits already exist, they stay editable and Restore waits until they are saved or discarded; the kept edits keep their stored copy meanwhile. Each unsaved item carries one warning badge in its list, "Unsaved", or "Incomplete" when Save will refuse it. Ctrl+S (Cmd+S) saves.

Correct: Back from a dialog to Build keeps the edit; the chip reads unsaved changes; returning shows it.

Wrong: Back unmounts the editor and the edit is gone, with the chip back at "Saved".

**The Tree Keys Rule.** A hierarchy that people edit (the Sandbox Structure outline) is a WAI-ARIA tree: one Tab stop, Up and Down move, Right opens or goes to the first child, Left closes or goes to the parent, Home and End, a letter jumps to the next name, Enter selects, F2 renames, and the context-menu key opens the item's actions. "Add …" rows are items in the tree, not extra Tab stops. Only the selected item is `aria-selected`; "Closed" is the item's description, not part of its name.

Correct: Tab lands on the selected module; ArrowDown reaches its first field; "e" jumps to Equipment.

Wrong: Tab walks through every department, module, field, and "Add field" button.

**The Read-Only Is Text Rule.** A value that is fixed after save, or that only someone else can change, shows as text on a sunken block: the label, the value, and the description that the choice had. A disabled control is different: the viewer could use it, but not now or not with this role, so it stays focusable and says why through `DisabledReason`. The two never look the same.

Correct: Channel settings shows "Who can use this channel: Department · Sales" (with the Sales mark) on a sunken block, and the scope description under it.

Wrong: Channel settings shows the two scope radio cards greyed out, so the viewer looks for a way to turn them on.

**The Same Answer Rule.** A resource that the viewer cannot read gets one state, whether it exists or not: one title, one line, and one recovery action. Nothing on the page (the header, a member count, a request-to-join action) confirms that it exists.

Correct: an unknown id and a private channel both show "This conversation is not available." and "It may have been removed, or you may not have access.", with "Try again".

Wrong: a private channel shows "You need access to #payroll" and a Request access button.

**The page pass (pattern kit).** To bring a workspace page to these rules, take its panels one at a time, with the Sandbox as the worked example (`docs/specs/sandbox-ui-ux-pass.md`):

1. Inventory every control and helper line per panel and selection state, and measure helper words and default-visible controls with one script on fixed data before you change anything.
2. Classify each control as essential, conditional (shown only in its case), menu, or Advanced; lifecycle actions go to Advanced.
3. Give every data-changing action its four moments: a consequence or a disabled reason before, a pending label during, the lowest visible channel after, and the error beside the control or in the open dialog.
4. Cut every helper sentence that explains a control, repeats a fact, or restates a heading; move first-visit guidance to the empty state.
5. Reuse the shared parts: `AdvancedSection`, `DisabledReason`, the segmented `ToggleGroup`, the Button pending label, Cancel-first dialog footers, `DialogCloseButton` for large dialogs only, and ink-tint row states (`bg-tint-hover`, `bg-tint-selected`).
6. Apply the Still Page Rule on desktop and keep phones scrolling; give a phone a list-or-detail view with Back where a desktop shows panels side by side.
7. Verify at 1440 and 390, light and dark, in all three looks; add one HTTP journey per criterion and a 390 sweep; measure again on the same data.

Correct: History's kind filter becomes one select, Delete version moves into Advanced in danger ink with "Published versions are kept." as its disabled reason, and Restore shows "Draft restored · checkpoint saved".

Wrong: History keeps four filter toggles, adds an Advanced block per version row, and confirms a label edit with a page alert.

## Colors

The palette is a set of semantic roles, not a hue list. Each look supplies its own values for the same names in light and dark. Prose below names tokens; the values live in the stylesheets.

### Primary

- **Action** (`--action`, with `--action-ink`, `--action-text`, `--action-tint`): the one color that acts. It fills primary buttons, draws focus (`--focus`), marks the active navigation item (`--action-text`, weight 600), traces hovered canvas lines, draws the minimap viewport, and fills the shell's unread count pill. `--action-text` is the text-safe shade for links and active labels on a surface. `--action-tint` is a quiet fill for drop targets, selected states, and the one tinted level chip (Manager).

### Secondary

- **Flow** (`--flow`, with `-ink`, `-text`, `-tint`, `-rule`): movement and success. Success chips, success notices, and published states use it. It is never a button fill.

### Tertiary

- **Warn** (`--warn`, with `-ink`, `-text`, `-tint`, `-rule`): asks for attention. Warning chips and notices, and a module that is moving on the canvas (`--canvas-moving`), use it.
- **Danger** (`--danger`, with `-ink`, `-text`, `-tint`, `-rule`): destructive actions and errors only. Destructive buttons fill with `--danger`; error notices use `--danger-tint` with a `--danger-rule` border.

### Neutral

- **Ground** (`--ground`): the page behind everything; also the stripe on alternate field rows.
- **Surface family** (`--surface`, `--surface-raised`, `--surface-overlay`, `--surface-sunken`, `--surface-hover`): cards and inputs, popovers and menus, tab rails and secondary fills, and menu highlights.
- **Dark elevation ladder** (every look): `--surface-sunken` < `--surface` < `--surface-raised` <= `--surface-overlay`, each step lighter. A sunken well (a field, a tab rail) is the darkest step, darker than the card and distinct from the ground, so it reads as a recess. `--surface-raised` fills popovers and menus; `--surface-overlay` is the top step for a surface that must stand above menus. Dialogs, sheets, and toasts take the card fill (`bg-card`), so a panel matches the page's cards rather than glowing above them. In light mode every one of these fills stays at or under `#f9fafb`, and depth comes from shadow. In Slate dark the secondary button fills with `--surface-hover`, a step up from the card, because the sunken fill is now darker than the ground. The contrast guard checks the ladder in every dark look (`tooling/check-theme-contrast.mjs`).
- **No white in light mode** (Human Owner, 2026-11-13): no light fill is brighter than `#f9fafb`, in every look. Cards are off-white on a darker ground, popovers a step lighter than cards. The ground and the signal tints are never lighter than the card. The contrast guard (`tooling/check-theme-contrast.mjs`) enforces it.
- **Hover and selected tints** (`--tint-hover`, `--tint-selected`): rows, list items, and quiet controls (ghost and outline buttons, toggles, icon buttons) hover with `--ink` at `--tint-hover` over whatever fill is under them (`bg-tint-hover`), and take `--tint-selected` when selected or open (`bg-tint-selected`). The shares are 10% and 18% in light (Whiteboard 10% and 19%) and 9% and 14% in dark, and all looks share them. A control with its own fill (an outline or secondary button, the sunken Search button, a highlighted day) takes `over-tint-hover`, which lays the tint over that fill, so it darkens a step and keeps its fill. A selected or open state uses a state variant (`aria-current`, `aria-pressed`, `aria-expanded`, `data-[state=selected]`), so it holds under the pointer. Menus highlight with `--accent`, and the sidebar with `--sidebar-accent`. In every mode each hover is at least 1.2:1 against the fill under it and each selected fill at least 1.4:1; `--ink-muted` keeps AA on them. In light mode a hover always darkens: no lighter "pearl" hover. Never hover with the sunken fill: it is a resting fill, and on the ground it is almost the same color.
  Correct: `<li className="hover:bg-tint-hover">` (a clear step on the card, the ground, or a well).
  Wrong: `<li className="hover:bg-muted">` (the sunken fill: about 1.09:1 on the Slate light ground, so the hover is not seen).
- **Ink** (`--ink`, `--ink-muted`): body text and secondary text. `--ink-muted` passes AA on ground, surface, and the sunken fill in every look.
- **Data ink** (`--data-ink`): the text that people type into an input. It is `--ink` in every look. Input and Textarea read it. Table cells stay `--ink` on purpose, so stored data never looks like a link.
- **Outline button material** (`--button-edge`, `--button-ink`): the outline button's border and text. Inside `slim-ui`, every look shares the quiet button: no visible edge, the sunken fill (the hover fill in dark). Outside it, Slate and Stockroom use `--rule-strong` for the edge and the foreground for the ink; Whiteboard uses `--rule` for a quieter hairline edge and ink text.
- **Rules** (`--rule`, `--rule-strong`): hairline borders and dividers. The Sandbox raises its borders to `--rule-strong` (`.sandbox-ui`).
- **Control edge** (`--control-edge`): input and control borders, 3:1 against surface and ground.

### Canvas skin

The canvas has its own layer so a look can restyle the Sandbox without new markup: `--canvas-background`, `--canvas-grid`, `--canvas-grid-major`; departments (`--canvas-dept-fill`, `--canvas-dept-frame`, `--canvas-dept-ink` for the count, `--canvas-dept-name` for the name: `--ink` in all three looks); module cards (`--canvas-module-fill`, `--canvas-module-frame`, `--canvas-module-ink`); field rows (`--canvas-row-rule`, `--canvas-row-stripe`, `--canvas-field-ink` for field names, `--canvas-type-ink` for type labels); lines (`--canvas-edge`); and line labels (`--canvas-label-fill`, `--canvas-label-frame`, `--canvas-label-ink`). In Slate these are aliases of the neutrals. Whiteboard and Stockroom keep Slate's sizes, edges, weights, and lift, and change only colors, corners, and subtle head tints. `--canvas-field-ink` is `--canvas-module-ink` in every look.

### Department identity

Four identity colors per look (`--dept-1` to `--dept-4`), cycled in department order. Each department also has four fills:

| Token             | Fills                 | Slate                  | Whiteboard                  | Stockroom                    |
| ----------------- | --------------------- | ---------------------- | --------------------------- | ---------------------------- |
| `--dept-n`        | identity mark         | identity hue           | pastel marker hue           | identity hue                 |
| `--dept-n-band`   | department head       | `--canvas-dept-fill`   | faint pastel tint           | `--canvas-dept-fill`         |
| `--dept-n-card`   | module header         | `--canvas-module-fill` | faint pastel tint           | faint kraft tint             |
| `--dept-n-sheet`  | department frame body | `--canvas-dept-fill`   | `--canvas-dept-fill`        | `--canvas-dept-fill`         |
| `--dept-n-module` | module body           | `--canvas-module-fill` | `--canvas-module-fill`      | `--canvas-module-fill`       |
| `--dept-n-stripe` | alternate field rows  | `--canvas-row-stripe`  | `--canvas-module-fill`      | `--canvas-row-stripe`        |

Slate and Stockroom stripe alternate field rows; Whiteboard sets the stripe equal to the module body, so its rows are divided by `--canvas-row-rule` only.

**The Same Department Rule.** Department color is meaning: it tells an owner which department a table belongs to. Every look keeps Slate's hue order (1 violet, 2 teal, 3 amber, 4 rose) and changes only lightness and strength for its material: marker pastels in Whiteboard, muted paint on steel in Stockroom.

Correct: Whiteboard's `--dept-2` is a teal marker pastel (`#8fcfc6`), so Commerce stays teal-family in every look.

Wrong: Whiteboard's `--dept-2` is lavender, so Commerce is teal in Slate and lavender on the board.

**Outside the canvas.** `DepartmentMark` (`components/systems/shared/components/department-mark.tsx`) is the canvas identity mark at 8px: a small square with the extra-small corner, filled with `--dept-n` by the department's canvas position, so a department has the same color in the Sandbox and in OpenComms. It is `aria-hidden`, and the department name follows it as text. OpenComms shows it in category rows of the conversation list and, through `DepartmentName`, in the channel scope label, the Access summary, and the grants list; `DepartmentList` gives each of a person's departments its mark in the member panel, the channel's Members tab, and person rows of the grants list, in department order, with names that wrap and are never cut. A followed record has no department here, so its row shows the record's table glyph instead of a mark. Inside a native select option or a search option description, the name stands alone.

Correct: `<DepartmentName id={channel.departmentId} />` renders the mark, then "Sales".

Wrong: a category row with only a colored left edge, or a second, larger mark drawn for the same department.

**Announcement lead tint.** On a department board's announcement wall, the lead signed notice mixes the department color into the card surface (`color-mix(in oklab, var(--dept-n) 20%, var(--surface))`). The author's 40px circle uses the person's own account color and initials (`PersonAvatar`), like every other page. Company and project boards use a neutral tint (`color-mix(in oklab, var(--ink) 6%, var(--surface))`).

**People are circles, objects are squares.** `PersonAvatar` is the only component that draws a person. It uses a circle at 24, 32, 40, or 64px (the Profile page keeps 88px on desktop), first-and-last-word initials at 40% weight 600 (11px at 24px), a deterministic color (`--person-1` to `--person-8`) derived from the account ID, or a neutral `?` circle when the ID or name is missing. No silhouettes show. Photos size 40 and up request the 256px thumbnail. Status dots are 8, 8, 10, and 16px with a 2px ring in the surface color (green Online, amber Away, gray Offline). Stacks show up to 4 faces plus `+N`, overlapping 3, 5, and 6px at 24, 32, and 40px; interactive stacks overlap only from 1280px and remain 44px targets below. Organizations and groups are rounded squares (`22%` radius).

**Photos in OpenComms.** Messages, thread roots and replies, the member panel, and message search show a person's photo at 24 or 32px, with the same initials when there is no photo or the viewer may not open it. When **Show avatars** is off, none of them renders an avatar, so no photo is read.

**Announcement post actions.** Every post on the wall (lead notice, closed or open recent post, and collapsed or expanded headline row) shows one `More post actions` (`...`) button, sibling to a headline's toggle. No separate `Edit` button renders. Actions appear in order when allowed: `Edit`, `Pin to top` or `Unpin`, `Copy link`, `Edit history`, a separator, then `Unpublish`, `Archive` or `Restore`, and `Delete draft`.

### Look-private tokens

A look may define private material tokens for its own skin rules: `--sr-kraft`, `--sr-label-fill`, and `--sr-label-ink` (Stockroom label detail). They follow The Full Dark Rule. Components never read them; a component reads only contract tokens.

### Aliases

The shadcn names (`--primary`, `--card`, `--muted`, `--border`, `--input`, `--ring`, `--destructive`, `--success`, `--warning`, and others) are aliases of the semantic tokens and are set once in `globals.css`. A look sets semantic tokens, not aliases. The observed exception is the sidebar pair: Whiteboard sets `--sidebar`, and Stockroom sets `--sidebar` and `--sidebar-accent`. The chart series (`--chart-1` to `--chart-5`) are Slate's in every look; no look overrides them.

### Named Rules

**The One Meaning Rule.** Each signal has one meaning: action acts, flow shows movement and success, warn asks for attention, danger marks destructive actions and errors. A color never takes a second job.

Correct: a "Published" chip uses `Badge variant="success"` (`--flow-tint` and `--flow-text`).

Wrong: a primary button filled with `--flow` because the look "feels green", or a success chip in `--action-tint`.

**The Thirty Degree Rule.** In every look and mode, the warn hue is at least 30° from the danger hue, and `--action` has at least 1.5:1 contrast against `--ink`. The first keeps amber from reading as red; the second keeps links and buttons distinct from body text. `frontend/tooling/check-theme-contrast.mjs` enforces both.

Correct: each look sets `--action` to a blue that is separate from its `--ink`.

Wrong: a look sets `--action` to its body `--ink`, so a link looks like body text.

**The Name Beside Color Rule.** A department identity color never carries meaning alone. It is always shown beside the department name, as a mark, a band, or a card header.

One exception, for dense rows: an Access People row may show a person's department marks with a count ("■■■ 3") when the names are in the row's accessible text and in the person sheet one click away. A single department still shows its name.

A second exception, for calendar month cells (Boards BR53, BR54): an item carries its calendar's mark without the calendar's name beside it. A timed event has a 3px rule in the color, an all-day event a tinted pill, a record source an outlined chip, and a card due date a dashed outlined chip with "Due" before the title. The name stands beside the color everywhere else: in the calendar list (the rail, or the Calendars popover below 1440px), in the item's accessible name and tooltip, and in the event sheet one click away. Titles stay in ink, never in the color.

A third exception, for Gantt bars (Boards BR74): a bar carries its card's first label color without the label's name beside it. The name stands beside the color in the legend at the top of the chart, in the bar's accessible name and tooltip ("Update the Q4 price list, Pricing, Sep 1 to Sep 30"), and in the card sheet one click away.

Correct: the module header shows the `--dept-n` mark, then the module name, in the department's frame under its named head.

Correct: a month cell shows "Stock count 9:00" on Sales's 3px rule; its accessible name is "Stock count, 9:00 AM, Sales announcements"; the calendar list shows the Sales mark beside "Sales announcements".

Wrong: a legend that says "purple = Commerce" and cards with only a purple edge.

Wrong: a month view with colored chips, no calendar list, and accessible names without the calendar, so a viewer learns the colors from a legend.

**The AA Everywhere Rule.** Every text pair is at least 4.5:1, and focus rings and control borders are at least 3:1, in all six look modes. The guard also checks `--data-ink` on card and background, `--button-ink` on card, and the canvas pairs: module ink, type ink, field ink, and line label ink on their fills; department ink on each `--dept-n-band`; module ink on each `--dept-n-card`; and field ink and type ink on each `--dept-n-module` and `--dept-n-stripe`.

Correct: adding a canvas text token also adds its pair to `PAIRS` in `check-theme-contrast.mjs`.

Wrong: a new chip tint that is checked only in Slate light.

## Typography

**UI Font:** `--font-ui`, which each look sets. Slate uses Geist; Whiteboard uses Atkinson Hyperlegible Next; Stockroom uses Archivo with its width axis.
**Code Font:** `--font-code`. Geist Mono in Slate, Whiteboard and Stockroom.
**Display Font:** `--font-display`, which each look sets. Slate uses Schibsted Grotesk (700 and 800) for page titles, other `h1` headings, and canvas department names, the same face the website and the film use for headings. The other looks set it to their UI font.

**Character:** Slate reads as a precise, familiar product sans with a firm grotesk for titles. Each other look changes the face and the width, not the hierarchy. Faces load without preload, so a browser fetches a face only when rendered text uses it, and Slate pages load none of the look faces. Canvas lettering follows `--font-ui`; department names follow `--font-display`, and field types follow `--font-code` (`--font-ui` in Stockroom).

### Hierarchy

- **Headline** (`--font-display`, 700, 24px, 30px from 640px up, line height 1.25, -0.025em): page titles only, through `PageHeader` (`data-slot="page-title"`). One per page. The two other uses are the signed-out home title (36px, 48px from 1024px, line height 1.1, with the same hook) and the lead announcement title on the Boards Posts wall (`--font-display`, 700, 24px on phones and 30px from 640px up, line height 1.2, -0.025em).
- **Title Large** (600, 18px, 28px line, tight tracking): section headings inside a page, such as "Organization look" (`data-slot="section-title"`).
- **Title** (600, 16px): card titles (`data-slot="card-title"`).
- **Body** (400, 14px, 20px line; descriptions use a 24px line and a 672px maximum width): the default text size for content, tables, and descriptions.
- **Control** (500, 14px): buttons, tabs, field labels, table heads.
- **Label** (500, 12px, 16px line): chips, the canvas key, list footers, and small meta text.
- **Canvas** (13px bold for table names, 12px regular for field names and types): module cards on the canvas.

### Skin places for type

- Whiteboard and Stockroom keep Slate's weights, widths, and tracking for every heading, label, button, chip, and table head; only the font face they set through `--font-ui` differs. Stockroom page titles keep normal case.

### Named Rules

**The Case Stays Rule.** A case transform is allowed only on page titles. Field labels, chips, table heads, and card titles can show names that people typed, so they keep their case. A look uses width, weight, and tracking to carry its label style instead.

Correct: a look that wants capitals sets `text-transform: uppercase` on `[data-slot="page-title"]` only; Slate, Whiteboard and Stockroom set none.

Wrong: `[data-theme="stockroom"] [data-slot="table-head"] { text-transform: uppercase; }` (a column named "iPhone SKU" becomes "IPHONE SKU").

**The Words Stay Rule.** A look never changes the words in the DOM. `textContent` ignores `text-transform`, so the parity test compares words, not how a look displays them.

Correct: the DOM holds "Sandbox"; a look may render it in capitals with `text-transform` and the DOM still holds "Sandbox".

Wrong: Stockroom renders the string "SANDBOX" or "Shelf: Sandbox".

## Layout

The app shell is the same in every look. A resizable sidebar holds the workspaces and their sections: 240px by default, 220px to 360px, collapsible to a 3.5rem rail (56px at 100% text) that scales with the text size, like the width. The resize separator keeps its keyboard control (arrows, Home and End for the ends) and draws a 4px handle on hover and focus; a double-click resets the default. The sidebar shows from 1024px; below 1024px it is a 288px drawer. A sticky 56px header row holds the breadcrumbs: Workspace › workspace › section. Phones drop the Workspace root so the crumbs that change stay readable. Each route sets its own browser title (`Sandbox | Slate Operations`).

The main region pads 16px on phones and 20px by 28px from 640px up. Manage uses a tighter 12px vertical pad; OpenComms and Access fill the full height. Profile and Account settings set their own frame: Profile cancels the padding so its band spans the content area, and Account settings keeps a 12px vertical pad from 1280px, as Manage does. The shell has no branch for either. `PageHeader` stacks the title, description, and actions on phones and puts the actions on the right from 640px up, with 28px below.

The rhythm is a 4px base: 8px and 12px gaps inside groups, 16px between groups, 20px card padding, 28px between the page header and content. Padding, margin, gap, and space utilities stay on that grid: whole Tailwind steps only (1, 2, 3, 4, and so on), never the half steps 0.5, 1.5, 2.5, or 3.5. The ESLint rule `slateops/spacing-scale` (`frontend/eslint-rules/spacing-scale.mts`) enforces it across `frontend/src`. The one allowlisted exception is the Badge's 2px vertical padding (`py-0.5` in `badge.tsx`). A control whose height came from half-step padding takes an explicit `h-*` or `min-h-*` instead, so the 28px, 32px, and 44px sizes hold. Access › People loads rows as the reader scrolls (Infinite lists, below). Search, Files, Import validation, Notifications, Sandbox versions, the Boards lists, the Manage lists, OpenComms search, and OpenView record lists, groups, and records widgets load rows on scroll in the same way.

**The Still Page Rule.** On desktop (1280px and wider) a workspace page fills the viewport and never scrolls; its panels do. The shell header, the page header, and the footer line stay in place, and each panel (canvas, Structure, Properties, a section body) scrolls on its own. Scroll panels are `relative`, so screen-reader text inside them cannot stretch the page. Phones and tablets scroll the page. The Sandbox, Access (People, Groups, Security), Manage, Profile, and Account settings follow it now; inside a still page any panel, card, or list may scroll on its own with the quiet scrollbar. The other workspaces follow it when their pass comes.

**The Quiet Scrollbar Rule.** Every scroll area uses a 4px thumb in an 8px lane with no track, tinted from `--ink-muted`; under the pointer it widens to 6px and darkens, in every look (Firefox draws its standard thin bar, which cannot be narrower). It is never hidden: it is the only cue that a panel has more below the fold. The sidebar tints its thumb with `--sidebar-muted`.

Targets stay reachable: below 1280px, sidebar and drawer rows are at least 44px tall; from 1280px the sidebar takes the slim sizes (Navigation). Below 640px, shell buttons and inputs are at least 44px. In the Sandbox and its dialogs, controls are at least 44px below 1280px, and inline toggles inside a list row keep 24px so rows keep one rhythm. Breadcrumb links keep a 24px target.

**The Sandbox.** The canvas owns at least 65% of the work area. One right workbench switches between Structure and Properties. Creation actions sit in three places: the canvas toolbar ("Add department", its first control; icon-only with that accessible name below 640px), the element bar of the selected or pointed element (Sandbox canvas, below), and the "Add …" items of the Structure tree. Properties holds no create buttons. Each create control opens the entry (name; for a field also the type, Required, and Choices for a Choice list) or Connect, as a popover anchored to that control from 768px up and as a bottom sheet below. Right-click or long-press on a department, module, or field on the canvas opens the same item menu as the Structure tree; a module's menu adds "Connect…". Narrow screens switch among Canvas, Structure, and Properties as tabs. The canvas snaps to a 24px unit and shows a dot grid (minor dots every 24px, major dots every 120px, each dot on a snap point). It scales uniformly from 50% to 150%; the floor keeps field text readable, and the minimap shows what does not fit. There is no overview level: every zoom shows the same tables with their fields. The canvas and Properties always open on the same item: with no link, Build selects the first module of the busiest department (the most modules and lines, `openingModuleId`), and the canvas opens at 100% on the selected item's department, lifting it when the selected table would sit below the fold; if the department is wider than the view, it shows the selected table whole, with the department's left edge when it fits. Fit shows the whole design and never zooms past 100%. When Fit reaches the floor, or a trace is pinned, a small notice bar at the top of the canvas says so, with Dismiss or Clear. The minimap sits bottom right from 640px up; the Key sits bottom left at every width. Below 768px, while an element bar is pinned to the bottom of the canvas, both sit 8px above the pinned bar, so the bar never covers them.

**OpenComms.** The workspace fills the main region with panes that scroll on their own (`comms-layout.tsx`, `use-comms-panel-layout.ts`). A connection problem or a refresh adds one line above them (32px from 1280px, 44px below); a live connection adds none. The conversation list starts with a Find field, then Inbox, Threads and Activity as one-line rows; every row is 32px from 1280px and 44px below, and its actions button shows on hover or focus, and always on a phone. From 768px up, the conversation list and the conversation sit side by side with a resize handle; below 768px a phone shows the list or the conversation, and the conversation header has a Back button to the list. From 1280px up, the members, thread, or record pane opens as a third resizable pane; below 1280px it opens as a dialog. The list is at least 200px; the conversation keeps a minimum of 280px to 360px, by the space there is; members take 200px to 360px; a thread or record takes 320px to 560px. Each person's pane widths are saved with their preferences. Inside OpenComms, a button that is not one of the shared controls is at least 24px, and at least 44px below 640px.

## Elevation & Depth

The system is a hybrid: tonal layering first, and one lift that every look shares from `globals.css`. Every lift is three layers: an inset top catch-light (`inset 0 1px 0 var(--edge-highlight)`), a tight contact shadow, and a soft ambient shadow. Five tokens carry depth: `--lift` (resting), `--lift-raised` (popovers and raised cards), `--lift-overlay` (dialogs, sheets, toasts), `--lift-filter` (the SVG `drop-shadow` form of the raised lift, for canvas nodes), and `--card-lift` (a card's own material). `--edge-highlight` is transparent in light (matte) and 8% white in dark. Dark modes deepen the same shadows with black instead of tinted ink. Looks do not set lift tokens. Tailwind maps `shadow-xs` and `shadow-sm` to `--lift`, `shadow-md` to `--lift-raised`, and `shadow-lg` up to `--lift-overlay`.

The veil behind a dialog or sheet is `--scrim` (`bg-scrim`): 20% black in every look and mode, so opening one always darkens the page and never brightens it.

### Shadow Vocabulary

- **Every look:** a soft ambient lift from `globals.css`. Cards are flat in light and take the top catch-light in dark, with a `--rule` edge. Popovers take `--lift-raised`; dialogs and sheets take `--lift-overlay`; canvas nodes use `--lift-filter`. Every Tailwind shadow step maps to a lift token, so no component draws a shadow that its look did not set.

Exact shadow values live in `globals.css`; no look sets its own canvas shadow.

### Named Rules

**The Card Material Rule.** A look may change a card's material only through the color tokens `--card-edge` and `--card-lift`, never by overriding Card. A card's own border or ring class then still wins. Every look leaves both unset and takes Slate's `--border` edge and resting lift.

Correct: `Card` reads `border-card-edge` and `shadow-card`; no look rule targets `[data-slot="card"]`.

Wrong: `[data-theme="whiteboard"] [data-slot="card"] { border: 0; box-shadow: ...; }`

**The Ledge Not Block Rule.** A zero-blur lift layer is a vertical ledge of at most 2px. It is at low opacity under a soft shadow. It never offsets sideways and never becomes a block shadow.

Correct: `--lift-filter: drop-shadow(0 2px 3px rgb(16 24 40 / 0.06)) drop-shadow(0 8px 18px rgb(16 24 40 / 0.12));` (Slate, shared by every look).

Wrong: `--lift: 4px 4px 0 var(--ink);`

**The Selection Lifts Rule.** On the canvas, state lift belongs to selection: the selected department or module takes `--lift-filter` and a heavier stroke. A resting node has no lift in any look. Hovering a module or a line traces its connections: the rest dims to 35% opacity in 150ms, the traced lines turn `--action` at 2px, and nothing moves. A pinned cell ("Show on canvas") traces the same way whenever nothing is hovered. Clear, or a click on empty canvas, removes the trace.

Correct: `.sandbox-ui :is([data-sandbox-node], [data-sandbox-edge])[data-trace="dim"] { opacity: 0.35; }`

Wrong: hover scales the table up or slides the connected tables toward it.

## Shapes

Corners come from `--radius` and two steps above it, set per look: `--radius` (controls), `--radius-container` (cards, menus, popovers), `--radius-overlay` (dialogs, sheets, toasts), and `--radius-min` (the floor for a tight child). Slate is 8, 12, 16 and 4px; Whiteboard 6, 8, 12 and 4px; Stockroom 2, 2, 2 and 1px. The utilities are `rounded-container`, `rounded-overlay`, and `rounded-concentric`.

**Concentric corners.** A child inside a padded parent takes the parent's radius minus the gap between them, never under `--radius-min`: `border-radius: max(var(--radius-min), calc(var(--r-parent) - var(--r-inset)))`. Set `--r-parent` and `--r-inset` on the child or an ancestor (`rounded-concentric [--r-parent:var(--radius-container)] [--r-inset:4px]`). Menu items inside a menu, tab pills inside the rail, the Sandbox element bar's buttons, and nested cards use it. Inputs and buttons inside a card stay at `--radius`; they are never squared off. Because the radius classes share one merge group, a call site's own `rounded-*` replaces the base class. Tailwind derives the steps: large is `--radius`, medium is 2px less, small is 4px less (and resolves to square in the 2px looks); extra large is 1.5x and 2xl is 2x `--radius`. Buttons, inputs, cards, tab rails, and notices use large; chips use medium; the active tab uses small. All corners derive from the radius tokens; no look sets a corner rule.

Borders in the interface are 1px hairlines in every look; a look changes only their color through `--rule`, `--rule-strong`, and `--control-edge`. No look sets a border width on buttons, fields, notices, dialogs, tables, cards, or the top bar.

Canvas corners derive from `--radius` in CSS (`rx` on the `data-sandbox-*` hooks): departments 1.75x (14px in Slate), modules 1.25x (10px), line labels 0.75x (6px). Stockroom sets 2px. The Sandbox uses the stronger rule. Every look uses the same strokes on the canvas:

| Part                               | Every look                           |
| ---------------------------------- | ------------------------------------ |
| Department frame (idle / selected) | 1px / 2px                            |
| Lines                              | 1.6px, arrowheads, drift when traced |
| Relationship                       | dashed (5 4), `--action`             |
| Handoff                            | solid, `--canvas-edge`               |

State strokes (selected, moving, drop target, pressed) stay heavier than idle strokes in every look. The canvas frame (`data-skin="canvas-frame"`) draws no surface of its own in any look.

The page ground (`data-skin="page"`) carries no look surface or pattern: every look paints it with its `--ground`. The Kanban board surface (`data-skin="board-surface"`) has no frame in any look.

### Named Rules

**The Dash Means Link Rule.** On the canvas, a dash carries meaning, the same meaning as on the website and in the film. A relationship line is dashed (5 4) in `--action`, and a handoff to another department is a solid `--canvas-edge` line; both end in an arrowhead at the target module. A look may change only the color, so the dash means the same thing wherever an owner sees it. CSS targets the two kinds through `data-sandbox-edge-kind`. The Key's sample lines carry the same hooks, so they always match the canvas.

Correct: one shared `5 4` dash for relationships in `globals.css`, beside a solid handoff rule.

Wrong: a look draws handoffs dashed and relationships dotted (both kinds are dashed, so a dash no longer means link).

Wrong: `[data-theme="whiteboard"] .sandbox-ui [data-sandbox-line] { stroke-dasharray: none; }` (every relationship turns solid, and the Key no longer matches the canvas).

**The Hairline Pattern Rule.** A look may draw a flat hairline pattern with CSS gradients on the canvas, when the pattern comes from the look's own material (the marker grid dots). Lines are 1px, in a quiet tint of the ground, on a regular step. The page itself carries no pattern. Photo textures, handwriting fonts, glossy gradients, and glass stay out of every look.

Correct: `[data-skin="canvas-frame"]` keeps the dot grid from the canvas color tokens at 24px steps.

Wrong: `[data-theme="whiteboard"] [data-skin="page"] { background: url(board-photo.jpg), linear-gradient(135deg, #fff, #dfe6ec); }` (a photo texture and a glossy sheen), or `backdrop-filter: blur(12px)` on a dialog.

## Motion

Motion answers what a person did; it never decorates and never makes them wait. Pages swap at once. Motion is timed by tokens that each look sets, so a look changes how things move without changing what moves.

### Tokens

`--motion-fast` (feedback and exits), `--motion-base` (routine state), `--motion-slow` (layout and authored moments), with `--ease-out` (arrivals), `--ease-in` (exits), and `--ease-in-out` (even strokes).

| Look       | fast / base / slow | Signature (after a successful Publish)                |
| ---------- | ------------------ | ----------------------------------------------------- |
| Slate      | 140 / 220 / 360ms  | none                                                  |
| Whiteboard | 110 / 180 / 320ms  | the page-title marker underline draws from the left   |
| Stockroom  | 160 / 260 / 420ms  | none                                                  |

### Navigation

- **Instant swap.** A sidebar move, crumb, or link replaces the page body at once, with no view transition. A view transition makes the page body ignore clicks while it runs and makes React hold the next navigation, so rapid moves felt stuck (measured: 380–514ms per move with the old handoff, 25–27ms without).
- **Active item.** A group's pages hang on a 1px guide line (`--sidebar-border`) that turns into the last page, as a tree line does. The current page is its label in `--action-text` at weight 600, with no fill and no bar; a closed group shows that ink on its own row, and a current top-level row on its label. The collapsed rail keeps its fill (owner, 2026-11-13).
- **Groups and panels.** Sidebar groups open and close by height over `--motion-base`, with the chevron turning; the sidebar collapses over `--motion-base`; the phone menu sheet enters over `--motion-slow` and leaves over `--motion-base`.
- **Menus, popovers, pickers and tooltips** (Human Owner, 2026-11-13). They grow from their trigger (Base UI's `--transform-origin`), starting clear at 95%, over `--motion-overlay` (`--motion-base` held to 150 to 250ms) with `--ease-out`. They leave toward the trigger 20% faster with `--ease-in`. A keyboard open, an Escape close and a focus-opened tooltip are instant, as Base UI marks them, so focus moves at once; a tooltip leaves at once. One `TooltipProvider` in the root layout groups every tooltip: the first waits 600ms, and the next one under the pointer appears at once. The `overlay-motion` utility in `globals.css` carries this; no bounce, and none under Reduce motion.
- **Segmented filters.** One raised pill per group moves to the chosen option over `--motion-base` with `--ease-in-out`: a move, not an arrival. It is Motion's shared layout (`layoutId`). Under Reduce motion it jumps.
- **Motion library.** Use Motion (`motion`) only where CSS cannot do the job: shared layout, crossfades between states, and drag physics. Render `m` components inside `MotionScope` (`components/motion-scope.tsx`), which carries Motion's features and follows Reduce motion: the Appearance switch forces it, otherwise the device decides. Load a Motion component lazily from a shared primitive, so a page that does not show one loads no Motion. The cold Comms budget (`comms-js-budget.spec.ts`) checks this.
  Correct: `const MotionSegmentedPill = React.lazy(() => import("./segmented-pill"))` with the same pill, still, as the Suspense fallback.
  Wrong: `import * as m from "motion/react-m"` at the top of `toggle-group.tsx`, so the Comms thread filter (no pill) loads Motion too.
- **Signatures.** Whiteboard's title signature (the marker underline drawing from the left) plays once when Publish succeeds (`data-signature="play"` on the Sandbox page title), never on load or navigation. Stockroom's stencil spray went with the stencil title.

### Loading

- **Frame first.** A page renders its title, description, and actions at once. Only the part that waits for data loads.
- **One pattern.** Data regions use `LoadingRegion` (`components/ui/loading-region.tsx`) with a skeleton built from `Skeleton` that matches the real layout: the same rows, panes, and heights, so nothing moves when data arrives.
- **No flash.** For the first 300ms the skeleton holds the space but stays invisible, so a fast load shows no placeholder. After that it shows for at least 300ms. Data that replaces a loading state fades in over `--motion-fast`; cached data appears at once.
- **Screen readers.** The region is `aria-busy` while it loads, and a `role="status"` label speaks only once the skeleton shows.
- **Reduced motion.** The skeleton's sheen stops (OS setting and the Appearance setting) and content appears without the fade.
- **Chrome is real, only data is a skeleton.** Titles, tabs, toolbars, search and filter controls, column headers and labels render for real and stay inert while loading. Bars stand in for fetched data only: a name, a status, a count, a date, a body. A skeleton never states data (no counts, "Showing 0", names or action words), and a permission-gated control stays hidden until the permission is known.
- **Shape follows the data.** A person is an avatar and one name bar, a status a pill or dot with its word, tags one to three chips (some rows have none), media one solid block, a paragraph several lines whose last is shorter. Rows and cards vary in width and line count, lists fill the viewport and clip at the region edge, and a table keeps its real header row.
- **Tokens.** Bars come from `Skeleton` (`react-loading-skeleton`) and the `skeleton-parts` helpers. Four tokens per look and mode set the color: `--skeleton-base` and `--skeleton-highlight` for cards and the ground, and the well pair (`data-skeleton-well`) for recessed tracks. The sheen always sits between the bar and the surface, so a bar never vanishes under the sweep, and one viewport-wide sweep moves every bar in step. `tooling/check-theme-contrast.mjs` guards both.

### Named Rules

**The Still Shell Rule.** Navigation changes the page body, never the frame around it. The sidebar, top bar, and page ground are the fixed reference that tells a person only the content changed.

**The No Choreography Rule.** Never animate a navigation. Motion belongs to the element a person acted on or to the state that changed, and it never blocks the next click.

Correct: the clicked page's label turns `--action-text` while the new page body is already in place.

Wrong: wrapping the page body in a `ViewTransition` so every sidebar click slides the page.

### Reduce motion setting

Appearance has a **Reduce motion** switch saved to the person's account and cached as `slateops-motion` in the browser. On, it sets `data-motion="reduced"` on `<html>` before first paint (`public/theme-init.js`), and every reduced-motion rule answers to that attribute as well as to the device's `prefers-reduced-motion`: the Tailwind `motion-reduce:` variant is redefined in `globals.css` to cover both, and each hand-written reduced rule has a `[data-motion="reduced"]` twin. Off, Slate Operations follows the device setting; when the device already asks for reduced motion, the page says so.

**The Signal Not Travel Rule.** Reduced motion stops glides, height changes, and signatures, but keeps the color and state changes that say something changed.

Correct: under reduced motion, the sidebar fill jumps to the new item.

Wrong: dropping the current page's ink under reduced motion, so a move gives no sign of where you are.

## Components

### Buttons

Quiet and direct. A button is text first, with a 16px icon when it helps.

- **Shape:** gently curved corners (large radius).
- **Primary:** `--action` fill, `--action-ink` text, 14px weight 500, 16px sides. Small has 12px sides and 12px text at the same height; large is 44px at every width.
- **Height:** 44px below 1280px and 32px from 1280px, on every page and at every page density. Buttons, icon buttons, inputs, and selects share it: `--control-height` in `globals.css` owns the two values and the `ui/` parts read it, so a screen sets no height, and the lint rule `slateops/control-height` refuses one. A button that is a list row is sized by its content (`h-auto`). A button inside a line, a grid row, or a card can be smaller, with the reason beside its `eslint-disable` comment.
- **Hover / Focus:** the primary and destructive fills drop to 90% opacity; secondary, outline and ghost take the hover tint (`--tint-hover`) over their own fill. Focus is a 2px `--focus` outline with a 2px offset in every look. In the Sandbox, a press adds a 10% action wash and a 1px inner outline, and color changes take 120ms.
- **Secondary / Outline / Ghost / Destructive:** secondary on the sunken fill (the hover surface in dark, where sunken is darker than the ground); outline on the card surface with a `--button-edge` border and `--button-ink` text; ghost with no fill; destructive on `--danger`. Disabled is 50% opacity with no pointer events.
- **Looks:** All looks keep Slate's 600 button weight and normal width. Inside `slim-ui`, every look shares the quiet outline button (no visible edge, sunken fill); outside it, the look's `--button-edge` and `--button-ink` colors apply.

**The Primary Button Rules** (Human Owner, 2026-11-14). Every primary and destructive button:

1. **Tap area.** On a touch screen (`pointer: coarse`) a transparent `::after` makes the target at least 44px tall and 4px wider on each side; the button itself keeps its size (`ui/button.tsx`). A mouse gets no `::after`: it would reach past the button and widen a scrolling list. Below 1280px the 44px floor holds anyway.
2. **Says the action.** The label is a verb and its object, at most four words, named by the result: "Save view", "Delete file forever", "Send invitation". Never a bare "OK", "Done", "Continue", "Submit", "Save", "Yes" or "Confirm". "Try again" stays on error recovery.
3. **Cancel is ghost.** A Cancel beside a primary is the ghost variant, first in the footer, so the eye lands on the primary.
4. **Busy keeps its place.** A running action uses `pending` with `pendingLabel` ("Saving…"): the button keeps its width and color, says it is busy (`aria-busy`), and ignores every click, also a form's Enter submit. Busy outranks `disabled`, and busy is never a disabled reason.
5. **Visible focus.** Keyboard focus is a 2px `--focus` outline with a 2px offset; a busy button keeps the focus unless its form disables a whole fieldset.
6. **Disabled says why.** A primary that cannot run is wrapped in `DisabledReason` with one short sentence that says what is missing: "No changes to save.", "Choose a record to link first." A wait reads "Wait for … to load." or "Wait for … to finish." The reason is the button's accessible description and opens on hover, focus and tap. A blocked button stays focusable and fades only its fill and text, so its focus ring keeps full strength. Dismiss buttons beside a primary ("Cancel", "Keep editing", "Stay", "Back to Build") are ghost.

Correct: `<DisabledReason stable reason={count ? null : "No changes to save."}><Button pending={saving} pendingLabel="Saving…">Save profile</Button></DisabledReason>`
Wrong: `<Button disabled={saving || !count}>{saving ? "Saving…" : "Save"}</Button>` (the width jumps, the reason is hidden, and "Save" names no object).

**The Confirmation Rules** (Human Owner, 2026-12-23). Every modal that asks before an action. `ConfirmDialog` and `DiscardChangesDialog` (`ui/confirm-dialog.tsx`) own rules 3 to 5; a screen gives the words and the action. Only a question with content of its own (for example a one-time secret) uses `ui/alert-dialog.tsx`:

1. **Title: verb and noun.** "Delete group?", "Archive stage?". The title does not hold the item's name.
2. **Body: what changes.** The first sentence names the item and the result: "Night crew is deleted. Its 4 members lose the access it gave." A long name wraps.
3. **Text on the left, buttons on the right.** Nothing is centered. The buttons stay in one right-aligned row on phones too, and wrap only when they do not fit.
4. **Safe button first.** Cancel (or "Keep editing", "Stay") is ghost and takes the first focus. The action follows, and its label says what happens: "Delete group", never "OK" or "Yes".
5. **An X at the top right.** It does what Cancel does, and it is off while the action runs. It is last in the tab order. A dialog on the shared dialog frame keeps its own named close.
6. **Sentence case.** No capitals for effect in the title or on a button.
7. **Slim buttons.** They are 32px from 1280px and 44px below it, on every page.

Correct: title "Delete group?", body "Night crew is deleted. …", buttons "Cancel", "Delete group".
Wrong: title "Are you sure?", body "This cannot be undone.", buttons "DELETE", "CANCEL" (nothing names the item, and the risky button comes first).

### Chips (Badge)

- **Style:** 12px weight 500, 2px by 8px, medium radius. Variants: default (hover fill), secondary, success (flow), warning (warn), destructive (danger), and outline (rule border, muted ink).
- **Whiteboard:** Slate's chip size, weight, and tracking with its own face and 6px radius.
- **Stockroom:** Slate's chip size, weight, and tracking. Neutral chips (secondary and outline) take a faint brown tint (`--sr-label-fill`, `--sr-label-ink`); action and signal chips keep their own tints.

### Cards / Containers

- **Corner Style:** large radius.
- **Background:** `--surface` with `--ink`.
- **Shadow Strategy:** `--card-lift`, per The Card Material Rule.
- **Border:** `--card-edge` (unset in every look, so it falls back to `--border`). Card header (`data-slot="card-header"`) and footer divide with `--border` in every look.
- **Internal Padding:** 20px.

### Inputs / Fields

- **Style:** `--surface` fill, `--control-edge` border, large radius, the same height as a button (Buttons, Height), 12px sides, 14px text. Typed text is `--data-ink` (ink in every look). The caret is `--action`; placeholders are muted ink at 80%.
- **Focus:** the border turns `--action` and a 2px `--focus` outline sits 1px outside, for keyboard focus only. After a pointer press a field shows no focus mark; Tab shows it again (`lib/focus-source.ts`; owner, 2026-11-13). Forced colors keep the system outline.
- **Labels:** FieldLabel is 14px weight 500 (`data-slot="field-label"`); each look restyles it per the type skin places.
- **Looks:** All looks keep the same 1px control edge; only its color changes. Inside `slim-ui`, Slate draws the sunken well with a bottom rule; Whiteboard and Stockroom fields use the 1px control-edge border on the card fill with their own radius.
- **Access and Sandbox:** inside `slim-ui`, fields follow the slim controls below.

### Slim controls

Access tested a slimmer, quieter control set before any other page (owner, 2026-10-23); the Sandbox adopted it next (S1, `docs/specs/sandbox-relayout.md`), then Manage (MD1, `docs/specs/manage-relayout.md`). On 2026-10-25 the owner made the slim grammar the product identity (`docs/specs/profile-sidebar-relayout.md`): slim 32px controls from 1280px, 40px one-line rows, label-left rows, still pages, quiet actions with one primary action, framed dialogs, and 44px targets on phones. The shell, Profile, and Account settings carry it now. A page without its relayout keeps its old layout inside the slim shell, and its pass adopts the grammar. The height of a button and a field holds on every page (Buttons, Height); the rest of the slim controls apply only inside the `slim-ui` class: on the Access page root, the Sandbox control areas, the Manage page, the Profile details, and the Account settings panel, and on the content of every sheet, dialog, popover, and menu of those pages, because they render in portals. The shell rows carry their own slim sizes instead of the class (Navigation). The canvas toolbar takes the slim sizes (S16); the canvas drawing itself (nodes, lines, labels, Key content, and minimap) never carries the class. `access-ui` keeps only the Access page layout.

- **Sizes, every look, from 1280px:** fields, selects, search, and input groups are 32px tall with 10px sides; buttons are 32px with 12px sides, icon buttons 32×32; tabs, segmented items, and every other pill option 28px; checkboxes 14px; switches 28×16; field labels 12px weight 500. Text stays 14px. The primary button differs by its fill, not its height. Below 1280px nothing changes and the 44px floor holds.
- **Slate skin (no `data-theme`):** a field is a sunken well (`--surface-sunken`) with clear sides and top and a 1px bottom rule, small top corners and a square bottom. The rule is the field's 3:1 edge: `--control-edge` in dark, `--ink-muted` in light (where `--control-edge` reaches only 2.98:1 against the well). Hover shows the full edge and keeps the rule. Keyboard focus draws a 2px `--action` rule (the rule plus an inset line) and the standard focus outline; after a pointer press the field keeps its resting look. An error draws the rule in `--danger`, with the message under the field. Disabled fields drop the fill and dash the rule. Read-only values are plain text, never a disabled field.
- **Quiet outline buttons in every look:** inside `slim-ui`, outline buttons have no visible border, the sunken fill, and the hover fill on hover.
- **Other looks:** Whiteboard and Stockroom fields use the shared 1px control-edge border on the card fill with their own radius; they set no field or button rules.
- **On a sunken panel:** a field inside an inline panel on the sunken fill (for example Add to group) takes the surface as its well (`--slim-well: var(--surface)`, set by a data attribute on the panel), so the well still steps away from its ground. The bottom rule stays the 3:1 edge.
- **Advanced in a sheet:** the closed Advanced header names what is inside instead of a set count when the block holds actions, not settings: "Advanced · Disable, Delete", "Advanced · Delete group".
- **Layout:** in a sheet, Details uses label-left rows: a 128px muted label column and the field on the right, about 40px per row, so the tab reads as facts until someone edits it. Dialogs and toolbars keep the label above, except the dialogs whose sections say label-left (the Access policy dialog from 768px; Review & Publish and Add from a template from 640px). Phones stack the label above the field. Every label is a real `<label for>`.
- **OpenComms settings dialogs:** `max-w-[860px]` and `h-[min(640px,90dvh)]`, with a 200px side list: Search settings on top, Modified only at the bottom. From 768px each setting is a label-left row with a 176px label column; below that the label sits above. A create dialog opens at 560px with only the basic fields, and grows to the full size on More settings.

Correct: the person sheet shows "Job title" in the muted label column and "Service Coordinator" in a sunken well with a hairline under it; hovering draws the full edge.

Wrong: a disabled, boxed "Email" field that the person cannot change (it is read-only, so it is plain text), or a 44px bordered box at 1440px inside Access.

### Tabs and every other pill

**The One Pill Rule** (Human Owner, 2026-11-14). Every rail of choices looks like the tabs: tabs, link tabs (Records and Reports, the Boards views), segmented filters (also Active and Resolved threads in Comms, All and Unread notifications, and Keep current or Use draft in Access conflicts), the phone stage switcher on a Kanban board, and Color mode. Pill buttons carry no counts; the open tab's total sits in the meta line on the right. The one exception is the phone stage switcher on Kanban, which shows one stage at a time so its count shows where cards sit and flags stages over their limit. Subpage pills sit on their own row under the page header title and description, at the left (with the same `gap-3` / `mb-3` spacing as module and board tabs), while filters sit in the toolbar and page actions such as Export stay at the right of the header. Focus draws a 2px outline inside the option's edge. They share one rail, one pill, one chosen label (`--action-text`, weight 600), and one option height (28px from 1280px, 44px below), from `components/ui/pill.ts`. A rail, pill or option that is not a Tabs part carries `data-pill-rail`, `data-pill` or `data-pill-option`, so each look below restyles it with its tabs.

A rail or toolbar that scrolls sideways on a narrow screen sets `overflow-y-hidden` with its `overflow-x-auto`: alone, `overflow-x-auto` also scrolls up and down, and a 1px rounding then shows a vertical scrollbar (Human Owner, 2026-11-14; `tests/isolated/shell/sideways-strips.spec.ts` checks the source).

Only the pill moves (Human Owner, 2026-12-23). The rail, its options and their words stay still when the choice changes, although the chosen label is bolder. `PillLabel` (`components/ui/pill-label.tsx`) keeps the room of the wider form for each label. Tabs and the segmented `ToggleGroup` add it to their own words; every other rail wraps each label in it (`tests/isolated/shell/pill-labels.spec.ts` checks the source).

Correct: a new view switch uses `pillRailClass` and `pillClass`, and its chosen option shows the shared pill.
Correct: `<PillLabel>{tab.label}</PillLabel>` inside a link drawn as a tab.
Wrong: a switch with its own fill and ring (`bg-card shadow-[0_0_0_1px_var(--rule)]`), or a darker outline on its pill.
Wrong: a bare label in a link tab, so the rail grows 2px when that tab is chosen.

The open-tab mark is one element, `data-slot="tabs-indicator"` (Base UI's tab indicator in Tabs; `MovingPill` from `components/ui/moving-pill.tsx` in link tabs), that glides between tabs over `--motion-base`; the open tab itself only changes its ink and weight. Segmented filters, Color mode, and the phone Kanban stage switcher glide the same way through `MovingPill` (each rail owns its own `layoutId`, lazy-loaded via `segmented-pill.tsx`, still until loaded, and jumping under Reduce motion; see Motion). Each look styles the indicator and every pill:

- **Every look:** the shared Slate rail and pill with the look's colors and radius: a sunken rail (`--surface-sunken`, 4px pad, inset `--rule` hairline), the indicator is the lifted `--surface-raised` pill with an inset `--rule` hairline, and the open tab takes `--action-text` at weight 600. Whiteboard and Stockroom add no pill rules.

### Notices (Alert)

A tinted band per signal: warning, destructive, and success use the signal's `-tint` fill and `-rule` border with `--ink` text; default uses the card surface. 16px padding, 14px text, `role="status"` for ordinary notices and `role="alert"` for failures. Every look uses the same 1px border and the look's radius; no look thickens it or adds a band.

**A failed read** has one owner, `ReadError` (`components/ui/read-error.tsx`): the destructive notice, a message that names what did not load, one "Try again" button, and the error code under the message. Its `reference` is required: pass `apiErrorReference(error)`, which gives none for a refusal (403) or a conflict (409, 412). The button that reads again always says "Try again", also where the space is too small for the notice; there its accessible name adds the object ("Try again: Inventory"). A button that repeats an action keeps its verb and object ("Retry message", "Retry cleanup").

Correct: `<ReadError message="Boards could not be loaded." reference={apiErrorReference(boards.error)} onRetry={refetch} />`
Wrong: a destructive Alert with its own "Retry boards" button.

**The error code** has one owner, `ErrorReference` (`components/ui/error-reference.tsx`): one 12px muted line under the message, "Error code 4f9c2e1a" with a small copy icon. The line is the copy control. It says whom to send the code to only in its tooltip and after a copy (Human Owner, 2026-12-23).

Wrong: a "Copy" button beside the code and a sentence that says what to do with it.

**A field error** has one owner, `components/ui/field.tsx`: 12px `--danger-text` with a small alert icon, directly under its control (Human Owner, 2026-12-23). Inside a `Field` use `FieldError`. Elsewhere use `FieldErrorText`, give it an `id`, and point the control's `aria-describedby` at it. An error about a group or the whole form needs no `id`. A failed action is not a field error: it stays beside its button.

Correct: `<Input aria-invalid={!!error} aria-describedby={error ? "name-error" : undefined} />` then `<FieldErrorText id="name-error">{error}</FieldErrorText>`

Wrong: `<p id="name-error" role="alert" className="text-destructive text-sm">{error}</p>`

### Request feedback

Keep feedback where the person can act on it. Preserve working inline notices; use a toast when the action leaves no inline surface. The Four Moments Rule sets the order of channels; this table applies it.

| Situation | Feedback |
| --- | --- |
| An action in an open dialog, sheet, or form | Inline. If success closes the dialog, also show a success toast. Failure stays inline. |
| An action that closes or leaves its surface | Toast. |
| A one-click list action or a background action | Toast. |
| Sandbox autosave | Header status for progress and success; a destructive inline alert for failure. |
| Authentication pages | An inline Alert on the destination page. Password setup and recovery completion say “Password set. Sign in.” |
| Any request failure | `role="alert"` and the destructive variant; never neutral status styling. |

Show safe, actionable error text based on known status and error codes. Network failures, unexpected responses, and unknown errors use generic text without exposing raw server messages. Deduplicate an error while its toast is visible; allow it again after dismissal. Keep independent success notices separate. Clear private workspace notices and their actions when the verified account ends or changes.

### Tables

Hairline rows with 14px cells. Cells stay `--ink` in every look, so stored data never reads as a link. Every look shares one sticky table head: the card fill and a hairline `--rule` rule.

**Access rows.** People, Groups, and Sessions share one row grammar. From 1280px a row is 40px and one line: a 24px person circle colored by account ID with an optional status dot, the name at weight 500 and the email in muted ink on the same line (truncated, full text available), then words, dots, chips, and marks instead of sentences: Role as a word (Administrator as the action-tint chip), Status as a dot and a word ("Ends in 5 days" for an expiring guest), groups as chips with "+n", departments as marks with a count, two-step as "On" with a shield in flow ink, "Off", or "Unknown", and last activity as relative time in tabular figures. The whole row is one open target (`RowOpenButton`, named "Manage <name>"); the name is not a hover card. Hover takes the 6% ink tint and the open row the 14% tint. The head is sticky inside the scrolling table and keeps the card fill and hairline in every look. From 768 to 1279px a row keeps Person, Role, Status, and Last active, and the sheet holds the rest; phones show two-line rows of at least 56px. Row chips render through `Badge`, so Stockroom's brown label tint applies in the row as it does in the sheet.

**Shared table parts.** `components/ui/data-table.tsx` owns the parts that the list tables of Access and Manage have in common: the card frame (`DataTableCard`), the header cell, and the desktop table of People, Groups, and Sessions (`DataTable`, 40px rows). `InfiniteListFooter` owns the footer of every list. Each screen keeps its phone rows, its empty state, the place of its read error, and the width where its list becomes a table. From 1280px the header row stays in view while the list scrolls.

**Infinite lists.** A list that can grow uses the shared engine (`components/ui/use-infinite-list.ts`) and its parts (`components/ui/infinite-list.tsx`): no page buttons, no Rows per page, and no second engine. The ESLint rule `slateops/no-page-buttons` (`frontend/eslint-rules/no-page-buttons.mts`) refuses them across `frontend/src`. A full page loads 50 rows at a time, a short panel, widget, or dialog 20 (also the System health timeline and the request log), and search 25. The next rows load near the end of the list; a real **Load more** button does the same for the keyboard and moves focus to the first new row. While rows load, the end shows "Loading more…"; a failed load keeps the rows and offers **Try again**; the last row is followed by "End of list". The footer holds the total and, past 400px of scroll, **Back to top**; below 1280px it sticks to the bottom edge of the screen, and from 1280px also on pages that scroll as a whole (Files, Notifications). A live update by somebody else refreshes the first rows silently at the top of the list; further down the rows stay still and **New updates available** offers **Refresh**. An own change patches or removes its row in place. When access ends, every loaded row goes at once. Above 100 rows only the rows near the view are in the page (`components/ui/use-infinite-rows.ts`, also for rows of different height), and print holds all loaded rows. Sandbox versions draw every loaded row, because their number is limited. The OpenView panels and dialogs (record and sheet history, linked records, files, Appears in, report fields, older copies, and rule runs) load 20 rows in their own scroller, the link search 25, and Department automations 50; a panel shows its count only where it did before, and no footer bar. In Access, Groups, Security sessions, and Security events load 50 rows, a person's Sessions 20, and SearchSelect, pickers, and filter lists 25. In Boards, All boards and the posts load 50 rows; card activity, attachments, linked records, and the lists in Board settings load 20. OpenComms search loads 25: in a short scroll box from 1280px, with only **Load more** below it. OpenView records load 50 rows at a time in Table and phone rows and Grid cards, with 50-group and 50-member boxed lists and 20-row records widgets; Grid cards are all drawn. A record's **Next record** appends the next page at the last loaded row, and closing the sheet keeps the scroll.

Correct: "61 people" in the footer, 50 rows, and the other 11 when the reader comes near the end.

Wrong: "Showing 1–10 of 61" with Next, or rows that jump because another administrator saved a change.

**Undo inside a sheet.** A sheet covers the toast region, so an Undo there could not be clicked. Inside an Access sheet, a discarded edit shows an inline line under the tab, "Changes discarded · Undo", in muted text with a ghost Undo, until the next edit or the sheet closes. An action that closes the sheet (Delete person) uses the ordinary Undo toast.

**Filter row (OpenView and shared `FilterBar`).** OpenView uses the shared filter row (`components/systems/shared/components/filter-bar.tsx`): search, up to three pinned chips (first choice, person, and date fields from 768px; on phones the first inactive pinned chip stays on the row and extra inactive ones move to the top of `+ Filter`, while every active chip stays visible at 44px height), active overflow chips, `+ Filter` only when more filters exist, `Clear all` (from two active things), `Sort`, and trailing actions. The search box narrows before the row wraps, and the word "Sort:" shows from 1536px. Default chips stay muted without `✕`; active chips turn blue with their own `✕`. Every row stays 32px tall from 1280px and 44px below, and popovers open in a portal so the table never moves. In OpenView, each field type opens simple controls up front (choice checklist with counts under `and`, `Me` first plus searchable people list, `Today` / `This week` / `This month` plus `From` / `To` dates, `At least` / `At most` numbers, `Yes` / `No` rows, and `Contains` for text); type-specific `Condition` labels (`before` / `after` for dates, `less than` / `greater than` for numbers) and global `Match` (`All filters (and)` / `Any filter (or)`, labelled "Applies to all filters in this list.") sit inside closed `More options`, which opens by itself for advanced conditions or save refusals. The row shows `or` between active chips only when `Match` is `or` and hides `and`. People, Groups, Security sessions, Security events, Audit, Jobs, Backup history, the Live usage request log, Files, My sheets and All boards use the same row with their fixed filters. Files keeps its `Department` picker above the row. `Show` on My sheets has four counts that follow the search; the deleted sheets load when `Show` opens or `Deleted` is chosen.

**Access filters.** People, Groups, Security sessions and Security events use the shared filter row: search, pinned chips, `+ Filter` for the other filters (and for pinned ones that do not fit on a phone), `Clear all`, `Sort`, and Refresh where the page has one. On People, `Status` lists All, Active, Invited, Ending soon and Disabled with organization totals that do not follow the search, then Expired, Deleted, and Everyone, including deleted; `Role` and `Group` are pinned, and `Department`, `Two-step` and `Activity` sit under `+ Filter`. Groups has `Show`. Sessions have `Status` and `Device`. Events have `Outcome`, `Event type` (with an exact type for Other) and `Person`, with `Date` and `Error code` under `+ Filter`. These filters have no `Condition`, `Match` or `More options`. `Clear all` shows from two things and keeps the sort. People and Groups keep their filters in the URL, and links from the Overview land as active chips. When a chip closes, focus goes back to its button; when the chip leaves the row, focus goes to `+ Filter`, or to the search box when the page has no `+ Filter`.

**Groups rows.** A group row is its name, the member count, and its reach in one line: up to four department marks, "N departments", and the strongest level as one chip; a screen-reader sentence lists every department with its level, and the group sheet's Access tab holds the full list. Name takes about 28% when no Description column shows. Phones show two-line rows.

**A section the account cannot open.** A link to an Access section that the account cannot open lands on the section it can open, with one default notice at the top that names the asked section ("People is not available to your account."). The next navigation inside Access clears it. Never a silent redirect.

Correct: "Active 43" in the Status list and a 40px row "Ana Castillo ana.castillo@… · Member · ● Active · Service Triage · ■■ 2 · Off · 3 hours ago".

Wrong: a 145px row with two avatars, the username under the name, and an underlined "Manage" link.

### Dialogs, sheets, and menus

Card surface for dialogs, sheets, and toasts (the popover surface, `--surface-raised`, for menus), a `--border` edge, and the overlay lift (`--lift-overlay`) for dialogs, sheets, and toasts (`--lift-raised` for menus). Dialogs, sheets, and toasts take `--radius-overlay`; a sheet rounds only its inner edge. Menus take `--radius-container`, and their items are concentric with it. The veil behind is `--scrim`. Every look uses the same 1px border and lift; no look adds a frame or band.

**Menu rows.** A row in a dropdown or context menu is 44px tall below 1280px and 32px from 1280px; a row with two lines grows. `components/ui/menu-item.ts` owns the height, and the menu parts apply it, so a screen sets no height on a row (a lint rule refuses it).

Correct: `<DropdownMenuItem onClick={rename}>Rename</DropdownMenuItem>`.

Wrong: `<DropdownMenuItem className="min-h-9" onClick={rename}>Rename</DropdownMenuItem>`.

**Row menus.** Right-click, `Shift+F10`, the `Menu` key, and a row's `...` button open one menu from one list. A person sees only the actions they can use; an action that is off says why. Links, fields and selected text keep the browser's own menu. On a computer a row's `...` button shows on hover or focus; on a phone it always shows at 44px, and a long press opens nothing. An action that opens a dialog leaves focus to the dialog; every other way out returns it to the opener. On the Calendar the menu opens on an event chip or row, and the `...` button shows in Upcoming and in the day list on a phone; a right-click on an empty day offers `New event on this day` to people who can post.

In OpenView, a record's `...` button sits beside the name in Table and at the top right of a Grid card. `Filter by "<value>"` and `Copy "<value>"` name the clicked cell's value, or the title value from the button. Right-clicking one of several selected rows offers only `Change status >` and `Assign to >`.

On Boards, a Kanban card and a Gantt item share one menu: `Open`, `Move to >`, `Assign to >`, `Due date >`, `Labels >`, `Sync to >`, `Copy link`, then `Archive` or `Remove or delete…` after a line. `Move to >` shows only for a card on Kanban. An empty Kanban stage offers `New item in this stage`.

Correct: a sheet row's `...` and right-click both open Insert row above, Insert row below, Copy row, then Delete row after a line; a viewer sees Copy row only.

Wrong: a right-click menu that lists an action the `...` button does not.

### Radio cards

A choice of two to four options, drawn as cards with `RadioGroupItem`. "Who can use this channel" (`channel-scope.tsx`) uses it. Color in Account settings is a radio group drawn as a segmented rail instead (Profile and Account settings).

- **Shape:** a bordered card at least 44px tall, medium radius, 12px padding. An option is left-aligned: an 18px line icon, the title (14px, weight 600) over a one-line description in muted body text, and a 15px check at the right.
- **States:** unselected takes a `--border` edge, and the sunken fill on hover. Selected takes an `--action` edge, the `--action-tint` fill, `--action-text` ink, and the check. Focus is the standard ring.
- **Locked option:** `DisabledReason` wraps it with `reasonId`, so it stays focusable, ignores the click, and opens the reason on hover, focus, or tap. Its ink turns muted, hover adds no fill, a lock icon takes the check's place, and the reason shows as 12px muted text under the card; the card points at that text, so a screen reader reads it once.
- **Order and columns:** one column on phones, two from 640px. When only one option is open to the viewer, it comes first, so the selected card shows without scrolling.
- **Follow-up field:** a field that only one option needs (Department) appears under the group only while that option is chosen.

Correct: "Who can use this channel" shows Organization and Department as two radio cards; a member sees Department first and Organization locked, with "Only admins can create organization channels." under it.

Wrong: the same choice as a select, or as a segmented control with the descriptions in tooltips.

### Read-only summaries

What the viewer cannot change here is text on a sunken block (The Read-Only Is Text Rule).

- **Block:** the sunken fill (`bg-muted`), large radius, 10px by 12px padding, 14px text, at most `max-w-prose` wide.
- **Value line:** "Label: value", with the label at weight 500, then the description in muted ink. The channel scope summary repeats the description of the radio card that made the choice (`SCOPE_COPY`), so the words match.
- **Access list:** a `dl` in a two-column grid: who (`dt`, weight 500) and what they can do (`dd`, muted), 16px between the columns and 6px between rows. The outcome is a phrase ("can read", "can post", "can manage"); no color carries it.
- **Where to change it:** when the viewer can change the source in another workspace, one underlined text link names the place ("Change department roles in Access → Groups"). Other viewers see no link and no control.
- **A list that someone else edits:** rows show a word chip instead of a select, and one muted line names who can change it ("Only an admin or a manager of Sales can change this list.").

### Level badges

An access level is always a word in a chip (`LevelBadge`, `member-level.tsx`). The member panel and the channel's Members tab use the same chip.

- **Read:** outline chip. **Post:** secondary chip. **Manager:** the one tinted level, with the `--action-tint` fill and `--action-text` ink.
- **Grants:** access given to people outside the department uses two words of its own, "Read" and "Read and post": a select on rows the viewer can change, a chip on the rest.
- **Place:** in the member panel, the chip follows the person's departments on the row's second line; in the Members tab, it ends the row.

### Grouped search

`SearchSelect` lists options under headings when the options carry a `group`; groups keep the order given (Groups, then People). Headings are 12px muted at weight 500. Each option row is at least 44px, with the name and an optional 12px muted description (a person's departments). An option that cannot be chosen stays in the list, disabled, and its description says why ("Already has access"). The empty line follows the query: "Type a name to find them." before typing, "No groups or people match." after. Loading, an error with Retry, and Load more keep the SearchSelect pattern.

### Access grants list

"Also has access" (`access-grants.tsx`) lists the groups and people outside the department who can also read or post.

- **List:** a bordered list with hairline dividers, large radius, at most `max-w-prose` wide. A row has a 16px muted icon (group or person), the name at weight 500, and a 12px muted line under it: "Group · 3 people", the person's departments with their marks ("No department" when none), or "From category <name>" for an inherited row.
- **Inherited first:** grants from the channel's category come first and are read-only. The channel's own grants follow and are editable.
- **Per-row save:** the level select and a ghost text Remove (named "Remove access for <name>") save at once; there is no form-level Save. While a row saves, it is `aria-busy`, its controls lock, its line adds "· Saving…", and the chosen level stays shown. A failure shows under that row in danger text with `role="alert"`; a conflict says "Someone changed access first. Check the list, then try again."
- **Empty:** one muted line that names the department with its mark ("Only people with a role in Sales can use this channel.").
- **Give access:** an outline button opens an inline panel on the sunken fill, not a second dialog: the grouped search, a Level radio pair (Read, Read and post; Read is the default), then a primary "Give access" (pending label "Giving access…") and a ghost Cancel.
- **Hidden:** organization channels have no grants list, because everyone already has access. A viewer whose read is refused sees nothing.
- **Phones:** the name stacks above the controls, the select fills the width, and the targets are 44px.

### Navigation

The sidebar holds workspaces and their sections. From 1280px each workspace row and section is 32px and one line with a 14px label; workspace rows lead with a 16px line icon at a 1.65 stroke. A row's description ("Who can see and change what") is its `title` and `aria-description`, never a visible line; the collapsed rail's tooltip reads "Access — Who can see and change what". From 1024px to 1279px the rows stay one line at the 44px floor. The drawer (below 1024px) has 44px rows, and a closed workspace row (and OpenComms) shows its description as a visible second line in `text-xs` sidebar-muted ink; an open row shows its sections instead. The name alone stays the row's accessible name.

The sidebar header holds the 24px organization mark (a link to the workspace home), the organization menu with the full name (it wraps to two lines before it truncates; 40px tall from 1280px), and the collapse control, a quiet `--sidebar-muted` icon button ("Collapse sidebar"), 32px from 1280px. In the rail the mark is the organization menu trigger ("Organization: <name>"), and the menu's first item is "Workspace home". The footer, above a `--sidebar-border` rule, holds OpenComms with its unread count, then the account row: a 24px avatar, the name, and the role as a muted second line that is also the row's `aria-description`. The account row is a link to `/profile`, named "Your profile, <name>", 40px tall from 1280px (48px in the drawer), and current only on the person's own profile.

The current section is `--action-text` at weight 600 on its group's guide line, with no fill (Motion, Active item). OpenComms and the account row, when current, take the same ink, with no fill. The active workspace row keeps its own `--sidebar-accent` fill in sidebar ink. The sidebar's scroll area follows the Quiet Scrollbar Rule with a `--sidebar-muted` thumb.

The header stays 56px. From 1280px its controls are 32px (Search, the notification bell, Help, and the account menu); below 1280px they are 44px. Search is a quiet link to Platform search, named "Search workspace": from 640px it shows the word "Search" on the sunken fill, and below 640px it is an icon. The account menu holds Your profile, Account settings, and Sign out. The breadcrumbs read Workspace › workspace › section.

Correct: at 1440px the Access row is 32px and one line, and its tooltip reads "Who can see and change what".

Wrong: a two-line 44px row at 1440px with the description cut under the name, or a 32px drawer row on a phone.

The top bar (`data-skin="topbar"`) and sidebar use the shared 1px `--border` edge and the look's `--sidebar` and `--sidebar-accent` colors. No look sets frame rails or edges on them.

### Counts

An unread count is a number, at most "99+", and the control's accessible name carries it.

- **Shell:** the notification bell and the OpenComms sidebar link show a fully round count pill: `--action` fill, `--action-ink` text, 12px tabular figures, 16px tall. The pill is `aria-hidden`; the control's name says "Notifications, 3 unread" or "OpenComms, 3 unread". The collapsed sidebar rail shows an 8px action dot with a sidebar-colored ring instead.
- **Tab title:** on every signed-in page, the OpenComms unread count prefixes the title ("(3) Sandbox | Slate Operations", "(99+) " at most), and the prefix goes when the count clears.
- **Conversation rows:** a secondary chip at the end of the row, with its own name ("3 unread", "1 mention"). A mention count takes the unread count's place; a muted row shows no unread count but still shows mentions. Unread rows are at weight 600; read rows are muted at weight 500.

### Sample data note

`SampleDataNote` is the one label for sample data: an outline "Example" chip, then the screen's own sentence, then "Changes last until you close this tab." Every screen that runs on the local sample runtime shows it.

### Publish status

The Sandbox header has one save-state chip (`role="status"`). It names the publish state ("Nothing to publish yet", "Not published yet", "Unpublished changes", or "Published"), then what is happening to the draft ("Saving…", "Saved", or "Unsaved changes"). A save conflict turns the whole chip to "Not saved". Review & Publish is available only when publishing would change something, and its disabled state says why ("Nothing to publish yet."). Settings that cannot publish show in the page's "need attention" list before the review, and each blocker in the review has a button that opens it. The review groups changes by kind (departments, modules, fields, relationships), with a New, Changed, Closed, or Reopened chip on each row (no chips when every change shares one action), field changes nested under their module, and a "Show all" control on groups longer than five rows. The review is the only list of what a publish creates (`docs/specs/sandbox-department-setup.md`, SD6): a department's setup items nest under it in the Departments group, always open with no toggle, in a fixed order (managers, members, and viewers groups, then Dashboard, Board, Category, Channel) as a list named "Setup for <department>". Each row reads a muted kind word ("Group", "Dashboard", "Board", "Category", "Channel") and the item's label, with a group's level in its label ("Sales managers · manage"); long names wrap and never truncate. A nested row shows its chip only when its word differs from its parent's, and while chips show, rows without one keep the chip column so the kind words align; a channel takes the OpenComms words "Archived" and "Restored". A department with setup changes but no change of its own (a Board change) gets an "Unchanged" parent row. A new open department with no open module carries the muted line "Not in the sidebar until it has a module." under its name. A department that the publish creates open ends its row with Build's Setup control and popover (Sandbox sections, Setup); on phones the control takes its own 44px line under the name. A cleared item has no row. A change there saves through the Build queue: Publish says "Saving…", then "Preparing your review…"; the list stays in place, busy, under the one status line "Preparing your review…", and the new list and summary replace it in place. The summary counts each setup kind with its action word ("3 new groups · 1 new Board"). A name that a setup item needs and that is taken blocks the publish, one row per name, each with "Show in Build". Department lifecycle uses the same grammar. The close preview adds a "Channels" block: the setup channel with a warning "Archived" chip, each other channel of the department with an outline "Stays open" chip, and, when any stays open, the line "Administrators and people given access can still post in open channels." A reopen that restores the channel reads "Live change confirmed · Channel Sales restored" in the page notice; otherwise "Live change confirmed". The purge preview shows a department with OpenComms content as one blocker ("Sales has 1 category and 2 channels in OpenComms, so it stays closed") without "Resolve these dependencies, then review again.", because the page offers no fix, and its summary counts "setup links".

### Sandbox sections (relayout)

The Sandbox uses the Access grammar around its canvas (`docs/specs/sandbox-relayout.md`). Each section title names the section; the save-state chip and, when something needs attention, one quiet warn-ink button ("2 need attention") sit under it. The button opens a popover of rows with the same actions; a polite live region announces count changes.

- **Panes.** History is a list and a detail. Lists use 40px rows with the selected row in the tint only (The One Selection Rule), search, and quick filters with counts.
- **History.** Rows group by day with the kind as an icon and a word (hidden when the label already starts with it). Automatic saves fold into one row per day and show during a search. Compare lives in the version detail: Older and Newer selects, ordered older to newer, preselected to the previous version; the result reads as tagged rows. Restore is a quiet button with its confirmation.
- **Build.** With nothing selected, Properties is a Summary of "Needs attention" rows or "All clear"; the footer holds the counts. Settings are label-left rows and Advanced names what it holds, marking set values "(set)". The canvas opens fitted; the minimap hides while everything is in view.
- **Published type.** When a field's Type select differs from its type in the latest published version, a warning notice shows at once under the select: the warning icon, "Published as Number; publish will refuse this change.", and one ghost button "Keep Number" that sets the select back (44px below 1280px). The select points at the sentence. Nothing saves before "Save field changes", and with no published version, or no published field to match, there is no notice; the publish blocker stays the final check.
- **Setup.** The element bar of a department that a publish will create open holds `Setup`: "Setup" when every item is on, else "Setup · 1 cleared" with the count in warn ink (Groups count as one item); its accessible name is "Setup for Sales" or "Setup for Sales: 2 items cleared". A published department and a new one closed in the draft have none. It opens the "Created at publish" popover under the control, a bottom sheet with 44px rows below 768px: the department mark and the title, then "Groups · managers, members, viewers", "Dashboard", "Category", and "Channel" as checkboxes (32px rows from 1280px), then "Board · always created" as muted text. With Category cleared, "The channel goes in no category." shows under it in warn ink with the warning icon. Each toggle is one save and one Undo step; while a save or a review holds the draft, the boxes keep their values, take no change, and the popover is busy (`aria-busy`). The keyboard route is "Setup…" in the department's item menu. A department that the entry, a template, or Duplicate adds starts from the Manage default ("New departments"), never from the source's choices.
- **Add from a template.** "From a template" in the department entry opens this dialog (at most 56rem wide): from 768px, the template departments on the left (17rem, grouped under their organization template, each with its module count; the chosen one in the tint only) and, on the right, the Name row, then the chosen department's modules as sunken cards (table icon, name, the first fields with their types in the code face, "+ 4 more fields") and its links with the link icon in `--action-text`. The name is the template name, or "Sales 2" with the muted line "Sales is taken in this design." when the name is taken; a typed name that cannot be used shows its reason in danger ink under the field. The footer holds Cancel and Add department; a held draft or a document limit shows its reason in warn ink under that line, and Add department says why it is disabled. On phones the list comes first, then the Name row and the preview, and the dialog is the only scroller. The dialog opens on Name from 768px, and below 768px on the chosen department at the top of the list, so no phone keyboard rises over it. Escape, Cancel, and Add department return focus to the control that opened the entry. The list is one listbox: Arrow keys, Home, and End move the choice.
- **Dialogs.** A pinned header and footer and a named close button; on phones the dialog is the only scroller. Review & Publish (Note, Your password) and Add from a template (Name) put the label left from 640px; the other dialogs keep the label above. A disabled primary says why. While the Build save queue holds the draft, the primary stays in place and says why: "Saving…".
- **Phones.** Two short header rows (title with Review & Publish and the menu; then the chip and attention button); Undo and Redo sit beside the pane tabs.

### Manage sections (relayout)

Manage uses the Access grammar inside `manage-ui` and `slim-ui` (`docs/specs/manage-relayout.md`: layout direction, MD1–MD20, glossary MG1–MG39). From 1280px the page stays still and only its panels scroll.

**Header.** The section title (`data-slot="page-title"`) has one 14px muted meta line under it that says what the section is for. There is no source chip, repeated sentence, or banner. Actions are quiet (ghost). A section has at most one primary action: Back up now in the Backup Status panel, or Save settings in the Organization footer. On phones the actions take a second row (`data-slot="page-actions"`) that never scrolls sideways; from 640px they sit beside the title.

Correct: "Backup" over "The person who runs your server restores backups.", then a ghost "Access security" button with a shield icon.

Wrong: an "Organization" source chip, a sentence, and a banner under the title that repeat one fact, and a filled Export button.

**Sections by role.** The navigation shows a section only to an account that can open it. Organization shows to every member; administrators edit and the others read. Audit shows to administrators, and to department managers for the departments they manage. Jobs shows to a verified administrator, and Backup and Updates & licensing show to the installation owner. A direct link to a hidden section shows one default notice and "Go to <first open section>". The notice has no Retry and sends no refused request; only a failed access check ("Your access could not be checked.") offers "Try again".

Correct: a department manager opens `/manage?view=backup` and reads "Backup is managed by the installation owner." with "Go to Organization".

Wrong: the Backup controls over a 403 error, with a Retry that can never succeed.

**Summary first.** Backup opens on a Status panel (Schedule, Last good backup, Service, Queue). Updates & licensing is one Installation panel (Version, Release check, License, Limits). Each panel is a card with a 56px header that holds the panel title (`data-slot="section-title"`) and the panel's actions. Its rows are label-left: a muted label column of 7rem (8.5rem from 640px), values in tabular figures, and 6px between rows. A missing time reads "—".

Correct: "Last good backup" in the muted label column, and its time with "Verified" beside it, as one row of the Status panel.

Wrong: a schedule card, a status banner, and a history header, each with its own heading and sentence.

**Lists.** From 1280px a row is 40px and one line. Its state is a `StatusWord` (an 8px dot and a word); an Audit row puts a `StatusDot` before its verb. Backup, Jobs, Audit, and Security events share one tone map: `flow` done, `action` running or changed, `danger` failed or deleted, `warn` interrupted, denied, or partial, and `muted` waiting or ended. The muted dot is a hollow `--ink-muted` ring. Above a list sits the shared `FilterBar`; below it sits the shared `InfiniteListFooter` with the total and **Back to top**. On **Last 30 days** it sticks to the bottom of the pane at every width. The chips of Audit, Jobs and Backup history show no counts, because each count costs another read; Live usage counts the requests it already holds. Below 1280px Jobs and Audit change from tables to two-line list rows.

Correct: a 40px Jobs row with "Queued" beside a hollow ring, the subject in ink, and "—" for no attempts.

Wrong: a green "Succeeded" badge in Jobs, a filled dot for Queued in Backup, and blue subject links.

**The Audit sentence row.** An Activity row is one sentence: the verb and the target at weight 500, up to two field names in muted ink between them ("Changed Status, Sent on +3 · Quote Q-1042"). The whole row opens the event sheet. Bookkeeping values (ids, revisions, times, keys, digests) stay out of the sentence and What changed; Advanced shows them raw, with "Record ID". A reference (a person, department, module, field, or record) reads as its loaded name, else "Set", "Changed", or "Removed", never as an id. A target without a name falls back to the kind alone ("Created · Test run").

Correct: "Changed Description · Organization Harbor Operations Group", with the revision only in Advanced.

Wrong: "Changed Revision, Description · Organization 01a14acf", or "Created by 01a15e0a-…" in What changed.

**The shared dialog frame.** Manage dialogs use the Sandbox frame in `ui/dialog-frame.tsx`. With `dialogFrameContentClass`, the content is the only scroller. `DialogFrameHeader` keeps the title and a close named for its result ("Close without backing up") in view, and `DialogFrameFooter` keeps the buttons in view. The form dialogs (Back up now, Prepare encrypted backup, Confirm password) put an outline Cancel beside the action and open on their first field. The Backup schedule dialog shows Close at rest, and Discard changes and Save schedule only after an edit. Closing it after an edit (the close, Escape, or a click outside) asks "Discard unsaved changes?" first.

Correct: on a phone, Back up now keeps its title, the named close, and Cancel beside Back up now in view while the fields scroll.

Wrong: a "Saved · Discard · Save" bar before any edit, or a closed dialog that keeps an edit behind an "Unsaved changes" chip.

**New departments.** In the administrator's Organization editor, a settings group after Look and before Profile: the title "New departments" with the hint "Each department added in the Sandbox from now on starts with these.", then one label-left row "Created at publish" (the label stacks above on phones). The row holds the Sandbox Setup popover's four checkboxes in its order and words ("Groups · managers, members, viewers", "Dashboard", "Category", "Channel"), 32px rows from 1280px and 44px below with the label in the target, then "Board · always created" as muted text. With Category off, "The channel goes in no category." shows under it in warn ink with the warning icon. Each changed box counts as one change in the footer chip and saves with Save settings; Discard changes restores it. Before the read, and when the reply has no value, the row is the placeholder ("Unavailable"). The read-only view does not show the group, because only administrators open the Sandbox.

Correct: Category unchecked shows the warn line under it and "1 unsaved change" in the footer until Save settings.

Wrong: switches here and checkboxes in the Sandbox, or a box that saves at once beside a footer that still says "Saved".

**System health.** The page is a full-width band with panes under it (`docs/specs/system-health.md`: D23 to D34, SP-C1 to SP-C13). The band holds the headline sentence, the check line on the same row, and Check again. The first pane holds Parts of Slate Operations with Last 30 days. The last pane holds About this system and When something goes wrong, for every role. A middle pane holds Your organization and Installation, and it renders only when one of them does, so a member gets two panes and no blank column. Each pane scrolls alone, the last card in a pane takes the free height, and Last 30 days grows inside the first pane. Label-left rows follow the width of their card, not the viewport. Below 1280px the blocks stack in the same order, at full width.

Correct: the installation owner at 1440px sees the band, then Parts with Last 30 days, then Your organization over Installation, then About over the help card. The panes end on one line, and nothing scrolls at rest.

Wrong: one left-aligned column that scrolls as a whole beside a blank right half, or a member's grid that keeps an empty middle pane.

**Words.** One object keeps one word in the section, its dialogs, and Help: "backup schedule", never "policy"; "Manual" and "Automatic" for the source. Work on the server names "the person who runs your server". "Installation owner" names the in-app account, and only in refusals and the hidden-section notice ("Only the installation owner can do this.").

Correct: the Updates meta line "The person who runs your server installs updates."

Wrong: "Operator recovery required", or "Only administrators can request a backup." for an action that only the installation owner can do.

### Profile and Account settings (relayout)

Profile (`/profile`, `/profile?person=<id>`) and Account settings (`/settings`) use the slim grammar (`docs/specs/profile-sidebar-relayout.md`: layout direction, PD1–PD65, glossary PG1–PG35). From 1280px both pages stay still and only their panels scroll. Each page sets its own frame, so the shell has no branch for them.

**The Profile view.** Profile is read-only (N13). One header card holds the photo (88px, 64px on phones), the name as the page title (24px, weight 600), the job title in muted ink, the bio (at most 68ch), and the action button on the right (below on narrow screens): secondary "Edit profile" with `Pencil` on your own profile, or primary "Message" with `MessageSquare` on another person's profile when `can_message` is true. There is no empty dark band. Below the header, two panes fill the viewport from 1280px and scroll independently; below 1280px they stack in one scrolling column. Details holds label-left rows (`7.5rem` muted label column, 40px rows): Email (`mailto:` link), Phone (`tel:` link in `--action-text`), Role, Organization, and Account created (own profile only). Departments and Groups lists departments with their 8px identity mark (own departments show your level on the right; another person's shared departments show names only, never a level) and Groups as secondary chips under a hairline subheading (when only groups exist, the pane is titled "Groups"). A pane with nothing in it does not show. On your own full profile, an empty job title, phone, or bio is a link ("Add your job title", "Add your phone", "Add a short bio") to `/settings#identity`; another person never sees an empty field. A guest's view shows only the photo, name, and job title. A profile that is not available shows one default notice, "This profile is not available.", with "Go to your profile" and no Retry; the notice, the crumb ("Profile"), and the tab title never name the person. A failed read shows a destructive notice, "This profile could not load.", with "Try again".

Correct: another member's profile at 1440px shows the header card with "Ana Castillo", "Service Coordinator", bio, and "Message", over Details (Email, Phone, Role "Member", Organization) and "Departments you share" (names only, no levels) with Groups; no bio or empty pane shows when empty.

Wrong: an empty dark band above the profile, an "Account settings" button or access level on someone else's profile, an empty Departments pane, or "Ana Castillo is not available." for a person the viewer cannot see.

**Account settings and Preferences.** Both screens share `components/ui/settings-row.tsx` (the label-left row, its note and its error) and Account settings shares `components/ui/save-footer.tsx` with Manage › Organization. Account settings (`/settings`) shows the title "Account settings" (24px, 30px from 640px, weight 600) with a quiet "View your profile" link button in the header. From 1280px two panes fill the viewport: Identity on the left (at least 340px, 2fr) and Sign-in on the right (3fr); each carries `slim-ui` and scrolls on its own. Below 1280px one column scrolls with the frame. Identity holds the photo, display name, job title, phone, bio, and email (last), with a 104px muted label column from 768px (stacked on phones). The four text fields save through one pinned footer ("Saved", "1 unsaved change", "Saving profile…", then "Profile saved.", Discard changes while dirty, and Save profile, the page's one primary action); the photo saves at once with its own row status ("Uploading…", "Removing…", "Photo saved", "Photo removed"), and email saves through its dialog. Sign-in holds Password, Two-step, Active sessions (a scrolling list above the history), and Sign-in history (a fixed box with Event, Device, Address, and Time that loads 20 rows at a time as it scrolls). Preferences (`/preferences`, linked from the account menu) shows the title "Preferences" over two panes from 1280px: Appearance and Regional on the left (`slim-ui`, 152px muted label column from 768px) and Preview on the right (300px, 340px from 1440px). Appearance and Regional save at once, with one status line beside the title of the group changed last: empty at rest, "Saved" with a flow check after a change in this visit, or the shared status with "Retry preferences". Color is a radio group drawn as a segmented rail on the muted fill (28px segments from 1280px, 44px below); the checked segment takes the card surface and a `--rule` hairline. Preview shows only Today, Now, Amount, and a sample record whose Approve button is a picture, not a control. Old links (`/settings#look`, `/settings#regional`, `/settings/appearance`, `/profile#look`, `/profile#regional`) open Preferences at the matching group.

Correct: a color mode change on `/preferences` shows "Saved" beside Appearance; on `/settings`, typing a job title turns the Identity footer chip to "1 unsaved change" and enables Save profile.

Wrong: a Save button in each group, "Saved" beside Appearance before any change, or "Profile saved." in the footer after a photo upload.

**Sign-in and dialogs.** Sign-in is label-left rows with status words, not sentences. Email, the last Identity row, shows the saved address as plain text; Password shows no value, because the server sends no change date. Each has an outline "Change…" (quiet under the Slate slim skin) whose accessible name starts with the visible word ("Change email", "Change password"). Two-step is a `StatusWord` ("On" in flow, "Off" muted) with "Manage…". Sessions are 40px one-line rows from 768px (56px two-line rows on phones) in a bordered list: a device icon, the device and browser at weight 500 with the full user agent as its tooltip, "This device" as an `--action-tint` chip in `--action-text` on the current session, then the address ("Unknown address" when none) and "Last active" with the date and time, in 13px muted tabular figures. Each row ends in a ⋯ menu named for the device ("Session actions, Safari on macOS"), whose one item, End session, is named "End session, Safari on macOS". Below the list sits an outline "Sign out other sessions"; with no other session it says why ("No other sessions."). The end-session confirmation is titled "End session?" and names the device in its body. Change email and Change password use the shared dialog frame (a named close, a pinned footer, Cancel beside the action) and open on their first field (New email, Current password). The password dialog says "Other devices sign out after the change." before the action. Two-step has the framed header and "Close two-step", and its steps stay in the body (PD40). The end-session and unsaved-changes confirmations keep the plain alert dialog.

Correct: a 40px row "Safari on macOS · This device · 192.168.1.20 · Last active Oct 25, 9:41 AM" with a ⋯ menu named "Session actions, Safari on macOS, this device".

Wrong: four rows that all read "Safari on macOS, 127.0.0.1" with an unnamed End button each, or a two-step status that shows only inside its dialog.

**Searchable lists.** A `SearchSelect` whose popup carries `slim-ui` (Access, Manage, and Account settings pass it) has 32px options from 1280px; elsewhere, and below 1280px, options stay at least 44px (Grouped search). The chosen option has a 16px check at its end in `--action-text`, so it shows without the highlight. The popup is at most `min(20rem, var(--available-height))`, about 10 slim rows: it opens below its field when that fits, flips above only when it does not (the default collision flip), and then covers at most 20rem, so a field near the bottom of a phone screen never gets a tiny list.

Correct: the Regional timezone list at 1440px has 32px rows, "UTC+08:00 · Asia/Manila" with a check at its end, and stops at 20rem.

Wrong: a list of 400 zones as tall as the viewport that covers the header, or a chosen option shown only by its highlight.

**Phones.** Below 768px the 56px bar names no page on `/profile` and `/settings`: the page heading (the person's name, or "Account settings") is the title row under the bar, as the section title is in the Sandbox and Manage, because the bar beside its 44px controls cuts long names. Profile stacks the photo, name, and job title, then About, then Bio, in one column; Account settings is one column with the footer pinned at the bottom. Below 1280px every target is 44px, including the account menu items, the fill-hint link, the phone link, the Color segments, and the switch labels. The shared `Input` and `Textarea` take 16px text below 768px and 14px from 768px, so iOS Safari does not zoom when a field takes focus.

Correct: at 390px `/settings` shows the bar's controls, then "Account settings" as the heading row under the bar, and a tap in Display name does not zoom the page.

Wrong: "Account settin…" cut in the phone bar, or a 14px field that makes Safari zoom on focus.

### Signed-out pages

Home, sign-in, recovery, invitation setup, email change, and the setup guide each render `SignedOutFrame` once (`components/signed-out/signed-out-frame.tsx`; `docs/specs/signed-out-pages.md`). It holds the page's only header and only `main`, and both are server-safe, so a server page can use them.

**Frame.** The header is the workspace top bar (`data-skin="topbar"`): 56px, the card fill, a `--border` hairline under it, 16px sides (20px from 640px). The product link to `/` sits on the left: the product mark and "Slate Operations" at 14px weight 600, a 44px target below 1280px and 32px from 1280px. An optional action sits on the right; only home ("Sign in", outline, no icon) and the setup guide ("Back to sign in", ghost) have one, both 44px below 1280px and 32px from 1280px. `main#main-content` carries `data-skin="page"`, so each look draws its page ground, and the device's page spacing and the 44px floor apply as in the workspace. The header and `main` sit in the body column and `main` takes the rest of the height; no part sets `min-h-screen`, which would add 56px of scroll. The frame adds no status or alert of its own.

**Mark.** Before sign-in the page knows the look, not the organization, so the band shows the product, never an organization name or logo. `ProductMark` (`components/brand/product-mark.tsx`) is the one product mark: a 32px square with the medium corner, `--foreground` fill, and "SO" in `--background` at 12px weight 700, `aria-hidden` because the words beside it name the product. It uses the classes of the `WorkspaceLogo` fallback, so it matches the default organization mark. No page draws its own "SO" block; inside the workspace the shell shows the organization (Navigation), not this mark.

**Form panel.** Sign-in and recovery use `SignedOutPanel` (`components/signed-out/signed-out-panel.tsx`): one column at most 24rem wide, centered with `m-auto` in the space under the bar (not `items-center` on `main`, so a tall form keeps its top on a short window). In order: the `h1` page title with `data-slot="page-title"` and the `PageHeader` title classes (24px, 30px from 640px); a 14px muted description on a 24px line, 6px under it; a full-width `Card` with `slim-ui` and 20px padding at every width, 24px under the description, holding the notices first and then the form (groups 16px apart); and one 14px muted footer line, centered, 24px under the card, whose sentence and `--action-text` link share one `<p>`. No icon sits over the title. Fields and the full-width primary button are 44px below 1280px and 32px from 1280px; form buttons have no icon and keep their width while pending. Invitation setup, email change, and the setup guide take the frame only and keep their earlier content inside it until their own pass.

**Home.** One region at most 72rem wide, 16px sides (28px from 640px). From 1024px it has two panes, centered in the height under the bar and 64px apart: the hero, and the "How it works" card (at most 28rem). Below 1024px the hero comes first and the card follows 40px under it. The hero title is 36px (48px from 1024px), weight 700, line height 1.1, -0.025em, with `data-slot="page-title"`: the one title step above 30px in the product (Typography). Under it sit 16px muted text on a 28px line (at most 36rem), "Open workspace" (the page's one primary, large, 44px at every width, with its arrow), and one 14px muted line on how staff join, with no icon. The title is PRODUCT.md's public line with the fixed word "organization", because nothing on the page moves unless a person acts on it. The card is a `Card` with a 16px card title and an ordered list of three rows divided by hairlines: the step number in the code face (12px, muted, tabular), then a 14px weight-600 step title over a 14px muted sentence. There are no check circles and no footer.

**Session check.** The page owns the check and keeps its frame on screen. `busy` sets `aria-busy` on `main`; `actionsHidden` hides the header action and `contentHidden` hides the panel's card content and footer line, both with `invisible`, so the layout keeps its space. Home also hides "Open workspace" the same way. A signed-in visitor sees the bar, the title, and the empty card, then the redirect; an anonymous visitor or a failed check gets the full page. Nothing covers the page, and no "Checking…" text shows.

Signed-out pages are not still pages: the band spans the window, the forms stay centered, and home fills the width with its two panes from 1024px.

Correct: at 390px, sign-in shows the band with the mark and "Slate Operations", "Welcome back" as the page's one `h1`, and the card with Email, Password, and Sign in; during the session check the title and the empty card are already there.

Wrong: a split sign-in page whose left half is ground on ground and holds the only `h1`, a blue "SO" block or the last organization's logo in the band, or a "Checking your session…" cover.

### Organization look picker

A radio group of three compact rows: one across in a settings panel narrower than 30rem (a phone), else two across. Each row shows a 44×40px chip drawn with that look's own tokens (`data-theme-preview`): a table card on the look's canvas with the department band and "Aa" in the look's type, then the name and a check. The checked row takes an `--action` border and ring. The full canvas swatch (a department head with its identity mark, and a table card with a header and two field rows) closes the Preview pane, drawn in the chosen look with no name beside it, so a look never changes the page's words; a reader's Look group shows the chip and name as text. Do not nest a second size container inside the settings container: with one nested, the look radios sometimes had no layout box (0px wide) for seconds after load in parallel test runs; without it, 63 repeated runs passed. The look is saved for the workspace; each person keeps their own color mode.

**Organization settings columns.** The settings body is a size container (`@container/org`). Organization profile comes first and is always open: the logo, its buttons and the mark at the left, then Name in larger text, Legal name and Description, then Contact with one line that says what people see in Help. From 36rem of its own width the logo has its own column; from 46rem Contact has one too. Between 46rem and 62rem the profile labels sit above their fields, so a long name shows in full; from 62rem they sit at the left. Below the profile, from 46rem, Region is at the left, Look and New departments at the right, with a `--rule` line between them and a 7.5rem label column. A narrower body stacks the groups in the same order. At 1920×1080 every group and Save show without scrolling; at 1440×900 New departments scrolls in the panel. In the Preview, the profile field in use lights up its place with `--action-tint`.
Correct: at 1440×900 the panel shows Organization profile, Region, Look, and Save, and the page itself does not scroll.
Wrong: the panel hides groups behind tabs to avoid the scroll, or drops its scroll so an open Profile is cut off.

### Access overview (dashboard)

The Access Overview answers "who is here" and "what needs attention", from existing data only, and stays still from 1280px.

- **Who's here:** one line with tabular figures ("5 signed in now · 8 in the last day · 16 in the last 7 days, of 35 people", then " · 3 disabled not counted" when any are disabled), the people signed in now as small chips (the viewer last, "+n" to Security), and one bar of everyone by last sign-in, as ranges that never repeat a phrase of the line: Now, Under a day, 1–7 days, 7–30 days (a ramp from `--action` to a faint tint), Older (`--rule-strong`), Never signed in (hatched), Invited (outlined). "Now" counts the roster that the chips show, and the line's other counts never fall below it. The bar has a full accessible sentence in the same words. Legend words that open a filtered list are in `--action-text`; the time ranges are plain ink.
- **Recent sign-ins:** Access rows with the time, the person (or "Unknown account"), the address, and a dot and a word in a fixed 6rem column (Signed in, Failed in danger, Locked in warn). A row from an earlier day stacks the day in 12px muted ink ("Yesterday", a weekday within 7 days, else "Oct 21") over the time, inside the same 40px row and 4.5rem column; today shows the time alone. Days follow the organization time zone.
- **Needs attention:** first in reading order (on a phone it comes before the sign-in feed); only items above zero, in severity order, as 40px rows (56px below 1280px) with a toned icon, a bold count, and a verb ("Review", "Add to groups", "Show"); then one "All clear: …" line that names the zeros. The header count counts every row. From 1280px the rows take their height and Access by department keeps at least 9.5rem under them; when the rows need more, the body scrolls, and the cut row is the cue. Below 1280px the frame scrolls as one and every row shows.
- **No manager:** after the count rows, one row per department without a manager, in department name order: the `UserRoundCog` icon on the muted tile, the department name in bold (it wraps and never truncates), "has no manager", and "Add a manager" (accessible name "Add a manager: Sales has no manager"). The verb opens the department's managers group on its Members tab. When no managers group is found, it opens the Create group dialog if the groups read is complete, and the Groups list while that read loads, fails, or is partial. The rows come only from the server's list of departments without a manager, never from the "M 0" of Access by department, and each shows by name from the first 100 departments. With none, the All clear line names "departments without a manager".
- **Access by department:** the first 100 departments in name order ("Showing the first 100 of 121 departments." when there are more), each with its mark, the people who can reach it, and a level bar that differs by pattern, not hue: Read outlined, Write hatched, Manage solid `--action`. The counts ("R 8 · W 0 · M 3") replace the bar on hover, focus, and touch. A guest counts at Read; administrators are named apart ("2 administrators manage all.").
- **Overflow:** a card that scrolls always shows that it does. The sign-in feed scrolls inside from 1280px and loads 20 older rows at a time (time cursors over the merged events, so no row is skipped or repeated); its footer names the time range of the loaded rows. Below 1280px only **Load more** adds rows, so Access by department stays in reach. Needs attention and Access by department scroll inside, with a soft bottom fade and an edge shadow while more is below (neither covers a focused row), the header count, and for departments a footer count ("2 of 14 shown"). One shared hook (`useScrollCue`) drives these two.
- **States:** each block draws its frame first and its own skeleton; a failed read shows `ReadError`, few words ("Needs attention could not be loaded.").

### Access account policy

The Security page and its policy dialog keep the policy quiet until someone changes it.

- **Dialogs in Access:** a long Access dialog keeps its header and footer in view (sticky) and has a named close button ("Close new group", "Close invitation"); on a phone the dialog is the only scroller. A disabled Save at rest says why ("No changes to save."). The member picker says "Add" and "Remove" in words.
- **Frame below 1280px:** the Still Page Rule holds from 1280px. Below it, the whole Access frame scrolls as one, so the title and header buttons scroll away.
- **Reset two-step:** shown only when the person has two-step on.

- **Summary:** one card with one line of facts ("12-character passwords · Two-step for administrators · 60-minute timeout"), the viewer's own line ("Your two-step verification: Off · Set up"; in warn ink with "required for your role" when the policy requires it), and one button: Edit policy for the installation owner, View policy for everyone else. Below 768px "Set up" takes its own line, so the wrapped text keeps its line height.
- **Dialog:** label-left rows from 768px. The common settings come first (roles that must use two-step, days to set up two-step, session timeout); allowed addresses, password rules, session limits, history, and sign-in attempts go in Advanced. The footer is fixed: the save-state chip ("Unsaved changes", "Saved", or "Changes discarded" with Undo), any save error as `role="alert"` above the buttons, then Cancel, Discard changes, and Save settings. A viewer who cannot change the policy sees the values as text on the sunken fill and a footer with one Close.
- **Quiet danger:** "End all remote sessions" is an outline button in danger ink with no fill. Its confirmation names the count ("Signs out 4 sessions on 1 person"), and the result is a toast that says how many are still active.
- **Session rows:** the device line drops unknown parts and says "Unknown device" once; on phones only the current row shows a status word, and the sign-in address stays visible.
- **Stockroom:** the "Saved" chip is an outline chip, so it takes the brown label tint like every neutral label.

Correct: a non-owner administrator opens View policy and reads "Session timeout 60 minutes" on the sunken fill, with one Close in the footer.

Wrong: a disabled select for every setting, or a save error at the top of a dialog that the person has scrolled past.

### Sandbox canvas (signature)

An ERD-style canvas of the owner's own structure, drawn in the same materials as the website and the film. Departments are named frames on their own sheet (`--dept-n-sheet`) with a head band (`--dept-n-band`), a 3px top edge in the department color (the frame's own shape, clipped), an identity mark, and the name in `--font-display`. Modules are compact 232px table cards on `--dept-n-module`: a 34px header (`--dept-n-card`) with a table glyph and the table name, then 26px field rows with the name on the left in `--canvas-field-ink` and the type label on the right in `--canvas-type-ink` (`--font-code` in Slate and Whiteboard, `--font-ui` in Stockroom), on `--dept-n-stripe` for alternate rows. A filled dot marks a required field; a hollow dot marks an optional one. Lines join tables at 1.6px and end in an arrowhead: a relationship is dashed in `--action`, a handoff is solid in `--canvas-edge` (the Dash Means Link Rule). Each line has a label chip (`--canvas-label-*`; `--action-text` ink on relationships) at the middle of the line, or at the first stop along it (35%, 65%, 20%, 80%) that no other line crosses, no table covers, and no other label overlaps. Hovering a module or line traces its connections in `--flow`, and only traced lines drift (2.4s per cycle) in every look. The Key (closed by default, opens upward) names relationship, handoff, required field, and optional field, and says in one line what a module and a line are. The minimap hides text and lines and shows frames and tables. When department frames or module tables cover each other, the canvas notice bar says "Some departments or modules overlap." with Auto-arrange and Dismiss; Dismiss holds until the layout changes, and Auto-arrange spaces rows by the drawn table height, so it never makes an overlap itself. Under reduced motion, the drift and the trace fade stop.

The **element bar** holds an element's create controls. It is not canvas content: it is drawn at screen scale over the canvas, so it reads the same at every zoom, and it keeps the slim sizes and the 44px floor. It is a `--surface-raised` bar with a 1px inset `--rule` edge, `--lift-raised`, the `rounded-md` corner, and 3px padding. Its ghost buttons carry an icon and one word (`+ Module`, `+ Field`, `Connect`) at 13px weight 500, 28px tall from 1280px and 44px below; the button whose popover is open takes the 14% ink tint. Accessible names name the result and the parent ("Add module to Sales", "Add field to Orders", "Connect Orders to another module"), and the bar is a group named "Orders actions". A department's bar never covers the name or the module count. It tries three places in order: in its head band after the name; 6px above the frame when it would reach the count; and, when that space is outside the canvas pane, 6px under the head band inside the frame, its right edge under the count's right edge and never left of the identity mark (a frame narrower than the bar lets it hang past the right edge). A department focused from the Structure tree or a link opens with its frame top at the bar's height plus 12px under the pane top (at least 24px), so a bar too wide for the band sits above the frame; the inside place shows only after a pan, and there it can cover the right end of a module header until the canvas moves. A module's bar sits 6px under its card, aligned left, where the next field appears; it moves above the header when the card bottom is out of view, and to 6px under the header, over the first field rows, when the space above is outside the pane too. A selected field shows its module's bar. The selected element's bar always shows. Another element's bar shows after the pointer rests on it for 120ms or when its Structure row takes focus, stays 300ms after the pointer leaves, and hides while the canvas pans, zooms, or drags. Below 768px only the selected element's bar shows, pinned to the bottom of the canvas pane with an 8px inset: the department mark and the element name, then 44px controls. Connect with fewer than two modules is disabled with "Add a second module first.".

An element that the entry added shows the **saving mark** until its save confirms: its name in `--ink-muted` and a small static ring at the row end (a `--rule-strong` circle with an `--ink-muted` arc). It is never an error and never moves. The Structure row carries the same mark, so the mark stays visible when another card covers the canvas row. The newest added row keeps a 12% `--flow` tint on the canvas field row and the Structure row until the next add. While Connect is open, the chosen target card takes a dashed 1px `--ink-muted` edge (4 3), a preview of the dashed relationship line.

### OpenComms conversation (signature)

A conversation is a header, a timeline, and a composer between the conversation list and the right pane (Layout). Every refusal says why, in place, and keeps the draft.

- **Header:** 48px from 640px and 56px on phones: the conversation icon from 640px, the name as a section title (`data-slot="section-title"`), the inline scope ("Organization" or "Department · Sales" with the Sales mark), and the topic in 12px muted text on one line from 1024px. An icon-only `Search messages` button, `Threads`, `Pinned`, and `Members` (with a visual count; `Members` keeps that exact accessible name) show as words from 1100px and icons only below, with `Channel settings`, from 768px. Below 768px a `Conversation menu` (`...`) replaces `Details`; it starts with the scope and topic as plain text, then holds `Threads` (a dialog of this conversation's threads), `Pinned messages` (a dialog), `Members`, `Channel settings`, and `OpenComms menu`.
- **Connection strip:** a `role="status"` line above the panes, visible only for a problem: Reconnecting (only after 3 seconds, so a short drop shows nothing), Offline with a ghost "Try again", or "Live updates paused in this tab" with a ghost Refresh. Connecting and Live are for screen readers only and take no height. It is `aria-busy` while it connects.
- **Timeline dividers:** a day divider is a 12px muted label between hairlines. The "New messages" divider is a named separator in `--action-text` at weight 600.
- **Messages:** a 32px + 1fr grid aligns the body under the author name; grouped messages show a hover/focus time in the left gutter (`aria-hidden="true"`) unless timestamps are off. A message has a desktop hover/focus action bar (`Add reaction`, `Reply`, `Message actions: <label>`) that stays visible on coarse pointers from 640px; phones show only the 44px `Message actions` button. A file is a 32px one-line download button (`Download <filename>`) with a 24px rounded preview image when previews are on; when downloads are off, the reason wraps below the name on phones. A record card is one 32px line (`Open record: ...` and `Open in OpenView: <title>`) whose title shortens to one line with the full title in its name. Link previews are 44px tall below 1280px, and a long site name shortens before the title.
- **Composer:** one line that grows to 140px; the send shortcut ("Enter to send" or "Ctrl + Enter to send") is the Send button's title. Record and Schedule strips are one 32px line with an X that returns focus to the message box; the Schedule strip wraps when its panel is narrow (a 320px thread panel or a phone), and the record select is disabled when the person cannot post and stays marked expanded while shown. Schedule changes Send to a Clock named "Schedule message". Threads and phones group upload, emotes, record, and schedule under `+` ("Add to reply" / "Add to message").
- **Cannot post:** a default notice above the composer gives the reason ("This channel is archived. Restore it to post.", "Your role cannot post in this channel."), and the input is disabled.
- **Slow mode:** Send is disabled, and a 12px muted `role="status"` line under the composer counts down ("Send available in 12s"); the input's description points at it.
- **Other refusals:** a compact destructive notice above the input, with the server's wait when there is one ("Too many attempts. Try again in 5s."), or the mention limit ("This conversation allows 3 mentions per message."). A send that fails after it left shows "Not sent" in a destructive notice with Retry message.
- **Side panels:** a thread, the members, and a linked record share a 48px header (56px on phones) with a Close button. A thread names its state (Resolved, Locked, Archived) beside its title and keeps Follow, Resolve, Copy thread link, and Thread settings in one `Thread actions` menu; the first message scrolls with the replies, and `Also send to channel` is a small checkbox under the message box. Members are one-line rows (32px from 1280px, 44px below) with the access level at the end, under Online, Away, and Offline; an empty group is not shown. Linked record facts put the label left, and an empty value is not shown.
- **Threads and Pinned messages:** hairline rows, 40px from 1280px and 44px below, in a small window that loads its content when it opens. A message without text is named by its files, or "Linked record".
- **Person card in OpenComms:** the label is left, empty details are not shown, and opening the card reads it again; "Try again" shows only after an error. Other pages keep the full card.
- **List pages:** Inbox, Activity, Threads, and Browse channels have a 48px header with a back arrow (`Back to conversation`) and hairline rows, 40px from 1280px and 44px below. A Browse row adds the scope and the topic.
- **Message search:** the words, then one wrapping row: `Where`, the filters in use, `Add filter` (Who, When, Has, Is), and `Clear filters`. The focus goes to a filter when it is added, and to its neighbor when it is removed. From a list page, `Where` starts at all readable conversations. On phones the filters stack with their labels left.
- **New message:** one segmented pill chooses Direct message or Group message.
- **Mention picker:** "@" opens an inline listbox above the input: a hairline border, medium radius, at most 160px tall and 8 names, 44px rows. The active row takes the secondary fill, and the input keeps focus through `aria-activedescendant`. The query may hold spaces while a name still matches; Escape, a choice, or no match closes the list.
- **Unavailable conversation:** the shared `Empty` state with "This conversation is not available.", "It may have been removed, or you may not have access.", and one "Try again" action. The header reads "Not available", there is no composer, and the member, thread, and pinned lists stay empty (The Same Answer Rule).

## Do's and Don'ts

### Do:

- **Do** use semantic tokens (`bg-card`, `text-muted-foreground`, `var(--canvas-edge)`) and never a raw color or a Tailwind palette color in a component.
- **Do** add a new token to Slate light, Slate dark, and every look's light and dark blocks in the same change, and add any new text pair to the contrast guard.
- **Do** restyle a look only through tokens and the named skin places, and keep `theme-parity.spec.ts` passing.
- **Do** keep each signal to its one meaning: action acts, flow shows movement and success, warn asks for attention, danger destroys.
- **Do** put a department's identity color beside its name every time it appears.
- **Do** time every transition with the motion tokens and give it a `prefers-reduced-motion` path that keeps meaning (fades, color) and drops travel.
- **Do** show `SampleDataNote` on every screen that runs on sample data, and name the real publish state in the Sandbox header.
- **Do** put a panel's less common controls in its one closed Advanced block, last in the panel, and give every disabled control its reason.
- **Do** show a value that the viewer cannot change here as text on a sunken block, and keep disabled controls for actions the viewer cannot take now.
- **Do** show an access level or a count as a word or a number; Manager is the one tinted level.

### Don't:

- **Don't** add, remove, or reword DOM for one look. Correct: a CSS rule on `[data-slot="badge"]`. Wrong: a Stockroom-only "Labelled" text.
- **Don't** transform case anywhere except page titles; labels, chips, table heads, and card titles can show names people typed.
- **Don't** let a look erase the difference between a relationship line and a handoff line; the Key must match the canvas.
- **Don't** override Card, Badge, or the canvas cells with a per-look class; set `--card-edge`, `--card-lift`, and the canvas skin tokens instead.
- **Don't** set a color, fill, radius, edge, or lift in an unlayered skin rule when an instance may override it; read a token in the base class instead (`--button-edge`, `--button-ink`, `--data-ink`).
- **Don't** use photo textures, handwriting fonts, glossy gradients, or glass; a flat 1px CSS-gradient pattern from the look's own material is allowed on the page ground and the canvas only.
- **Don't** read a look-private token (`--wb-*`, `--sr-*`) in a component.
- **Don't** use a sideways or solid block shadow; a zero-blur lift is a vertical ledge of at most 2px.
- **Don't** use warn and danger hues closer than 30°, or an action color that reads like body ink.
- **Don't** copy token values into other documents; point to `globals.css`, `themes/*.css`, and this file.
- **Don't** put two choices that each need a description in a select or a segmented control; use radio cards.
- **Don't** give a missing resource and a forbidden one different states, names, or actions.

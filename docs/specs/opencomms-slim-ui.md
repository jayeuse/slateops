# Spec: OpenComms Slim UI

> **Status: in progress (2026-12-24), PR #200.** Approved on 2026-12-24.

Build spec for the approved OpenComms prototype. The part numbers PR 13 to PR 19 are steps of this spec, not GitHub numbers. Frontend only; no server, schema, API, or Realtime changes.
Prefixes: `C/` = `frontend/src/components/systems/comms/components/`, `T/` = `frontend/tests/http/`.

## Contract

- **Outcome:** All `/comms` surfaces follow `DESIGN.md` ("Slim controls") and the approved prototype.
- **Keep:** Permissions (`D3`, `D27`, `D43`–`D45`), audit, Realtime/SSE, drafts, deep links (`?conversation=`, `?thread=`, `?message=`, `?panel=`, `?view=`, `?tool=`, `?settings=`), refusals, pane resize/widths, 4 looks (light/dark), `T/comms-js-budget.spec.ts` `<575,000` bytes.
- **Keep outside OpenComms:** `PersonCardPopover` (`frontend/src/components/person-card.tsx`) stays unchanged outside `/comms`. Access, Boards, Manage, OpenView, and `T/theme-parity.spec.ts` pass unchanged.
- **Exclusions:** No server changes, no new features, no merging `PersonCardPopover` with `ProfilePopover`, no JS budget raise.
- **Verified sources:** `docs/specs/opencomms.md` does not exist; D2/D18 are in `docs/plans/opencomms.md`, D44/D45 in `docs/specs/opencomms-department-access.md`. Live cold JS on `main` was not measured here (last CI record: ~572,800 bytes).

## Shared rules

### Breakpoints (1440 / 1024 / 390)

Controls are 32px from 1280px (`xl:`) and >=44px below 1280px.

|Surface|1440px (>=1280px)|1024px (768–1279px)|390px (<640px)|
|---|---|---|---|
|Controls|32px; pills/tabs 28px; checkboxes 14px; switches 28×16|>=44px (incl. settings tabs & menus)|>=44px; 16px inputs; no horizontal scroll|
|Frame|2–3 resizable panes|2 panes; right pane in `Dialog`|1 pane + Back (`Conversations`)|
|Header|48px; words >=1100px; Search icon|48px; icon-only actions; Search icon|56px; Back, title, Search, `Conversation menu`|
|Rows & hover|32px rows; row `...` & message bar on hover/focus|44px rows; hover/focus actions|44px rows; row `...` always visible; 44px `Message actions` only|
|Composer|1 line->140px; 4 32px icons + Send|1 line->140px; 44px icons + Send|`+` (`Add to message`), 1-line box, 44px Send|
|Settings|860×640px; 200px rail; 176px label-left|Viewport-fit; 44px rail tabs; label-left|Sheet; `Settings section` select; stacked labels (switches inline)|
|Admin tools|Two panes (`xl:grid-cols-2`), own scroll|Stacked, one scroller|Stacked, one scroller|

### Shortcuts and focus return

Gated on `keyboardShortcuts === true && !disabled` and inactive when any `[role="dialog"]` is open.

- **Cmd+K / Ctrl+K** (`/comms` only; `AppShell` keeps Search workspace elsewhere): saves `previousFocus`, switches phone to list (`setMobileConversation(false)` below 768px), focuses Find (`Search conversations`), selects text. `Escape` clears text; `Escape` when empty returns focus to `previousFocus` (restoring the phone conversation if left). Picking a person focuses the new composer (`focusComposerWhenReady`). Picking `"Search messages for “<query>”"` opens submitted `CommsSearch`; closing returns focus to Find.
- **Alt+F** (`preferences.shortcuts.search`): saves `previousFocus` and opens `CommsSearch` (focusing `What`) at all widths. Closing restores `previousFocus` if visible (e.g. composer), else header `Search messages` (or phone `Conversation menu`).
- **Alt+N** (`preferences.shortcuts.newMessage`): unchanged; focuses `composer-<id>`.

### Hover actions: keyboard and screen readers

- **List row `...` (`RowEditMenu`):** `opacity-0 pointer-events-none` on desktop at rest, `opacity-100 pointer-events-auto` on `:hover`, `:focus-within`, or open; always visible below 768px / `pointer: coarse`. Never `display: none` or `aria-hidden` (Tab reaches it; reads `"Channel/Conversation/Category actions: <name>"`). Hides unread badge/note underneath on desktop. `Shift+F10`/`ContextMenu` opens it and returns focus to the button.
- **Message hover bar (`MessageMenu`):** desktop `role="group" aria-label="Message actions"` holds `Add reaction`, `Reply`, and `Message actions: <label>`. `opacity-0 pointer-events-none` at rest; shown on `:hover`, `:focus-within`, or open popup; Tab reaches allowed actions (`Add reaction`/`Reply` render only when `mutable` and permitted). Hidden below 640px where 44px `Message actions: <label>` stays visible. `Shift+F10`/`ContextMenu` restores focus to `<article>`.
- **Grouped hover time:** left-gutter `<time>` shows on `:hover`/`:focus-within`, `aria-hidden="true"` (`<article>` `aria-label` carries author and time).

### JS budget (`T/comms-js-budget.spec.ts`: 575,000 bytes)

Measure cold gzip on `main` before PR 13 and on every PR 13–19. Never raise `coldTargetGzipBytes` (`575_000`); keep `<573_000` to clear the 2,000-byte CI warning.

- **Removed from cold chunk:** PR 14 deletes `C/quick-switcher.tsx`, drops `Switch conversation` from `CommsSkeleton`, and drops `Workspace threads` + `CommsThreadList` import from `C/comms-dialogs.tsx`. PR 15 removes multi-line `Attachment` cards and `Card` link previews from `C/message-timeline.tsx` and `Details` from `C/conversation-header.tsx`. PR 16 lazy-loads `Threads`/`Pinned messages` popover bodies in `C/conversation-header.tsx`, removing `CommsThreadList` and `ToggleGroup` from cold JS.
- **Kept on demand (`dynamic`/`React.lazy`):** `RightPane`, `ThreadPanel`, `CommsDestinations`, `CommsSearch`, `ChannelDialog`, `DirectDialog`, `CommsSettingsDialog`, `CommsToolsDialog` (`AdminTools`), `PeopleMatches`, `C/comms-loading-panels.tsx`. Never statically import `SettingsRow`, `Slider`, `motion`, or lazy dialogs into cold files (`page.tsx`, `comms-layout.tsx`, `conversation-list.tsx`, `conversation-row.tsx`, `conversation-header.tsx`, `conversation-view.tsx`, `message-timeline.tsx`, `message-composer.tsx`, `comms-dialogs.tsx`, `floating.tsx`). Reuse cold icons.

### Accessible name changes (all others stay)

|Old|New|PR|Why|
|---|---|---|---|
|`Switch conversation` button/dialog|Removed; `Cmd+K` focuses `Search conversations`|14|Inline Find replaces Switcher|
|`Browse threads` & `Workspace threads`|Removed|14|Duplicated `Threads` row|
|4 flat `Mute … <time>` items|`Mute channel/conversation/category` submenu -> 4 times|14|Cuts menu from 12 wrapping rows to 9|
|`Details` phone button|`Conversation menu` (`...`)|15|One phone menu replaces strip|
|`Search messages` header `textbox`|`Search messages` header `button`|15|Frees 190px in 48px header|
|Thread header/footer `button`s|Same names as `menuitem`s in `Thread actions`|16|48px thread header|
|`Reload person card` (Comms only)|Removed at rest; error keeps `Try again: person card`|16|No reload without error|
|6 filter chips (`Who:`, `What:`, …)|`Where` select + `Add filter` (`Who`/`When`/`Has`/`Is`)|17|One filter row like N6|
|`Advanced settings 0 changed`|`Advanced settings` (0) or `Advanced settings <n> changed` (>0); omitted if no common fields|18,19|Drops `"0 changed"` and empty bars|
|`Change to restore` & `Before and after`|Removed; clicking history row updates right pane|19|Two-pane Settings history|

---

## PR 13: Slim controls and loading skeletons

- **Files & components:** `frontend/src/app/globals.css`; `C/comms-layout.tsx` (`CommsLayout`, `CommsSkeleton`); `C/comms-skeletons.tsx` (`CommsMessageRowSkeleton`, `CommsTimelineSkeleton`, `CommsConversationListSkeleton`, `CommsMembersSkeleton`, `CommsSearchSkeleton`, `CommsThreadRowsSkeleton`, `CommsExportJobsSkeleton`, `CommsComposerFrame`); `C/comms-loading-panels.tsx` (`CommsModerationSkeleton`, `CommsHistorySkeleton`, `CommsOutboxSkeleton`, `CommsMessageHistorySkeleton`, `CommsAppearanceSkeleton`, `CommsAccessSkeleton`); `C/comms-dialogs.tsx` (`DialogLoading`, `CommsDialogs`); `C/floating.tsx` (`FloatingList`, `EmojiPicker`, `ProfilePopover`, `MessageMenu`, `RowEditMenu`); `C/comms-menu.tsx` (`CommsMenu`); `C/configuration-frame.tsx` (`ConfigurationFrame`); `C/comms-search.tsx` (`CommsSearch`); `C/direct-dialog.tsx` (`DirectDialog`); `C/confirm-action-dialog.tsx` (`ConfirmActionDialog`); `C/tools-export.tsx` (`ExportTools`); `C/tools-management.tsx` (`ManagementTools`); `C/settings-dialog.tsx` (`CommsSettingsDialog`, `SettingsLoadingPanel`).
- **What changes:** Add `slim-ui` to `CommsLayout` root, `CommsSkeleton`, `DialogLoading`, and every Comms portal. In `globals.css`, exclude `[data-size="icon-sm"]` and `[data-size="icon-xs"]` from `.slim-ui` button `padding-inline: 0.75rem` (fixes squished composer icons), and enforce `min-h-11` on `.slim-ui` portal `[role="tab"]` and controls below 1280px (fixes 28px settings tabs at 1024px). In `ExportTools` and `ManagementTools`, put `min-h-11 xl:min-h-8 items-center` on `Field` and `flex items-center` on `FieldLabel`. Slim all Comms skeletons to 32/40px (`xl:`) and 44px `<1280px`.
- **What must stay:** Control names, layouts, focus traps, and Access/Boards/Manage/OpenView/Sandbox size & theme parity (4 looks, light/dark).
- **Criteria:**
  1. **N9-13.1:** At 1440px, controls are 32px and all 4 composer icons plus Send render 16px SVGs inside 32×32px buttons.
  2. **N9-13.2:** At 1024px and 390px, every Comms control (incl. settings tabs) is >=44px tall.
  3. **N9-13.3:** In Export and Templates at 1440px, checkbox and label centers align within 2px.
  4. **N9-13.4:** Skeletons match slim heights at 1440px and 44px below 1280px.
  5. **N9-13.5:** Access, Boards, Manage, OpenView specs and `T/theme-parity.spec.ts` pass unchanged.
- **Existing tests to update:** None.
- **New tests first:** `T/comms-accessibility.spec.ts` (1440px 32px controls + 16px composer SVGs; 1024px/390px >=44px incl. settings tabs); `T/comms-tools.spec.ts` (Export & Templates checkbox alignment <=2px).

---

## PR 14: Frame and conversation list (Table A)

- **Files & components:** `C/connection-banner.tsx` (`ConnectionBanner`); `C/comms-layout.tsx` (`CommsLayout`, `CommsSkeleton`); `C/conversation-list.tsx` (`ConversationList`); `C/conversation-row.tsx` (`ConversationRow`, `ConversationCounts`); `C/comms-menu.tsx` (`CommsMenu`); `C/floating.tsx` (`RowEditMenu`); `C/comms-dialogs.tsx` (`CommsDialogs`, `useCommsDialogs`); `C/people-matches.tsx` (`PeopleMatches`); `C/quick-switcher.tsx` (delete); `frontend/src/components/systems/comms/page.tsx` (`CommsScreen`); `frontend/src/components/systems/comms/state/use-comms-navigation.ts` (`createCommsNavigationActions`); `frontend/src/lib/shortcuts.ts`; `frontend/src/components/help/help-panel.tsx` (`HelpPanel`).
- **What changes:**
  1. `ConnectionBanner`: `sr-only` (0px) when `"live"`, `"connecting"`, or pre-3s `"reconnecting"`; 32px (`xl:min-h-8 min-h-11`) strip + `"Try again"`/`"Refresh"` on problems; drop `organizationName`. Slim `CommsLayout` refresh/error bars to 32px in flow.
  2. Delete `quick-switcher.tsx`. Wire `Cmd+K`/`Ctrl+K` + Escape return on inline Find (`Search conversations`, `placeholder="Find"`, `⌘K`/`Ctrl K`). Typed query lists conversations, `PeopleMatches` (non-guests), and `"Search messages for “<query>”"`.
  3. Replace 2×2 views grid with 3 single-line 32px icon rows (`Inbox`, `Threads`, `Activity`). Put `Browse channels` in `CommsMenu` and `+` (`Browse or create a channel`) beside `Channels`. Keep header `+` (`Create channel`, `preloadChannelEditor`) and `Create category`.
  4. Slim conversation rows and `Records you follow` to 32px (`xl:`) with hover/focus `...` (always on phones). Hide empty `Starred`, `"No channels here."`, DM hint (managers keep empty category headers). Collapsed categories still show open and unread channels.
  5. Keep `CommsMenu` 240px one-line; drop `"Browse threads"` and `Workspace threads` modal. Collapse 4 mute items into `"Mute channel/conversation/category"` submenu (4 times); put `"Archive/Restore channel"` last after a divider. Sync `CommsSkeleton` (no Switcher, 3 nav rows, `members = false`).
- **What must stay:** Pane resize, Home/End resize, saved widths, `firstRun` state, `channelsHidden` notice, guest limits, notification radio submenu.
- **Criteria:**
  1. **N9-14.1:** Live strip = 0px with `"Live"` in `status`; problem states show 32px strip + retry/refresh; refresh notice = 32px.
  2. **N9-14.2:** `Cmd+K`/`Ctrl+K` focuses Find; typing shows matches, people, `"Search messages for “<query>”"`; Escape clears then restores focus.
  3. **N9-14.3:** `Inbox`/`Threads`/`Activity` are 32px icon rows; `Browse channels` opens from `OpenComms menu` and `+` beside `Channels`.
  4. **N9-14.4:** Conversation and `Records you follow` rows = 32px at 1440px; `...` shows on hover/focus (always at 390px), Tab-reachable.
  5. **N9-14.5:** Empty sections/hints hide (managers keep empty categories); collapsed categories keep unread and active channels visible.
  6. **N9-14.6:** `OpenComms menu` = 240px without `"Browse threads"`; row menu = 9 items, `"Mute"` submenu (4 times), `"Archive"` last; resize/saved widths persist.
- **Existing tests to update:** `"Live"`/`"Conversation connection"` (9/10 files: `T/comms-accessibility.spec.ts`, `T/comms-attention.spec.ts`, `T/comms-cold-requests.spec.ts`, `T/comms-connections.spec.ts`, `T/comms-late-authors.spec.ts`, `T/comms-live-core.spec.ts`, `T/comms-phase-a-finish.spec.ts`, `T/comms-presence-typing.spec.ts`, `T/comms-query-loading.spec.ts`, `T/comms-refactor-journeys.spec.ts` — visual-strip checks only); `Switch conversation` (`T/comms-sidebar.spec.ts` 296–301/432/509/890, `T/search-panel.spec.ts` 333–354, `T/help-panel.spec.ts` 321 if label updates); `Browse channels` (`T/comms-sidebar.spec.ts` 1270); `Browse threads` (`T/comms-refactor-journeys.spec.ts` 718); `Mute` submenu (`T/comms-sidebar.spec.ts` 252/258/1007/1025); empty hints (`T/comms-sidebar.spec.ts` 652–654/698–700/927–928).
- **New tests first:** `T/comms-sidebar.spec.ts` (collapsed category unread/open; `Cmd+K` + Escape return + `"Search messages for …"`; row `...` hover/focus/phone; Live 0px vs Offline 32px).
- **Docs:** `DESIGN.md`, `docs/specs/ux-friction-pass.md` (`UF-C4.4`, `DR-5.x`), `docs/architecture/05-frontend-architecture.md`.

---

## PR 15: Conversation and composer (Table B)

- **Files & components:** `C/conversation-header.tsx` (`ConversationHeader`, `SearchEntry`, `AccessChip`); `C/conversation-view.tsx` (`ConversationView`); `C/message-timeline.tsx` (`MessageTimeline`, `TimelineRow`); `C/message-composer.tsx` (`MessageComposer`); `C/floating.tsx` (`MessageMenu`, `EmojiPicker`); `frontend/src/components/systems/comms/page.tsx` (`CommsScreen`); `C/comms-layout.tsx` (`CommsSkeleton`); `C/comms-skeletons.tsx` (`CommsComposerFrame`, `CommsMessageRowSkeleton`).
- **What changes:**
  1. `ConversationHeader`/`SearchEntry`: 48px (`xl:h-12`), 56px phone; inline scope; `Search messages` icon button; words on `Threads`/`Pinned`/`Members` (visual count, `aria-label="Members"` exact) >=1100px, icon-only below; phones replace `Details` with `Conversation menu` (`...`) holding `Threads`, `Pinned messages`, `Members`, `Channel settings`, `OpenComms menu`. Wire `Alt+F` (`CommsScreen`) to open `CommsSearch` with focus return.
  2. `MessageTimeline`/`MessageMenu`: `32px + 1fr` grid aligns body under name; grouped hover/focus gutter time (`aria-hidden="true"`); desktop hover bar (`Add reaction`, `Reply`, `Message actions: <label>`); keep `MessageMenu` and `EmojiPicker`.
  3. Timeline & bars (`MessageTimeline`/`ConversationView`): 32px one-line file button (`Download <filename>`, whole line downloads; policy note if disabled); 32px one-line record card (`TableGlyph`, module, `Open record: ...`, `Open in OpenView: <title>`); slim link preview, inline edit, DM block strip, pinned record bar, and `Jump to latest`/`Jump to first unread`.
  4. `MessageComposer`: 1-line box (`32px`->`140px`); `"Enter to send"`/`"Ctrl + Enter to send"` moves to Send `title`; 32px inline Record/Schedule strip with `X` (keep `"Attach record link"`, `"Send at (local time)"`); Schedule changes Send to `Clock` (`Schedule message`); threads (`rootId`) and phones (`<640px`) group upload/emotes/record/schedule in `+` (`Add to reply`/`Add to message`). Keep slow mode, refusals, drafts, typing, mentions, uploads slim.
- **What must stay:** Drafts, outbox keys, upload validation/retry, mention picker, slow-mode countdown, ArrowUp edit-last, roving-tabindex feed, preserved control names.
- **Criteria:**
  1. **N9-15.1:** 48px header shows words >=1100px, icon-only at 1024px, `Conversation menu` (no `Details`) at 390px; Search = icon button.
  2. **N9-15.2:** `Alt+F` opens `Search messages` focusing `What`; `Escape` restores prior focus (1440/390px).
  3. **N9-15.3:** Grouped messages align under name with hover/focus gutter time; hover bar exposes `Add reaction`, `Reply`, `Message actions: <label>` on desktop (44px `Message actions` only at 390px).
  4. **N9-15.4:** One-line files download on click; one-line record cards open Record pane and `Open in OpenView`.
  5. **N9-15.5:** Composer grows 32px->140px with `"Enter to send"` tooltip; 32px Record/Schedule strips with `X`; Schedule sets `Schedule message`; threads/phones use `+`.
  6. **N9-15.6:** DM block strip, pinned bar, `Jump to latest`, message edit, link previews, slow mode, refusals, drafts, typing, mentions, uploads pass slim.
- **Existing tests to update:** `Details` (5 places: `T/comms-accessibility.spec.ts` 193, `T/comms-phase-a-finish.spec.ts` 509, `T/comms-search.spec.ts` 497/499, `T/comms-settings.spec.ts` 463 -> `Conversation menu`); `Search messages` header button (`textbox`->`button`, 6 places: `T/comms-accessibility.spec.ts` 120/199, `T/comms-search.spec.ts` 9/351/432/501).
- **New tests first:** `T/comms-timeline.spec.ts` (hover bar Tab access, 1-line file/record); `T/comms-composer.spec.ts` (1-line->140px, Send tooltip, 32px strips, thread `+`); `T/comms-accessibility.spec.ts` (`Alt+F` focus return 1440/390, header labels 1440 vs 1024).
- **Docs:** `DESIGN.md` ("OpenComms conversation").

---

## PR 16: Thread, members, popovers, and cards (Table B Thread + Table C)

- **Files & components:** `C/thread-panel.tsx` (`ThreadPanel`); `C/members-panel.tsx` (`MembersPanel`); `C/record-panel.tsx` (`RecordPanel`); `C/right-pane.tsx` (`RightPane`); `C/conversation-header.tsx` (`ConversationHeader`); `C/floating.tsx` (`FloatingList`, `ProfilePopover`); `C/thread-list.tsx` (`CommsThreadList`); `C/person-link.tsx` (`PersonLink`); `C/message-timeline.tsx` (`TimelineRow`); `frontend/src/components/person-card.tsx` (`PersonCardPopover`, opt-in `variant="comms"`).
- **What changes:**
  1. `ThreadPanel`: 48px header with title, muted `"Resolved"`/`"Locked"`/`"Archived"`, `Thread actions` (`...`) menu (`Follow/Unfollow thread`, `Resolve/Reopen thread`, `Copy thread link`, `Thread settings`), `Back to messages` (`X`). Drop dark root band and footer bar; put slim `"Also send to channel"` checkbox under composer.
  2. `MembersPanel`/`RightPane`: starts closed; 32px one-line rows (24px `Avatar`, name, `LevelBadge`; no per-row departments); hide empty groups.
  3. `FloatingList`/`CommsThreadList`/`ConversationHeader`: `w-fit` pill rail; 40px hairline rows in `Threads`/`Pinned messages`; lazy-load popover bodies on open.
  4. `PersonCardPopover` (`variant="comms"`), `PersonLink`, `ProfilePopover`: in OpenComms only, apply `slim-ui`, hide empty facts (no `"Not provided"`), label-left rows, drop `"Reload person card"` at rest (keep `"Try again: person card"`/`"Try again: photo"` on error).
  5. `RecordPanel`: 48px header, compact title, label-left facts, slim `Mentioned in`, 32px `Open in OpenView`.
- **What must stay:** Thread parent focus return, permission gates, deep links, `PersonCardPopover` security/privacy, `T/person-card.spec.ts` unchanged.
- **Criteria:**
  1. **N9-16.1:** 48px thread header shows `"Resolved"` and `Thread actions` (`Follow`, `Copy thread link`, `Resolve/Reopen`, `Thread settings`).
  2. **N9-16.2:** Members starts closed; opened rows = 32px one-line with level badge; empty groups hide.
  3. **N9-16.3:** Threads/Pinned popovers have `w-fit` rails, 40px rows, lazy bodies.
  4. **N9-16.4:** Comms person card hides empty facts and Reload at rest, keeps `"Try again: person card"` on error; `T/person-card.spec.ts` unchanged.
  5. **N9-16.5:** Record pane = 48px header + label-left facts.
- **Existing tests to update:** `T/comms-details.spec.ts` (165–250, 194, 304, 321, 335, 439 -> `Thread actions` menu); `T/comms-presence-typing.spec.ts` (396) & `T/comms-late-authors.spec.ts` (177 -> recheck via close+reopen/invalidation; `T/person-card.spec.ts` 282 & 330 untouched).
- **New tests first:** `T/comms-details.spec.ts` (Members closed initially + 32px rows; 48px thread header + `Thread actions`; Comms person card hides empty facts & Reload; 48px Record header + label-left rows).

---

## PR 17: List pages, search, and direct message (Table D)

- **Files & components:** `C/comms-destinations.tsx` (`CommsDestinations`, `ActivityView`, `BrowseView`); `C/comms-search.tsx` (`CommsSearch`); `C/comms-search-results.tsx` (`CommsSearchResults`); `C/direct-dialog.tsx` (`DirectDialog`); `C/thread-list.tsx` (`CommsThreadList`).
- **What changes:**
  1. `CommsDestinations`/`CommsThreadList`: 48px header with `ArrowLeft` (`Back to conversation`); 40px (`xl:min-h-10 min-h-11`) hairline rows for `Inbox`, `Activity`, `Threads`, `Browse channels`. `BrowseView` adds scope (`ScopeLabel`), topic, and `"Show in sidebar"` when hidden.
  2. `CommsSearch`/`CommsSearchResults`: replace 6 chips with one row—`Where` select, inline active filters (`Who`, `When` `On`/`After`/`Before`, `Has`, `Is`) with `X`, `Add filter` menu, `Clear filters`. Slim result rows.
  3. `DirectDialog`: shared segmented `ToggleGroup` (`Direct message`, `Group message`). Keep `SearchSelect` with `slim-ui` for 32px people rows at 1440px (44px `<1280px`) and unchanged `"Person"`/`"Add person"` names.
- **What must stay:** Search validation, safe highlight, pagination, jump highlight, lazy `useVisiblePeople` (only when `Who` added), guest block, 2–49 group limits.
- **Criteria:**
  1. **N9-17.1:** List pages have 48px header (`Back to conversation` arrow) and 40px hairline rows (44px below 1280px); Browse shows scope, topic, and `"Show in sidebar"`.
  2. **N9-17.2:** Search shows `Where` + `Add filter` (`Who`, `When`, `Has`, `Is`) + `Clear filters` and sends identical query params.
  3. **N9-17.3:** Start direct message uses segmented pill and 32px people rows at 1440px (44px below).
- **Existing tests to update:** `T/comms-search.spec.ts` (45–75 and filter-chip steps -> `Where` + `Add filter`). Keeping `SearchSelect` preserves `T/comms-refactor-journeys.spec.ts` (653).
- **New tests first:** `T/comms-search.spec.ts` (add/remove filters, `Clear filters`, lazy `Who` read); `T/comms-sidebar.spec.ts` (Browse scope/topic, 40px rows at 1440px / >=44px at 390px).

---

## PR 18: Settings and create dialogs (Table E)

- **Files & components:** `C/configuration-frame.tsx` (`ConfigurationFrame`); `C/settings-dialog.tsx` (`CommsSettingsDialog`, `LoadedCommsSettingsDialog`, `SettingsLoadingPanel`); `C/channel-dialog.tsx` (`ChannelDialog`); `C/channel-scope.tsx` (`ChannelScopeChoice`, `ChannelScopeSummary`, `CategoryDepartmentChoice`, `AccessSummary`); `C/settings-advanced.tsx` (`SettingsAdvanced`); `C/settings-fields.tsx` (`SettingsFields`, `SettingsLocks`); `C/settings-personal-fields.tsx` (`PersonalFields`); `C/settings-previews.tsx` (`MembershipPreview`, `NotificationPreview`); `C/access-grants.tsx` (`AccessGrantsEditor`); `C/permission-inspector.tsx` (`PermissionInspector`, `PermissionFields`); `C/confirm-action-dialog.tsx` (`ConfirmActionDialog`); `C/comms-dialogs.tsx` (`DialogLoading`).
- **What changes:**
  1. Resize settings dialogs to `max-w-[860px] h-[min(640px,90dvh)]`; `Search settings` top of 200px rail, `"Modified only"` bottom; 176px label-left rows >=768px (numbers `max-w-[120px]`, times `max-w-[220px]`), stacked <768px (switches inline).
  2. Sections without common controls (`Workspace Overview`, `Threads`, non-channel `Members`) render fields directly (no `Advanced settings` bar). `SettingsAdvanced` hides `"0 changed"` (count only if `>0`). Keep comma fields (`Allowed file types`, `Allowed reactions`, `Notification keywords`) in slim rows; slim Appearance, Panel layout, and Notification previews.
  3. `MembershipPreview`: 32px rows (name, departments, level). `PersonalFields`: one Favorite/Hidden channel table (`Favorite: #<name>`, `Hidden: #<name>`).
  4. `AccessSummary`/`AccessGrantsEditor`/`PermissionInspector`: 1 line/level; `"Check one person"` in `Access` heading; `"Give access"` beside `"Also has access"`; `Effective access` = 32px rows (permission, reason, `Allowed`/`Denied`).
  5. **Create basics (`ChannelDialog`, `CommsSettingsDialog`):** **New channel** opens at `max-w-[560px]` (no rail) with only `Channel name`, `Who can use this channel` (radio cards), `Department` (if Department), `Category`, `Channel topic`, plus `"More settings"`, `"Cancel"`, `"Create channel"`. **New category** opens at `max-w-[560px]` with only `Category name`, `Department`, plus `"More settings"`, `"Cancel"`, `"Create category"`. `"More settings"` expands to 860×640px with all sections and `"Reset to default"`, keeping edits.
  6. Confirmations (`ConfirmActionDialog`): slim sizes only.
- **What must stay:** D2 disclosure on sections with common controls, per-owner/per-tab localStorage persistence, `If-Match` concurrency, radio cards with `DisabledReason`, per-row `AccessGrantsEditor` saves, read-only `PermissionInspector`.
- **Criteria:**
  1. **N9-18.1:** All 4 settings dialogs <=860×640px at 1440px; search & `"Modified only"` in rail; label-left rows.
  2. **N9-18.2:** `Workspace Overview` & `Threads` show fields directly; `Advanced settings` hides `"0 changed"` and shows `"1 changed"` at 1.
  3. **N9-18.3:** `Create channel`/`Create category` open with only named basics; `"More settings"` reveals all sections preserving input.
  4. **N9-18.4:** One Favorite/Hidden list; 32px `Members` rows; `Access` = 1 line/level, `"Give access"` beside heading, `"Check one person"` in heading, 32px `Effective access` rows.
  5. **N9-18.5:** Discard/reset/archive dialogs = 32px at 1440px, >=44px below 1280px.
- **Existing tests to update:** `T/comms-settings.spec.ts` (138: test per-tab persistence on `Notifications`/`Files and records` instead of `Threads`); `T/comms-live-core.spec.ts` (136: `"Advanced settings 0 changed"` -> `"Advanced settings"`).
- **New tests first:** `T/comms-settings.spec.ts` (<=860×640px; `Threads` no bar; `"0 changed"` hidden; Create basics + `"More settings"`; combined Favorite/Hidden; 32px `Effective access`).
- **Docs:** `DESIGN.md` (label-left dialog list), `docs/plans/opencomms.md` (D2 note).

---

## PR 19: Admin tools (Table F)

- **Files & components:** `C/tools-dialog.tsx` (`CommsToolsDialog`, `LifecycleTools`); `C/tools-moderation-section.tsx` (`ModerationFields`); `C/tools-conversation-sections.tsx` (`OutboxFields`, `ThreadSettingsFields`, `MessageReportFields`); `C/tools-history-sections.tsx` (`ConfigurationHistoryFields`, `ConfigurationChanges`, `RetentionPreviewFields`, `MessageHistoryFields`); `C/tools-export.tsx` (`ExportTools`); `C/tools-management.tsx` (`ManagementTools`); `C/tool-advanced.tsx` (`ToolAdvanced`); `C/comms-loading-panels.tsx` (`CommsModerationSkeleton`, `CommsHistorySkeleton`, `CommsOutboxSkeleton`, `CommsMessageHistorySkeleton`).
- **What changes:**
  1. Two-pane shell (`xl:grid-cols-2`, own scroll; stacked <1280px; natural-width buttons) for all 6 main tools.
  2. **Moderation:** left = 40px reports/removed rows; right = `Limit posting` (`Moderation channel`, `Restrict person`, `Restriction hours`, `Restrict posting`, `Clear restrictions`) + `Channel` (`Slow mode`, `Save slow mode`, `Lock/Unlock channel`). No `ToolAdvanced`.
  3. **Scheduled messages:** left = selectable 40px `Waiting to send` rows (first pending selected); right = edit message/time/offset, timezone note, `Save changes`, `Send message now` (keeps `Send this message now` preview), `Cancel scheduled message`. No `ToolAdvanced`.
  4. **Message retention:** left = `Retention days`, `Preview impact`, closed `ToolAdvanced` (channel, inherit, file days); right = `What this deletes`, `Current password`, `Apply retention policy`.
  5. **Export messages:** left = `Channels`, format, dates, `Start export`, closed `ToolAdvanced` (private sources, `Recorded reason`, confirmation, `Current password`); right = 40px export rows + `Download export`.
  6. **Channel templates:** left = `Template`, `Find channels`, `Target channels`, `Preview changes`, closed `ToolAdvanced` (authoring/JSON/validate/export/fields); right = `Change preview` + `Apply selected settings`.
  7. **Settings history:** left = selectable 40px rows (what, who, when); right = before/after (`ConfigurationChanges`), `Current password`, `Preview restoration`, `Confirm restoration`/`Cancel restoration`. No `ToolAdvanced`, `"Before and after"`, or `"Change to restore"`.
  8. Slim `MessageHistoryFields`, `MessageReportFields`, `ThreadSettingsFields` in `ConfigurationFrame`; sync `comms-loading-panels.tsx` to two panes and drop `"Change to restore"` from `CommsHistorySkeleton`.
- **What must stay:** Embedded draft discard guard, step-up password + preview digest + `If-Match` guard, private export reason/confirmation/password gate (`D31`), timezone fold/gap handling.
- **Criteria:**
  1. **N9-19.1:** All 6 main tools render independent two-pane scroll at 1440px and stack >=44px at 1024/390px.
  2. **N9-19.2:** Moderation and Scheduled messages use two panes without `Advanced settings` (Scheduled keeps Send-now confirmation).
  3. **N9-19.3:** Retention, Export, Templates keep `Advanced settings` left and results/apply right with preview, reason, confirmation, and password checks.
  4. **N9-19.4:** Settings history selects a 40px row left to show before/after, password, `Preview restoration` -> `Confirm`/`Cancel` right (no `Advanced settings` or `"Change to restore"`).
  5. **N9-19.5:** Message edit history, Report message, Thread settings render slim in `ConfigurationFrame`.
- **Existing tests to update:** `T/comms-tools.spec.ts` (165–206 schedule two-pane; 208–241 Moderation right pane; 631–680 history row click; 718 skip Moderation Advanced check); `T/comms-phase-a-finish.spec.ts` (569 Advanced check on `retention`/`export`/`templates` only; 594 history row click); `T/comms-live-core.spec.ts` (136 `"Advanced settings"` if not updated in PR 18).
- **New tests first:** `T/comms-tools.spec.ts` (two-pane 1440px / stacked 44px at 1024 & 390; history row selection + restore preview; private export refusal without reason/confirmation/password).
- **Docs:** `docs/plans/opencomms.md` (D2/D18 right-pane exception).

---

## Coverage table (S2)

|Src|Surface|PR|
|---|---|---|
|Base|`slim-ui` on page/portals, 32/44px sizes, composer icons, Export/Templates checkboxes|13|
|Plan|Loading skeletons|13|
|A|Connection strip|14|
|A|Switch conversation, Find|14|
|A|Inbox, Activity, Threads, Browse channels nav|14|
|A|Conversation rows|14|
|A|Empty sections|14|
|A|Closed category|14|
|A|OpenComms menu, Admin tools|14|
|A|Row menu|14|
|Plan|Refresh notice|14|
|Plan|Records you follow|14|
|B|Conversation header|15|
|B|Messages|15|
|B|File|15|
|B|Record card|15|
|B|Composer|15|
|B|Record and Schedule strips (incl. thread)|15|
|B|Message menu, emoji picker, hover bar|15|
|B|Slow mode, locked, archived, refusals, drafts, typing, mentions, uploads|15|
|Plan|Block strip in direct messages|15|
|Plan|Pinned record bar|15|
|Plan|"Jump to latest"|15|
|Plan|Message editing|15|
|Plan|Link previews|15|
|B|Thread pane|16|
|C|Members pane|16|
|C|Threads and Pinned popovers|16|
|C|Person card, member profile|16|
|C|Record pane|16|
|D|Inbox, Activity, Threads, Browse list pages|17|
|D|Browse channels details|17|
|D|Search messages|17|
|D|New direct message|17|
|E|All four settings dialogs|18|
|E|Sections without common settings|18|
|E|Advanced settings count|18|
|E|File types, reactions, keywords|18|
|E|Member rows in settings|18|
|E|Favorite and hidden channels|18|
|E|Access section|18|
|E|Check one person|18|
|E|New channel, New category|18|
|E|Discard, reset, archive confirmations|18|
|Plan|Previews in settings|18|
|F|Moderation|19|
|F|Scheduled messages|19|
|F|Message retention|19|
|F|Export messages|19|
|F|Channel templates|19|
|F|Settings history|19|
|F|Code-only tools (edit history, report, thread settings)|19|

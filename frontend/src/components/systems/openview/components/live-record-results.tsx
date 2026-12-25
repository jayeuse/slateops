"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Calculator,
  Check,
  ChevronDown,
  CircleDot,
  Copy,
  ExternalLink,
  Filter,
  Link2,
  Trash2,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type {
  OpenViewDataSourceField,
  OpenViewPresentation,
  OpenViewQueryDefinition,
  OpenViewRecord,
} from "../adapters/views-api";
import { assignableUsersOptions } from "../adapters/openview-queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import {
  formatOpenViewFieldValue,
  LiveRecordCards,
  NewRecordTag,
  RecordActionsButton,
  RecordPersonCard,
} from "./live-record-cards";
import {
  openViewEffectiveFieldType,
  openViewRecordFieldValue,
} from "../domain/record-display";
import { selectionLabel } from "../domain/record-batch-change";
import {
  recordMenu as buildRecordMenu,
  type RecordMenuItem,
  type RecordMenuId,
  type RecordMenuOption,
  type RecordMenuValue,
} from "../domain/record-menu";
import { shouldUseNativeContextMenu } from "@/lib/context-menu-guard";
import { reportDone, reportError } from "@/lib/feedback";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import {
  openRowClassName,
  RowOpenButton,
  tintRowClassName,
} from "@/components/systems/shared/components/row-open-button";

const headClassName = "text-muted-foreground h-9 px-4 text-xs font-medium";
/**
 * A sticky cell keeps the row's tint over the cells scrolling under it: the
 * card it hides, with the row's own translucent tint laid on top, so it is the
 * exact colour of the rest of the row (an opaque mix in oklab came out a shade
 * darker). The tint eases with the row's own (`@property --row-tint`).
 */
const pinnedCellClassName =
  "bg-card sticky z-10 bg-[image:linear-gradient(var(--row-tint),var(--row-tint))] transition-[--row-tint] motion-reduce:transition-none group-hover:[--row-tint:color-mix(in_oklab,var(--ink)_var(--tint-hover),transparent)] group-has-aria-expanded:[--row-tint:color-mix(in_oklab,var(--ink)_var(--tint-hover),transparent)] group-data-[state=selected]:[--row-tint:color-mix(in_oklab,var(--ink)_var(--tint-selected),transparent)]";

type RecordPage = {
  rows: readonly OpenViewRecord[];
  offset: number;
  /** null when the server caps the count. */
  total: number | null;
  hasMore: boolean;
  loading: boolean;
};

type ResultsPresentation = Pick<
  OpenViewPresentation,
  "primaryFieldId" | "secondaryFieldId" | "cardSize" | "wrap" | "density"
>;

type LiveRecordResultsProps = {
  region: WorkspaceRegion | undefined;
  page: RecordPage;
  cardLayout: "grid" | null;
  cardFields: readonly OpenViewDataSourceField[];
  tableFields: readonly OpenViewDataSourceField[];
  pinnedFieldId: string | null;
  presentation: ResultsPresentation;
  /** The list scrolls inside the card from 1280px, not with the page. */
  scrollElement?: HTMLElement | null;
  internalScroll?: boolean;
  /** Reports the list's own scrolling element (null below 1280px). */
  onScrollElement?: (element: HTMLElement | null) => void;
  /** Live updates notice above the list. */
  updates?: ReactNode;
  /** The shared end control inside the scroller. */
  end?: ReactNode;
  /** The pinned total and Back to top footer. */
  footer?: ReactNode;
  pendingFocusId?: string | null;
  onFocusHandled?: () => void;
  /** The record open in the sheet, tinted in the list. */
  selectedId: string | null;
  /**
   * The records this page just created that match the view, in the order
   * given (newest first, DR-SI-3.6): shown first with a "New" tag, each
   * once, and never counted by the pager (DR-6.3, DR-6.4, SI-3.4). Off
   * unless the page passes them.
   */
  newRecords?: readonly OpenViewRecord[];
  /**
   * Candidate 1: a Choice list value as its menu (DR-SI-1.1, DR-SI-1.2).
   * Returns null where the value stays as now. Off unless the page passes it.
   */
  choiceCell?: ChoiceCellRenderer | null;
  /** The field of the phone row's chip: the quick-filter field (OD14). */
  chipFieldId?: string | null;
  /** Candidate 5: a writer's row selection (DR-SI-5.1 to DR-SI-5.3). */
  selection?: RowSelectionProps | null;
  /** The record whose change runs: its row waits to open (DR-SI-1.6). */
  busyRecordId?: string | null;
  onOpenRecord: (recordId: string) => void;
  /** Manager-only: opens the calculated-field editor from the table header. */
  onAddCalculated?: ((trigger: HTMLElement | null) => void) | null;
  /** Manager-only: opens the editor for a calculated column from its header menu. */
  onEditCalculated?:
    | ((field: OpenViewDataSourceField, trigger: HTMLElement | null) => void)
    | null;
  /** Manager-only: opens the delete confirmation for a calculated column. */
  onDeleteCalculated?:
    | ((field: OpenViewDataSourceField, trigger: HTMLElement | null) => void)
    | null;
  /** N17: one record menu for Table rows, Grid cards and the phone list. */
  recordMenu?: RecordMenuOptions | null;
  /** The fields the view queries, for the menu's change actions. */
  moduleFields?: readonly OpenViewDataSourceField[];
  /** Where focus falls after Delete on the last row. */
  searchId?: string;
};

export type ChoiceCellRenderer = (
  row: OpenViewRecord,
  field: OpenViewDataSourceField,
  variant: "cell" | "chip",
) => ReactNode | null;

export type RowSelectionProps = {
  selectedIds: ReadonlySet<string>;
  disabled: boolean;
  /** `range`: Shift was held, so the rows from the last toggled one join. */
  onToggle: (recordId: string, range: boolean) => void;
  onToggleAll: () => void;
};

/** The page's actions for a record's menu (N17); absent from previews. */
export type RecordMenuOptions = {
  moduleId: string;
  /** Owner or Write on the module. */
  canWrite: boolean;
  /** The record's address, for Open in new tab and Copy link. */
  linkForRecord: (record: OpenViewRecord) => string;
  /** Changes one field on one record or the selected rows. */
  onChangeRecords: (
    rows: readonly OpenViewRecord[],
    field: OpenViewDataSourceField,
    value: unknown,
    keepSelection: boolean,
  ) => void;
  /** Applies one N15 filter condition for the clicked value. */
  onFilterByValue: (field: OpenViewDataSourceField, value: unknown) => void;
  /** Deletes one live record with a toast Undo; resolves true when sent. */
  onDeleteRecord: (record: OpenViewRecord) => Promise<boolean>;
  /** The view's conditions, for the Filter by guards. */
  definition: Pick<OpenViewQueryDefinition, "logic" | "filters">;
  /** The most filters a view can hold. */
  filterLimit: number;
  /** Why list changes wait, or null when they can run. */
  busyReason: string | null;
};

type RecordMenuTarget = {
  record: OpenViewRecord;
  index: number;
  opener: HTMLElement | null;
  /** Set for a button or keyboard open; null for a right-click at the pointer. */
  anchor: HTMLElement | null;
  /** The clicked cell's field, or null for the record's title value. */
  cellFieldId: string | null;
};

const RECORD_MENU_ICONS: Partial<Record<RecordMenuId, LucideIcon>> = {
  open: ArrowUpRight,
  "open-new-tab": ExternalLink,
  "change-status": CircleDot,
  "assign-to": UserRound,
  "filter-by": Filter,
  "copy-value": Copy,
  "copy-link": Link2,
  delete: Trash2,
};

function recordMenuFieldAt(target: Element | null): string | null {
  if (!target || target.closest("[data-record-actions]")) return null;
  return (
    target.closest<HTMLElement>("[data-record-field]")?.dataset.recordField ??
    null
  );
}

const NARROW_QUERY = "(max-width: 47.99rem)";

function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * True below the md breakpoint, where records are two-line rows. One layout
 * renders at a time, so no record is in the page twice; the first render
 * assumes a wide screen.
 */
export function useNarrowScreen(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

/** The clicked cell's value, or the record title's, for Filter by and Copy. */
function recordMenuValueFor(
  record: OpenViewRecord,
  field: OpenViewDataSourceField,
  region: WorkspaceRegion | undefined,
): RecordMenuValue | null {
  const raw =
    field.type === "calculated"
      ? record.calculated?.[field.id]
      : record.data[field.id];
  if (
    raw === null ||
    raw === undefined ||
    raw === "" ||
    (typeof raw === "number" && !Number.isFinite(raw))
  )
    return null;
  const text = formatOpenViewFieldValue(
    openViewRecordFieldValue(record, field),
    openViewEffectiveFieldType(field),
    region,
  );
  if (!text.trim()) return null;
  return { field, text, raw };
}

function RecordMenuContent({
  recordMenu,
  moduleId,
  record,
  index,
  fields,
  layoutFields,
  primaryFieldId,
  valueFieldId,
  region,
  selected,
  selectedRows,
  selectedCount,
  canWrite,
  anchor,
  onOpen,
  onChange,
  onFilter,
  onDelete,
  finalFocus,
}: {
  recordMenu: RecordMenuOptions;
  moduleId: string;
  record: OpenViewRecord;
  index: number;
  fields: readonly OpenViewDataSourceField[];
  layoutFields: readonly OpenViewDataSourceField[];
  primaryFieldId: string | null;
  valueFieldId: string | null;
  region: WorkspaceRegion | undefined;
  selected: boolean;
  selectedRows: readonly OpenViewRecord[];
  selectedCount: number;
  canWrite: boolean;
  anchor: HTMLElement | null;
  onOpen: () => void;
  onChange: (field: OpenViewDataSourceField, value: unknown) => void;
  onFilter: (field: OpenViewDataSourceField, value: unknown) => void;
  onDelete: () => void;
  finalFocus: () => HTMLElement | boolean;
}) {
  const selectField = fields.find((field) => field.type === "select");
  const userField = fields.find((field) => field.type === "user");
  // People load only when the person list opens; closing it and opening
  // again reads the list again (N17 menu).
  const [assignOpen, setAssignOpen] = useState(false);
  const people = useQuery(
    assignableUsersOptions(
      moduleId,
      "",
      Boolean(userField) && canWrite && assignOpen,
    ),
  );
  const peopleState = people.isError
    ? "error"
    : people.isPending
      ? "loading"
      : "ready";
  const valueField =
    (valueFieldId
      ? (layoutFields.find((field) => field.id === valueFieldId) ??
        fields.find((field) => field.id === valueFieldId))
      : undefined) ??
    layoutFields.find((field) => field.id === primaryFieldId) ??
    fields.find((field) => field.id === primaryFieldId) ??
    layoutFields[0] ??
    fields[0];
  const value = valueField
    ? recordMenuValueFor(record, valueField, region)
    : null;
  const items = buildRecordMenu({
    record,
    rows: selected ? selectedRows : [record],
    selected,
    value,
    fields,
    canWrite,
    people: people.data?.items ?? [],
    peopleState,
    definition: recordMenu.definition,
    filterLimit: recordMenu.filterLimit,
    busyReason: recordMenu.busyReason,
  });
  const recordLink = () =>
    new URL(recordMenu.linkForRecord(record), window.location.origin).href;
  const copy = async (text: string, done: string, failed: string) => {
    try {
      await navigator.clipboard.writeText(text);
      reportDone(done);
    } catch {
      reportError(failed);
    }
  };
  const choose = (item: RecordMenuItem, option: RecordMenuOption) => {
    if (option.disabled || item.reason !== null) return;
    if (option.checked && !selected) return;
    const field = item.id === "change-status" ? selectField : userField;
    if (field) onChange(field, option.value);
  };
  return (
    <ContextMenuContent
      anchor={anchor ?? undefined}
      aria-label={
        selected
          ? `${selectedCount} selected records`
          : `Record ${index + 1} actions`
      }
      className="slim-ui max-w-[min(22rem,calc(100vw-2rem))] min-w-52"
      finalFocus={finalFocus}
    >
      {selected ? (
        <ContextMenuGroup>
          <ContextMenuLabel>{`${selectedCount} selected records`}</ContextMenuLabel>
        </ContextMenuGroup>
      ) : null}
      {items.map((item) => {
        const Icon = RECORD_MENU_ICONS[item.id];
        const reason = item.reason ? (
          <span className="text-muted-foreground text-xs font-normal">
            {item.reason}
          </span>
        ) : null;
        if (item.options) {
          return (
            <Fragment key={item.id}>
              {item.separated ? <ContextMenuSeparator /> : null}
              <ContextMenuSub
                {...(item.id === "assign-to"
                  ? {
                      open: assignOpen,
                      onOpenChange: (open: boolean) => setAssignOpen(open),
                    }
                  : {})}
              >
                <ContextMenuSubTrigger
                  disabled={item.reason !== null}
                  className={cn(
                    item.reason &&
                      "aria-disabled:opacity-100 data-disabled:opacity-100",
                  )}
                >
                  {Icon ? (
                    <Icon
                      aria-hidden="true"
                      className={cn("size-4", item.reason && "opacity-50")}
                    />
                  ) : null}
                  <span
                    className={cn(
                      "flex min-w-0 flex-col",
                      item.reason && "opacity-50",
                    )}
                  >
                    <span>{item.label}</span>
                    {reason}
                  </span>
                </ContextMenuSubTrigger>
                <ContextMenuSubContent
                  aria-label={item.label}
                  className="slim-ui max-h-72 min-w-48 overflow-y-auto"
                >
                  {item.options.map((option) => (
                    <ContextMenuItem
                      key={String(option.value)}
                      role="menuitemradio"
                      aria-checked={option.checked}
                      disabled={option.disabled || item.reason !== null}
                      onClick={() => choose(item, option)}
                    >
                      <span className="truncate">{option.label}</span>
                      {option.checked ? (
                        <Check aria-hidden="true" className="ml-auto size-4" />
                      ) : null}
                    </ContextMenuItem>
                  ))}
                  {item.id === "assign-to" &&
                  people.data?.pagination.hasMore ? (
                    <p className="text-muted-foreground px-2 py-1 text-xs">
                      Showing the first 100 people. Open the record to choose
                      someone else.
                    </p>
                  ) : null}
                </ContextMenuSubContent>
              </ContextMenuSub>
            </Fragment>
          );
        }
        return (
          <Fragment key={item.id}>
            {item.separated ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              variant={item.id === "delete" ? "destructive" : "default"}
              disabled={item.reason !== null}
              className={item.reason ? "data-disabled:opacity-100" : undefined}
              onClick={() => {
                if (item.reason !== null) return;
                switch (item.id) {
                  case "open":
                    onOpen();
                    return;
                  case "open-new-tab":
                    window.open(recordLink(), "_blank");
                    return;
                  case "filter-by":
                    if (value) onFilter(value.field, value.raw);
                    return;
                  case "copy-value":
                    if (value)
                      void copy(
                        value.text,
                        "Value copied",
                        "Could not copy the value",
                      );
                    return;
                  case "copy-link":
                    void copy(
                      recordLink(),
                      "Link copied",
                      "Could not copy the link",
                    );
                    return;
                  case "delete":
                    onDelete();
                    return;
                }
              }}
            >
              {Icon ? (
                <Icon
                  aria-hidden="true"
                  className={cn("size-4", item.reason && "opacity-50")}
                />
              ) : null}
              <span
                className={cn(
                  "flex min-w-0 flex-col",
                  item.reason && "opacity-50",
                )}
              >
                <span>{item.label}</span>
                {reason}
              </span>
            </ContextMenuItem>
          </Fragment>
        );
      })}
    </ContextMenuContent>
  );
}

/**
 * A cell's click opens the record, unless it hit a control of its own or
 * the selection cell (DR-SI-5.3). A click inside a cell's menu reaches the
 * row through React's portal bubbling, but it is not in the row.
 */
function opensRecord(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as Element;
  return (
    event.currentTarget.contains(target) &&
    !target.closest("button, a, [role=button], [data-row-select]")
  );
}

/** Whether Shift was held: a range selection, by pointer or Shift+Space. */
function withShift(event: Event | undefined): boolean {
  return Boolean(event && "shiftKey" in event && event.shiftKey === true);
}

function RowCheckbox({
  label,
  checked,
  selection,
  recordId,
  className,
}: {
  label: string;
  checked: boolean;
  selection: RowSelectionProps;
  recordId: string;
  className?: string;
}) {
  return (
    <Checkbox
      aria-label={label}
      checked={checked}
      disabled={selection.disabled}
      // Above the row's open button, whose hit area covers the row; 44 px
      // below 1280 px and 32 px from it.
      className={cn("z-10 after:-inset-3.5 xl:after:-inset-2", className)}
      onCheckedChange={(_checked, details) =>
        selection.onToggle(recordId, withShift(details.event))
      }
    />
  );
}

function isCalculatedInRepair(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  return (
    field.type === "calculated" &&
    field.config.repair !== null &&
    field.config.repair !== undefined
  );
}

export type CalculatedColumnMenuItem = {
  kind: "edit" | "delete";
  label: string;
};

/** Menu items for a manager's calculated column header menu. */
export function calculatedColumnMenuItems(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
  actions: { canEdit: boolean; canDelete: boolean },
): CalculatedColumnMenuItem[] {
  const items: CalculatedColumnMenuItem[] = [];
  if (actions.canEdit) {
    items.push({
      kind: "edit",
      label: isCalculatedInRepair(field) ? "Fix formula" : "Edit formula",
    });
  }
  if (actions.canDelete) {
    items.push({ kind: "delete", label: "Delete" });
  }
  return items;
}

function CalculatedColumnHeader({
  field,
  onEdit,
  onDelete,
}: {
  field: OpenViewDataSourceField;
  onEdit:
    | ((field: OpenViewDataSourceField, trigger: HTMLElement | null) => void)
    | null;
  onDelete:
    | ((field: OpenViewDataSourceField, trigger: HTMLElement | null) => void)
    | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inRepair = isCalculatedInRepair(field);
  const items = calculatedColumnMenuItems(field, {
    canEdit: onEdit !== null,
    canDelete: onDelete !== null,
  });
  const icon = (
    <Calculator
      role="img"
      aria-label="Calculated"
      className="text-muted-foreground size-3.5 shrink-0"
    />
  );
  const repairBadge = inRepair ? (
    <Badge variant="warning">Needs repair</Badge>
  ) : null;

  if (items.length === 0) {
    return (
      <span className="inline-flex items-center gap-2">
        <span>{field.name}</span>
        {icon}
        {repairBadge}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="sm"
              data-calculated-field-trigger={field.id}
              aria-label={`${field.name} options`}
              className="text-muted-foreground hover:text-foreground -ml-2 gap-1 px-2 text-xs font-medium"
            />
          }
        >
          <span>{field.name}</span>
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="slim-ui min-w-44">
          {items.map((item) => (
            <DropdownMenuItem
              key={item.kind}
              variant={item.kind === "delete" ? "destructive" : "default"}
              onClick={() => {
                if (item.kind === "edit") onEdit?.(field, triggerRef.current);
                else onDelete?.(field, triggerRef.current);
              }}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {icon}
      {repairBadge}
    </span>
  );
}

export function LiveRecordResults({
  region,
  page,
  cardLayout,
  cardFields,
  tableFields,
  pinnedFieldId,
  presentation,
  scrollElement = null,
  internalScroll = false,
  onScrollElement,
  updates = null,
  end = null,
  footer = null,
  pendingFocusId = null,
  onFocusHandled,
  selectedId,
  newRecords = [],
  choiceCell = null,
  chipFieldId = null,
  selection = null,
  busyRecordId = null,
  onOpenRecord: openRecord,
  onAddCalculated = null,
  onEditCalculated = null,
  onDeleteCalculated = null,
  recordMenu = null,
  moduleFields = [],
  searchId = "openview-search",
}: LiveRecordResultsProps) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const narrow = useNarrowScreen();
  const rootRef = useRef<HTMLDivElement>(null);
  const addCalculatedRef = useRef<HTMLButtonElement>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const cardScrollerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const setTableBody = useCallback(
    (element: HTMLTableSectionElement | null) => {
      containerRef.current = element;
    },
    [],
  );
  const setPhoneList = useCallback((element: HTMLUListElement | null) => {
    containerRef.current = element;
  }, []);
  // One controlled record menu lives outside the rows and cards, so a
  // virtualized or re-read list never loses it (N17 decision 6).
  const [rowMenu, setRowMenu] = useState<RecordMenuTarget | null>(null);
  const menuCandidate = useRef<RecordMenuTarget | null>(null);
  const menuOpener = useRef<HTMLElement | null>(null);
  const menuLeavesFocus = useRef(false);
  // DR-SI-1.6: the row of a running change waits to open.
  const onOpenRecord = (recordId: string) => {
    if (recordId !== busyRecordId) openRecord(recordId);
  };
  const chipField = chipFieldId
    ? tableFields.find((field) => field.id === chipFieldId)
    : undefined;
  const chip = (row: OpenViewRecord) =>
    choiceCell && chipField ? choiceCell(row, chipField, "chip") : null;
  const selectedCount = selection
    ? page.rows.filter((row) => selection.selectedIds.has(row.id)).length
    : 0;
  // The page's own row is the freshest copy, so it leads when the page has it.
  const newIds = new Set(newRecords.map((row) => row.id));
  const rows =
    newIds.size > 0
      ? [
          ...newRecords.map(
            (newRow) => page.rows.find((row) => row.id === newRow.id) ?? newRow,
          ),
          ...page.rows.filter((row) => !newIds.has(row.id)),
        ]
      : page.rows;
  const newTag = (row: OpenViewRecord) =>
    newIds.has(row.id) ? <NewRecordTag /> : null;
  const cellValue = (row: OpenViewRecord, field: OpenViewDataSourceField) =>
    formatOpenViewFieldValue(
      openViewRecordFieldValue(row, field),
      // A calculated cell formats as its result type (D6).
      openViewEffectiveFieldType(field),
      region,
    );
  const layoutFields = cardLayout ? cardFields : tableFields;
  const choiceFields = moduleFields.length > 0 ? moduleFields : layoutFields;
  const selectedMenuRows = selection
    ? rows.filter((row) => selection.selectedIds.has(row.id))
    : [];
  // Rows can move while the menu is open, so its record and place are read
  // from the current list by id.
  const activeMenuIndex = rowMenu
    ? rows.findIndex((row) => row.id === rowMenu.record.id)
    : -1;
  const activeMenuRecord =
    rowMenu && activeMenuIndex >= 0
      ? rows[activeMenuIndex]!
      : (rowMenu?.record ?? null);
  const menuIndex =
    rowMenu && activeMenuIndex >= 0 ? activeMenuIndex : (rowMenu?.index ?? 0);
  const selectedMenu = Boolean(
    rowMenu &&
    selection &&
    selection.selectedIds.size > 1 &&
    selection.selectedIds.has(rowMenu.record.id),
  );
  // A live update that removes the menu's record takes its menu with it.
  useEffect(() => {
    if (!rowMenu) return;
    if (rows.some((row) => row.id === rowMenu.record.id)) return;
    menuCandidate.current = null;
    setRowMenu(null);
  }, [rows, rowMenu]);
  const openRowMenu = (target: RecordMenuTarget) => {
    menuLeavesFocus.current = false;
    menuOpener.current = target.opener;
    setRowMenu(target);
  };
  const openMenuFromButton = (
    record: OpenViewRecord,
    index: number,
    opener: HTMLElement,
  ) =>
    openRowMenu({ record, index, opener, anchor: opener, cellFieldId: null });
  const rowAtTarget = (target: Element | null) => {
    const rowElement = target?.closest<HTMLElement>("[data-record-id]") ?? null;
    const id = rowElement?.dataset.recordId;
    const index = id ? rows.findIndex((item) => item.id === id) : -1;
    return { rowElement, index };
  };
  const onContextMenuCapture = (event: MouseEvent<HTMLDivElement>) => {
    // Android sends this event for a long press, which opens no menu here.
    const touch =
      "pointerType" in event.nativeEvent &&
      event.nativeEvent.pointerType === "touch";
    if (touch || shouldUseNativeContextMenu(event)) {
      event.stopPropagation();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const { rowElement, index } = rowAtTarget(target);
    if (!rowElement || index < 0) {
      menuCandidate.current = null;
      // Headers, blank card space and skeletons have no item menu.
      event.stopPropagation();
      return;
    }
    menuCandidate.current = {
      record: rows[index]!,
      index,
      opener:
        rowElement.querySelector<HTMLElement>("[data-record-actions]") ??
        target?.closest<HTMLElement>("button, a") ??
        null,
      anchor: null,
      cellFieldId: recordMenuFieldAt(target),
    };
    menuLeavesFocus.current = false;
  };
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target || !event.currentTarget.contains(target)) return;
    if (
      target.closest(
        "a[href], input, textarea, select, [contenteditable='true']",
      )
    )
      return;
    const { rowElement, index } = rowAtTarget(target);
    if (!rowElement || index < 0) return;
    event.preventDefault();
    openRowMenu({
      record: rows[index]!,
      index,
      opener: target,
      anchor: target,
      cellFieldId: recordMenuFieldAt(target),
    });
  };
  const deleteFromMenu = async (record: OpenViewRecord) => {
    if (!recordMenu) return;
    const currentIndex = rows.findIndex((row) => row.id === record.id);
    const next = currentIndex >= 0 ? rows[currentIndex + 1] : undefined;
    let deleted = false;
    try {
      deleted = await recordMenu.onDeleteRecord(record);
    } catch {
      deleted = false;
    }
    if (!deleted) {
      const opener = menuOpener.current;
      if (opener?.isConnected) opener.focus();
      return;
    }
    window.requestAnimationFrame(() => {
      // A person who moved focus while the delete ran keeps it (N17).
      const active = document.activeElement;
      const inMenu =
        active instanceof Element && active.closest('[role="menu"]') !== null;
      if (active && active !== document.body && !inMenu) return;
      const nextRow = next
        ? Array.from(
            document.querySelectorAll<HTMLElement>("[data-record-id]"),
          ).find((element) => element.dataset.recordId === next.id)
        : undefined;
      const nextButton = nextRow?.querySelector<HTMLElement>(
        "[data-record-actions]",
      );
      if (nextButton) {
        nextButton.focus();
        return;
      }
      document.getElementById(searchId)?.focus();
    });
  };
  const rowLayout = cardLayout ? "cards" : narrow ? "phone" : "table";
  const windowRows = useInfiniteRows<OpenViewRecord>({
    items: rowLayout === "cards" ? [] : rows,
    getId: (row) => row.id,
    scrollElement,
    containerRef,
    rowSelector: rowLayout === "table" ? "tr[data-index]" : "li[data-index]",
    initialEstimate:
      rowLayout === "phone" ? 56 : presentation.density === "compact" ? 32 : 40,
    retainedIds: [selectedId, rowMenu?.record.id ?? null, pendingFocusId],
    scrollToIndexRef,
  });
  useEffect(() => {
    if (!onScrollElement) return;
    if (!internalScroll) {
      onScrollElement(null);
      return;
    }
    const element = cardLayout
      ? cardScrollerRef.current
      : rowLayout === "table"
        ? tableContainerRef.current
        : null;
    onScrollElement(element);
    return () => onScrollElement(null);
  }, [cardLayout, internalScroll, onScrollElement, rowLayout]);
  useEffect(() => {
    if (!pendingFocusId) return;
    const index = rows.findIndex((row) => row.id === pendingFocusId);
    if (index >= 0) scrollToIndexRef.current?.(index);
    let frame = 0;
    let attempts = 0;
    const attempt = () => {
      const target = rootRef.current?.querySelector<HTMLElement>(
        `[data-record-id="${CSS.escape(pendingFocusId)}"] button:not([role="checkbox"]):not([data-record-actions])`,
      );
      if (target) {
        target.focus();
        onFocusHandled?.();
        return;
      }
      if (attempts < 8) {
        attempts += 1;
        frame = window.requestAnimationFrame(attempt);
        return;
      }
      onFocusHandled?.();
    };
    attempt();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [onFocusHandled, pendingFocusId, rows]);

  const resultsBody = cardLayout ? (
    <div
      ref={cardScrollerRef}
      data-slot="record-scroll"
      className="min-h-0 overflow-x-auto xl:flex-1 xl:overflow-y-auto xl:overscroll-contain"
    >
      <LiveRecordCards
        region={region}
        rows={rows}
        newRecordIds={newIds}
        fields={cardFields}
        primaryFieldId={presentation.primaryFieldId}
        secondaryFieldId={presentation.secondaryFieldId}
        cardSize={presentation.cardSize}
        wrap={presentation.wrap}
        narrow={narrow}
        onOpenActions={recordMenu ? openMenuFromButton : null}
        menuRecordId={rowMenu?.record.id ?? null}
        onOpenRecord={onOpenRecord}
      />
      {end}
    </div>
  ) : narrow ? (
    // Phones: a two-line row per record, its name, then the next two
    // filled fields (DESIGN.md, Access phone rows).
    <>
      <ul
        ref={setPhoneList}
        aria-label="Records"
        className={cn(
          "min-w-0",
          windowRows.virtualized ? "relative" : "divide-border divide-y",
        )}
        style={
          windowRows.virtualized ? { height: windowRows.totalSize } : undefined
        }
        {...windowRows.focusProps}
      >
        {windowRows.virtualItems.map((item) => {
          const rowIndex = item.index;
          const row = rows[rowIndex]!;
          const [first, ...rest] = tableFields;
          const title = first ? cellValue(row, first) : "Open record";
          const details = rest
            .map((field) => cellValue(row, field))
            .filter((value) => value && value !== "—")
            .slice(0, 2)
            .join(" · ");
          const label =
            first?.type === "user" ? `Open record: ${title}` : title;
          const rowChip = chip(row);
          const rowActions = (
            <span className="ml-auto flex shrink-0 items-center gap-1 pl-2">
              {rowChip}
              {recordMenu ? (
                <RecordActionsButton
                  label={`Record ${rowIndex + 1} actions`}
                  narrow={narrow}
                  expanded={rowMenu?.record.id === row.id}
                  onClick={(opener) =>
                    openMenuFromButton(row, rowIndex, opener)
                  }
                />
              ) : null}
            </span>
          );
          const rowProps = {
            "data-record-id": row.id,
            "data-state": row.id === selectedId ? "selected" : undefined,
            "data-index": rowIndex,
            style: windowRows.virtualized
              ? {
                  transform: `translateY(${item.start - windowRows.margin}px)`,
                }
              : undefined,
          };
          const virtualRowClass = windowRows.virtualized
            ? "border-border absolute top-0 left-0 w-full border-b"
            : "";
          // DR-6.3: a new record's tag sits on its title line, so its
          // second line follows the title and tag; the button's hit area
          // still covers the row.
          if (newIds.has(row.id))
            return (
              <li
                key={item.key}
                ref={windowRows.measureElement}
                {...rowProps}
                className={cn(
                  openRowClassName,
                  tintRowClassName,
                  "group flex min-h-14 scroll-mb-16 flex-col justify-center px-4 py-2 xl:scroll-mb-0",
                  virtualRowClass,
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {selection ? (
                    <RowCheckbox
                      label={selectionLabel(first ? title : undefined)}
                      checked={selection.selectedIds.has(row.id)}
                      selection={selection}
                      recordId={row.id}
                      className="mr-1 shrink-0"
                    />
                  ) : null}
                  <RowOpenButton
                    title={title}
                    label={label}
                    className="min-h-0!"
                    onOpen={() => onOpenRecord(row.id)}
                  />
                  <NewRecordTag />
                  {rowChip || recordMenu ? rowActions : null}
                </span>
                {details ? (
                  <span className="text-muted-foreground block truncate text-xs">
                    {details}
                  </span>
                ) : null}
              </li>
            );
          return (
            <li
              key={item.key}
              ref={windowRows.measureElement}
              {...rowProps}
              className={cn(
                openRowClassName,
                tintRowClassName,
                "group flex min-h-14 scroll-mb-16 items-center px-4 py-2 xl:scroll-mb-0",
                virtualRowClass,
              )}
            >
              {selection ? (
                <RowCheckbox
                  label={selectionLabel(first ? title : undefined)}
                  checked={selection.selectedIds.has(row.id)}
                  selection={selection}
                  recordId={row.id}
                  className="mr-4 shrink-0"
                />
              ) : null}
              {/* The name names the button; the second line describes it. */}
              <RowOpenButton
                title={title}
                subtitle={details || undefined}
                label={label}
                onOpen={() => onOpenRecord(row.id)}
              />
              {rowChip || recordMenu ? rowActions : null}
            </li>
          );
        })}
      </ul>
      {end}
    </>
  ) : (
    <div className="access-fill access-scroll-table">
      <div
        ref={tableContainerRef}
        data-slot="table-container"
        className="relative w-full overflow-x-auto"
      >
        <table
          data-slot="table"
          className="w-full min-w-[36rem] text-left text-sm"
          aria-rowcount={
            windowRows.virtualized
              ? page.total === null
                ? -1
                : page.total + 1
              : undefined
          }
          {...windowRows.focusProps}
        >
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {selection ? (
                <TableHead
                  scope="col"
                  data-pinned={pinnedFieldId ? "" : undefined}
                  className={cn(
                    headClassName,
                    "w-10 px-3",
                    pinnedFieldId && "bg-card sticky left-0 z-20",
                  )}
                >
                  <Checkbox
                    aria-label="Select all loaded records"
                    checked={
                      selectedCount > 0 && selectedCount === page.rows.length
                    }
                    indeterminate={
                      selectedCount > 0 && selectedCount < page.rows.length
                    }
                    disabled={selection.disabled || page.rows.length === 0}
                    className="z-10 after:-inset-3.5 xl:after:-inset-2"
                    onCheckedChange={() => selection.onToggleAll()}
                  />
                </TableHead>
              ) : null}
              {tableFields.map((field) => (
                <TableHead
                  key={field.id}
                  scope="col"
                  data-pinned={field.id === pinnedFieldId ? "" : undefined}
                  className={cn(
                    headClassName,
                    field.id === pinnedFieldId &&
                      cn(
                        "bg-card sticky z-20",
                        selection ? "left-10" : "left-0",
                      ),
                  )}
                >
                  {field.type === "calculated" ? (
                    <CalculatedColumnHeader
                      field={field}
                      onEdit={onEditCalculated}
                      onDelete={onDeleteCalculated}
                    />
                  ) : (
                    field.name
                  )}
                </TableHead>
              ))}
              {onAddCalculated ? (
                <TableHead scope="col" className={cn(headClassName, "px-2")}>
                  <Button
                    ref={addCalculatedRef}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Add calculation"
                    className="text-muted-foreground hover:text-foreground px-2 text-xs font-medium whitespace-nowrap"
                    onClick={() => onAddCalculated(addCalculatedRef.current)}
                  >
                    + Calculated field
                  </Button>
                </TableHead>
              ) : null}
              <TableHead scope="col" className={headClassName}>
                Updated
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody ref={setTableBody}>
            {windowRows.virtualItems.map((item, position) => {
              const rowIndex = item.index;
              const row = rows[rowIndex]!;
              const gap = windowRows.gapBefore(position);
              return (
                <Fragment key={item.key}>
                  {gap > 0 ? (
                    <tr
                      aria-hidden="true"
                      role="presentation"
                      data-spacer="true"
                      className="border-0"
                    >
                      <td
                        colSpan={
                          tableFields.length +
                          (selection ? 1 : 0) +
                          (onAddCalculated ? 1 : 0) +
                          1
                        }
                        className="p-0"
                        style={{ height: gap }}
                      />
                    </tr>
                  ) : null}
                  {/* OD6: one line per record; the whole row opens it.
                    A pinned cell is sticky, which keeps the open button's
                    overlay inside it, so the row opens the record itself. */}
                  <TableRow
                    ref={windowRows.measureElement}
                    data-index={rowIndex}
                    aria-rowindex={
                      windowRows.virtualized ? rowIndex + 2 : undefined
                    }
                    data-record-id={row.id}
                    data-state={row.id === selectedId ? "selected" : undefined}
                    className={cn(
                      openRowClassName,
                      tintRowClassName,
                      "group scroll-mb-16 xl:scroll-mb-0",
                      presentation.density === "compact"
                        ? "h-11 xl:h-8"
                        : "h-11 xl:h-10",
                    )}
                    onClick={(event) => {
                      if (opensRecord(event)) onOpenRecord(row.id);
                    }}
                  >
                    {selection ? (
                      <TableCell
                        data-row-select=""
                        className={cn(
                          "w-10 cursor-default px-3 py-0 align-middle",
                          // With a pinned column, the boxes stay in reach too.
                          pinnedFieldId && pinnedCellClassName,
                          pinnedFieldId && "left-0",
                        )}
                      >
                        <RowCheckbox
                          label={selectionLabel(
                            tableFields[0]
                              ? cellValue(row, tableFields[0])
                              : undefined,
                          )}
                          checked={selection.selectedIds.has(row.id)}
                          selection={selection}
                          recordId={row.id}
                        />
                      </TableCell>
                    ) : null}
                    {tableFields.map((field, index) => {
                      const value = cellValue(row, field);
                      return (
                        <TableCell
                          key={field.id}
                          data-record-field={field.id}
                          className={cn(
                            "max-w-80 overflow-hidden px-4 align-middle xl:max-w-60",
                            presentation.wrap
                              ? cn(
                                  "break-words whitespace-normal",
                                  presentation.density === "compact"
                                    ? "py-1"
                                    : "py-2",
                                )
                              : "py-0 whitespace-nowrap",
                            field.id === pinnedFieldId &&
                              cn(
                                pinnedCellClassName,
                                selection ? "left-10" : "left-0",
                              ),
                          )}
                        >
                          {index === 0 ? (
                            <span className="flex min-w-0 items-center gap-2">
                              <RowOpenButton
                                title={
                                  field.type === "user" ? "Open record" : value
                                }
                                label={
                                  field.type === "user"
                                    ? `Open record: ${value}`
                                    : undefined
                                }
                                inline
                                onOpen={() => onOpenRecord(row.id)}
                              />
                              {newTag(row)}
                              {field.type === "user" ? (
                                <RecordPersonCard
                                  row={row}
                                  field={field}
                                  inline
                                >
                                  {value}
                                </RecordPersonCard>
                              ) : null}
                              {recordMenu ? (
                                <RecordActionsButton
                                  label={`Record ${rowIndex + 1} actions`}
                                  narrow={narrow}
                                  expanded={rowMenu?.record.id === row.id}
                                  onClick={(opener) =>
                                    openMenuFromButton(row, rowIndex, opener)
                                  }
                                />
                              ) : null}
                            </span>
                          ) : (
                            (field.type === "select" &&
                              choiceCell?.(row, field, "cell")) || (
                              <RecordPersonCard row={row} field={field} inline>
                                <span className="block truncate">{value}</span>
                              </RecordPersonCard>
                            )
                          )}
                        </TableCell>
                      );
                    })}
                    {onAddCalculated ? (
                      <TableCell className="px-2 py-0" />
                    ) : null}
                    <TableCell className="text-muted-foreground px-4 py-0 align-middle whitespace-nowrap">
                      {region
                        ? formatWorkspaceDate(row.updatedAt, region)
                        : "Date unavailable"}
                    </TableCell>
                  </TableRow>
                </Fragment>
              );
            })}
            {windowRows.trailing > 0 ? (
              <tr
                aria-hidden="true"
                role="presentation"
                data-spacer="true"
                className="border-0"
              >
                <td
                  colSpan={
                    tableFields.length +
                    (selection ? 1 : 0) +
                    (onAddCalculated ? 1 : 0) +
                    1
                  }
                  className="p-0"
                  style={{ height: windowRows.trailing }}
                />
              </tr>
            ) : null}
          </TableBody>
        </table>
        {end}
      </div>
    </div>
  );
  return (
    // The panel fills the page; only its rows scroll and the pager stays at
    // the bottom (OD6). The page header counts the records and reports a
    // refresh, so nothing here shifts while a page loads.
    <Card
      className="access-fill flex min-w-0 flex-col self-auto overflow-hidden"
      aria-label="Record results"
    >
      {updates}
      <div ref={rootRef} className="contents">
        {recordMenu ? (
          <ContextMenu
            open={rowMenu !== null}
            onOpenChange={(open) => {
              if (!open) {
                menuCandidate.current = null;
                setRowMenu(null);
                return;
              }
              const candidate = menuCandidate.current;
              menuCandidate.current = null;
              if (!candidate) return;
              menuLeavesFocus.current = false;
              menuOpener.current = candidate.opener;
              setRowMenu(candidate);
            }}
          >
            <ContextMenuTrigger
              render={<div />}
              className="contents select-text"
              onContextMenuCapture={onContextMenuCapture}
              onKeyDown={onMenuKeyDown}
              // No long press on touch (N17 decision 4); phones use the ... button.
              onTouchStartCapture={(event) => event.stopPropagation()}
            >
              {resultsBody}
            </ContextMenuTrigger>
            {rowMenu && recordMenu && activeMenuRecord ? (
              <RecordMenuContent
                recordMenu={recordMenu}
                moduleId={recordMenu.moduleId}
                record={activeMenuRecord}
                index={menuIndex}
                fields={choiceFields}
                layoutFields={layoutFields}
                primaryFieldId={presentation.primaryFieldId}
                valueFieldId={rowMenu.cellFieldId}
                region={region}
                selected={selectedMenu}
                selectedRows={selectedMenuRows}
                selectedCount={selection?.selectedIds.size ?? 0}
                canWrite={recordMenu.canWrite}
                anchor={rowMenu.anchor}
                onOpen={() => {
                  menuLeavesFocus.current = true;
                  onOpenRecord(activeMenuRecord.id);
                }}
                onChange={(field, value) =>
                  recordMenu.onChangeRecords(
                    selectedMenu ? selectedMenuRows : [activeMenuRecord],
                    field,
                    value,
                    !selectedMenu,
                  )
                }
                onFilter={(field, value) =>
                  recordMenu.onFilterByValue(field, value)
                }
                onDelete={() => {
                  menuLeavesFocus.current = true;
                  void deleteFromMenu(activeMenuRecord);
                }}
                finalFocus={() => {
                  if (menuLeavesFocus.current) return false;
                  const opener = menuOpener.current;
                  return opener?.isConnected ? opener : false;
                }}
              />
            ) : null}
          </ContextMenu>
        ) : (
          resultsBody
        )}
      </div>
      {footer}
    </Card>
  );
}

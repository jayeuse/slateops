"use client";

import {
  Fragment,
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorReference } from "@/components/ui/error-reference";
import {
  Field,
  FieldDescription,
  FieldErrorText,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const WIDE_QUERY = "(min-width: 48rem)";

function optionRowSelector(mode: "single" | "multiple") {
  return mode === "multiple"
    ? '[data-slot="checkbox"]:not([disabled]):not([aria-disabled="true"]):not([data-disabled])'
    : '[role="radio"]:not([disabled])';
}

function moveOptionFocus(
  group: HTMLElement,
  current: HTMLElement,
  key: string,
  mode: "single" | "multiple",
): HTMLElement | null {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return null;
  const rows = [
    ...group.querySelectorAll<HTMLElement>(optionRowSelector(mode)),
  ];
  const index = rows.indexOf(current);
  if (index < 0 || rows.length === 0) return null;
  let next = index;
  if (key === "ArrowDown") next = (index + 1) % rows.length;
  else if (key === "ArrowUp") next = (index - 1 + rows.length) % rows.length;
  else if (key === "Home") next = 0;
  else next = rows.length - 1;
  const target = rows[next] ?? current;
  target.focus();
  return target;
}

/** Lets a chip return focus when closing or removing it leaves no control. */
type FilterBarFocus = {
  returnFocusToBar: () => void;
  returnFocusAfterClose: (trigger: HTMLButtonElement | null) => void;
};
const FilterBarFocusContext = createContext<FilterBarFocus | null>(null);

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True from 768px up; assumes wide during static rendering. */
export function useFilterBarWideScreen(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

/**
 * Which pinned filters show in the row, and which ones "+ Filter" offers. A
 * narrow screen keeps the active filters, the open one, and the first one
 * that is not active.
 */
export function partitionPinnedFilterKeys<Key extends string>(
  keys: readonly Key[],
  {
    wide,
    isActive,
    openFilter,
  }: {
    wide: boolean;
    isActive: (key: Key) => boolean;
    openFilter: string | null;
  },
): { visible: readonly Key[]; overflow: readonly Key[] } {
  if (wide) return { visible: keys, overflow: [] };
  const firstInactive = keys.find((key) => !isActive(key));
  const shows = (key: Key) =>
    isActive(key) || key === firstInactive || key === openFilter;
  return {
    visible: keys.filter(shows),
    overflow: keys.filter((key) => !shows(key)),
  };
}

export const filterChipBaseClass =
  "focus-visible:outline-ring inline-flex min-h-11 max-w-[300px] items-center gap-1 text-sm outline-none focus-visible:outline-2 xl:min-h-8";
const INACTIVE_CHIP_CLASS =
  "border-input text-muted-foreground hover:bg-tint-hover rounded-lg border bg-transparent px-3";
export const filterChipActiveClass =
  "border-primary/45 bg-action-tint text-foreground hover:bg-primary/15 rounded-l-lg rounded-r-none border pl-3 pr-2";
const ACTIVE_NO_REMOVE_CLASS =
  "border-primary/45 bg-action-tint text-foreground hover:bg-primary/15 rounded-lg border px-3";
const ERROR_CHIP_CLASS =
  "border-destructive bg-destructive/10 text-destructive hover:bg-destructive/15 rounded-l-lg rounded-r-none border pl-3 pr-2";
const ERROR_NO_REMOVE_CLASS =
  "border-destructive bg-destructive/10 text-destructive hover:bg-destructive/15 rounded-lg border px-3";
export const filterChipRemoveClass =
  "border-primary/45 bg-action-tint text-action-text hover:bg-primary/20 focus-visible:outline-ring -ml-px inline-grid min-h-11 w-11 shrink-0 place-items-center rounded-l-none rounded-r-lg border border-l-0 outline-none focus-visible:outline-2 xl:min-h-8 xl:w-[30px]";
const ERROR_REMOVE_BUTTON_CLASS =
  "border-destructive bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:outline-ring -ml-px inline-grid min-h-11 w-11 shrink-0 place-items-center rounded-l-none rounded-r-lg border border-l-0 outline-none focus-visible:outline-2 xl:min-h-8 xl:w-[30px]";

/** A field inside a filter popover: from 768px a 96px label column, stacked below. */
export const filterRowClassName =
  "flex min-w-0 flex-col gap-2 md:grid md:grid-cols-[6rem_minmax(0,1fr)] md:items-center md:gap-x-3 md:gap-y-1";

export type FilterBarSearch = {
  id?: string;
  label: string;
  placeholder: string;
  value: string;
  maxLength?: number;
  onChange: (value: string) => void;
};

export type FilterBarSort<T extends string> = {
  value: T;
  label?: string;
  /** The spoken name when a page needs more than the label. */
  ariaLabel?: string;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
};

export type FilterBarAddItem = {
  key: string;
  label: string;
  onSelect: () => void;
  separatorBefore?: boolean;
  disabled?: boolean;
};

export type ChoiceFilterOption = {
  id: string;
  label: string;
  /** A second line under the label, such as a group's member count. */
  description?: string;
  /** A count, or the formatted total text a capped count needs ("10,000+"). */
  count?: number | string;
  disabled?: boolean;
  group?: "common" | "rare";
};

export type DateRangePreset = {
  id: string;
  label: string;
  active: boolean;
  onSelect: () => void;
};

/**
 * The shared search and filter row used across OpenView and table pages (N20):
 * optional search, optional leading control, filter chips, `+ Filter` only when
 * items exist, optional `Clear all`, optional `Sort`, and trailing actions.
 */
export function FilterBar<T extends string = string>({
  label,
  search = null,
  leading,
  children,
  addFilter = null,
  addButtonRef,
  onClearAll = null,
  clearAllDisabled = false,
  sort = null,
  actions,
  afterRow,
}: {
  label: string;
  search?: FilterBarSearch | null;
  leading?: ReactNode;
  children?: ReactNode;
  addFilter?: {
    items: readonly FilterBarAddItem[];
    ariaLabel?: string;
    disabled?: boolean;
  } | null;
  addButtonRef?: RefObject<HTMLButtonElement | null>;
  onClearAll?: (() => void) | null;
  clearAllDisabled?: boolean;
  sort?: FilterBarSort<T> | null;
  actions?: ReactNode;
  afterRow?: ReactNode;
}) {
  const generatedSearchId = useId();
  const sortId = useId();
  const internalAddButtonRef = useRef<HTMLButtonElement>(null);
  const resolvedAddButtonRef = addButtonRef ?? internalAddButtonRef;
  const searchInputId = search?.id ?? generatedSearchId;
  const showAdd = Boolean(addFilter && addFilter.items.length > 0);
  const showRight = Boolean(sort || actions);
  const barRef = useRef<HTMLElement>(null);
  const focusBarTarget = () => {
    const target =
      resolvedAddButtonRef.current ??
      (search ? document.getElementById(searchInputId) : null) ??
      barRef.current?.querySelector<HTMLElement>(
        "button[data-filter-chip]:not(:disabled)",
      );
    target?.focus();
  };
  const focusLost = () => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) return true;
    return !active.matches(
      "a[href], button, input, select, textarea, summary, [contenteditable='true'], [role='button'], [role='combobox'], [role='radio'], [role='checkbox'], [role='menuitem'], [role='tab'], [role='switch']",
    );
  };
  const returnFocusToBar = () => {
    window.requestAnimationFrame(() => {
      if (focusLost()) focusBarTarget();
    });
  };
  // The menu can leave the page late, after the person has closed the filter
  // and opened something else, so it takes focus only when nothing has it.
  const returnFocusAfterMenu = () => {
    window.requestAnimationFrame(() => {
      const open = document.activeElement?.closest(
        "[role='dialog'], [role='menu']",
      );
      if (!open && focusLost()) focusBarTarget();
    });
    return false;
  };
  const returnFocusAfterClose = (trigger: HTMLButtonElement | null) => {
    window.requestAnimationFrame(() => {
      if (!focusLost()) return;
      if (
        trigger?.isConnected &&
        trigger.getAttribute("aria-expanded") === "true"
      )
        return;
      if (trigger?.isConnected) trigger.focus();
      else focusBarTarget();
    });
  };

  return (
    <FilterBarFocusContext.Provider
      value={{ returnFocusToBar, returnFocusAfterClose }}
    >
      <section
        ref={barRef}
        aria-label={label}
        className="flex min-w-0 shrink-0 flex-col gap-2"
      >
        <div className="flex min-w-0 flex-wrap items-start gap-2 xl:flex-nowrap">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {search ? (
              <div
                data-search-row=""
                className="relative w-full md:w-auto md:max-w-56 md:min-w-0 md:grow md:basis-28"
              >
                <Search
                  aria-hidden="true"
                  className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                />
                <Input
                  id={searchInputId}
                  aria-label={search.label}
                  type="search"
                  maxLength={search.maxLength}
                  className="pl-9"
                  placeholder={search.placeholder}
                  value={search.value}
                  onChange={(event) => search.onChange(event.target.value)}
                />
              </div>
            ) : null}

            {leading}
            {children}

            {showAdd && addFilter ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  disabled={addFilter.disabled}
                  render={
                    <Button
                      ref={resolvedAddButtonRef}
                      type="button"
                      variant="ghost"
                      className="shrink-0 gap-1 px-2"
                    />
                  }
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Filter
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  aria-label={addFilter.ariaLabel ?? "Add filter"}
                  className="slim-ui min-w-52"
                  finalFocus={returnFocusAfterMenu}
                >
                  {addFilter.items.map((item) => (
                    <Fragment key={item.key}>
                      {item.separatorBefore ? <DropdownMenuSeparator /> : null}
                      <DropdownMenuItem
                        disabled={item.disabled}
                        onClick={item.onSelect}
                      >
                        {item.label}
                      </DropdownMenuItem>
                    </Fragment>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            {onClearAll ? (
              <Button
                type="button"
                variant="ghost"
                disabled={clearAllDisabled}
                className="text-muted-foreground shrink-0 px-2"
                {...clearsFiltersProps}
                onClick={() => {
                  onClearAll();
                  returnFocusToBar();
                }}
              >
                Clear all
              </Button>
            ) : null}
          </div>

          {showRight ? (
            <div
              className={cn(
                "flex shrink-0 flex-wrap items-center gap-2 max-md:w-full",
                sort ? "max-md:justify-between" : "max-md:justify-end",
              )}
            >
              {sort ? (
                <div className="flex min-w-0 items-center gap-2">
                  <label
                    htmlFor={sortId}
                    className="text-muted-foreground text-sm whitespace-nowrap max-2xl:sr-only"
                  >
                    {sort.label ?? "Sort"}:
                  </label>
                  <NativeSelect
                    id={sortId}
                    aria-label={sort.ariaLabel ?? sort.label ?? "Sort"}
                    className="max-w-full [&_select]:field-sizing-content [&_select]:font-medium"
                    value={sort.value}
                    disabled={sort.disabled}
                    onChange={(event) => {
                      const option = sort.options.find(
                        (item) => item.value === event.target.value,
                      );
                      if (option) sort.onChange(option.value);
                    }}
                  >
                    {sort.options.map((option) => (
                      <NativeSelectOption
                        key={option.value}
                        value={option.value}
                        disabled={option.disabled}
                      >
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
              {actions}
            </div>
          ) : null}
        </div>
        {afterRow}
      </section>
    </FilterBarFocusContext.Provider>
  );
}

type FilterChipChangeDetails = { reason?: string; event?: Event };

/**
 * For each button that clears the filters: a press leaves an open filter and
 * its field as they are, so nothing moves before the click clears them.
 */
export const clearsFiltersProps = {
  "data-clears-filters": "",
  onMouseDown: (event: ReactMouseEvent) => {
    if (document.activeElement?.closest('[role="dialog"]'))
      event.preventDefault();
  },
} as const;

/**
 * One filter chip in a `FilterBar`. Default/inactive stays muted without X;
 * active turns blue with its own remove button (when `onRemove` is given).
 */
export function FilterChip({
  label,
  summary,
  ariaSummary,
  active,
  error = false,
  open,
  onOpenChange,
  onRemove,
  removeLabel,
  disabled = false,
  disabledReason,
  disabledReasonId,
  popoverLabel,
  popoverClassName,
  popoverAlign = "start",
  children,
}: {
  label: string;
  summary: string;
  ariaSummary?: string;
  active: boolean;
  error?: boolean;
  open: boolean;
  onOpenChange: (open: boolean, details?: FilterChipChangeDetails) => void;
  onRemove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
  disabledReason?: string;
  disabledReasonId?: string;
  popoverLabel?: string;
  popoverClassName?: string;
  popoverAlign?: "start" | "center" | "end";
  children?: ReactNode;
}) {
  const showRemove = active && Boolean(onRemove);
  const chipLabel = `${label}: ${ariaSummary ?? (active ? summary : summary.toLowerCase())}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const removalRequested = useRef(false);
  const filterBarFocus = useContext(FilterBarFocusContext);
  const handleOpenChange = (
    nextOpen: boolean,
    details?: FilterChipChangeDetails,
  ) => {
    // The button closes the filter itself. Closing on the press would move
    // it from under the pointer before the click.
    if (
      !nextOpen &&
      details?.reason === "outside-press" &&
      details.event?.target instanceof Element &&
      details.event.target.closest("[data-clears-filters]")
    )
      return;
    onOpenChange(nextOpen, details);
    if (nextOpen) {
      removalRequested.current = false;
      return;
    }
    if (!filterBarFocus) return;
    if (removalRequested.current) {
      removalRequested.current = false;
      filterBarFocus.returnFocusToBar();
    } else {
      filterBarFocus.returnFocusAfterClose(triggerRef.current);
    }
  };
  const handleRemove = () => {
    removalRequested.current = true;
    onRemove?.();
    filterBarFocus?.returnFocusToBar();
  };

  return (
    <span className="inline-flex min-w-0 shrink-0 items-center">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <button
              ref={triggerRef}
              type="button"
              data-filter-chip=""
              aria-label={chipLabel}
              aria-describedby={disabled ? disabledReasonId : undefined}
              title={disabledReason}
              className={cn(
                filterChipBaseClass,
                error
                  ? showRemove
                    ? ERROR_CHIP_CLASS
                    : ERROR_NO_REMOVE_CLASS
                  : active
                    ? showRemove
                      ? filterChipActiveClass
                      : ACTIVE_NO_REMOVE_CLASS
                    : INACTIVE_CHIP_CLASS,
              )}
            />
          }
        >
          <span
            className={cn(
              "shrink-0",
              error
                ? "text-destructive"
                : active
                  ? "text-foreground/85"
                  : "text-muted-foreground",
            )}
          >
            {label}
          </span>
          <span
            className={cn(
              "truncate font-semibold",
              error
                ? "text-destructive"
                : active
                  ? "text-action-text"
                  : "text-foreground",
            )}
          >
            {summary}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              error
                ? "text-destructive"
                : active
                  ? "text-action-text"
                  : "text-muted-foreground",
            )}
          />
        </PopoverTrigger>
        <PopoverContent
          align={popoverAlign}
          collisionPadding={16}
          aria-label={popoverLabel ?? `${label} filter`}
          className={cn(
            "slim-ui w-72 max-w-[calc(100vw-2rem)] gap-2 p-2",
            popoverClassName,
          )}
        >
          {children}
        </PopoverContent>
      </Popover>
      {showRemove && onRemove ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={removeLabel ?? `Remove filter: ${label}`}
          className={error ? ERROR_REMOVE_BUTTON_CLASS : filterChipRemoveClass}
          onClick={handleRemove}
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </span>
  );
}

function FilterOptionRow({
  id,
  option,
  checked,
  mode,
  disableUnchecked,
  tabIndex,
  onFocus,
  onToggle,
  onSelect,
}: {
  id: string;
  option: ChoiceFilterOption;
  checked: boolean;
  mode: "single" | "multiple";
  disableUnchecked: boolean;
  tabIndex?: number;
  onFocus?: () => void;
  onToggle?: (optionId: string, checked: boolean) => void;
  onSelect?: (optionId: string) => void;
}) {
  if (mode === "single") {
    return (
      <button
        type="button"
        role="radio"
        aria-checked={checked}
        disabled={option.disabled}
        tabIndex={tabIndex}
        data-option-id={option.id}
        className={cn(
          "hover:bg-tint-hover rounded-concentric focus-visible:outline-ring flex min-h-11 w-full cursor-pointer items-center gap-2 px-2 text-left text-sm outline-none [--r-inset:4px] [--r-parent:var(--radius-container)] focus-visible:outline-2 disabled:pointer-events-none disabled:opacity-50 xl:min-h-8",
          checked && "bg-action-tint/60 text-action-text font-medium",
        )}
        onFocus={onFocus}
        onClick={() => {
          // The current option changes nothing, so the list keeps its page.
          if (!checked) onSelect?.(option.id);
        }}
      >
        <Check
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", !checked && "invisible")}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{option.label}</span>
          {option.description ? (
            <span className="text-muted-foreground truncate text-xs font-normal">
              {option.description}
            </span>
          ) : null}
        </span>
        {option.count !== undefined ? (
          <span className="text-muted-foreground pl-2 text-xs font-normal tabular-nums">
            {option.count}
          </span>
        ) : null}
      </button>
    );
  }
  return (
    <label
      htmlFor={id}
      className="hover:bg-tint-hover rounded-concentric flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm [--r-inset:4px] [--r-parent:var(--radius-container)] xl:min-h-8"
    >
      <Checkbox
        id={id}
        checked={checked}
        disabled={option.disabled || (!checked && disableUnchecked)}
        onCheckedChange={(nextChecked) =>
          onToggle?.(option.id, nextChecked === true)
        }
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{option.label}</span>
        {option.description ? (
          <span className="text-muted-foreground truncate text-xs">
            {option.description}
          </span>
        ) : null}
      </span>
      {option.count !== undefined ? (
        <span className="text-muted-foreground pl-2 text-xs tabular-nums">
          {option.count}
        </span>
      ) : null}
    </label>
  );
}

/**
 * Choice checklist (multi-select) or radio rows (single-select) with optional
 * counts and an optional divider between `common` and `rare` options.
 */
export function ChoiceFilterList({
  idPrefix,
  options,
  selectedIds,
  mode = "multiple",
  maxSelected,
  emptyText = "No options available.",
  ariaLabel,
  availableHeight = false,
  onToggle,
  onSelect,
  footer,
}: {
  idPrefix: string;
  options: readonly ChoiceFilterOption[];
  selectedIds: readonly string[];
  mode?: "single" | "multiple";
  maxSelected?: number;
  emptyText?: string;
  ariaLabel?: string;
  /** Fit a short list to the popover's room instead of a fixed height. */
  availableHeight?: boolean;
  onToggle?: (optionId: string, checked: boolean) => void;
  onSelect?: (optionId: string) => void;
  footer?: ReactNode;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const selectedSet = new Set(selectedIds);
  const disableUnchecked =
    maxSelected !== undefined && selectedIds.length >= maxSelected;
  const enabledOptions = options.filter((option) => !option.disabled);
  const activeId =
    focusedId && enabledOptions.some((option) => option.id === focusedId)
      ? focusedId
      : (enabledOptions.find((option) => selectedSet.has(option.id))?.id ??
        enabledOptions[0]?.id ??
        null);
  const handleGroupKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const selector =
      mode === "multiple" ? '[data-slot="checkbox"]' : '[role="radio"]';
    const current = (event.target as HTMLElement).closest<HTMLElement>(
      selector,
    );
    if (!current) return;
    const moved = moveOptionFocus(
      event.currentTarget,
      current,
      event.key,
      mode,
    );
    if (!moved) return;
    event.preventDefault();
    if (mode === "single") {
      const id = moved.dataset.optionId;
      if (id) setFocusedId(id);
    }
  };
  const rows = options.map((option, index) => {
    const previous = index > 0 ? options[index - 1] : undefined;
    const showDivider = previous?.group === "common" && option.group === "rare";
    return (
      <Fragment key={option.id}>
        {showDivider ? (
          <div className="border-border my-1 border-t" role="separator" />
        ) : null}
        <FilterOptionRow
          id={`${idPrefix}-${option.id}`}
          option={option}
          checked={selectedSet.has(option.id)}
          mode={mode}
          disableUnchecked={disableUnchecked}
          tabIndex={
            mode === "single" ? (option.id === activeId ? 0 : -1) : undefined
          }
          onFocus={
            mode === "single" ? () => setFocusedId(option.id) : undefined
          }
          onToggle={onToggle}
          onSelect={onSelect}
        />
      </Fragment>
    );
  });

  return (
    <div className="flex flex-col gap-1">
      {mode === "single" ? (
        <div
          role="radiogroup"
          aria-label={ariaLabel}
          data-filter-mode="single"
          onKeyDown={handleGroupKeyDown}
          className={cn(
            "overflow-y-auto",
            availableHeight
              ? "max-h-[calc(var(--available-height)_-_1.5rem)]"
              : "max-h-56",
          )}
        >
          {options.length === 0 ? (
            <p className="text-muted-foreground px-2 py-1 text-xs">
              {emptyText}
            </p>
          ) : (
            rows
          )}
        </div>
      ) : (
        <div
          data-filter-mode="multiple"
          onKeyDown={handleGroupKeyDown}
          className="max-h-56 overflow-y-auto"
        >
          {options.length === 0 ? (
            <p className="text-muted-foreground px-2 py-1 text-xs">
              {emptyText}
            </p>
          ) : (
            rows
          )}
        </div>
      )}
      {footer}
    </div>
  );
}

/**
 * Searchable filter list with optional pinned rows (such as "Me"), loading,
 * error with Retry, and truncation notice.
 */
export function SearchableFilterList({
  idPrefix,
  searchLabel,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchDescription,
  searchMaxLength = 100,
  options,
  pinnedOptions = [],
  selectedIds,
  mode = "multiple",
  maxSelected,
  loading = false,
  loadingText = "Loading…",
  errorText,
  errorReference,
  onRetry,
  retryLabel = "Try again",
  hasMore = false,
  hasMoreText,
  emptyText = "No matches found.",
  onToggle,
  onSelect,
  footer,
}: {
  idPrefix: string;
  searchLabel: string;
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  searchDescription?: string;
  searchMaxLength?: number;
  options: readonly ChoiceFilterOption[];
  pinnedOptions?: readonly ChoiceFilterOption[];
  selectedIds: readonly string[];
  mode?: "single" | "multiple";
  maxSelected?: number;
  loading?: boolean;
  loadingText?: string;
  errorText?: string;
  errorReference?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  hasMore?: boolean;
  hasMoreText?: string;
  emptyText?: string;
  onToggle?: (optionId: string, checked: boolean) => void;
  onSelect?: (optionId: string) => void;
  footer?: ReactNode;
}) {
  const searchInputId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [focusedRadio, setFocusedRadio] = useState<{
    group: "pinned" | "options";
    id: string;
  } | null>(null);
  const selectedSet = new Set(selectedIds);
  const disableUnchecked =
    maxSelected !== undefined && selectedIds.length >= maxSelected;
  const enabledPinnedOptions = pinnedOptions.filter(
    (option) => !option.disabled,
  );
  const enabledOptions = options.filter((option) => !option.disabled);
  const pinnedActiveId =
    focusedRadio?.group === "pinned" &&
    enabledPinnedOptions.some((option) => option.id === focusedRadio.id)
      ? focusedRadio.id
      : (enabledPinnedOptions.find((option) => selectedSet.has(option.id))
          ?.id ??
        enabledPinnedOptions[0]?.id ??
        null);
  const optionsActiveId =
    focusedRadio?.group === "options" &&
    enabledOptions.some((option) => option.id === focusedRadio.id)
      ? focusedRadio.id
      : (enabledOptions.find((option) => selectedSet.has(option.id))?.id ??
        enabledOptions[0]?.id ??
        null);
  const handleGroupKeyDown =
    (group: "pinned" | "options") =>
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const selector =
        mode === "multiple" ? '[data-slot="checkbox"]' : '[role="radio"]';
      const current = (event.target as HTMLElement).closest<HTMLElement>(
        selector,
      );
      if (!current) return;
      const moved = moveOptionFocus(
        event.currentTarget,
        current,
        event.key,
        mode,
      );
      if (!moved) return;
      event.preventDefault();
      if (mode === "single") {
        const id = moved.dataset.optionId;
        if (id) setFocusedRadio({ group, id });
      }
    };
  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowDown") return;
    const root = rootRef.current;
    if (!root) return;
    const first = root.querySelector<HTMLElement>(optionRowSelector(mode));
    if (!first) return;
    event.preventDefault();
    first.focus();
    if (mode === "single") {
      const id = first.dataset.optionId;
      const group = first.closest<HTMLElement>("[data-filter-group]");
      if (id)
        setFocusedRadio({
          group: group?.dataset.filterGroup === "pinned" ? "pinned" : "options",
          id,
        });
    }
  };

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      <Field>
        <FieldLabel htmlFor={searchInputId}>{searchLabel}</FieldLabel>
        <Input
          id={searchInputId}
          type="search"
          maxLength={searchMaxLength}
          placeholder={searchPlaceholder}
          value={searchValue}
          onKeyDown={handleSearchKeyDown}
          onChange={(event) => onSearchChange(event.target.value)}
        />
        {searchDescription ? (
          <FieldDescription>{searchDescription}</FieldDescription>
        ) : null}
      </Field>
      {pinnedOptions.length > 0 ? (
        <div
          role={mode === "single" ? "radiogroup" : undefined}
          aria-label={mode === "single" ? "Pinned choices" : undefined}
          data-filter-group="pinned"
          data-filter-mode={mode}
          onKeyDown={handleGroupKeyDown("pinned")}
          className="flex flex-col gap-1"
        >
          {pinnedOptions.map((option) => (
            <FilterOptionRow
              key={option.id}
              id={`${idPrefix}-pinned-${option.id}`}
              option={option}
              checked={selectedSet.has(option.id)}
              mode={mode}
              disableUnchecked={disableUnchecked}
              tabIndex={
                mode === "single"
                  ? option.id === pinnedActiveId
                    ? 0
                    : -1
                  : undefined
              }
              onFocus={
                mode === "single"
                  ? () => setFocusedRadio({ group: "pinned", id: option.id })
                  : undefined
              }
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
          <div className="border-border my-1 border-t" role="separator" />
        </div>
      ) : null}
      {loading ? (
        <p role="status" className="text-muted-foreground text-sm">
          {loadingText}
        </p>
      ) : null}
      {errorText ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {errorText}
            <ErrorReference id={errorReference ?? undefined} />
          </p>
          {onRetry ? (
            <Button
              type="button"
              variant="outline"
              onClick={onRetry}
              aria-label={retryLabel}
            >
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
      {!loading && !errorText && hasMore && hasMoreText ? (
        <p className="text-muted-foreground text-xs">{hasMoreText}</p>
      ) : null}
      {!loading && !errorText && options.length === 0 ? (
        <p className="text-muted-foreground text-sm">{emptyText}</p>
      ) : null}
      {mode === "single" ? (
        <div
          role="radiogroup"
          aria-label={searchLabel}
          data-filter-group="options"
          data-filter-mode="single"
          onKeyDown={handleGroupKeyDown("options")}
          className="max-h-48 overflow-y-auto"
        >
          {options.map((option) => (
            <FilterOptionRow
              key={option.id}
              id={`${idPrefix}-${option.id}`}
              option={option}
              checked={selectedSet.has(option.id)}
              mode={mode}
              disableUnchecked={disableUnchecked}
              tabIndex={option.id === optionsActiveId ? 0 : -1}
              onFocus={() =>
                setFocusedRadio({ group: "options", id: option.id })
              }
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
          {footer}
        </div>
      ) : (
        <div
          data-filter-group="options"
          data-filter-mode="multiple"
          onKeyDown={handleGroupKeyDown("options")}
          className="max-h-48 overflow-y-auto"
        >
          {options.map((option) => (
            <FilterOptionRow
              key={option.id}
              id={`${idPrefix}-${option.id}`}
              option={option}
              checked={selectedSet.has(option.id)}
              mode={mode}
              disableUnchecked={disableUnchecked}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
          {footer}
        </div>
      )}
    </div>
  );
}

/**
 * Date range inputs (`From` and `To` / `Through`) with optional relative-date
 * preset buttons (`Today`, `This week`, `This month`).
 */
export function DateRangeFilterBody({
  idPrefix,
  presets,
  fromLabel = "From",
  toLabel = "To",
  from,
  to,
  onChange,
  error,
  disabled = false,
}: {
  idPrefix: string;
  presets?: readonly DateRangePreset[];
  fromLabel?: string;
  toLabel?: string;
  from: string;
  to: string;
  onChange: (next: { from: string; to: string }) => void;
  error?: string;
  disabled?: boolean;
}) {
  const fromId = `${idPrefix}-from`;
  const toId = `${idPrefix}-to`;
  const errorId = `${idPrefix}-range-error`;

  return (
    <div className="flex flex-col gap-2">
      {presets && presets.length > 0 ? (
        <div
          role="group"
          aria-label="Quick date ranges"
          className="flex flex-wrap gap-2"
        >
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={preset.active}
              className={cn(
                "focus-visible:outline-ring inline-flex min-h-11 items-center rounded-lg border px-2 text-sm outline-none focus-visible:outline-2 xl:min-h-8",
                preset.active
                  ? "border-primary/45 bg-action-tint text-action-text font-semibold"
                  : "border-input text-foreground hover:bg-tint-hover bg-transparent",
              )}
              onClick={preset.onSelect}
            >
              {preset.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        <Field className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
          <FieldLabel
            htmlFor={fromId}
            className="text-muted-foreground text-xs"
          >
            {fromLabel}
          </FieldLabel>
          <Input
            id={fromId}
            type="date"
            value={from}
            disabled={disabled}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => onChange({ from: event.target.value, to })}
          />
        </Field>
        <Field className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
          <FieldLabel htmlFor={toId} className="text-muted-foreground text-xs">
            {toLabel}
          </FieldLabel>
          <Input
            id={toId}
            type="date"
            value={to}
            disabled={disabled}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => onChange({ from, to: event.target.value })}
          />
        </Field>
      </div>
      {error ? <FieldErrorText id={errorId}>{error}</FieldErrorText> : null}
    </div>
  );
}

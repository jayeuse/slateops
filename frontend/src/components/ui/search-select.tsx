"use client";

import { useEffect, useId, useRef, useState } from "react";

import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { ErrorReference } from "@/components/ui/error-reference";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { useLoadNearEnd } from "@/components/ui/use-load-near-end";
import { cn } from "@/lib/utils";

export interface SearchSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
  /** A heading the option is listed under; options keep their given order. */
  group?: string;
}

export interface SearchSelectProps {
  label: string;
  value: string;
  options: readonly SearchSelectOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  id?: string;
  /** Controlled remote search; the caller returns matching options. */
  search?: string;
  onSearchChange?: (search: string) => void;
  selectedOption?: SearchSelectOption;
  loading?: boolean;
  error?: string;
  /** The request ID of the failed option read, shown after `error` (S1-C4). */
  reference?: string | null;
  validationError?: string;
  onRetry?: () => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  /** Classes for the option popup's positioner (a scope class such as `slim-ui`). */
  popupClassName?: string;
  /** Keep the label for assistive technology only, where a row shows it. */
  hideLabel?: boolean;
}

/**
 * A controlled, searchable option field built on the shared Base UI combobox.
 *
 * The option list and selection rules stay with the caller. This component
 * standardizes the field label, trigger, search input, option rows, and empty
 * state wherever the same interaction is needed.
 */
export function SearchSelect({
  label,
  value,
  options,
  onValueChange,
  disabled = false,
  placeholder = "Choose an option",
  searchPlaceholder = "Search…",
  emptyMessage = "No matches. Try another search.",
  id,
  search,
  onSearchChange,
  selectedOption,
  loading = false,
  error,
  reference,
  validationError,
  onRetry,
  hasMore = false,
  onLoadMore,
  loadingMore = false,
  popupClassName,
  hideLabel = false,
}: SearchSelectProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const validationId = `${controlId}-error`;
  const searchLabelId = `${controlId}-search-label`;
  const [popupElement, setPopupElement] = useState<HTMLElement | null>(null);
  const pendingFocusCountRef = useRef<number | null>(null);
  const canAutoLoad = Boolean(
    popupElement && hasMore && onLoadMore && !loading && !loadingMore && !error,
  );
  const { sentinelRef, loadMoreButtonRef } = useLoadNearEnd({
    root: popupElement,
    enabled: canAutoLoad,
    onLoad: () => onLoadMore?.(),
    rootMargin: "240px 0px",
    contentKey: options.length,
  });
  useEffect(() => {
    if (loadingMore || pendingFocusCountRef.current === null) return;
    const prevCount = pendingFocusCountRef.current;
    pendingFocusCountRef.current = null;
    if (error || !popupElement) return;
    const items = popupElement.querySelectorAll<HTMLElement>('[role="option"]');
    if (items.length <= prevCount) return;
    items[prevCount]?.focus({ preventScroll: false });
  }, [error, loadingMore, options.length, popupElement]);
  const optionByValue = new Map(
    options.map((option) => [option.value, option]),
  );
  if (selectedOption && !optionByValue.has(selectedOption.value))
    optionByValue.set(selectedOption.value, selectedOption);
  const selected = optionByValue.get(value);
  const grouped = options.some((option) => option.group !== undefined);
  const groups: { value: string; items: string[] }[] = [];
  if (grouped)
    for (const option of options) {
      const name = option.group ?? "";
      const group = groups.find((row) => row.value === name);
      if (group) group.items.push(option.value);
      else groups.push({ value: name, items: [option.value] });
    }
  const item = (value: string) => {
    const option = optionByValue.get(value);
    if (!option) return null;
    return (
      <ComboboxItem
        key={option.value}
        value={option.value}
        disabled={option.disabled}
        tabIndex={-1}
        onFocus={(event) => event.stopPropagation()}
        className="focus-visible:bg-accent focus-visible:text-accent-foreground min-h-11 outline-none"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="break-words">{option.label}</span>
          {option.description && (
            <span className="text-muted-foreground text-xs">
              {option.description}
            </span>
          )}
        </span>
      </ComboboxItem>
    );
  };

  return (
    <Field invalid={Boolean(validationError)}>
      <FieldLabel
        htmlFor={controlId}
        className={hideLabel ? "sr-only" : undefined}
      >
        {label}
      </FieldLabel>
      <Combobox
        items={grouped ? groups : [...optionByValue.keys()]}
        {...(onSearchChange
          ? {
              inputValue: search ?? "",
              filter: null,
              onInputValueChange: (
                next: string,
                details: { reason: string },
              ) => {
                if (
                  ["input-change", "input-clear", "clear-press"].includes(
                    details.reason,
                  )
                )
                  onSearchChange(next);
              },
            }
          : {})}
        value={value}
        disabled={disabled}
        itemToStringLabel={(item) =>
          typeof item === "string" ? (optionByValue.get(item)?.label ?? "") : ""
        }
        onValueChange={(next) => {
          if (typeof next === "string") onValueChange(next);
        }}
      >
        <ComboboxTrigger
          id={controlId}
          aria-label={label}
          aria-invalid={Boolean(validationError)}
          aria-describedby={validationError ? validationId : undefined}
        >
          <span className="truncate">{selected?.label ?? placeholder}</span>
        </ComboboxTrigger>
        <ComboboxContent
          ref={setPopupElement}
          positionerClassName={cn("z-[60]", popupClassName)}
        >
          {/* The field label would otherwise name the search box too, so the
              trigger and the search box would read the same. */}
          <span id={searchLabelId} className="sr-only">
            {`Search ${label.toLowerCase()}`}
          </span>
          <ComboboxInput
            aria-labelledby={searchLabelId}
            placeholder={searchPlaceholder}
          />
          <ComboboxList>
            {grouped
              ? (group: { value: string; items: string[] }) => (
                  <ComboboxGroup key={group.value} items={group.items}>
                    <ComboboxGroupLabel>{group.value}</ComboboxGroupLabel>
                    <ComboboxCollection>
                      {(value: string) => item(value)}
                    </ComboboxCollection>
                  </ComboboxGroup>
                )
              : (value: string) => item(value)}
          </ComboboxList>
          {loading ? (
            <p role="status" className="text-muted-foreground p-3 text-sm">
              Loading options…
            </p>
          ) : error ? (
            <SearchSelectError
              message={error}
              reference={reference}
              onRetry={onRetry}
            />
          ) : (
            <ComboboxEmpty className="text-muted-foreground p-3 text-sm empty:p-0">
              {emptyMessage}
            </ComboboxEmpty>
          )}
          {hasMore && onLoadMore && !error ? (
            <div className="flex flex-col gap-1">
              {!loading && !loadingMore ? (
                <div
                  ref={sentinelRef}
                  aria-hidden="true"
                  className="h-px w-full shrink-0"
                />
              ) : null}
              <Button
                ref={loadMoreButtonRef}
                type="button"
                variant="outline"
                aria-disabled={loading || loadingMore || undefined}
                onClick={() => {
                  if (loading || loadingMore) return;
                  if (document.activeElement === loadMoreButtonRef.current)
                    pendingFocusCountRef.current =
                      popupElement?.querySelectorAll('[role="option"]')
                        .length ?? options.length;
                  onLoadMore();
                }}
              >
                {loadingMore ? "Loading more…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </ComboboxContent>
      </Combobox>
      {validationError ? (
        <FieldError id={validationId}>{validationError}</FieldError>
      ) : null}
    </Field>
  );
}

/**
 * The option popup's error: the message, Try again, and the reference of the
 * failed read as the last part (D1.4, docs/specs/system-health.md).
 */
export function SearchSelectError({
  message,
  reference,
  onRetry,
}: {
  message: string;
  reference?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="space-y-2 p-3 text-sm">
      <p>{message}</p>
      <ErrorReference id={reference} />
      {onRetry ? (
        <Button type="button" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

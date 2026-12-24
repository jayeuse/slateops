"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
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
import { Select } from "@/components/ui/select";
import { apiErrorReference } from "@/lib/api-errors";
import { cn } from "@/lib/utils";
import { assignableUsersOptions } from "../adapters/openview-queries";
import type {
  OpenViewAssignableUser,
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
} from "../adapters/views-api";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import {
  EMPTY_OPERATORS,
  filterInputValue,
  filterValueForType,
  hasUnsafeIntegerFilter,
  isFilterApplied,
  isFilterOperator,
  isFilterReady,
  membershipFilterValues,
  operatorChoices,
  operatorLabel,
} from "../domain/server-view-draft";
import { useQuickFilterCounts } from "./quick-filter";

type SavedFilter = OpenViewQueryDefinition["filters"][number];

const UNSAFE_INTEGER_FILTER_ERROR =
  "Enter a whole number from -9007199254740991 to 9007199254740991.";
export const MAX_VIEW_FILTERS = 10;
const FILTER_LIMIT_REASON = "A view can hold 10 filters. Remove one first.";

const CHIP_BASE_CLASS =
  "focus-visible:outline-ring inline-flex min-h-11 max-w-[300px] items-center gap-1 text-sm outline-none focus-visible:outline-2 xl:min-h-8";
const INACTIVE_CHIP_CLASS =
  "border-input text-muted-foreground hover:bg-tint-hover rounded-lg border bg-transparent px-3";
const ACTIVE_CHIP_CLASS =
  "border-primary/45 bg-action-tint text-foreground hover:bg-primary/15 rounded-l-lg rounded-r-none border pl-3 pr-2";
const ERROR_CHIP_CLASS =
  "border-destructive bg-destructive/10 text-destructive hover:bg-destructive/15 rounded-l-lg rounded-r-none border pl-3 pr-2";
const REMOVE_BUTTON_CLASS =
  "border-primary/45 bg-action-tint text-action-text hover:bg-primary/20 focus-visible:outline-ring -ml-px inline-grid min-h-11 w-11 shrink-0 place-items-center rounded-l-none rounded-r-lg border border-l-0 outline-none focus-visible:outline-2 xl:min-h-8 xl:w-[30px]";
const ERROR_REMOVE_BUTTON_CLASS =
  "border-destructive bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:outline-ring -ml-px inline-grid min-h-11 w-11 shrink-0 place-items-center rounded-l-none rounded-r-lg border border-l-0 outline-none focus-visible:outline-2 xl:min-h-8 xl:w-[30px]";

function choiceLabel(
  field: OpenViewDataSourceField | undefined,
  value: unknown,
): string {
  if (!field || typeof value !== "string") return "Unavailable option";
  return (
    selectOptions(field).find((option) => option.id === value)?.label ??
    "Unavailable option"
  );
}

function summarizeValues(labels: readonly string[]): {
  display: string;
  aria: string;
} {
  if (labels.length === 0) return { display: "Any", aria: "any" };
  return {
    display:
      labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0],
    aria: labels.join(", "),
  };
}

function filterSummary(
  filter: SavedFilter | null,
  field: OpenViewDataSourceField | undefined,
  userNames: ReadonlyMap<string, string>,
  userListComplete: boolean,
): { active: boolean; display: string; aria: string } {
  const unknownUserLabel = userListComplete ? "Unavailable person" : "Person";
  if (!filter || (!isFilterReady(filter) && !hasUnsafeIntegerFilter(filter))) {
    return { active: false, display: "Any", aria: "any" };
  }
  if (hasUnsafeIntegerFilter(filter)) {
    return {
      active: true,
      display: String(filter.value ?? ""),
      aria: `${String(filter.value ?? "")}, invalid number`,
    };
  }
  if (EMPTY_OPERATORS.has(filter.operator)) {
    const label = operatorLabel(filter.operator, filter.expectedType);
    return { active: true, display: label, aria: label };
  }
  if (
    filter.expectedType === "select" &&
    (filter.operator === "eq" || filter.operator === "in")
  ) {
    const values =
      filter.operator === "in"
        ? membershipFilterValues(filter.value)
        : typeof filter.value === "string"
          ? [filter.value]
          : [];
    const summary = summarizeValues(
      values.map((item) => choiceLabel(field, item)),
    );
    return { active: true, display: summary.display, aria: summary.aria };
  }
  if (
    filter.expectedType === "user" &&
    (filter.operator === "eq" || filter.operator === "in")
  ) {
    const values =
      filter.operator === "in"
        ? membershipFilterValues(filter.value)
        : typeof filter.value === "string"
          ? [filter.value]
          : [];
    const summary = summarizeValues(
      values.map((item) => userNames.get(item) ?? unknownUserLabel),
    );
    return { active: true, display: summary.display, aria: summary.aria };
  }
  const op = operatorLabel(filter.operator, filter.expectedType);
  if (filter.expectedType === "boolean") {
    const text = `${op} ${filter.value === true ? "True" : "False"}`;
    return { active: true, display: text, aria: text };
  }
  if (filter.expectedType === "select") {
    const text = `${op} ${choiceLabel(field, filter.value)}`;
    return { active: true, display: text, aria: text };
  }
  if (filter.expectedType === "user") {
    const name =
      typeof filter.value === "string"
        ? (userNames.get(filter.value) ?? unknownUserLabel)
        : unknownUserLabel;
    const text = `${op} ${name}`;
    return { active: true, display: text, aria: text };
  }
  const raw = Array.isArray(filter.value)
    ? filter.value.join(", ")
    : String(filter.value ?? "");
  const text = raw ? `${op} ${raw}` : op;
  return { active: true, display: text, aria: text };
}

function selectedMembershipIds(filter: SavedFilter | null): string[] {
  if (!filter) return [];
  if (filter.operator === "in") return membershipFilterValues(filter.value);
  return typeof filter.value === "string" && filter.value !== ""
    ? [filter.value]
    : [];
}

function ChoiceFilterBody({
  moduleId,
  field,
  filter,
  filterIndex,
  pinned,
  definition,
  logic,
  refreshKey,
  open,
  onChangeFilter,
}: {
  moduleId: string;
  field: OpenViewDataSourceField;
  filter: SavedFilter;
  filterIndex: number | null;
  pinned: boolean;
  definition: OpenViewQueryDefinition;
  logic: OpenViewQueryDefinition["logic"];
  refreshKey: number;
  open: boolean;
  onChangeFilter: (next: SavedFilter | null) => void;
}) {
  const options = selectOptions(field);
  const selectedIds = selectedMembershipIds(filter);
  const selectedSet = new Set(selectedIds);
  const definitionWithoutSelf = useMemo<OpenViewQueryDefinition>(
    () => ({
      ...definition,
      filters: definition.filters.filter(
        (item, index) => index !== filterIndex && isFilterApplied(item),
      ),
    }),
    [definition, filterIndex],
  );
  const counts = useQuickFilterCounts({
    moduleId,
    fieldId: field.id,
    definition: definitionWithoutSelf,
    refreshKey,
    enabled: open && logic === "and",
  });
  const countById = useMemo(
    () => new Map(counts.choices.map((item) => [item.id, item.count])),
    [counts.choices],
  );
  const unavailableIds = selectedIds.filter(
    (id) => !options.some((option) => option.id === id),
  );
  const toggleChoice = (optionId: string, checked: boolean) => {
    const nextIds = checked
      ? selectedIds.includes(optionId)
        ? selectedIds
        : [...selectedIds, optionId]
      : selectedIds.filter((id) => id !== optionId);
    if (nextIds.length === 0) {
      onChangeFilter({
        fieldId: field.id,
        expectedType: "select",
        operator: filter.operator === "in" ? "in" : "eq",
        value: filter.operator === "in" ? [] : "",
      });
      return;
    }
    if (nextIds.length === 1) {
      onChangeFilter({
        fieldId: field.id,
        expectedType: "select",
        operator: "eq",
        value: nextIds[0],
      });
      return;
    }
    onChangeFilter({
      fieldId: field.id,
      expectedType: "select",
      operator: "in",
      value: nextIds,
    });
  };
  const showCounts = logic === "and";
  return (
    <div className="flex flex-col gap-1">
      <div className="max-h-56 overflow-y-auto">
        {options.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1 text-xs">
            No options available.
          </p>
        ) : null}
        {options.map((option) => {
          const checked = selectedSet.has(option.id);
          const count = showCounts ? countById.get(option.id) : undefined;
          const checkboxId = `openview-choice-${field.id}-${pinned ? "pinned" : (filterIndex ?? "new")}-${option.id}`;
          return (
            <label
              key={option.id}
              htmlFor={checkboxId}
              className="hover:bg-tint-hover rounded-concentric flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm [--r-inset:4px] [--r-parent:var(--radius-container)] xl:min-h-8"
            >
              <Checkbox
                id={checkboxId}
                checked={checked}
                disabled={!checked && selectedIds.length >= 100}
                onCheckedChange={(nextChecked) =>
                  toggleChoice(option.id, nextChecked === true)
                }
              />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {count !== undefined ? (
                <span className="text-muted-foreground pl-2 text-xs tabular-nums">
                  {count}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
      {unavailableIds.length > 0 ? (
        <div className="flex flex-col items-start gap-1 px-2 pt-1">
          <FieldErrorText>
            {unavailableIds.length === 1
              ? "One selected option is unavailable."
              : "Some selected options are unavailable."}
          </FieldErrorText>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              const kept = selectedIds.filter((id) =>
                options.some((option) => option.id === id),
              );
              if (kept.length === 0) onChangeFilter(null);
              else if (kept.length === 1)
                onChangeFilter({
                  fieldId: field.id,
                  expectedType: "select",
                  operator: "eq",
                  value: kept[0],
                });
              else
                onChangeFilter({
                  fieldId: field.id,
                  expectedType: "select",
                  operator: "in",
                  value: kept,
                });
            }}
          >
            Remove unavailable options
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function UserFilterBody({
  moduleId,
  field,
  filter,
  filterIndex,
  userNames,
  open,
  onRememberUsers,
  onChangeFilter,
}: {
  moduleId: string;
  field: OpenViewDataSourceField;
  filter: SavedFilter;
  filterIndex: number | null;
  userNames: ReadonlyMap<string, string>;
  open: boolean;
  onRememberUsers: (items: readonly OpenViewAssignableUser[]) => void;
  onChangeFilter: (next: SavedFilter | null) => void;
}) {
  const [userSearch, setUserSearch] = useState("");
  const searchInputId = useId();
  const assignableUsers = useQuery(
    assignableUsersOptions(moduleId, userSearch, open),
  );
  useEffect(() => {
    if (!assignableUsers.isSuccess || assignableUsers.isFetching) return;
    if (assignableUsers.data.items.length === 0) return;
    onRememberUsers(assignableUsers.data.items);
  }, [
    assignableUsers.data,
    assignableUsers.isFetching,
    assignableUsers.isSuccess,
    onRememberUsers,
  ]);
  const eligiblePeople = useMemo(
    () =>
      assignableUsers.isSuccess && !assignableUsers.isFetching
        ? assignableUsers.data.items
        : [],
    [
      assignableUsers.data,
      assignableUsers.isFetching,
      assignableUsers.isSuccess,
    ],
  );
  const selectedIds = useMemo(() => selectedMembershipIds(filter), [filter]);
  const selectedSet = new Set(selectedIds);
  const trimmedSearch = userSearch.trim();
  const listComplete =
    assignableUsers.isSuccess &&
    !assignableUsers.isFetching &&
    trimmedSearch === "" &&
    !assignableUsers.data.pagination.hasMore;
  const unavailableIds = listComplete
    ? selectedIds.filter(
        (id) => !eligiblePeople.some((person) => person.id === id),
      )
    : [];
  const shownPeople = useMemo(() => {
    const rows = eligiblePeople.map((person) => ({
      id: person.id,
      label: person.displayName?.trim() || person.username,
    }));
    if (!listComplete) {
      const present = new Set(rows.map((person) => person.id));
      for (const id of [...selectedIds].reverse()) {
        if (present.has(id)) continue;
        const knownName = userNames.get(id);
        if (knownName) rows.unshift({ id, label: knownName });
      }
    }
    return rows;
  }, [eligiblePeople, listComplete, selectedIds, userNames]);
  const isChecklist = filter.operator === "eq" || filter.operator === "in";
  const togglePerson = (personId: string, checked: boolean) => {
    const nextIds = checked
      ? selectedIds.includes(personId)
        ? selectedIds
        : [...selectedIds, personId]
      : selectedIds.filter((id) => id !== personId);
    if (nextIds.length === 0) {
      onChangeFilter({
        fieldId: field.id,
        expectedType: "user",
        operator: filter.operator === "in" ? "in" : "eq",
        value: filter.operator === "in" ? [] : "",
      });
      return;
    }
    if (nextIds.length === 1) {
      onChangeFilter({
        fieldId: field.id,
        expectedType: "user",
        operator: "eq",
        value: nextIds[0],
      });
      return;
    }
    onChangeFilter({
      fieldId: field.id,
      expectedType: "user",
      operator: "in",
      value: nextIds,
    });
  };
  const singleValue = filterInputValue(filter);
  return (
    <div className="flex flex-col gap-2">
      <Field>
        <FieldLabel htmlFor={searchInputId}>Search people</FieldLabel>
        <Input
          id={searchInputId}
          type="search"
          maxLength={100}
          value={userSearch}
          onChange={(event) => setUserSearch(event.target.value)}
        />
        <FieldDescription>
          Only people who can read these records can be chosen.
        </FieldDescription>
      </Field>
      {assignableUsers.isFetching ? (
        <p role="status" className="text-muted-foreground text-sm">
          Loading people…
        </p>
      ) : null}
      {assignableUsers.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            People could not be loaded.
            <ErrorReference id={apiErrorReference(assignableUsers.error)} />
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => void assignableUsers.refetch()}
            aria-label="Try again: people"
          >
            Try again
          </Button>
        </div>
      ) : null}
      {!assignableUsers.isFetching &&
      !assignableUsers.isError &&
      assignableUsers.data?.pagination.hasMore ? (
        <p className="text-muted-foreground text-xs">
          Showing the first 100 people. Search to narrow the list.
        </p>
      ) : null}
      {!assignableUsers.isFetching &&
      !assignableUsers.isError &&
      assignableUsers.data?.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No one matches this search.
        </p>
      ) : null}
      {isChecklist ? (
        <div className="max-h-48 overflow-y-auto">
          {shownPeople.map((person) => {
            const checked = selectedSet.has(person.id);
            const checkboxId = `openview-user-${field.id}-${filterIndex ?? "new"}-${person.id}`;
            return (
              <label
                key={person.id}
                htmlFor={checkboxId}
                className="hover:bg-tint-hover rounded-concentric flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm [--r-inset:4px] [--r-parent:var(--radius-container)] xl:min-h-8"
              >
                <Checkbox
                  id={checkboxId}
                  checked={checked}
                  disabled={!checked && selectedIds.length >= 100}
                  onCheckedChange={(nextChecked) =>
                    togglePerson(person.id, nextChecked === true)
                  }
                />
                <span className="min-w-0 flex-1 truncate">{person.label}</span>
              </label>
            );
          })}
          {unavailableIds.length > 0 ? (
            <div className="flex flex-col items-start gap-1 px-2 pt-1">
              <FieldErrorText>
                {unavailableIds.length === 1
                  ? "One selected person is unavailable."
                  : "Some selected people are unavailable."}
              </FieldErrorText>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  const kept = selectedIds.filter((id) =>
                    eligiblePeople.some((person) => person.id === id),
                  );
                  if (kept.length === 0) onChangeFilter(null);
                  else if (kept.length === 1)
                    onChangeFilter({
                      fieldId: field.id,
                      expectedType: "user",
                      operator: "eq",
                      value: kept[0],
                    });
                  else
                    onChangeFilter({
                      fieldId: field.id,
                      expectedType: "user",
                      operator: "in",
                      value: kept,
                    });
                }}
              >
                Remove unavailable people
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <Field>
          <FieldLabel htmlFor={`openview-filter-value-${filterIndex ?? "new"}`}>
            Value
          </FieldLabel>
          <Select
            id={`openview-filter-value-${filterIndex ?? "new"}`}
            value={singleValue}
            disabled={assignableUsers.isFetching || assignableUsers.isError}
            onValueChange={(value) => onChangeFilter({ ...filter, value })}
          >
            <option value="">Choose a person</option>
            {singleValue && unavailableIds.includes(singleValue) ? (
              <option value={singleValue} disabled>
                One selected person is unavailable.
              </option>
            ) : singleValue &&
              !shownPeople.some((user) => user.id === singleValue) ? (
              <option value={singleValue} disabled>
                Person
              </option>
            ) : null}
            {shownPeople.map((user) => (
              <option key={user.id} value={user.id}>
                {user.label}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
}

function FilterChipPopover({
  moduleId,
  label,
  field,
  filter,
  filterIndex,
  definition,
  logic,
  refreshKey,
  userNames,
  userListComplete,
  open,
  refused,
  disabled,
  disabledReason,
  disabledReasonId,
  pinned,
  onOpenChange,
  onCloseDirect,
  onRememberUsers,
  onChangeFilter,
  onRemove,
  returnFocusOnClose,
}: {
  moduleId: string;
  label: string;
  field: OpenViewDataSourceField | undefined;
  filter: SavedFilter | null;
  filterIndex: number | null;
  definition: OpenViewQueryDefinition;
  logic: OpenViewQueryDefinition["logic"];
  refreshKey: number;
  userNames: ReadonlyMap<string, string>;
  userListComplete: boolean;
  open: boolean;
  refused: boolean;
  disabled: boolean;
  disabledReason?: string;
  disabledReasonId?: string;
  pinned: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseDirect: () => void;
  onRememberUsers: (items: readonly OpenViewAssignableUser[]) => void;
  onChangeFilter: (next: SavedFilter | null) => void;
  onRemove: () => void;
  returnFocusOnClose: () => void;
}) {
  const effectiveType = field
    ? openViewEffectiveFieldType(field)
    : (filter?.expectedType ?? "text");
  const currentFilter: SavedFilter = filter ?? {
    fieldId: field?.id ?? "",
    expectedType: effectiveType,
    operator: "eq",
    value: "",
  };
  const summary = filterSummary(filter, field, userNames, userListComplete);
  const unsafeInteger = filter ? hasUnsafeIntegerFilter(filter) : false;
  const operators = operatorChoices(effectiveType, currentFilter.operator);
  const needsValue = !EMPTY_OPERATORS.has(currentFilter.operator);
  const conditionId = `openview-filter-operator-${filterIndex ?? "pinned"}`;
  const valueId = `openview-filter-value-${filterIndex ?? "pinned"}`;
  const valueErrorId = `openview-filter-value-error-${filterIndex ?? "pinned"}`;
  const valueText = filterInputValue(currentFilter);
  const isChoiceChecklist =
    effectiveType === "select" &&
    (currentFilter.operator === "eq" || currentFilter.operator === "in");
  const isUserField = effectiveType === "user" && needsValue;
  const selectChoices = field ? selectOptions(field) : [];
  const selectChoiceSelected = selectChoices.some(
    (option) => option.id === valueText,
  );
  const removeAndReturnFocus = () => {
    onCloseDirect();
    onRemove();
    returnFocusOnClose();
  };
  const handleBodyChange = (next: SavedFilter | null) => {
    if (next === null) removeAndReturnFocus();
    else onChangeFilter(next);
  };
  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen && filter) {
      if (!isFilterReady(filter) && !hasUnsafeIntegerFilter(filter)) {
        onRemove();
        returnFocusOnClose();
      }
    }
  };
  const chipLabel = `${label}: ${summary.aria}`;
  return (
    <span className="inline-flex min-w-0 shrink-0 items-center">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <button
              type="button"
              aria-label={chipLabel}
              aria-describedby={disabled ? disabledReasonId : undefined}
              title={disabledReason}
              className={cn(
                CHIP_BASE_CLASS,
                unsafeInteger
                  ? ERROR_CHIP_CLASS
                  : summary.active
                    ? ACTIVE_CHIP_CLASS
                    : INACTIVE_CHIP_CLASS,
              )}
            />
          }
        >
          <span
            className={cn(
              "shrink-0",
              unsafeInteger
                ? "text-destructive"
                : summary.active
                  ? "text-foreground/85"
                  : "text-muted-foreground",
            )}
          >
            {label}
          </span>
          <span
            className={cn(
              "truncate font-semibold",
              unsafeInteger
                ? "text-destructive"
                : summary.active
                  ? "text-action-text"
                  : "text-foreground",
            )}
          >
            {summary.display}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              unsafeInteger
                ? "text-destructive"
                : summary.active
                  ? "text-action-text"
                  : "text-muted-foreground",
            )}
          />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={16}
          aria-label={`${label} filter`}
          className="slim-ui w-72 max-w-[calc(100vw-2rem)] gap-2 p-2"
        >
          {!field ? (
            <FieldErrorText quiet>
              This saved filter refers to an unavailable field. Remove it before
              saving.
            </FieldErrorText>
          ) : isChoiceChecklist ? (
            <ChoiceFilterBody
              moduleId={moduleId}
              field={field}
              filter={currentFilter}
              filterIndex={filterIndex}
              pinned={pinned}
              definition={definition}
              logic={logic}
              refreshKey={refreshKey}
              open={open}
              onChangeFilter={handleBodyChange}
            />
          ) : isUserField ? (
            <UserFilterBody
              moduleId={moduleId}
              field={field}
              filter={currentFilter}
              filterIndex={filterIndex}
              userNames={userNames}
              open={open}
              onRememberUsers={onRememberUsers}
              onChangeFilter={handleBodyChange}
            />
          ) : needsValue ? (
            <Field>
              <FieldLabel htmlFor={valueId}>Value</FieldLabel>
              {currentFilter.expectedType === "boolean" ? (
                <Select
                  id={valueId}
                  value={String(currentFilter.value ?? "")}
                  onValueChange={(value) =>
                    onChangeFilter({
                      ...currentFilter,
                      value: value === "" ? "" : value === "true",
                    })
                  }
                >
                  <option value="">Choose…</option>
                  <option value="true">True</option>
                  <option value="false">False</option>
                </Select>
              ) : currentFilter.expectedType === "select" ? (
                <Select
                  id={valueId}
                  value={valueText}
                  onValueChange={(value) =>
                    onChangeFilter({ ...currentFilter, value })
                  }
                >
                  <option value="">Choose a value</option>
                  {valueText && !selectChoiceSelected ? (
                    <option value={valueText} disabled>
                      Unavailable option
                    </option>
                  ) : null}
                  {selectChoices.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              ) : (
                <>
                  <Input
                    id={valueId}
                    aria-invalid={unsafeInteger || undefined}
                    aria-describedby={unsafeInteger ? valueErrorId : undefined}
                    type={
                      currentFilter.expectedType === "date"
                        ? "date"
                        : ["number", "decimal", "int"].includes(
                              currentFilter.expectedType,
                            )
                          ? "number"
                          : "text"
                    }
                    value={valueText}
                    onChange={(event) =>
                      onChangeFilter({
                        ...currentFilter,
                        value: filterValueForType(
                          currentFilter.expectedType,
                          event.target.value,
                        ),
                      })
                    }
                  />
                  {unsafeInteger ? (
                    <FieldErrorText id={valueErrorId}>
                      {UNSAFE_INTEGER_FILTER_ERROR}
                    </FieldErrorText>
                  ) : null}
                </>
              )}
            </Field>
          ) : null}
          {field ? (
            <Field
              className={cn(
                (isChoiceChecklist || isUserField || needsValue) &&
                  "border-border border-t pt-2",
              )}
            >
              <FieldLabel
                htmlFor={conditionId}
                className="text-muted-foreground text-xs"
              >
                Condition
              </FieldLabel>
              <Select
                id={conditionId}
                value={currentFilter.operator}
                onValueChange={(operator) => {
                  if (!isFilterOperator(operator, effectiveType)) return;
                  onChangeFilter({
                    ...currentFilter,
                    fieldId: field.id,
                    expectedType: effectiveType,
                    operator,
                    value: EMPTY_OPERATORS.has(operator)
                      ? null
                      : operator === "in"
                        ? []
                        : currentFilter.operator === "in"
                          ? ""
                          : (currentFilter.value ?? ""),
                  });
                }}
              >
                {operators.map((operator) => (
                  <option key={operator} value={operator}>
                    {operatorLabel(operator, effectiveType)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {filter && refused && !isFilterReady(filter) ? (
            <FieldErrorText>
              Choose a value or remove this condition.
            </FieldErrorText>
          ) : filter && !isFilterReady(filter) ? (
            <p className="text-muted-foreground text-xs">
              Not applied yet: choose a value.
            </p>
          ) : null}
          {filter && (!pinned || summary.active) ? (
            <div className="border-border flex items-center justify-end border-t pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={removeAndReturnFocus}
              >
                Remove filter
              </Button>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      {summary.active ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={`Remove filter: ${label}`}
          className={
            unsafeInteger ? ERROR_REMOVE_BUTTON_CLASS : REMOVE_BUTTON_CLASS
          }
          onClick={removeAndReturnFocus}
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </span>
  );
}

function DeletedFilterChip({
  value,
  open,
  disabled,
  onOpenChange,
  onChange,
  returnFocusOnClose,
}: {
  value: OpenViewQueryDefinition["deleted"];
  open: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: OpenViewQueryDefinition["deleted"]) => void;
  returnFocusOnClose: () => void;
}) {
  if (value === "exclude") return null;
  const label = value === "only" ? "Only" : "Shown";
  return (
    <span className="inline-flex min-w-0 shrink-0 items-center">
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <button
              type="button"
              aria-label={`Deleted records: ${label}`}
              className={cn(CHIP_BASE_CLASS, ACTIVE_CHIP_CLASS)}
            />
          }
        >
          <span className="text-foreground/85 shrink-0">Deleted records</span>
          <span className="text-action-text truncate font-semibold">
            {label}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="text-action-text size-3.5 shrink-0"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="Deleted records"
          className="slim-ui min-w-52"
        >
          {(
            [
              { value: "include", label: "Show deleted records" },
              { value: "only", label: "Show only deleted records" },
              { value: "exclude", label: "Hide deleted records" },
            ] as const
          ).map((option) => (
            <DropdownMenuItem
              key={option.value}
              role="menuitemradio"
              aria-checked={value === option.value}
              onClick={() => {
                onChange(option.value);
                if (option.value === "exclude") returnFocusOnClose();
              }}
            >
              <Check
                aria-hidden="true"
                className={value === option.value ? undefined : "invisible"}
              />
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        disabled={disabled}
        aria-label="Remove filter: Deleted records"
        className={REMOVE_BUTTON_CLASS}
        onClick={() => {
          onOpenChange(false);
          onChange("exclude");
          returnFocusOnClose();
        }}
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </span>
  );
}

/**
 * The OpenView module page's single filter row (N6): search, a pinned filter
 * for the module's first choice field (if any), active filter chips joined by
 * clickable `and`/`or`, an independent Deleted records chip, `+ Filter`, and
 * Clear all, with Sort and view actions on the right.
 */
export function RecordFilterBar<T extends string>({
  moduleId,
  moduleName,
  searchId,
  query,
  onQueryChange,
  definition,
  fields,
  activeFields,
  quickField,
  rowKeyFor,
  refreshKey,
  sort,
  sortOptions,
  onSortChange,
  sortDisabled = false,
  filtersDisabled = false,
  refusedRowKeys,
  focusRefusedRow = false,
  onRefusedRowFocused,
  openRequest,
  onOpenRequestHandled,
  onLogicChange,
  onDeletedChange,
  onUpdateFilter,
  onRemoveFilter,
  onAddFilter,
  onClearAll,
  actions,
}: {
  moduleId: string;
  moduleName: string;
  searchId: string;
  query: string;
  onQueryChange: (query: string) => void;
  definition: OpenViewQueryDefinition;
  fields: readonly OpenViewDataSourceField[];
  activeFields: ReadonlyMap<string, OpenViewDataSourceField>;
  quickField: OpenViewDataSourceField | undefined;
  rowKeyFor: (filter: SavedFilter, index: number) => string;
  refreshKey: number;
  sort: T;
  sortOptions: readonly { value: T; label: string; disabled?: boolean }[];
  onSortChange: (sort: T) => void;
  sortDisabled?: boolean;
  filtersDisabled?: boolean;
  refusedRowKeys?: ReadonlySet<string>;
  focusRefusedRow?: boolean;
  onRefusedRowFocused?: () => void;
  openRequest?: number;
  onOpenRequestHandled?: () => void;
  onLogicChange: (logic: OpenViewQueryDefinition["logic"]) => void;
  onDeletedChange: (deleted: OpenViewQueryDefinition["deleted"]) => void;
  onUpdateFilter: (index: number, next: SavedFilter) => void;
  onRemoveFilter: (index: number) => void;
  onAddFilter: (filter: SavedFilter) => string | null;
  onClearAll: () => void;
  actions?: ReactNode;
}) {
  const sortId = useId();
  const filterLimitReasonId = useId();
  const addTriggerRef = useRef<HTMLButtonElement>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [deletedMenuOpen, setDeletedMenuOpen] = useState(false);
  const [knownUserNamesByModule, setKnownUserNamesByModule] = useState<
    ReadonlyMap<string, ReadonlyMap<string, string>>
  >(() => new Map());

  const rememberUsers = useCallback(
    (items: readonly OpenViewAssignableUser[]) => {
      if (items.length === 0) return;
      setKnownUserNamesByModule((current) => {
        const existing = current.get(moduleId);
        let nextModuleMap: Map<string, string> | null = null;
        for (const person of items) {
          const label = person.displayName?.trim() || person.username;
          if (!label || existing?.get(person.id) === label) continue;
          if (!nextModuleMap) nextModuleMap = new Map(existing);
          nextModuleMap.set(person.id, label);
        }
        if (!nextModuleMap) return current;
        const next = new Map(current);
        next.set(moduleId, nextModuleMap);
        return next;
      });
    },
    [moduleId],
  );

  const hasUserFilter = definition.filters.some(
    (filter) => filter.expectedType === "user",
  );
  const userList = useQuery(
    assignableUsersOptions(moduleId, "", hasUserFilter),
  );
  const userListComplete =
    userList.isSuccess &&
    !userList.isFetching &&
    !userList.data.pagination.hasMore;
  const completeUserNames = useMemo(() => {
    const map = new Map<string, string>();
    if (userList.isSuccess && !userList.isFetching) {
      for (const person of userList.data.items) {
        map.set(person.id, person.displayName?.trim() || person.username);
      }
    }
    return map;
  }, [userList.data, userList.isFetching, userList.isSuccess]);
  const knownUserNames = useMemo(() => {
    const map = new Map<string, string>(knownUserNamesByModule.get(moduleId));
    for (const person of userList.data?.items ?? []) {
      map.set(person.id, person.displayName?.trim() || person.username);
    }
    return map;
  }, [knownUserNamesByModule, moduleId, userList.data]);
  const displayUserNames = userListComplete
    ? completeUserNames
    : knownUserNames;

  // First filter on `quickField` owns the pinned Status slot; additional
  // filters on `quickField` render as their own chips so saved views with 10
  // filters and two on the same field display every one (N6-5).
  const pinnedIndex = quickField
    ? definition.filters.findIndex((filter) => filter.fieldId === quickField.id)
    : -1;
  const pinnedFilter =
    pinnedIndex >= 0 ? definition.filters[pinnedIndex] : null;
  const pinnedKey =
    pinnedIndex >= 0 && pinnedFilter
      ? rowKeyFor(pinnedFilter, pinnedIndex)
      : "pinned-status";

  const otherEntries = definition.filters
    .map((filter, index) => ({
      filter,
      index,
      key: rowKeyFor(filter, index),
    }))
    .filter(({ index }) => index !== pinnedIndex);

  useEffect(() => {
    if (!focusRefusedRow) return;
    const refusedIndex = definition.filters.findIndex(
      (filter, index) =>
        !isFilterReady(filter) &&
        Boolean(refusedRowKeys?.has(rowKeyFor(filter, index))),
    );
    if (refusedIndex >= 0) {
      const target = definition.filters[refusedIndex];
      setOpenKey(rowKeyFor(target, refusedIndex));
    }
    onRefusedRowFocused?.();
  }, [
    definition.filters,
    focusRefusedRow,
    onRefusedRowFocused,
    refusedRowKeys,
    rowKeyFor,
  ]);

  useEffect(() => {
    if (!openRequest) return;
    addTriggerRef.current?.click();
    onOpenRequestHandled?.();
  }, [onOpenRequestHandled, openRequest]);

  const pinnedActive = Boolean(
    pinnedFilter &&
    (isFilterApplied(pinnedFilter) || hasUnsafeIntegerFilter(pinnedFilter)),
  );
  const hasAnyActiveFilter =
    pinnedActive ||
    otherEntries.some(
      ({ filter }) => isFilterApplied(filter) || hasUnsafeIntegerFilter(filter),
    ) ||
    definition.deleted !== "exclude";

  const returnFocus = () => {
    window.requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement === null
      ) {
        (addTriggerRef.current ?? document.getElementById(searchId))?.focus();
      }
    });
  };

  const pinnedLimitReached =
    pinnedIndex === -1 && definition.filters.length >= MAX_VIEW_FILTERS;
  const addableFields =
    definition.filters.length >= MAX_VIEW_FILTERS
      ? []
      : fields.filter((field) =>
          pinnedIndex === -1 && quickField ? field.id !== quickField.id : true,
        );
  const showDeletedInAdd = definition.deleted === "exclude";

  const isEntryActive = (filter: SavedFilter) =>
    isFilterApplied(filter) || hasUnsafeIntegerFilter(filter);

  const renderJoiner = (beforeKey: string) => (
    <button
      key={`join-${beforeKey}`}
      type="button"
      disabled={filtersDisabled}
      aria-label={
        definition.logic === "and"
          ? "Filters are joined by and. Change to or"
          : "Filters are joined by or. Change to and"
      }
      title={
        definition.logic === "and"
          ? "A record must match every filter. Click to match any."
          : "A record can match any filter. Click to match every."
      }
      className="text-foreground hover:text-action-text decoration-muted-foreground focus-visible:outline-ring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-sm px-1 text-sm font-medium underline decoration-dotted underline-offset-4 outline-none focus-visible:outline-2 xl:min-h-8 xl:min-w-0"
      onClick={() => onLogicChange(definition.logic === "and" ? "or" : "and")}
    >
      {definition.logic}
    </button>
  );

  return (
    <section
      aria-label={`Search ${moduleName} controls`}
      className="flex min-w-0 shrink-0 flex-col gap-2"
    >
      <div className="flex min-w-0 flex-wrap items-start gap-2 xl:flex-nowrap">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div data-search-row="" className="relative w-full shrink-0 md:w-60">
            <Search
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <Input
              id={searchId}
              aria-label={`Search ${moduleName}`}
              type="search"
              maxLength={240}
              className="pl-9"
              placeholder={`Search ${moduleName.toLowerCase()}`}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
            />
          </div>

          {quickField ? (
            <FilterChipPopover
              key="pinned-status"
              moduleId={moduleId}
              label={quickField.name}
              field={quickField}
              filter={pinnedFilter}
              filterIndex={pinnedIndex >= 0 ? pinnedIndex : null}
              definition={definition}
              logic={definition.logic}
              refreshKey={refreshKey}
              userNames={displayUserNames}
              userListComplete={userListComplete}
              open={openKey === pinnedKey}
              refused={
                pinnedIndex >= 0 && Boolean(refusedRowKeys?.has(pinnedKey))
              }
              disabled={filtersDisabled || pinnedLimitReached}
              disabledReason={
                pinnedLimitReached ? FILTER_LIMIT_REASON : undefined
              }
              disabledReasonId={
                pinnedLimitReached ? filterLimitReasonId : undefined
              }
              pinned
              onOpenChange={(nextOpen) =>
                setOpenKey(nextOpen ? pinnedKey : null)
              }
              onCloseDirect={() => setOpenKey(null)}
              onRememberUsers={rememberUsers}
              onChangeFilter={(next) => {
                if (next === null) {
                  if (pinnedIndex >= 0) onRemoveFilter(pinnedIndex);
                  return;
                }
                if (pinnedIndex >= 0) onUpdateFilter(pinnedIndex, next);
                else {
                  const nextKey = onAddFilter(next);
                  if (nextKey) setOpenKey(nextKey);
                }
              }}
              onRemove={() => {
                if (pinnedIndex >= 0) onRemoveFilter(pinnedIndex);
              }}
              returnFocusOnClose={returnFocus}
            />
          ) : null}

          {otherEntries.map(({ filter, index, key }, entryIndex) => {
            const field = activeFields.get(filter.fieldId);
            const label = field?.name ?? "Unavailable field";
            const isActive = isEntryActive(filter);
            const hasPriorActive =
              pinnedActive ||
              otherEntries
                .slice(0, entryIndex)
                .some((entry) => isEntryActive(entry.filter));
            const joiner =
              isActive && hasPriorActive ? renderJoiner(key) : null;
            return (
              <span key={key} className="contents">
                {joiner}
                <FilterChipPopover
                  moduleId={moduleId}
                  label={label}
                  field={field}
                  filter={filter}
                  filterIndex={index}
                  definition={definition}
                  logic={definition.logic}
                  refreshKey={refreshKey}
                  userNames={displayUserNames}
                  userListComplete={userListComplete}
                  open={openKey === key}
                  refused={Boolean(refusedRowKeys?.has(key))}
                  disabled={filtersDisabled}
                  pinned={false}
                  onOpenChange={(nextOpen) => setOpenKey(nextOpen ? key : null)}
                  onCloseDirect={() => setOpenKey(null)}
                  onRememberUsers={rememberUsers}
                  onChangeFilter={(next) => {
                    if (next === null) onRemoveFilter(index);
                    else onUpdateFilter(index, next);
                  }}
                  onRemove={() => onRemoveFilter(index)}
                  returnFocusOnClose={returnFocus}
                />
              </span>
            );
          })}

          <DeletedFilterChip
            value={definition.deleted}
            open={deletedMenuOpen}
            disabled={filtersDisabled}
            onOpenChange={setDeletedMenuOpen}
            onChange={onDeletedChange}
            returnFocusOnClose={returnFocus}
          />

          {addableFields.length > 0 || showDeletedInAdd ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={filtersDisabled}
                render={
                  <Button
                    ref={addTriggerRef}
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
                aria-label="Add filter"
                className="slim-ui min-w-52"
              >
                {addableFields.map((field) => (
                  <DropdownMenuItem
                    key={field.id}
                    onClick={() => {
                      const expectedType = openViewEffectiveFieldType(field);
                      const nextKey = onAddFilter({
                        fieldId: field.id,
                        expectedType,
                        operator: "eq",
                        value: "",
                      });
                      if (nextKey) setOpenKey(nextKey);
                    }}
                  >
                    {field.name}
                  </DropdownMenuItem>
                ))}
                {addableFields.length > 0 && showDeletedInAdd ? (
                  <DropdownMenuSeparator />
                ) : null}
                {showDeletedInAdd ? (
                  <DropdownMenuItem
                    onClick={() => {
                      onDeletedChange("include");
                      setDeletedMenuOpen(true);
                    }}
                  >
                    Show deleted records
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {hasAnyActiveFilter || query ? (
            <Button
              type="button"
              variant="ghost"
              disabled={filtersDisabled}
              className="text-muted-foreground shrink-0 px-2"
              onClick={() => {
                setOpenKey(null);
                setDeletedMenuOpen(false);
                onClearAll();
                window.requestAnimationFrame(() =>
                  document.getElementById(searchId)?.focus(),
                );
              }}
            >
              Clear all
            </Button>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full max-md:justify-between">
          <div className="flex min-w-0 items-center gap-2">
            <label
              htmlFor={sortId}
              className="text-muted-foreground text-sm whitespace-nowrap max-sm:sr-only"
            >
              Sort:
            </label>
            <NativeSelect
              id={sortId}
              aria-label="Sort"
              className="max-w-full [&_select]:field-sizing-content [&_select]:font-medium"
              value={sort}
              disabled={sortDisabled}
              onChange={(event) => {
                const option = sortOptions.find(
                  (item) => item.value === event.target.value,
                );
                if (option) onSortChange(option.value);
              }}
            >
              {sortOptions.map((option) => (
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
          {actions}
        </div>
      </div>
      {pinnedLimitReached ? (
        <p id={filterLimitReasonId} className="text-muted-foreground text-xs">
          {FILTER_LIMIT_REASON}
        </p>
      ) : null}
    </section>
  );
}

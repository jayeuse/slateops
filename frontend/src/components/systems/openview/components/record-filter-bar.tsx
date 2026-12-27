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
import { Check, ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldErrorText,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorReference } from "@/components/ui/error-reference";
import { apiErrorReference } from "@/lib/api-errors";
import { cn } from "@/lib/utils";
import {
  ChoiceFilterList,
  DateRangeFilterBody,
  FilterBar,
  FilterChip,
  SearchableFilterList,
  filterChipActiveClass,
  filterChipBaseClass,
  filterChipRemoveClass,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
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
  RELATIVE_DATE_LABELS,
  defaultFilterForField,
  filterInputValue,
  filterValueForType,
  formatFilterValueText,
  hasInvalidBoundFilter,
  hasInvalidRangeFilter,
  hasUnsafeIntegerFilter,
  isBasicFilterOperator,
  isFilterApplied,
  isFilterOperator,
  isFilterReady,
  isRangeValue,
  membershipFilterValues,
  operatorChoices,
  operatorLabel,
} from "../domain/server-view-draft";
import { MoreOptions } from "./builder-blocks";
import { useQuickFilterCounts } from "./quick-filter";

type SavedFilter = OpenViewQueryDefinition["filters"][number];

const UNSAFE_INTEGER_FILTER_ERROR =
  "Enter a whole number from -9007199254740991 to 9007199254740991.";
const INVALID_DATE_RANGE_ERROR = "From must be on or before To.";
const INVALID_DATE_ERROR = "Enter a full date.";
const INVALID_NUMBER_ERROR = "Enter a plain number, such as 1250.50.";
const INVALID_NUMBER_RANGE_ERROR = "At least must be no greater than At most.";
export const MAX_VIEW_FILTERS = 10;
const FILTER_LIMIT_REASON = "A view can hold 10 filters. Remove one first.";
const ME_VALUE = "me";
const ME_LABEL = "Me";

const RELATIVE_DATE_PRESETS: readonly {
  id: "today" | "this_week" | "this_month";
  label: string;
}[] = [
  { id: "today", label: RELATIVE_DATE_LABELS.today },
  { id: "this_week", label: RELATIVE_DATE_LABELS.this_week },
  { id: "this_month", label: RELATIVE_DATE_LABELS.this_month },
];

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

function userLabel(
  id: string,
  userNames: ReadonlyMap<string, string>,
  unknownUserLabel: string,
): string {
  if (id === ME_VALUE) return ME_LABEL;
  return userNames.get(id) ?? unknownUserLabel;
}

function filterSummary(
  filter: SavedFilter | null,
  field: OpenViewDataSourceField | undefined,
  userNames: ReadonlyMap<string, string>,
  userListComplete: boolean,
): { active: boolean; invalid: boolean; display: string; aria: string } {
  const unknownUserLabel = userListComplete ? "Unavailable person" : "Person";
  if (
    !filter ||
    (!isFilterReady(filter) &&
      !hasUnsafeIntegerFilter(filter) &&
      !hasInvalidRangeFilter(filter))
  ) {
    return { active: false, invalid: false, display: "Any", aria: "any" };
  }
  if (hasUnsafeIntegerFilter(filter)) {
    const text = isRangeValue(filter.value)
      ? formatFilterValueText(filter)
      : String(filter.value ?? "");
    return {
      active: true,
      invalid: true,
      display: text,
      aria: `${text}, invalid number`,
    };
  }
  if (hasInvalidRangeFilter(filter)) {
    const text = formatFilterValueText(filter);
    return {
      active: true,
      invalid: true,
      display: text,
      aria: `${text}, invalid range`,
    };
  }
  if (EMPTY_OPERATORS.has(filter.operator)) {
    const label = operatorLabel(filter.operator, filter.expectedType);
    return { active: true, invalid: false, display: label, aria: label };
  }
  if (filter.operator === "relative_date" || filter.operator === "between") {
    const text = formatFilterValueText(filter);
    return { active: true, invalid: false, display: text, aria: text };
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
    return {
      active: true,
      invalid: false,
      display: summary.display,
      aria: summary.aria,
    };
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
      values.map((item) => userLabel(item, userNames, unknownUserLabel)),
    );
    return {
      active: true,
      invalid: false,
      display: summary.display,
      aria: summary.aria,
    };
  }
  const op = operatorLabel(filter.operator, filter.expectedType);
  if (filter.expectedType === "boolean") {
    const word = filter.value === true ? "Yes" : "No";
    const text = filter.operator === "eq" ? word : `${op} ${word}`;
    return { active: true, invalid: false, display: text, aria: text };
  }
  if (filter.expectedType === "select") {
    const text = `${op} ${choiceLabel(field, filter.value)}`;
    return { active: true, invalid: false, display: text, aria: text };
  }
  if (filter.expectedType === "user") {
    const name =
      typeof filter.value === "string"
        ? userLabel(filter.value, userNames, unknownUserLabel)
        : unknownUserLabel;
    const text = `${op} ${name}`;
    return { active: true, invalid: false, display: text, aria: text };
  }
  const raw = Array.isArray(filter.value)
    ? filter.value.join(", ")
    : String(filter.value ?? "");
  const text = raw ? `${op} ${raw}` : op;
  return { active: true, invalid: false, display: text, aria: text };
}

function selectedMembershipIds(filter: SavedFilter | null): string[] {
  if (!filter) return [];
  if (filter.operator === "in") return membershipFilterValues(filter.value);
  return typeof filter.value === "string" && filter.value !== ""
    ? [filter.value]
    : [];
}

function rangeBoundText(
  value: SavedFilter["value"],
  bound: "min" | "max",
): string {
  if (!isRangeValue(value)) return "";
  const item = value[bound];
  return item === null || item === undefined ? "" : String(item);
}

/**
 * The first active choice, person, and date/datetime field by position, using
 * each field's effective type so calculated fields pin like stored ones (N15).
 */
export function pinnedFilterFields(
  fields: readonly OpenViewDataSourceField[],
  preferredSelectField?: OpenViewDataSourceField,
): OpenViewDataSourceField[] {
  const ordered = [...fields].sort((a, b) => a.position - b.position);
  const firstSelect =
    preferredSelectField ??
    ordered.find((field) => openViewEffectiveFieldType(field) === "select");
  const firstUser = ordered.find(
    (field) => openViewEffectiveFieldType(field) === "user",
  );
  const firstDate = ordered.find((field) => {
    const type = openViewEffectiveFieldType(field);
    return type === "date" || type === "datetime";
  });
  return [firstSelect, firstUser, firstDate].filter(
    (field): field is OpenViewDataSourceField => field !== undefined,
  );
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
    <ChoiceFilterList
      idPrefix={`openview-choice-${field.id}-${pinned ? "pinned" : (filterIndex ?? "new")}`}
      options={options.map((option) => ({
        id: option.id,
        label: option.label,
        count: showCounts ? countById.get(option.id) : undefined,
      }))}
      selectedIds={selectedIds}
      maxSelected={100}
      onToggle={toggleChoice}
      footer={
        unavailableIds.length > 0 ? (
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
        ) : null
      }
    />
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
        (id) =>
          id !== ME_VALUE && !eligiblePeople.some((person) => person.id === id),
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
        if (id === ME_VALUE || present.has(id)) continue;
        const knownName = userNames.get(id);
        if (knownName) rows.unshift({ id, label: knownName });
      }
    }
    return rows;
  }, [eligiblePeople, listComplete, selectedIds, userNames]);
  const isChecklist = filter.operator === "eq" || filter.operator === "in";
  const showMe =
    trimmedSearch === "" ||
    ME_LABEL.toLowerCase().includes(trimmedSearch.toLowerCase()) ||
    selectedSet.has(ME_VALUE);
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
  if (isChecklist) {
    return (
      <SearchableFilterList
        idPrefix={`openview-user-${field.id}-${filterIndex ?? "new"}`}
        searchLabel="Search people"
        searchValue={userSearch}
        onSearchChange={setUserSearch}
        searchDescription="Only people who can read these records can be chosen."
        pinnedOptions={showMe ? [{ id: ME_VALUE, label: ME_LABEL }] : []}
        options={shownPeople}
        selectedIds={selectedIds}
        maxSelected={100}
        loading={assignableUsers.isFetching}
        loadingText="Loading people…"
        errorText={
          assignableUsers.isError ? "People could not be loaded." : undefined
        }
        errorReference={
          assignableUsers.isError
            ? apiErrorReference(assignableUsers.error)
            : undefined
        }
        onRetry={() => void assignableUsers.refetch()}
        retryLabel="Try again: people"
        hasMore={Boolean(assignableUsers.data?.pagination.hasMore)}
        hasMoreText="Showing the first 100 people. Search to narrow the list."
        emptyText="No one matches this search."
        onToggle={togglePerson}
        footer={
          unavailableIds.length > 0 ? (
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
                  const kept = selectedIds.filter(
                    (id) =>
                      id === ME_VALUE ||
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
          ) : null
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Field>
        <FieldLabel htmlFor={`openview-user-search-${filterIndex ?? "new"}`}>
          Search people
        </FieldLabel>
        <Input
          id={`openview-user-search-${filterIndex ?? "new"}`}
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
      {assignableUsers.isSuccess && !assignableUsers.isFetching ? (
        assignableUsers.data.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No one matches this search.
          </p>
        ) : assignableUsers.data.pagination.hasMore ? (
          <p className="text-muted-foreground text-xs">
            Showing the first 100 people. Search to narrow the list.
          </p>
        ) : null
      ) : null}
      <Field>
        <FieldLabel htmlFor={`openview-filter-value-${filterIndex ?? "new"}`}>
          Value
        </FieldLabel>
        <NativeSelect
          id={`openview-filter-value-${filterIndex ?? "new"}`}
          className="w-full"
          value={singleValue}
          disabled={assignableUsers.isFetching || assignableUsers.isError}
          onChange={(event) => {
            const value = event.target.value;
            onChangeFilter({ ...filter, value });
          }}
        >
          <option value="">Choose a person</option>
          <option value={ME_VALUE}>{ME_LABEL}</option>
          {singleValue &&
          singleValue !== ME_VALUE &&
          unavailableIds.includes(singleValue) ? (
            <option value={singleValue} disabled>
              One selected person is unavailable.
            </option>
          ) : singleValue &&
            singleValue !== ME_VALUE &&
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
        </NativeSelect>
      </Field>
    </div>
  );
}

/** A decimal is kept as text, in the form the server takes: 0.5, not .5 or 00.5. */
function rangeBoundValue(type: SavedFilter["expectedType"], raw: string) {
  if (raw === "") return null;
  const text =
    type === "decimal"
      ? raw.replace(/^(-?)0*(?=\d)/, "$1").replace(/^-?(?=\.)/, "$&0")
      : raw;
  return filterValueForType(type, text);
}

function NumberRangeFilterBody({
  idPrefix,
  filter,
  valueErrorId,
  unsafeInteger,
  invalidRange,
  onChangeFilter,
}: {
  idPrefix: string;
  filter: SavedFilter;
  valueErrorId: string;
  unsafeInteger: boolean;
  invalidRange: boolean;
  onChangeFilter: (next: SavedFilter) => void;
}) {
  const minId = `${idPrefix}-min`;
  const maxId = `${idPrefix}-max`;
  const rangeErrorId = `${idPrefix}-range-error`;
  const minText = rangeBoundText(filter.value, "min");
  const maxText = rangeBoundText(filter.value, "max");
  const currentMin = isRangeValue(filter.value) ? filter.value.min : null;
  const currentMax = isRangeValue(filter.value) ? filter.value.max : null;
  const describedBy = unsafeInteger
    ? valueErrorId
    : invalidRange
      ? rangeErrorId
      : undefined;

  return (
    <div className="flex flex-col gap-2">
      <Field className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
        <FieldLabel htmlFor={minId} className="text-muted-foreground text-xs">
          At least
        </FieldLabel>
        <Input
          id={minId}
          type="number"
          aria-invalid={unsafeInteger || invalidRange || undefined}
          aria-describedby={describedBy}
          value={minText}
          onChange={(event) => {
            const nextMin = rangeBoundValue(
              filter.expectedType,
              event.target.value,
            );
            onChangeFilter({
              ...filter,
              operator: "between",
              value: { min: nextMin, max: currentMax },
            });
          }}
        />
      </Field>
      <Field className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
        <FieldLabel htmlFor={maxId} className="text-muted-foreground text-xs">
          At most
        </FieldLabel>
        <Input
          id={maxId}
          type="number"
          aria-invalid={unsafeInteger || invalidRange || undefined}
          aria-describedby={describedBy}
          value={maxText}
          onChange={(event) => {
            const nextMax = rangeBoundValue(
              filter.expectedType,
              event.target.value,
            );
            onChangeFilter({
              ...filter,
              operator: "between",
              value: { min: currentMin, max: nextMax },
            });
          }}
        />
      </Field>
      {unsafeInteger ? (
        <FieldErrorText id={valueErrorId}>
          {UNSAFE_INTEGER_FILTER_ERROR}
        </FieldErrorText>
      ) : invalidRange ? (
        <FieldErrorText id={rangeErrorId}>
          {hasInvalidBoundFilter(filter)
            ? INVALID_NUMBER_ERROR
            : INVALID_NUMBER_RANGE_ERROR}
        </FieldErrorText>
      ) : null}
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
  onLogicChange,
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
  onLogicChange: (logic: OpenViewQueryDefinition["logic"]) => void;
  onChangeFilter: (next: SavedFilter | null) => void;
  onRemove: () => void;
  returnFocusOnClose: () => void;
}) {
  const effectiveType = field
    ? openViewEffectiveFieldType(field)
    : (filter?.expectedType ?? "text");
  const currentFilter: SavedFilter =
    filter ?? defaultFilterForField(field?.id ?? "", effectiveType);
  const summary = filterSummary(filter, field, userNames, userListComplete);
  const unsafeInteger = filter ? hasUnsafeIntegerFilter(filter) : false;
  const invalidRange = filter ? hasInvalidRangeFilter(filter) : false;
  const operators = operatorChoices(effectiveType, currentFilter.operator);
  const needsValue = !EMPTY_OPERATORS.has(currentFilter.operator);
  const conditionId = `openview-filter-operator-${filterIndex ?? field?.id ?? "pinned"}`;
  const matchId = `openview-filter-match-${filterIndex ?? field?.id ?? "pinned"}`;
  const valueId = `openview-filter-value-${filterIndex ?? field?.id ?? "pinned"}`;
  const valueErrorId = `openview-filter-value-error-${filterIndex ?? "pinned"}`;
  const valueText = filterInputValue(currentFilter);
  const isChoiceChecklist =
    effectiveType === "select" &&
    (currentFilter.operator === "eq" || currentFilter.operator === "in");
  const isUserField = effectiveType === "user" && needsValue;
  const isDateBasic =
    (effectiveType === "date" || effectiveType === "datetime") &&
    (currentFilter.operator === "relative_date" ||
      currentFilter.operator === "between");
  const isNumberRange =
    (effectiveType === "number" ||
      effectiveType === "decimal" ||
      effectiveType === "int") &&
    currentFilter.operator === "between";
  const isBooleanRows = effectiveType === "boolean" && needsValue;
  const selectChoices = field ? selectOptions(field) : [];
  const selectChoiceSelected = selectChoices.some(
    (option) => option.id === valueText,
  );
  const autoOpenMore = Boolean(
    filter && !isBasicFilterOperator(filter.operator, effectiveType),
  );
  const forceOpenMore = Boolean(filter && refused && !isFilterApplied(filter));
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
    if (!nextOpen && !filter) returnFocusOnClose();
    if (!nextOpen && filter) {
      if (
        !isFilterReady(filter) &&
        !hasUnsafeIntegerFilter(filter) &&
        !hasInvalidRangeFilter(filter)
      ) {
        onRemove();
        returnFocusOnClose();
      }
    }
  };
  return (
    <FilterChip
      label={label}
      summary={summary.display}
      ariaSummary={summary.aria}
      active={summary.active}
      error={summary.invalid}
      open={open}
      onOpenChange={handleOpenChange}
      onRemove={removeAndReturnFocus}
      disabled={disabled}
      disabledReason={disabledReason}
      disabledReasonId={disabledReasonId}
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
      ) : isDateBasic ? (
        <DateRangeFilterBody
          idPrefix={`openview-date-${field.id}-${filterIndex ?? "pinned"}`}
          presets={RELATIVE_DATE_PRESETS.map((preset) => ({
            id: preset.id,
            label: preset.label,
            active:
              currentFilter.operator === "relative_date" &&
              currentFilter.value === preset.id,
            onSelect: () =>
              onChangeFilter({
                fieldId: field.id,
                expectedType: effectiveType,
                operator: "relative_date",
                value: preset.id,
              }),
          }))}
          from={
            currentFilter.operator === "between"
              ? rangeBoundText(currentFilter.value, "min")
              : ""
          }
          to={
            currentFilter.operator === "between"
              ? rangeBoundText(currentFilter.value, "max")
              : ""
          }
          onChange={({ from, to }) =>
            onChangeFilter({
              fieldId: field.id,
              expectedType: effectiveType,
              operator: "between",
              value: { min: from || null, max: to || null },
            })
          }
          error={
            !invalidRange
              ? undefined
              : hasInvalidBoundFilter(currentFilter)
                ? INVALID_DATE_ERROR
                : INVALID_DATE_RANGE_ERROR
          }
        />
      ) : isNumberRange ? (
        <NumberRangeFilterBody
          idPrefix={`openview-range-${field.id}-${filterIndex ?? "pinned"}`}
          filter={currentFilter}
          valueErrorId={valueErrorId}
          unsafeInteger={unsafeInteger}
          invalidRange={invalidRange}
          onChangeFilter={onChangeFilter}
        />
      ) : isBooleanRows ? (
        <ChoiceFilterList
          idPrefix={`openview-bool-${field.id}-${filterIndex ?? "pinned"}`}
          mode="single"
          ariaLabel={label}
          options={[
            { id: "true", label: "Yes" },
            { id: "false", label: "No" },
          ]}
          selectedIds={
            typeof currentFilter.value === "boolean"
              ? [String(currentFilter.value)]
              : []
          }
          onSelect={(selected) =>
            onChangeFilter({ ...currentFilter, value: selected === "true" })
          }
        />
      ) : needsValue ? (
        <Field>
          <FieldLabel htmlFor={valueId}>
            {currentFilter.operator === "contains" &&
            ["text", "long_text", "email", "url"].includes(effectiveType)
              ? "Contains"
              : "Value"}
          </FieldLabel>
          {currentFilter.expectedType === "select" ? (
            <NativeSelect
              id={valueId}
              className="w-full"
              value={valueText}
              onChange={(event) => {
                const value = event.target.value;
                onChangeFilter({ ...currentFilter, value });
              }}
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
            </NativeSelect>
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
        <div
          className={cn(
            (isChoiceChecklist ||
              isUserField ||
              isDateBasic ||
              isNumberRange ||
              isBooleanRows ||
              needsValue) &&
              "border-border border-t pt-1",
          )}
        >
          <MoreOptions defaultOpen={autoOpenMore} forceOpen={forceOpenMore}>
            <Field>
              <FieldLabel
                htmlFor={conditionId}
                className="text-muted-foreground text-xs"
              >
                Condition
              </FieldLabel>
              <NativeSelect
                id={conditionId}
                className="w-full"
                value={currentFilter.operator}
                onChange={(event) => {
                  const operator = event.target.value;
                  if (!isFilterOperator(operator, effectiveType)) return;
                  const nextValue = EMPTY_OPERATORS.has(operator)
                    ? null
                    : operator === "in"
                      ? []
                      : operator === "between"
                        ? { min: null, max: null }
                        : operator === "relative_date"
                          ? ""
                          : currentFilter.operator === "in" ||
                              currentFilter.operator === "between" ||
                              currentFilter.operator === "relative_date"
                            ? ""
                            : (currentFilter.value ?? "");
                  onChangeFilter({
                    ...currentFilter,
                    fieldId: field.id,
                    expectedType: effectiveType,
                    operator,
                    value: nextValue,
                  });
                }}
              >
                {operators.map((operator) => (
                  <option key={operator} value={operator}>
                    {operatorLabel(operator, effectiveType)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel
                htmlFor={matchId}
                className="text-muted-foreground text-xs"
              >
                Match
              </FieldLabel>
              <NativeSelect
                id={matchId}
                className="w-full"
                value={logic}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "and" || value === "or") onLogicChange(value);
                }}
              >
                <option value="and">All filters (and)</option>
                <option value="or">Any filter (or)</option>
              </NativeSelect>
              <FieldDescription className="text-xs">
                Applies to all filters in this list.
              </FieldDescription>
            </Field>
          </MoreOptions>
        </div>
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
          <Button type="button" variant="ghost" onClick={removeAndReturnFocus}>
            Remove filter
          </Button>
        </div>
      ) : null}
    </FilterChip>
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
              className={cn(filterChipBaseClass, filterChipActiveClass)}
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
        className={filterChipRemoveClass}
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
 * The OpenView module page's filter row built on the shared `FilterBar`
 * (N15, N20): search, up to three pinned chips (choice, person, date), active
 * overflow chips (joined by `or` only when `logic === "or"`), an independent
 * Deleted records chip, `+ Filter`, Clear all, and Sort with view actions.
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
  const filterLimitReasonId = useId();
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const wide = useFilterBarWideScreen();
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
    (filter) => filter.expectedType === "user" && filter.value !== ME_VALUE,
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

  const isEntryActive = (filter: SavedFilter | null) =>
    Boolean(
      filter &&
      (isFilterApplied(filter) ||
        hasUnsafeIntegerFilter(filter) ||
        hasInvalidRangeFilter(filter)),
    );

  // First filter on each pinned field owns that pinned slot; extra filters on
  // the same field render as their own chips so saved views with 10 filters
  // display every one (N6-5, N15).
  const pinnedList = useMemo(
    () => pinnedFilterFields(fields, quickField),
    [fields, quickField],
  );
  const usedPinnedIndices = new Set<number>();
  const pinnedSlots = pinnedList.map((field) => {
    const pinnedIndex = definition.filters.findIndex(
      (filter) => filter.fieldId === field.id,
    );
    if (pinnedIndex >= 0) usedPinnedIndices.add(pinnedIndex);
    const filter = pinnedIndex >= 0 ? definition.filters[pinnedIndex] : null;
    const slotKey = `pinned-${field.id}`;
    const openKeyForSlot =
      pinnedIndex >= 0 && filter ? rowKeyFor(filter, pinnedIndex) : slotKey;
    return {
      field,
      slotKey,
      pinnedIndex,
      filter,
      openKey: openKeyForSlot,
      active: isEntryActive(filter),
    };
  });

  const otherEntries = definition.filters
    .map((filter, index) => ({
      filter,
      index,
      key: rowKeyFor(filter, index),
    }))
    .filter(({ index }) => !usedPinnedIndices.has(index));

  useEffect(() => {
    if (!focusRefusedRow) return;
    const refusedIndex = definition.filters.findIndex(
      (filter, index) =>
        !isFilterApplied(filter) &&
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
    addButtonRef.current?.click();
    onOpenRequestHandled?.();
  }, [onOpenRequestHandled, openRequest]);

  // One filter has its own remove button; a second thing to clear earns
  // "Clear all", so the first choice never pushes the row onto a new line.
  const clearableCount =
    pinnedSlots.filter((slot) => slot.active).length +
    otherEntries.filter(({ filter }) => isEntryActive(filter)).length +
    (definition.deleted !== "exclude" ? 1 : 0) +
    (query ? 1 : 0);

  const returnFocus = () => {
    window.requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement === null
      ) {
        (addButtonRef.current ?? document.getElementById(searchId))?.focus();
      }
    });
  };

  const firstInactivePinnedKey =
    pinnedSlots.find((slot) => !slot.active)?.slotKey ?? null;
  const visiblePinnedSlots = wide
    ? pinnedSlots
    : pinnedSlots.filter(
        (slot) =>
          slot.active ||
          slot.slotKey === firstInactivePinnedKey ||
          openKey === slot.openKey,
      );
  const phoneOverflowPinnedSlots = wide
    ? []
    : pinnedSlots.filter(
        (slot) =>
          !slot.active &&
          slot.slotKey !== firstInactivePinnedKey &&
          openKey !== slot.openKey,
      );

  const pinnedLimitReached =
    pinnedSlots.some((slot) => slot.pinnedIndex === -1) &&
    definition.filters.length >= MAX_VIEW_FILTERS;
  const emptyPinnedFieldIds = new Set(
    pinnedSlots
      .filter((slot) => slot.pinnedIndex === -1)
      .map((slot) => slot.field.id),
  );
  const addableFields =
    definition.filters.length >= MAX_VIEW_FILTERS
      ? []
      : fields.filter((field) => !emptyPinnedFieldIds.has(field.id));
  const showDeletedInAdd = definition.deleted === "exclude";

  const addItems: FilterBarAddItem[] = [
    ...(definition.filters.length < MAX_VIEW_FILTERS
      ? phoneOverflowPinnedSlots.map((slot) => ({
          key: `pinned-overflow-${slot.field.id}`,
          label: slot.field.name,
          onSelect: () => setOpenKey(slot.openKey),
        }))
      : []),
    ...addableFields.map((field) => ({
      key: field.id,
      label: field.name,
      onSelect: () => {
        const expectedType = openViewEffectiveFieldType(field);
        const nextKey = onAddFilter(
          defaultFilterForField(field.id, expectedType),
        );
        if (nextKey) setOpenKey(nextKey);
      },
    })),
    ...(showDeletedInAdd
      ? [
          {
            key: "show-deleted-records",
            label: "Show deleted records",
            separatorBefore:
              addableFields.length > 0 ||
              (definition.filters.length < MAX_VIEW_FILTERS &&
                phoneOverflowPinnedSlots.length > 0),
            onSelect: () => {
              onDeletedChange("include");
              setDeletedMenuOpen(true);
            },
          },
        ]
      : []),
  ];

  const renderOrJoiner = (beforeKey: string) =>
    definition.logic === "or" ? (
      <button
        key={`join-${beforeKey}`}
        type="button"
        disabled={filtersDisabled}
        aria-label="Filters are joined by or. Change to and"
        title="A record can match any filter. Click to match every."
        className="text-foreground hover:text-action-text decoration-muted-foreground focus-visible:outline-ring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-sm px-1 text-sm font-medium underline decoration-dotted underline-offset-4 outline-none focus-visible:outline-2 xl:min-h-8 xl:min-w-0"
        onClick={() => onLogicChange("and")}
      >
        or
      </button>
    ) : null;

  const hasActivePinned = visiblePinnedSlots.some((slot) => slot.active);

  return (
    <FilterBar
      label={`Search ${moduleName} controls`}
      search={{
        id: searchId,
        label: `Search ${moduleName}`,
        placeholder: `Search ${moduleName.toLowerCase()}`,
        maxLength: 240,
        value: query,
        onChange: onQueryChange,
      }}
      addFilter={{
        items: addItems,
        ariaLabel: "Add filter",
        disabled: filtersDisabled,
      }}
      addButtonRef={addButtonRef}
      onClearAll={
        clearableCount > 1
          ? () => {
              setOpenKey(null);
              setDeletedMenuOpen(false);
              onClearAll();
              window.requestAnimationFrame(() =>
                document.getElementById(searchId)?.focus(),
              );
            }
          : null
      }
      clearAllDisabled={filtersDisabled}
      sort={{
        value: sort,
        label: "Sort",
        options: sortOptions,
        onChange: onSortChange,
        disabled: sortDisabled,
      }}
      actions={actions}
      afterRow={
        pinnedLimitReached ? (
          <p id={filterLimitReasonId} className="text-muted-foreground text-xs">
            {FILTER_LIMIT_REASON}
          </p>
        ) : null
      }
    >
      {visiblePinnedSlots.map((slot, slotIndex) => {
        const hasPriorActive = visiblePinnedSlots
          .slice(0, slotIndex)
          .some((prior) => prior.active);
        const joiner =
          slot.active && hasPriorActive ? renderOrJoiner(slot.openKey) : null;
        const limitDisabled =
          slot.pinnedIndex === -1 &&
          definition.filters.length >= MAX_VIEW_FILTERS;
        return (
          <span key={slot.slotKey} className="contents">
            {joiner}
            <FilterChipPopover
              moduleId={moduleId}
              label={slot.field.name}
              field={slot.field}
              filter={slot.filter}
              filterIndex={slot.pinnedIndex >= 0 ? slot.pinnedIndex : null}
              definition={definition}
              logic={definition.logic}
              refreshKey={refreshKey}
              userNames={displayUserNames}
              userListComplete={userListComplete}
              open={openKey === slot.openKey}
              refused={
                slot.pinnedIndex >= 0 &&
                Boolean(refusedRowKeys?.has(slot.openKey))
              }
              disabled={filtersDisabled || limitDisabled}
              disabledReason={limitDisabled ? FILTER_LIMIT_REASON : undefined}
              disabledReasonId={limitDisabled ? filterLimitReasonId : undefined}
              pinned
              onOpenChange={(nextOpen) =>
                setOpenKey(nextOpen ? slot.openKey : null)
              }
              onCloseDirect={() => setOpenKey(null)}
              onRememberUsers={rememberUsers}
              onLogicChange={onLogicChange}
              onChangeFilter={(next) => {
                if (next === null) {
                  if (slot.pinnedIndex >= 0) onRemoveFilter(slot.pinnedIndex);
                  return;
                }
                if (slot.pinnedIndex >= 0)
                  onUpdateFilter(slot.pinnedIndex, next);
                else {
                  const nextKey = onAddFilter(next);
                  if (nextKey) setOpenKey(nextKey);
                }
              }}
              onRemove={() => {
                if (slot.pinnedIndex >= 0) onRemoveFilter(slot.pinnedIndex);
              }}
              returnFocusOnClose={returnFocus}
            />
          </span>
        );
      })}

      {otherEntries.map(({ filter, index, key }, entryIndex) => {
        const field = activeFields.get(filter.fieldId);
        const label = field?.name ?? "Unavailable field";
        const isActive = isEntryActive(filter);
        const hasPriorActive =
          hasActivePinned ||
          otherEntries
            .slice(0, entryIndex)
            .some((entry) => isEntryActive(entry.filter));
        const joiner = isActive && hasPriorActive ? renderOrJoiner(key) : null;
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
              onLogicChange={onLogicChange}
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
    </FilterBar>
  );
}

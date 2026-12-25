"use client";

import { useId, useReducer, useState } from "react";

import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import {
  referenceField,
  type ReferenceFieldState,
} from "@/lib/reference-search";

import {
  ChoiceFilterList,
  DateRangeFilterBody,
  FilterBar,
  FilterChip,
  SearchableFilterList,
  useFilterBarWideScreen,
  type ChoiceFilterOption,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import { filterRowClassName } from "../../shared/components/list-toolbar";
import { auditKindLabel } from "../domain/audit-rules";
import type {
  ActivityFilters,
  ActivityKind,
  ActivityOrder,
} from "./audit-data";

const sortOptions: readonly { value: ActivityOrder; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

const kindOptions: readonly { id: ActivityKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "update", label: "Changes" },
  { id: "create", label: "Created" },
  { id: "delete", label: "Deleted" },
];

export type AuditPersonOption = { id: string; label: string };

type ChangeFilter = <Key extends keyof ActivityFilters>(
  key: Key,
  value: ActivityFilters[Key],
) => void;

type AuditFilterKey = "kind" | "person" | "area" | "date" | "reference";

const filterLabels: Record<AuditFilterKey, string> = {
  kind: "Event type",
  person: "Person",
  area: "Area",
  date: "Date",
  reference: "Error code",
};

/**
 * The Activity filter row (MD6, N20): search, optional manager department
 * picker, the Event type, Person and Area chips, Date and Error code under
 * `+ Filter`, Clear all (from two clearable items, keeping Sort), and Sort.
 * Event type shows no counts because the audit API returns one total per read.
 */
export function AuditToolbar({
  filters,
  onChange,
  onClearFilters,
  disabled,
  region,
  dateRangeError,
  people,
  areas,
  departments,
}: {
  filters: ActivityFilters;
  onChange: ChangeFilter;
  onClearFilters: () => void;
  disabled: boolean;
  region: WorkspaceRegion | undefined;
  dateRangeError: string;
  people: {
    options: readonly AuditPersonOption[];
    selectedLabel: string;
    search: string;
    onSearchChange: (search: string) => void;
    loading: boolean;
    error?: string;
    /** The failed people read's request ID, shown after `error` (S1-C4). */
    reference?: string;
    onRetry: () => void;
    onChoose: (person: AuditPersonOption | null) => void;
  };
  areas: {
    entityTypes: readonly string[];
    loading: boolean;
    error?: string;
    reference?: string;
    onRetry: () => void;
  };
  /** A manager's departments: one reads as text, two or more as a picker. */
  departments: {
    options: readonly { id: string; label: string }[];
    value: string;
    onChange: (departmentId: string) => void;
  } | null;
}) {
  const id = useId();
  const wide = useFilterBarWideScreen();
  const [openFilter, setOpenFilter] = useState<AuditFilterKey | null>(null);
  const [areaSearch, setAreaSearch] = useState("");
  const [referenceState, dispatchReference] = useReducer(referenceField, {
    draft: filters.reference,
    applied: filters.reference,
    error: "",
  } satisfies ReferenceFieldState);
  const [seenReference, setSeenReference] = useState(filters.reference);
  if (filters.reference !== seenReference) {
    setSeenReference(filters.reference);
    if (filters.reference !== referenceState.applied)
      dispatchReference({ type: "reset", applied: filters.reference });
  }
  const commitReference = () => {
    const next = referenceField(referenceState, { type: "commit" });
    dispatchReference({ type: "commit" });
    setSeenReference(next.applied);
    if (next.applied !== filters.reference) onChange("reference", next.applied);
    return next;
  };
  const resetReference = (applied: string) => {
    dispatchReference({ type: "reset", applied });
    setSeenReference(applied);
  };
  const dayText = (day: string) =>
    region ? formatWorkspaceDate(day, region) : day;
  const dateActive = Boolean(filters.from || filters.to);
  const dateSummary =
    filters.from && filters.to
      ? `${dayText(filters.from)} – ${dayText(filters.to)}`
      : filters.from
        ? `From ${dayText(filters.from)}`
        : filters.to
          ? `To ${dayText(filters.to)}`
          : "Any";
  const isActive = (key: AuditFilterKey) => {
    switch (key) {
      case "kind":
        return filters.kind !== "all";
      case "person":
        return Boolean(filters.user);
      case "area":
        return Boolean(filters.entity);
      case "date":
        return dateActive;
      case "reference":
        return Boolean(filters.reference) || Boolean(referenceState.error);
    }
  };
  const summaryFor = (key: AuditFilterKey) => {
    switch (key) {
      case "kind":
        return (
          kindOptions.find((option) => option.id === filters.kind)?.label ??
          "All"
        );
      case "person":
        return filters.user ? people.selectedLabel : "Any";
      case "area":
        return filters.entity ? auditKindLabel(filters.entity) : "Any";
      case "date":
        return dateSummary;
      case "reference":
        return referenceState.error
          ? referenceState.draft.trim() || "Any"
          : filters.reference || "Any";
    }
  };
  const removeFilter = (key: AuditFilterKey) => {
    setOpenFilter(null);
    switch (key) {
      case "kind":
        onChange("kind", "all");
        return;
      case "person":
        people.onSearchChange("");
        people.onChoose(null);
        onChange("user", "");
        return;
      case "area":
        setAreaSearch("");
        onChange("entity", "");
        return;
      case "date":
        onChange("from", "");
        onChange("to", "");
        return;
      case "reference":
        resetReference("");
        onChange("reference", "");
        return;
    }
  };
  const pinnedKeys: readonly AuditFilterKey[] = ["kind", "person", "area"];
  const extraKeys: readonly AuditFilterKey[] = ["date", "reference"];
  const firstInactivePinned = pinnedKeys.find((key) => !isActive(key)) ?? null;
  const visiblePinnedKeys = wide
    ? pinnedKeys
    : pinnedKeys.filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowPinnedKeys = wide
    ? []
    : pinnedKeys.filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
  const visibleExtraKeys = extraKeys.filter(
    (key) => isActive(key) || openFilter === key,
  );
  const addItems: FilterBarAddItem[] = [
    ...overflowPinnedKeys.map((key) => ({
      key: `overflow-${key}`,
      label: filterLabels[key],
      onSelect: () => {
        if (key === "area") setAreaSearch("");
        setOpenFilter(key);
      },
    })),
    ...extraKeys
      .filter((key) => !isActive(key))
      .map((key) => ({
        key,
        label: filterLabels[key],
        onSelect: () => setOpenFilter(key),
      })),
  ];
  const clearableCount =
    (filters.kind !== "all" ? 1 : 0) +
    (filters.user ? 1 : 0) +
    (filters.entity ? 1 : 0) +
    (dateActive ? 1 : 0) +
    (isActive("reference") ? 1 : 0) +
    (filters.query.trim() ? 1 : 0);
  const areaNeedle = areaSearch.trim().toLowerCase();
  const areaChoices: ChoiceFilterOption[] = [
    ...areas.entityTypes
      .map((entityType) => ({
        id: entityType,
        label: auditKindLabel(entityType),
        disabled,
      }))
      .filter(
        (option) =>
          !areaNeedle || option.label.toLowerCase().includes(areaNeedle),
      ),
    ...(filters.entity &&
    !areaNeedle &&
    !areas.entityTypes.includes(filters.entity)
      ? [
          {
            id: filters.entity,
            label: auditKindLabel(filters.entity),
            disabled,
          },
        ]
      : []),
  ];
  const personChoices: ChoiceFilterOption[] = people.options.map((person) => ({
    id: person.id,
    label: person.label,
    disabled,
  }));
  const departmentControl =
    departments?.options.length === 1 ? (
      // One managed department: say which one Audit reads (Phase 8).
      <span className="inline-flex min-h-11 items-center text-sm whitespace-pre xl:min-h-8">
        <span className="text-muted-foreground">Department: </span>
        <span className="font-medium">{departments.options[0]!.label}</span>
      </span>
    ) : departments ? (
      <Field className="flex-row items-center gap-2">
        <FieldLabel
          htmlFor={`${id}-department`}
          className="text-muted-foreground font-normal whitespace-nowrap"
        >
          Department:
        </FieldLabel>
        <NativeSelect
          id={`${id}-department`}
          aria-label="Department"
          className="[&_select]:field-sizing-content [&_select]:font-medium"
          value={departments.value}
          disabled={disabled}
          onChange={(event) => departments.onChange(event.target.value)}
        >
          {departments.options.map((option) => (
            <NativeSelectOption key={option.id} value={option.id}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
    ) : null;

  const renderBody = (key: AuditFilterKey) => {
    switch (key) {
      case "kind":
        return (
          <ChoiceFilterList
            idPrefix="audit-kind"
            mode="single"
            availableHeight
            ariaLabel="Event type"
            selectedIds={[filters.kind]}
            options={kindOptions.map((option) => ({
              id: option.id,
              label: option.label,
              disabled,
            }))}
            onSelect={(optionId) => {
              if (disabled) return;
              const next = kindOptions.find((option) => option.id === optionId);
              if (next) onChange("kind", next.id);
            }}
          />
        );
      case "person":
        return (
          <SearchableFilterList
            idPrefix="audit-person"
            searchLabel="Search person"
            searchValue={people.search}
            onSearchChange={(value) => {
              if (!disabled) people.onSearchChange(value);
            }}
            searchPlaceholder="Search people"
            pinnedOptions={[{ id: "", label: "Anyone", disabled }]}
            options={personChoices}
            selectedIds={[filters.user]}
            mode="single"
            loading={people.loading}
            loadingText="Loading people…"
            errorText={people.error}
            errorReference={people.reference}
            onRetry={people.onRetry}
            retryLabel="Try again"
            emptyText="No one matches."
            onSelect={(optionId) => {
              if (disabled) return;
              people.onChoose(
                people.options.find((person) => person.id === optionId) ?? null,
              );
              onChange("user", optionId);
            }}
          />
        );
      case "area":
        return (
          <SearchableFilterList
            idPrefix="audit-area"
            searchLabel="Search area"
            searchValue={areaSearch}
            onSearchChange={(value) => {
              if (!disabled) setAreaSearch(value);
            }}
            searchPlaceholder="Search areas"
            pinnedOptions={[{ id: "", label: "Any area", disabled }]}
            options={areaChoices}
            selectedIds={[filters.entity]}
            mode="single"
            loading={areas.loading}
            loadingText="Loading areas…"
            errorText={areas.error}
            errorReference={areas.reference}
            onRetry={areas.onRetry}
            retryLabel="Try again"
            emptyText="No area matches."
            onSelect={(optionId) => {
              if (disabled) return;
              onChange("entity", optionId);
            }}
          />
        );
      case "date":
        return (
          <DateRangeFilterBody
            idPrefix={`${id}-date`}
            fromLabel="From"
            toLabel="To"
            from={filters.from}
            to={filters.to}
            onChange={({ from, to }) => {
              onChange("from", from);
              onChange("to", to);
            }}
            error={dateRangeError || undefined}
            disabled={disabled || !region}
          />
        );
      case "reference":
        return (
          <Field className={filterRowClassName}>
            <FieldLabel
              htmlFor={`${id}-reference`}
              className="md:text-muted-foreground"
            >
              Error code
            </FieldLabel>
            <div className="min-w-0">
              <Input
                id={`${id}-reference`}
                value={referenceState.draft}
                placeholder="4f9c2e1a"
                maxLength={36}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                disabled={disabled}
                aria-invalid={Boolean(referenceState.error) || undefined}
                aria-describedby={
                  referenceState.error ? `${id}-reference-error` : undefined
                }
                onChange={(event) =>
                  dispatchReference({
                    type: "type",
                    value: event.target.value,
                  })
                }
                onBlur={commitReference}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  commitReference();
                }}
              />
              {referenceState.error ? (
                <FieldError id={`${id}-reference-error`}>
                  {referenceState.error}
                </FieldError>
              ) : null}
            </div>
          </Field>
        );
    }
  };
  const renderChip = (key: AuditFilterKey) => {
    const active = isActive(key);
    const error =
      key === "date"
        ? Boolean(dateRangeError)
        : key === "reference"
          ? Boolean(referenceState.error)
          : false;
    return (
      <FilterChip
        key={key}
        label={filterLabels[key]}
        summary={summaryFor(key)}
        active={active}
        error={error}
        open={openFilter === key}
        disabled={disabled}
        onOpenChange={(open, details) => {
          if (key === "reference") {
            if (open) {
              setOpenFilter("reference");
              return;
            }
            if (details?.reason === "escape-key") {
              const next = referenceField(referenceState, { type: "commit" });
              if (next.error) {
                resetReference(filters.reference);
                setOpenFilter(null);
                return;
              }
            }
            const next = commitReference();
            if (next.error) return;
            setOpenFilter(null);
            return;
          }
          setOpenFilter(open ? key : null);
          if (!open) {
            if (key === "person") people.onSearchChange("");
            if (key === "area") setAreaSearch("");
          }
        }}
        onRemove={active ? () => removeFilter(key) : undefined}
      >
        {renderBody(key)}
      </FilterChip>
    );
  };

  return (
    <FilterBar
      label="Search activity controls"
      search={{
        id: `${id}-search`,
        label: "Search activity",
        placeholder: "Search people, records, or changes",
        maxLength: 100,
        value: filters.query,
        onChange: (query) => onChange("query", query),
      }}
      leading={departmentControl}
      addFilter={
        addItems.length > 0
          ? { items: addItems, ariaLabel: "Add filter", disabled }
          : null
      }
      onClearAll={
        clearableCount > 1
          ? () => {
              setOpenFilter(null);
              setAreaSearch("");
              people.onSearchChange("");
              resetReference("");
              onClearFilters();
            }
          : null
      }
      clearAllDisabled={disabled}
      sort={{
        value: filters.order,
        label: "Sort",
        ariaLabel: "Sort activity",
        options: sortOptions,
        onChange: (order) => onChange("order", order),
      }}
    >
      {visiblePinnedKeys.map(renderChip)}
      {visibleExtraKeys.map(renderChip)}
    </FilterBar>
  );
}

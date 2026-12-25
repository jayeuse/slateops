"use client";

import { useId, useReducer, useState } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import {
  referenceField,
  type ReferenceFieldState,
} from "@/lib/reference-search";

import type { AccessSecurityEventOutcome } from "../adapters/security-events-api";
import { eventLabels } from "../helpers/security-event-sentences";
import type { usePeopleSearch } from "../hooks/use-people-search";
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
import { outcomes } from "./security-event-facts";

export const securityEventSorts = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "event", label: "Event name" },
  { value: "outcome", label: "Outcome" },
] as const;
export type SecurityEventSort = (typeof securityEventSorts)[number]["value"];

export type SecurityEventFilters = {
  search: string;
  type: string;
  exactType: string;
  outcome: AccessSecurityEventOutcome | "";
  person: string;
  from: string;
  through: string;
  /** The checked, valid reference (D7-C1, D13 item 3), or "". */
  reference: string;
  sort: SecurityEventSort;
};

export const initialSecurityEventFilters: SecurityEventFilters = {
  search: "",
  type: "",
  exactType: "",
  outcome: "",
  person: "",
  from: "",
  through: "",
  reference: "",
  sort: "newest",
};

const outcomeOptions: readonly {
  id: AccessSecurityEventOutcome | "all";
  label: string;
}[] = [
  { id: "all", label: "All" },
  ...(
    Object.entries(outcomes) as [
      AccessSecurityEventOutcome,
      (typeof outcomes)[AccessSecurityEventOutcome],
    ][]
  ).map(([value, item]) => ({ id: value, label: item.label })),
];

const typeOptions = [
  { value: "", label: "All event types" },
  ...Object.entries(eventLabels).map(([value, label]) => ({ value, label })),
  { value: "other", label: "Other event type" },
];

type SecurityEventFilterKey =
  "outcome" | "type" | "person" | "date" | "reference";

type People = ReturnType<typeof usePeopleSearch>;

const filterLabels: Record<SecurityEventFilterKey, string> = {
  outcome: "Outcome",
  type: "Event type",
  person: "Person",
  date: "Date",
  reference: "Error code",
};

/**
 * The Security events filter row in the shared FilterBar grammar: search,
 * the Outcome, Event type and Person chips, Date and Error code under the
 * add button, Clear all, Sort, and a quiet Refresh. Basic choices open up
 * front; this page has no Condition, Match or More options.
 */
export function SecurityEventsToolbar({
  filters,
  onChange,
  region,
  pending,
  denied,
  refreshDisabled,
  onRefresh,
  people,
  personOptions,
  selectedPersonOption,
  onPersonOpen,
  errors,
  resetKey,
}: {
  filters: SecurityEventFilters;
  onChange: (patch: Partial<SecurityEventFilters>) => void;
  region: WorkspaceRegion | undefined;
  pending: boolean;
  denied: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  people: People;
  personOptions: readonly { value: string; label: string }[];
  selectedPersonOption: { value: string; label: string } | undefined;
  onPersonOpen: () => void;
  errors: { type: string; day: string };
  resetKey: number;
}) {
  const id = useId();
  const searchId = `${id}-search`;
  const wide = useFilterBarWideScreen();
  const [openFilter, setOpenFilter] = useState<SecurityEventFilterKey | null>(
    null,
  );
  const [typeSearch, setTypeSearch] = useState("");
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
  const [seenResetKey, setSeenResetKey] = useState(resetKey);
  if (resetKey !== seenResetKey) {
    setSeenResetKey(resetKey);
    if (openFilter !== null) setOpenFilter(null);
    if (typeSearch !== "") setTypeSearch("");
    if (
      referenceState.draft !== "" ||
      referenceState.applied !== "" ||
      referenceState.error !== ""
    ) {
      dispatchReference({ type: "reset", applied: "" });
      setSeenReference("");
    }
  }
  const commitReference = () => {
    const next = referenceField(referenceState, { type: "commit" });
    dispatchReference({ type: "commit" });
    setSeenReference(next.applied);
    if (next.applied !== filters.reference)
      onChange({ reference: next.applied });
    return next;
  };
  const resetReference = () => {
    dispatchReference({ type: "reset", applied: "" });
    setSeenReference("");
  };
  const dayText = (day: string) =>
    region ? formatWorkspaceDate(day, region) : day;
  const dateActive = Boolean(filters.from || filters.through);
  const dateSummary =
    filters.from && filters.through
      ? `${dayText(filters.from)} – ${dayText(filters.through)}`
      : filters.from
        ? `From ${dayText(filters.from)}`
        : filters.through
          ? `Through ${dayText(filters.through)}`
          : "Any";
  const typeSummary = !filters.type
    ? "All"
    : filters.type === "other"
      ? filters.exactType.trim() || "Other event type"
      : (eventLabels[filters.type] ?? filters.type);
  const isActive = (key: SecurityEventFilterKey) => {
    switch (key) {
      case "outcome":
        return Boolean(filters.outcome);
      case "type":
        return Boolean(filters.type);
      case "person":
        return Boolean(filters.person);
      case "date":
        return dateActive;
      case "reference":
        return Boolean(filters.reference) || Boolean(referenceState.error);
    }
  };
  const summaryFor = (key: SecurityEventFilterKey) => {
    switch (key) {
      case "outcome":
        return filters.outcome ? outcomes[filters.outcome].label : "All";
      case "type":
        return typeSummary;
      case "person":
        return filters.person
          ? (selectedPersonOption?.label ?? "Unknown person")
          : "Any";
      case "date":
        return dateSummary;
      case "reference":
        return referenceState.error
          ? referenceState.draft.trim() || "Any"
          : filters.reference || "Any";
    }
  };
  const clearPatch = (
    key: SecurityEventFilterKey,
  ): Partial<SecurityEventFilters> => {
    switch (key) {
      case "outcome":
        return { outcome: "" };
      case "type":
        return { type: "", exactType: "" };
      case "person":
        return { person: "" };
      case "date":
        return { from: "", through: "" };
      case "reference":
        return { reference: "" };
    }
  };
  const closeTypeSearch = () => setTypeSearch("");
  const removeFilter = (key: SecurityEventFilterKey) => {
    setOpenFilter(null);
    if (key === "type") closeTypeSearch();
    if (key === "person") people.onSearchChange("");
    if (key === "reference") resetReference();
    onChange(clearPatch(key));
  };
  const pinnedKeys: readonly SecurityEventFilterKey[] = [
    "outcome",
    "type",
    "person",
  ];
  const extraKeys: readonly SecurityEventFilterKey[] = ["date", "reference"];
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
        if (key === "type") closeTypeSearch();
        if (key === "person") onPersonOpen();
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
    (filters.outcome ? 1 : 0) +
    (filters.type ? 1 : 0) +
    (filters.person ? 1 : 0) +
    (dateActive ? 1 : 0) +
    (isActive("reference") ? 1 : 0) +
    (filters.search.trim() ? 1 : 0);
  const typeNeedle = typeSearch.trim().toLowerCase();
  const filteredTypeOptions = typeOptions.filter(
    (option) => !typeNeedle || option.label.toLowerCase().includes(typeNeedle),
  );
  const personChoices: ChoiceFilterOption[] = [
    ...personOptions
      .filter((option) => option.value !== "")
      .map((option) => ({ id: option.value, label: option.label })),
    ...(filters.person &&
    selectedPersonOption &&
    !personOptions.some((option) => option.value === filters.person)
      ? [{ id: selectedPersonOption.value, label: selectedPersonOption.label }]
      : []),
  ];
  const renderBody = (key: SecurityEventFilterKey) => {
    switch (key) {
      case "outcome":
        return (
          <ChoiceFilterList
            idPrefix="events-outcome"
            mode="single"
            availableHeight
            ariaLabel="Outcome"
            selectedIds={[filters.outcome || "all"]}
            options={outcomeOptions.map((option) => ({
              id: option.id,
              label: option.label,
              disabled: pending,
            }))}
            onSelect={(optionId) => {
              if (pending) return;
              onChange({
                outcome:
                  optionId === "all"
                    ? ""
                    : (optionId as AccessSecurityEventOutcome),
              });
            }}
          />
        );
      case "type":
        return (
          <div className="flex flex-col gap-2">
            <Field>
              <FieldLabel htmlFor={`${id}-type-search`}>
                Search event type
              </FieldLabel>
              <Input
                id={`${id}-type-search`}
                type="search"
                value={typeSearch}
                disabled={pending}
                placeholder="Search event types"
                onChange={(event) => setTypeSearch(event.target.value)}
              />
            </Field>
            <ChoiceFilterList
              idPrefix="events-type"
              mode="single"
              ariaLabel="Event type"
              selectedIds={[filters.type]}
              options={filteredTypeOptions.map((option) => ({
                id: option.value,
                label: option.label,
                disabled: pending,
              }))}
              emptyText="No event type matches."
              onSelect={(optionId) => {
                if (pending) return;
                onChange({ type: optionId });
              }}
            />
            {filters.type === "other" ? (
              <Field invalid={Boolean(errors.type)}>
                <FieldLabel htmlFor={`${id}-exact-type`}>
                  Exact event type
                </FieldLabel>
                <Input
                  id={`${id}-exact-type`}
                  value={filters.exactType}
                  maxLength={100}
                  disabled={pending}
                  aria-invalid={Boolean(errors.type)}
                  aria-describedby={
                    errors.type ? `${id}-type-error` : undefined
                  }
                  onChange={(event) =>
                    onChange({ exactType: event.target.value })
                  }
                />
                {errors.type ? (
                  <FieldError id={`${id}-type-error`}>{errors.type}</FieldError>
                ) : null}
              </Field>
            ) : null}
          </div>
        );
      case "person":
        return (
          <div className="grid min-w-0 gap-2">
            {/* Person is the searchable directory (Phase 8). A person outside
                it is filtered from an event's details, which hold the id. */}
            <SearchableFilterList
              idPrefix="events-person"
              searchLabel="Search person"
              searchValue={people.search}
              onSearchChange={(value) => {
                if (!pending && !denied) people.onSearchChange(value);
              }}
              searchPlaceholder="Search people"
              pinnedOptions={[
                { id: "", label: "All people", disabled: pending || denied },
              ]}
              options={personChoices.map((option) => ({
                ...option,
                disabled: pending || denied,
              }))}
              selectedIds={[filters.person]}
              mode="single"
              loading={people.loading}
              loadingText="Loading people…"
              errorText={people.error || undefined}
              errorReference={people.reference}
              onRetry={() => void people.retry()}
              retryLabel="Try again"
              emptyText="No one matches."
              onSelect={(optionId) => {
                if (pending || denied) return;
                onChange({ person: optionId });
              }}
              footer={
                people.hasMore ? (
                  <div className="px-2 py-1">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        pending ||
                        denied ||
                        people.loading ||
                        people.loadingMore
                      }
                      onClick={() => void people.loadMore()}
                    >
                      {people.loadingMore ? "Loading more…" : "Load more"}
                    </Button>
                  </div>
                ) : null
              }
            />
          </div>
        );
      case "date":
        return (
          <DateRangeFilterBody
            idPrefix={`${id}-date`}
            fromLabel="From"
            toLabel="Through"
            from={filters.from}
            to={filters.through}
            onChange={({ from, to }) => onChange({ from, through: to })}
            error={errors.day || undefined}
            disabled={pending}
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
                disabled={pending}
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
  const renderChip = (key: SecurityEventFilterKey) => {
    const active = isActive(key);
    const error =
      key === "type"
        ? Boolean(errors.type)
        : key === "date"
          ? Boolean(errors.day)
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
        disabled={pending}
        onOpenChange={(open, details) => {
          if (key === "reference") {
            if (open) {
              setOpenFilter("reference");
              return;
            }
            if (details?.reason === "escape-key") {
              const next = referenceField(referenceState, { type: "commit" });
              if (next.error) {
                resetReference();
                setOpenFilter(null);
                return;
              }
            }
            const next = commitReference();
            if (next.error) return;
            setOpenFilter(null);
            return;
          }
          if (open && key === "person") onPersonOpen();
          setOpenFilter(open ? key : null);
          if (!open) {
            if (key === "type") closeTypeSearch();
            if (key === "person") people.onSearchChange("");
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
      label="Search security events controls"
      search={{
        id: searchId,
        label: "Search security events",
        placeholder: "Search recorded events",
        maxLength: 200,
        value: filters.search,
        onChange: (search) => onChange({ search }),
      }}
      addFilter={
        addItems.length > 0
          ? { items: addItems, ariaLabel: "Add filter", disabled: pending }
          : null
      }
      onClearAll={
        clearableCount > 1
          ? () => {
              setOpenFilter(null);
              closeTypeSearch();
              people.onSearchChange("");
              resetReference();
              onChange({
                search: "",
                type: "",
                exactType: "",
                outcome: "",
                person: "",
                from: "",
                through: "",
                reference: "",
              });
            }
          : null
      }
      clearAllDisabled={pending}
      sort={{
        value: filters.sort,
        label: "Sort",
        ariaLabel: "Sort security events",
        options: securityEventSorts,
        onChange: (sort) => onChange({ sort }),
        disabled: pending,
      }}
      actions={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Refresh security events"
          disabled={refreshDisabled}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      }
    >
      {visiblePinnedKeys.map(renderChip)}
      {visibleExtraKeys.map(renderChip)}
    </FilterBar>
  );
}

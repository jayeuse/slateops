"use client";

import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Temporal } from "@js-temporal/polyfill";
import { RefreshCw } from "lucide-react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { DataTableCard } from "@/components/ui/data-table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import { FULL_PAGE_SIZE } from "@/lib/infinite-list-state";

import {
  EventTime,
  OutcomeWord,
  outcomes,
} from "../access/components/security-event-facts";
import { SecurityEventsTableSkeleton } from "../access/components/table-skeleton";
import { eventLabels } from "../access/helpers/security-event-sentences";
import {
  formatBackupTime,
  useWorkspaceRegion,
} from "../manage/components/backup-time";
import {
  ChoiceFilterList,
  DateRangeFilterBody,
  FilterBar,
  FilterChip,
  partitionPinnedFilterKeys,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../shared/components/filter-bar";
import {
  serverSecurityEventsOptions,
  type ServerSecurityEvent,
  type ServerSecurityEventOutcome,
} from "./adapters/server-maintenance-api";
import { serverSecurityReasonLabel } from "./server-security-helpers";

type EventFilterKey = "outcome" | "type" | "date";
type EventSort = "newest" | "oldest" | "event" | "outcome";

type EventFilters = {
  type: string;
  exactType: string;
  outcome: ServerSecurityEventOutcome | "";
  from: string;
  through: string;
  sort: EventSort;
};

const INITIAL_FILTERS: EventFilters = {
  type: "",
  exactType: "",
  outcome: "",
  from: "",
  through: "",
  sort: "newest",
};

const EVENT_SORTS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "event", label: "Event name" },
  { value: "outcome", label: "Outcome" },
] as const;

const OUTCOME_OPTIONS: readonly {
  id: ServerSecurityEventOutcome | "all";
  label: string;
}[] = [
  { id: "all", label: "All" },
  ...(
    Object.entries(outcomes) as [
      ServerSecurityEventOutcome,
      (typeof outcomes)[ServerSecurityEventOutcome],
    ][]
  ).map(([id, item]) => ({ id, label: item.label })),
];

const TYPE_OPTIONS = [
  { value: "", label: "All event types" },
  ...Object.entries(eventLabels).map(([value, label]) => ({ value, label })),
  { value: "other", label: "Other event type" },
];

const FILTER_LABELS: Record<EventFilterKey, string> = {
  outcome: "Outcome",
  type: "Event type",
  date: "Date",
};

function dayStart(day: string, region: WorkspaceRegion | undefined, add = 0) {
  const timeZone =
    region?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return Temporal.PlainDate.from(day)
    .add({ days: add })
    .toZonedDateTime({ timeZone })
    .toInstant()
    .toString();
}

function serverEventLabel(event: ServerSecurityEvent): string {
  if (event.event_type === "identity.sign_in" && event.outcome === "success")
    return "Sign-in accepted";
  return Object.hasOwn(eventLabels, event.event_type)
    ? eventLabels[event.event_type]!
    : "Other security event";
}

function serverEventKey(event: ServerSecurityEvent): string {
  return `${event.operation_id}:${event.event_type}:${event.occurred_at}:${event.outcome}`;
}

export function ServerSecurityEvents({ active }: { active: boolean }) {
  const id = useId();
  const region = useWorkspaceRegion();
  const wide = useFilterBarWideScreen();
  const [filters, setFilters] = useState<EventFilters>(INITIAL_FILTERS);
  const [offset, setOffset] = useState(0);
  const [openFilter, setOpenFilter] = useState<EventFilterKey | null>(null);
  const [typeSearch, setTypeSearch] = useState("");

  const typeError =
    filters.type === "other" && !filters.exactType.trim()
      ? "Enter an exact event type."
      : "";
  const dayError =
    (filters.from && !z.iso.date().safeParse(filters.from).success) ||
    (filters.through && !z.iso.date().safeParse(filters.through).success)
      ? "Enter a valid date."
      : filters.from && filters.through && filters.from > filters.through
        ? "Through must be on or after From."
        : "";
  const invalid = Boolean(typeError || dayError);

  const request = useMemo(
    () => ({
      limit: FULL_PAGE_SIZE,
      offset,
      sort_by:
        filters.sort === "event"
          ? ("event_type" as const)
          : filters.sort === "outcome"
            ? ("outcome" as const)
            : ("occurred_at" as const),
      sort_order:
        filters.sort === "oldest" ||
        filters.sort === "event" ||
        filters.sort === "outcome"
          ? ("asc" as const)
          : ("desc" as const),
      event_type:
        filters.type === "other"
          ? filters.exactType.trim() || undefined
          : filters.type || undefined,
      outcome: filters.outcome || undefined,
      occurred_after:
        filters.from && !dayError ? dayStart(filters.from, region) : undefined,
      occurred_before:
        filters.through && !dayError
          ? dayStart(filters.through, region, 1)
          : undefined,
    }),
    [dayError, filters, offset, region],
  );

  const query = useQuery({
    ...serverSecurityEventsOptions(request),
    enabled: active && !invalid,
  });

  const data = query.data;
  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const narrowed = Boolean(
    filters.type || filters.outcome || filters.from || filters.through,
  );
  const clearableCount =
    (filters.type ? 1 : 0) +
    (filters.outcome ? 1 : 0) +
    (filters.from || filters.through ? 1 : 0);

  function updateFilters(patch: Partial<EventFilters>) {
    setOffset(0);
    setFilters((current) => ({ ...current, ...patch }));
  }

  function clearAll() {
    setOpenFilter(null);
    setTypeSearch("");
    setOffset(0);
    setFilters((current) => ({
      ...INITIAL_FILTERS,
      sort: current.sort,
    }));
  }

  const dayText = (day: string) =>
    region ? formatWorkspaceDate(day, region) : day;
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
  const pinnedKeys: readonly EventFilterKey[] = ["outcome", "type", "date"];
  const isActive = (key: EventFilterKey) =>
    key === "outcome"
      ? Boolean(filters.outcome)
      : key === "type"
        ? Boolean(filters.type)
        : Boolean(filters.from || filters.through);
  const { visible, overflow } = partitionPinnedFilterKeys(pinnedKeys, {
    wide,
    isActive,
    openFilter,
  });
  const addItems: FilterBarAddItem[] = overflow.map((key) => ({
    key,
    label: FILTER_LABELS[key],
    onSelect: () => setOpenFilter(key),
  }));
  const needle = typeSearch.trim().toLowerCase();
  const filteredTypes = TYPE_OPTIONS.filter(
    (option) => !needle || option.label.toLowerCase().includes(needle),
  );
  const rangeStart = pagination && items.length > 0 ? pagination.offset + 1 : 0;
  const rangeEnd = pagination ? pagination.offset + items.length : 0;

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex min-w-0 flex-1 flex-col gap-3 xl:min-h-0"
    >
      <h2 id={`${id}-heading`} className="sr-only">
        Sign-in and security events
      </h2>
      <FilterBar
        label="Filter security events"
        addFilter={
          addItems.length > 0
            ? { items: addItems, ariaLabel: "Add filter" }
            : null
        }
        onClearAll={clearableCount > 1 ? clearAll : null}
        sort={{
          value: filters.sort,
          label: "Sort",
          ariaLabel: "Sort security events",
          options: EVENT_SORTS,
          onChange: (sort) => updateFilters({ sort }),
        }}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Refresh security events"
            disabled={query.isFetching || invalid}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              aria-hidden="true"
              className={
                query.isFetching && !query.isPending
                  ? "motion-safe:animate-spin"
                  : undefined
              }
            />
          </Button>
        }
      >
        {visible.map((key) => {
          const activeChip = isActive(key);
          const summary =
            key === "outcome"
              ? filters.outcome
                ? outcomes[filters.outcome].label
                : "All"
              : key === "type"
                ? typeSummary
                : dateSummary;
          return (
            <FilterChip
              key={key}
              label={FILTER_LABELS[key]}
              summary={summary}
              active={activeChip}
              error={
                (key === "type" && Boolean(typeError)) ||
                (key === "date" && Boolean(dayError))
              }
              open={openFilter === key}
              onOpenChange={(open) => {
                setOpenFilter(open ? key : null);
                if (!open && key === "type") setTypeSearch("");
              }}
              onRemove={
                activeChip
                  ? () => {
                      setOpenFilter(null);
                      if (key === "outcome") updateFilters({ outcome: "" });
                      else if (key === "type") {
                        setTypeSearch("");
                        updateFilters({ type: "", exactType: "" });
                      } else updateFilters({ from: "", through: "" });
                    }
                  : undefined
              }
            >
              {key === "outcome" ? (
                <ChoiceFilterList
                  idPrefix={`${id}-outcome`}
                  mode="single"
                  availableHeight
                  ariaLabel="Outcome"
                  selectedIds={[filters.outcome || "all"]}
                  options={OUTCOME_OPTIONS}
                  onSelect={(optionId) =>
                    updateFilters({
                      outcome:
                        optionId === "all"
                          ? ""
                          : (optionId as ServerSecurityEventOutcome),
                    })
                  }
                />
              ) : key === "type" ? (
                <div className="flex flex-col gap-2">
                  <Field>
                    <FieldLabel htmlFor={`${id}-type-search`}>
                      Search event type
                    </FieldLabel>
                    <Input
                      id={`${id}-type-search`}
                      type="search"
                      value={typeSearch}
                      placeholder="Search event types"
                      onChange={(event) => setTypeSearch(event.target.value)}
                    />
                  </Field>
                  <ChoiceFilterList
                    idPrefix={`${id}-type`}
                    mode="single"
                    ariaLabel="Event type"
                    selectedIds={[filters.type]}
                    options={filteredTypes.map((option) => ({
                      id: option.value,
                      label: option.label,
                    }))}
                    emptyText="No event type matches."
                    onSelect={(optionId) => updateFilters({ type: optionId })}
                  />
                  {filters.type === "other" ? (
                    <Field invalid={Boolean(typeError)}>
                      <FieldLabel htmlFor={`${id}-exact-type`}>
                        Exact event type
                      </FieldLabel>
                      <Input
                        id={`${id}-exact-type`}
                        value={filters.exactType}
                        maxLength={100}
                        aria-invalid={Boolean(typeError)}
                        aria-describedby={
                          typeError ? `${id}-type-error` : undefined
                        }
                        onChange={(event) =>
                          updateFilters({ exactType: event.target.value })
                        }
                      />
                      {typeError ? (
                        <FieldError id={`${id}-type-error`}>
                          {typeError}
                        </FieldError>
                      ) : null}
                    </Field>
                  ) : null}
                </div>
              ) : (
                <DateRangeFilterBody
                  idPrefix={`${id}-date`}
                  fromLabel="From"
                  toLabel="Through"
                  from={filters.from}
                  to={filters.through}
                  onChange={({ from, to }) =>
                    updateFilters({ from, through: to })
                  }
                  error={dayError || undefined}
                />
              )}
            </FilterChip>
          );
        })}
      </FilterBar>

      {query.isError ? (
        <ReadError
          message={
            query.error instanceof ApiError &&
            (query.error.status === 403 || query.error.status === 404)
              ? "Only the server admin can review security events."
              : data
                ? "Security events could not be refreshed. The previous results are still shown."
                : "Security events could not be loaded."
          }
          reference={
            query.error instanceof ApiError && query.error.status === 403
              ? null
              : apiErrorReference(query.error)
          }
          retrying={query.isFetching}
          disabled={invalid}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      {invalid ? (
        <p className="text-muted-foreground text-sm">
          Check the filter values to review security events.
        </p>
      ) : (
        <LoadingRegion
          loading={query.isPending}
          label="Loading security events…"
          skeleton={<SecurityEventsTableSkeleton />}
          className="flex min-w-0 flex-1 flex-col xl:min-h-0"
        >
          {data && items.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyTitle>
                  {narrowed
                    ? "No security events match these filters"
                    : "No security events recorded"}
                </EmptyTitle>
                <EmptyDescription>
                  {narrowed
                    ? "Change or clear the filters to see other events."
                    : "Server security activity appears here."}
                </EmptyDescription>
              </EmptyHeader>
              {narrowed ? (
                <Button type="button" variant="outline" onClick={clearAll}>
                  Clear filters
                </Button>
              ) : null}
            </Empty>
          ) : data ? (
            <DataTableCard className="flex min-w-0 flex-1 flex-col overflow-clip xl:min-h-0">
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div
                  aria-hidden="true"
                  className="bg-card text-muted-foreground sticky top-0 z-10 hidden h-9 grid-cols-[11rem_minmax(0,1fr)_7rem] items-center gap-3 border-b px-3 text-xs font-medium md:grid"
                >
                  <span>When</span>
                  <span>Event</span>
                  <span>Outcome</span>
                </div>
                <ul
                  aria-label="Security events"
                  className="divide-border min-w-0 divide-y"
                >
                  {items.map((event) => {
                    const reason = serverSecurityReasonLabel(event.reason);
                    return (
                      <li
                        key={serverEventKey(event)}
                        className="grid min-h-14 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 text-sm md:min-h-11 md:grid-cols-[11rem_minmax(0,1fr)_7rem] xl:min-h-10 xl:py-1"
                      >
                        <EventTime
                          value={event.occurred_at}
                          region={region}
                          className="text-muted-foreground order-3 col-span-2 truncate text-xs tabular-nums md:order-none md:col-span-1 md:text-sm"
                        />
                        <div className="min-w-0">
                          <span className="font-medium break-words">
                            {serverEventLabel(event)}
                          </span>
                          <span className="text-muted-foreground block text-xs break-words">
                            {reason
                              ? `${event.source} · ${reason}`
                              : event.source}
                          </span>
                          <span className="sr-only">
                            {formatBackupTime(event.occurred_at, region)}
                          </span>
                        </div>
                        <div className="min-w-0 justify-self-end md:justify-self-start">
                          <OutcomeWord outcome={event.outcome} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
              {pagination ? (
                <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-sm">
                  <span className="text-muted-foreground tabular-nums">
                    {rangeStart}–{rangeEnd} of {pagination.total}
                    {pagination.total_is_capped ? "+" : ""}{" "}
                    {pagination.total === 1 ? "event" : "events"}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={offset === 0 || query.isFetching}
                      onClick={() =>
                        setOffset((current) =>
                          Math.max(0, current - FULL_PAGE_SIZE),
                        )
                      }
                    >
                      Previous
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!pagination.has_more || query.isFetching}
                      onClick={() =>
                        setOffset((current) => current + items.length)
                      }
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </DataTableCard>
          ) : null}
        </LoadingRegion>
      )}
    </section>
  );
}

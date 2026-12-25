"use client";
import { useDisplayRegion } from "@/components/use-display-region";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Temporal } from "@js-temporal/polyfill";
import { X } from "lucide-react";
import { z } from "zod";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { DataTableCard } from "@/components/ui/data-table";
import { clearsFiltersProps } from "../../shared/components/filter-bar";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { usePeopleSearch } from "../hooks/use-people-search";
import { ApiError } from "@/lib/api";
import { type WorkspaceRegion } from "@/lib/date-time";
import { FULL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";
import { workspaceCalendarQueryOptions } from "../../manage/adapters/workspace-api";
import {
  accessKeys,
  accessSecurityEventsOptions,
  isAccessSecurityDenied,
  readAccessSecurityEvent,
  setAccessSecurityDenied,
} from "../adapters/access-queries";
import {
  defaultSecurityEventsRequest,
  listAccessSecurityEvents,
  type AccessSecurityEvent,
} from "../adapters/security-events-api";
import {
  securityEventSentence,
  type PersonNames,
} from "../helpers/security-event-sentences";
import {
  openRowClassName,
  tintRowClassName,
} from "../../shared/components/row-open-button";
import {
  EventTime,
  OutcomeWord,
  SecurityEventFacts,
  eventName,
  localTime,
} from "./security-event-facts";
import {
  SecurityEventsToolbar,
  initialSecurityEventFilters as initialFilters,
  type SecurityEventFilters as Filters,
} from "./security-events-toolbar";
import {
  SecurityEventFactsSkeleton,
  SecurityEventsTableSkeleton,
} from "./table-skeleton";
import { apiErrorReference } from "@/lib/api-errors";

type Detail =
  | { id: string; status: "loading" }
  | { id: string; status: "error"; reference?: string }
  | { id: string; status: "ready"; event: AccessSecurityEvent };
type SecurityEventsViewProps = {
  active: boolean;
  admitted: boolean;
  pending: boolean;
  onReadChange: () => void;
};

const fullQuery = "(min-width: 80rem)";
function subscribeFull(notify: () => void) {
  const query = window.matchMedia(fullQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

const getEventId = (event: AccessSecurityEvent) => event.id;

/** The instant a calendar day starts in the workspace (or this device's) zone. */
function dayStart(day: string, region: WorkspaceRegion | undefined, add = 0) {
  const timeZone =
    region?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return Temporal.PlainDate.from(day)
    .add({ days: add })
    .toZonedDateTime({ timeZone })
    .toInstant()
    .toString();
}

function SecurityEventRows({
  rows,
  detailId,
  pendingFocusId,
  names,
  displayRegion,
  wide,
  scrollElement,
  scrollToIndexRef,
  onOpen,
  onRenderedIdsChange,
}: {
  rows: readonly AccessSecurityEvent[];
  detailId: string | null;
  pendingFocusId: string | null;
  names: PersonNames;
  displayRegion: ReturnType<typeof useDisplayRegion>;
  wide: boolean;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onOpen: (eventId: string, opener: MouseEvent<HTMLElement>) => void;
  onRenderedIdsChange: (ids: string[]) => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getEventId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: wide ? 40 : 56,
    retainedIds: [detailId, pendingFocusId],
    scrollToIndexRef,
    onRenderedIdsChange,
  });

  return (
    <ul
      ref={listRef}
      aria-label="Security events"
      className={cn(
        "min-w-0",
        windowRows.virtualized ? "relative" : "divide-y",
      )}
      style={
        windowRows.virtualized ? { height: windowRows.totalSize } : undefined
      }
      {...windowRows.focusProps}
    >
      {windowRows.virtualItems.map((item) => {
        const event = rows[item.index]!;
        return (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-event-id={event.id}
            data-state={detailId === event.id ? "selected" : undefined}
            style={
              windowRows.virtualized
                ? {
                    transform: `translateY(${item.start - windowRows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              openRowClassName,
              tintRowClassName,
              "grid min-h-14 w-full min-w-0 scroll-mb-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 text-sm md:grid-cols-[10rem_minmax(0,1fr)_7rem] xl:h-10 xl:min-h-10 xl:scroll-mb-0 xl:py-1",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 border-b",
            )}
          >
            <EventTime
              className="text-muted-foreground order-3 col-span-2 truncate text-xs tabular-nums md:order-none md:col-span-1 md:text-sm"
              value={event.occurred_at}
              region={displayRegion}
            />
            <button
              type="button"
              className="focus-visible:outline-ring -mx-1 flex min-h-11 min-w-0 items-center rounded-md px-1 text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 xl:min-h-8"
              aria-label={`Details for ${eventName(event)} at ${localTime(event.occurred_at, displayRegion)}`}
              onClick={(opener) => onOpen(event.id, opener)}
            >
              {/* Below 1280px the sentence wraps, so it reads
                  in full on tablets and phones (MD19). */}
              <span className="break-words xl:truncate">
                {securityEventSentence(event, names)}
              </span>
            </button>
            <span className="min-w-0">
              <OutcomeWord outcome={event.outcome} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Read-only child: the Audit host retains admission and refusal ownership. */
export function SecurityEventsView({
  active,
  admitted,
  pending,
  onReadChange,
}: SecurityEventsViewProps) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const id = useId();
  const [filters, setFilters] = useState(initialFilters);
  const [filterResetKey, setFilterResetKey] = useState(0);
  const [personListRequested, setPersonListRequested] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(
    null,
  );
  const [renderedIds, setRenderedIds] = useState<string[]>([]);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const wide = useSyncExternalStore(
    subscribeFull,
    () => window.matchMedia(fullQuery).matches,
    () => false,
  );
  const detailController = useRef<AbortController | null>(null);
  const detailOpener = useRef<HTMLElement | null>(null);
  const fallbackFocus = useRef<HTMLElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const mounted = useRef(false);
  const refreshOwner = useRef<{
    queryKey: ReturnType<typeof accessKeys.securityEventList>;
  } | null>(null);
  const notifiedDenied = useRef(false);
  const authority = useRef({ active, admitted });
  const denied = isAccessSecurityDenied(client, "events");
  const region = useQuery({
    ...workspaceCalendarQueryOptions(),
    enabled: active && admitted && !suspended,
  }).data;
  const displayRegion = useDisplayRegion(region);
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
  const nextDay =
    filters.through && !dayError ? dayStart(filters.through, region, 1) : "";
  const request = useMemo(
    () => ({
      ...defaultSecurityEventsRequest,
      limit: FULL_PAGE_SIZE,
      offset: 0,
      search: filters.search.trim(),
      event_type:
        filters.type === "other" ? filters.exactType.trim() : filters.type,
      outcome: filters.outcome,
      person_id: filters.person,
      occurred_after:
        filters.from && !dayError ? dayStart(filters.from, region) : "",
      occurred_before: nextDay,
      reference: filters.reference,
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
    }),
    [dayError, filters, nextDay, region],
  );
  const stamp = useMemo(() => JSON.stringify(request), [request]);
  const resetKey = useMemo(
    () => JSON.stringify({ ...request, limit: undefined, offset: undefined }),
    [request],
  );
  const currentStamp = useRef(stamp);
  const events = useQuery({
    ...accessSecurityEventsOptions(client, request),
    enabled: active && admitted && !denied && !invalid && !suspended,
  });

  const firstPage = useMemo<InfinitePage<AccessSecurityEvent> | null>(() => {
    if (denied || invalid || !events.data) return null;
    return {
      items: events.data.items,
      hasMore: events.data.pagination.has_more,
      nextOffset: events.data.pagination.offset + events.data.pagination.count,
      total: events.data.pagination.total,
      totalIsCapped: events.data.pagination.total_is_capped,
    };
  }, [denied, events.data, invalid]);
  const listReadAt = readStamp(events);

  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AccessSecurityEvent>> => {
      const next = await listAccessSecurityEvents(
        { ...request, limit: FULL_PAGE_SIZE, offset },
        signal,
      );
      return {
        items: next.items,
        hasMore: next.pagination.has_more,
        nextOffset: next.pagination.offset + next.pagination.count,
        total: next.pagination.total,
        totalIsCapped: next.pagination.total_is_capped,
      };
    },
    [request],
  );

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      detailController.current?.abort();
      detailController.current = null;
      setDetail(null);
      if (error.status === 401) {
        setAccessSecurityDenied(client, "policy", true);
        setAccessSecurityDenied(client, "sessions", true);
        setAccessSecurityDenied(client, "events", true);
        recordListDenial(
          client,
          [
            accessKeys.securityEvents(),
            accessKeys.security(),
            accessKeys.adminSessions(),
          ],
          error,
        );
        onReadChange();
      } else if (error.status === 403) {
        setAccessSecurityDenied(client, "events", true);
        recordListDenial(client, [accessKeys.securityEvents()], error);
        onReadChange();
      } else {
        recordListDenial(client, [accessKeys.securityEvents()], error);
      }
    },
    [client, onReadChange],
  );

  // A refused first page or detail read also drops the events other screens
  // hold, such as Recent sign-ins on the Overview.
  useEffect(() => {
    if (!denied) return;
    const queryKey = accessKeys.securityEvents();
    void client
      .cancelQueries({ queryKey })
      .then(() => client.removeQueries({ queryKey }));
  }, [client, denied]);

  const handleFocusItem = useCallback((eventId: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(eventId);
  }, []);

  const refreshFirstPage = useCallback(async () => {
    const result = await events.refetch();
    if (result.isError) throw result.error;
  }, [events]);

  const list = useInfiniteList({
    resetKey,
    firstPage,
    firstPageError: denied || invalid ? null : events.error,
    readAt: denied || invalid ? 0 : listReadAt,
    getId: getEventId,
    loadPage: loadNextPage,
    overlap: 0,
    loadErrorMessage: "More security events could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: wide ? scrollContainer : null,
    enabled: active && admitted && !denied && !invalid && !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: fallbackFocus,
  });

  const refused = denied || Boolean(list.accessLost);
  const renderedSet = useMemo(() => new Set(renderedIds), [renderedIds]);
  // Look up names only for rendered rows (plus the active person filter).
  const labelIds = useMemo(() => {
    if (refused || invalid) return [];
    const fromRows = list.items
      .filter((event) => renderedSet.has(event.id))
      .flatMap((event) => [event.actor_id, event.subject_id])
      .filter((value): value is string => Boolean(value));
    if (filters.person) fromRows.push(filters.person);
    return fromRows;
  }, [filters.person, invalid, list.items, refused, renderedSet]);
  const people = usePeopleSearch({
    selectedIds: labelIds,
    enabled: active && admitted && !refused && !suspended,
    listEnabled: personListRequested,
  });
  const names: PersonNames = useMemo(
    () =>
      new Map(
        [...people.items, ...people.selectedItems].map((person) => [
          person.id,
          person.display_name || person.username,
        ]),
      ),
    [people.items, people.selectedItems],
  );
  const visibleItems = refused || invalid ? [] : list.items;
  useEffect(() => {
    if (!pendingFocusId || visibleItems.length === 0 || detail !== null) return;
    const button = fallbackFocus.current?.querySelector<HTMLElement>(
      `[data-event-id="${CSS.escape(pendingFocusId)}"] button`,
    );
    if (!button) return;
    button.focus({ preventScroll: true });
    setPendingFocusId(null);
  }, [detail, pendingFocusId, visibleItems.length]);
  const narrowed = Boolean(
    filters.search.trim() ||
    filters.type ||
    filters.outcome ||
    filters.person ||
    filters.from ||
    filters.through ||
    filters.reference,
  );
  const personOptions = [
    { value: "", label: "All people" },
    ...people.items.map((person) => ({
      value: person.id,
      label: person.display_name || person.username,
    })),
  ];
  const selectedPerson = people.selectedItems.find(
    (person) => person.id === filters.person,
  );
  const selectedPersonOption = filters.person
    ? {
        value: filters.person,
        label: selectedPerson
          ? selectedPerson.display_name || selectedPerson.username
          : people.selectedLoading
            ? "Loading person…"
            : `Person ${filters.person.slice(0, 8)}`,
      }
    : undefined;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshOwner.current = null;
      detailController.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    authority.current = { active, admitted };
    currentStamp.current = stamp;
    if (pending && refreshOwner.current) {
      const owner = refreshOwner.current;
      refreshOwner.current = null;
      setRefreshing(false);
      void client.cancelQueries({ queryKey: owner.queryKey, exact: true });
    }
    if (!active || !admitted || refused) {
      detailController.current?.abort();
      detailController.current = null;
      setDetail(null);
    }
  }, [active, admitted, client, pending, refused, stamp]);
  useEffect(() => {
    if (!denied) {
      notifiedDenied.current = false;
      return;
    }
    if (!active || !admitted || notifiedDenied.current) return;
    if (
      events.error instanceof ApiError &&
      (events.error.status === 401 || events.error.status === 403)
    ) {
      notifiedDenied.current = true;
      onReadChange();
    }
  }, [active, admitted, denied, events.error, onReadChange]);

  function changeFilters(patch: Partial<Filters>) {
    if (pending) return;
    setFilters((current) => ({ ...current, ...patch }));
  }
  function closeDetail() {
    detailController.current?.abort();
    detailController.current = null;
    setDetail(null);
  }
  const loadDetail = useCallback(
    async (eventId: string, opener?: MouseEvent<HTMLElement>) => {
      if (pending || refused || !active || !admitted) return;
      detailController.current?.abort();
      const controller = new AbortController();
      detailController.current = controller;
      if (opener) detailOpener.current = opener.currentTarget;
      setDetail({ id: eventId, status: "loading" });
      const owns = () =>
        mounted.current &&
        detailController.current === controller &&
        authority.current.active &&
        authority.current.admitted &&
        !controller.signal.aborted;
      try {
        const event = await readAccessSecurityEvent(
          client,
          eventId,
          controller.signal,
        );
        if (owns()) setDetail({ id: eventId, status: "ready", event });
      } catch (error) {
        if (!owns()) return;
        setDetail({
          id: eventId,
          status: "error",
          reference: apiErrorReference(error),
        });
        if (
          isAccessSecurityDenied(client, "events") &&
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        )
          onReadChange();
      }
    },
    [active, admitted, client, onReadChange, pending, refused],
  );
  async function refresh(retry: boolean) {
    if (pending || refreshing || invalid || !active || !admitted) return;
    const options = accessSecurityEventsOptions(client, request);
    const owner = { queryKey: options.queryKey };
    refreshOwner.current = owner;
    const readStampValue = stamp;
    setRefreshing(true);
    try {
      if (!retry && !refused) {
        await list.refresh();
        return;
      }
      await client.cancelQueries({ queryKey: options.queryKey, exact: true });
      await client.fetchQuery({ ...options, staleTime: 0 });
      if (
        mounted.current &&
        refreshOwner.current === owner &&
        authority.current.active &&
        authority.current.admitted &&
        currentStamp.current === readStampValue &&
        retry
      ) {
        setAccessSecurityDenied(client, "events", false);
        onReadChange();
      }
    } catch {
      // The query owns the safe same-key failure state. No raw server text.
    } finally {
      if (mounted.current && refreshOwner.current === owner) {
        refreshOwner.current = null;
        setRefreshing(false);
      }
    }
  }
  if (!active || !admitted) return null;
  const selectedEvent = detail?.status === "ready" ? detail.event : null;
  const listEnd = (
    <InfiniteListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      itemCount={visibleItems.length}
      stalled={list.stalled}
      hasUpdates={list.hasUpdates}
      sentinelRef={list.sentinelRef}
      loadMoreButtonRef={list.loadMoreButtonRef}
      containerRef={list.endContainerRef}
      statusRef={list.statusRef}
      endRef={list.endRef}
      retryTargetRef={list.retryTargetRef}
      onLoadMore={() => void list.loadMore()}
      onRetry={() => void list.retry()}
      onRefresh={() => void list.refresh()}
    />
  );
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="manage-fill flex min-w-0 flex-col gap-3 outline-none"
      ref={fallbackFocus}
      tabIndex={-1}
    >
      <h3 id={`${id}-heading`} className="sr-only">
        Security events
      </h3>
      <fieldset disabled={pending} className="min-w-0 shrink-0">
        <SecurityEventsToolbar
          filters={filters}
          onChange={changeFilters}
          region={displayRegion}
          pending={pending}
          denied={refused}
          refreshDisabled={pending || refreshing || invalid || refused}
          onRefresh={() => void refresh(false)}
          people={people}
          personOptions={personOptions}
          selectedPersonOption={selectedPersonOption}
          onPersonOpen={() => setPersonListRequested(true)}
          errors={{ type: typeError, day: dayError }}
          resetKey={filterResetKey}
        />
      </fieldset>
      {refused || events.isError ? (
        <ReadError
          message={
            list.accessLost?.status === 404
              ? "Security events are not available."
              : refused
                ? "Only administrators can review security events. Check your access, then try again."
                : firstPage !== null
                  ? "Security events could not be refreshed. The previous results for these filters are still shown."
                  : "Security events could not be loaded. Try again."
          }
          reference={refused ? null : apiErrorReference(events.error)}
          retrying={refreshing}
          disabled={pending || invalid}
          onRetry={() => void refresh(true)}
        />
      ) : null}
      {invalid ? (
        <p className="text-muted-foreground text-sm">
          Check the filter values to review security events.
        </p>
      ) : (
        <LoadingRegion
          loading={!refused && events.isPending}
          label="Loading security events…"
          skeleton={<SecurityEventsTableSkeleton />}
          className="manage-fill"
        >
          {!refused && firstPage !== null && visibleItems.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyTitle>
                  {narrowed
                    ? "No security events match these filters"
                    : "No security events recorded"}
                </EmptyTitle>
                <EmptyDescription>
                  {narrowed
                    ? "Change or clear the filters to review other recorded events."
                    : "Recorded security activity will appear here. Use Refresh to check for new events."}
                </EmptyDescription>
              </EmptyHeader>
              {narrowed ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  {...clearsFiltersProps}
                  onClick={() => {
                    setFilters(initialFilters);
                    setFilterResetKey((key) => key + 1);
                    people.onSearchChange("");
                  }}
                  aria-label="Clear event filters"
                >
                  Clear search and filters
                </Button>
              ) : null}
            </Empty>
          ) : !refused && firstPage !== null ? (
            <DataTableCard className="manage-fill overflow-clip">
              {list.hasUpdates ? (
                <InfiniteListUpdates onRefresh={() => void list.refresh()} />
              ) : null}
              <div ref={setScrollContainer} className="manage-scroll">
                <div
                  aria-hidden="true"
                  className="bg-card text-muted-foreground sticky top-0 z-10 hidden h-9 grid-cols-[10rem_minmax(0,1fr)_7rem] items-center gap-3 border-b px-3 text-xs font-medium md:grid"
                >
                  <span>When</span>
                  <span>What happened</span>
                  <span>Outcome</span>
                </div>
                <SecurityEventRows
                  rows={visibleItems}
                  detailId={detail?.id ?? null}
                  pendingFocusId={pendingFocusId}
                  names={names}
                  displayRegion={displayRegion}
                  wide={wide}
                  scrollElement={wide ? scrollContainer : null}
                  scrollToIndexRef={scrollToIndexRef}
                  onOpen={(eventId, opener) => void loadDetail(eventId, opener)}
                  onRenderedIdsChange={setRenderedIds}
                />
                {listEnd}
              </div>
              <InfiniteListFooter
                total={list.total}
                totalIsCapped={list.totalIsCapped}
                one="event"
                many="events"
                showBackToTop={list.showBackToTop}
                onBackToTop={list.backToTop}
              />
            </DataTableCard>
          ) : null}
        </LoadingRegion>
      )}
      <Sheet
        open={Boolean(detail) && !refused}
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
      >
        <SheetContent
          className="slim-ui flex w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[min(92vw,32rem)]"
          finalFocus={() =>
            detailOpener.current?.isConnected
              ? detailOpener.current
              : fallbackFocus.current
          }
        >
          <SheetHeader className="shrink-0 border-b p-5 pr-16">
            <SheetTitle className="text-lg">Security event details</SheetTitle>
            <SheetDescription>
              What happened, when, and who it involved.
            </SheetDescription>
          </SheetHeader>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-3 right-3"
            aria-label="Close security event details"
            onClick={closeDetail}
          >
            <X aria-hidden="true" />
          </Button>
          <div className="min-h-0 flex-1 overflow-y-auto px-5">
            {detail?.status === "error" ? (
              <ReadError
                className="my-4"
                message="Details could not be loaded. Try again."
                reference={detail.reference}
                disabled={pending}
                onRetry={() => void loadDetail(detail.id)}
              />
            ) : (
              <LoadingRegion
                loading={detail?.status === "loading"}
                label="Loading event details…"
                skeleton={<SecurityEventFactsSkeleton />}
              >
                {selectedEvent ? (
                  <SecurityEventFacts
                    event={selectedEvent}
                    names={names}
                    region={displayRegion}
                    disabled={pending}
                    onPersonFilter={(person) => {
                      if (pending) return;
                      closeDetail();
                      changeFilters({ person });
                    }}
                  />
                ) : null}
              </LoadingRegion>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}

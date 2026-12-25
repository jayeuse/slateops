"use client";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { formatDateTime } from "../helpers/people";

import { LogOut, Monitor, Smartphone, UsersRound } from "lucide-react";
import {
  Fragment,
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
import { ReadError } from "@/components/ui/read-error";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import { SessionsTableSkeleton } from "./table-skeleton";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Card, CardContent } from "@/components/ui/card";
import {
  DataTableHeader,
  type DataTableColumn,
} from "@/components/ui/data-table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { ApiError } from "@/lib/api";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";
import { tintRowClassName } from "../../shared/components/row-open-button";
import { sessionDetail, sessionDeviceWords } from "../helpers/security-policy";
import {
  defaultAccessSessionsRequest,
  listAccessSessions,
  sessionDeviceSchema,
  type AccessAdminSession,
  type AccessAdminSessions,
  type AccessSessionsRequest,
} from "../adapters/security-api";

type SessionSort = "activity" | "person-asc" | "person-desc";

const SESSION_SORT_OPTIONS: readonly {
  value: SessionSort;
  label: string;
}[] = [
  { value: "activity", label: "Last refreshed (newest)" },
  { value: "person-asc", label: "Person (A–Z)" },
  { value: "person-desc", label: "Person (Z–A)" },
];

const SESSION_STATUS_OPTIONS: readonly {
  value: AccessSessionsRequest["status"];
  label: string;
}[] = [
  { value: "all", label: "Any status" },
  { value: "current", label: "Current session" },
  { value: "remote", label: "Other device" },
];

const mdQuery = "(min-width: 48rem)";
const fullQuery = "(min-width: 80rem)";
function subscribeQuery(media: string) {
  return (notify: () => void) => {
    const query = window.matchMedia(media);
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  };
}
const subscribeMd = subscribeQuery(mdQuery);
const subscribeFull = subscribeQuery(fullQuery);

const getSessionId = (session: AccessAdminSession) => session.id;

export type SecuritySessionListActions = {
  removeSession: (sessionId: string) => void;
  refreshSessions: () => Promise<void>;
  getPendingFocusElement: () => HTMLElement | null;
  getHeadingElement: () => HTMLElement | null;
};

type SecurityPanelProps = {
  sessions:
    | { status: "loading" }
    | {
        status: "error";
        message: string;
        /** The failed read's request ID; a refusal has none (D1.4). */
        reference?: string;
        page?: AccessAdminSessions;
      }
    | { status: "ready"; page: AccessAdminSessions };
  firstPageError: unknown;
  readAt: number;
  enabled: boolean;
  onRefresh: () => Promise<void>;
  onAccessLost: (error: ApiError) => void;
  listActionsRef?: RefObject<SecuritySessionListActions | null>;
  request: AccessSessionsRequest;
  onRequestChange: (request: AccessSessionsRequest) => void;
  onRetry: () => void;
  actions: {
    endAllRemoteSessions: (event: MouseEvent<HTMLElement>) => void;
    endSession: (
      session: AccessAdminSession,
      event: MouseEvent<HTMLElement>,
    ) => void;
  };
};

/** Unique per row: "End session for Eli, Mobile Chrome". */
function endSessionName(session: AccessAdminSession) {
  return `End session for ${session.person_name}, ${sessionDeviceWords(session)}`;
}

type SessionFilterKey = "status" | "device";

function SessionsDesktopTable({
  columns,
  rows,
  total,
  totalIsCapped,
  pendingFocusId,
  scrollElement,
  scrollToIndexRef,
}: {
  columns: readonly DataTableColumn<AccessAdminSession>[];
  rows: readonly AccessAdminSession[];
  total: number | null;
  totalIsCapped: boolean;
  pendingFocusId: string | null;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getSessionId,
    scrollElement,
    containerRef: bodyRef,
    rowSelector: "tr[data-index]",
    initialEstimate: 40,
    retainedIds: [pendingFocusId],
    scrollToIndexRef,
  });

  return (
    <table
      data-slot="table"
      aria-label="Sessions"
      aria-rowcount={
        windowRows.virtualized
          ? totalIsCapped
            ? -1
            : (total ?? rows.length) + 1
          : undefined
      }
      className="w-full table-fixed caption-bottom text-sm"
      {...windowRows.focusProps}
    >
      <DataTableHeader columns={columns} />
      <TableBody ref={bodyRef}>
        {windowRows.virtualItems.map((item, position) => {
          const gap = windowRows.gapBefore(position);
          const session = rows[item.index]!;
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
                    colSpan={columns.length}
                    className="p-0"
                    style={{ height: gap }}
                  />
                </tr>
              ) : null}
              <TableRow
                ref={windowRows.measureElement}
                data-index={item.index}
                data-session-id={session.id}
                tabIndex={-1}
                aria-rowindex={
                  windowRows.virtualized ? item.index + 2 : undefined
                }
                className={cn(
                  tintRowClassName,
                  "h-10 scroll-mb-16 outline-none xl:scroll-mb-0",
                )}
              >
                {columns.map((column) => (
                  <TableCell
                    key={column.id}
                    className="h-10 overflow-hidden px-3 py-0 align-middle whitespace-nowrap"
                  >
                    {column.cell(session)}
                  </TableCell>
                ))}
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
              colSpan={columns.length}
              className="p-0"
              style={{ height: windowRows.trailing }}
            />
          </tr>
        ) : null}
      </TableBody>
    </table>
  );
}

function SessionsMobileList({
  rows,
  pendingFocusId,
  endReason,
  refreshedAt,
  onEndSession,
  scrollElement,
  scrollToIndexRef,
}: {
  rows: readonly AccessAdminSession[];
  pendingFocusId: string | null;
  endReason: string | null;
  refreshedAt: (value: string) => string;
  onEndSession: (
    session: AccessAdminSession,
    event: MouseEvent<HTMLElement>,
  ) => void;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getSessionId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 56,
    retainedIds: [pendingFocusId],
    scrollToIndexRef,
  });

  return (
    <ul
      ref={listRef}
      aria-label="Sessions"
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
        const session = rows[item.index]!;
        const DeviceIcon = session.device === "Mobile" ? Smartphone : Monitor;
        return (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-session-id={session.id}
            tabIndex={-1}
            title={`Last refreshed ${refreshedAt(session.refreshed_at)}`}
            style={
              windowRows.virtualized
                ? {
                    transform: `translateY(${item.start - windowRows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              "flex min-h-14 w-full min-w-0 scroll-mb-16 items-center gap-3 py-2 pr-1 pl-3 outline-none xl:scroll-mb-0",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 border-b",
            )}
          >
            <DeviceIcon
              aria-hidden="true"
              className="text-muted-foreground size-6 shrink-0"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {session.person_name}
              </span>
              {/* The device line wraps rather than cut the
                  sign-in address. */}
              <span className="text-muted-foreground block text-xs wrap-anywhere">
                {sessionDetail(session)}
              </span>
              <span className="sr-only">
                Last refreshed{" "}
                <time dateTime={session.refreshed_at}>
                  {refreshedAt(session.refreshed_at)}
                </time>
              </span>
            </span>
            {/* Phones name only the current session; every
                other row is another device. */}
            {session.current ? (
              <span className="inline-flex shrink-0 items-center gap-2 text-sm">
                <span
                  aria-hidden="true"
                  className="bg-flow size-2 shrink-0 rounded-full"
                />
                Current session
              </span>
            ) : null}
            {session.current ? (
              <span
                aria-hidden="true"
                className="inline-block size-11 shrink-0"
              />
            ) : (
              <DisabledReason reason={endReason}>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-w-11 shrink-0 px-2"
                  aria-label={endSessionName(session)}
                  onClick={(event) => onEndSession(session, event)}
                >
                  End
                </Button>
              </DisabledReason>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SecurityPanel({
  sessions,
  firstPageError,
  readAt,
  enabled,
  onRefresh,
  onAccessLost,
  listActionsRef,
  request,
  onRequestChange,
  onRetry,
  actions,
}: SecurityPanelProps) {
  const region = useWorkspaceDisplayRegion();
  const searchId = useId();
  const [openFilter, setOpenFilter] = useState<SessionFilterKey | null>(null);
  const wide = useFilterBarWideScreen();
  const md = useSyncExternalStore(
    subscribeMd,
    () => window.matchMedia(mdQuery).matches,
    () => true,
  );
  const full = useSyncExternalStore(
    subscribeFull,
    () => window.matchMedia(fullQuery).matches,
    () => false,
  );
  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocusIdRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [desktopContainer, setDesktopContainer] = useState<HTMLElement | null>(
    null,
  );
  const [frameScrollElement, setFrameScrollElement] =
    useState<HTMLElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);

  useLayoutEffect(() => {
    searchInputRef.current = document.getElementById(searchId);
    setFrameScrollElement(
      rootRef.current?.closest<HTMLElement>(".access-ui") ?? null,
    );
  }, [searchId]);

  const scrollElement = full ? desktopContainer : frameScrollElement;
  const response = sessions.status === "loading" ? undefined : sessions.page;
  const resetKey = useMemo(
    () => JSON.stringify({ ...request, limit: undefined, offset: undefined }),
    [request],
  );
  const firstPage = useMemo<InfinitePage<AccessAdminSession> | null>(() => {
    if (!response) return null;
    return {
      items: response.items,
      hasMore: response.pagination.has_more,
      nextOffset: response.pagination.offset + response.pagination.count,
      total: response.pagination.total,
      totalIsCapped: response.pagination.total_is_capped,
    };
  }, [response]);

  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AccessAdminSession>> => {
      const next = await listAccessSessions(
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

  const handleFocusItem = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);

  const list = useInfiniteList({
    resetKey,
    firstPage,
    firstPageError,
    readAt,
    getId: getSessionId,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More sessions could not be loaded.",
    onRefresh,
    onAccessLost,
    scrollElement,
    enabled,
    onFocusItem: handleFocusItem,
    focusTopRef: searchInputRef,
  });

  const resetKeyRef = useRef(resetKey);
  const itemsRef = useRef(list.items);
  useLayoutEffect(() => {
    resetKeyRef.current = resetKey;
    itemsRef.current = list.items;
  });

  useLayoutEffect(() => {
    pendingFocusIdRef.current = pendingFocusId;
  }, [pendingFocusId]);

  useLayoutEffect(() => {
    if (!listActionsRef) return;
    listActionsRef.current = {
      removeSession: (sessionId: string) => {
        const current = itemsRef.current;
        const index = current.findIndex((item) => item.id === sessionId);
        const nextId =
          index >= 0
            ? (current[index + 1]?.id ?? current[index - 1]?.id ?? null)
            : null;
        pendingFocusIdRef.current = nextId;
        setPendingFocusId(nextId);
        list.removeItem(sessionId, resetKeyRef.current);
      },
      refreshSessions: () => list.refresh({ own: true }),
      getPendingFocusElement: () => {
        const targetId = pendingFocusIdRef.current;
        if (targetId) {
          const row = rootRef.current?.querySelector<HTMLElement>(
            `[data-session-id="${CSS.escape(targetId)}"]`,
          );
          if (row) return row.querySelector<HTMLElement>("button") ?? row;
        }
        return headingRef.current;
      },
      getHeadingElement: () => headingRef.current,
    };
    return () => {
      listActionsRef.current = null;
    };
  }, [list, listActionsRef]);

  useEffect(() => {
    if (!pendingFocusId || list.items.length === 0) return;
    if (document.querySelector('[role="alertdialog"]')) return;
    const row = rootRef.current?.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(pendingFocusId)}"]`,
    );
    if (!row) return;
    (row.querySelector<HTMLElement>("button") ?? row).focus({
      preventScroll: true,
    });
    setPendingFocusId(null);
  }, [list.items.length, pendingFocusId]);

  const refused = Boolean(list.accessLost);
  const visibleItems = refused ? [] : list.items;
  const visibleTotal = refused ? 0 : (list.total ?? 0);
  // A row's End waits for a current list (the Four Moments Rule).
  const endReason =
    sessions.status === "ready" && !refused
      ? null
      : sessions.status === "loading" && !refused
        ? "Loading sessions…"
        : "Load the sessions again first.";
  const sort: SessionSort =
    request.sort_by === "refreshed_at"
      ? "activity"
      : request.sort_order === "asc"
        ? "person-asc"
        : "person-desc";
  const filtered =
    request.search.trim() !== "" ||
    request.status !== "all" ||
    request.device !== "all";
  const hasRemoteSessions =
    sessions.status === "ready" &&
    !refused &&
    (filtered ||
      visibleTotal > visibleItems.filter((session) => session.current).length);
  function changeRequest(change: Partial<AccessSessionsRequest>) {
    onRequestChange({ ...request, ...change, offset: 0 });
  }
  function clearFilters() {
    onRequestChange({ ...defaultAccessSessionsRequest, limit: FULL_PAGE_SIZE });
  }
  const statusActive = request.status !== "all";
  const deviceActive = request.device !== "all";
  const statusSummary = statusActive
    ? (SESSION_STATUS_OPTIONS.find((option) => option.value === request.status)
        ?.label ?? request.status)
    : "Any";
  const deviceSummary = deviceActive ? request.device : "Any";
  const isActive = (key: SessionFilterKey) =>
    key === "status" ? statusActive : deviceActive;
  const firstInactivePinned =
    (["status", "device"] as const).find((key) => !isActive(key)) ?? null;
  const visibleFilters = wide
    ? (["status", "device"] as const)
    : (["status", "device"] as const).filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowFilters = wide
    ? []
    : (["status", "device"] as const).filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
  const addItems: FilterBarAddItem[] = overflowFilters.map((key) => ({
    key,
    label: key === "status" ? "Status" : "Device",
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount =
    (statusActive ? 1 : 0) +
    (deviceActive ? 1 : 0) +
    (request.search.trim() ? 1 : 0);
  const renderFilter = (key: SessionFilterKey) => {
    const active = isActive(key);
    return (
      <FilterChip
        key={key}
        label={key === "status" ? "Status" : "Device"}
        summary={key === "status" ? statusSummary : deviceSummary}
        active={active}
        open={openFilter === key}
        onOpenChange={(open) => setOpenFilter(open ? key : null)}
        onRemove={
          active
            ? () => {
                setOpenFilter(null);
                changeRequest(
                  key === "status" ? { status: "all" } : { device: "all" },
                );
              }
            : undefined
        }
      >
        {key === "status" ? (
          <ChoiceFilterList
            idPrefix="session-status"
            mode="single"
            availableHeight
            ariaLabel="Status"
            selectedIds={[request.status]}
            options={SESSION_STATUS_OPTIONS.map((option) => ({
              id: option.value,
              label: option.label,
            }))}
            onSelect={(optionId) => {
              const next = SESSION_STATUS_OPTIONS.find(
                (option) => option.value === optionId,
              );
              if (next) changeRequest({ status: next.value });
            }}
          />
        ) : (
          <ChoiceFilterList
            idPrefix="session-device"
            mode="single"
            availableHeight
            ariaLabel="Device"
            selectedIds={[request.device]}
            options={[
              { id: "all", label: "Any device" },
              ...sessionDeviceSchema.options.map((device) => ({
                id: device,
                label: device,
              })),
            ]}
            onSelect={(optionId) => {
              const device = sessionDeviceSchema.options.find(
                (option) => option === optionId,
              );
              if (optionId === "all") changeRequest({ device: "all" });
              else if (device) changeRequest({ device });
            }}
          />
        )}
      </FilterChip>
    );
  };
  function refreshedAt(value: string) {
    return formatDateTime(value, region);
  }

  // The session row grammar: one 40px line from 1280px, with the person,
  // device and sign-in address together, a dot and a word for status, and a
  // ghost verb for the row action.
  const columns: DataTableColumn<AccessAdminSession>[] = [
    {
      id: "person-device",
      header: "Person & device",
      cell: (session) => {
        const DeviceIcon = session.device === "Mobile" ? Smartphone : Monitor;
        const detail = sessionDetail(session);
        return (
          <span className="flex min-w-0 items-center gap-2">
            <DeviceIcon
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0"
            />
            <span className="max-w-[45%] shrink-0 truncate font-medium">
              {session.person_name}
            </span>
            <span className="text-muted-foreground truncate" title={detail}>
              {detail}
            </span>
          </span>
        );
      },
    },
    {
      id: "last-refreshed",
      header: "Last refreshed",
      width: "w-52",
      cell: (session) => (
        <time
          dateTime={session.refreshed_at}
          className="text-muted-foreground tabular-nums"
        >
          {refreshedAt(session.refreshed_at)}
        </time>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "w-40",
      cell: (session) => (
        <span className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className={
              session.current
                ? "bg-flow size-2 shrink-0 rounded-full"
                : "size-2 shrink-0 rounded-full bg-[var(--rule-strong)]"
            }
          />
          {session.current ? "Current session" : "Other device"}
        </span>
      ),
    },
    {
      id: "action",
      header: "Action",
      width: "w-24",
      cell: (session) =>
        session.current ? (
          <span className="text-muted-foreground">
            <span aria-hidden="true">—</span>
            <span className="sr-only">Current session is protected</span>
          </span>
        ) : (
          <DisabledReason reason={endReason}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="relative z-10 px-2"
              aria-label={endSessionName(session)}
              onClick={(event) => actions.endSession(session, event)}
            >
              End
            </Button>
          </DisabledReason>
        ),
    },
  ];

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
      ref={rootRef}
      className="access-fill flex min-w-0 flex-col gap-4"
      aria-labelledby="manage-sessions-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            data-slot="section-title"
            id="manage-sessions-heading"
            className="text-xl font-semibold tracking-tight outline-none"
          >
            Sessions
          </h2>
          <p className="text-muted-foreground mt-1 text-sm">
            Review signed-in devices across your organization.
          </p>
        </div>
        <DisabledReason
          reason={
            hasRemoteSessions
              ? null
              : (endReason ?? "No remote sessions to end.")
          }
        >
          {/* Incident response: a quiet button in danger ink, whose
              confirmation states the count. */}
          <Button
            type="button"
            variant="outline"
            className="text-danger-text border-danger-rule"
            onClick={actions.endAllRemoteSessions}
          >
            <LogOut data-icon="inline-start" /> End all remote sessions
          </Button>
        </DisabledReason>
      </div>

      <FilterBar
        label="Search sessions controls"
        search={{
          id: searchId,
          label: "Search sessions",
          placeholder: "Person, device or browser",
          value: request.search,
          onChange: (value) => changeRequest({ search: value }),
        }}
        addFilter={addItems.length > 0 ? { items: addItems } : null}
        onClearAll={
          clearableCount > 1
            ? () => {
                setOpenFilter(null);
                changeRequest({ search: "", status: "all", device: "all" });
              }
            : null
        }
        sort={{
          value: sort,
          ariaLabel: "Sort sessions",
          options: SESSION_SORT_OPTIONS,
          onChange: (value) => {
            changeRequest({
              sort_by: value === "activity" ? "refreshed_at" : "person_name",
              sort_order: value === "person-asc" ? "asc" : "desc",
            });
          },
        }}
      >
        {visibleFilters.map(renderFilter)}
      </FilterBar>

      {sessions.status === "error" || refused ? (
        <ReadError
          message={
            list.accessLost?.status === 404
              ? "Sessions are not available."
              : sessions.status === "error"
                ? sessions.message
                : "Only administrators can review sessions."
          }
          reference={
            refused
              ? undefined
              : sessions.status === "error"
                ? sessions.reference
                : undefined
          }
          onRetry={onRetry}
        />
      ) : null}
      <LoadingRegion
        loading={sessions.status === "loading" && !refused}
        label="Loading sessions…"
        skeleton={<SessionsTableSkeleton />}
        className="access-fill"
      >
        {!refused && firstPage !== null ? (
          <Card
            aria-label="Active sessions"
            className="access-fill rounded-container w-full min-w-0 overflow-clip"
          >
            {list.hasUpdates ? (
              <InfiniteListUpdates onRefresh={() => void list.refresh()} />
            ) : null}
            <CardContent className="access-fill min-w-0 p-0">
              {visibleItems.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UsersRound aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>No sessions match these filters</EmptyTitle>
                    <EmptyDescription>
                      Try another name, device, or status.
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                </Empty>
              ) : md ? (
                <div className="access-fill access-scroll-table min-w-0">
                  <div
                    ref={setDesktopContainer}
                    data-slot="table-container"
                    className="relative w-full overflow-x-auto"
                  >
                    <SessionsDesktopTable
                      columns={columns}
                      rows={visibleItems}
                      total={list.total}
                      totalIsCapped={list.totalIsCapped}
                      pendingFocusId={pendingFocusId}
                      scrollElement={scrollElement}
                      scrollToIndexRef={scrollToIndexRef}
                    />
                    {listEnd}
                  </div>
                </div>
              ) : (
                <>
                  <SessionsMobileList
                    rows={visibleItems}
                    pendingFocusId={pendingFocusId}
                    endReason={endReason}
                    refreshedAt={refreshedAt}
                    onEndSession={actions.endSession}
                    scrollElement={scrollElement}
                    scrollToIndexRef={scrollToIndexRef}
                  />
                  {listEnd}
                </>
              )}
            </CardContent>
            {visibleItems.length > 0 ? (
              <InfiniteListFooter
                total={list.total}
                totalIsCapped={list.totalIsCapped}
                one="session"
                many="sessions"
                showBackToTop={list.showBackToTop}
                onBackToTop={list.backToTop}
              />
            ) : null}
          </Card>
        ) : null}
      </LoadingRegion>
    </section>
  );
}

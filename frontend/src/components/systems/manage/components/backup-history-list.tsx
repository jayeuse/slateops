"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { FULL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";

import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import {
  backupStateLabels,
  listManageBackups,
  type ManageBackupRun,
  type ManageBackupsRequest,
} from "../adapters/backup-api";
import { backupRunStatus } from "../domain/backup-rules";
import { tintRowClassName } from "../../shared/components/row-open-button";
import { StatusWord } from "@/components/ui/status-word";
import { formatBackupTime, useWorkspaceRegion } from "./backup-time";
import { useBackupPause } from "./backup-pause-note";
import { BackupHistorySkeleton } from "./manage-loading-skeletons";
import { manageKeys } from "../adapters/manage-queries";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { recordListDenial } from "../../openview/adapters/openview-queries";

// The list pane of Backup history (MD8, N20): the shared FilterBar (search,
// Status, Source and Installation chips, Clear all from two items, and Sort),
// then 40px rows of a status dot and word, the name and the requested time.
// Rows load as the reader scrolls; the footer holds the total and Back to top.

const SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name", label: "Name" },
] as const;
type BackupOrder = (typeof SORT_OPTIONS)[number]["value"];

const STATUS_FILTERS: readonly {
  id: ManageBackupsRequest["state"];
  label: string;
}[] = [
  { id: "all", label: "All" },
  ...(Object.keys(backupStateLabels) as ManageBackupRun["state"][]).map(
    (state) => ({ id: state, label: backupStateLabels[state] }),
  ),
];

const SOURCE_OPTIONS = [
  { id: "all", label: "Any source" },
  { id: "manual", label: "Manual" },
  { id: "scheduled", label: "Automatic" },
] as const;
const INSTALLATION_OPTIONS = [
  { id: "all", label: "Any installation" },
  { id: "current", label: "Current" },
  { id: "previous", label: "Previous" },
] as const;

type BackupFilterKey = "status" | "source" | "installation";

const filterLabels: Record<BackupFilterKey, string> = {
  status: "Status",
  source: "Source",
  installation: "Installation",
};

export type BackupListBody = "none" | "rows" | "empty" | "no-match" | "no-page";

const getBackupId = (run: ManageBackupRun) => run.id;

const DESKTOP_QUERY = "(min-width: 80rem)";

function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );
}

export function BackupHistoryList({
  onListElement,
  headingRef,
  hidden,
  phone,
  runs,
  total,
  totalIsCapped,
  hasMore,
  loading,
  failure,
  failureReference,
  onRetry,
  selectedId,
  request,
  onRequestChange,
  paged,
  readAt,
  firstPageError,
  resetToken = 0,
  onAccessLost,
  onRefresh,
  onOpen,
}: {
  onListElement?: (node: HTMLOListElement | null) => void;
  headingRef: Ref<HTMLHeadingElement>;
  /** On phones the list hides while a backup's detail shows. */
  hidden: boolean;
  phone: boolean;
  runs: readonly ManageBackupRun[];
  total: number;
  /** The server capped `total` at 10,000 (U1 to U5). */
  totalIsCapped?: boolean;
  /** Whether the server has backups after this page (U6). */
  hasMore?: boolean;
  /** Kept for the parent's body state; the list derives its own from rows. */
  body: BackupListBody;
  loading: boolean;
  failure: "denied" | "unavailable" | null;
  /** The failed history read's request ID, shown as its error reference. */
  failureReference?: string;
  onRetry: () => void;
  selectedId: string | undefined;
  request: ManageBackupsRequest;
  onRequestChange: (next: Partial<ManageBackupsRequest>) => void;
  /** The page footer shows once a page has been read. */
  paged: boolean;
  /** The successful first-page read's stamp. */
  readAt: number;
  /** The first page's error, so an access refusal clears every loaded row. */
  firstPageError: unknown;
  /** Bumped when an own command adds a row that starts again at the top. */
  resetToken?: number;
  /** Called when any read fails with 401, 403, or 404. */
  onAccessLost?: () => void;
  /** Re-reads page 1 when the reader chooses Refresh. */
  onRefresh?: () => Promise<void>;
  onOpen: (run: ManageBackupRun) => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const pause = useBackupPause();
  const id = useId();
  const region = useWorkspaceRegion();
  const client = useQueryClient();
  const viewerId = useVerifiedWorkspaceUserId();
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const suspended = useWorkspaceInteractionSuspended();
  const wide = useFilterBarWideScreen();
  const [openFilter, setOpenFilter] = useState<BackupFilterKey | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const focusTopRef = useRef<HTMLElement | null>(null);
  const olRef = useRef<HTMLOListElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const setOlRef = useCallback(
    (node: HTMLOListElement | null) => {
      olRef.current = node;
      onListElement?.(node);
    },
    [onListElement],
  );
  const desktop = useDesktop();
  useLayoutEffect(() => {
    focusTopRef.current =
      rootRef.current?.querySelector<HTMLElement>('input[type="search"]') ??
      rootRef.current?.querySelector<HTMLElement>("h2") ??
      null;
  });

  const requestRef = useRef(request);
  useLayoutEffect(() => {
    requestRef.current = request;
  });
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        search: request.search,
        state: request.state,
        provenance: request.provenance,
        installation: request.installation,
        sort_by: request.sort_by,
        sort_order: request.sort_order,
        viewerId,
        organizationId,
        resetToken,
        failure,
      }),
    [
      failure,
      organizationId,
      request.installation,
      request.provenance,
      request.search,
      request.sort_by,
      request.sort_order,
      request.state,
      resetToken,
      viewerId,
    ],
  );
  const firstPage = useMemo<InfinitePage<ManageBackupRun> | null>(
    () =>
      paged && readAt > 0
        ? {
            items: runs,
            hasMore: Boolean(hasMore),
            nextOffset: runs.length,
            total,
            totalIsCapped: Boolean(totalIsCapped),
          }
        : null,
    [hasMore, paged, readAt, runs, total, totalIsCapped],
  );
  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<ManageBackupRun>> => {
      const next = await listManageBackups(
        { ...requestRef.current, limit: FULL_PAGE_SIZE, offset },
        signal,
      );
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.has_more,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.total_is_capped,
      };
    },
    [],
  );
  const handleAccessLost = useCallback(
    (error: Parameters<typeof recordListDenial>[2]) => {
      recordListDenial(client, [manageKeys.backups()], error);
      onAccessLost?.();
    },
    [client, onAccessLost],
  );
  const explicitRefreshRef = useRef(false);
  const refreshPageOne = useCallback(async () => {
    if (explicitRefreshRef.current && onRefresh) await onRefresh();
  }, [onRefresh]);
  const handleFocusItem = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);
  const list = useInfiniteList<ManageBackupRun>({
    resetKey,
    firstPage,
    firstPageError,
    readAt,
    getId: getBackupId,
    loadPage: loadNextPage,
    loadErrorMessage: "More backups could not be loaded.",
    onRefresh: refreshPageOne,
    onAccessLost: handleAccessLost,
    scrollElement: desktop ? scrollContainer : null,
    enabled: !hidden && !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef,
  });
  const refreshHistory = useCallback(() => {
    explicitRefreshRef.current = true;
    void list.refresh().finally(() => {
      explicitRefreshRef.current = false;
    });
  }, [list]);

  useEffect(() => {
    if (!pendingFocusId) return;
    const button = rootRef.current?.querySelector<HTMLElement>(
      `[data-backup-id="${CSS.escape(pendingFocusId)}"] button`,
    );
    if (!button) return;
    button.focus();
    setPendingFocusId(null);
  }, [list.items, pendingFocusId]);
  const windowRows = useInfiniteRows({
    items: list.items,
    getId: getBackupId,
    scrollElement: desktop ? scrollContainer : null,
    containerRef: olRef,
    rowSelector: "li[data-index]",
    initialEstimate: phone ? 56 : 40,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
  });

  // The controller's page-1 query refetches on backup_runs events; this list
  // only announces the change and freezes the rows while scrolled down.
  const notifyUpdateRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyUpdateRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" && event.entity === "backup_runs")
        )
          void notifyUpdateRef.current({ ownable: false });
      },
      () => {
        if (!subscribing) void notifyUpdateRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);

  const order: BackupOrder =
    request.sort_by === "name"
      ? "name"
      : request.sort_order === "asc"
        ? "oldest"
        : "newest";
  const pinnedKeys: readonly BackupFilterKey[] = [
    "status",
    "source",
    "installation",
  ];
  const isActive = (key: BackupFilterKey) => {
    switch (key) {
      case "status":
        return request.state !== "all";
      case "source":
        return request.provenance !== "all";
      case "installation":
        return request.installation !== "all";
    }
  };
  const summaryFor = (key: BackupFilterKey) => {
    switch (key) {
      case "status":
        return request.state === "all"
          ? "All"
          : (STATUS_FILTERS.find((option) => option.id === request.state)
              ?.label ?? request.state);
      case "source":
        return request.provenance === "all"
          ? "Any"
          : (SOURCE_OPTIONS.find((option) => option.id === request.provenance)
              ?.label ?? request.provenance);
      case "installation":
        return request.installation === "all"
          ? "Any"
          : (INSTALLATION_OPTIONS.find(
              (option) => option.id === request.installation,
            )?.label ?? request.installation);
    }
  };
  const firstInactivePinned = pinnedKeys.find((key) => !isActive(key)) ?? null;
  const visibleKeys = wide
    ? pinnedKeys
    : pinnedKeys.filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowKeys = wide
    ? []
    : pinnedKeys.filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
  const addItems: FilterBarAddItem[] = overflowKeys.map((key) => ({
    key,
    label: filterLabels[key],
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount =
    (request.search.trim() ? 1 : 0) +
    (request.state !== "all" ? 1 : 0) +
    (request.provenance !== "all" ? 1 : 0) +
    (request.installation !== "all" ? 1 : 0);
  const filtered = clearableCount > 0;
  const emptyKind = filtered
    ? "No backups match these filters"
    : list.total !== null && list.total > 0
      ? "No backups on this page"
      : "No backups yet";

  return (
    <section
      ref={rootRef}
      aria-labelledby={`${id}-title`}
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-clip border xl:min-h-0",
        hidden && "hidden",
      )}
    >
      <div className="border-border flex min-h-12 items-center gap-2 border-b px-4 py-2">
        <h2
          ref={headingRef}
          id={`${id}-title`}
          tabIndex={-1}
          data-slot="section-title"
          className="focus-visible:outline-ring font-semibold focus-visible:outline-2"
        >
          History
        </h2>
      </div>
      <div className="border-border min-w-0 border-b p-3">
        <FilterBar
          label="Search backups controls"
          search={{
            id: `${id}-search`,
            label: "Search backups",
            placeholder: "Search backup history...",
            value: request.search,
            onChange: (search) => onRequestChange({ search }),
          }}
          addFilter={
            addItems.length > 0
              ? { items: addItems, ariaLabel: "Add filter" }
              : null
          }
          onClearAll={
            clearableCount > 1
              ? () => {
                  setOpenFilter(null);
                  onRequestChange({
                    search: "",
                    state: "all",
                    provenance: "all",
                    installation: "all",
                  });
                }
              : null
          }
          sort={{
            value: order,
            label: "Sort",
            ariaLabel: "Sort backups",
            options: SORT_OPTIONS,
            onChange: (value) =>
              onRequestChange({
                sort_by: value === "name" ? "name" : "requested_at",
                sort_order:
                  value === "oldest" || value === "name" ? "asc" : "desc",
              }),
          }}
        >
          {visibleKeys.map((key) => {
            const active = isActive(key);
            return (
              <FilterChip
                key={key}
                label={filterLabels[key]}
                summary={summaryFor(key)}
                active={active}
                open={openFilter === key}
                onOpenChange={(open) => setOpenFilter(open ? key : null)}
                onRemove={
                  active
                    ? () => {
                        setOpenFilter(null);
                        onRequestChange(
                          key === "status"
                            ? { state: "all" }
                            : key === "source"
                              ? { provenance: "all" }
                              : { installation: "all" },
                        );
                      }
                    : undefined
                }
              >
                {key === "status" ? (
                  <ChoiceFilterList
                    idPrefix="backups-status"
                    mode="single"
                    availableHeight
                    ariaLabel="Status"
                    selectedIds={[request.state]}
                    options={STATUS_FILTERS}
                    onSelect={(optionId) => {
                      const next = STATUS_FILTERS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ state: next.id });
                    }}
                  />
                ) : key === "source" ? (
                  <ChoiceFilterList
                    idPrefix="backups-source"
                    mode="single"
                    availableHeight
                    ariaLabel="Source"
                    selectedIds={[request.provenance]}
                    options={SOURCE_OPTIONS}
                    onSelect={(optionId) => {
                      const next = SOURCE_OPTIONS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ provenance: next.id });
                    }}
                  />
                ) : (
                  <ChoiceFilterList
                    idPrefix="backups-installation"
                    mode="single"
                    availableHeight
                    ariaLabel="Installation"
                    selectedIds={[request.installation]}
                    options={INSTALLATION_OPTIONS}
                    onSelect={(optionId) => {
                      const next = INSTALLATION_OPTIONS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ installation: next.id });
                    }}
                  />
                )}
              </FilterChip>
            );
          })}
        </FilterBar>
      </div>

      {!failure && list.hasUpdates ? (
        <InfiniteListUpdates onRefresh={refreshHistory} />
      ) : null}

      <div
        ref={setScrollContainer}
        data-history-scroll=""
        className="relative min-h-0 min-w-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-auto"
      >
        {loading ? (
          <>
            <span role="status" className="sr-only">
              Loading backup history…
            </span>
            <BackupHistorySkeleton />
          </>
        ) : null}
        {failure && failure !== "denied" && pause ? (
          <p className="text-muted-foreground px-4 py-3 text-sm">
            The backup history comes back when the backup finishes.
          </p>
        ) : failure ? (
          <ReadError
            message={
              failure === "denied"
                ? "Only the installation owner can review backups."
                : "Backup history could not be loaded."
            }
            reference={failure === "denied" ? null : failureReference}
            onRetry={onRetry}
            className="m-3"
          />
        ) : null}
        {!failure && paged && !loading ? (
          list.items.length > 0 ? (
            <ol
              ref={setOlRef}
              aria-label="Backup history"
              className={cn("min-w-0", windowRows.virtualized && "relative")}
              style={
                windowRows.virtualized
                  ? { height: windowRows.totalSize }
                  : undefined
              }
              {...windowRows.focusProps}
            >
              {windowRows.virtualItems.map((item) => {
                const run = list.items[item.index]!;
                return (
                  <li
                    key={item.key}
                    ref={windowRows.measureElement}
                    data-index={item.index}
                    data-backup-id={run.id}
                    style={
                      windowRows.virtualized
                        ? {
                            transform: `translateY(${item.start - windowRows.margin}px)`,
                          }
                        : undefined
                    }
                    className={cn(
                      windowRows.virtualized && "absolute top-0 left-0 w-full",
                    )}
                  >
                    <BackupRow
                      run={run}
                      time={formatBackupTime(run.requested_at, region)}
                      selected={run.id === selectedId}
                      phone={phone}
                      onOpen={onOpen}
                    />
                  </li>
                );
              })}
            </ol>
          ) : (
            <Empty className="border-0 py-10">
              <EmptyHeader>
                <EmptyTitle>{emptyKind}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )
        ) : null}
        {!failure && paged && !loading ? (
          <InfiniteListEnd
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            error={list.error}
            loadedPages={list.loadedPages}
            itemCount={list.items.length}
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
            onRefresh={refreshHistory}
          />
        ) : null}
      </div>
      {paged && !failure ? (
        <InfiniteListFooter
          total={list.total}
          totalIsCapped={list.totalIsCapped}
          one="backup"
          many="backups"
          showBackToTop={list.showBackToTop}
          onBackToTop={list.backToTop}
        />
      ) : null}
    </section>
  );
}

function BackupRow({
  run,
  time,
  selected,
  phone,
  onOpen,
}: {
  run: ManageBackupRun;
  time: string;
  selected: boolean;
  phone: boolean;
  onOpen: (run: ManageBackupRun) => void;
}) {
  const metaId = useId();
  const { word } = backupRunStatus(run);
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={`Inspect ${run.name}`}
      aria-describedby={metaId}
      // The open backup is current, as in Sandbox History.
      aria-current={selected ? "true" : undefined}
      data-state={selected ? "selected" : undefined}
      className={cn(
        // One line per row, 40px from 1280px (DESIGN "Access rows"); two
        // lines on a phone. The open row is the tint only.
        "border-border grid h-auto w-full min-w-0 scroll-mb-16 items-center justify-normal gap-x-3 rounded-none border-b px-3 text-left font-normal whitespace-nowrap xl:scroll-mb-0",
        tintRowClassName,
        phone
          ? "min-h-14 grid-cols-[minmax(0,1fr)_auto] py-2"
          : "min-h-11 grid-cols-[7rem_minmax(0,1fr)_auto] py-0 xl:h-10 xl:min-h-10",
      )}
      onClick={() => onOpen(run)}
    >
      {phone ? (
        <>
          <span title={run.name} className="truncate font-medium">
            {run.name}
          </span>
          <StatusWord
            {...backupRunStatus(run)}
            className="text-sm font-normal"
          />
          <time
            dateTime={run.requested_at}
            className="text-muted-foreground col-span-2 truncate text-xs font-normal tabular-nums"
          >
            {time}
          </time>
        </>
      ) : (
        <>
          <StatusWord
            {...backupRunStatus(run)}
            className="text-sm font-normal"
          />
          <span title={run.name} className="truncate font-medium">
            {run.name}
          </span>
          <time
            dateTime={run.requested_at}
            className="text-muted-foreground text-sm font-normal tabular-nums"
          >
            {time}
          </time>
        </>
      )}
      <span id={metaId} className="sr-only">
        {`${word} · ${time}`}
      </span>
    </Button>
  );
}

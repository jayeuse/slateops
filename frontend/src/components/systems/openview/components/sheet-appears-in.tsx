"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Route } from "next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Link2,
  Lock,
  Sheet as SheetIcon,
  Trash2,
} from "lucide-react";

import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { Skeleton } from "@/components/ui/skeleton";
import { personCardOptions } from "@/components/profile/adapters/profile-queries";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { DEFAULT_OVERLAP, type InfinitePage } from "@/lib/infinite-list-state";

import { useOpenViewAccessDenied } from "../adapters/openview-access";
import {
  authMeOptions,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import {
  worksheetDetailOptions,
  worksheetKeys,
} from "../adapters/worksheet-queries";
import {
  listRecordAppearances,
  recordAppearancesOptions,
  type SheetAppearance,
} from "../adapters/worksheet-appears-api";
import {
  cellView,
  gridColumns,
  type GridColumn,
  type GridFormat,
  type SheetColumnType,
} from "../domain/sheet-grid";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import { sheetHref } from "./sheet-display";

// The record panel's Appears in (docs/specs/sheets.md N5, V7; Screens 6;
// SH-28): every row that links to this record in a sheet the viewer can
// see, read only. Each row opens to its values, as its sheet shows them, and
// to its sheet at that row. Loaded on first use of the Sheets tab. A
// `worksheets` event or a resync reads the first page again through the
// OpenView query bridge (`openViewKeysForEntity`).

/** A person cell names the person, as the sheet's grid does. */
function PersonName({ id }: { id: string }) {
  const identity = useQuery(authMeOptions());
  const viewer = identity.data
    ? { id: identity.data.id, role: identity.data.role ?? "guest" }
    : null;
  const card = useQuery({
    ...personCardOptions(viewer ?? { id: "", role: "member" }, id),
    enabled: Boolean(viewer),
  });
  // While the name loads, a short bar holds its place; never a placeholder
  // that reads as a name.
  if (card.isError) return <>Unknown person</>;
  if (card.isPending)
    return (
      <Skeleton height={10} width={96} className="inline-block max-w-full" />
    );
  return <>{card.data?.data.display_name ?? null}</>;
}

/** A column as route 23 names it, when the sheet's own columns are unread. */
function plainColumn(column: SheetAppearance["columns"][number]): GridColumn {
  return {
    key: column.key,
    name: column.name,
    type: column.type as SheetColumnType,
    readOnly: true,
    numeric: false,
    group: null,
  };
}

/** One value in the grid's look: state words muted, a failed sum warned. */
function Value({
  column,
  cell,
  format,
}: {
  column: GridColumn;
  cell: SheetAppearance["cells"][string] | undefined;
  format: GridFormat;
}) {
  const view = cellView(column, cell, format);
  if (view.kind === "blank") return null;
  if (view.kind === "link") return <>{view.label}</>;
  if (view.kind === "unlinked") return <>{view.text}</>;
  if (view.kind === "state")
    return (
      <span className="text-muted-foreground inline-flex items-center gap-2 italic">
        {view.state === "no_access" ? (
          <Lock aria-hidden="true" className="size-3.5 shrink-0" />
        ) : view.state === "deleted" ? (
          <Trash2 aria-hidden="true" className="size-3.5 shrink-0" />
        ) : null}
        <span className="pr-1">{view.words}</span>
      </span>
    );
  if (view.kind === "error")
    return (
      <span className="text-warn-text inline-flex items-center gap-2">
        <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
        {view.words}
      </span>
    );
  if (column.type === "user") return <PersonName id={view.text} />;
  return <>{view.text}</>;
}

// Values line up with the entry's title: the row's padding, its icon and the
// gap after it (px-3, size-4, gap-x-3).
const VALUES_INSET = "pr-3 pl-10";

function Values({
  recordId,
  appearance,
  format,
}: {
  recordId: string;
  appearance: SheetAppearance;
  format: GridFormat;
}) {
  const client = useQueryClient();
  // The sheet's columns give choice names, places and currency; the viewer
  // can see the sheet, or it would not be listed (V7).
  const detail = useQuery(worksheetDetailOptions(appearance.sheetId));
  // A sheet that went away since the list was read: no values, and the list
  // is read again (it drops the row too).
  const missing =
    detail.error instanceof ApiError && detail.error.status === 404;
  useEffect(() => {
    if (missing)
      void client.invalidateQueries({
        queryKey: worksheetKeys.appears(recordId),
      });
  }, [missing, client, recordId]);
  const columns = useMemo(
    () =>
      detail.data
        ? gridColumns(detail.data.structure)
        : appearance.columns.map(plainColumn),
    [detail.data, appearance.columns],
  );
  if (missing) return null;
  if (detail.isPending)
    return (
      <div
        className={`flex flex-col gap-2 pb-3 ${VALUES_INSET}`}
        aria-hidden="true"
      >
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3"
          >
            <Skeleton height={8} width="60%" />
            <Skeleton height={10} width={row === 2 ? "50%" : "80%"} />
          </div>
        ))}
      </div>
    );
  // The whole row; the column that links here holds this record, by title.
  const query = new URLSearchParams({
    row: appearance.rowId,
    n: String(appearance.rowNumber),
  });
  return (
    <>
      <dl
        className={`grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-2 text-sm ${VALUES_INSET}`}
      >
        {columns.map((column) => (
          <div key={column.key} className="contents">
            <dt className="text-muted-foreground truncate">{column.name}</dt>
            <dd className="min-w-0 break-words">
              <Value
                column={column}
                cell={appearance.cells[column.key]}
                format={format}
              />
            </dd>
          </div>
        ))}
      </dl>
      <div className={`pt-1 pb-3 ${VALUES_INSET}`}>
        <GuardedWorkspaceLink
          href={`${sheetHref(appearance.sheetId)}&${query}` as Route}
          className="text-action-text inline-flex min-h-11 items-center gap-2 text-sm font-medium underline-offset-4 hover:underline xl:min-h-8"
        >
          Open the sheet at this row
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </GuardedWorkspaceLink>
      </div>
    </>
  );
}

function Entry({
  recordId,
  appearance,
  viewerId,
  format,
  showColumn,
}: {
  recordId: string;
  appearance: SheetAppearance;
  viewerId: string | undefined;
  format: GridFormat;
  /** The row links here through more than one column: name this one. */
  showColumn: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const owner =
    appearance.owner.id === viewerId
      ? `${appearance.owner.displayName} (you)`
      : appearance.owner.displayName;
  const line = [owner, `row ${appearance.rowNumber}`]
    .concat(showColumn ? [appearance.columnName] : [])
    .join(" · ");
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <li data-appearance-id={`${appearance.rowId}:${appearance.columnKey}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-values`}
        onClick={() => setOpen((value) => !value)}
        className="hover:bg-tint-hover focus-visible:outline-ring grid min-h-14 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 text-left outline-offset-[-2px] focus-visible:outline-2"
      >
        <SheetIcon
          aria-hidden="true"
          className="text-muted-foreground row-span-2 size-4 shrink-0"
        />
        <span className="truncate text-sm font-medium">
          {appearance.sheetTitle}
        </span>
        <Chevron
          aria-hidden="true"
          className="text-muted-foreground row-span-2 size-4"
        />
        <span className="text-muted-foreground truncate text-xs tabular-nums">
          {line}
        </span>
      </button>
      <div id={`${id}-values`} hidden={!open}>
        {open ? (
          <Values recordId={recordId} appearance={appearance} format={format} />
        ) : null}
      </div>
    </li>
  );
}

function AppearsSkeleton() {
  return (
    <ul
      aria-hidden="true"
      className="bg-popover divide-border rounded-container flex flex-col divide-y border shadow-xs"
    >
      {[0, 1].map((row) => (
        <li
          key={row}
          className="grid min-h-14 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2"
        >
          <SheetIcon
            aria-hidden="true"
            className="text-muted-foreground row-span-2 size-4 shrink-0"
          />
          <Skeleton
            height={10}
            width={row === 0 ? "55%" : "45%"}
            className="min-w-0"
          />
          <ChevronDown
            aria-hidden="true"
            className="text-muted-foreground row-span-2 size-4"
          />
          <Skeleton height={8} width={row === 0 ? "70%" : "60%"} />
        </li>
      ))}
    </ul>
  );
}

const getAppearanceId = (item: SheetAppearance) =>
  `${item.rowId}:${item.columnKey}`;

export default function RecordAppearsIn({ recordId }: { recordId: string }) {
  const id = useId();
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [rootNode, setRootNode] = useState<HTMLElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const denied = useOpenViewAccessDenied();
  const region = useWorkspaceDisplayRegion();
  const format = useMemo<GridFormat>(
    () => ({
      locale: region?.locale ?? "en-US",
      timezone: region?.timezone ?? "UTC",
      currency: region?.currency,
    }),
    [region?.locale, region?.timezone, region?.currency],
  );
  const identity = useQuery(authMeOptions());
  const first = useQuery({
    ...recordAppearancesOptions(recordId),
    enabled: !suspended,
  });
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootNode]);
  const firstPage = useMemo<InfinitePage<SheetAppearance> | null>(() => {
    if (!first.data) return null;
    return {
      items: first.data.items,
      hasMore: first.data.hasMore,
      nextOffset: first.data.nextOffset,
      total: first.data.total,
    };
  }, [first.data]);
  const readAt = readStamp(first);
  const queryKey = useMemo(() => worksheetKeys.appears(recordId), [recordId]);
  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<SheetAppearance>> => {
      const page = await listRecordAppearances(recordId, offset, signal);
      return {
        items: page.items,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
        total: page.total,
      };
    },
    [recordId],
  );
  const refreshFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await first.refetch();
    if (result.isError) throw result.error;
  }, [client, first, queryKey]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(client, [queryKey], error);
    },
    [client, queryKey],
  );
  const focusAppearance = useCallback(
    (itemId: string) => {
      const row = [
        ...(rootNode?.querySelectorAll<HTMLElement>("li[data-appearance-id]") ??
          []),
      ].find((item) => item.dataset.appearanceId === itemId);
      row?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
    },
    [rootNode],
  );
  const [focusFirst, setFocusFirst] = useState<{ after: number } | null>(null);
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const handleFocusItem = useCallback(
    (itemId: string) => focusAppearance(itemId),
    [focusAppearance],
  );
  const list = useInfiniteList<SheetAppearance>({
    resetKey: recordId,
    firstPage,
    firstPageError: first.error,
    readAt,
    getId: getAppearanceId,
    loadPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More rows could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: headingRef,
  });
  const items = list.items;
  // A new read of the first page shows the focus after Retry on its first row.
  useLayoutEffect(() => {
    if (focusFirst === null) return;
    if (readAt === focusFirst.after || items.length === 0) return;
    setFocusFirst(null);
    focusAppearance(getAppearanceId(items[0]!));
  }, [focusFirst, focusAppearance, items, readAt]);
  // Move focus in the commit that brings the new rows, before the record
  // dialog's focus manager can catch focus on the page body.
  useLayoutEffect(() => {
    const ids = list.items.map(getAppearanceId);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((itemId) => !previous.has(itemId));
    if (newId) focusAppearance(newId);
  }, [focusAppearance, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const loadMoreFromEnd = () => {
    endFocusRef.current = Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
    void list.loadMore();
  };
  const retryFromEnd = () => {
    endFocusRef.current = Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
    void list.retry();
  };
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
          (event.type === "invalidate" && event.entity === "worksheets")
        )
          void notifyUpdateRef.current({
            ownable: event.type === "invalidate",
          });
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

  // A record that left answers 404; the panel says so itself.
  const gone = first.error instanceof ApiError && first.error.status === 404;
  if (denied || gone) return null;
  const total = list.total ?? first.data?.total;
  // A row that links here through two columns is listed twice; each entry
  // then names its column (Product Designer).
  const perRow = new Map<string, number>();
  for (const item of items)
    perRow.set(item.rowId, (perRow.get(item.rowId) ?? 0) + 1);
  const retryFirst = async () => {
    if (list.accessLost || !first.data) {
      setFocusFirst({ after: readAt });
      const result = await first.refetch();
      if (!result.data?.items.length || result.isError) setFocusFirst(null);
      return;
    }
    await list.refresh();
  };
  return (
    <section
      ref={setRootNode}
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-h-11 items-center gap-2 xl:min-h-8">
        <h3
          ref={headingRef}
          id={id}
          tabIndex={-1}
          className="text-sm font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Appears in
        </h3>
        {total ? (
          <span className="text-muted-foreground text-sm tabular-nums">
            {total.toLocaleString("en-US")}
          </span>
        ) : null}
      </div>
      {first.isError && !first.data ? (
        <ReadError
          message="Appears in could not be loaded."
          reference={apiErrorReference(first.error)}
          onRetry={retryFirst}
        />
      ) : (
        <LoadingRegion
          loading={first.isPending}
          label="Loading Appears in…"
          skeleton={<AppearsSkeleton />}
        >
          {list.hasUpdates && !first.isError ? (
            <InfiniteListUpdates onRefresh={() => void list.refresh()} />
          ) : null}
          {items.length > 0 ? (
            <ul
              aria-labelledby={id}
              className="bg-popover divide-border rounded-container divide-y border shadow-xs"
            >
              {items.map((appearance) => (
                <Entry
                  key={getAppearanceId(appearance)}
                  recordId={recordId}
                  appearance={appearance}
                  viewerId={identity.data?.id}
                  format={format}
                  showColumn={(perRow.get(appearance.rowId) ?? 0) > 1}
                />
              ))}
            </ul>
          ) : (
            <ul
              aria-labelledby={id}
              className="bg-muted shadow-well rounded-container border border-dashed"
            >
              <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-3 py-3">
                <Link2
                  aria-hidden="true"
                  className="text-muted-foreground row-span-2 size-4"
                />
                <span className="text-sm font-medium">No rows link here</span>
                <span className="text-muted-foreground text-xs">
                  Rows of sheets you can see that link to this record show here.
                </span>
              </li>
            </ul>
          )}
          <InfiniteListEnd
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            error={list.error}
            loadedPages={list.loadedPages}
            itemCount={items.length}
            stalled={list.stalled}
            hasUpdates={list.hasUpdates}
            sentinelRef={list.sentinelRef}
            loadMoreButtonRef={list.loadMoreButtonRef}
            containerRef={list.endContainerRef}
            statusRef={list.statusRef}
            endRef={list.endRef}
            retryTargetRef={list.retryTargetRef}
            onLoadMore={loadMoreFromEnd}
            onRetry={retryFromEnd}
            onRefresh={() => void list.refresh()}
          />
          {first.isError ? (
            // A background read failed: the list stays as it was.
            <p
              role="status"
              className="text-danger-text flex flex-wrap items-center gap-x-2 text-sm"
            >
              <span>
                Appears in could not be refreshed.
                <ErrorReference id={apiErrorReference(first.error)} />
              </span>
              <Button
                variant="ghost"
                pending={first.isFetching}
                pendingLabel="Retrying…"
                onClick={retryFirst}
              >
                Try again
              </Button>
            </p>
          ) : null}
        </LoadingRegion>
      )}
    </section>
  );
}

"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { DialogCloseButton } from "@/components/ui/dialog";
import { ReadError } from "@/components/ui/read-error";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDateTime } from "@/lib/date-time";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";

import {
  listWorksheetHistory,
  type WorksheetDetail,
  type WorksheetRevision,
} from "../adapters/worksheets-api";
import { Skeleton } from "@/components/ui/skeleton";
import { personCardOptions } from "@/components/profile/adapters/profile-queries";
import {
  authMeOptions,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import { SheetHistorySkeleton } from "./openview-sheet-skeletons";
import { cellView, gridColumns } from "../domain/sheet-grid";
import type { GridColumn, GridFormat } from "../domain/sheet-grid";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";

// Sheet history (docs/specs/sheets.md H3, SH-46): every row change of the
// sheet, newest first, with its author, time and values. Cells read as the
// grid shows them, so a link the reader cannot read is "No access" (N4).

const ACTION_WORDS: Record<WorksheetRevision["action"], string> = {
  create: "Added a row",
  update: "Changed",
  delete: "Deleted a row",
  restore: "Restored a row",
};

function PersonValue({ id }: { id: string }) {
  const identity = useQuery(authMeOptions());
  const viewer = identity.data
    ? { id: identity.data.id, role: identity.data.role ?? "guest" }
    : null;
  const card = useQuery({
    ...personCardOptions(viewer ?? { id: "", role: "member" }, id),
    enabled: Boolean(viewer),
  });
  if (card.isError) return <>Unknown person</>;
  if (card.isPending)
    return (
      <Skeleton height={10} width={96} className="inline-block max-w-full" />
    );
  return <>{card.data?.data.display_name ?? "Person"}</>;
}

function CellText({
  column,
  cell,
  format,
}: {
  column: GridColumn;
  cell: WorksheetRevision["cells"][string] | undefined;
  format: GridFormat;
}) {
  const view = cellView(column, cell, format);
  if (view.kind === "blank") return <>Empty</>;
  if (view.kind === "link") return <>{view.label}</>;
  if (view.kind === "state" || view.kind === "error") return <>{view.words}</>;
  if (column.type === "user" && view.kind === "value")
    return <PersonValue id={view.text} />;
  return <>{view.text}</>;
}

function Entry({
  entry,
  columns,
  format,
}: {
  entry: WorksheetRevision;
  columns: readonly GridColumn[];
  format: GridFormat;
}) {
  const first = columns[0];
  const firstView = first
    ? cellView(first, entry.cells[first.key], format)
    : null;
  const rowName =
    firstView?.kind === "link"
      ? firstView.label
      : firstView?.kind === "value" || firstView?.kind === "unlinked"
        ? firstView.text
        : null;
  const changed = columns.filter((column) =>
    entry.changedKeys.includes(column.key),
  );
  const what =
    entry.action === "update"
      ? `Changed ${changed.map((column) => column.name).join(", ") || "a row"}`
      : ACTION_WORDS[entry.action];
  const region = { locale: format.locale, timezone: format.timezone };
  return (
    <li
      data-revision-id={entry.id}
      tabIndex={-1}
      className="flex scroll-mb-16 flex-col gap-2 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 xl:scroll-mb-0"
    >
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">
          {entry.author?.displayName ?? "Unknown person"}
        </span>
        <time
          dateTime={entry.createdAt}
          className="text-muted-foreground text-xs tabular-nums"
        >
          {formatWorkspaceDateTime(entry.createdAt, region)}
        </time>
      </p>
      <p className="text-sm">
        {what}
        {rowName && first?.key && !entry.changedKeys.includes(first.key)
          ? ` · ${rowName}`
          : ""}
      </p>
      {changed.length ? (
        <dl className="text-muted-foreground grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-sm">
          {changed.map((column) => (
            <div key={column.key} className="contents">
              <dt>{`${column.name}: `}</dt>
              <dd className="text-foreground min-w-0 break-words">
                <CellText
                  column={column}
                  cell={entry.cells[column.key]}
                  format={format}
                />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

const getRevisionId = (revision: WorksheetRevision) => revision.id;

export default function SheetHistoryPanel({
  sheet,
  onClose,
  onGone,
}: {
  sheet: WorksheetDetail;
  onClose: () => void;
  onGone: () => void;
}) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const region = useWorkspaceDisplayRegion();
  const format = useMemo<GridFormat>(
    () => ({
      locale: region?.locale ?? "en-US",
      timezone: region?.timezone ?? "UTC",
      currency: region?.currency,
    }),
    [region?.locale, region?.timezone, region?.currency],
  );
  const columns = useMemo(() => gridColumns(sheet.structure), [sheet]);
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootNode]);
  const queryKey = useMemo(
    () =>
      ["openview", "worksheets", "history", sheet.id, PANEL_PAGE_SIZE] as const,
    [sheet.id],
  );
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      listWorksheetHistory(sheet.id, {
        offset: 0,
        limit: PANEL_PAGE_SIZE,
        signal,
      }),
    enabled: !suspended,
  });
  const firstPage = useMemo<InfinitePage<WorksheetRevision> | null>(() => {
    if (!history.data) return null;
    return {
      items: history.data.items,
      hasMore: history.data.hasMore,
      nextOffset: history.data.items.length,
    };
  }, [history.data]);
  const readAt = readStamp(history);
  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<WorksheetRevision>> => {
      const page = await listWorksheetHistory(sheet.id, {
        offset,
        limit: PANEL_PAGE_SIZE,
        signal,
      });
      return {
        items: page.items,
        hasMore: page.hasMore,
        nextOffset: offset + page.items.length,
      };
    },
    [sheet.id],
  );
  const refreshFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await history.refetch();
    if (result.isError) throw result.error;
  }, [client, history, queryKey]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      const targetKeys =
        error.status === 404
          ? [["openview", "worksheets", "history", sheet.id]]
          : [["openview", "worksheets", "history"]];
      recordListDenial(client, targetKeys, error);
      if (error.status === 404) onGone();
    },
    [client, onGone, sheet.id],
  );
  const focusRevision = useCallback(
    (itemId: string) => {
      const row = [
        ...(rootNode?.querySelectorAll<HTMLElement>("li[data-revision-id]") ??
          []),
      ].find((item) => item.dataset.revisionId === itemId);
      row?.focus();
    },
    [rootNode],
  );
  const handleFocusItem = useCallback(
    (itemId: string) => focusRevision(itemId),
    [focusRevision],
  );
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const resetKey = useMemo(
    () => JSON.stringify({ sheetId: sheet.id, limit: PANEL_PAGE_SIZE }),
    [sheet.id],
  );
  const list = useInfiniteList<WorksheetRevision>({
    resetKey,
    firstPage,
    firstPageError: history.error,
    readAt,
    getId: getRevisionId,
    loadPage,
    overlap: 0,
    loadErrorMessage: "The history could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
  });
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
          (event.type === "invalidate" &&
            event.entity === "worksheets" &&
            event.worksheetId === sheet.id)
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
  }, [sheet.id]);
  useLayoutEffect(() => {
    const ids = list.items.map(getRevisionId);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((itemId) => !previous.has(itemId));
    if (newId) focusRevision(newId);
  }, [focusRevision, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  useEffect(() => {
    if (history.error instanceof ApiError && history.error.status === 404)
      onGone();
  }, [history.error, onGone]);
  const entries = list.items;
  const firstFailure =
    Boolean(list.accessLost) ||
    (history.isError && !history.data && entries.length === 0);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-[min(100vw,28rem)] gap-2">
        <div className="pr-10">
          <SheetTitle>Sheet history</SheetTitle>
          <SheetDescription>
            Every row change of {sheet.title}, newest first.
          </SheetDescription>
        </div>
        <DialogCloseButton />
        <div ref={setRootNode} className="flex min-w-0 flex-col gap-2">
          {history.isPending ? (
            <div aria-busy="true" className="flex flex-col gap-3 pt-2">
              <span role="status" className="sr-only">
                Loading the history…
              </span>
              <SheetHistorySkeleton />
            </div>
          ) : null}
          {firstFailure ? (
            <ReadError
              message="The history could not be loaded."
              reference={apiErrorReference(list.accessLost ?? history.error)}
              retrying={history.isFetching}
              onRetry={() => void history.refetch()}
            />
          ) : null}
          {list.hasUpdates ? (
            <InfiniteListUpdates onRefresh={() => void list.refresh()} />
          ) : null}
          {entries.length === 0 && history.data && !firstFailure ? (
            <p className="text-muted-foreground text-sm">No changes yet.</p>
          ) : null}
          {entries.length > 0 ? (
            <ul className="divide-border flex flex-col divide-y">
              {entries.map((entry) => (
                <Entry
                  key={entry.id}
                  entry={entry}
                  columns={columns}
                  format={format}
                />
              ))}
            </ul>
          ) : null}
          <InfiniteListEnd
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            error={list.error}
            loadedPages={list.loadedPages}
            itemCount={entries.length}
            stalled={list.stalled}
            hasUpdates={list.hasUpdates}
            sentinelRef={list.sentinelRef}
            loadMoreButtonRef={list.loadMoreButtonRef}
            containerRef={list.endContainerRef}
            statusRef={list.statusRef}
            endRef={list.endRef}
            retryTargetRef={list.retryTargetRef}
            onLoadMore={() => {
              endFocusRef.current = endFocus();
              void list.loadMore();
            }}
            onRetry={() => {
              endFocusRef.current = endFocus();
              void list.retry();
            }}
            onRefresh={() => void list.refresh()}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}

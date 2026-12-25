"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";

import type { OpenViewDataSourceField } from "../adapters/views-api";
import {
  listOpenViewRecordHistory,
  type OpenViewRecordHistoryEntry,
} from "../adapters/records-api";
import {
  allFieldsOptions,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import {
  recordHistoryItems,
  type RecordHistoryItem,
} from "../domain/record-history";
import { ReadError } from "@/components/ui/read-error";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import { HistoryTimelineSkeleton } from "./openview-skeletons";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import { ApiError } from "@/lib/api";

type RecordHistoryPanelProps = {
  region: WorkspaceRegion | undefined;
  recordId: string;
  moduleId: string;
  departmentId: string;
  /** The sheet's fields: every field, or the first page of them. */
  fields: readonly OpenViewDataSourceField[];
  /** `fields` is every active field of the module. */
  fieldsComplete: boolean;
  /** An admin or a manager of the record's department (D10.1). */
  manages: boolean;
  /** Changes when the record changes, so the history reads again. */
  version: string;
};

export type RecordHistoryState =
  | { kind: "loading" }
  | { kind: "error"; reference: string | undefined }
  | { kind: "items"; items: RecordHistoryItem[] };

function when(value: string, region: WorkspaceRegion | undefined): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Time unavailable";
  if (!region) return "Date unavailable";
  return formatWorkspaceDateTime(value, region, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

const getHistoryId = (item: RecordHistoryItem) => item.id;

/**
 * The History tab, for every person who can open the record (S4-C5): who
 * changed it, when, and each readable change. The layout has no role
 * branch; the server decides which entries and fields arrive (S4-C4).
 */
export function RecordHistoryPanel({
  region,
  recordId,
  moduleId,
  departmentId,
  fields,
  fieldsComplete,
  manages,
  version,
}: RecordHistoryPanelProps) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootNode]);
  // With only the first page of fields, read every page for the names; until
  // then, or if that read fails, an unnamed field reads "a field".
  const allFields = useQuery({
    ...allFieldsOptions(moduleId),
    enabled: !fieldsComplete && Boolean(moduleId) && !suspended,
  });
  const named = fieldsComplete ? fields : (allFields.data ?? fields);
  const namesComplete = fieldsComplete || allFields.isSuccess;
  const queryKey = useMemo(
    () =>
      [
        "openview",
        "record-controls",
        "history",
        recordId,
        departmentId,
        manages,
        version,
        PANEL_PAGE_SIZE,
      ] as const,
    [recordId, departmentId, manages, version],
  );
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      listOpenViewRecordHistory({
        recordId,
        departmentId,
        manages,
        limit: PANEL_PAGE_SIZE,
        signal,
      }),
    retry: false,
    enabled: !suspended,
  });
  const mapEntries = useCallback(
    (entries: readonly OpenViewRecordHistoryEntry[]) =>
      recordHistoryItems(entries, {
        fields: named,
        fieldsComplete: namesComplete,
        manages,
        region,
      }),
    [named, namesComplete, manages, region],
  );
  const firstPage = useMemo<InfinitePage<RecordHistoryItem> | null>(() => {
    if (!history.data) return null;
    return {
      items: mapEntries(history.data.items),
      hasMore: history.data.hasMore,
      nextOffset: 0,
      cursor: history.data.nextCursor,
    };
  }, [history.data, mapEntries]);
  const readAt = readStamp(history);
  const loadPage = useCallback(
    async ({
      cursor,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<RecordHistoryItem>> => {
      const page = await listOpenViewRecordHistory({
        recordId,
        departmentId,
        manages,
        limit: PANEL_PAGE_SIZE,
        cursor,
        signal,
      });
      return {
        items: mapEntries(page.items),
        hasMore: page.hasMore,
        nextOffset: 0,
        cursor: page.nextCursor,
      };
    },
    [departmentId, manages, mapEntries, recordId],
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
          ? [["openview", "record-controls", "history", recordId]]
          : [["openview", "record-controls", "history"]];
      recordListDenial(client, targetKeys, error);
    },
    [client, recordId],
  );
  const focusHistory = useCallback(
    (itemId: string) => {
      const row = [
        ...(rootNode?.querySelectorAll<HTMLElement>("li[data-history-id]") ??
          []),
      ].find((item) => item.dataset.historyId === itemId);
      row?.focus();
    },
    [rootNode],
  );
  const handleFocusItem = useCallback(
    (itemId: string) => focusHistory(itemId),
    [focusHistory],
  );
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        recordId,
        moduleId,
        departmentId,
        manages,
        version,
        limit: PANEL_PAGE_SIZE,
      }),
    [recordId, moduleId, departmentId, manages, version],
  );
  const list = useInfiniteList<RecordHistoryItem>({
    resetKey,
    firstPage,
    firstPageError: history.error,
    readAt,
    getId: getHistoryId,
    loadPage,
    overlap: 0,
    loadErrorMessage: "More history could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
  });
  useLayoutEffect(() => {
    const ids = list.items.map(getHistoryId);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((itemId) => !previous.has(itemId));
    if (newId) focusHistory(newId);
  }, [focusHistory, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  const itemsState =
    Boolean(list.accessLost) ||
    (history.isError && list.items.length === 0 && !history.data);
  const state: RecordHistoryState = history.isPending
    ? { kind: "loading" }
    : itemsState
      ? {
          kind: "error",
          reference: apiErrorReference(list.accessLost ?? history.error),
        }
      : { kind: "items", items: list.items };
  const end = (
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
  );
  return (
    <div ref={setRootNode} className="min-w-0">
      <RecordHistoryView
        state={state}
        region={region}
        onRetry={() => void history.refetch()}
        updates={
          list.hasUpdates ? (
            <InfiniteListUpdates onRefresh={() => void list.refresh()} />
          ) : null
        }
        end={end}
      />
    </div>
  );
}

/** The panel for one state (D10.3, D10.4). */
export function RecordHistoryView({
  state,
  region,
  onRetry,
  updates,
  end,
}: {
  state: RecordHistoryState;
  region: WorkspaceRegion | undefined;
  onRetry: () => void;
  updates?: ReactNode;
  end?: ReactNode;
}) {
  if (state.kind === "loading")
    return (
      <div className="py-4">
        <p role="status" className="text-muted-foreground text-sm">
          Loading history…
        </p>
        <HistoryTimelineSkeleton className="mt-1" />
      </div>
    );
  if (state.kind === "error")
    return (
      <ReadError
        className="my-4"
        message="History could not be loaded."
        reference={state.reference}
        onRetry={onRetry}
      />
    );
  if (state.items.length === 0)
    return (
      <p className="text-muted-foreground py-4 text-sm">
        No changes are recorded for this record.
      </p>
    );
  return (
    <>
      {updates}
      <ol className="divide-y" aria-label="Record history">
        {state.items.map((item) => (
          <li
            key={item.id}
            data-history-id={item.id}
            tabIndex={-1}
            className="flex min-w-0 scroll-mb-16 flex-col gap-1 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 xl:scroll-mb-0"
          >
            <p className="text-sm wrap-anywhere">{item.sentence}</p>
            <p className="text-muted-foreground text-xs">
              {item.who} ·{" "}
              <time dateTime={item.createdAt}>
                {when(item.createdAt, region)}
              </time>
            </p>
            {item.changes.length ? (
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {item.changes.map((change) => (
                  <li
                    key={change.key}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
                  >
                    <span className="text-muted-foreground">
                      {change.label}
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 wrap-anywhere">
                      {change.before === null ? (
                        // A reference without a loaded name says what
                        // happened, never its id (MD20).
                        <b className="font-semibold">{change.after}</b>
                      ) : (
                        <>
                          <span
                            className={
                              change.before === "Not set"
                                ? "text-muted-foreground"
                                : "text-muted-foreground line-through"
                            }
                          >
                            {change.before}
                          </span>{" "}
                          <span className="sr-only">to</span>
                          <ArrowRight
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />{" "}
                          <b className="font-semibold">{change.after}</b>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {end}
    </>
  );
}

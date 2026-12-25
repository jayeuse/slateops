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
import { ReadError } from "@/components/ui/read-error";
import { StatusDot } from "@/components/ui/status-word";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import type { WorkspaceRegion } from "@/lib/date-time";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import {
  listBoardActivity,
  type BoardActivity,
  type BoardToolsPage,
} from "../adapters/board-tools-api";
import { boardsKeys } from "../adapters/boards-queries";
import {
  boardActivitySentence,
  boardActivityTime,
} from "../domain/board-settings";
import { ActivityFeedSkeleton } from "./board-loading-skeletons";

const getActivityId = (item: BoardActivity) => item.id;

/**
 * Activity rows (BR29), in the Audit sentence grammar: a dot, the verb at
 * weight 500, then who and when in muted ink. 40px one-line rows from 1280px.
 */
export function ServerBoardActivityDisplay({
  region,
  page,
  focusId,
}: {
  page: BoardToolsPage<BoardActivity>;
  region?: WorkspaceRegion;
  focusId?: string | null;
}) {
  const now = new Date();
  const focusRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (focusId) focusRef.current?.focus();
  }, [focusId]);
  if (page.items.length === 0)
    return (
      <div className="bg-muted shadow-well border-border flex flex-col gap-1 rounded-lg border border-dashed p-5 text-sm">
        <p data-slot="empty-title" className="font-medium">
          {page.pagination.total === 0
            ? "No activity yet"
            : "No activity on this page"}
        </p>
        <p className="text-muted-foreground">
          {page.pagination.total === 0
            ? "Changes to this board's details and groups show here."
            : "The list changed. Go to an earlier page."}
        </p>
      </div>
    );
  return (
    <ol
      aria-label="Board activity"
      className="divide-border flex min-w-0 flex-col divide-y rounded-lg border"
    >
      {page.items.map((item) => {
        const { verb, tone } = boardActivitySentence(item);
        const time = region
          ? boardActivityTime(item.createdAt, region, now)
          : null;
        return (
          <li
            key={item.id}
            ref={item.id === focusId ? focusRef : undefined}
            tabIndex={item.id === focusId ? -1 : undefined}
            className="focus:ring-ring flex min-h-14 min-w-0 scroll-mb-16 items-start gap-2 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-inset xl:min-h-10 xl:items-center xl:py-0"
          >
            <span className="flex h-lh shrink-0 items-center xl:h-auto">
              <StatusDot tone={tone} />
            </span>
            <span className="min-w-0 break-words xl:truncate">
              <b className="font-medium">{verb}</b>
              <span className="text-muted-foreground">
                {item.actorLabel ? ` · ${item.actorLabel}` : ""}
                {time ? (
                  <>
                    {" · "}
                    <time
                      dateTime={item.createdAt}
                      title={time.full}
                      className="tabular-nums"
                    >
                      {time.text}
                    </time>
                  </>
                ) : null}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Board settings › Activity: the board's own changes, newest first, from the
 * audit log. A board change in the live stream reads page 1 again.
 */
export function ServerBackedBoardActivity({
  region,
  boardId,
  refreshKey,
  onAccessDenied,
}: {
  boardId: string;
  region: WorkspaceRegion | undefined;
  refreshKey: number;
  onAccessDenied: () => void;
}) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const rootRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  const denyRef = useRef(onAccessDenied);
  useLayoutEffect(() => {
    denyRef.current = onAccessDenied;
    setScrollElement(
      rootRef.current?.closest<HTMLElement>('[role="tabpanel"]') ?? null,
    );
  }, [onAccessDenied]);

  const query = useQuery({
    queryKey: boardsKeys.activity(boardId),
    queryFn: ({ signal }) =>
      listBoardActivity(boardId, {
        limit: PANEL_PAGE_SIZE,
        offset: 0,
        sortBy: "created_at",
        sortOrder: "desc",
        signal,
      }),
    enabled: !suspended && deniedError === null,
    staleTime: 0,
  });

  const firstPage = useMemo<InfinitePage<BoardActivity> | null>(() => {
    if (!query.data) return null;
    const p = query.data.pagination;
    return {
      items: query.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [query.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardActivity>> => {
      const next = await listBoardActivity(boardId, {
        limit: PANEL_PAGE_SIZE,
        offset,
        sortBy: "created_at",
        sortOrder: "desc",
        signal,
      });
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [boardId],
  );

  const handleRefresh = useCallback(async () => {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [query]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDeniedError(error);
      recordListDenial(
        client,
        [
          error.status === 404
            ? boardsKeys.activity(boardId)
            : boardsKeys.activityAll,
        ],
        error,
      );
      denyRef.current();
    },
    [boardId, client],
  );

  const list = useInfiniteList<BoardActivity>({
    resetKey: boardId,
    firstPage,
    firstPageError: query.error ?? deniedError,
    readAt: readStamp(query),
    getId: getActivityId,
    loadPage: loadMorePage,
    loadErrorMessage: "Older activity could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended && deniedError === null,
    onFocusItem: (id) => setFocusId(id),
    focusTopRef: headingRef,
  });

  const notifyRef = useRef(list.notifyUpdate);
  const lastRefreshKeyRef = useRef(refreshKey);
  useLayoutEffect(() => {
    notifyRef.current = list.notifyUpdate;
  });

  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    void notifyRef.current({ ownable: false });
  }, [refreshKey]);

  const denied = Boolean(deniedError || list.accessLost);
  const initialError = !firstPage && (denied || query.isError);
  const handleRetryInitial = () => {
    setDeniedError(null);
    void query.refetch({ cancelRefetch: false });
  };
  const page: BoardToolsPage<BoardActivity> | null =
    !denied && firstPage
      ? {
          items: list.items,
          pagination: {
            limit: PANEL_PAGE_SIZE,
            offset: 0,
            count: list.items.length,
            total: list.total ?? list.items.length,
            hasMore: list.hasMore,
            totalIsCapped: list.totalIsCapped,
          },
        }
      : null;

  return (
    <section
      ref={rootRef}
      aria-label="Activity"
      className="flex min-w-0 flex-col gap-3"
    >
      <span ref={headingRef} tabIndex={-1} className="sr-only outline-none">
        Board activity
      </span>
      {initialError ? (
        <ReadError
          message="Board activity is unavailable. Check your access or try again."
          reference={apiErrorReference(
            list.accessLost ?? deniedError ?? query.error,
          )}
          onRetry={handleRetryInitial}
        />
      ) : null}
      {!denied && list.hasUpdates ? (
        <InfiniteListUpdates onRefresh={() => void list.refresh()} />
      ) : null}
      {page ? (
        <ServerBoardActivityDisplay
          page={page}
          region={region}
          focusId={focusId}
        />
      ) : !denied && query.isPending ? (
        <ActivityFeedSkeleton />
      ) : null}
      {page && list.items.length > 0 ? (
        <>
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
            onRefresh={() => void list.refresh()}
          />
          <InfiniteListFooter
            total={list.total}
            totalIsCapped={list.totalIsCapped}
            one="entry"
            many="entries"
            showBackToTop={list.showBackToTop}
            onBackToTop={list.backToTop}
            className="sticky bottom-0 z-10 px-0"
          />
        </>
      ) : null}
    </section>
  );
}

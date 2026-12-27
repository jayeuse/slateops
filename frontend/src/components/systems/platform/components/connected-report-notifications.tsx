"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { reportDone, reportError } from "@/lib/feedback";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { Action, Panel } from "../../shared/components/ui";
import { ReadError } from "@/components/ui/read-error";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDisplayRegion } from "@/components/use-display-region";
import { cn } from "@/lib/utils";
import {
  NotificationBody,
  NotificationTime,
  type NotificationDateFormat,
} from "./notification-items";
import { NotificationInboxSkeleton } from "./platform-loading-skeletons";
import {
  beginNotificationCommand,
  endNotificationCommand,
  isNotificationAccountAvailable,
  notificationCommandOptions,
  notificationCountOptions,
  notificationKeys,
  notificationPageOptions,
  notificationReadRefused,
  notificationRefusalOptions,
  readNotificationPage,
  refreshNotificationReads,
  refuseNotificationReads,
  resetNotificationPages,
} from "../adapters/platform-queries";
import { notificationPresentation } from "../helpers/notification-kind";
import {
  markAllNotificationsRead,
  markNotificationRead,
  type Notification,
} from "../../shared/adapters/notifications-api";
import { useInfiniteListLiveUpdates } from "../../shared/adapters/use-infinite-list-live-updates";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import { manageWorkspaceOptions } from "../../manage/adapters/manage-queries";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";

const PAGE_LIMIT = FULL_PAGE_SIZE;

const NOTIFICATION_EVENTS = new Set([
  "in_app_notifications",
  "users",
  "group_members",
  "groups",
  "group_access",
  "departments",
  "modules",
  "workspace_profiles",
]);

type InboxCommands = {
  pending: string | null;
  markOne: (id: string) => void;
  markAll: () => void;
};

export default function ConnectedReportNotifications() {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [status, setStatus] = useState<"all" | "unread">("all");
  const [revokedReset, setRevokedReset] = useState(0);
  const revokedResetRef = useRef(false);
  const first = useQuery({
    ...notificationPageOptions(status, PAGE_LIMIT),
    enabled: !suspended,
  });
  const count = useQuery({
    ...notificationCountOptions(),
    enabled: !suspended,
  });
  const refused = useQuery(notificationRefusalOptions()).data;
  const resetKey = useMemo(
    () => JSON.stringify({ status, limit: PAGE_LIMIT, revokedReset }),
    [revokedReset, status],
  );
  const resetKeyRef = useRef(resetKey);
  const topRef = useRef<HTMLElement>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const firstPage = useMemo<InfinitePage<Notification> | null>(() => {
    if (!first.data) return null;
    const { pagination } = first.data;
    return {
      items: first.data.items,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  }, [first.data]);
  const readAt = readStamp(first);
  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<Notification>> => {
      const page = await readNotificationPage(
        client,
        status,
        PAGE_LIMIT,
        offset,
        signal,
      );
      return {
        items: page.items,
        hasMore: page.pagination.hasMore,
        nextOffset: page.pagination.offset + page.pagination.count,
        total: page.pagination.total,
        totalIsCapped: page.pagination.totalIsCapped,
      };
    },
    [client, status],
  );
  const refreshFirstPage = useCallback(async () => {
    const result = await first.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [first]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      if (revokedResetRef.current) return;
      recordListDenial(client, [notificationKeys.all], error);
    },
    [client],
  );
  const handleFocusItem = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);
  const clearPendingFocus = useCallback(() => setPendingFocusId(null), []);
  const list = useInfiniteList<Notification>({
    resetKey,
    firstPage: refused ? null : firstPage,
    firstPageError: first.error,
    readAt,
    getId: (item) => item.id,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More notifications could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: null,
    enabled: !suspended && !refused,
    onFocusItem: handleFocusItem,
    focusTopRef: topRef,
  });
  useLayoutEffect(() => {
    resetKeyRef.current = resetKey;
  });
  useEffect(() => {
    revokedResetRef.current = false;
  }, [revokedReset]);
  const commands = useInboxNotificationCommands(list, status, resetKeyRef, {
    onRevokedStart: () => {
      revokedResetRef.current = true;
    },
    onRevoked: () => setRevokedReset((value) => value + 1),
  });
  // Freeze loaded rows on a live change and let the page-1 query read once;
  // the bell's invalidation and this refresh join the same in-flight read.
  useInfiniteListLiveUpdates(list.notifyUpdate, (event) =>
    NOTIFICATION_EVENTS.has(event.entity),
  );
  const loading = first.isFetching || list.loadingMore;
  const error = refused
    ? "Notifications are unavailable. Sign in or ask for access, then try again."
    : list.accessLost || first.isError
      ? !list.accessLost && (first.data !== undefined || list.items.length > 0)
        ? "Couldn’t refresh notifications. Showing the last loaded page."
        : "Couldn’t load notifications."
      : null;
  return (
    <section
      ref={topRef}
      tabIndex={-1}
      aria-label="Notifications"
      aria-busy={loading}
      className="outline-none"
    >
      <Panel title="Notifications">
        <p className="text-muted-foreground text-sm">
          Each notification shows a title and a time. Open one to see the item
          if you still have access.
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            variant="segmented"
            className="w-fit"
            aria-label="Notification filter"
            value={[status]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "all" || next === "unread") setStatus(next);
            }}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="unread">Unread</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex flex-wrap gap-2">
            <Action
              type="button"
              size="sm"
              disabled={Boolean(commands.pending) || refused || !count.data}
              onClick={() => void commands.markAll()}
            >
              {commands.pending === "all"
                ? "Marking all as read…"
                : "Mark all as read"}
            </Action>
            <Action
              type="button"
              size="sm"
              disabled={loading || Boolean(commands.pending)}
              onClick={() => {
                void list.refresh();
                void refreshNotificationReads(client, notificationKeys.count);
                void refreshNotificationReads(client, notificationKeys.titles);
              }}
            >
              Refresh
            </Action>
          </div>
        </div>
        {list.hasUpdates && !refused ? (
          <InfiniteListUpdates onRefresh={() => void list.refresh()} />
        ) : null}
        {first.isFetching && first.data !== undefined ? (
          <p role="status" className="text-muted-foreground text-sm">
            Refreshing notifications…
          </p>
        ) : null}
        {error && (
          <ReadError
            message={error}
            reference={
              refused
                ? undefined
                : apiErrorReference(list.accessLost ?? first.error)
            }
            onRetry={() => {
              if (refused || list.accessLost) void first.refetch();
              else void list.refresh();
            }}
            className="w-full"
          />
        )}
        {first.isSuccess &&
          !list.accessLost &&
          list.items.length === 0 &&
          !error && (
            <p className="text-muted-foreground py-6 text-center text-sm">
              No notifications on this page.
            </p>
          )}
        <LoadingRegion
          loading={first.isPending && first.data === undefined}
          label="Loading notifications…"
          skeleton={<NotificationInboxSkeleton rows={5} />}
        >
          {list.items.length > 0 ? (
            <>
              <InboxNotificationList
                items={list.items}
                commands={commands}
                scrollToIndexRef={scrollToIndexRef}
                pendingFocusId={pendingFocusId}
                onFocused={clearPendingFocus}
              />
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
            </>
          ) : null}
        </LoadingRegion>
        {!refused ? (
          <InfiniteListFooter
            total={list.total}
            totalIsCapped={list.totalIsCapped}
            one="notification"
            many="notifications"
            showBackToTop={list.showBackToTop}
            onBackToTop={list.backToTop}
            className="xl:sticky xl:bottom-0 xl:z-10"
          />
        ) : null}
      </Panel>
    </section>
  );
}

function InboxNotificationList({
  items,
  commands,
  scrollToIndexRef,
  pendingFocusId,
  onFocused,
}: {
  items: readonly Notification[];
  commands: InboxCommands;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  pendingFocusId: string | null;
  onFocused: () => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const suspended = useWorkspaceInteractionSuspended();
  const workspace = useQuery({
    ...manageWorkspaceOptions(),
    enabled: !suspended,
  });
  const displayRegion = useDisplayRegion(workspace.data);
  const format: NotificationDateFormat = displayRegion
    ? { state: "ready", region: displayRegion }
    : { state: workspace.isError ? "error" : "pending" };
  const listRef = useRef<HTMLUListElement>(null);
  const rows = useInfiniteRows({
    items,
    getId: (item) => item.id,
    scrollElement: null,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 120,
    retainedIds: [pendingFocusId],
    scrollToIndexRef,
  });
  const renderedKey = rows.virtualItems
    .map((virtualItem) => virtualItem.key)
    .join(",");
  useEffect(() => {
    if (!pendingFocusId) return;
    let frame = 0;
    const attempt = (remaining: number) => {
      const row = listRef.current?.querySelector<HTMLElement>(
        `li[data-notification-id="${CSS.escape(pendingFocusId)}"]`,
      );
      if (row) {
        row.focus();
        onFocused();
        return;
      }
      if (remaining > 0)
        frame = window.requestAnimationFrame(() => attempt(remaining - 1));
    };
    attempt(3);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [onFocused, pendingFocusId, renderedKey]);
  return (
    <ul
      ref={listRef}
      aria-label="Notifications"
      className={cn(rows.virtualized ? "relative" : "divide-y")}
      style={rows.virtualized ? { height: rows.totalSize } : undefined}
      {...rows.focusProps}
    >
      {rows.virtualItems.map((virtualItem) => {
        const item = items[virtualItem.index]!;
        return (
          <li
            key={virtualItem.key}
            ref={rows.measureElement}
            tabIndex={-1}
            data-index={virtualItem.index}
            data-notification-id={item.id}
            style={
              rows.virtualized
                ? {
                    transform: `translateY(${virtualItem.start - rows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              "focus-visible:outline-ring space-y-2 py-4 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
              !rows.virtualized && "first:pt-0 last:pb-0",
              rows.virtualized &&
                "border-border absolute top-0 left-0 w-full border-b",
            )}
          >
            <NotificationBody
              item={item}
              commands={commands}
              format={format}
              schedule={
                item.scheduledFor !== null && (
                  <>
                    {" "}
                    · {notificationPresentation(item).timeLabel}{" "}
                    <NotificationTime
                      value={item.scheduledFor}
                      format={format}
                    />
                  </>
                )
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

type InboxList = ReturnType<typeof useInfiniteList<Notification>>;

function useInboxNotificationCommands(
  list: InboxList,
  status: "all" | "unread",
  resetKeyRef: RefObject<string>,
  {
    onRevokedStart,
    onRevoked,
  }: { onRevokedStart: () => void; onRevoked: () => void },
) {
  const client = useQueryClient();
  const pending = useQuery(notificationCommandOptions()).data;
  const suspended = useWorkspaceInteractionSuspended();
  const active = useRef(false);
  const allowed = useRef(!suspended);
  useLayoutEffect(() => {
    allowed.current = !suspended;
  }, [suspended]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function run(id: string | null) {
    const command = id ?? "all";
    if (!allowed.current || !beginNotificationCommand(client, command)) return;
    const keyAtStart = resetKeyRef.current;
    const endOwn = list.beginOwnChange();
    try {
      if (id) {
        const updated = await markNotificationRead(id);
        if (updated.status === "read" && status === "unread")
          list.removeItem(id, keyAtStart);
        else list.patchItem(id, () => updated, keyAtStart);
      } else {
        const updated = await markAllNotificationsRead();
        await list.refresh({ own: updated > 0 });
      }
      // Reconcile the cache other views read, without rereading this page.
      if (!isNotificationAccountAvailable(client)) return;
      const ownPageKey = JSON.stringify(
        notificationPageOptions(status, PAGE_LIMIT).queryKey,
      );
      await Promise.all([
        client.invalidateQueries({
          queryKey: notificationKeys.pages,
          predicate: (query) => JSON.stringify(query.queryKey) !== ownPageKey,
        }),
        refreshNotificationReads(client, notificationKeys.count),
        refreshNotificationReads(client, notificationKeys.titles),
      ]);
      if (!active.current || !allowed.current) return;
      reportDone(
        id ? "Notification marked as read." : "Notifications marked as read.",
      );
    } catch (error) {
      if (!isNotificationAccountAvailable(client)) return;
      if (error instanceof ApiError && error.status === 404) {
        onRevokedStart();
        await resetNotificationPages(client);
        onRevoked();
      } else if (notificationReadRefused(error))
        refuseNotificationReads(client, error);
      if (!active.current || !allowed.current) return;
      reportError(
        id
          ? "This notification could not be marked as read. Try again."
          : "Notifications could not be marked as read. Try again.",
        apiErrorReference(error),
      );
    } finally {
      endOwn();
      endNotificationCommand(client);
    }
  }
  return {
    pending,
    markOne: (id: string) => run(id),
    markAll: () => run(null),
  };
}

"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Lock,
  LogIn,
  LogOut,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";

import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import {
  useInfiniteList,
  type InfiniteListError,
} from "@/components/ui/use-infinite-list";
import {
  listOwnSignInEvents,
  type SignInEvent,
} from "@/components/systems/platform/adapters/account-api";
import {
  platformKeys,
  signInHistoryOptions,
} from "@/components/systems/platform/adapters/platform-queries";
import {
  readStamp,
  recordListDenial,
} from "@/components/systems/openview/adapters/openview-queries";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { type InfinitePage } from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";

import { signInEventWords, type SignInEventWords } from "../domain/sessions";
import type { SettingsRegion } from "../hooks/use-settings-region";
import { SignInHistorySkeleton } from "./loading-skeletons";

export type SignInHistoryState =
  /** The identity read failed; the sessions block shows that error. */
  | { kind: "waiting" }
  | { kind: "loading" }
  | { kind: "error"; reference: string | undefined }
  | { kind: "denied"; status: number }
  | {
      kind: "rows";
      rows: SignInEventWords[];
      total: number | null;
      totalIsCapped: boolean;
      hasMore: boolean;
      loadedPages: number;
      loadingMore: boolean;
      hasUpdates?: boolean;
      stalled: boolean;
      loadError: InfiniteListError | null;
      showBackToTop: boolean;
    };

const ICONS: Readonly<Record<SignInEvent["kind"], LucideIcon>> = {
  signed_in: LogIn,
  sign_in_failed: ShieldAlert,
  locked_out: Lock,
  session_ended: LogOut,
};

const TONES: Readonly<Record<SignInEventWords["tone"], string>> = {
  muted: "text-muted-foreground",
  danger: "text-danger-text",
  warn: "text-warn-text",
};

const getEventKey = (event: SignInEvent) => `${event.kind}:${event.id}`;

/**
 * Sign-in history (N11, N19-AC6, docs/specs/system-health.md D9): a fixed-height
 * four-column table that loads twenty events at a time on scroll with no
 * Newer/Older controls. Keys are unique as `kind:id` (append-only offset).
 */
export function SignInHistory({
  accountId,
  identityFailed,
  region,
}: {
  accountId: string;
  /** No account id because the identity read failed (D13 item 4). */
  identityFailed: boolean;
  region: SettingsRegion;
}) {
  const queryClient = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const query = useQuery({
    ...signInHistoryOptions(accountId),
    enabled: Boolean(accountId) && !suspended,
  });
  const [tableElement, setTableElement] = useState<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const firstPage = useMemo<InfinitePage<SignInEvent> | null>(() => {
    if (!query.data) return null;
    return {
      items: query.data.items,
      hasMore: query.data.pagination.has_more,
      nextOffset: query.data.pagination.offset + query.data.pagination.count,
      total: query.data.pagination.total,
      totalIsCapped: query.data.pagination.total_is_capped,
    };
  }, [query.data]);
  const readAt = readStamp(query);

  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<SignInEvent>> => {
      const next = await listOwnSignInEvents(offset, signal);
      return {
        items: next.items,
        hasMore: next.pagination.has_more,
        nextOffset: next.pagination.offset + next.pagination.count,
        total: next.pagination.total,
        totalIsCapped: next.pagination.total_is_capped,
      };
    },
    [],
  );

  const refreshFirstPage = useCallback(async () => {
    const result = await query.refetch();
    if (result.isError) throw result.error;
  }, [query]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      if (!accountId) return;
      recordListDenial(
        queryClient,
        [platformKeys.signInHistory(accountId)],
        error,
      );
    },
    [accountId, queryClient],
  );

  const handleFocusItem = useCallback(
    (key: string) => {
      tableElement
        ?.querySelector<HTMLElement>(`[data-history-key="${CSS.escape(key)}"]`)
        ?.focus({ preventScroll: true });
    },
    [tableElement],
  );

  const list = useInfiniteList({
    resetKey: accountId,
    firstPage,
    firstPageError: query.error,
    readAt,
    getId: getEventKey,
    loadPage,
    overlap: 0,
    loadErrorMessage: "More sign-in events could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: tableElement,
    enabled: Boolean(accountId) && !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: headingRef,
  });

  const seenFirstPageRef = useRef<{
    accountId: string;
    signature: string;
  } | null>(null);
  const firstPageSignature = firstPage
    ? `${firstPage.total ?? ""}:${firstPage.items.map(getEventKey).join(",")}`
    : null;
  const notifyUpdate = list.notifyUpdate;
  useEffect(() => {
    if (!accountId || !firstPageSignature) return;
    const seen = seenFirstPageRef.current;
    if (!seen || seen.accountId !== accountId) {
      seenFirstPageRef.current = { accountId, signature: firstPageSignature };
      return;
    }
    if (seen.signature === firstPageSignature) return;
    seenFirstPageRef.current = { accountId, signature: firstPageSignature };
    if (list.loadedPages > 1) void notifyUpdate({ ownable: false });
  }, [accountId, firstPageSignature, list.loadedPages, notifyUpdate]);

  let state: SignInHistoryState;
  if (list.accessLost) {
    state = { kind: "denied", status: list.accessLost.status };
  } else if (!accountId && identityFailed) {
    state = { kind: "waiting" };
  } else if (firstPage !== null) {
    state = {
      kind: "rows",
      rows: list.items.map((event) => signInEventWords(event, region.display)),
      total: list.total,
      totalIsCapped: list.totalIsCapped,
      hasMore: list.hasMore,
      loadedPages: list.loadedPages,
      loadingMore: list.loadingMore,
      hasUpdates: list.hasUpdates,
      stalled: list.stalled,
      loadError: list.error,
      showBackToTop: list.showBackToTop,
    };
  } else if (query.isError) {
    state = { kind: "error", reference: apiErrorReference(query.error) };
  } else {
    state = { kind: "loading" };
  }

  return (
    <SignInHistoryView
      state={state}
      timeState={region.state}
      tableRef={setTableElement}
      headingRef={headingRef}
      sentinelRef={list.sentinelRef}
      loadMoreButtonRef={list.loadMoreButtonRef}
      endContainerRef={list.endContainerRef}
      statusRef={list.statusRef}
      endRef={list.endRef}
      retryTargetRef={list.retryTargetRef}
      onRetry={() => void query.refetch()}
      onLoadMore={() => void list.loadMore()}
      onRetryMore={() => void list.retry()}
      onRefresh={() => void list.refresh()}
      onBackToTop={list.backToTop}
    />
  );
}

/** The fixed four-column sign-in history table with infinite scroll (N19-AC6). */
export function SignInHistoryView({
  state,
  timeState,
  tableRef,
  headingRef,
  sentinelRef,
  loadMoreButtonRef,
  endContainerRef,
  statusRef,
  endRef,
  retryTargetRef,
  onRetry,
  onLoadMore,
  onRetryMore,
  onRefresh,
  onBackToTop,
}: {
  state: SignInHistoryState;
  timeState: SettingsRegion["state"];
  tableRef?: Ref<HTMLDivElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  sentinelRef?: Ref<HTMLDivElement>;
  loadMoreButtonRef?: Ref<HTMLButtonElement>;
  endContainerRef?: Ref<HTMLDivElement>;
  statusRef?: Ref<HTMLDivElement>;
  endRef?: Ref<HTMLParagraphElement>;
  retryTargetRef?: Ref<HTMLDivElement>;
  onRetry: () => void;
  onLoadMore: () => void;
  onRetryMore?: () => void;
  onRefresh?: () => void;
  onBackToTop?: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col xl:min-h-0 xl:flex-1">
      <h3
        ref={headingRef}
        tabIndex={-1}
        id="sign-in-history-heading"
        className="text-foreground mt-2 flex min-h-10 shrink-0 items-center text-sm font-semibold outline-none"
      >
        Sign-in history
      </h3>
      <LoadingRegion
        loading={state.kind === "loading"}
        label="Loading sign-in history…"
        className="flex min-w-0 flex-col *:flex *:min-w-0 *:flex-col xl:min-h-0 xl:flex-1 xl:*:min-h-0 xl:*:flex-1"
        skeleton={<SignInHistorySkeleton />}
      >
        {state.kind === "waiting" ? (
          // One cause, one error, one retry: the sessions block above
          // shows the failure and its retry reads the identity again.
          <span className="text-muted-foreground flex min-h-11 items-center text-sm">
            Your sign-in history shows when your sessions load.
          </span>
        ) : state.kind === "denied" ? (
          <span className="text-muted-foreground flex min-h-11 items-center text-sm">
            {state.status === 401
              ? "Sign in again to see your sign-in history."
              : "Sign-in history is not available."}
          </span>
        ) : state.kind === "error" ? (
          <ReadError
            message="Sign-in history could not be loaded. Try again."
            reference={state.reference}
            onRetry={onRetry}
          />
        ) : state.kind === "rows" && state.rows.length === 0 ? (
          <span className="text-muted-foreground flex min-h-11 items-center text-sm">
            No sign-in events are recorded yet.
          </span>
        ) : state.kind === "rows" ? (
          <div className="flex min-w-0 flex-col xl:min-h-0 xl:flex-1">
            {(state.hasUpdates || state.stalled) && onRefresh ? (
              <InfiniteListUpdates onRefresh={onRefresh} />
            ) : null}
            <div
              ref={tableRef}
              tabIndex={0}
              role="region"
              aria-labelledby="sign-in-history-heading"
              className="bg-muted focus-visible:outline-ring h-[22.25rem] min-h-[13.75rem] overflow-auto overscroll-auto rounded-t-lg outline-offset-2 focus-visible:outline-2 xl:h-auto xl:min-h-40 xl:flex-1"
            >
              <table
                aria-labelledby="sign-in-history-heading"
                className="w-full table-fixed border-separate border-spacing-0 max-sm:block"
              >
                <colgroup className="max-sm:hidden">
                  <col className="w-[26%]" />
                  <col className="w-[24%]" />
                  <col className="w-[21%]" />
                  <col className="w-[29%]" />
                </colgroup>
                <thead className="max-sm:hidden">
                  <tr>
                    <th
                      scope="col"
                      className="bg-popover text-muted-foreground sticky top-0 z-10 h-8 px-3 text-left text-xs font-medium"
                    >
                      Event
                    </th>
                    <th
                      scope="col"
                      className="bg-popover text-muted-foreground sticky top-0 z-10 h-8 px-3 text-left text-xs font-medium"
                    >
                      Device
                    </th>
                    <th
                      scope="col"
                      className="bg-popover text-muted-foreground sticky top-0 z-10 h-8 px-3 text-left text-xs font-medium"
                    >
                      Address
                    </th>
                    <th
                      scope="col"
                      className="bg-popover text-muted-foreground sticky top-0 z-10 h-8 px-3 text-left text-xs font-medium"
                    >
                      Time
                    </th>
                  </tr>
                </thead>
                <tbody className="max-sm:block">
                  {state.rows.map((row) => (
                    <HistoryRow key={row.key} row={row} timeState={timeState} />
                  ))}
                </tbody>
              </table>
              <InfiniteListEnd
                hasMore={state.hasMore}
                loadingMore={state.loadingMore}
                error={state.loadError}
                loadedPages={state.loadedPages}
                itemCount={state.rows.length}
                stalled={state.stalled}
                hasUpdates={Boolean(state.hasUpdates || state.stalled)}
                sentinelRef={sentinelRef}
                loadMoreButtonRef={loadMoreButtonRef}
                containerRef={endContainerRef}
                statusRef={statusRef}
                endRef={endRef}
                retryTargetRef={retryTargetRef}
                onLoadMore={onLoadMore}
                onRetry={onRetryMore ?? onLoadMore}
                onRefresh={onRefresh}
              />
            </div>
            <InfiniteListFooter
              total={state.total}
              totalIsCapped={state.totalIsCapped}
              one="event"
              many="events"
              showBackToTop={state.showBackToTop}
              onBackToTop={onBackToTop ?? (() => {})}
              className="rounded-b-lg"
            />
          </div>
        ) : null}
      </LoadingRegion>
    </div>
  );
}

function HistoryRow({
  row,
  timeState,
}: {
  row: SignInEventWords;
  timeState: SettingsRegion["state"];
}) {
  const Icon = ICONS[row.kind];
  const time =
    timeState === "loading" ? "Loading organization date settings…" : row.time;
  const shortened = row.label !== row.sentence;
  return (
    <tr
      data-history-key={row.key}
      tabIndex={-1}
      className="group hover:bg-tint-hover focus-visible:outline-ring max-sm:border-border outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:border-t max-sm:px-3 max-sm:py-2 max-sm:first:border-t-0"
    >
      <td
        title={row.sentence}
        className={cn(
          "border-border/70 h-8 overflow-hidden border-t px-3 text-[0.8125rem] font-medium text-ellipsis whitespace-nowrap group-first:border-t-0 max-sm:h-5 max-sm:border-0 max-sm:p-0",
          row.tone === "danger"
            ? "text-danger-text"
            : row.tone === "warn"
              ? "text-warn-text"
              : "text-foreground",
        )}
      >
        <span className="inline-flex max-w-full min-w-0 items-center gap-2">
          <Icon
            aria-hidden="true"
            className={cn("size-3.5 shrink-0", TONES[row.tone])}
          />
          <span className="truncate" aria-hidden={shortened ? true : undefined}>
            {row.label}
          </span>
          {shortened ? <span className="sr-only">{row.sentence}</span> : null}
        </span>
      </td>
      <td
        title={row.userAgent ?? row.device}
        className="border-border/70 text-muted-foreground h-8 overflow-hidden border-t px-3 text-[0.8125rem] text-ellipsis whitespace-nowrap group-first:border-t-0 max-sm:col-start-1 max-sm:row-start-2 max-sm:h-5 max-sm:border-0 max-sm:p-0 max-sm:pl-6"
      >
        {row.device}
      </td>
      <td
        title={row.address}
        className="border-border/70 text-muted-foreground h-8 overflow-hidden border-t px-3 text-[0.8125rem] text-ellipsis whitespace-nowrap tabular-nums group-first:border-t-0 max-sm:col-start-2 max-sm:row-start-2 max-sm:h-5 max-sm:max-w-[9.375rem] max-sm:border-0 max-sm:p-0 max-sm:text-right"
      >
        {row.address}
      </td>
      <td
        title={time}
        className="border-border/70 text-muted-foreground h-8 overflow-hidden border-t px-3 text-[0.8125rem] text-ellipsis whitespace-nowrap tabular-nums group-first:border-t-0 max-sm:col-start-2 max-sm:row-start-1 max-sm:h-5 max-sm:border-0 max-sm:p-0 max-sm:text-right"
      >
        {time}
      </td>
    </tr>
  );
}

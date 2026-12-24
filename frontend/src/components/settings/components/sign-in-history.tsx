"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  LogIn,
  LogOut,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import {
  listOwnSignInEvents,
  SIGN_IN_EVENT_PAGE_SIZE,
  type SignInEvent,
  type SignInEventPage,
} from "@/components/systems/platform/adapters/account-api";
import {
  platformKeys,
  signInHistoryOptions,
} from "@/components/systems/platform/adapters/platform-queries";
import { apiErrorReference } from "@/lib/api-errors";
import { listNumberText, listTotalText } from "@/lib/list-pagination";
import { cn } from "@/lib/utils";

import { signInEventWords, type SignInEventWords } from "../domain/sessions";
import type { SettingsRegion } from "../hooks/use-settings-region";
import { SignInHistorySkeleton } from "./loading-skeletons";

export type SignInHistoryState =
  /** The identity read failed; the sessions block shows that error. */
  | { kind: "waiting" }
  | { kind: "loading" }
  | { kind: "error"; reference: string | undefined }
  | {
      kind: "rows";
      rows: SignInEventWords[];
      page: number;
      start: number;
      end: number;
      total: number;
      totalIsCapped: boolean;
      hasMore: boolean;
      loading?: "newer" | "older";
      pageError?: { message: string; reference: string | undefined };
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

/**
 * Sign-in history (N11, docs/specs/system-health.md D9): a fixed-height
 * four-column table with ten events per page and Newer/Older controls.
 * Page 1 uses the cached query so ending a session updates it; pages after
 * the first stay pinned to the rows they loaded until the person switches
 * pages, so new sign-ins never shift rows under their eyes.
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
  const query = useQuery(signInHistoryOptions(accountId));
  const [loaded, setLoaded] = useState<{
    accountId: string;
    page: number;
    data: SignInEventPage;
  } | null>(null);
  const [navigating, setNavigating] = useState<{
    accountId: string;
    direction: "newer" | "older";
  } | null>(null);
  const [pageError, setPageError] = useState<{
    accountId: string;
    direction: "newer" | "older";
    message: string;
    reference: string | undefined;
  } | null>(null);
  const tableRef = useRef<HTMLDivElement | null>(null);
  const newerRef = useRef<HTMLButtonElement | null>(null);
  const olderRef = useRef<HTMLButtonElement | null>(null);
  const requestSeq = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      requestSeq.current += 1;
      controllerRef.current?.abort();
    };
  }, [accountId]);

  const activeLoaded = loaded && loaded.accountId === accountId ? loaded : null;
  const currentPage = activeLoaded ? activeLoaded.page : 0;
  const activeData = activeLoaded ? activeLoaded.data : query.data;
  const activeLoading =
    navigating && navigating.accountId === accountId
      ? navigating.direction
      : undefined;
  const activeError =
    pageError && pageError.accountId === accountId ? pageError : null;

  let state: SignInHistoryState;
  if (activeData) {
    const start =
      activeData.items.length === 0 ? 0 : activeData.pagination.offset + 1;
    const end =
      activeData.items.length === 0
        ? 0
        : activeData.pagination.offset + activeData.items.length;
    state = {
      kind: "rows",
      rows: activeData.items.map((event) =>
        signInEventWords(event, region.display),
      ),
      page: currentPage,
      start,
      end,
      total: activeData.pagination.total,
      totalIsCapped: activeData.pagination.total_is_capped,
      hasMore: activeData.pagination.has_more,
      loading: activeLoading,
      pageError: activeError
        ? { message: activeError.message, reference: activeError.reference }
        : undefined,
    };
  } else if (!accountId && identityFailed) state = { kind: "waiting" };
  else if (query.isError)
    state = { kind: "error", reference: apiErrorReference(query.error) };
  else state = { kind: "loading" };

  async function goToPage(direction: "newer" | "older") {
    if (!activeData || activeLoading) return;
    const nextPage =
      direction === "older" ? currentPage + 1 : Math.max(0, currentPage - 1);
    if (direction === "older" && !activeData.pagination.has_more) return;
    if (direction === "newer" && currentPage === 0) return;

    const seq = (requestSeq.current += 1);
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestedAccount = accountId;

    setNavigating({ accountId: requestedAccount, direction });
    setPageError(null);
    try {
      const nextData = await listOwnSignInEvents(
        nextPage * SIGN_IN_EVENT_PAGE_SIZE,
        controller.signal,
      );
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      if (nextPage === 0) {
        queryClient.setQueryData(
          platformKeys.signInHistory(requestedAccount),
          nextData,
        );
        setLoaded(null);
      } else {
        setLoaded({
          accountId: requestedAccount,
          page: nextPage,
          data: nextData,
        });
      }
      if (tableRef.current) tableRef.current.scrollTop = 0;
      if (direction === "newer" && nextPage === 0)
        requestAnimationFrame(() => olderRef.current?.focus());
      else if (direction === "older" && !nextData.pagination.has_more)
        requestAnimationFrame(() => newerRef.current?.focus());
    } catch (error) {
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      setPageError({
        accountId: requestedAccount,
        direction,
        message:
          direction === "older"
            ? "Older sign-in events could not be loaded."
            : "Sign-in events could not be loaded.",
        reference: apiErrorReference(error),
      });
    } finally {
      if (seq === requestSeq.current) {
        controllerRef.current = null;
        setNavigating(null);
      }
    }
  }

  return (
    <SignInHistoryView
      state={state}
      timeState={region.state}
      tableRef={tableRef}
      newerRef={newerRef}
      olderRef={olderRef}
      onRetry={() => void query.refetch()}
      onPageChange={(direction) => void goToPage(direction)}
      onRetryPage={() => {
        if (activeError) void goToPage(activeError.direction);
      }}
    />
  );
}

/** The fixed four-column sign-in history table and its pager (N11, D9). */
export function SignInHistoryView({
  state,
  timeState,
  tableRef,
  newerRef,
  olderRef,
  onRetry,
  onPageChange,
  onRetryPage,
}: {
  state: SignInHistoryState;
  timeState: SettingsRegion["state"];
  tableRef?: Ref<HTMLDivElement>;
  newerRef?: Ref<HTMLButtonElement>;
  olderRef?: Ref<HTMLButtonElement>;
  onRetry: () => void;
  onPageChange: (direction: "newer" | "older") => void;
  onRetryPage?: () => void;
}) {
  const busy = state.kind === "rows" && state.loading !== undefined;
  return (
    <div className="flex min-w-0 flex-col xl:min-h-0 xl:flex-1">
      <h3
        id="sign-in-history-heading"
        className="text-foreground mt-2 flex min-h-10 shrink-0 items-center text-sm font-semibold"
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
            <div
              ref={tableRef}
              tabIndex={0}
              role="region"
              aria-labelledby="sign-in-history-heading"
              className="bg-muted focus-visible:outline-ring h-[22.25rem] min-h-[13.75rem] overflow-auto rounded-t-lg outline-offset-2 focus-visible:outline-2 xl:h-auto xl:min-h-40 xl:flex-1"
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
            </div>
            {state.pageError ? (
              <div className="mt-2 shrink-0">
                <ReadError
                  message={state.pageError.message}
                  reference={state.pageError.reference}
                  onRetry={() => onRetryPage?.()}
                />
              </div>
            ) : null}
            <div className="text-muted-foreground flex min-h-11 shrink-0 items-center gap-1 text-[0.8125rem] tabular-nums">
              <span role="status" className="mr-auto">
                {listNumberText(state.start)}–{listNumberText(state.end)} of{" "}
                {listTotalText(state.total, state.totalIsCapped)}
              </span>
              <Button
                ref={newerRef}
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Newer events"
                disabled={state.page === 0}
                aria-disabled={busy || undefined}
                aria-busy={state.loading === "newer" || undefined}
                onClick={() => {
                  if (!busy && state.page > 0) onPageChange("newer");
                }}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                ref={olderRef}
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Older events"
                disabled={!state.hasMore}
                aria-disabled={busy || undefined}
                aria-busy={state.loading === "older" || undefined}
                onClick={() => {
                  if (!busy && state.hasMore) onPageChange("older");
                }}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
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
    <tr className="group hover:bg-tint-hover max-sm:border-border max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:border-t max-sm:px-3 max-sm:py-2 max-sm:first:border-t-0">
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

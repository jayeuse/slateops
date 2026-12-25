"use client";
import { useDisplayRegion } from "@/components/use-display-region";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import {
  apiErrorMessage,
  apiErrorReference,
  type ApiErrorText,
} from "@/lib/api-errors";
import { requestSessionRecheck } from "@/lib/auth-api";
import { formatWorkspaceDateTime } from "@/lib/date-time";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DataTableCard } from "@/components/ui/data-table";
import {
  InfiniteListEnd,
  InfiniteListFooter,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
} from "../../shared/runtime/workspace-identity";
import { JobsListSkeleton } from "./manage-loading-skeletons";
import { workspaceCalendarQueryOptions } from "../adapters/workspace-api";
import {
  listManageJobs,
  manageJobIdentity,
  retryManageJob,
  type ManageJob,
  type ManageJobIdentity,
} from "../adapters/jobs-api";
import {
  fenceManageJobsReads,
  getManageJobsRecovery,
  isManageJobsDenied,
  manageJobsListOptions,
  manageKeys,
  setManageJobsDenied,
  setManageJobsRecovery,
  type ManageJobsRecovery,
} from "../adapters/manage-queries";
import { jobSubject } from "../domain/job-rules";
import { JobsRows } from "./jobs-rows";
import { JobsToolbar } from "./jobs-toolbar";

/**
 * Manage Jobs (MD9): the toolbar, then one panel whose list is the only part
 * that scrolls from 1280px, then the page footer. This component owns the
 * filters, the reads and the retry command with its recovery; the rules and
 * words are in `domain/job-rules.ts`.
 */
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

export default function ManageJobs({ admitted }: { admitted: boolean }) {
  const client = useQueryClient();
  const [kind, setKind] = useState("");
  const [state, setState] = useState("");
  const [listVersion, setListVersion] = useState(0);
  // Below 1280px Jobs shows list rows, where the subject reads in full.
  const desktop = useDesktop();
  const narrow = !desktop;
  const [recovery, setRecovery] = useState<ManageJobsRecovery | null>(() =>
    getManageJobsRecovery(client),
  );
  const [requiresRead, setRequiresRead] = useState(
    () => !admitted || Boolean(getManageJobsRecovery(client)?.readFirst),
  );
  const [readBusy, setReadBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  // Each message keeps the failed request's reference until it renders (D1.6,
  // docs/specs/system-health.md).
  const [readError, setReadError] = useState<ApiErrorText | null>(null);
  const [commandError, setCommandError] = useState<ApiErrorText | null>(null);
  const viewerId = useVerifiedWorkspaceUserId();
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const rootRef = useRef<HTMLElement | null>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const focusTopRef = useRef<HTMLElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  useLayoutEffect(() => {
    focusTopRef.current = headingRef.current;
  });
  const live = useRef(false);
  const epoch = useRef(0);
  const admission = useRef(admitted);
  const command = useRef<AbortController | null>(null);
  const reading = useRef(false);
  const denied = isManageJobsDenied(client);
  const request = {
    kind: kind || undefined,
    state: state || undefined,
    limit: FULL_PAGE_SIZE,
    offset: 0,
  };
  const requestRef = useRef(request);
  useLayoutEffect(() => {
    requestRef.current = request;
  });
  const query = useQuery({
    ...manageJobsListOptions(request, client),
    enabled: admitted && !denied && !requiresRead,
  });
  const calendar = useQuery({
    ...workspaceCalendarQueryOptions(),
    enabled: admitted,
  });
  const displayRegion = useDisplayRegion(calendar.data);
  const storeRecovery = useCallback(
    (value: ManageJobsRecovery | null) => {
      setManageJobsRecovery(client, value);
      setRecovery(value);
    },
    [client],
  );
  const owns = (started: number) =>
    live.current && admission.current && epoch.current === started;

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      epoch.current += 1;
      command.current?.abort();
      fenceManageJobsReads(client);
      void client.cancelQueries({ queryKey: manageKeys.jobs() });
    };
  }, [client]);
  useLayoutEffect(() => {
    admission.current = admitted;
    if (!admitted || denied) {
      epoch.current += 1;
      command.current?.abort();
      command.current = null;
      fenceManageJobsReads(client);
      void client.cancelQueries({ queryKey: manageKeys.jobs() });
      if (denied) client.removeQueries({ queryKey: manageKeys.jobs() });
      setRequiresRead(true);
      setPending(null);
      reading.current = false;
      setReadBusy(false);
    }
  }, [admitted, denied, client]);

  const freshRead = useCallback(async (): Promise<boolean> => {
    if (!admission.current || !live.current || reading.current) return false;
    reading.current = true;
    const started = epoch.current;
    setReadBusy(true);
    setReadError(null);
    try {
      await client.cancelQueries({ queryKey: manageKeys.jobs() });
      await client.fetchQuery({
        ...manageJobsListOptions(
          {
            kind: kind || undefined,
            state: state || undefined,
            limit: FULL_PAGE_SIZE,
            offset: 0,
          },
          client,
        ),
        staleTime: 0,
      });
      if (!live.current || !admission.current || epoch.current !== started)
        return false;
      setManageJobsDenied(client, false);
      setRequiresRead(false);
      setReadError(null);
      const saved = getManageJobsRecovery(client);
      if (saved)
        storeRecovery(
          saved.confirmed || saved.kind !== "backup"
            ? null
            : { ...saved, readFirst: false },
        );
      return true;
    } catch (error) {
      if (live.current && admission.current && epoch.current === started) {
        setReadError({
          message: `Jobs could not be loaded. ${apiErrorMessage(error, "Try again.")}`,
          reference: apiErrorReference(error),
        });
        if (
          error instanceof ApiError &&
          ["mfa_required", "ip_not_allowed"].includes(error.code ?? "")
        )
          requestSessionRecheck();
      }
      return false;
    } finally {
      if (live.current && epoch.current === started) {
        reading.current = false;
        setReadBusy(false);
      }
    }
  }, [client, kind, state, storeRecovery]);
  useEffect(() => {
    if (admitted && requiresRead && !denied) void freshRead();
  }, [admitted, requiresRead, denied, freshRead]);
  const refreshJobs = useCallback(async () => {
    const ok = await freshRead();
    if (ok) {
      setListVersion((value) => value + 1);
      setReadError(null);
    }
  }, [freshRead]);

  const allowed = admitted && !denied && !requiresRead;
  const jobsFirstPage = useMemo<InfinitePage<ManageJob> | null>(() => {
    if (!allowed || !query.data) return null;
    const p = query.data.pagination;
    return {
      items: query.data.items,
      hasMore: p.has_more,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.total_is_capped,
    };
  }, [allowed, query.data]);
  const jobsReadAt = readStamp(query);
  const loadNextJobsPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<ManageJob>> => {
      const next = await listManageJobs({
        ...requestRef.current,
        offset,
        signal,
      });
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
  const handleJobsAccessLost = useCallback(
    (error: ApiError) => {
      if (error.status === 403) setManageJobsDenied(client, true);
      recordListDenial(client, [manageKeys.jobs()], error);
    },
    [client],
  );
  const refreshJobsPageOne = useCallback(async () => {
    const result = await query.refetch();
    if (result.isError) throw result.error;
  }, [query]);
  const handleJobsFocus = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);
  const resetKey = JSON.stringify({
    kind,
    state,
    listVersion,
    viewerId,
    organizationId,
  });
  const list = useInfiniteList<ManageJob>({
    resetKey,
    firstPage: jobsFirstPage,
    firstPageError: query.error,
    readAt: jobsReadAt,
    getId: manageJobIdentity,
    loadPage: loadNextJobsPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More jobs could not be loaded.",
    onRefresh: refreshJobsPageOne,
    onAccessLost: handleJobsAccessLost,
    scrollElement: desktop ? scrollContainer : null,
    enabled: allowed,
    onFocusItem: handleJobsFocus,
    focusTopRef,
  });
  const rows = allowed ? list.items : [];
  useEffect(() => {
    if (!pendingFocusId) return;
    const row = rootRef.current?.querySelector<HTMLElement>(
      `[data-job-id="${CSS.escape(pendingFocusId)}"]`,
    );
    if (!row) return;
    const target =
      row.querySelector<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? row;
    target.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, rows]);
  const readingFailed = Boolean(readError || query.error);
  const readPending = readBusy || query.isFetching;
  const commandsBlocked =
    !admitted ||
    denied ||
    requiresRead ||
    readingFailed ||
    readPending ||
    pending !== null ||
    recovery !== null;
  async function retry(target: ManageJobIdentity, replay = false) {
    const saved = getManageJobsRecovery(client);
    if (
      !admission.current ||
      denied ||
      command.current ||
      pending !== null ||
      readPending ||
      readingFailed ||
      requiresRead
    )
      return;
    if (
      replay
        ? !saved?.key || saved.readFirst || saved.confirmed
        : saved !== null ||
          !rows.some(
            (row) =>
              manageJobIdentity(row) === manageJobIdentity(target) &&
              row.canRetry,
          )
    )
      return;
    const actual = replay ? saved! : target;
    const key = replay
      ? saved!.key
      : target.kind === "backup"
        ? crypto.randomUUID()
        : undefined;
    const started = ++epoch.current;
    const controller = new AbortController();
    command.current = controller;
    fenceManageJobsReads(client);
    const attempt: ManageJobsRecovery = {
      kind: actual.kind,
      id: actual.id,
      key,
      readFirst: true,
      confirmed: false,
    };
    storeRecovery(attempt);
    setPending(manageJobIdentity(actual));
    setCommandError(null);
    try {
      const updated = await retryManageJob(actual, {
        key,
        signal: controller.signal,
      });
      if (!owns(started)) return;
      storeRecovery({ ...attempt, confirmed: true });
      toast.add({ title: "Retry requested.", type: "success" });
      if (actual.kind === "backup") {
        void client.invalidateQueries({ queryKey: manageKeys.backups() });
        void client.invalidateQueries({ queryKey: manageKeys.backupStatus() });
        const ok = await freshRead();
        if (ok && list.loadedPages > 1) await list.refresh({ own: true });
      } else {
        list.patchItem(manageJobIdentity(updated), () => updated);
        await freshRead();
      }
    } catch (error) {
      if (!owns(started)) return;
      const refusal =
        error instanceof ApiError && [401, 403].includes(error.status);
      const known =
        error instanceof ApiError && [404, 409, 422].includes(error.status);
      if (refusal && error.status === 403) setManageJobsDenied(client, true);
      if (known || refusal) {
        storeRecovery(null);
        setCommandError({
          message: apiErrorMessage(error, "The retry could not be requested."),
          reference: apiErrorReference(error),
        });
      } else {
        setCommandError({
          message:
            "The retry could not be confirmed. Reload Jobs to see its state.",
          reference: apiErrorReference(error),
        });
        setRequiresRead(true);
      }
      if (
        error instanceof ApiError &&
        ["mfa_required", "ip_not_allowed"].includes(error.code ?? "")
      )
        requestSessionRecheck();
      if (!refusal) {
        const ok = await freshRead();
        if (ok && list.loadedPages > 1) await list.refresh({ own: true });
      }
    } finally {
      if (owns(started)) {
        setPending(null);
        command.current = null;
      }
    }
  }
  const formatTime = (value: string) =>
    displayRegion
      ? formatWorkspaceDateTime(value, displayRegion, {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "Date unavailable";
  const error: ApiErrorText | null =
    readError ??
    (query.error
      ? {
          message: `Jobs could not be loaded. ${apiErrorMessage(query.error, "Try again.")}`,
          reference: apiErrorReference(query.error),
        }
      : denied
        ? {
            message: "Jobs could not be loaded. You do not have access.",
            reference: undefined,
          }
        : null);
  const controlsLocked = pending !== null || recovery !== null || readBusy;
  const pendingRow = pending
    ? rows.find((row) => manageJobIdentity(row) === pending)
    : undefined;
  const changeFilters = (next: { kind?: string; state?: string }) => {
    // A pending command or read owns the filters; chips and quick filters
    // are disabled then, and a late event changes nothing.
    if (controlsLocked) return;
    if (next.kind !== undefined) setKind(next.kind);
    if (next.state !== undefined) setState(next.state);
    setReadError(null);
  };
  // The page shows the notice for an account that is not an administrator;
  // until the role is verified, Jobs waits without a request.
  if (!admitted)
    return (
      <div role="status" className="flex min-w-0 flex-col gap-4">
        <span className="sr-only">Checking your access…</span>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  return (
    <section
      ref={rootRef}
      aria-label="Jobs workspace"
      className="manage-fill flex min-w-0 flex-col gap-4"
    >
      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        Jobs list
      </h2>
      {pending !== null ? (
        <p role="status" className="text-muted-foreground shrink-0 text-sm">
          {pendingRow ? `Retrying ${jobSubject(pendingRow)}…` : "Retrying…"}
        </p>
      ) : null}
      {commandError ? (
        // A retry that failed or could not be confirmed is an error.
        <Alert
          role="alert"
          variant="destructive"
          className="shrink-0"
          reference={commandError.reference}
        >
          <p>{commandError.message}</p>
        </Alert>
      ) : null}
      {recovery?.kind === "backup" &&
      !recovery.confirmed &&
      pending === null ? (
        <Button
          variant="outline"
          className="shrink-0 self-start"
          disabled={
            recovery.readFirst ||
            requiresRead ||
            readBusy ||
            readingFailed ||
            denied
          }
          onClick={() => void retry(recovery, true)}
        >
          Check retry result
        </Button>
      ) : null}
      {/* The toolbar sits above the table card, as on Audit (Phase 8). */}
      <div className="shrink-0">
        <JobsToolbar
          kind={kind}
          state={state}
          onKindChange={(value) => changeFilters({ kind: value })}
          onStateChange={(value) => changeFilters({ state: value })}
          onClearAll={() => changeFilters({ kind: "", state: "" })}
          locked={controlsLocked}
          refreshDisabled={pending !== null || readBusy}
          onRefresh={() => void refreshJobs()}
        />
      </div>
      <DataTableCard className="manage-fill overflow-clip">
        {error ? (
          <ReadError
            message={error.message}
            reference={error.reference}
            retrying={readBusy}
            disabled={pending !== null}
            onRetry={() => void freshRead()}
            className="m-3 w-auto"
          />
        ) : null}
        {/* From 1280px this is the one part that scrolls; globals.css keeps
            the table header pinned to it. */}
        <div ref={setScrollContainer} className="manage-scroll min-w-0">
          <LoadingRegion
            loading={
              !denied && (readBusy || query.isPending) && rows.length === 0
            }
            label="Loading Jobs…"
            skeleton={<JobsListSkeleton />}
          >
            <JobsRows
              rows={rows}
              list={narrow}
              formatTime={formatTime}
              blocked={commandsBlocked}
              onRetry={(row) => void retry(row)}
              empty={
                denied || requiresRead || error
                  ? "Jobs are unavailable."
                  : "No jobs match these filters."
              }
              scrollElement={desktop ? scrollContainer : null}
              pendingFocusId={pendingFocusId}
              scrollToIndexRef={scrollToIndexRef}
              total={list.total}
              totalIsCapped={list.totalIsCapped}
            />
            {!denied && !requiresRead ? (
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
            ) : null}
          </LoadingRegion>
        </div>
        {!denied && !requiresRead && list.total !== null ? (
          <InfiniteListFooter
            total={list.total}
            totalIsCapped={list.totalIsCapped}
            one="job"
            many="jobs"
            showBackToTop={list.showBackToTop}
            onBackToTop={list.backToTop}
          />
        ) : null}
      </DataTableCard>
    </section>
  );
}

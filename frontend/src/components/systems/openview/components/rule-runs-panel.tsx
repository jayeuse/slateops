"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { ReadError } from "@/components/ui/read-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InfiniteListEnd } from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { SheetDescription } from "@/components/ui/sheet";
import { apiErrorReference } from "@/lib/api-errors";
import { ApiError } from "@/lib/api";
import type { WorkspaceRegion } from "@/lib/date-time";
import {
  openViewKeys,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import {
  listAutomationRuns,
  type AutomationRun,
  type AutomationRunPostInfo,
  type AutomationRunState,
  type ModuleAutomation,
} from "../adapters/rules-api";
import { ruleRunsOptions } from "../adapters/rules-queries";
import {
  AUTOMATION_RUN_STATE_LABELS,
  automationRunReasonText,
} from "../domain/rule-words";
import {
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import {
  automationRunBadgeVariant,
  formatAutomationTimestamp,
} from "./module-rules-section";
import { RuleRunsRowsSkeleton } from "./openview-sheet-skeletons";

const RUNS_PAGE_SIZE = PANEL_PAGE_SIZE;

const RUN_STATES: readonly AutomationRunState[] = [
  "succeeded",
  "failed",
  "stopped_loop",
  "skipped",
  "refused",
];

function RunsListSkeleton() {
  return <RuleRunsRowsSkeleton />;
}

function PostDeliveryLabel({ post }: { post: AutomationRunPostInfo }) {
  if (post.state === "sent") {
    return <Badge variant="success">Post sent</Badge>;
  }
  if (post.state === "pending") {
    return <Badge variant="outline">Post pending</Badge>;
  }
  const text = post.failure?.trim()
    ? post.failure.startsWith("Post failed")
      ? post.failure
      : `Post failed: ${post.failure}`
    : "Post failed";
  return (
    <Badge variant="destructive" className="max-w-full wrap-anywhere">
      {text}
    </Badge>
  );
}

export type RuleRunsPanelBodyProps = {
  ruleName: string;
  moduleName: string;
  runs: readonly AutomationRun[];
  loading: boolean;
  refreshing: boolean;
  error: unknown;
  stateFilter: AutomationRunState | "";
  region?: WorkspaceRegion;
  titleAsPlainHeading?: boolean;
  onStateFilterChange: (next: AutomationRunState | "") => void;
  onRefresh: () => void;
  onClose: () => void;
  /** The shared end control: sentinel, loading rows, error, Load more, end. */
  end?: ReactNode;
  /** The first header row; lets the sheet find its scrolling panel. */
  rootRef?: Ref<HTMLDivElement>;
};

/** Presentational automation runs panel body inside `AutomationSheetFrame`. */
export function RuleRunsPanelBody({
  ruleName,
  moduleName,
  runs,
  loading,
  refreshing,
  error,
  stateFilter,
  region,
  titleAsPlainHeading = false,
  onStateFilterChange,
  onRefresh,
  onClose,
  end,
  rootRef,
}: RuleRunsPanelBodyProps) {
  const id = useId();
  const stateFilterId = `${id}-state-filter`;
  const description = titleAsPlainHeading ? (
    <p className="text-muted-foreground text-xs">Recent runs on {moduleName}</p>
  ) : (
    <SheetDescription className="text-xs">
      Recent runs on {moduleName}
    </SheetDescription>
  );

  return (
    <AutomationSheetFrame
      titleText={`${ruleName} runs`}
      description={description}
      onCancel={onClose}
      titleAsPlainHeading={titleAsPlainHeading}
      footer={
        <Button
          type="button"
          variant="outline"
          className="max-sm:flex-1"
          onClick={onClose}
        >
          Close
        </Button>
      }
    >
      <div
        ref={rootRef}
        className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label
            htmlFor={stateFilterId}
            className="text-muted-foreground text-xs"
          >
            Run state
          </label>
          <NativeSelect
            id={stateFilterId}
            className="w-full"
            value={stateFilter}
            onChange={(event) =>
              onStateFilterChange(event.target.value as AutomationRunState | "")
            }
          >
            <NativeSelectOption value="">All states</NativeSelectOption>
            {RUN_STATES.map((state) => (
              <NativeSelectOption key={state} value={state}>
                {AUTOMATION_RUN_STATE_LABELS[state]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          pending={refreshing}
          pendingLabel="Refreshing…"
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {error && runs.length > 0 ? (
        <ReadError
          message="Runs could not refresh."
          reference={apiErrorReference(error)}
          onRetry={onRefresh}
        />
      ) : null}

      <LoadingRegion
        loading={loading}
        label="Loading runs…"
        skeleton={<RunsListSkeleton />}
      >
        {error && runs.length === 0 ? (
          <ReadError
            message="Runs could not load."
            reference={apiErrorReference(error)}
            onRetry={onRefresh}
          />
        ) : runs.length === 0 ? (
          <div className="bg-muted shadow-well border-border rounded-container flex min-h-14 items-center border border-dashed px-4 py-5 text-sm">
            <span className="font-medium">
              {stateFilter ? "No matching runs" : "No runs yet"}
            </span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <div className="bg-popover text-popover-foreground rounded-container w-full min-w-0 overflow-hidden border shadow-xs">
              <ul
                aria-label={`${ruleName} runs`}
                className="divide-border flex min-w-0 flex-col divide-y"
              >
                {runs.map((run) => {
                  const stateLabel = AUTOMATION_RUN_STATE_LABELS[run.state];
                  const reasonText = automationRunReasonText(run);
                  const showReason =
                    reasonText.trim().length > 0 && reasonText !== stateLabel;
                  const badgeLabel =
                    run.state === "skipped" &&
                    showReason &&
                    !reasonText.startsWith("Conditions not met")
                      ? "Skipped"
                      : stateLabel;
                  const timeText = formatAutomationTimestamp(
                    run.createdAt,
                    region,
                  );
                  const subjectTitle =
                    run.recordId === null ? "Scheduled run" : run.recordTitle;
                  return (
                    <li
                      key={run.id}
                      data-run-id={run.id}
                      tabIndex={-1}
                      className="flex min-w-0 flex-col gap-2 px-4 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <Badge variant={automationRunBadgeVariant(run.state)}>
                          {badgeLabel}
                        </Badge>
                        {timeText ? (
                          <span className="text-muted-foreground text-xs tabular-nums">
                            {timeText}
                          </span>
                        ) : null}
                      </div>
                      {subjectTitle ? (
                        <p className="text-sm font-medium wrap-anywhere">
                          {subjectTitle}
                        </p>
                      ) : null}
                      {showReason ? (
                        <p className="text-muted-foreground text-xs wrap-anywhere">
                          {reasonText}
                        </p>
                      ) : null}
                      {run.posts.length > 0 ? (
                        <div className="flex flex-wrap gap-2 pt-0">
                          {run.posts.map((post, idx) => (
                            <PostDeliveryLabel
                              key={`${run.id}-post-${idx}`}
                              post={post}
                            />
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>

            {end}
          </div>
        )}
      </LoadingRegion>
    </AutomationSheetFrame>
  );
}

export type RuleRunsPanelProps = {
  rule: Pick<ModuleAutomation, "id" | "name">;
  moduleName: string;
  region?: WorkspaceRegion;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

/**
 * Right-side panel listing an automation rule's execution runs with state filtering
 * and offset pagination (`docs/specs/automations-engine.md` section 7.2 item 10 & 7.4).
 */
export function RuleRunsPanel({
  rule,
  moduleName,
  region,
  onClose,
  returnFocus,
}: RuleRunsPanelProps) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const { open, closing, requestClose, onOpenChangeComplete } =
    useAutomationSheetPresence(onClose);
  const [rootRef, setRootRef] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootRef?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootRef]);
  const [stateFilter, setStateFilter] = useState<AutomationRunState | "">("");
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        ruleId: rule.id,
        stateFilter,
        limit: RUNS_PAGE_SIZE,
      }),
    [rule.id, stateFilter],
  );
  const runsQuery = useQuery({
    ...ruleRunsOptions(rule.id, {
      limit: RUNS_PAGE_SIZE,
      offset: 0,
      sortOrder: "desc",
      state: stateFilter || undefined,
    }),
    staleTime: 0,
    refetchOnMount: "always",
    enabled: !suspended,
  });
  const firstPage = useMemo<InfinitePage<AutomationRun> | null>(() => {
    if (!runsQuery.data) return null;
    const p = runsQuery.data.pagination;
    return {
      items: runsQuery.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [runsQuery.data]);
  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AutomationRun>> => {
      const page = await listAutomationRuns(rule.id, {
        limit: RUNS_PAGE_SIZE,
        offset,
        sortOrder: "desc",
        state: stateFilter || undefined,
        signal,
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [rule.id, stateFilter],
  );
  const queryKey = useMemo(
    () =>
      ruleRunsOptions(rule.id, {
        limit: RUNS_PAGE_SIZE,
        offset: 0,
        sortOrder: "desc",
        state: stateFilter || undefined,
      }).queryKey,
    [rule.id, stateFilter],
  );
  const refreshFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await runsQuery.refetch();
    if (result.isError) throw result.error;
  }, [client, queryKey, runsQuery]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      // Only a missing rule (404) is about this rule alone.
      recordListDenial(
        client,
        error.status === 404
          ? [openViewKeys.ruleRuns(rule.id)]
          : [["openview", "rule-runs"]],
        error,
      );
    },
    [client, rule.id],
  );
  const focusRun = useCallback((id: string) => {
    const row = [
      ...document.querySelectorAll<HTMLElement>("li[data-run-id]"),
    ].find((item) => item.dataset.runId === id);
    row?.focus();
  }, []);
  const handleFocusItem = useCallback((id: string) => focusRun(id), [focusRun]);
  const list = useInfiniteList<AutomationRun>({
    resetKey,
    firstPage,
    firstPageError: runsQuery.error,
    readAt: readStamp(runsQuery),
    getId: (run) => run.id,
    loadPage,
    overlap: 0,
    loadErrorMessage: "More runs could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
  });
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = list.items.map((run) => run.id);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusRun(newId);
  }, [focusRun, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  const reloadFirst = () => {
    if (list.accessLost) void runsQuery.refetch();
    else void list.refresh();
  };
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
      onRefresh={reloadFirst}
    />
  );

  return (
    <AutomationSheet
      open={open}
      dismissible={!closing}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) requestClose();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
      finalFocus={returnFocus}
    >
      <RuleRunsPanelBody
        ruleName={rule.name}
        moduleName={moduleName}
        runs={list.items}
        loading={runsQuery.isPending}
        refreshing={runsQuery.isFetching && !runsQuery.isPending}
        error={list.accessLost ?? (runsQuery.isError ? runsQuery.error : null)}
        stateFilter={stateFilter}
        region={region}
        onStateFilterChange={(next) => setStateFilter(next)}
        onRefresh={reloadFirst}
        onClose={requestClose}
        end={
          list.hasMore ||
          list.loadingMore ||
          Boolean(list.error) ||
          list.loadedPages > 1 ||
          list.stalled
            ? end
            : null
        }
        rootRef={setRootRef}
      />
    </AutomationSheet>
  );
}

"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { SheetDescription } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorReference } from "@/lib/api-errors";
import type { WorkspaceRegion } from "@/lib/date-time";
import { extendsRead, readStamp } from "../adapters/openview-queries";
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

const RUNS_PAGE_SIZE = 25;
const RUN_SKELETON_ROWS = ["a", "b", "c"] as const;

const RUN_STATES: readonly AutomationRunState[] = [
  "succeeded",
  "failed",
  "stopped_loop",
  "skipped",
  "refused",
];

function RunsListSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="bg-popover text-popover-foreground rounded-container w-full min-w-0 overflow-hidden border shadow-xs"
    >
      <ul className="divide-border flex min-w-0 flex-col divide-y">
        {RUN_SKELETON_ROWS.map((row) => (
          <li key={row} className="flex min-w-0 flex-col gap-2 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-3.5 w-24" />
            </div>
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="h-3.5 w-64 max-w-full" />
          </li>
        ))}
      </ul>
    </div>
  );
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
  loadingMore: boolean;
  hasMore: boolean;
  error: unknown;
  loadMoreError?: unknown;
  stateFilter: AutomationRunState | "";
  region?: WorkspaceRegion;
  titleAsPlainHeading?: boolean;
  onStateFilterChange: (next: AutomationRunState | "") => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onClose: () => void;
};

/** Presentational automation runs panel body inside `AutomationSheetFrame`. */
export function RuleRunsPanelBody({
  ruleName,
  moduleName,
  runs,
  loading,
  refreshing,
  loadingMore,
  hasMore,
  error,
  loadMoreError = null,
  stateFilter,
  region,
  titleAsPlainHeading = false,
  onStateFilterChange,
  onRefresh,
  onLoadMore,
  onClose,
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
          className="min-h-11 max-sm:flex-1 xl:min-h-9"
          onClick={onClose}
        >
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label
            htmlFor={stateFilterId}
            className="text-muted-foreground text-xs"
          >
            Run state
          </label>
          <NativeSelect
            id={stateFilterId}
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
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
          className="min-h-11 shrink-0 xl:min-h-9"
          pending={refreshing}
          pendingLabel="Refreshing…"
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {error && runs.length > 0 ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={apiErrorReference(error)}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <span>Runs could not refresh.</span>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 shrink-0 xl:min-h-8"
            onClick={onRefresh}
          >
            Try again
          </Button>
        </Alert>
      ) : null}

      <LoadingRegion
        loading={loading}
        label="Loading runs…"
        skeleton={<RunsListSkeleton />}
      >
        {error && runs.length === 0 ? (
          <Alert
            role="alert"
            variant="destructive"
            reference={apiErrorReference(error)}
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <span>Runs could not load.</span>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 shrink-0 xl:min-h-8"
              onClick={onRefresh}
            >
              Try again
            </Button>
          </Alert>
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
                      className="flex min-w-0 flex-col gap-2 px-4 py-3"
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

            {loadMoreError ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={apiErrorReference(loadMoreError)}
              >
                More runs could not load.
              </Alert>
            ) : null}

            {hasMore ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full xl:min-h-9"
                pending={loadingMore}
                pendingLabel="Loading more…"
                onClick={onLoadMore}
              >
                Load more runs
              </Button>
            ) : null}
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
  const { open, closing, requestClose, onOpenChangeComplete } =
    useAutomationSheetPresence(onClose);
  const [stateFilter, setStateFilter] = useState<AutomationRunState | "">("");
  const [extension, setExtension] = useState<{
    filterKey: string;
    readAt: number;
    items: AutomationRun[];
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<unknown>(null);
  const loadMoreLock = useRef(false);

  const filterKey = `${rule.id}:${stateFilter}`;
  const runsQuery = useQuery({
    ...ruleRunsOptions(rule.id, {
      limit: RUNS_PAGE_SIZE,
      offset: 0,
      sortOrder: "desc",
      state: stateFilter || undefined,
    }),
    staleTime: 0,
    refetchOnMount: "always",
  });

  const firstItems = runsQuery.data?.items ?? [];
  const activeExtension =
    extension &&
    extension.filterKey === filterKey &&
    extendsRead(extension.readAt, runsQuery)
      ? extension
      : null;

  const runs = (() => {
    if (!activeExtension) return firstItems;
    const seen = new Set(firstItems.map((item) => item.id));
    return [
      ...firstItems,
      ...activeExtension.items.filter((item) => !seen.has(item.id)),
    ];
  })();
  const hasMore = activeExtension
    ? activeExtension.hasMore
    : (runsQuery.data?.pagination.hasMore ?? false);

  const handleLoadMore = async () => {
    if (loadMoreLock.current || loadingMore || !hasMore) return;
    const readAt = readStamp(runsQuery);
    if (!readAt) return;
    loadMoreLock.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextPage = await listAutomationRuns(rule.id, {
        limit: RUNS_PAGE_SIZE,
        offset: runs.length,
        sortOrder: "desc",
        state: stateFilter || undefined,
      });
      setExtension((prev) => {
        const prevItems =
          prev && prev.filterKey === filterKey && prev.readAt === readAt
            ? prev.items
            : [];
        return {
          filterKey,
          readAt,
          items: [...prevItems, ...nextPage.items],
          hasMore: nextPage.pagination.hasMore,
        };
      });
    } catch (caught) {
      setLoadMoreError(caught);
    } finally {
      loadMoreLock.current = false;
      setLoadingMore(false);
    }
  };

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
        runs={runs}
        loading={runsQuery.isPending}
        refreshing={runsQuery.isFetching && !runsQuery.isPending}
        loadingMore={loadingMore}
        hasMore={hasMore}
        error={runsQuery.isError ? runsQuery.error : null}
        loadMoreError={loadMoreError}
        stateFilter={stateFilter}
        region={region}
        onStateFilterChange={(next) => {
          setStateFilter(next);
          setExtension(null);
          setLoadMoreError(null);
        }}
        onRefresh={() => {
          setExtension(null);
          setLoadMoreError(null);
          void runsQuery.refetch();
        }}
        onLoadMore={() => void handleLoadMore()}
        onClose={requestClose}
      />
    </AutomationSheet>
  );
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleGauge, CircleX } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { LoadingRegion } from "@/components/ui/loading-region";
import { PaginationControls } from "@/components/ui/pagination-controls";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { cn } from "@/lib/utils";

import {
  HEALTH_PERIODS_FIRST_PAGE,
  listSystemHealthPeriods,
  manageSystemHealthPeriodsOptions,
} from "../adapters/system-health-periods-api";
import {
  healthPeriodKey,
  periodRow,
  timelineEmptyText,
  type HealthPeriod,
  type PeriodRow,
} from "../domain/health-rules";
import { useWorkspaceRegion } from "./backup-time";

/** A page after the first: "idle" once shown, or why it is not shown yet. */
export type PeriodPage = "idle" | "loading" | { failed: string | undefined };

/** Where the shown page sits among the pages of the last 30 days. */
export type TimelinePager = {
  pageIndex: number;
  pageCount: number;
  hasMore: boolean;
};

export type TimelineState =
  /** The session ended: the signed-out behavior applies, so nothing shows. */
  | { kind: "signed-out" }
  | { kind: "loading" }
  | { kind: "error"; reference: string | undefined }
  | {
      kind: "rows";
      rows: PeriodRow[];
      empty: string;
      pager: TimelinePager;
      page: PeriodPage;
    };

/**
 * The last 30 days under the parts (S5-C3, docs/specs/system-health.md D15),
 * one page of `HEALTH_PERIODS_FIRST_PAGE` periods at a time, so the Parts
 * card keeps its height. The first page is the cached read that polls every
 * 60 seconds; a later page is the person's own read and stays as it loaded
 * until they move again.
 */
export function SystemHealthTimeline() {
  const region = useWorkspaceRegion();
  const query = useQuery(manageSystemHealthPeriodsOptions());
  const [later, setLater] = useState<{
    pageIndex: number;
    periods: HealthPeriod[];
    hasMore: boolean;
  } | null>(null);
  const [page, setPage] = useState<PeriodPage>("idle");
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const first = query.data;

  let state: TimelineState;
  if (first) {
    const now = new Date(query.dataUpdatedAt);
    const periods = later ? later.periods : first.items;
    state = {
      kind: "rows",
      rows: periods.map((period) => periodRow(period, now, region)),
      empty: timelineEmptyText(first.oldest_sample_at, now, region),
      pager: {
        pageIndex: later?.pageIndex ?? 0,
        pageCount: Math.ceil(
          first.pagination.total / HEALTH_PERIODS_FIRST_PAGE,
        ),
        hasMore: later ? later.hasMore : first.pagination.has_more,
      },
      page,
    };
  } else if (query.error instanceof ApiError && query.error.status === 401)
    state = { kind: "signed-out" };
  else if (query.isError)
    state = { kind: "error", reference: apiErrorReference(query.error) };
  else state = { kind: "loading" };

  async function openPage(pageIndex: number) {
    if (!first || page === "loading") return;
    if (pageIndex === 0) {
      setLater(null);
      setPage("idle");
      setFocusKey(first.items[0] ? healthPeriodKey(first.items[0]) : null);
      return;
    }
    setPage("loading");
    try {
      // A press is the person's action, so a refused session refreshes.
      const read = await listSystemHealthPeriods(
        {
          limit: HEALTH_PERIODS_FIRST_PAGE,
          offset: pageIndex * HEALTH_PERIODS_FIRST_PAGE,
        },
        "person",
      );
      setLater({
        pageIndex,
        periods: read.items,
        hasMore: read.pagination.has_more,
      });
      setPage("idle");
      setFocusKey(read.items[0] ? healthPeriodKey(read.items[0]) : null);
    } catch (error) {
      setPage({ failed: apiErrorReference(error) });
    }
  }

  return (
    <TimelineView
      state={state}
      focusKey={focusKey}
      onRetry={() => void query.refetch()}
      onPage={(pageIndex) => void openPage(pageIndex)}
    />
  );
}

const errorBlockClassName =
  "flex flex-wrap items-center gap-3 rounded-[var(--radius)] border p-3";

/** The timeline for one state (D15.1 to D15.8). */
export function TimelineView({
  state,
  focusKey,
  onRetry,
  onPage,
}: {
  state: TimelineState;
  /** The first row of the page that opened last; it takes focus. */
  focusKey: string | null;
  onRetry: () => void;
  /** Opens a page; for a failed page, the same index tries it again. */
  onPage: (pageIndex: number) => void;
}) {
  const target = useRef<HTMLLIElement | null>(null);
  const [wanted, setWanted] = useState(0);
  useEffect(() => {
    if (focusKey) target.current?.focus();
  }, [focusKey]);
  const page = state.kind === "rows" ? state.page : "idle";
  const pager = state.kind === "rows" ? state.pager : null;
  const open = (pageIndex: number) => {
    setWanted(pageIndex);
    onPage(pageIndex);
  };
  return (
    <div className="border-border grid min-w-0 gap-2 border-t px-4 py-3 text-sm">
      <h3
        id="system-health-timeline"
        className="text-foreground text-sm font-semibold"
      >
        Last 30 days
      </h3>
      <LoadingRegion
        loading={state.kind === "loading"}
        label="Loading the last 30 days…"
        skeleton={
          <div aria-hidden="true" className="grid gap-1">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        }
      >
        {state.kind === "error" ? (
          <div className={errorBlockClassName}>
            <p role="alert" className="text-destructive mr-auto text-sm">
              The last 30 days could not be loaded.
            </p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 xl:min-h-8"
              onClick={onRetry}
            >
              Retry
            </Button>
            <ErrorReference id={state.reference} className="basis-full" />
          </div>
        ) : state.kind === "rows" && state.rows.length === 0 ? (
          <span className="text-muted-foreground flex min-h-11 items-center text-sm">
            {state.empty}
          </span>
        ) : state.kind === "rows" ? (
          <ol
            aria-labelledby="system-health-timeline"
            aria-busy={page === "loading" || undefined}
            className="border-border rounded-concentric @container min-w-0 border [--r-inset:16px] [--r-parent:var(--radius-container)]"
          >
            {state.rows.map((row) => (
              <PeriodItem
                key={row.key}
                row={row}
                rowRef={row.key === focusKey ? target : undefined}
              />
            ))}
          </ol>
        ) : null}
      </LoadingRegion>
      {typeof page === "object" ? (
        <div className={errorBlockClassName}>
          <p role="alert" className="text-destructive mr-auto text-sm">
            Older periods could not be loaded.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 xl:min-h-8"
            onClick={() => onPage(wanted)}
          >
            Retry
          </Button>
          <ErrorReference id={page.failed} className="basis-full" />
        </div>
      ) : null}
      {pager && (pager.pageCount > 1 || pager.hasMore) ? (
        <PaginationControls
          ariaLabel="Last 30 days pages"
          pageCount={pager.pageCount}
          pageIndex={pager.pageIndex}
          hasMore={pager.hasMore}
          onPageIndexChange={open}
        />
      ) : null}
    </div>
  );
}

/** One period in the D9.2 row grammar, with no control (D15.2). */
function PeriodItem({
  row,
  rowRef,
}: {
  row: PeriodRow;
  rowRef: Ref<HTMLLIElement> | undefined;
}) {
  const Icon = row.kind === "slow" ? CircleGauge : CircleX;
  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      className="border-border focus:ring-ring flex min-h-14 min-w-0 items-start gap-2 border-b px-3 py-2 outline-none last:border-b-0 focus:ring-2 focus:ring-inset"
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-1 size-4 shrink-0",
          row.kind === "slow" ? "text-warn-text" : "text-danger-text",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">{row.sentence}</span>
        <span className="text-muted-foreground text-[0.8125rem] tabular-nums">
          {row.meta ? (
            <>
              <span className="whitespace-nowrap">{row.meta.from}</span> to{" "}
              <span className="whitespace-nowrap">{row.meta.to}</span>
            </>
          ) : (
            "Still going"
          )}
        </span>
      </span>
    </li>
  );
}

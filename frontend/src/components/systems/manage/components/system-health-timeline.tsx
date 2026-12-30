"use client";

import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleGauge, CircleX } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { ReadError } from "@/components/ui/read-error";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  PANEL_PAGE_SIZE,
  shouldSilentRefresh,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/lib/use-media-query";

import {
  HEALTH_PERIODS_FIRST_PAGE,
  listSystemHealthPeriods,
  type HealthPeriodsPage,
} from "../adapters/system-health-periods-api";
import { manageKeys } from "../adapters/manage-queries";
import {
  healthPeriodKey,
  periodRow,
  timelineEmptyText,
  type HealthPeriod,
  type PeriodRow,
} from "../domain/health-rules";
import { useWorkspaceRegion } from "./backup-time";
import { TimelineRowsSkeleton } from "./manage-loading-skeletons";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";

export type TimelineState =
  /** The session ended: the signed-out behavior applies, so nothing shows. */
  | { kind: "signed-out" }
  | { kind: "loading" }
  | { kind: "error"; reference: string | undefined }
  | {
      kind: "rows";
      rows: PeriodRow[];
      empty: string;
    };

const getPeriodId = (period: HealthPeriod) => healthPeriodKey(period);

const DESKTOP_QUERY = "(min-width: 80rem)";

export type HealthPeriodsSource = {
  queryKey: readonly unknown[];
  list: (
    page: { limit: number; offset: number },
    origin: "person" | "background",
    signal?: AbortSignal,
  ) => Promise<HealthPeriodsPage>;
};

const DEFAULT_HEALTH_PERIODS_SOURCE: HealthPeriodsSource = {
  queryKey: manageKeys.systemHealthPeriods(),
  list: listSystemHealthPeriods,
};

/**
 * The last 30 days under the parts (S5-C3, docs/specs/system-health.md D15),
 * loading 20 periods at a time as the parts pane scrolls. The first page is
 * the cached read that polls every 60 seconds; a later page is the person's
 * own read. A live poll refreshes silently at the top; scrolled down it keeps
 * the rows still and offers Refresh.
 */
export function SystemHealthTimeline({
  source = DEFAULT_HEALTH_PERIODS_SOURCE,
}: {
  source?: HealthPeriodsSource;
} = {}) {
  const region = useWorkspaceRegion();
  const client = useQueryClient();
  const viewerId = useVerifiedWorkspaceUserId();
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const suspended = useWorkspaceInteractionSuspended();
  const query = useQuery({
    ...queryOptions({
      queryKey: source.queryKey,
      queryFn: ({ client: queryClient, queryKey, signal }) => {
        const state = queryClient.getQueryState(queryKey);
        const opening =
          !state || state.dataUpdateCount + state.errorUpdateCount === 0;
        return source.list(
          { limit: HEALTH_PERIODS_FIRST_PAGE, offset: 0 },
          opening ? "person" : "background",
          signal,
        );
      },
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
    }),
    enabled: !suspended,
  });
  const [pageOne, setPageOne] = useState<{
    data: HealthPeriodsPage;
    readAt: number;
  } | null>(null);
  const latestRef = useRef<{
    data: HealthPeriodsPage;
    readAt: number;
  } | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const focusTopRef = useRef<HTMLElement | null>(null);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const desktop = useMediaQuery(DESKTOP_QUERY, true);
  useLayoutEffect(() => {
    setPane(
      rootRef.current?.closest<HTMLElement>('[data-health-pane="parts"]') ??
        null,
    );
  }, []);
  useLayoutEffect(() => {
    focusTopRef.current = headingRef.current;
  });
  const scrollElement = desktop ? pane : null;

  const firstPage = useMemo<InfinitePage<HealthPeriod> | null>(() => {
    if (!pageOne) return null;
    const p = pageOne.data.pagination;
    return {
      items: pageOne.data.items,
      hasMore: p.has_more,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.total_is_capped,
    };
  }, [pageOne]);
  const readAt = pageOne?.readAt ?? 0;
  const loadNextPeriods = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<HealthPeriod>> => {
      const next = await source.list(
        { limit: PANEL_PAGE_SIZE, offset },
        "person",
        signal,
      );
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.has_more,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.total_is_capped,
      };
    },
    [source],
  );
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(client, [source.queryKey], error);
      latestRef.current = null;
      setPageOne(null);
    },
    [client, source.queryKey],
  );
  const explicitRefreshRef = useRef(false);
  const handleRefresh = useCallback(async () => {
    if (explicitRefreshRef.current) {
      const result = await query.refetch();
      if (result.isError) throw result.error;
      if (result.data) {
        const next = { data: result.data, readAt: result.dataUpdatedAt };
        latestRef.current = next;
        setPageOne(next);
      }
      return;
    }
    const latest = latestRef.current;
    if (latest) setPageOne(latest);
  }, [query]);
  const handleFocusItem = useCallback((id: string) => {
    setFocusKey(id);
  }, []);
  const resetKey = JSON.stringify({ viewerId, organizationId });
  const list = useInfiniteList<HealthPeriod>({
    resetKey,
    firstPage,
    firstPageError: query.error,
    readAt,
    getId: getPeriodId,
    loadPage: loadNextPeriods,
    loadErrorMessage: "Older periods could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef,
  });
  const refreshTimeline = useCallback(() => {
    explicitRefreshRef.current = true;
    void list.refresh().finally(() => {
      explicitRefreshRef.current = false;
    });
  }, [list]);
  const listRef = useRef(list);
  const scrollRef = useRef(scrollElement);
  useLayoutEffect(() => {
    listRef.current = list;
    scrollRef.current = scrollElement;
  });

  const queryData = query.data;
  const queryReadAt = readStamp(query);
  useEffect(() => {
    if (!queryData) return;
    const next = { data: queryData, readAt: queryReadAt };
    const sameData = latestRef.current?.data === queryData;
    latestRef.current = next;
    if (pageOne === null) {
      setPageOne(next);
      return;
    }
    if (sameData) return;
    const scroller = scrollRef.current;
    const scrollTop = scroller ? scroller.scrollTop : window.scrollY;
    if (shouldSilentRefresh(scrollTop, listRef.current.loadedPages))
      setPageOne(next);
    else void listRef.current.notifyUpdate();
  }, [pageOne, queryData, queryReadAt]);

  let state: TimelineState;
  if (pageOne) {
    const now = new Date(pageOne.readAt);
    state = {
      kind: "rows",
      rows: list.items.map((period) => periodRow(period, now, region)),
      empty: timelineEmptyText(pageOne.data.oldest_sample_at, now, region),
    };
  } else if (query.error instanceof ApiError && query.error.status === 401)
    state = { kind: "signed-out" };
  else if (query.isError)
    state = { kind: "error", reference: apiErrorReference(query.error) };
  else state = { kind: "loading" };

  const end = pageOne ? (
    <InfiniteListEnd
      list={list}
      itemCount={list.items.length}
      onRefresh={refreshTimeline}
    />
  ) : null;
  const updates =
    pageOne && list.hasUpdates ? (
      <InfiniteListUpdates onRefresh={refreshTimeline} />
    ) : null;
  const footer =
    pageOne && list.items.length > 0 ? (
      <InfiniteListFooter
        total={list.total}
        totalIsCapped={list.totalIsCapped}
        one="period"
        many="periods"
        showBackToTop={list.showBackToTop}
        onBackToTop={list.backToTop}
        className="sticky bottom-0 z-10 rounded-b-[var(--radius-container)]"
      />
    ) : null;

  return (
    <TimelineView
      state={state}
      focusKey={focusKey}
      onRetry={() => void query.refetch()}
      updates={updates}
      end={end}
      footer={footer}
      rootRef={rootRef}
      headingRef={headingRef}
    />
  );
}

/** The timeline for one state (D15.1 to D15.8). */
export function TimelineView({
  state,
  focusKey,
  onRetry,
  updates,
  end,
  footer,
  rootRef,
  headingRef,
}: {
  state: TimelineState;
  /** The first row that opened last; it takes focus. */
  focusKey: string | null;
  onRetry: () => void;
  updates?: ReactNode;
  end?: ReactNode;
  footer?: ReactNode;
  rootRef?: Ref<HTMLDivElement>;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const target = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (focusKey) target.current?.focus();
  }, [focusKey]);
  return (
    <div
      ref={rootRef}
      className="border-border grid min-w-0 gap-0 border-t text-sm"
    >
      <div className="grid min-w-0 gap-2 px-4 py-3">
        <h3
          ref={headingRef}
          id="system-health-timeline"
          tabIndex={-1}
          className="text-foreground text-sm font-semibold outline-none"
        >
          Last 30 days
        </h3>
        <LoadingRegion
          loading={state.kind === "loading"}
          label="Loading the last 30 days…"
          skeleton={<TimelineRowsSkeleton />}
        >
          {state.kind === "error" ? (
            <ReadError
              message="The last 30 days could not be loaded."
              reference={state.reference}
              onRetry={onRetry}
            />
          ) : state.kind === "rows" && state.rows.length === 0 ? (
            <span className="text-muted-foreground flex min-h-11 items-center text-sm">
              {state.empty}
            </span>
          ) : state.kind === "rows" ? (
            <>
              {updates}
              <ol
                aria-labelledby="system-health-timeline"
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
              {end}
            </>
          ) : null}
        </LoadingRegion>
      </div>
      {footer}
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
      className="border-border focus:ring-ring flex min-h-14 min-w-0 scroll-mb-16 items-start gap-2 border-b px-3 py-2 outline-none last:border-b-0 focus:ring-2 focus:ring-inset"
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

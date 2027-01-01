"use client";

import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Pause, Play, X } from "lucide-react";
import type { Route } from "next";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Legend,
  XAxis,
  YAxis,
} from "recharts";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ReadError } from "@/components/ui/read-error";
import {
  ChartContainer,
  ChartLegendContent,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";
import { LoadingRegion } from "@/components/ui/loading-region";
import { SkeletonChart, SkeletonText } from "@/components/ui/skeleton-parts";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  isAccessLossStatus,
  PANEL_PAGE_SIZE,
  shouldSilentRefresh,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { recordListDenial } from "../../openview/adapters/openview-queries";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import { StatusWord, type StatusTone } from "@/components/ui/status-word";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  partitionPinnedFilterKeys,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { ApiError } from "@/lib/api";
import { copyText } from "@/lib/copy-text";
import {
  apiErrorMessage,
  apiErrorReference,
  type ApiErrorText,
} from "@/lib/api-errors";
import {
  formatWorkspaceDateTime,
  formatWorkspaceNumber,
  type WorkspaceRegion,
} from "@/lib/date-time";
import { cn } from "@/lib/utils";

import {
  getSystemUsage,
  type SystemUsage,
} from "../adapters/system-status-api";
import {
  periodLength,
  sizeText,
  visibleWorkerLabels,
  type WorkerState,
} from "../domain/health-rules";
import { useWorkspaceRegion } from "./backup-time";
import { CardHeader, cardClassName } from "./panel-ui";
import {
  LogRowsSkeleton,
  ProcessRowsSkeleton,
  RoutesBarsSkeleton,
  WorkersSkeleton,
} from "./manage-loading-skeletons";

/** One poll every 5 seconds while the tab is visible and not paused (LU-C6). */
const POLL_MS = 5_000;
/** CPU or memory at or above this share reads as high (LU-C1). */
const HIGH_PERCENT = 85;
/** The slow-request filter's cut-off. */
const SLOW_MS = 500;
/** How many log rows the table keeps; the server sends the newest first. */
const LOG_ROW_LIMIT = 200;
/** How long a copied reference shows its confirmation. */
const COPIED_MS = 4_000;

const CONNECTION_MESSAGE =
  "Could not connect. Check your connection and try again.";

/**
 * The Live usage read. It polls because live samples have no invalidation
 * event; like System health's 60-second read, the interval is background
 * work, so it never refreshes or extends an idle session
 * (`getSystemUsage`). A hidden tab is not focused, so the interval pauses
 * while hidden and resumes when the tab is visible again.
 */
const SYSTEM_USAGE_KEY = ["manage", "system-usage"] as const;

export type LiveUsageSource = {
  queryKey: readonly unknown[];
  read: (signal?: AbortSignal) => Promise<SystemUsage>;
  jobsHref: Route;
  jobsHeading?: string;
  emptyJobsText?: string;
  notAllowedText?: string;
  showRetry?: boolean;
};

const DEFAULT_LIVE_USAGE_SOURCE: LiveUsageSource = {
  queryKey: SYSTEM_USAGE_KEY,
  read: getSystemUsage,
  jobsHref: "/manage?view=jobs" as Route,
  jobsHeading: "In this organization",
  emptyJobsText: "No active jobs in this organization.",
  notAllowedText:
    "This section is only for the person who owns the installation.",
};

const systemUsageOptions = (
  source: LiveUsageSource = DEFAULT_LIVE_USAGE_SOURCE,
) =>
  queryOptions({
    queryKey: source.queryKey,
    queryFn: ({ signal }) => source.read(signal),
    // One sample is 5 seconds old at most; a revisit never trusts a stale one.
    staleTime: 0,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });

/** A failed poll as the tab words it; a refused session shows nothing here. */
function usageFailure(error: unknown, hasData: boolean): ApiErrorText | null {
  if (error instanceof ApiError && error.status === 401) return null;
  if (error instanceof TypeError)
    return {
      message: hasData
        ? `${CONNECTION_MESSAGE} The figures below are from the last successful update.`
        : CONNECTION_MESSAGE,
      reference: undefined,
    };
  return {
    message: apiErrorMessage(
      error,
      hasData
        ? "Live usage could not be refreshed. The figures below are from the last successful update."
        : "Live usage could not be loaded. Try again in a minute.",
    ),
    reference: apiErrorReference(error),
  };
}

type UsageRequest = SystemUsage["requests"][number];
type ConnectionPart = NonNullable<
  SystemUsage["database_connections"]
>[number]["part"];

const CONNECTION_PART_NAMES: Readonly<Record<ConnectionPart, string>> = {
  data: "Data",
  signing_in: "Signing in",
  files: "Files",
  other: "Other",
};
const CONNECTION_PART_ORDER: readonly ConnectionPart[] = [
  "data",
  "signing_in",
  "files",
  "other",
];

// A worker's state as the shared status dot and word (LU-C1), as in Jobs.
const WORKER_STATUS: Readonly<
  Record<WorkerState, { tone: StatusTone; word: string }>
> = {
  running: { tone: "flow", word: "Running" },
  not_seen: { tone: "danger", word: "Not seen" },
  never_seen: { tone: "muted", word: "Not seen yet" },
};

function requestStatus(status: number): { tone: StatusTone; word: string } {
  if (status >= 500) return { tone: "danger", word: "Failed" };
  if (status >= 400) return { tone: "warn", word: "Rejected" };
  return { tone: "flow", word: "OK" };
}

const machineChartConfig = {
  cpu_percent: { label: "CPU", color: "var(--chart-1)" },
  memory_percent: { label: "Memory", color: "var(--chart-2)" },
} satisfies ChartConfig;

// One bar per route: the typical time, then the rest of the way to the
// slowest 1 in 20, so ten routes fit the card without thin bars.
const routesChartConfig = {
  p50_ms: { label: "Typical (p50)", color: "var(--chart-1)" },
  p95_rest: { label: "Slowest 1 in 20 (p95)", color: "var(--chart-5)" },
} satisfies ChartConfig;

const databaseChartConfig = {
  database_mb: { label: "Database size", color: "var(--chart-3)" },
} satisfies ChartConfig;

const trafficChartConfig = {
  ok: { label: "OK (2xx/3xx)", color: "var(--chart-1)" },
  client_error: { label: "Rejected (4xx)", color: "var(--chart-2)" },
  failed: { label: "Failed (5xx)", color: "var(--chart-5)" },
} satisfies ChartConfig;

function formatTime(
  value: string,
  region: WorkspaceRegion | undefined,
): string {
  return formatWorkspaceDateTime(value, region, { timeStyle: "medium" });
}

function formatClock(
  value: string,
  region: WorkspaceRegion | undefined,
): string {
  return formatWorkspaceDateTime(value, region, { timeStyle: "short" });
}

/** A day on a long-range axis, such as "Nov 2". */
function formatDay(value: number, region: WorkspaceRegion | undefined): string {
  return formatWorkspaceDateTime(new Date(value).toISOString(), region, {
    month: "short",
    day: "numeric",
  });
}

const DAY_MS = 86_400_000;

/** One tick per calendar day the samples cover, so no day label repeats. */
function dayTicks(
  min: number,
  max: number,
  region: WorkspaceRegion | undefined,
): number[] {
  const ticks: number[] = [];
  const seen = new Set<string>();
  for (let at = min; at <= max + DAY_MS; at += DAY_MS) {
    const tick = Math.min(at, max);
    const label = formatDay(tick, region);
    if (!seen.has(label)) {
      seen.add(label);
      ticks.push(tick);
    }
    if (tick === max) break;
  }
  return ticks;
}

function percentText(value: number): string {
  return `${Math.round(value)}%`;
}

function msText(value: number, region: WorkspaceRegion | undefined): string {
  return `${new Intl.NumberFormat(region?.locale, { maximumFractionDigits: 0 }).format(value)} ms`;
}

/** A route's axis label on one line; a long route keeps its start and end. */
function RouteTick({
  x,
  y,
  payload,
}: {
  x?: number | string;
  y?: number | string;
  payload?: { value?: unknown };
}) {
  const value = typeof payload?.value === "string" ? payload.value : "";
  return (
    <text
      x={x}
      y={y}
      dy={4}
      textAnchor="end"
      fontSize={12}
      className="recharts-cartesian-axis-tick-value fill-muted-foreground"
    >
      <title>{value}</title>
      {value.length > 27 ? `${value.slice(0, 13)}…${value.slice(-13)}` : value}
    </text>
  );
}

/** A route's typical and slowest-1-in-20 times, as "19 · 190 ms". */
function routeTimes(
  row: { p50_ms: number; p95_ms: number },
  region: WorkspaceRegion | undefined,
): string {
  const number = new Intl.NumberFormat(region?.locale, {
    maximumFractionDigits: 0,
  });
  return `${number.format(row.p50_ms)} · ${number.format(row.p95_ms)} ms`;
}

const linkClassName =
  "text-action-text inline-flex min-h-11 items-center gap-1 text-sm underline-offset-4 hover:underline xl:min-h-0";

/** One summary number of the top band. */
function Tile({
  label,
  value,
  detail,
  warn = false,
}: {
  label: string;
  value: string;
  detail: string;
  warn?: boolean;
}) {
  return (
    <div className="border-border bg-popover rounded-concentric min-w-0 border p-3 shadow-xs [--r-inset:16px] [--r-parent:var(--radius-container)]">
      <h3 className="text-muted-foreground text-xs font-medium">{label}</h3>
      <p
        className={cn(
          "mt-1 text-2xl font-semibold tabular-nums",
          warn && "text-warn-text",
        )}
      >
        {value}
      </p>
      <p className="text-muted-foreground mt-1 text-xs tabular-nums">
        {detail}
      </p>
    </div>
  );
}

function TileSkeleton() {
  return (
    <div className="border-border bg-popover rounded-concentric border p-3 shadow-xs [--r-inset:16px] [--r-parent:var(--radius-container)]">
      <SkeletonText size="caption" width={64} />
      <SkeletonText size="title" width={80} className="mt-1" />
      <SkeletonText size="caption" width={96} className="mt-1" />
    </div>
  );
}

// The charts' custom tooltips read one datum straight off the payload, so
// they never trust the chart layer's own typing.
type MachineSample = {
  at: string;
  cpu_percent: number;
  memory_percent: number;
};

function isMachineSample(value: unknown): value is MachineSample {
  if (typeof value !== "object" || value === null) return false;
  const sample = value as Record<string, unknown>;
  return (
    typeof sample.at === "string" &&
    typeof sample.cpu_percent === "number" &&
    typeof sample.memory_percent === "number"
  );
}

type RouteRow = {
  key: string;
  method: string;
  route: string;
  count: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  failed: number;
};

function isRouteRow(value: unknown): value is RouteRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.method === "string" &&
    typeof row.route === "string" &&
    typeof row.count === "number" &&
    typeof row.p50_ms === "number" &&
    typeof row.p95_ms === "number" &&
    typeof row.max_ms === "number" &&
    typeof row.failed === "number"
  );
}

function MachineAreaTooltip({
  active,
  payload,
  cpuCount,
  memoryTotalBytes,
  region,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  cpuCount: number;
  memoryTotalBytes: number;
  region: WorkspaceRegion | undefined;
}) {
  const sample = payload?.[0]?.payload;
  if (!active || !isMachineSample(sample)) return null;
  const memoryUsedBytes =
    memoryTotalBytes > 0 ? (sample.memory_percent / 100) * memoryTotalBytes : 0;
  const high =
    sample.cpu_percent >= HIGH_PERCENT || sample.memory_percent >= HIGH_PERCENT;
  return (
    <div className="border-border/50 bg-background grid min-w-[11rem] items-start gap-1 rounded-lg border px-3 py-2 text-xs shadow-xl">
      <p className="font-medium tabular-nums">
        {formatClock(sample.at, region)}
      </p>
      <p className="tabular-nums">
        CPU {percentText(sample.cpu_percent)} (
        {formatWorkspaceNumber(cpuCount, region)} cores)
      </p>
      <p className="tabular-nums">
        Memory {sizeText(memoryUsedBytes, region)} /{" "}
        {sizeText(memoryTotalBytes, region)}
      </p>
      {high ? (
        <p className="text-warn-text font-medium">
          High: pages may load slowly.
        </p>
      ) : null}
    </div>
  );
}

function RouteBarTooltip({
  active,
  payload,
  region,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  region: WorkspaceRegion | undefined;
}) {
  const row = payload?.[0]?.payload;
  if (!active || !isRouteRow(row)) return null;
  return (
    <div className="border-border/50 bg-background grid max-w-[22rem] items-start gap-1 rounded-lg border px-3 py-2 text-xs shadow-xl">
      <p className="font-medium break-all">
        {row.method} {row.route}
      </p>
      <p className="text-muted-foreground tabular-nums">
        {formatWorkspaceNumber(row.count, region)} requests · usually{" "}
        {msText(row.p50_ms, region)} (p50) · slowest 1 in 20 took{" "}
        {msText(row.p95_ms, region)} or more (p95) · max{" "}
        {msText(row.max_ms, region)} ·{" "}
        {formatWorkspaceNumber(row.failed, region)} failed
      </p>
    </div>
  );
}

type DatabaseChartPoint = {
  at: string;
  database_bytes: number;
  database_mb: number;
  data_ms: number | null;
};

function isDatabaseChartPoint(value: unknown): value is DatabaseChartPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return (
    typeof point.at === "string" &&
    typeof point.database_bytes === "number" &&
    typeof point.database_mb === "number"
  );
}

function DatabaseAreaTooltip({
  active,
  payload,
  region,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  region: WorkspaceRegion | undefined;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !isDatabaseChartPoint(point)) return null;
  return (
    <div className="border-border/50 bg-background grid min-w-[11rem] items-start gap-1 rounded-lg border px-3 py-2 text-xs shadow-xl">
      <p className="font-medium tabular-nums">
        {formatWorkspaceDateTime(point.at, region)}
      </p>
      <p className="tabular-nums">
        Database {sizeText(point.database_bytes, region)}
      </p>
      {typeof point.data_ms === "number" ? (
        <p className="text-muted-foreground tabular-nums">
          Readiness check {msText(point.data_ms, region)}
        </p>
      ) : null}
    </div>
  );
}

type TrafficChartPoint = {
  at: string;
  ok: number;
  client_error: number;
  failed: number;
};

function isTrafficChartPoint(value: unknown): value is TrafficChartPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return (
    typeof point.at === "string" &&
    typeof point.ok === "number" &&
    typeof point.client_error === "number" &&
    typeof point.failed === "number"
  );
}

function TrafficBarTooltip({
  active,
  payload,
  region,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  region: WorkspaceRegion | undefined;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !isTrafficChartPoint(point)) return null;
  const total = point.ok + point.client_error + point.failed;
  const errorPct =
    total > 0
      ? Math.round(((point.client_error + point.failed) / total) * 100)
      : 0;
  return (
    <div className="border-border/50 bg-background grid min-w-[11rem] items-start gap-1 rounded-lg border px-3 py-2 text-xs shadow-xl">
      <p className="font-medium tabular-nums">
        {formatClock(point.at, region)} · {formatWorkspaceNumber(total, region)}{" "}
        requests
      </p>
      <p className="text-muted-foreground tabular-nums">
        OK {formatWorkspaceNumber(point.ok, region)} · Rejected{" "}
        {formatWorkspaceNumber(point.client_error, region)} · Failed{" "}
        {formatWorkspaceNumber(point.failed, region)} ({errorPct}% non-2xx)
      </p>
    </div>
  );
}

/**
 * System health's view switch, beside the page title, for the installation
 * owner only (LU-C1): Status, then the two live views.
 */
export function SystemHealthViewSwitch({
  view,
  onChange,
}: {
  view: "status" | "graphs" | "logs";
  onChange: (view: "status" | "graphs" | "logs") => void;
}) {
  return (
    <ToggleGroup
      aria-label="System health view"
      variant="segmented"
      multiple={false}
      value={[view]}
      className="w-fit flex-nowrap"
      onValueChange={(selection) => {
        const next = selection[0];
        if (next === "status" || next === "graphs" || next === "logs")
          onChange(next);
      }}
    >
      <ToggleGroupItem value="status" className="flex-none">
        Status
      </ToggleGroupItem>
      <ToggleGroupItem value="graphs" className="flex-none">
        Graphs
      </ToggleGroupItem>
      <ToggleGroupItem value="logs" className="flex-none">
        Logs &amp; details
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/** The owner's live views: a top band over Graphs or Logs & details (LU-C1). */
export function LiveUsage({
  view,
  source = DEFAULT_LIVE_USAGE_SOURCE,
}: {
  view: "graphs" | "logs";
  source?: LiveUsageSource;
}) {
  const region = useWorkspaceRegion();
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [paused, setPaused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [refusal, setRefusal] = useState<ApiError | null>(null);
  const usage = useQuery({
    ...systemUsageOptions(source),
    enabled: !suspended && refusal === null,
    // Pause, suspension, or a refusal stops the poll; other errors keep the last sample (LU-C6).
    refetchInterval: (query) =>
      paused ||
      suspended ||
      refusal !== null ||
      (query.state.error instanceof ApiError &&
        isAccessLossStatus(query.state.error.status))
        ? false
        : POLL_MS,
  });
  const liveAccessLoss =
    usage.error instanceof ApiError && isAccessLossStatus(usage.error.status)
      ? usage.error
      : null;
  const activeRefusal = refusal ?? liveAccessLoss;
  useEffect(() => {
    if (!liveAccessLoss) return;
    setRefusal(liveAccessLoss);
    recordListDenial(client, [source.queryKey], liveAccessLoss);
  }, [client, liveAccessLoss, source.queryKey]);
  const data = activeRefusal ? null : (usage.data ?? null);
  const loading = activeRefusal === null && usage.isPending;
  const failure =
    usage.isError && !activeRefusal
      ? usageFailure(usage.error, data !== null)
      : null;
  useEffect(() => {
    setDismissed(false);
  }, [usage.error]);
  const retryUsage = useCallback(async () => {
    if (suspended) return;
    try {
      await client.fetchQuery({ ...systemUsageOptions(source), staleTime: 0 });
      setRefusal(null);
    } catch (error) {
      if (error instanceof ApiError && isAccessLossStatus(error.status)) {
        setRefusal(error);
        recordListDenial(client, [source.queryKey], error);
      }
      // Keep the refusal active and no sample shown until a fresh read succeeds.
    }
  }, [client, source, suspended]);

  const machine = data?.machine ?? null;
  const memoryPercent =
    machine && machine.memory_total_bytes > 0
      ? (machine.memory_used_bytes / machine.memory_total_bytes) * 100
      : 0;
  const activeJobs = data?.jobs.active ?? null;
  const jobsRunning =
    activeJobs !== null
      ? activeJobs
          .filter((job) => job.state === "running")
          .reduce((total, job) => total + job.count, 0)
      : null;
  const jobsWaiting =
    activeJobs !== null
      ? activeJobs
          .filter((job) => job.state !== "running")
          .reduce((total, job) => total + job.count, 0)
      : null;
  const requestTotal = data?.request_summary.total ?? 0;
  const requestFailed = data?.request_summary.failed ?? 0;

  if (activeRefusal) {
    if (activeRefusal.status === 404) {
      return (
        <section
          aria-label="Live usage"
          className={cn(cardClassName, "max-w-xl p-6")}
        >
          <p className="text-sm font-medium">
            {source.notAllowedText ??
              "This section is only for the person who owns the installation."}
          </p>
        </section>
      );
    }
    return (
      <section aria-label="Live usage" className="min-w-0">
        <ReadError
          message={
            activeRefusal.status === 401
              ? "Verifying session access…"
              : "Live usage could not be loaded. You do not have access."
          }
          reference={null}
          onRetry={() => void retryUsage()}
        />
      </section>
    );
  }

  return (
    // Both views fill at least the window; on a short one the tab scrolls as
    // one page, and no card or pane scrolls on its own.
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4",
        view === "logs" ? "xl:h-full xl:min-h-0" : "xl:min-h-full",
      )}
    >
      <section
        aria-label="Live usage summary"
        className={cn(cardClassName, "shrink-0 p-4")}
      >
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <LoadingRegion
            loading={loading}
            label="Loading live usage"
            skeleton={
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <TileSkeleton />
                <TileSkeleton />
                <TileSkeleton />
                <TileSkeleton />
              </div>
            }
            className="min-w-0 xl:flex-1"
          >
            <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
              <Tile
                label="CPU"
                value={machine ? percentText(machine.cpu_percent) : "—"}
                detail={
                  machine
                    ? `${machine.cpu_percent >= HIGH_PERCENT ? "High · " : ""}${formatWorkspaceNumber(machine.cpu_count, region)} cores`
                    : "—"
                }
                warn={machine !== null && machine.cpu_percent >= HIGH_PERCENT}
              />
              <Tile
                label="Memory"
                value={
                  machine ? sizeText(machine.memory_used_bytes, region) : "—"
                }
                detail={
                  machine
                    ? `${memoryPercent >= HIGH_PERCENT ? "High · " : ""}of ${sizeText(machine.memory_total_bytes, region)} · ${percentText(memoryPercent)}`
                    : "—"
                }
                warn={memoryPercent >= HIGH_PERCENT}
              />
              <Tile
                label="Active jobs"
                value={
                  jobsRunning !== null
                    ? formatWorkspaceNumber(jobsRunning, region)
                    : "—"
                }
                detail={
                  jobsWaiting !== null
                    ? `${formatWorkspaceNumber(jobsWaiting, region)} waiting`
                    : "—"
                }
              />
              <Tile
                label="Requests (15 min)"
                value={data ? formatWorkspaceNumber(requestTotal, region) : "—"}
                detail={
                  data
                    ? requestFailed > 0
                      ? `${formatWorkspaceNumber(requestFailed, region)} failed`
                      : "No failures"
                    : "—"
                }
                warn={requestFailed > 0}
              />
            </div>
          </LoadingRegion>
          <div className="flex shrink-0 flex-col items-start gap-2 xl:items-end">
            <div className="flex w-full flex-wrap items-center justify-between gap-2 xl:justify-end">
              {data ? (
                <p className="text-muted-foreground text-sm tabular-nums">
                  Updated {formatTime(data.sampled_at, region)}
                </p>
              ) : (
                <p className="text-muted-foreground text-sm">—</p>
              )}
              <Button
                type="button"
                variant="ghost"
                aria-pressed={paused || undefined}
                className="shrink-0 max-sm:-ml-3"
                onClick={() => setPaused((current) => !current)}
              >
                {paused ? (
                  <Play aria-hidden="true" />
                ) : (
                  <Pause aria-hidden="true" />
                )}
                {paused ? "Resume" : "Pause"}
              </Button>
            </div>
            {data && data.history.length < 2 ? (
              <p className="text-muted-foreground text-xs tabular-nums">
                Collecting since {formatClock(data.collecting_since, region)}
              </p>
            ) : null}
            {data && data.process_count > 1 ? (
              <p className="text-muted-foreground text-xs">
                Figures from 1 of{" "}
                {formatWorkspaceNumber(data.process_count, region)} server
                processes
              </p>
            ) : null}
          </div>
        </div>
        {failure && !dismissed ? (
          <Alert
            role="alert"
            variant="destructive"
            className="mt-3"
            reference={failure.reference}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 flex-1">{failure.message}</p>
              {source.showRetry ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => void usage.refetch()}
                >
                  Try again
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Dismiss this message"
                className="shrink-0"
                onClick={() => setDismissed(true)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          </Alert>
        ) : null}
      </section>

      {view === "graphs" ? (
        // From 1280px the four graphs share the window with no scrolling
        // pane: the two 15-minute series side by side on top, the 30-day
        // database trend and the routes below, where they get more height.
        <div className="grid min-w-0 gap-4 xl:flex-1 xl:grid-cols-2 xl:grid-rows-[minmax(13rem,4fr)_minmax(17rem,5fr)]">
          <MachineChartCard data={data} loading={loading} region={region} />
          <RequestTrafficCard data={data} loading={loading} region={region} />
          <DatabaseStorageCard data={data} loading={loading} region={region} />
          <RoutesCard data={data} loading={loading} region={region} />
        </div>
      ) : (
        // From 1280px: what uses the machine, the background jobs, and the
        // paged request log side by side, with no scrolling pane. A window
        // too short for them scrolls the tab as one page.
        <div className="grid min-w-0 gap-4 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2.4fr)] xl:grid-rows-[minmax(0,1fr)]">
          <MachineProcessesCard
            data={data}
            loading={loading}
            region={region}
            nowMs={data ? Date.parse(data.sampled_at) : 0}
          />
          <MachineJobsCard
            data={data}
            loading={loading}
            region={region}
            jobsHref={source.jobsHref}
            jobsHeading={source.jobsHeading}
            emptyJobsText={source.emptyJobsText}
          />
          <LiveRequestLogCard data={data} loading={loading} region={region} />
        </div>
      )}
    </div>
  );
}

// A graph card fills its grid cell from 1280px, and its chart takes the
// height the header leaves (manage-fill passes it through LoadingRegion).
// Below 1280px each chart keeps its own fixed height.
const graphCardClassName = cn(
  cardClassName,
  "flex min-w-0 flex-col xl:min-h-0",
);
const graphBodyClassName = "manage-fill px-4 py-3";
const graphChartClassName = "aspect-auto w-full xl:h-auto xl:min-h-0 xl:flex-1";

/** CPU and memory over the last 15 minutes, 0 to 100 percent (LU-C1). */
function MachineChartCard({
  data,
  loading,
  region,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const machine = data?.machine ?? null;
  const history = data?.history ?? [];
  return (
    <section
      aria-labelledby="live-usage-machine-chart"
      className={graphCardClassName}
    >
      <CardHeader id="live-usage-machine-chart">
        CPU &amp; memory (last 15 min)
      </CardHeader>
      <div className={graphBodyClassName}>
        <LoadingRegion
          loading={loading}
          label="Loading live usage"
          skeleton={
            <SkeletonChart kind="line" className="h-[12.5rem] w-full" />
          }
          className="manage-fill"
        >
          {history.length > 0 ? (
            <ChartContainer
              config={machineChartConfig}
              className={cn("h-[12.5rem]", graphChartClassName)}
            >
              <AreaChart
                data={history}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis
                  dataKey="at"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  minTickGap={48}
                  tickFormatter={(value: string) => formatClock(value, region)}
                />
                <YAxis
                  domain={[0, 100]}
                  width={40}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value: number) => `${value}%`}
                />
                <ChartTooltip
                  content={
                    <MachineAreaTooltip
                      cpuCount={machine?.cpu_count ?? 0}
                      memoryTotalBytes={machine?.memory_total_bytes ?? 0}
                      region={region}
                    />
                  }
                />
                <Area
                  dataKey="cpu_percent"
                  type="monotone"
                  isAnimationActive={false}
                  stroke="var(--color-cpu_percent)"
                  fill="var(--color-cpu_percent)"
                  fillOpacity={0.18}
                  strokeWidth={2}
                />
                <Area
                  dataKey="memory_percent"
                  type="monotone"
                  isAnimationActive={false}
                  stroke="var(--color-memory_percent)"
                  fill="var(--color-memory_percent)"
                  fillOpacity={0.12}
                  strokeWidth={2}
                />
                <Legend content={<ChartLegendContent />} />
              </AreaChart>
            </ChartContainer>
          ) : (
            <p className="text-muted-foreground py-10 text-center text-sm">
              No samples yet. The first point appears within a minute.
            </p>
          )}
        </LoadingRegion>
      </div>
    </section>
  );
}

/** One API server process: its share of the machine's memory, CPU and age. */
function ProcessRow({
  process,
  memoryTotalBytes,
  nowMs,
  region,
}: {
  process: SystemUsage["processes"][number];
  memoryTotalBytes: number;
  nowMs: number;
  region: WorkspaceRegion | undefined;
}) {
  const share =
    memoryTotalBytes > 0
      ? Math.min(100, (process.memory_bytes / memoryTotalBytes) * 100)
      : 0;
  const uptimeMinutes = Math.max(
    0,
    (nowMs - Date.parse(process.started_at)) / 60_000,
  );
  const title = `${process.label}: CPU ${percentText(process.cpu_percent)}, memory ${sizeText(process.memory_bytes, region)}, started ${formatWorkspaceDateTime(process.started_at, region)}`;
  return (
    <li
      title={title}
      className="border-border/70 min-w-0 border-b py-2 first:pt-0 last:border-b-0 last:pb-0"
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-medium">{process.label}</span>
        <span className="shrink-0 tabular-nums">
          CPU {percentText(process.cpu_percent)}
        </span>
      </div>
      <div className="bg-muted shadow-well mt-1 h-2 min-w-0 overflow-hidden rounded-full">
        <div
          className="bg-chart-1 h-full rounded-full"
          style={{ width: `${Math.max(share, share > 0 ? 1.5 : 0)}%` }}
        />
      </div>
      <p className="text-muted-foreground mt-1 text-xs tabular-nums">
        {sizeText(process.memory_bytes, region)} · up{" "}
        {periodLength(uptimeMinutes, region)}
      </p>
    </li>
  );
}

/** The database connections of one service part (LU-C1). */
function Connections({
  connections,
  region,
}: {
  connections: SystemUsage["database_connections"];
  region: WorkspaceRegion | undefined;
}) {
  if (connections === null)
    return (
      <p className="text-muted-foreground">
        Database connection counts are unavailable.
      </p>
    );
  if (connections.length === 0)
    return (
      <p className="text-muted-foreground">No database connections are open.</p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {CONNECTION_PART_ORDER.map((part) => {
        const rows = connections.filter(
          (connection) => connection.part === part,
        );
        if (rows.length === 0) return null;
        return (
          <div key={part} className="min-w-0">
            <h3 className="text-muted-foreground text-xs font-medium">
              {CONNECTION_PART_NAMES[part]}
            </h3>
            <ul className="mt-1 flex min-w-0 flex-col gap-1">
              {rows.map((connection) => {
                const detail =
                  connection.busy === null
                    ? `${formatWorkspaceNumber(connection.open, region)} open connections; active state hidden for provider role`
                    : `${formatWorkspaceNumber(connection.open, region)} open connections, ${formatWorkspaceNumber(connection.busy, region)} busy now`;
                return (
                  <li
                    key={`${part}:${connection.label}`}
                    title={detail}
                    className="flex min-w-0 items-baseline justify-between gap-2"
                  >
                    <span className="min-w-0 truncate">{connection.label}</span>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {formatWorkspaceNumber(connection.open, region)} open ·{" "}
                      {connection.busy === null
                        ? "—"
                        : `${formatWorkspaceNumber(connection.busy, region)} busy`}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** API server processes and database connections (LU-C1). */
function MachineProcessesCard({
  data,
  loading,
  region,
  nowMs,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
  nowMs: number;
}) {
  const machine = data?.machine ?? null;
  const processes = data?.processes ?? [];
  const connections = data?.database_connections ?? null;
  return (
    <section aria-labelledby="live-usage-processes" className={cardClassName}>
      <CardHeader id="live-usage-processes">Which uses what</CardHeader>
      <LoadingRegion
        loading={loading}
        label="Loading live usage"
        skeleton={
          <div className="flex min-w-0 flex-col gap-3 px-4 py-2 text-sm">
            <ProcessRowsSkeleton />
            <p className="border-border text-muted-foreground border-t pt-3 text-xs">
              Database, sign-in, and file services run in their own containers;
              their CPU and memory are not visible here.
            </p>
          </div>
        }
      >
        <div className="flex min-w-0 flex-col gap-3 px-4 py-2 text-sm">
          {processes.length > 0 ? (
            <ul className="flex min-w-0 flex-col">
              {processes.map((process) => (
                <ProcessRow
                  key={`${process.label}:${process.started_at}`}
                  process={process}
                  memoryTotalBytes={machine?.memory_total_bytes ?? 0}
                  nowMs={nowMs}
                  region={region}
                />
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              No API server processes are reporting.
            </p>
          )}
          <Connections connections={connections} region={region} />
          <p className="border-border text-muted-foreground border-t pt-3 text-xs">
            Database, sign-in, and file services run in their own containers;
            their CPU and memory are not visible here.
          </p>
        </div>
      </LoadingRegion>
    </section>
  );
}

/** The five worker heartbeats and this organization's active jobs (LU-C1). */
function MachineJobsCard({
  data,
  loading,
  region,
  jobsHref,
  jobsHeading = "In this organization",
  emptyJobsText = "No active jobs in this organization.",
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
  jobsHref: Route;
  jobsHeading?: string;
  emptyJobsText?: string;
}) {
  const workers = data?.jobs.workers ?? [];
  const active = data?.jobs.active ?? null;
  return (
    <section aria-labelledby="live-usage-jobs" className={cardClassName}>
      <CardHeader id="live-usage-jobs">Active background jobs</CardHeader>
      <LoadingRegion
        loading={loading}
        label="Loading live usage"
        skeleton={
          <div className="flex min-w-0 flex-col gap-4 px-4 py-3 text-sm">
            <WorkersSkeleton heading={jobsHeading}>
              <GuardedWorkspaceLink href={jobsHref} className={linkClassName}>
                Open Jobs
              </GuardedWorkspaceLink>
            </WorkersSkeleton>
          </div>
        }
      >
        <div className="flex min-w-0 flex-col gap-4 px-4 py-3 text-sm">
          <ul className="flex min-w-0 flex-col gap-2">
            {visibleWorkerLabels(workers).map(([key, label]) => {
              const worker = workers.find((item) => item.key === key);
              const status = worker ? WORKER_STATUS[worker.state] : null;
              return (
                <li
                  key={key}
                  className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3"
                >
                  <span className="text-muted-foreground min-w-0 truncate">
                    {label}
                  </span>
                  {/* The state sits at the card's edge and its last-seen
                      time on a line of its own, so neither leaves a narrow
                      card. */}
                  {status ? (
                    <StatusWord
                      word={status.word}
                      tone={status.tone}
                      className="shrink-0 font-medium"
                    />
                  ) : (
                    <span className="shrink-0 font-medium">—</span>
                  )}
                  {worker?.state === "not_seen" && worker.last_seen_at ? (
                    <span className="text-muted-foreground basis-full text-right text-xs tabular-nums">
                      Last seen{" "}
                      {formatWorkspaceDateTime(worker.last_seen_at, region)}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-medium">
              {jobsHeading}
            </h3>
            {active === null ? (
              <p className="text-muted-foreground">
                Active job counts are unavailable.
              </p>
            ) : active.length > 0 ? (
              <ul className="flex min-w-0 flex-col gap-2">
                {active.map((job) => (
                  <li
                    key={`${job.kind}:${job.state}`}
                    className="flex min-w-0 items-baseline justify-between gap-2"
                  >
                    <span className="min-w-0 truncate">{job.kind}</span>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {formatWorkspaceNumber(job.count, region)} {job.state}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">{emptyJobsText}</p>
            )}
            <GuardedWorkspaceLink href={jobsHref} className={linkClassName}>
              Open Jobs
            </GuardedWorkspaceLink>
          </div>
        </div>
      </LoadingRegion>
    </section>
  );
}

/** One route's row in the routes chart below 1280px. */
const ROUTE_ROW_PX = 28;
/** The routes chart's legend under the rows. */
const ROUTE_CHROME_PX = 40;

/** The slowest routes of the last 15 minutes, p50 beside p95 (LU-C1). */
function RoutesCard({
  data,
  loading,
  region,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const rows = data
    ? [...data.routes]
        .sort((left, right) => right.p95_ms - left.p95_ms)
        .slice(0, 10)
        .map((route) => ({
          ...route,
          key: `${route.method} ${route.route}`,
          p95_rest: Math.max(0, route.p95_ms - route.p50_ms),
        }))
    : [];
  return (
    <section aria-labelledby="live-usage-routes" className={graphCardClassName}>
      <CardHeader id="live-usage-routes">
        Which requests take time (last 15 min)
      </CardHeader>
      <div className={graphBodyClassName}>
        <LoadingRegion
          loading={loading}
          label="Loading live usage"
          skeleton={<RoutesBarsSkeleton />}
          className="manage-fill"
        >
          {rows.length > 0 ? (
            <ChartContainer
              config={routesChartConfig}
              className={cn("h-(--routes-height)", graphChartClassName)}
              // Each route keeps a full row, so every label shows (LU-C1).
              style={
                {
                  "--routes-height": `${rows.length * ROUTE_ROW_PX + ROUTE_CHROME_PX}px`,
                } as CSSProperties
              }
            >
              <BarChart
                layout="vertical"
                data={rows}
                margin={{ top: 0, right: 88, left: 0, bottom: 0 }}
                barCategoryGap="22%"
              >
                <CartesianGrid horizontal={false} strokeDasharray="3 3" />
                {/* The times print beside each bar, so no value axis. */}
                <XAxis type="number" hide />
                <YAxis
                  type="category"
                  dataKey="key"
                  width={185}
                  interval={0}
                  tickLine={false}
                  axisLine={false}
                  tick={<RouteTick />}
                />
                <ChartTooltip content={<RouteBarTooltip region={region} />} />
                <Legend content={<ChartLegendContent />} />
                <Bar
                  dataKey="p50_ms"
                  stackId="route"
                  isAnimationActive={false}
                  fill="var(--color-p50_ms)"
                  maxBarSize={18}
                >
                  {/* A route whose slowest time equals its typical one has
                      no second segment, so its times print here instead. */}
                  <LabelList
                    dataKey={(row: RouteRow & { p95_rest: number }) =>
                      row.p95_rest > 0 ? "" : routeTimes(row, region)
                    }
                    position="right"
                    className="fill-foreground"
                    fontSize={11}
                  />
                </Bar>
                <Bar
                  dataKey="p95_rest"
                  stackId="route"
                  isAnimationActive={false}
                  fill="var(--color-p95_rest)"
                  radius={[0, 3, 3, 0]}
                  maxBarSize={18}
                >
                  <LabelList
                    dataKey={(row: RouteRow & { p95_rest: number }) =>
                      row.p95_rest > 0 ? routeTimes(row, region) : ""
                    }
                    position="right"
                    className="fill-foreground"
                    fontSize={11}
                  />
                </Bar>
              </BarChart>
            </ChartContainer>
          ) : (
            <p className="text-muted-foreground py-12 text-center text-sm">
              No requests in the last 15 minutes.
            </p>
          )}
        </LoadingRegion>
      </div>
    </section>
  );
}

/** One log row: what happened, how long it took, and its reference (LU-C9). */
function RequestLogRow({
  request,
  region,
  copied,
  onCopy,
}: {
  request: UsageRequest;
  region: WorkspaceRegion | undefined;
  copied: boolean;
  onCopy: () => void;
}) {
  const status = requestStatus(request.status);
  return (
    <TableRow
      data-log-reference={request.reference}
      className="h-(--log-row) text-xs"
    >
      <TableCell className="text-muted-foreground py-1 tabular-nums">
        {formatTime(request.at, region)}
      </TableCell>
      <TableCell className="min-w-0 py-1">
        <span
          title={`${request.method} ${request.route}`}
          className="block truncate"
        >
          <span className="text-muted-foreground font-mono">
            {request.method}
          </span>{" "}
          {request.route}
        </span>
      </TableCell>
      <TableCell className="py-1">
        <span className="flex min-w-0 items-center gap-2">
          <StatusWord word={status.word} tone={status.tone} />
          <span className="text-muted-foreground tabular-nums">
            {request.status}
          </span>
        </span>
      </TableCell>
      <TableCell className="py-1 text-right tabular-nums">
        {msText(request.duration_ms, region)}
      </TableCell>
      <TableCell className="py-1">
        <span className="flex items-center justify-end gap-1">
          <code
            title={request.reference}
            className="font-mono text-xs tabular-nums"
          >
            {request.reference.slice(-8)}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Copy reference ${request.reference.slice(-8)}`}
            onClick={onCopy}
          >
            {copied ? (
              <Check aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
          </Button>
          {copied ? (
            <span role="status" className="sr-only">
              Reference copied
            </span>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  );
}

const LOG_HEADS: readonly (readonly [string, "left" | "right"])[] = [
  ["Time", "left"],
  ["Route", "left"],
  ["Status", "left"],
  ["Duration", "right"],
  ["Reference", "left"],
];

/** The filterable live request log, loaded in 20-row pages (LU-C7, LU-C9). */
function requestSignature(requests: readonly UsageRequest[]): string {
  return requests.map((request) => request.reference).join(",");
}

const usageRequestId = (request: UsageRequest) => request.reference;

function LiveRequestLog({
  requests,
  region,
}: {
  requests: readonly UsageRequest[];
  region: WorkspaceRegion | undefined;
}) {
  const viewerId = useVerifiedWorkspaceUserId();
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const suspended = useWorkspaceInteractionSuspended();
  const [failedOnly, setFailedOnly] = useState(false);
  const [slowOnly, setSlowOnly] = useState(false);
  const [openFilter, setOpenFilter] = useState<"status" | "speed" | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const wide = useFilterBarWideScreen();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const focusTopRef = useRef<HTMLElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const incomingSignature = useMemo(
    () => requestSignature(requests),
    [requests],
  );
  const [sample, setSample] = useState<{
    requests: readonly UsageRequest[];
    signature: string;
    version: number;
  }>(() => ({
    requests,
    signature: incomingSignature,
    version: 1,
  }));
  const latestRef = useRef({ requests, signature: incomingSignature });
  useLayoutEffect(() => {
    latestRef.current = { requests, signature: incomingSignature };
  });
  useLayoutEffect(() => {
    const media = window.matchMedia("(min-width: 80rem)");
    const update = () => setScrollEl(media.matches ? bodyRef.current : null);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useLayoutEffect(() => {
    focusTopRef.current = headingRef.current;
  });

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const recent = useMemo(
    () =>
      [...sample.requests]
        .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
        .slice(0, LOG_ROW_LIMIT),
    [sample.requests],
  );
  const statusPool = slowOnly
    ? recent.filter((request) => request.duration_ms > SLOW_MS)
    : recent;
  const speedPool = failedOnly
    ? recent.filter((request) => request.status >= 400)
    : recent;
  const failedCount = statusPool.filter(
    (request) => request.status >= 400,
  ).length;
  const slowCount = speedPool.filter(
    (request) => request.duration_ms > SLOW_MS,
  ).length;
  const matching = useMemo(
    () =>
      recent.filter(
        (request) =>
          (!failedOnly || request.status >= 400) &&
          (!slowOnly || request.duration_ms > SLOW_MS),
      ),
    [failedOnly, recent, slowOnly],
  );
  const firstPage = useMemo<InfinitePage<UsageRequest>>(() => {
    const items = matching.slice(0, PANEL_PAGE_SIZE);
    return {
      items,
      hasMore: matching.length > items.length,
      nextOffset: items.length,
      total: matching.length,
      totalIsCapped: false,
    };
  }, [matching]);
  const matchingRef = useRef(matching);
  useLayoutEffect(() => {
    matchingRef.current = matching;
  });
  const loadNextPage = useCallback(
    async ({
      offset,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<UsageRequest>> => {
      const all = matchingRef.current;
      const items = all.slice(offset, offset + PANEL_PAGE_SIZE);
      return {
        items,
        hasMore: offset + items.length < all.length,
        nextOffset: offset + items.length,
        total: all.length,
        totalIsCapped: false,
      };
    },
    [],
  );
  const adoptLatest = useCallback(() => {
    const latest = latestRef.current;
    setSample((current) =>
      current.signature === latest.signature
        ? current
        : {
            requests: latest.requests,
            signature: latest.signature,
            version: current.version + 1,
          },
    );
  }, []);
  const explicitRefreshRef = useRef(false);
  const handleRefresh = useCallback(async () => {
    if (explicitRefreshRef.current) adoptLatest();
  }, [adoptLatest]);
  const handleAccessLost = useCallback(() => {}, []);
  const handleFocusItem = useCallback((id: string) => {
    bodyRef.current
      ?.querySelector<HTMLElement>(
        `[data-log-reference="${CSS.escape(id)}"] button`,
      )
      ?.focus();
  }, []);
  const resetKey = JSON.stringify({
    failedOnly,
    slowOnly,
    viewerId,
    organizationId,
  });
  const list = useInfiniteList<UsageRequest>({
    resetKey,
    firstPage,
    firstPageError: null,
    readAt: sample.version,
    getId: usageRequestId,
    loadPage: loadNextPage,
    loadErrorMessage: "More requests could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement: scrollEl,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef,
  });
  const refreshLog = useCallback(() => {
    explicitRefreshRef.current = true;
    void list.refresh().finally(() => {
      explicitRefreshRef.current = false;
    });
  }, [list]);
  const listRef = useRef(list);
  useLayoutEffect(() => {
    listRef.current = list;
  });
  useEffect(() => {
    if (incomingSignature === sample.signature) return;
    const scrollTop = scrollEl ? scrollEl.scrollTop : window.scrollY;
    if (shouldSilentRefresh(scrollTop, listRef.current.loadedPages))
      adoptLatest();
    else void listRef.current.notifyUpdate();
  }, [adoptLatest, incomingSignature, sample.signature, scrollEl]);

  const copyReference = (reference: string) => {
    void copyText(reference).then((ok) => ok && setCopied(reference));
  };
  const filter = (change: () => void) => {
    change();
    adoptLatest();
  };
  const pinnedKeys = ["status", "speed"] as const;
  const isActive = (key: "status" | "speed") =>
    key === "status" ? failedOnly : slowOnly;
  const { visible: visibleKeys, overflow: overflowKeys } =
    partitionPinnedFilterKeys(pinnedKeys, { wide, isActive, openFilter });
  const addItems: FilterBarAddItem[] = overflowKeys.map((key) => ({
    key,
    label: key === "status" ? "Status" : "Speed",
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount = (failedOnly ? 1 : 0) + (slowOnly ? 1 : 0);

  return (
    <>
      <h3 ref={headingRef} tabIndex={-1} className="sr-only">
        Live requests
      </h3>
      <div className="px-4 py-2">
        <FilterBar
          label="Filter requests"
          addFilter={
            addItems.length > 0
              ? { items: addItems, ariaLabel: "Add filter" }
              : null
          }
          onClearAll={
            clearableCount > 1
              ? () => {
                  setOpenFilter(null);
                  filter(() => {
                    setFailedOnly(false);
                    setSlowOnly(false);
                  });
                }
              : null
          }
        >
          {visibleKeys.map((key) => {
            const active = isActive(key);
            return (
              <FilterChip
                key={key}
                label={key === "status" ? "Status" : "Speed"}
                summary={
                  key === "status"
                    ? failedOnly
                      ? "Failed only"
                      : "All"
                    : slowOnly
                      ? "> 500 ms"
                      : "All"
                }
                active={active}
                open={openFilter === key}
                onOpenChange={(open) => setOpenFilter(open ? key : null)}
                onRemove={
                  active
                    ? () => {
                        setOpenFilter(null);
                        filter(() => {
                          if (key === "status") setFailedOnly(false);
                          else setSlowOnly(false);
                        });
                      }
                    : undefined
                }
              >
                {key === "status" ? (
                  <ChoiceFilterList
                    idPrefix="live-usage-status"
                    mode="single"
                    availableHeight
                    ariaLabel="Status"
                    selectedIds={[failedOnly ? "failed" : "all"]}
                    options={[
                      { id: "all", label: "All", count: statusPool.length },
                      {
                        id: "failed",
                        label: "Failed only",
                        count: failedCount,
                      },
                    ]}
                    onSelect={(optionId) =>
                      filter(() => setFailedOnly(optionId === "failed"))
                    }
                  />
                ) : (
                  <ChoiceFilterList
                    idPrefix="live-usage-speed"
                    mode="single"
                    availableHeight
                    ariaLabel="Speed"
                    selectedIds={[slowOnly ? "slow" : "all"]}
                    options={[
                      { id: "all", label: "All", count: speedPool.length },
                      { id: "slow", label: "> 500 ms", count: slowCount },
                    ]}
                    onSelect={(optionId) =>
                      filter(() => setSlowOnly(optionId === "slow"))
                    }
                  />
                )}
              </FilterChip>
            );
          })}
        </FilterBar>
      </div>
      {list.hasUpdates ? (
        <InfiniteListUpdates
          message="New requests waiting"
          onRefresh={refreshLog}
        />
      ) : null}
      <div
        ref={bodyRef}
        data-log-scroll=""
        className="min-h-0 [--log-row:2.5rem] xl:flex-1 xl:overflow-y-auto xl:overscroll-auto"
      >
        <Table
          aria-label="Live requests"
          className="min-w-[30rem] table-fixed xl:min-w-0"
        >
          <colgroup>
            <col className="w-[6rem]" />
            <col />
            <col className="w-[6.75rem]" />
            <col className="w-[4.5rem]" />
            <col className="w-[7rem]" />
          </colgroup>
          <TableHeader className="bg-card sticky top-0 z-10">
            <TableRow className="h-(--log-row) hover:bg-transparent">
              {LOG_HEADS.map(([head, align]) => (
                <TableHead
                  key={head}
                  scope="col"
                  className={cn(
                    "text-muted-foreground h-auto text-xs",
                    align === "right" && "text-right",
                  )}
                >
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.items.map((row) => (
              <RequestLogRow
                key={row.reference}
                request={row}
                region={region}
                copied={copied === row.reference}
                onCopy={() => copyReference(row.reference)}
              />
            ))}
            {list.items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={5}
                  className="text-muted-foreground py-6 text-center text-sm"
                >
                  {failedOnly || slowOnly
                    ? "No requests match these filters."
                    : "No requests in the last 15 minutes."}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
        <InfiniteListEnd
          list={list}
          itemCount={list.items.length}
          onRefresh={refreshLog}
        />
      </div>
      <InfiniteListFooter
        total={list.total}
        totalIsCapped={list.totalIsCapped}
        one="request"
        many="requests"
        showBackToTop={list.showBackToTop}
        onBackToTop={list.backToTop}
        className="mt-auto rounded-b-[var(--radius-container)]"
      />
    </>
  );
}

/** The log card: fills its grid cell from 1280px, and the log pages. */
function LiveRequestLogCard({
  data,
  loading,
  region,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
}) {
  return (
    <section
      aria-labelledby="live-usage-log"
      className={cn(cardClassName, "flex min-w-0 flex-col xl:min-h-0")}
    >
      <CardHeader id="live-usage-log">Live request log</CardHeader>
      {data ? (
        <LiveRequestLog requests={data.requests} region={region} />
      ) : (
        <div className="min-w-0 flex-1 py-3">
          {loading ? (
            <>
              <span role="status" className="sr-only">
                Loading live usage
              </span>
              <LogRowsSkeleton rows={5} />
            </>
          ) : (
            <p className="text-muted-foreground p-6 text-center text-sm">
              Live figures are unavailable.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** Database size & probe trend over 30 days plus files, disk, and pool summary. */
function DatabaseStorageCard({
  data,
  loading,
  region,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const storage = data?.storage ?? null;
  const diskPercent =
    storage && storage.disk_total_bytes > 0
      ? (storage.disk_used_bytes / storage.disk_total_bytes) * 100
      : 0;
  const diskHigh = diskPercent >= HIGH_PERCENT;
  const points = (data?.database_history ?? [])
    .filter((entry) => entry.database_bytes !== null)
    .map((entry) => ({
      at: entry.at,
      time: Date.parse(entry.at),
      database_bytes: entry.database_bytes ?? 0,
      database_mb: (entry.database_bytes ?? 0) / 1_000_000,
      data_ms: entry.data_ms,
    }));
  const storageFigures = [
    {
      label: "Database",
      value:
        storage && storage.database_bytes !== null
          ? sizeText(storage.database_bytes, region)
          : "—",
      warn: false,
    },
    {
      label: "Uploaded files",
      value:
        storage && storage.files_bytes !== null
          ? sizeText(storage.files_bytes, region)
          : "—",
      warn: false,
    },
    {
      label: "Server disk",
      value:
        storage && storage.disk_total_bytes > 0
          ? `${diskHigh ? "High · " : ""}${percentText(diskPercent)}`
          : "—",
      warn: diskHigh,
    },
    {
      label: "DB pool",
      value:
        storage && storage.pool_open !== null
          ? `${formatWorkspaceNumber(storage.pool_open, region)} / ${formatWorkspaceNumber(storage.pool_max, region)}`
          : "—",
      warn: false,
    },
  ];
  const times = points.map((point) => point.time);
  const ticks =
    points.length > 0
      ? dayTicks(Math.min(...times), Math.max(...times), region)
      : [];

  return (
    <section
      aria-labelledby="live-usage-database"
      className={graphCardClassName}
    >
      <CardHeader id="live-usage-database">
        Database &amp; storage (last 30 days)
      </CardHeader>
      <div className={graphBodyClassName}>
        <LoadingRegion
          loading={loading}
          label="Loading live usage"
          skeleton={
            <div className="flex min-w-0 flex-col gap-3">
              <dl className="grid shrink-0 grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                {["Database", "Uploaded files", "Server disk", "DB pool"].map(
                  (label) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-muted-foreground text-xs font-medium">
                        {label}
                      </dt>
                      <SkeletonText size="heading" width={72} />
                    </div>
                  ),
                )}
              </dl>
              <SkeletonChart kind="line" className="h-[11.5rem] w-full" />
            </div>
          }
          className="manage-fill"
        >
          {/* Today's figures on one line, so the trend keeps the height. */}
          <dl className="grid shrink-0 grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            {storageFigures.map((figure) => (
              <div key={figure.label} className="min-w-0">
                <dt className="text-muted-foreground text-xs font-medium">
                  {figure.label}
                </dt>
                <dd
                  className={cn(
                    "text-lg font-semibold tabular-nums",
                    figure.warn && "text-warn-text",
                  )}
                >
                  {figure.value}
                </dd>
              </div>
            ))}
          </dl>
          {points.length > 0 ? (
            <ChartContainer
              config={databaseChartConfig}
              className={cn("mt-3 h-[11.5rem]", graphChartClassName)}
            >
              <AreaChart
                data={points}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                {/* A real time scale: samples sit at their own day, and
                    the axis names days because the range is 30 days. */}
                <XAxis
                  dataKey="time"
                  type="number"
                  scale="time"
                  domain={["dataMin", "dataMax"]}
                  ticks={ticks}
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  minTickGap={32}
                  tickFormatter={(value: number) => formatDay(value, region)}
                />
                <YAxis
                  width={64}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value: number) =>
                    sizeText(value * 1_000_000, region)
                  }
                />
                <ChartTooltip
                  content={<DatabaseAreaTooltip region={region} />}
                />
                <Area
                  dataKey="database_mb"
                  type="monotone"
                  isAnimationActive={false}
                  stroke="var(--color-database_mb)"
                  fill="var(--color-database_mb)"
                  fillOpacity={0.18}
                  strokeWidth={2}
                />
              </AreaChart>
            </ChartContainer>
          ) : (
            <p className="text-muted-foreground py-8 text-center text-sm">
              No database samples yet.
            </p>
          )}
        </LoadingRegion>
      </div>
    </section>
  );
}

/** Per-minute request traffic and error rate over the last 15 minutes. */
function RequestTrafficCard({
  data,
  loading,
  region,
}: {
  data: SystemUsage | null;
  loading: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const timeline = data?.request_timeline ?? [];
  return (
    <section
      aria-labelledby="live-usage-traffic"
      className={graphCardClassName}
    >
      <CardHeader id="live-usage-traffic">
        Request traffic &amp; errors (last 15 min)
      </CardHeader>
      <div className={graphBodyClassName}>
        <LoadingRegion
          loading={loading}
          label="Loading live usage"
          skeleton={
            <SkeletonChart kind="bars" className="h-[12.5rem] w-full" />
          }
          className="manage-fill"
        >
          {timeline.length > 0 ? (
            <ChartContainer
              config={trafficChartConfig}
              className={cn("h-[12.5rem]", graphChartClassName)}
            >
              <BarChart
                data={timeline}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis
                  dataKey="at"
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                  tickFormatter={(value: string) => formatClock(value, region)}
                />
                <YAxis
                  width={36}
                  allowDecimals={false}
                  tickLine={false}
                  axisLine={false}
                />
                <ChartTooltip
                  cursor={false}
                  content={<TrafficBarTooltip region={region} />}
                />
                <Legend content={<ChartLegendContent />} />
                <Bar
                  dataKey="ok"
                  stackId="requests"
                  isAnimationActive={false}
                  fill="var(--color-ok)"
                />
                <Bar
                  dataKey="client_error"
                  stackId="requests"
                  isAnimationActive={false}
                  fill="var(--color-client_error)"
                />
                <Bar
                  dataKey="failed"
                  stackId="requests"
                  isAnimationActive={false}
                  fill="var(--color-failed)"
                  radius={[3, 3, 0, 0]}
                />
              </BarChart>
            </ChartContainer>
          ) : (
            <p className="text-muted-foreground py-12 text-center text-sm">
              No requests in the last 15 minutes.
            </p>
          )}
        </LoadingRegion>
      </div>
    </section>
  );
}

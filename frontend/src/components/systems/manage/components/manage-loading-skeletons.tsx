"use client";

import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonBadge,
  SkeletonFieldRow,
  SkeletonRows,
  SkeletonStatus,
  SkeletonText,
  skeletonUnit,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * Loading silhouettes for Manage. Every skeleton mirrors its real component's
 * responsive classes and row heights; chrome (titles, tabs, toolbars, search,
 * filters, column headers, links, static labels) stays real and renders at
 * once — only fetched data is a bar.
 */

/**
 * A status band headline while its read runs: the real icon dot beside a
 * title-size bar and the check line under it, as the loaded icon + sentence
 * + line. `inline` keeps the line beside the sentence from 1280px, as the
 * System health band does; otherwise it stays under it, as the Email band.
 * `lineWidth` is the check line's share of the band.
 */
export function ManageHeadlineSkeleton({
  lineWidth = "35%",
  inline = false,
}: {
  lineWidth?: number | string;
  inline?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col",
        inline && "xl:flex-row xl:flex-wrap xl:items-center xl:gap-x-3",
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <Skeleton circle className="mt-1 size-5 shrink-0 self-start" />
        <SkeletonText
          size="heading"
          width="min(20rem, 90%)"
          className="min-w-0 flex-1"
        />
      </span>
      <SkeletonText size="label" width={lineWidth} className="mt-1 xl:mt-0" />
    </div>
  );
}

/**
 * Audit activity rows while the list loads: the real table shell with the
 * real column headers (When, Person, What happened, Area) over data-shaped
 * rows — time, avatar + name, status dot + sentence, area — and the real
 * two-line phone rows (dot + sentence + time, then person · area). The system
 * fold row and the pagination footer wait for the data, so neither draws.
 */
export function AuditActivitySkeleton({ rows = 10 }: { rows?: number }) {
  return (
    <div className="manage-fill bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border">
      <div className="hidden xl:block">
        <Table aria-label="Activity history table" className="table-fixed">
          <colgroup>
            <col className="w-44" />
            <col className="w-48" />
            <col />
            <col className="w-44" />
          </colgroup>
          <TableHeader className="bg-card sticky top-0 z-10">
            <TableRow className="hover:bg-transparent">
              {["When", "Person", "What happened", "Area"].map((head) => (
                <TableHead
                  key={head}
                  className="text-muted-foreground h-9 px-3 text-xs"
                >
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        </Table>
        <SkeletonRows
          cells={[
            { kind: "text", width: 110 },
            { kind: "avatar-name" },
            { kind: "status", width: 200 },
            { kind: "text", width: 72 },
          ]}
          grid="11rem 12rem minmax(0,1fr) 11rem"
          rows={rows}
          seed={101}
          rowClassName="gap-0 md:gap-0"
        />
      </div>
      <ul
        aria-hidden="true"
        className="divide-border min-w-0 divide-y xl:hidden"
      >
        {Array.from({ length: rows }, (_, row) => (
          <li
            key={row}
            className="flex min-h-14 min-w-0 flex-col justify-center gap-1 px-3 py-2"
          >
            <span className="flex min-w-0 items-center gap-3">
              <span className="flex min-w-0 flex-1 items-start gap-2">
                <span className="flex h-5 shrink-0 items-center">
                  <Skeleton circle className="size-2" />
                </span>
                <SkeletonText
                  size="label"
                  lines={2}
                  seed={103 + row * 3}
                  className="min-w-0 flex-1"
                />
              </span>
              <SkeletonText size="caption" width={64} className="shrink-0" />
            </span>
            <span className="truncate pl-4">
              <SkeletonText
                size="caption"
                seed={107 + row * 3}
                width={skeletonWidth(107, row, 35, 60)}
              />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Jobs rows while the list loads: the real table shell with the real headers
 * (State, Job, Subject, When, Attempts) over status-dot rows, and the real
 * two-line phone rows (subject + state, then kind · when · attempts). The
 * switch sits at 1280px with the real rows (`narrow`), so the desktop half
 * hides below `xl` and the list half above it.
 */
export function JobsListSkeleton({ rows = 10 }: { rows?: number }) {
  return (
    <div className="min-w-0">
      <div className="hidden min-w-0 xl:block">
        <Table aria-label="Jobs" className="table-fixed">
          <colgroup>
            <col className="w-32" />
            <col className="w-36" />
            <col />
            <col className="w-52" />
            <col className="w-28" />
          </colgroup>
          <TableHeader className="bg-card sticky top-0 z-10">
            <TableRow className="hover:bg-transparent">
              {["State", "Job", "Subject", "When", "Attempts"].map((head) => (
                <TableHead
                  key={head}
                  className="text-muted-foreground h-9 px-3 text-xs"
                >
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        </Table>
        <SkeletonRows
          cells={[
            { kind: "status", width: 72 },
            { kind: "text", width: 96 },
            { kind: "text" },
            { kind: "text", width: 150 },
            { kind: "number", width: 16 },
          ]}
          grid="8rem 9rem minmax(0,1fr) 13rem 7rem"
          rows={rows}
          seed={113}
          rowClassName="gap-0 md:gap-0"
        />
      </div>
      <ul
        aria-hidden="true"
        className="divide-border min-w-0 divide-y xl:hidden"
      >
        {Array.from({ length: rows }, (_, row) => (
          <li
            key={row}
            className="flex min-w-0 items-start gap-1 pt-2 pr-1 pb-2 pl-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-h-11 min-w-0 items-center justify-between gap-3">
                <SkeletonText
                  size="label"
                  seed={117 + row * 3}
                  width={skeletonWidth(117, row, 40, 70)}
                  className="min-w-0 flex-1"
                />
                <SkeletonStatus width={56} />
              </div>
              <SkeletonText
                size="caption"
                seed={119 + row * 3}
                width={skeletonWidth(119, row, 50, 80)}
              />
            </div>
            <span aria-hidden="true" className="size-11 shrink-0" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Backup history rows while the history loads: a status dot + word, the
 * name, and the requested time in the real desktop grid, stacking to the
 * real two-line phone rows. The switch sits at 640px with the real rows.
 */
export function BackupHistorySkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <ul aria-hidden="true" className="min-w-0">
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className={cn(
            "border-border grid min-w-0 items-center gap-x-3 border-b px-3 py-0",
            "min-h-11 grid-cols-[7rem_minmax(0,1fr)_auto] xl:h-10 xl:min-h-10",
            "max-sm:min-h-14 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:py-2",
          )}
        >
          <span className="min-w-0 max-sm:col-start-2 max-sm:row-start-1">
            <SkeletonStatus width={skeletonWidth(131, row, 48, 88)} />
          </span>
          <span className="min-w-0 max-sm:col-start-1 max-sm:row-start-1">
            <SkeletonText
              size="label"
              seed={133 + row}
              width={skeletonWidth(133, row, 35, 65)}
            />
          </span>
          <span className="flex h-5 min-w-0 items-center max-sm:col-span-2">
            <Skeleton height={14} width={108} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One backup's detail while the run loads: the real header shell (title,
 * status, installation) over label-left fact rows in the real detail grid.
 */
export function BackupDetailSkeleton({ rows = 9 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="min-w-0 flex-1">
      <div className="border-border flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2">
        <Skeleton height={20} width="45%" />
        <SkeletonBadge shape="status" width={64} />
        <Skeleton height={16} width={120} />
      </div>
      <div className="min-w-0 space-y-4 p-4">
        <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm @min-[26rem]/detail:grid-cols-[10rem_minmax(0,1fr)]">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="contents">
              <Skeleton height={16} width={80} />
              <SkeletonText
                size="label"
                seed={141 + index}
                width={skeletonWidth(141, index, 35, 80)}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Label-left fact rows while a summary loads: the labels are static, so they
 * render real; only the values are bars. `rowClassName` carries the real
 * grid (updates, backup status, and license share the label-left grammar
 * with different tracks).
 */
export function FactRowsSkeleton({
  labels,
  seed = 0,
  rowClassName,
  valueClassName,
}: {
  labels: readonly string[];
  seed?: number;
  rowClassName: string;
  valueClassName?: string;
}) {
  return (
    <dl aria-hidden="true" className="grid min-w-0 text-sm">
      {labels.map((label, index) => (
        <div key={label} className={rowClassName}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={cn("min-w-0 tabular-nums", valueClassName)}>
            <SkeletonText
              size="label"
              seed={seed + index * 3}
              width={skeletonWidth(seed, index, 35, 75)}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The license limits table body while the license loads. */
export function LicenseLimitsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <table aria-hidden="true" className="mt-3 w-full min-w-0 text-sm">
      <caption className="text-muted-foreground mb-1 text-left text-xs">
        <Skeleton height={12} width={180} />
      </caption>
      <thead>
        <tr className="text-muted-foreground text-left">
          <th scope="col" className="py-2 font-normal">
            Item
          </th>
          <th scope="col" className="py-2 text-right font-normal">
            Used
          </th>
          <th scope="col" className="py-2 text-right font-normal">
            Limit
          </th>
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: rows }, (_, row) => (
          <tr key={row} className="border-border border-t">
            <th scope="row" className="py-2 text-left font-normal">
              <Skeleton height={16} width={skeletonWidth(151, row, 25, 45)} />
            </th>
            <td className="py-2 text-right tabular-nums">
              <Skeleton height={16} width={40} className="ml-auto" />
            </td>
            <td className="py-2 text-right tabular-nums">
              <Skeleton height={16} width={48} className="ml-auto" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The 30-day timeline rows while the periods load: the real period shape —
 * an icon, a sentence, and its date range — in the real `min-h-14` rows
 * inside the real bordered list. One row: the empty state ("No problems in
 * the last 30 days.") is one line and a single problem is one row, so one
 * row keeps the jump small either way.
 */
export function TimelineRowsSkeleton({ rows = 1 }: { rows?: number }) {
  return (
    <ol
      aria-hidden="true"
      className="border-border rounded-concentric @container min-w-0 border [--r-inset:16px] [--r-parent:var(--radius-container)]"
    >
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="border-border flex min-h-14 min-w-0 items-start gap-2 border-b px-3 py-2 last:border-b-0"
        >
          <Skeleton circle className="mt-1 size-4 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <Skeleton height={16} width={skeletonWidth(161, row, 55, 90)} />
            <Skeleton height={13} width={skeletonWidth(163, row, 30, 55)} />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * API server processes while usage loads: the real row shape — a label with
 * its CPU share, the memory bar on its recessed track, and the usage line.
 */
export function ProcessRowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <ul aria-hidden="true" className="flex min-w-0 flex-col">
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="border-border/70 min-w-0 border-b py-2 first:pt-0 last:border-b-0 last:pb-0"
        >
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <Skeleton height={16} width={skeletonWidth(171, row, 30, 55)} />
            <Skeleton height={16} width={64} className="shrink-0" />
          </div>
          <div className="bg-muted shadow-well mt-2 h-2 min-w-0 overflow-hidden rounded-full">
            <Skeleton
              className="h-full rounded-full"
              style={{
                width: `${30 + Math.round(skeletonUnit(172, row) * 45)}%`,
              }}
            />
          </div>
          <div className="mt-1">
            <Skeleton height={13} width={skeletonWidth(173, row, 35, 60)} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Worker heartbeats and active jobs while usage loads: the real label +
 * state rows and the section's static heading with job rows. The caller
 * passes the real "Open Jobs" link as a child, so it renders at once.
 */
export function WorkersSkeleton({ children }: { children?: ReactNode }) {
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col gap-4 text-sm">
      <ul className="flex min-w-0 flex-col gap-2">
        {Array.from({ length: 5 }, (_, row) => (
          <li
            key={row}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3"
          >
            <Skeleton height={16} width={skeletonWidth(181, row, 25, 45)} />
            <SkeletonStatus width={64} />
          </li>
        ))}
      </ul>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          In this organization
        </span>
        <ul className="flex min-w-0 flex-col gap-2">
          {Array.from({ length: 2 }, (_, row) => (
            <li
              key={row}
              className="flex min-w-0 items-baseline justify-between gap-2"
            >
              <Skeleton height={16} width={skeletonWidth(183, row, 25, 50)} />
              <Skeleton height={13} width={72} className="shrink-0" />
            </li>
          ))}
        </ul>
        {children}
      </div>
    </div>
  );
}

/**
 * The live request log while usage loads: the real header row over
 * data-shaped rows (time, route, status + code, duration, reference). The
 * filter toggles and pagination wait with the data, as today.
 */
export function LogRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="min-w-0 [--log-row:2.5rem]">
      <Table className="min-w-[30rem] table-fixed xl:min-w-0">
        <colgroup>
          <col className="w-[6rem]" />
          <col />
          <col className="w-[6.75rem]" />
          <col className="w-[4.5rem]" />
          <col className="w-[7rem]" />
        </colgroup>
        <TableHeader>
          <TableRow className="h-(--log-row) hover:bg-transparent">
            {["Time", "Route", "Status", "Duration", "Reference"].map(
              (head, index) => (
                <TableHead
                  key={head}
                  scope="col"
                  className={cn(
                    "text-muted-foreground h-auto text-xs",
                    index >= 3 && "text-right",
                  )}
                >
                  {head}
                </TableHead>
              ),
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }, (_, row) => (
            <TableRow key={row} className="h-(--log-row)">
              <TableCell className="py-1">
                <Skeleton height={14} width={64} />
              </TableCell>
              <TableCell className="min-w-0 py-1">
                <Skeleton height={14} width={skeletonWidth(191, row, 45, 85)} />
              </TableCell>
              <TableCell className="py-1">
                <SkeletonStatus width={48} />
              </TableCell>
              <TableCell className="py-1">
                <Skeleton height={14} width={44} className="ml-auto" />
              </TableCell>
              <TableCell className="py-1">
                <Skeleton height={14} width={56} className="ml-auto" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * The slowest-routes chart while usage loads: the real shape — a label, a
 * horizontal bar on its track, and the typical · slowest times — stacked for
 * five routes. The legend waits for the series names, as today.
 */
export function RoutesBarsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col gap-3">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex min-w-0 items-center gap-3">
          <Skeleton
            height={14}
            width={skeletonWidth(201, row, 25, 45)}
            className="w-44 shrink-0"
          />
          <div className="bg-muted shadow-well h-4 min-w-0 flex-1 overflow-hidden rounded-full">
            <Skeleton
              className="h-full rounded-full rounded-r-sm"
              style={{
                width: `${28 + Math.round(skeletonUnit(202, row) * 52)}%`,
              }}
            />
          </div>
          <Skeleton height={14} width={88} className="shrink-0" />
        </div>
      ))}
    </div>
  );
}

/** The encrypted backup's facts while the export loads. */
export function ExportFactsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SkeletonBadge shape="tag" width={72} />
        <Skeleton height={16} width="60%" />
      </div>
      <SkeletonFieldRow rows={rows} seed={211} />
    </div>
  );
}

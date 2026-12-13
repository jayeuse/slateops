"use client";

import type { ReactNode } from "react";
import {
  ArrowUpDown,
  Calculator,
  Link2,
  Search,
  ShieldCheck,
  Sheet as SheetIcon,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonBadge, skeletonWidth } from "@/components/ui/skeleton-parts";
import { Switch } from "@/components/ui/switch";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

import { ReportSteps } from "./report-steps";

// Layout-matched placeholders for Batch 5 (sheets, reports, automations).
// Chrome is real: titles, toolbars, search boxes, buttons, switches, selects,
// step labels and column headers render as the real components (disabled while
// loading). Only fetched data draws skeleton bars. Shared by the batch's
// LoadingRegions; nothing here is edited by other batches.

/** One automation-row icon: the real mark, static in every state. */
function RowIcon({ Icon }: { Icon: LucideIcon }) {
  return (
    <span
      aria-hidden="true"
      className="text-muted-foreground flex size-4 shrink-0 items-center justify-center"
    >
      <Icon className="size-4" />
    </span>
  );
}

/**
 * A sheet table (My sheets, module sheets) while its rows read: the real
 * header names over rows at the real rhythm (44px rows, 36px head, px-4
 * cells). `cells` names each column's data shape; the actions cell stays
 * empty (Restore opens only for owners, known after the read).
 */
export function SheetTableSkeleton({
  label,
  columns,
  cells,
  rows = 8,
  seed = 0,
  grid,
  phoneFramed = false,
}: {
  label: string;
  columns: readonly (readonly [string, string])[];
  cells: readonly ("name" | "text" | "number" | "empty")[];
  rows?: number;
  seed?: number;
  /** grid-template-columns matching the real colgroup widths. */
  grid: string;
  /** Phones: card-framed rows (module lists) instead of plain rows. */
  phoneFramed?: boolean;
}) {
  return (
    <div aria-hidden="true">
      <div
        role="table"
        aria-label={label}
        className="hidden w-full min-w-0 table-fixed md:block"
      >
        <div
          role="row"
          style={{ gridTemplateColumns: grid }}
          className="grid h-9 items-center gap-4 px-4 md:gap-6"
        >
          {columns.map(([name]) => (
            <div
              key={name}
              role="columnheader"
              className="text-muted-foreground min-w-0 truncate text-xs font-medium"
            >
              {name === "Actions" ? (
                <span className="sr-only">Actions</span>
              ) : (
                name
              )}
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-col">
          {Array.from({ length: rows }, (_, row) => (
            <div
              key={row}
              role="row"
              style={{ gridTemplateColumns: grid }}
              className="border-border grid h-11 items-center gap-4 border-b px-4 last:border-b-0 md:gap-6"
            >
              {cells.map((cell, column) => (
                <div key={column} className="min-w-0">
                  {cell === "name" ? (
                    <div className="flex min-w-0 items-center gap-3">
                      <Skeleton className="size-4 shrink-0 rounded-[var(--radius-sm)]" />
                      <Skeleton
                        height={10}
                        width={skeletonWidth(seed, row * 5 + column, 50, 85)}
                      />
                    </div>
                  ) : cell === "number" ? (
                    <div className="flex justify-end">
                      <Skeleton height={10} width={32} />
                    </div>
                  ) : cell === "empty" ? null : (
                    <Skeleton
                      height={10}
                      width={skeletonWidth(seed, row * 5 + column, 45, 80)}
                    />
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <ul
        aria-hidden="true"
        className={cn(
          "divide-border divide-y md:hidden",
          phoneFramed &&
            "divide-border rounded-container divide-y border shadow-xs",
        )}
      >
        {Array.from({ length: rows }, (_, row) => (
          <li
            key={row}
            className="relative grid min-h-15 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2"
          >
            <Skeleton height={10} width={skeletonWidth(seed, row, 45, 75)} />
            <Skeleton height={10} width={48} className="justify-self-end" />
            <Skeleton
              height={8}
              width={skeletonWidth(seed, row + 40, 60, 95)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A sheet's own page while its detail reads: title and meta bars, the real
 * disabled search and sort, then the grid pane with a compact header and
 * 40px rows (44px on phones) over a row-number gutter.
 */
export function SheetPageSkeleton() {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 p-4 sm:px-5 sm:py-4"
      aria-busy="true"
    >
      <span role="status" className="sr-only">
        Loading the sheet…
      </span>
      <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="h-8 sm:h-9">
              <Skeleton height={20} width={256} className="max-w-full" />
            </div>
            <div className="mt-1 h-5">
              <Skeleton height={10} width={320} className="max-w-full" />
            </div>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <Input
              disabled
              type="search"
              placeholder="Search this sheet"
              tabIndex={-1}
              className="min-h-11 pr-11 pl-9 xl:h-8 xl:min-h-8"
              data-skeleton-field
            />
          </div>
          <Button
            variant="ghost"
            disabled
            tabIndex={-1}
            className="min-h-11 max-w-64 shrink-0 max-sm:w-11 max-sm:px-0 xl:h-8 xl:min-h-8"
          >
            <ArrowUpDown aria-hidden="true" />
            <span className="truncate max-sm:sr-only">Sort</span>
          </Button>
        </div>
        <div className="border-card-edge bg-card shadow-card rounded-container relative min-h-0 flex-1 overflow-hidden border">
          <div className="grid h-9 grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-4 border-b px-3">
            <span className="sr-only">Row</span>
            {[0, 1, 2].map((column) => (
              <Skeleton
                key={column}
                height={8}
                width={skeletonWidth(3, column, 30, 55)}
              />
            ))}
          </div>
          {Array.from({ length: 10 }, (_, row) => (
            <div
              key={row}
              className="border-border grid h-11 grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-4 border-b px-3 last:border-b-0 md:h-10"
            >
              <Skeleton height={8} width={16} />
              {[0, 1, 2].map((column) => (
                <Skeleton
                  key={column}
                  height={8}
                  width={skeletonWidth(7, row * 3 + column, 35, 80)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Sheet history drawer rows: author and time, summary, changed values. */
export function SheetHistorySkeleton({
  rows = 4,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul aria-hidden="true" className="divide-border flex flex-col divide-y">
      {Array.from({ length: rows }, (_, row) => (
        <li key={row} className="flex flex-col gap-2 py-3">
          <div className="flex items-center justify-between gap-x-3">
            <Skeleton
              height={10}
              width={skeletonWidth(seed, row * 3, 80, 140)}
            />
            <Skeleton height={8} width={96} />
          </div>
          <Skeleton
            height={10}
            width={skeletonWidth(seed, row * 3 + 1, 50, 75)}
          />
          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <Skeleton height={10} width={64} />
            <Skeleton
              height={10}
              width={skeletonWidth(seed, row * 3 + 2, 40, 70)}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * One sheet per row (record/module sheet lists): the real sheet mark, name
 * and access bars, and the details line, at the real 56px rhythm.
 */
export function SheetRowListSkeleton({
  rows = 3,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul aria-hidden="true" className="flex flex-col gap-2 py-1">
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2"
        >
          <SheetIcon
            aria-hidden="true"
            className="text-muted-foreground row-span-2 size-4 shrink-0"
          />
          <Skeleton height={10} width={skeletonWidth(seed, row * 2, 40, 70)} />
          <Skeleton height={10} width={56} className="row-span-2" />
          <Skeleton
            height={8}
            width={skeletonWidth(seed, row * 2 + 1, 55, 90)}
          />
        </li>
      ))}
    </ul>
  );
}

/** A module's report list rows: name and one-line summary, status slot. */
export function ReportListRowsSkeleton({
  rows = 5,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul aria-hidden="true" className="flex min-w-0 flex-col">
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="flex min-w-0 items-start gap-3 border-b px-4 py-2"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-2 py-1">
            <Skeleton
              height={10}
              width={skeletonWidth(seed, row * 2, 35, 60)}
            />
            <Skeleton
              height={8}
              width={skeletonWidth(seed, row * 2 + 1, 50, 85)}
            />
          </span>
          <SkeletonBadge shape="status" width={64} className="mt-2" />
        </li>
      ))}
    </ul>
  );
}

/**
 * A report's detail while its schedule or copies read: the real name bar,
 * the real disabled actions, the three explainer steps with real icons and
 * labels over value bars, then the latest-copy header and table.
 */
export function ReportDetailSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="access-fill flex min-h-0 min-w-0 flex-col"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-4 pt-3 pb-3">
        <span className="min-w-0 flex-1">
          <Skeleton height={12} width="45%" />
        </span>
        <span className="border-border block size-11 shrink-0 rounded-[var(--radius)] border xl:size-8" />
        <Button disabled tabIndex={-1} className="min-h-11 max-md:flex-1">
          Make a copy now
        </Button>
      </div>
      <div className="flex flex-col gap-3 px-4 pb-3">
        <ReportSteps
          label="How this report works"
          steps={[
            {
              label: "What it lists",
              value: <Skeleton height={10} width="70%" />,
              detail: <Skeleton height={8} width="55%" />,
            },
            {
              label: "When it runs",
              value: <Skeleton height={10} width="60%" />,
              detail: <Skeleton height={8} width="50%" />,
            },
            {
              label: "What you keep",
              value: <Skeleton height={10} width="65%" />,
              detail: <Skeleton height={8} width="45%" />,
            },
          ]}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-2 border-t px-4 py-2 md:flex-row md:flex-wrap md:items-center md:gap-x-3">
        <Skeleton height={10} width={180} />
        <Skeleton height={8} width={140} />
        <span className="flex flex-wrap items-center gap-1 md:ml-auto">
          <Button variant="ghost" disabled tabIndex={-1} className="min-h-11">
            Print
          </Button>
          <Button variant="ghost" disabled tabIndex={-1} className="min-h-11">
            CSV
          </Button>
        </span>
      </div>
      <div className="relative min-h-0 overflow-hidden xl:flex-1">
        <table aria-hidden="true" className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {[0, 1, 2].map((column) => (
                <th key={column} className="h-9 px-4 text-left align-middle">
                  <Skeleton
                    height={8}
                    width={skeletonWidth(11, column, 40, 80)}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 6 }, (_, row) => (
              <tr key={row} className="border-b">
                {[0, 1, 2].map((column) => (
                  <td key={column} className="h-10 px-4 align-middle">
                    <Skeleton
                      height={8}
                      width={skeletonWidth(13, row * 3 + column, 35, 80)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * One automation list row (calculations, connections, checks, workflows,
 * department entries, approvals): the real icon, name and sentence bars,
 * badge slots for the data, and the real controls disabled. `trailing`
 * picks the row's right side: the action buttons, or a link-width bar where
 * the row opens elsewhere.
 */
export function AutomationRowSkeleton({
  icon,
  actions = ["edit", "delete"],
  badgeCount = 0,
  lines = 1,
  trailing = "buttons",
  approveLabel = "Approve",
  seed = 0,
}: {
  icon: "calc" | "link" | "guard" | "rule";
  actions?: readonly ("switch" | "runs" | "edit" | "delete" | "approve")[];
  badgeCount?: number;
  lines?: number;
  trailing?: "buttons" | "link";
  approveLabel?: string;
  seed?: number;
}) {
  const Icon: LucideIcon =
    icon === "calc"
      ? Calculator
      : icon === "link"
        ? Link2
        : icon === "guard"
          ? ShieldCheck
          : Zap;
  return (
    <li
      aria-hidden="true"
      className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <RowIcon Icon={Icon} />
          <Skeleton height={10} width={skeletonWidth(seed, 0, 96, 160)} />
          {Array.from({ length: badgeCount }, (_, badge) => (
            <SkeletonBadge
              key={badge}
              shape="tag"
              width={badge === 0 ? 64 : 80}
            />
          ))}
        </div>
        {Array.from({ length: lines }, (_, line) => (
          <Skeleton
            key={line}
            height={8}
            width={skeletonWidth(seed, line + 1, 55, 90)}
          />
        ))}
      </div>
      {trailing === "link" ? (
        <Skeleton height={8} width={128} className="shrink-0" />
      ) : (
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {actions.includes("switch") ? (
            <Switch disabled tabIndex={-1} checked={false} />
          ) : null}
          <div className="flex shrink-0 items-center gap-2">
            {actions.includes("runs") ? (
              <Button
                variant="outline"
                disabled
                tabIndex={-1}
                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              >
                Runs
              </Button>
            ) : null}
            {actions.includes("edit") ? (
              <Button
                variant="outline"
                disabled
                tabIndex={-1}
                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              >
                Edit
              </Button>
            ) : null}
            {actions.includes("delete") ? (
              <Button
                variant="ghost"
                disabled
                tabIndex={-1}
                className="text-destructive min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              >
                Delete
              </Button>
            ) : null}
            {actions.includes("approve") ? (
              <Button
                variant="secondary"
                disabled
                tabIndex={-1}
                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              >
                {approveLabel}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </li>
  );
}

/** One card of automation rows in the real card shell. */
export function AutomationCardSkeleton({
  icon,
  rows = 3,
  ...row
}: {
  icon: "calc" | "link" | "guard" | "rule";
  rows?: number;
  actions?: readonly ("switch" | "runs" | "edit" | "delete" | "approve")[];
  badgeCount?: number;
  lines?: number;
  trailing?: "buttons" | "link";
  seed?: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="bg-card w-full min-w-0 self-auto overflow-hidden rounded-[var(--radius-container)] border shadow-[var(--shadow-card)]"
    >
      <ul className="divide-border flex min-w-0 flex-col divide-y">
        {Array.from({ length: rows }, (_, index) => (
          <AutomationRowSkeleton
            key={index}
            icon={icon}
            seed={(row.seed ?? 0) + index * 7}
            {...row}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * The department automations index while its rules read: group titles with
 * the real disabled add-workflow button over rule cards that open elsewhere.
 */
export function DepartmentAutomationsSkeleton({
  groups = 3,
  seed = 0,
}: {
  groups?: number;
  seed?: number;
}) {
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col gap-6 pb-4">
      {Array.from({ length: groups }, (_, group) => (
        <section key={group} className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Skeleton height={12} width={skeletonWidth(seed, group, 72, 110)} />
            <Button
              variant="outline"
              disabled
              tabIndex={-1}
              className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
            >
              Add a workflow
            </Button>
          </div>
          <div className="bg-card w-full min-w-0 self-auto overflow-hidden rounded-[var(--radius-container)] border shadow-[var(--shadow-card)]">
            <ul className="divide-border flex min-w-0 flex-col divide-y">
              {[0, 1].map((row) => (
                <AutomationRowSkeleton
                  key={row}
                  icon="rule"
                  badgeCount={2}
                  trailing="link"
                  seed={seed + group * 11 + row * 5}
                />
              ))}
            </ul>
          </div>
        </section>
      ))}
    </div>
  );
}

/** A rule's run rows: status badge and time, title, reason. */
export function RuleRunsRowsSkeleton({
  rows = 3,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="bg-popover text-popover-foreground rounded-container w-full min-w-0 overflow-hidden border shadow-xs"
    >
      <ul className="divide-border flex min-w-0 flex-col divide-y">
        {Array.from({ length: rows }, (_, row) => (
          <li key={row} className="flex min-w-0 flex-col gap-2 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <SkeletonBadge shape="tag" width={72} />
              <Skeleton height={8} width={120} />
            </div>
            <Skeleton
              height={10}
              width={skeletonWidth(seed, row * 2, 96, 192)}
            />
            <Skeleton
              height={8}
              width={skeletonWidth(seed, row * 2 + 1, 140, 260)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A select that waits for its options: the real labelled control shell,
 * disabled, with one honest line inside. Never a full bar the size of the
 * control.
 */
export function SelectShellSkeleton({
  label,
  className,
  selectClassName,
}: {
  label?: ReactNode;
  className?: string;
  selectClassName?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {label ? (
        <span className="text-muted-foreground text-xs">{label}</span>
      ) : null}
      <NativeSelect
        disabled
        aria-hidden="true"
        tabIndex={-1}
        value=""
        className={selectClassName ?? "w-full"}
        data-skeleton-field
      >
        <NativeSelectOption value="">Loading…</NativeSelectOption>
      </NativeSelect>
    </div>
  );
}

/** Checkbox rows (people, report columns): the real box, disabled, name bars. */
export function CheckRowsSkeleton({
  rows = 4,
  seed = 0,
  className,
  rowClassName = "flex min-h-11 items-center gap-3 xl:min-h-9",
}: {
  rows?: number;
  seed?: number;
  className?: string;
  rowClassName?: string;
}) {
  return (
    <div aria-hidden="true" className={cn("flex flex-col", className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className={rowClassName}>
          <Checkbox disabled tabIndex={-1} />
          <Skeleton height={10} width={skeletonWidth(seed, row, 88, 200)} />
        </div>
      ))}
    </div>
  );
}

/** Pill toggle buttons (status-path groups): rounded-full bars at real size. */
export function PillRowsSkeleton({
  count = 3,
  seed = 0,
  className,
}: {
  count?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <div aria-hidden="true" className={cn("flex flex-wrap gap-2", className)}>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          key={index}
          className="h-11 rounded-full xl:h-7"
          width={skeletonWidth(seed, index, 72, 144)}
        />
      ))}
    </div>
  );
}

/** People checkboxes in the notify-action editor at the real row rhythm. */
export function PeopleCheckSkeleton({
  rows = 3,
  seed = 0,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="flex max-h-36 flex-col gap-1 overflow-y-auto pr-1"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-xs xl:min-h-8"
        >
          <Checkbox disabled tabIndex={-1} />
          <Skeleton height={10} width={skeletonWidth(seed, row, 88, 180)} />
        </div>
      ))}
    </div>
  );
}

/**
 * The copy panel while its copies or rows read: the copy header (title and
 * row-count bars, the real disabled Print/CSV) over the output table with
 * header bars and 40px rows.
 */
export function ReportCopySkeleton() {
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col">
      <div className="flex min-w-0 flex-col gap-2 border-b px-4 py-2 md:flex-row md:flex-wrap md:items-center md:gap-x-3">
        <Skeleton height={10} width={220} />
        <Skeleton height={8} width={160} />
        <span className="flex flex-wrap items-center gap-1 md:ml-auto">
          <Button variant="ghost" disabled tabIndex={-1} className="min-h-11">
            Print
          </Button>
          <Button variant="ghost" disabled tabIndex={-1} className="min-h-11">
            CSV
          </Button>
        </span>
      </div>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {[0, 1, 2].map((column) => (
              <th key={column} className="h-9 px-4 text-left align-middle">
                <Skeleton
                  height={8}
                  width={skeletonWidth(21, column, 48, 96)}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: 8 }, (_, row) => (
            <tr key={row} className="border-b">
              {[0, 1, 2].map((column) => (
                <td key={column} className="h-10 px-4 align-middle">
                  <Skeleton
                    height={8}
                    width={skeletonWidth(23, row * 3 + column, 40, 85)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The plain builder's start cards while presets read: real card shells with
 * title and hint bars, the last one dashed like "Start blank".
 */
export function PresetCardsSkeleton({ count = 3 }: { count?: number }) {
  const cardClass =
    "rounded-container flex min-h-16 flex-col items-start gap-1 border p-3";
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      <Skeleton height={10} width={224} />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {Array.from({ length: count }, (_, index) => (
          <div
            key={index}
            className={
              index === count - 1
                ? cn(cardClass, "border-dashed")
                : cn(cardClass, "shadow-xs")
            }
          >
            <Skeleton
              height={10}
              width={skeletonWidth(31, index * 2, 96, 160)}
            />
            <Skeleton
              height={8}
              width={skeletonWidth(31, index * 2 + 1, 140, 220)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

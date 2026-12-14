import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonParagraphs,
  SkeletonRows,
  SkeletonStatus,
  SkeletonText,
  skeletonUnit,
  skeletonWidth,
  type SkeletonCell,
} from "@/components/ui/skeleton-parts";
import { Table, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * Schema-driven loading frames for the Access tables (DESIGN.md, Loading:
 * nothing moves when the data arrives). Each preset keeps the real card shell
 * and the REAL column headers, and fills only the data body with
 * `SkeletonRows` whose cells and `grid` mirror the real table's columns.
 * Table chrome that needs data (the pagination footer, row action cells)
 * stays hidden until the data is known: no bar ever stands in for a control.
 * Desktop (`hidden md:`) uses the schema grid; phones (`md:hidden`) use the
 * real stacked list row.
 */

// The fixed column widths the Access tables use, as grid tracks.
export function gridFromWidths(
  widths: readonly (string | undefined)[],
): string {
  return widths
    .map((width) => {
      switch (width) {
        case "w-24":
          return "6rem";
        case "w-28":
          return "7rem";
        case "w-32":
          return "8rem";
        case "w-36":
          return "9rem";
        case "w-40":
          return "10rem";
        case "w-48":
          return "12rem";
        case "w-52":
          return "13rem";
        case "w-72":
          return "18rem";
        case "w-[28%]":
          return "28%";
        case "w-[30%]":
          return "30%";
        default:
          return "minmax(0,1fr)";
      }
    })
    .join(" ");
}

function CardShell({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "access-fill bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The real header row, rendered as the real table head: its labels are known
 * before the data, so they draw at once, like the frame around them. The body
 * grid below reuses the same tracks with no gap, so its columns open under
 * the headers they will fill.
 */
function HeadRow({
  label,
  headers,
  widths,
}: {
  /** The table's accessible name, as in the loaded table. */
  label: string;
  headers: readonly string[];
  widths: readonly (string | undefined)[];
}) {
  return (
    <Table aria-label={label} className="hidden table-fixed md:table">
      <colgroup>
        {headers.map((header, index) => (
          <col key={header} className={widths[index]} />
        ))}
      </colgroup>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {headers.map((header) => (
            <TableHead
              key={header}
              className="text-muted-foreground h-9 px-3 text-xs"
            >
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
    </Table>
  );
}

/** The footer bar, shaped like the table pagination: a count and controls.
 * Kept for the generic `TableSkeleton` path (Manage › Audit); the schema
 * presets hide the footer until its totals are known instead. */
function FootBar() {
  return (
    <div
      aria-hidden="true"
      className="mt-auto flex shrink-0 flex-col gap-3 border-t px-3 py-2 lg:flex-row lg:items-center lg:justify-between"
    >
      <Skeleton className="h-4 w-32" />
      <div className="flex min-w-0 flex-wrap items-center gap-3 lg:justify-end">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-11 w-20 rounded-md" />
        <div className="flex items-center gap-1">
          {Array.from({ length: 5 }, (_, page) => (
            <Skeleton key={page} className="h-9 w-9 rounded-md" />
          ))}
        </div>
      </div>
    </div>
  );
}

function SchemaTable({
  label,
  headers,
  widths,
  body,
  mobile,
}: {
  label: string;
  headers: readonly string[];
  widths: readonly (string | undefined)[];
  /** The desktop rows: schema cells on the real grid, no gaps. */
  body: ReactNode;
  /** The real phone list rows. */
  mobile: ReactNode;
}) {
  return (
    <CardShell>
      <HeadRow label={label} headers={headers} widths={widths} />
      <div className="access-fill access-scroll-table hidden min-h-0 flex-col md:flex">
        {body}
      </div>
      <div aria-hidden="true" className="min-w-0 md:hidden">
        {mobile}
      </div>
    </CardShell>
  );
}

/**
 * Directory body rows with per-row cells. Same row geometry as the shared
 * `SkeletonRows` (40px desktop rows under the real header, no gaps), but each
 * row composes its own cells, so optional columns vary the way the real data
 * does (R3): some rows no chip, some one chip, some a chip and a "+n" tail;
 * some rows no department marks, some two to four.
 */
function DirectoryRows({
  grid,
  rows,
  columns,
}: {
  grid: string;
  rows: number;
  columns: readonly ((row: number) => ReactNode)[];
}) {
  return (
    <div className="flex min-w-0 flex-col">
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          style={{ gridTemplateColumns: grid }}
          className="border-border grid h-14 items-center gap-0 border-b px-3 last:border-b-0 md:h-10"
        >
          {columns.map((render, column) => (
            <div key={column} className="min-w-0">
              {render(row)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Two to four department marks, as the real reach/count cells show. */
function MarkCluster({ seed, index }: { seed: number; index: number }) {
  const count = 2 + Math.round(skeletonUnit(seed, index) * 2);
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1"
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, mark) => (
        <Skeleton key={mark} className="size-2 rounded-xs" />
      ))}
    </span>
  );
}

/** People directory: avatar + one-line name, role, status dot+word, and the
 * optional Groups chip and department reach, which vary by row the way the
 * real data does (a person can have no groups, one chip, or a chip and a
 * "+n"; no departments, or a few marks and a count). Renders past the fold
 * (R1): the still region clips the overflow, like X and Slack lists. */
export function PeopleTableSkeleton({
  columns,
}: {
  columns: readonly { id: string; header: string; width?: string }[];
}) {
  const grid = gridFromWidths(columns.map((column) => column.width));
  const renderCell = (id: string, row: number): ReactNode => {
    switch (id) {
      case "person":
        // The directory row is inline: avatar plus name and email on ONE
        // truncated line (RowOpenButton inline), never stacked.
        return (
          <div className="flex min-w-0 items-center gap-2">
            <SkeletonAvatar size={24} />
            <SkeletonText
              size="label"
              seed={11}
              width={skeletonWidth(11, row, 50, 85)}
              className="min-w-0 flex-1"
            />
          </div>
        );
      case "role":
        return (
          <SkeletonText
            size="label"
            width={56 + Math.round(skeletonUnit(12, row) * 32)}
          />
        );
      case "status":
        return <SkeletonStatus />;
      case "groups":
        if (row % 5 === 2) return <SkeletonText size="label" width={40} />; // None / Not needed
        return (
          <span className="flex min-w-0 items-center gap-1">
            <SkeletonBadge
              shape="tag"
              width={64 + Math.round(skeletonUnit(13, row) * 56)}
            />
            {row % 5 === 4 ? <Skeleton className="h-4 w-6 shrink-0" /> : null}
          </span>
        );
      case "departments":
        if (row % 4 === 3) return <SkeletonText size="label" width={48} />;
        return (
          <span className="flex min-w-0 items-center gap-1">
            <MarkCluster seed={14} index={row} />
            <Skeleton className="h-4 w-5 shrink-0" />
          </span>
        );
      case "mfa":
        return (
          <SkeletonText
            size="label"
            width={32 + Math.round(skeletonUnit(15, row) * 16)}
          />
        );
      default:
        return (
          <SkeletonText
            size="label"
            seed={16}
            width={skeletonWidth(16, row, 40, 80)}
          />
        );
    }
  };
  return (
    <SchemaTable
      label="People"
      headers={columns.map((column) => column.header)}
      widths={columns.map((column) => column.width)}
      body={
        <DirectoryRows
          grid={grid}
          rows={18}
          columns={columns.map(
            (column) => (row: number) => renderCell(column.id, row),
          )}
        />
      }
      mobile={
        <ul className="divide-border min-w-0 divide-y">
          {Array.from({ length: 10 }, (_, row) => (
            <li
              key={row}
              className="flex min-h-14 min-w-0 items-center justify-between gap-3 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-3">
                <SkeletonAvatar size={32} />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton
                    className="h-5"
                    style={{ width: skeletonWidth(21, row, 35, 55) }}
                  />
                  <Skeleton
                    className="h-4"
                    style={{ width: skeletonWidth(22, row, 45, 70) }}
                  />
                </div>
              </div>
              <SkeletonStatus width={52} />
            </li>
          ))}
        </ul>
      }
    />
  );
}

/**
 * Groups directory: Name, Description (when a row on the page has one),
 * Members count, Departments reached. The reach varies the way the real data
 * does: some groups reach nothing ("No access", no marks), some a few
 * departments (marks, a count, the level chip). Renders past the fold (R1).
 */
export function GroupsTableSkeleton({
  columns,
}: {
  columns: readonly { id: string; header: string; width?: string }[];
}) {
  const grid = gridFromWidths(columns.map((column) => column.width));
  const renderCell = (id: string, row: number): ReactNode => {
    switch (id) {
      case "name":
        return (
          <SkeletonText
            size="label"
            seed={31}
            width={96 + Math.round(skeletonUnit(31, row) * 64)}
          />
        );
      case "description":
        if (row % 4 === 1) return <SkeletonText size="label" width={16} />;
        return (
          <SkeletonText
            size="label"
            seed={32}
            width={skeletonWidth(32, row, 55, 95)}
          />
        );
      case "members":
        return (
          <SkeletonText
            size="label"
            width={24 + ((row * 7) % 3) * 8}
            className="tabular-nums"
          />
        );
      default:
        if (row % 3 === 0) return <SkeletonText size="label" width={72} />; // No access
        return (
          <span className="flex min-w-0 items-center gap-1">
            <MarkCluster seed={33} index={row} />
            <Skeleton className="h-4 w-5 shrink-0" />
            <SkeletonBadge
              shape="tag"
              width={48 + Math.round(skeletonUnit(34, row) * 16)}
            />
          </span>
        );
    }
  };
  return (
    <SchemaTable
      label="Groups"
      headers={columns.map((column) => column.header)}
      widths={columns.map((column) => column.width)}
      body={
        <DirectoryRows
          grid={grid}
          rows={18}
          columns={columns.map(
            (column) => (row: number) => renderCell(column.id, row),
          )}
        />
      }
      mobile={
        <ul className="divide-border min-w-0 divide-y">
          {Array.from({ length: 10 }, (_, row) => (
            <li
              key={row}
              className="flex min-h-14 min-w-0 items-center justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton
                  className="h-5"
                  style={{ width: skeletonWidth(41, row, 30, 50) }}
                />
                <Skeleton
                  className="h-4"
                  style={{ width: skeletonWidth(42, row, 40, 65) }}
                />
              </div>
              <Skeleton
                className="h-4 shrink-0"
                style={{ width: skeletonWidth(43, row, 64, 96) }}
              />
            </li>
          ))}
        </ul>
      }
    />
  );
}

/**
 * Sessions (Security): Person & device, Last refreshed, Status. The Action
 * column takes no placeholder: row actions stay hidden until the data admits
 * them, and the pagination footer waits for the totals.
 */
export function SessionsTableSkeleton() {
  const grid = gridFromWidths([undefined, "w-52", "w-40", "w-24"]);
  // Three data cells on the four-track grid: the Action track stays empty.
  const cells: readonly SkeletonCell[] = [
    { kind: "text", width: 200 },
    { kind: "text", width: 120 },
    { kind: "status" },
  ];
  const headers = ["Person & device", "Last refreshed", "Status", "Action"];
  const widths = [undefined, "w-52", "w-40", "w-24"] as const;
  return (
    <Card className="access-fill rounded-container w-full min-w-0 overflow-hidden">
      <CardContent className="access-fill min-w-0 p-0">
        <Table aria-label="Sessions" className="hidden table-fixed md:table">
          <colgroup>
            {headers.map((header, index) => (
              <col key={header} className={widths[index]} />
            ))}
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {headers.map((header) => (
                <TableHead
                  key={header}
                  className="text-muted-foreground h-9 px-3 text-xs"
                >
                  {header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        </Table>
        <div
          aria-hidden="true"
          className="access-fill access-scroll-table hidden min-w-0 md:block"
        >
          <SkeletonRows
            cells={cells}
            grid={grid}
            rows={10}
            seed={51}
            rowClassName="gap-0 md:gap-0"
          />
        </div>
        <ul
          aria-hidden="true"
          className="divide-border min-w-0 divide-y md:hidden"
        >
          {Array.from({ length: 10 }, (_, row) => (
            <li
              key={row}
              className="flex min-h-14 min-w-0 items-center gap-3 py-2 pr-1 pl-3"
            >
              <Skeleton className="size-6 shrink-0 rounded-md" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton
                  className="h-4"
                  style={{ width: skeletonWidth(61, row, 35, 60) }}
                />
                <Skeleton
                  className="h-3"
                  style={{ width: skeletonWidth(62, row, 50, 80) }}
                />
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/**
 * Security events (Manage › Audit): When, What happened, Outcome. The rows
 * keep the real list grid: a fixed desktop grid and the stacked phone row
 * (sentence, outcome, time).
 */
export function SecurityEventsTableSkeleton() {
  const grid = "10rem minmax(0,1fr) 7rem";
  return (
    <div className="manage-fill bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border">
      <div className="manage-scroll">
        <div
          aria-hidden="true"
          style={{ gridTemplateColumns: grid }}
          className="bg-card text-muted-foreground sticky top-0 z-10 hidden h-9 items-center gap-3 border-b px-3 text-xs font-medium md:grid"
        >
          <span>When</span>
          <span>What happened</span>
          <span>Outcome</span>
        </div>
        <div aria-hidden="true" className="hidden md:block">
          <SkeletonRows
            cells={[
              { kind: "text", width: 110 },
              { kind: "text", width: 280 },
              { kind: "status", width: 56 },
            ]}
            grid={grid}
            rows={10}
            seed={71}
            rowClassName="gap-3 md:gap-3"
          />
        </div>
        <ul aria-hidden="true" className="divide-y md:hidden">
          {Array.from({ length: 10 }, (_, row) => (
            <li
              key={row}
              className="grid min-h-14 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 text-sm"
            >
              <SkeletonText
                size="label"
                lines={[2.6, 2.6, 3.6][row % 3]}
                seed={81 + row}
                className="min-w-0"
              />
              <SkeletonStatus width={52} />
              <Skeleton className="col-span-2 h-3 w-28" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * One event's facts in the detail sheet: title, outcome, note, and label
 * rows. The person filter buttons stay hidden until the event is known.
 */
export function SecurityEventFactsSkeleton() {
  return (
    <div aria-hidden="true" className="min-w-0 space-y-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-6 w-44" />
        <SkeletonBadge width={72} shape="status" />
      </div>
      <SkeletonParagraphs paragraphs={[2.55]} size="label" seed={93} />
      <div className="grid min-w-0 gap-x-3 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-y-3">
        {[
          "Time",
          "Network address",
          "Done by",
          "Affects",
          "Reference",
          "Request ID",
        ].map((label, index) => (
          <div key={label} className="contents">
            <span className="text-muted-foreground mt-2 sm:mt-0">{label}</span>
            <div className="min-w-0 space-y-2">
              <Skeleton
                className="h-4"
                style={{ width: skeletonWidth(91, index, 45, 85) }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The loading frame of an Access table: the real card shell with a schema
 * body when the caller passes one, else the old generic bars. Kept for
 * callers (and tests) that still use `columns`/`rows` only.
 */
export function TableSkeleton({
  columns = 4,
  rows = 10,
  cells,
  grid,
  seed = 0,
}: {
  columns?: number;
  rows?: number;
  cells?: readonly SkeletonCell[];
  grid?: string;
  seed?: number;
}) {
  if (cells && grid) {
    return (
      <CardShell>
        <div className="access-fill hidden min-h-0 flex-col md:flex">
          <SkeletonRows cells={cells} grid={grid} rows={rows} seed={seed} />
        </div>
        <div aria-hidden="true" className="md:hidden">
          <SkeletonRows cells={cells.slice(0, 2)} rows={6} seed={seed} />
        </div>
        <FootBar />
      </CardShell>
    );
  }
  const generic = Array.from({ length: columns }, (_, index) => index);
  const lines = Array.from({ length: rows }, (_, index) => index);
  return (
    <CardShell>
      <div className="access-fill hidden min-h-0 flex-col overflow-hidden md:flex">
        <div className="flex h-9 shrink-0 items-center gap-6 border-b px-3">
          {generic.map((cell) => (
            <Skeleton key={cell} className="h-3 w-16" />
          ))}
        </div>
        {lines.map((line) => (
          <div
            key={line}
            className="flex h-10 shrink-0 items-center gap-6 border-b px-3"
          >
            {generic.map((cell) => (
              <Skeleton
                key={cell}
                className={cell === 0 ? "h-4 w-48" : "h-4 w-20"}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="divide-border divide-y md:hidden">
        {lines.slice(0, 6).map((line) => (
          <div key={line} className="flex h-14 items-center gap-3 px-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-44" />
            </div>
          </div>
        ))}
      </div>
      <FootBar />
    </CardShell>
  );
}

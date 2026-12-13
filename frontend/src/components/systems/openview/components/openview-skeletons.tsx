import type { CSSProperties } from "react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonChart,
  SkeletonRows,
  SkeletonText,
  skeletonWidth,
  type SkeletonCell,
} from "@/components/ui/skeleton-parts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Route } from "next";
import Link from "next/link";
import { Columns3, MoreHorizontal } from "lucide-react";
import { AccessToolbar } from "@/components/systems/access/components/access-toolbar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TablePagination } from "@/components/ui/table-pagination";
import type { OpenViewDataSourceField } from "../adapters/views-api";
import { GROUP_BUTTON_BASE, GROUP_GRID } from "./live-grouped-results";
import { recordCardGridClass, recordCardShellClass } from "./live-record-cards";
import { LayoutMenu } from "./layout-menu";
import { cn } from "@/lib/utils";

// Layout-matched placeholders for OpenView's cold loads. Each mirrors the
// panel structure, control heights (44px below 1280px, the slim 32px from
// it), and row rhythm of the content it stands in for, so the swap to real
// data does not move the page.

/** The real table head: 36px tall, muted 12px labels. */
const HEAD_CELL = "text-muted-foreground h-9 px-4 text-xs font-medium";

/**
 * The module workspace while its metadata reads: the real toolbar, inert
 * with no options yet, over a card of data rows and the real pager at zero.
 * No control is faked: headers and chips wait for the fields that name them.
 */
export function ViewsWorkspaceSkeleton() {
  const noop = () => {};
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <AccessToolbar
        searchLabel="Search"
        searchId="openview-search"
        placeholder="Search"
        query=""
        onQueryChange={noop}
        sort=""
        sortOptions={[{ value: "", label: "Default order" }]}
        onSortChange={noop}
        sortDisabled
        filtersDisabled
        chips={[]}
        onClearFilters={noop}
        sortInFiltersBelowXl
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 max-md:hidden"
              disabled
            >
              <Columns3 aria-hidden="true" />
              Columns
            </Button>
            <LayoutMenu
              layout="table"
              disabled
              onLayoutChange={noop}
              onOpenSettings={noop}
            />
          </div>
        }
      >
        {null}
      </AccessToolbar>
      <Card className="min-w-0 self-auto overflow-hidden p-0">
        <SkeletonRows
          cells={[
            { kind: "avatar-name" },
            { kind: "text" },
            { kind: "badge" },
            { kind: "number" },
          ]}
          rows={6}
        />
        <TablePagination
          ariaLabel="Record result pages"
          total={0}
          offset={0}
          rowCount={0}
          pageSize={25}
          onPageIndexChange={noop}
          onPageSizeChange={noop}
          disabled
        />
      </Card>
    </div>
  );
}

/** The real results pager at zero: inert until the read names its pages. */
export function ResultsPager({
  pageSize = 25,
  onPageSize = true,
}: {
  pageSize?: number;
  /** The read offers a page size; the groups read does not. */
  onPageSize?: boolean;
}) {
  const noop = () => {};
  return (
    <TablePagination
      ariaLabel="Record result pages"
      total={0}
      offset={0}
      rowCount={0}
      pageSize={pageSize}
      onPageIndexChange={noop}
      onPageSizeChange={onPageSize ? noop : undefined}
      disabled
    />
  );
}

/** A table column's skeleton cell from its field type (as the table shows). */
export function cellForField(field: OpenViewDataSourceField): SkeletonCell {
  switch (field.type) {
    case "user":
      return { kind: "avatar-name" };
    case "select":
      return { kind: "badge", shape: "tag" };
    case "number":
    case "decimal":
    case "int":
      return { kind: "number" };
    case "boolean":
      return { kind: "text", width: 32 };
    case "date":
    case "datetime":
      return { kind: "text", width: 96 };
    default:
      return { kind: "text" };
  }
}

const TABLE_CLASS = "min-w-[36rem] text-left text-sm";

/**
 * The record results while the rows read, in the layout mode the view
 * already knows: one real table with the column headers and data-typed
 * cells on desktop, the two-line 56px rows on phones, and the pager shell.
 * Headers come from the module metadata, so they never wait for the rows.
 */
export function RecordTableSkeleton({
  fields,
  showSelection = false,
  showUpdated = true,
  compact = false,
  wrap = false,
  showChip = false,
  rows = 8,
  pageSize = 25,
  seed = 7,
  className,
}: {
  fields: readonly OpenViewDataSourceField[];
  showSelection?: boolean;
  showUpdated?: boolean;
  /** The view's compact density: 32px rows from 1280px instead of 40px. */
  compact?: boolean;
  /** The view wraps cell text instead of truncating it. */
  wrap?: boolean;
  /** The phone row's quick-filter chip. */
  showChip?: boolean;
  rows?: number;
  pageSize?: number;
  seed?: number;
  className?: string;
}) {
  const rowClass = compact ? "h-11 xl:h-8" : "h-11 xl:h-10";
  const bodyCell = wrap
    ? cn(
        "max-w-80 overflow-hidden px-4 align-middle break-words whitespace-normal",
        compact ? "py-1" : "py-2",
      )
    : "max-w-80 overflow-hidden px-4 py-0 align-middle whitespace-nowrap";
  return (
    <Card
      aria-label="Record results"
      className={cn(
        "access-fill flex min-w-0 flex-col self-auto overflow-hidden",
        className,
      )}
    >
      <div className="access-fill access-scroll-table max-md:hidden">
        <Table className={TABLE_CLASS}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {showSelection ? (
                <TableHead scope="col" className={cn(HEAD_CELL, "w-10 px-3")}>
                  <Checkbox
                    aria-label="Select all on this page"
                    disabled
                    className="z-10 after:-inset-3.5 xl:after:-inset-2"
                  />
                </TableHead>
              ) : null}
              {fields.map((field) => (
                <TableHead key={field.id} scope="col" className={HEAD_CELL}>
                  {field.name}
                </TableHead>
              ))}
              {showUpdated ? (
                <TableHead scope="col" className={HEAD_CELL}>
                  Updated
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: rows }, (_, row) => (
              <TableRow key={row} className={rowClass}>
                {showSelection ? (
                  <TableCell className="w-10 px-3 py-0 align-middle">
                    <Checkbox
                      aria-label="Select this record"
                      disabled
                      className="z-10 after:-inset-3.5 xl:after:-inset-2"
                    />
                  </TableCell>
                ) : null}
                {fields.map((field, column) => (
                  <TableCell key={field.id} className={bodyCell}>
                    <RecordTableCell
                      field={field}
                      seed={seed + row * fields.length + column}
                    />
                  </TableCell>
                ))}
                {showUpdated ? (
                  <TableCell className="text-muted-foreground px-4 py-0 align-middle whitespace-nowrap">
                    <SkeletonText
                      size="label"
                      seed={seed + row + 90}
                      width={skeletonWidth(seed, row + 90, 72, 96)}
                    />
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {/* Phones: two-line 56px rows, the name over its details, as the list. */}
      <ul aria-label="Records" className="divide-border divide-y md:hidden">
        {Array.from({ length: rows }, (_, row) => (
          <li key={row} className="flex min-h-14 items-center px-4 py-2">
            {showSelection ? (
              <Checkbox
                aria-label="Select this record"
                disabled
                className="mr-4 shrink-0"
              />
            ) : null}
            <span className="flex min-w-0 flex-1 flex-col justify-center">
              <SkeletonText
                size="body"
                seed={seed + row}
                width={skeletonWidth(seed, row, 45, 75)}
              />
              <SkeletonText
                size="caption"
                seed={seed + row + 40}
                width={skeletonWidth(seed, row + 40, 35, 60)}
              />
            </span>
            {showChip ? (
              <span className="ml-auto pl-2">
                <Skeleton className="block h-11 w-20 rounded-full" />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <ResultsPager pageSize={pageSize} />
    </Card>
  );
}

/** One desktop body cell from the column's field type. */
function RecordTableCell({
  field,
  seed,
}: {
  field: OpenViewDataSourceField;
  seed: number;
}) {
  const cell = cellForField(field);
  switch (cell.kind) {
    case "avatar-name":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <SkeletonAvatar size={24} />
          <SkeletonText
            size="label"
            seed={seed}
            className="min-w-0 flex-1"
            width={skeletonWidth(seed, 0, 50, 85)}
          />
        </span>
      );
    case "badge":
      return <SkeletonBadge shape="tag" width={64} />;
    case "number":
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={skeletonWidth(seed, 1, 32, 56)}
        />
      );
    default:
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={
            cell.kind === "text" && typeof cell.width === "number"
              ? cell.width
              : skeletonWidth(seed, 2, 50, 90)
          }
        />
      );
  }
}
/**
 * Grid and Gallery results while the rows read: the real card shells in the
 * real grids, with a title, a secondary line, key field pairs, and the
 * updated line. The real cards show no media band or chips, so neither does
 * this.
 */
export function RecordCardsSkeleton({
  layout,
  cardSize,
  count = 6,
  pairs = 3,
  pageSize = 25,
  seed = 11,
  className,
}: {
  layout: "grid" | "gallery";
  cardSize: "comfortable" | "compact";
  count?: number;
  /** Key field pairs per card, from the view's visible fields. */
  pairs?: number;
  pageSize?: number;
  seed?: number;
  className?: string;
}) {
  // The exact grid and shell of LiveRecordCards, shared so neither drifts.
  const articleClass = recordCardShellClass(layout, cardSize);
  return (
    <Card
      aria-label="Record results"
      className={cn(
        "access-fill flex min-w-0 flex-col self-auto overflow-hidden",
        className,
      )}
    >
      <div className="min-h-0 overflow-x-auto xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
        <ul
          aria-label={layout === "grid" ? "Grid records" : "Gallery records"}
          className={recordCardGridClass(layout, cardSize)}
        >
          {Array.from({ length: count }, (_, row) => (
            <li key={row} className="min-w-0">
              <article className={articleClass}>
                <header className="min-w-0">
                  <SkeletonText
                    size={layout === "gallery" ? "heading" : "body"}
                    seed={seed + row}
                    width={skeletonWidth(seed, row, 45, 75)}
                  />
                  <SkeletonText
                    size="label"
                    seed={seed + row + 20}
                    className="mt-1"
                    width={skeletonWidth(seed, row + 20, 35, 60)}
                  />
                </header>
                <dl
                  className={cn(
                    "grid min-w-0 gap-x-4 gap-y-3 text-sm",
                    layout === "gallery" ? "sm:grid-cols-2" : "grid-cols-1",
                  )}
                >
                  {Array.from({ length: pairs }, (_, pair) => (
                    <div key={pair} className="min-w-0">
                      <SkeletonText
                        size="caption"
                        seed={seed + row + pair}
                        width={skeletonWidth(seed, row * 3 + pair, 30, 50)}
                      />
                      <SkeletonText
                        size="label"
                        seed={seed + row + pair + 60}
                        className="mt-1"
                        width={skeletonWidth(seed, row * 3 + pair + 60, 50, 85)}
                      />
                    </div>
                  ))}
                </dl>
                <SkeletonText
                  size="caption"
                  width={96}
                  className="mt-auto w-fit"
                />
              </article>
            </li>
          ))}
        </ul>
      </div>
      <ResultsPager pageSize={pageSize} />
    </Card>
  );
}

/**
 * The grouping card's group buttons while the groups read: the real
 * button grid, each button a label bar with its record-count bar (the real
 * count is plain text, not a pill). The card header stays real.
 */
export function GroupButtonsSkeleton({
  count = 5,
  seed = 23,
}: {
  count?: number;
  seed?: number;
}) {
  return (
    <>
      <ul aria-label="View groups" className={GROUP_GRID}>
        {Array.from({ length: count }, (_, row) => (
          <li key={row} className="min-w-0">
            <span className={cn(GROUP_BUTTON_BASE, "bg-popover")}>
              <SkeletonText
                size="label"
                seed={seed + row}
                className="min-w-0 flex-1"
                width={skeletonWidth(seed, row, 40, 70)}
              />
              <SkeletonText
                size="label"
                seed={seed + row + 30}
                width={skeletonWidth(seed, row + 30, 24, 40)}
              />
            </span>
          </li>
        ))}
      </ul>
      <ResultsPager onPageSize={false} />
    </>
  );
}

/** The record sheet's title and meta line while the record reads. */
export function RecordSheetTitleSkeleton() {
  return (
    <>
      <SkeletonText size="heading" width={224} />
      <SkeletonText size="label" width={288} className="mt-1 max-w-full" />
    </>
  );
}

/**
 * The History tab while it reads: the status line stays (an isolated test
 * pins its string), then the timeline — a sentence, its who and when, and
 * the changed-field rows.
 */
export function HistoryTimelineSkeleton({
  items = 4,
  seed = 31,
  className,
}: {
  items?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <ol aria-label="Record history" className={cn("divide-y", className)}>
      {Array.from({ length: items }, (_, row) => (
        <li key={row} className="flex min-w-0 flex-col gap-1 py-3">
          <SkeletonText
            size="label"
            seed={seed + row}
            width={skeletonWidth(seed, row, 55, 90)}
          />
          <SkeletonText
            size="caption"
            seed={seed + row + 10}
            width={skeletonWidth(seed, row + 10, 96, 160)}
          />
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
            <SkeletonText
              size="label"
              seed={seed + row + 20}
              width={skeletonWidth(seed, row + 20, 48, 80)}
            />
            <SkeletonText
              size="label"
              seed={seed + row + 30}
              width={skeletonWidth(seed, row + 30, 64, 112)}
            />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The Links tab while it reads: one section per relationship field the
 * module reads already (its name stands; only its rows wait), or two
 * nameless sections while the fields read too, plus the "Linked from"
 * table when no outgoing field can carry the tab.
 */
export function LinksPanelSkeleton({
  fieldNames,
  showLinkedFrom = false,
  showActions = true,
  rows = 2,
  seed = 41,
  className,
}: {
  /** The module's relationship field names, once its fields read. */
  fieldNames?: string[];
  showLinkedFrom?: boolean;
  showActions?: boolean;
  rows?: number;
  seed?: number;
  className?: string;
}) {
  const sections = fieldNames ?? [undefined, undefined];
  return (
    <div className={cn("flex min-w-0 flex-col", className)}>
      <div className="divide-y">
        {sections.map((name, section) => (
          <section
            key={name ?? section}
            className="flex min-w-0 flex-col gap-2 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              {name ? (
                <h3 className="text-sm font-medium">{name}</h3>
              ) : (
                <SkeletonText
                  size="label"
                  seed={seed + section}
                  width={skeletonWidth(seed, section, 80, 144)}
                />
              )}
              {showActions ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled
                >
                  Add link
                </Button>
              ) : null}
            </div>
            {Array.from({ length: rows }, (_, row) => (
              <div
                key={row}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b py-2"
              >
                <SkeletonText
                  size="label"
                  seed={seed + section * 5 + row}
                  className="min-w-0 flex-1"
                  width={skeletonWidth(seed, section * 5 + row, 40, 65)}
                />
                {showActions ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11 shrink-0"
                    disabled
                  >
                    Remove link
                  </Button>
                ) : null}
              </div>
            ))}
          </section>
        ))}
      </div>
      {showLinkedFrom ? (
        <section className="flex min-w-0 flex-col gap-2 border-t py-3">
          <h3 className="text-sm font-medium">Linked from</h3>
          <Table aria-label="Records linked from">
            <TableHeader>
              <TableRow>
                <TableHead>Record</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Array.from({ length: rows }, (_, row) => (
                <TableRow key={row}>
                  <TableCell className="min-w-0 text-sm whitespace-normal">
                    <SkeletonText
                      size="label"
                      seed={seed + row + 50}
                      width={skeletonWidth(seed, row + 50, 96, 192)}
                    />
                    <SkeletonText
                      size="caption"
                      seed={seed + row + 60}
                      width={skeletonWidth(seed, row + 60, 48, 96)}
                      className="mt-1"
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}

/**
 * The Files tab while it reads: FileList tiles with the name and size the
 * read will bring, and the real Download and Archive buttons, disabled.
 * (The real tile carries no icon square, so no SkeletonFileCard here.)
 */
export function FilesPanelSkeleton({
  count = 3,
  showArchive = true,
  seed = 53,
  className,
}: {
  count?: number;
  showArchive?: boolean;
  seed?: number;
  className?: string;
}) {
  return (
    <ul
      aria-label="Files"
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      {Array.from({ length: count }, (_, row) => (
        <li
          key={row}
          className="border-border bg-popover rounded-concentric flex min-w-0 flex-wrap items-center justify-between gap-2 border px-3 py-2 shadow-xs [--r-inset:20px] [--r-parent:var(--radius-container)]"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <SkeletonText
                size="label"
                seed={seed + row}
                className="min-w-0 flex-1"
                width={skeletonWidth(seed, row, 96, 200)}
              />
              <SkeletonText
                size="label"
                seed={seed + row + 10}
                width={skeletonWidth(seed, row + 10, 40, 64)}
              />
            </span>
            <SkeletonText
              size="caption"
              seed={seed + row + 20}
              width={skeletonWidth(seed, row + 20, 80, 128)}
            />
          </span>
          <span className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled
            >
              Download
            </Button>
            {showArchive ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled
              >
                Archive
              </Button>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
/**
 * The Calculated block's explanation while the details read: the "= words"
 * line and the linked-records tree it stands in for.
 */
export function CalculatedDetailsSkeleton({
  seed = 67,
  className,
}: {
  seed?: number;
  className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 flex-col gap-1", className)}>
      <SkeletonText
        size="caption"
        seed={seed}
        width={skeletonWidth(seed, 0, 120, 240)}
      />
      <span className="flex flex-col gap-1 pl-3">
        <SkeletonText size="caption" seed={seed + 1} width={144} />
        <SkeletonText
          size="caption"
          seed={seed + 2}
          width={skeletonWidth(seed, 2, 80, 128)}
        />
      </span>
    </span>
  );
}

/**
 * The saved-charts list while it reads: rows of the chart name and its
 * module-and-kind line, each with the real menu button, disabled. The search
 * field above renders at once, so only the rows wait.
 */
export function SavedChartsSkeleton({
  label = "Saved charts",
  count = 6,
  seed = 71,
  className,
}: {
  label?: string;
  count?: number;
  seed?: number;
  className?: string;
}) {
  return (
    <ul
      aria-label={label}
      className={cn("-mx-2 min-h-0 flex-1 overflow-y-auto", className)}
    >
      {Array.from({ length: count }, (_, row) => (
        <li key={row} className="flex items-center gap-1 rounded-lg pr-1">
          <span className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-1 rounded-lg px-2 py-1 xl:min-h-10">
            <SkeletonText
              size="label"
              seed={seed + row}
              width={skeletonWidth(seed, row, 96, 192)}
            />
            <SkeletonText
              size="caption"
              seed={seed + row + 10}
              width={skeletonWidth(seed, row + 10, 80, 144)}
            />
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 shrink-0"
            aria-label="Saved chart actions"
            disabled
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
/**
 * A dashboard card's body while its snapshot reads, matched to the widget
 * kind: a KPI number over its caption, bars or a line on the axis, a compact
 * group/value table, or compact record rows — each with the card's pager.
 */
export function WidgetBodySkeleton({
  kind,
  headers,
  caption,
  rows = 5,
  openHref,
  openLabel,
  seed = 83,
  className,
}: {
  kind: "number" | "bar" | "line" | "pie" | "table" | "records";
  /** Real column names when the widget config is already known. */
  headers?: readonly string[];
  /** The KPI caption; null renders the number alone, as the loaded card. */
  caption?: string | null;
  rows?: number;
  /** The records widget's Open link; the table widget shows none. */
  openHref?: string | null;
  openLabel?: string;
  seed?: number;
  className?: string;
}) {
  if (kind === "number")
    return (
      <div className={cn("mt-auto", className)}>
        <SkeletonText size="title" width={96} seed={seed} />
        {caption === null ? null : (
          <SkeletonText
            size="caption"
            width={caption ?? 128}
            seed={seed + 1}
            className="mt-1"
          />
        )}
      </div>
    );
  if (kind === "bar" || kind === "line")
    return (
      <SkeletonChart
        kind={kind === "bar" ? "bars" : "line"}
        seed={seed}
        className={cn("min-h-0 flex-1", className)}
      />
    );
  if (kind === "pie")
    return (
      <div className={cn("flex min-h-0 flex-1 items-center gap-4", className)}>
        <Skeleton circle className="size-32 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {[0, 1, 2].map((line) => (
            <span key={line} className="flex items-center gap-2">
              <Skeleton circle className="size-2.5 shrink-0" />
              <SkeletonText
                size="label"
                seed={seed + line}
                className="min-w-0 flex-1"
                width={skeletonWidth(seed, line, 48, 96)}
              />
            </span>
          ))}
        </div>
      </div>
    );
  return (
    <WidgetTableSkeleton
      rows={rows}
      seed={seed}
      headers={headers}
      openHref={openHref}
      openLabel={openLabel}
      className={className}
    />
  );
}

/** Compact group/value or record rows with the card's pager, as the widget. */
function WidgetTableSkeleton({
  rows,
  seed,
  headers,
  openHref,
  openLabel,
  className,
}: {
  rows: number;
  seed: number;
  headers?: readonly string[];
  openHref?: string | null;
  openLabel?: string;
  className?: string;
}) {
  const columns = headers && headers.length > 0 ? headers : ["", "Value"];
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-muted-foreground h-7 border-b text-xs">
            {columns.map((name, index) => (
              <th
                key={index}
                data-slot="table-head"
                scope="col"
                className={cn(
                  "truncate text-left font-normal",
                  columns.length > 1 &&
                    index === columns.length - 1 &&
                    "w-28 text-right",
                )}
              >
                {name ? (
                  name
                ) : (
                  <SkeletonText
                    size="caption"
                    seed={seed + index}
                    width={index === columns.length - 1 ? 48 : 64}
                    className={cn(index === columns.length - 1 && "items-end")}
                  />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => (
            <tr key={row} className="h-8 border-b">
              {columns.map((_, column) => (
                <td
                  key={column}
                  className={cn(
                    column === columns.length - 1 &&
                      columns.length > 1 &&
                      "text-right tabular-nums",
                  )}
                >
                  <SkeletonText
                    size="label"
                    seed={seed + row * columns.length + column}
                    width={
                      column === columns.length - 1 && columns.length > 1
                        ? 40
                        : skeletonWidth(
                            seed,
                            row * columns.length + column,
                            48,
                            88,
                          )
                    }
                    className={cn(
                      column === columns.length - 1 &&
                        columns.length > 1 &&
                        "items-end",
                    )}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="text-muted-foreground mt-auto flex items-center gap-1 pt-2 text-xs">
        <SkeletonText size="caption" width={80} />
        {openHref ? (
          <Link
            href={openHref as Route}
            className="text-action-text ml-auto inline-flex min-h-11 items-center font-medium xl:min-h-6"
          >
            {openLabel ?? "Open the records"}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/** A dashboard card shell while the dashboard reads (kinds still unknown). */
export function DashboardCardSkeleton({
  style,
  seed = 97,
  className,
}: {
  style?: CSSProperties;
  seed?: number;
  className?: string;
}) {
  return (
    <article
      aria-hidden="true"
      style={style}
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container flex min-h-0 min-w-0 flex-col overflow-hidden border",
        className,
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 px-4 xl:h-9">
        <SkeletonText
          size="label"
          seed={seed}
          className="min-w-0 flex-1"
          width={skeletonWidth(seed, 0, 64, 128)}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-3">
        <SkeletonText size="body" seed={seed + 1} />
        <SkeletonText
          size="body"
          seed={seed + 2}
          width={skeletonWidth(seed, 2, 40, 70)}
        />
      </div>
    </article>
  );
}

/** The OpenView route's Suspense frame while its URL state is read. */
export function OpenViewLoading() {
  return (
    <p role="status" className="text-muted-foreground text-sm">
      Opening OpenView
    </p>
  );
}

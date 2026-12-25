import type { CSSProperties, ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-header";
import {
  linkTabsListClass,
  linkTabsTriggerClass,
} from "@/components/ui/link-tabs";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonChart,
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
import type { Route } from "next";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { TABLE_PAGE_SIZE_OPTIONS } from "@/components/ui/table-pagination";
import type { OpenViewDataSourceField } from "../adapters/views-api";
import { GROUP_BUTTON_BASE, GROUP_GRID } from "./live-grouped-results";
import { recordCardGridClass, recordCardShellClass } from "./live-record-cards";
import { cn } from "@/lib/utils";

// Layout-matched placeholders for OpenView's cold loads. Each mirrors the
// panel structure, control heights (44px below 1280px, the slim 32px from
// it), and row rhythm of the content it stands in for, so the swap to real
// data does not move the page.

/**
 * The module workspace while its metadata reads: the real toolbar, inert
 * with no options yet, over a card of data rows and the real pager at zero.
 * No control is faked: headers and chips wait for the fields that name them.
 */
export function ViewsWorkspaceSkeleton({ seed = 3 }: { seed?: number }) {
  const noop = () => {};
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section
        aria-label="Search controls"
        className="flex min-w-0 shrink-0 flex-wrap items-start gap-2 xl:flex-nowrap"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full shrink-0 md:w-60">
            <Search
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <Input
              id="openview-search"
              aria-label="Search"
              type="search"
              className="pl-9"
              placeholder="Search"
              value=""
              disabled
              onChange={noop}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            className="shrink-0 gap-1 px-2"
            disabled
          >
            <Plus aria-hidden="true" className="size-4" />
            Filter
          </Button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full max-md:justify-between">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="text-muted-foreground text-sm whitespace-nowrap max-sm:sr-only"
            >
              Sort:
            </span>
            <NativeSelect
              aria-label="Sort"
              className="max-w-full [&_select]:field-sizing-content [&_select]:font-medium"
              value=""
              disabled
              onChange={noop}
            >
              <NativeSelectOption value="">Default order</NativeSelectOption>
            </NativeSelect>
          </div>
          <Button
            type="button"
            variant="outline"
            className="max-md:hidden"
            disabled
          >
            <Columns3 aria-hidden="true" />
            Columns
          </Button>
        </div>
      </section>
      <Card
        aria-label="Record results"
        className="min-w-0 self-auto overflow-hidden p-0"
      >
        <div className="access-fill access-scroll-table max-md:hidden">
          <Table className={TABLE_CLASS}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {["Name", "Details", "Status", "Value"].map((label, column) => (
                  <TableHead key={label} scope="col" className={HEAD_CELL}>
                    <SkeletonText
                      size="label"
                      seed={column + 2}
                      width={skeletonPx(column + 2, column, 48, 96)}
                    />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {Array.from({ length: 25 }, (_, row) => (
                <TableRow key={row} className="h-11 xl:h-10">
                  <TableCell className="max-w-80 overflow-hidden px-4 py-0 align-middle whitespace-nowrap">
                    <span className="flex min-w-0 items-center gap-2">
                      <SkeletonAvatar size={24} />
                      <SkeletonText
                        size="label"
                        seed={row}
                        className="min-w-0 flex-1"
                        width={skeletonWidth(row, 0, 50, 85)}
                      />
                    </span>
                  </TableCell>
                  <TableCell className="max-w-80 overflow-hidden px-4 py-0 align-middle whitespace-nowrap">
                    {row % 6 === 5 ? null : (
                      <SkeletonText
                        size="label"
                        seed={row}
                        width={skeletonWidth(row, 2, 50, 90)}
                      />
                    )}
                  </TableCell>
                  <TableCell className="max-w-80 overflow-hidden px-4 py-0 align-middle whitespace-nowrap">
                    <WorkspacePills row={row} seed={seed} />
                  </TableCell>
                  <TableCell className="max-w-80 overflow-hidden px-4 py-0 align-middle whitespace-nowrap">
                    <SkeletonText
                      size="label"
                      seed={row}
                      width={skeletonWidth(row, 1, 32, 56)}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <ul aria-label="Records" className="divide-border divide-y md:hidden">
          {Array.from({ length: 25 }, (_, row) => (
            <li key={row} className="flex min-h-14 items-center px-4 py-2">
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
            </li>
          ))}
        </ul>
        <ResultsPager />
      </Card>
    </div>
  );
}

/**
 * The results pager while the read pends: the real pager frame — a bar
 * where the range will read, the static "Rows per page" label with the real
 * disabled page-size select (a known setting, not fetched data), and inert
 * prev/next buttons. The page number arrives with the data.
 */
export function ResultsPager({
  pageSize = 25,
  onPageSize = true,
}: {
  pageSize?: number;
  /** The groups read offers no page size; record reads do. */
  onPageSize?: boolean;
}) {
  const noop = () => {};
  return (
    <div className="bg-card flex flex-col gap-3 border-t p-4 lg:flex-row lg:items-center lg:justify-between">
      <SkeletonText size="label" width={144} />
      <div className="flex min-w-0 flex-wrap items-center gap-3 lg:justify-end">
        {onPageSize ? (
          <span className="flex items-center gap-2">
            <span aria-hidden="true" className="text-muted-foreground text-sm">
              Rows per page
            </span>
            <NativeSelect
              aria-label="Rows per page"
              className="w-20"
              value={String(pageSize)}
              disabled
              onChange={noop}
              data-skeleton-field
            >
              {TABLE_PAGE_SIZE_OPTIONS.map((size) => (
                <NativeSelectOption key={size} value={String(size)}>
                  {size}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </span>
        ) : null}
        <span className="flex items-center gap-2 max-sm:basis-full">
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Go to previous page"
            disabled
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Go to next page"
            disabled
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </span>
      </div>
    </div>
  );
}

const TABLE_CLASS = "min-w-[36rem] text-left text-sm";

/** The real table head: 36px tall, muted 12px labels. */
const HEAD_CELL = "text-muted-foreground h-9 px-4 text-xs font-medium";

/**
 * The record results while the rows read, in the layout mode the view
 * already knows: one real table with the column headers and data-typed
 * cells on desktop, the two-line 56px rows on phones, and the real pager.
 * Headers come from the module metadata, so they never wait for the rows.
 * While a record sheet is open the list holds exactly that record: one row.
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
                <Skeleton
                  className="block h-11 rounded-full"
                  width={skeletonPx(seed, row + 60, 64, 112)}
                />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <ResultsPager pageSize={pageSize} />
    </Card>
  );
}

//** A width in whole pixels on the 4-point grid, stable for a seed and an index. */
function skeletonPx(
  seed: number,
  index: number,
  min: number,
  max: number,
): number {
  return Math.round((min + skeletonUnit(seed, index) * (max - min)) / 4) * 4;
}

/** The workspace placeholder's pill cell: no chip, one, or two (R3). */
function WorkspacePills({ row, seed }: { row: number; seed: number }) {
  const count = row % 4 === 0 ? 0 : row % 4 === 1 ? 1 : 2;
  if (count === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {Array.from({ length: count }, (_, pill) => (
        <SkeletonBadge
          key={pill}
          shape="pill"
          width={skeletonPx(seed, row * 2 + pill, 48, 72)}
        />
      ))}
    </span>
  );
}

/** One desktop body cell from the column's field type, widths varied. */
function RecordTableCell({
  field,
  seed,
}: {
  field: OpenViewDataSourceField;
  seed: number;
}) {
  switch (field.type) {
    case "user":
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
    case "select":
      return <SkeletonBadge shape="tag" width={skeletonPx(seed, 6, 52, 76)} />;
    case "number":
    case "decimal":
    case "int":
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={skeletonWidth(seed, 1, 32, 56)}
        />
      );
    case "boolean":
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={skeletonPx(seed, 3, 24, 40)}
        />
      );
    case "date":
    case "datetime":
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={skeletonPx(seed, 4, 72, 112)}
        />
      );
    default:
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={skeletonWidth(seed, 2, 50, 90)}
        />
      );
  }
}
/**
 * Grid results while the rows read: the real card shells in the
 * real grid, with a title, a secondary line, key field pairs, and the
 * updated line. The real cards show no media band or chips, so neither does
 * this.
 */
export function RecordCardsSkeleton({
  cardSize,
  count = 6,
  pairs = 3,
  pageSize = 25,
  seed = 11,
  className,
}: {
  cardSize: "comfortable" | "compact";
  count?: number;
  /** Key field pairs per card, from the view's visible fields. */
  pairs?: number;
  pageSize?: number;
  seed?: number;
  className?: string;
}) {
  // The exact grid and shell of LiveRecordCards, shared so neither drifts.
  const articleClass = recordCardShellClass(cardSize);
  return (
    <Card
      aria-label="Record results"
      className={cn(
        "access-fill flex min-w-0 flex-col self-auto overflow-hidden",
        className,
      )}
    >
      <div className="min-h-0 overflow-x-auto xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
        <ul aria-label="Grid records" className={recordCardGridClass(cardSize)}>
          {Array.from({ length: count }, (_, row) => (
            <li key={row} className="min-w-0">
              <article className={articleClass}>
                <header className="min-w-0">
                  <SkeletonText
                    size="body"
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
                <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-3 text-sm">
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
                  seed={seed + row + 80}
                  width={skeletonPx(seed, row + 80, 96, 140)}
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
            width={skeletonPx(seed, row + 10, 96, 160)}
          />
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
            {(seed + row) % 3 === 0 ? null : (
              <>
                <SkeletonText
                  size="label"
                  seed={seed + row + 20}
                  width={skeletonPx(seed, row + 20, 48, 80)}
                />
                {(seed + row) % 3 === 2 ? (
                  <SkeletonText
                    size="label"
                    seed={seed + row + 30}
                    width={skeletonPx(seed, row + 30, 48, 96)}
                  />
                ) : null}
              </>
            )}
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
                  width={skeletonPx(seed, section, 80, 144)}
                />
              )}
              {showActions ? (
                <Button type="button" variant="outline" disabled>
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
                    className="shrink-0"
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
                      width={skeletonPx(seed, row + 50, 96, 192)}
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
                width={skeletonPx(seed, row, 96, 200)}
              />
              <SkeletonText
                size="label"
                seed={seed + row + 10}
                width={skeletonPx(seed, row + 10, 40, 64)}
              />
            </span>
            <SkeletonText
              size="caption"
              seed={seed + row + 20}
              width={skeletonPx(seed, row + 20, 80, 128)}
            />
          </span>
          <span className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled>
              Download
            </Button>
            {showArchive ? (
              <Button type="button" variant="outline" disabled>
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
        width={skeletonPx(seed, 0, 120, 240)}
      />
      <span className="flex flex-col gap-1 pl-3">
        <SkeletonText size="caption" seed={seed + 1} width={144} />
        <SkeletonText
          size="caption"
          seed={seed + 2}
          width={skeletonPx(seed, 2, 80, 128)}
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
              width={skeletonPx(seed, row, 96, 192)}
            />
            <SkeletonText
              size="caption"
              seed={seed + row + 10}
              width={skeletonPx(seed, row + 10, 80, 144)}
            />
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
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

/**
 * The dashboard grid while the resource reads and the widget list is still
 * unknown: a plausible default composition in the real card shells — a row
 * of four KPI tiles (title over a large number), a wide line chart beside a
 * group table, and a records table below. Titles are data, so they stay
 * bars. Once the read lands the real widgets render in their own order and
 * sizes with kind-matched bodies.
 */
export function DashboardLoadingGrid({ seed = 97 }: { seed?: number }) {
  return (
    <div
      aria-hidden="true"
      className="grid h-full grid-cols-4 grid-rows-[repeat(5,7rem)] gap-3 max-md:flex max-md:flex-col xl:grid-rows-[repeat(5,minmax(7rem,1fr))]"
    >
      {[0, 1, 2, 3].map((index) => (
        <DashboardLoadingCard
          key={`kpi-${index}`}
          seed={seed + index * 5}
          style={{ gridColumn: `${index + 1} / span 1`, gridRow: "1 / span 1" }}
          className="max-md:h-32"
        >
          <WidgetBodySkeleton kind="number" seed={seed + index * 5} />
        </DashboardLoadingCard>
      ))}
      <DashboardLoadingCard
        seed={seed + 20}
        style={{ gridColumn: "1 / span 2", gridRow: "2 / span 2" }}
        className="max-md:h-72"
      >
        <WidgetBodySkeleton kind="line" seed={seed + 20} />
      </DashboardLoadingCard>
      <DashboardLoadingCard
        seed={seed + 30}
        style={{ gridColumn: "3 / span 2", gridRow: "2 / span 2" }}
      >
        <WidgetBodySkeleton
          kind="table"
          headers={["", ""]}
          rows={4}
          seed={seed + 30}
        />
      </DashboardLoadingCard>
      <DashboardLoadingCard
        seed={seed + 40}
        style={{ gridColumn: "3 / span 2", gridRow: "4 / span 2" }}
      >
        <WidgetBodySkeleton
          kind="records"
          headers={["", "", ""]}
          rows={4}
          openLabel="Open the records"
          seed={seed + 40}
        />
      </DashboardLoadingCard>
    </div>
  );
}

/**
 * The dashboard page while its edition is read: the header's title and
 * subtitle as bars (both are data), no actions, then the card grid.
 */
export function DashboardPendingFrame() {
  return (
    <div
      aria-hidden="true"
      className="openview-ui slim-ui flex min-h-0 min-w-0 flex-col xl:flex-1"
    >
      <div className="shrink-0">
        <PageHeader
          title=""
          titleLoading
          description={<Skeleton className="h-5 w-72 max-w-full" />}
        />
      </div>
      <div className="flex min-h-0 flex-col xl:flex-1 [&>div]:xl:flex-1">
        <DashboardLoadingGrid />
      </div>
    </div>
  );
}

/** One card shell of the loading grid: the real frame, a title bar inside. */
function DashboardLoadingCard({
  seed,
  style,
  className,
  children,
}: {
  seed: number;
  style?: CSSProperties;
  className?: string;
  children: ReactNode;
}) {
  return (
    <article
      style={style}
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container flex min-h-0 min-w-0 flex-col overflow-hidden border",
        className,
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-4 xl:h-9">
        <SkeletonText
          size="label"
          seed={seed}
          className="min-w-0 flex-1"
          width={skeletonPx(seed, 0, 64, 128)}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-3">{children}</div>
    </article>
  );
}

/**
 * The module page's Records / Reports / Sheets / Automations tab rail while
 * the catalog or module loads: matches `ModulePageSwitch`'s frame and heights.
 */
export function ModulePageSwitchSkeleton({
  showAutomations = false,
}: {
  showAutomations?: boolean;
}) {
  const widths = showAutomations ? [56, 52, 48, 84] : [56, 52, 48];
  return (
    <div
      aria-hidden="true"
      data-slot="tabs-list"
      className={cn(
        linkTabsListClass,
        "shrink-0",
        showAutomations ? "max-sm:grid max-sm:grid-cols-2" : "max-sm:flex-wrap",
      )}
    >
      {widths.map((width, index) => (
        <span
          key={index}
          className={cn(linkTabsTriggerClass, "pointer-events-none")}
        >
          <SkeletonText size="label" width={width} />
        </span>
      ))}
    </div>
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

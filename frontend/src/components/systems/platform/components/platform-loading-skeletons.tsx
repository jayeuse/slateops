"use client";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SkeletonAvatar,
  SkeletonBadge,
  SkeletonInput,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";

/** Nothing to do: the surrounding skeleton is inert while loading. */
function ignoreAction(): void {
  /* skeleton chrome is inert */
}

/**
 * Shared loading silhouettes for the Platform area. Every skeleton mirrors
 * the real component's shell classes and responsive geometry, with
 * deterministic width variety by seed — never Math.random, never
 * animate-pulse.
 *
 * References read: ui-design-best-practices, react-best-practices.
 */

/** Storage-used lines above the file list: a label line and a note line. */
export function LibraryStorageSkeleton({ seed = 21 }: { seed?: number }) {
  return (
    <div className="space-y-1" aria-hidden="true">
      <p className="text-sm">
        <strong>Storage used:</strong>{" "}
        <SkeletonText
          size="label"
          width={skeletonWidth(seed, 0, 60, 110)}
          className="inline-flex w-24 align-baseline"
        />
      </p>
      <SkeletonText
        size="caption"
        width={skeletonWidth(seed, 1, 180, 280)}
        className="max-w-md"
      />
    </div>
  );
}

/**
 * Department file rows while the library loads: the real FileList row shell
 * (border, popover, concentric radius) with the filename + size line, the
 * uploader + date meta, and real disabled Download / Archive buttons so the
 * row keeps its height. No row opens anything while loading.
 */
export function LibraryFilesSkeleton({
  rows = 5,
  seed = 23,
}: {
  rows?: number;
  seed?: number;
}) {
  return (
    <ul
      aria-hidden="true"
      aria-label="Library files"
      className="flex min-w-0 flex-col gap-2"
    >
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="border-border bg-popover rounded-concentric flex min-w-0 flex-wrap items-center justify-between gap-2 border px-3 py-2 shadow-xs [--r-inset:20px] [--r-parent:var(--radius-container)]"
        >
          <span className="min-w-0 flex-1">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, row * 2, 45, 80)}
            />
            <span className="mt-1 block">
              <SkeletonText
                size="caption"
                seed={seed + 1}
                width={skeletonWidth(seed + 1, row * 2 + 1, 40, 70)}
              />
            </span>
          </span>
          <span className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled
              tabIndex={-1}
            >
              Download
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 max-md:hidden"
              disabled
              tabIndex={-1}
            >
              Archive
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The file library while the department gate or the file page loads: the
 * storage lines plus file rows. The department select, the search/sort
 * toolbar and the upload field stay real (and disabled where they need data)
 * in the page, so the skeleton holds only the data slots.
 */
export function FilesLibrarySkeleton({ seed = 23 }: { seed?: number }) {
  return (
    <div className="space-y-2">
      <LibraryStorageSkeleton seed={seed} />
      <LibraryFilesSkeleton seed={seed} />
    </div>
  );
}

/**
 * One notification inbox row while notifications load: the unread dot, the
 * title and the kind label, the delivered time, and the Unread word on the
 * right. Actions stay hidden until the item is known (row-level actions are
 * data-dependent).
 */
function NotificationRowSkeleton({
  seed,
  index,
  compact,
}: {
  seed: number;
  index: number;
  compact: boolean;
}) {
  return (
    <li
      className={
        compact ? "space-y-2 py-3" : "space-y-2 py-4 first:pt-0 last:pb-0"
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <span className="flex h-lh shrink-0 items-center" aria-hidden="true">
            <Skeleton circle className="size-2" />
          </span>
          <div className="min-w-0 flex-1">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, index * 2, 45, 80)}
            />
            <span className="mt-1 block">
              <SkeletonText
                size="caption"
                seed={seed + 1}
                width={skeletonWidth(seed + 1, index * 2 + 1, 25, 45)}
              />
            </span>
          </div>
        </div>
        <SkeletonText size="label" width={48} className="shrink-0" />
      </div>
      <div className="pl-4">
        <SkeletonText
          size="caption"
          seed={seed + 2}
          width={skeletonWidth(seed + 2, index, 45, 75)}
        />
      </div>
    </li>
  );
}

/**
 * The notifications inbox while the page loads: rows at the real row heights
 * inside the real divide. The All/Unread toggle, Mark all as read and Refresh
 * stay real in the page, so the skeleton holds only the rows.
 */
export function NotificationInboxSkeleton({
  rows = 5,
  seed = 31,
  compact = false,
}: {
  rows?: number;
  seed?: number;
  compact?: boolean;
}) {
  return (
    <ul aria-hidden="true" aria-label="Notifications" className="divide-y">
      {Array.from({ length: rows }, (_, index) => (
        <NotificationRowSkeleton
          key={index}
          seed={seed}
          index={index}
          compact={compact}
        />
      ))}
    </ul>
  );
}

/**
 * One grouped search result row: the title and the context line, with the
 * open arrow on the right when the real row can open. A person row keeps its
 * avatar beside the name.
 */
function SearchRowSkeleton({
  seed,
  index,
  person,
}: {
  seed: number;
  index: number;
  person?: boolean;
}) {
  return (
    <li>
      <div className="flex min-h-11 items-center justify-between gap-3 py-3 text-sm">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {person ? <SkeletonAvatar size={24} /> : null}
          <span className="min-w-0 flex-1">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, index * 2, 50, 88)}
            />
            <span className="mt-1 block">
              <SkeletonText
                size="caption"
                seed={seed + 1}
                width={skeletonWidth(seed + 1, index * 2 + 1, 35, 65)}
              />
            </span>
          </span>
        </span>
        <span aria-hidden="true" className="size-4 shrink-0">
          <Skeleton className="size-4" />
        </span>
      </div>
    </li>
  );
}

/**
 * The grouped rows inside one Search page card while that kind loads: the
 * card title stays real in the page, so the skeleton holds only the rows and
 * the count line. People rows keep the avatar; every other kind keeps the
 * title + context shape of the real row.
 */
export function SearchCardSkeleton({
  kind,
  rows = 3,
  seed = 41,
}: {
  kind: "record" | "person" | "post" | "event" | "message" | "file";
  rows?: number;
  seed?: number;
}) {
  return (
    <div aria-hidden="true">
      <ul className="divide-y">
        {Array.from({ length: rows }, (_, index) => (
          <SearchRowSkeleton
            key={index}
            seed={seed + index}
            index={index}
            person={kind === "person"}
          />
        ))}
      </ul>
      <div className="pt-2">
        <SkeletonText
          size="caption"
          width={skeletonWidth(seed + 9, 0, 90, 140)}
        />
      </div>
    </div>
  );
}

/**
 * CSV column mapping rows while the module fields load: the real Choice
 * labels ("Map column N · header", from the local CSV) stay real in the
 * page; each value is a real disabled select shell with a short line inside.
 */
export function ImportMappingSkeleton({
  columns = 4,
  seed = 51,
}: {
  columns?: number;
  seed?: number;
}) {
  void seed;
  void ignoreAction;
  return (
    <div aria-hidden="true" className="grid min-w-0 gap-4 sm:grid-cols-2">
      {Array.from({ length: columns }, (_, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-2">
          <SkeletonText size="label" width={120 + ((index * 37) % 60)} />
          <SkeletonInput width="35%" />
        </div>
      ))}
    </div>
  );
}

/**
 * Validated import rows while the preview runs: the table chrome (headers are
 * field names, i.e. data) stays hidden, so the skeleton holds the table body
 * shape — a CSV-row number cell plus data cells at real 40px rows.
 */
export function ImportPreviewTableSkeleton({
  rows = 6,
  columns = 3,
  seed = 53,
}: {
  rows?: number;
  columns?: number;
  seed?: number;
}) {
  return (
    <div aria-hidden="true" className="overflow-x-auto">
      <div className="flex min-w-0 flex-col">
        {Array.from({ length: rows }, (_, row) => (
          <div
            key={row}
            className="border-border grid h-10 items-center gap-4 border-b px-3 last:border-b-0"
            style={{
              gridTemplateColumns: `3rem repeat(${columns}, minmax(0,1fr))`,
            }}
          >
            <SkeletonText size="label" width={24} className="items-end" />
            {Array.from({ length: columns }, (_, column) => (
              <SkeletonText
                key={column}
                size="label"
                seed={seed + column}
                width={skeletonWidth(seed + column, row, 45, 85)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Export preview rows while the export prepares: the same table-body shape
 * as the import preview, with one more column for the wider export grid.
 */
export function ExportPreviewTableSkeleton({
  rows = 6,
  columns = 4,
  seed = 57,
}: {
  rows?: number;
  columns?: number;
  seed?: number;
}) {
  return (
    <ImportPreviewTableSkeleton rows={rows} columns={columns} seed={seed} />
  );
}

/** The pill counts beside the skeleton rows (e.g. "465 notifications"). */
export function SkeletonCountLine({ width = 120 }: { width?: number }) {
  return (
    <div aria-hidden="true">
      <SkeletonText size="label" width={width} />
    </div>
  );
}

/** The small badge on the first session row ("This device"). */
export function SkeletonHereBadge() {
  return <SkeletonBadge shape="tag" width={72} />;
}

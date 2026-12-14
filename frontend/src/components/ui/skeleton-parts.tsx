import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Input } from "./input";

import { Skeleton } from "./skeleton";

// Semantic placeholders for pages to compose. Each one carries the geometry
// of the real element (type size and line height, avatar and badge sizes,
// control heights, row heights), all on the 4-point grid, so a loading region
// holds exactly the space its data will fill. Widths vary by a stable seed,
// never at random, so a list never reads as stacked identical bars and a
// reload draws the same picture.

/** A stable pseudo-random number in [0, 1) from a seed and an index. */
export function skeletonUnit(seed: number, index: number): number {
  const x = Math.sin((seed + 1) * 12.9898 + (index + 1) * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * A width in [min, max] percent, stable for a seed and an index. A range that
 * runs past 100 is read as a relative spread and scaled to end at 100, so a
 * bar never clips to the same full width as its neighbours.
 */
export function skeletonWidth(
  seed: number,
  index: number,
  min = 40,
  max = 100,
): string {
  const scale = max > 100 ? 100 / max : 1;
  const low = min * scale;
  const high = max * scale;
  return `${Math.round(low + skeletonUnit(seed, index) * (high - low))}%`;
}

const TEXT = {
  // The real type steps: size and line height of captions through titles.
  caption: "h-4 text-xs",
  label: "h-5 text-sm",
  body: "h-6 text-base",
  heading: "h-7 text-lg",
  title: "h-8 text-2xl",
} as const;

export type SkeletonTextSize = keyof typeof TEXT;

/**
 * Lines of text. Each line is as tall as the real line and holds a bar at
 * 0.8 of the type size. `lines` may be fractional: 2.6 draws two full lines
 * and a third at 60%, the tapered end of a paragraph.
 */
export function SkeletonText({
  lines = 1,
  size = "label",
  width,
  seed = 0,
  className,
  well,
}: {
  lines?: number;
  size?: SkeletonTextSize;
  /** Width of a one-line text; several lines vary on their own. */
  width?: number | string;
  seed?: number;
  className?: string;
  well?: boolean;
}) {
  const whole = Math.ceil(lines);
  const tail = lines % 1 || 1;
  return (
    <div className={cn("flex min-w-0 flex-col", className)}>
      {Array.from({ length: whole }, (_, index) => {
        const last = index === whole - 1;
        const fixed =
          whole === 1 ? width : last ? `${Math.round(tail * 100)}%` : undefined;
        return (
          <div
            key={index}
            className={cn("flex w-full items-center", TEXT[size])}
          >
            <Skeleton
              well={well}
              height="0.8em"
              width={fixed ?? skeletonWidth(seed, index, 88, 100)}
            />
          </div>
        );
      })}
    </div>
  );
}

const AVATAR = {
  24: "size-6",
  32: "size-8",
  40: "size-10",
  64: "size-16",
  96: "size-24",
} as const;

export type SkeletonAvatarSize = keyof typeof AVATAR;

/** A round avatar at one of the system's sizes. */
export function SkeletonAvatar({
  size = 32,
  className,
  well,
}: {
  size?: SkeletonAvatarSize;
  className?: string;
  well?: boolean;
}) {
  return (
    <Skeleton
      circle
      well={well}
      className={cn("shrink-0", AVATAR[size], className)}
    />
  );
}

/** A department mark: a rounded square that follows the look's radius. */
export function SkeletonMark({
  size = 32,
  className,
  well,
}: {
  size?: SkeletonAvatarSize;
  className?: string;
  well?: boolean;
}) {
  return (
    <Skeleton
      well={well}
      className={cn(
        "shrink-0 rounded-[var(--radius-sm)]",
        AVATAR[size],
        className,
      )}
    />
  );
}

/**
 * A badge or chip: 20px tall, as the real badge (12px type, 2px padding).
 * `status` takes the status chip's corner; `tag` the default badge's.
 */
export function SkeletonBadge({
  width = 56,
  shape = "tag",
  className,
  well,
}: {
  width?: number | string;
  shape?: "tag" | "status" | "pill";
  className?: string;
  well?: boolean;
}) {
  return (
    <Skeleton
      well={well}
      width={width}
      className={cn(
        "h-5 shrink-0",
        shape === "status" && "rounded-chip",
        shape === "tag" && "rounded-md",
        shape === "pill" && "rounded-full",
        className,
      )}
    />
  );
}

/** A status dot and its word, as a table's Status column. */
export function SkeletonStatus({
  width = 48,
  className,
}: {
  width?: number | string;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Skeleton circle className="size-2 shrink-0" />
      <SkeletonText size="label" width={width} />
    </div>
  );
}

/**
 * A labelled form field: the label line, then a control at the real height:
 * 44px under 1280px, the slim 32px from 1280px (the slim-ui rule).
 */
export function SkeletonField({
  label = true,
  labelWidth = 80,
  className,
  controlClassName,
}: {
  label?: boolean;
  labelWidth?: number | string;
  className?: string;
  controlClassName?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {label ? <SkeletonText size="label" width={labelWidth} /> : null}
      <Skeleton className={cn("h-11 xl:h-8", controlClassName)} />
    </div>
  );
}

export type SkeletonCell =
  | { kind: "text"; width?: number | string; className?: string }
  | { kind: "avatar-name"; sub?: boolean; className?: string }
  | { kind: "mark-name"; className?: string }
  | { kind: "badge"; width?: number | string; shape?: "tag" | "status" }
  | { kind: "status"; width?: number | string }
  | { kind: "number"; width?: number | string }
  | { kind: "action" };

function Cell({ cell, seed }: { cell: SkeletonCell; seed: number }) {
  switch (cell.kind) {
    case "text":
      return (
        <SkeletonText
          size="label"
          seed={seed}
          width={cell.width ?? skeletonWidth(seed, 1, 50, 90)}
          className={cn("w-full", cell.className)}
        />
      );
    case "avatar-name":
      return (
        <div className={cn("flex min-w-0 items-center gap-2", cell.className)}>
          <SkeletonAvatar size={24} />
          <div className="min-w-0 flex-1">
            <SkeletonText
              size="label"
              seed={seed}
              width={skeletonWidth(seed, 2, 50, 85)}
            />
            {cell.sub ? (
              <SkeletonText
                size="caption"
                seed={seed + 1}
                width={skeletonWidth(seed, 3, 40, 70)}
              />
            ) : null}
          </div>
        </div>
      );
    case "mark-name":
      return (
        <div className={cn("flex min-w-0 items-center gap-2", cell.className)}>
          <SkeletonMark size={24} />
          <SkeletonText
            size="label"
            className="flex-1"
            width={skeletonWidth(seed, 4, 45, 85)}
          />
        </div>
      );
    case "badge":
      return (
        <SkeletonBadge
          shape={cell.shape ?? "status"}
          width={cell.width ?? 48 + Math.round(skeletonUnit(seed, 5) * 5) * 4}
        />
      );
    case "status":
      return <SkeletonStatus width={cell.width} />;
    case "number":
      return (
        <SkeletonText
          size="label"
          width={cell.width ?? 40}
          className="items-end"
        />
      );
    case "action":
      return <Skeleton className="h-8 w-8 rounded-[var(--radius-sm)]" />;
  }
}

/**
 * Table body rows from a column schema. From the `md` width a row is a 40px
 * table row; below it a row stacks into the 56px list row (first cell, then
 * the next two cells on one line).
 */
export function SkeletonRows({
  cells,
  rows = 8,
  grid,
  seed = 0,
  rowClassName,
  className,
}: {
  cells: readonly SkeletonCell[];
  rows?: number;
  /** The real table's grid-template-columns, so columns line up with the header. */
  grid?: string;
  seed?: number;
  rowClassName?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col", className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          style={grid ? { gridTemplateColumns: grid } : undefined}
          className={cn(
            "border-border grid h-14 items-center gap-4 border-b px-3 last:border-b-0 md:h-10 md:gap-6",
            !grid && "md:auto-cols-fr md:grid-flow-col",
            rowClassName,
          )}
        >
          {cells.map((cell, column) => (
            <div
              key={column}
              className={cn(
                "min-w-0",
                // Below md only the first two cells show, as a list row.
                column > 1 && "max-md:hidden",
              )}
            >
              <Cell cell={cell} seed={seed + row * 7 + column * 3} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** One key-value row of a detail pane: the label left, the value right. */
export function SkeletonFieldRow({
  rows = 1,
  labelWidth = 80,
  seed = 0,
  className,
}: {
  rows?: number;
  labelWidth?: number | string;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="grid min-w-0 items-center gap-1 py-1 md:grid-cols-[8rem_minmax(0,1fr)] md:gap-x-4"
        >
          <SkeletonText size="label" width={labelWidth} />
          <SkeletonText
            size="label"
            width={skeletonWidth(seed, index, 40, 85)}
          />
        </div>
      ))}
    </div>
  );
}

/** A KPI: a large number over its label, as a dashboard tile. */
export function SkeletonKpi({ className }: { className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <SkeletonText size="title" width={96} />
      <SkeletonText size="caption" width={64} />
    </div>
  );
}

const BAR_HEIGHTS = [40, 64, 52, 88, 72, 100, 60, 80, 48, 92, 68, 56];

/**
 * A chart silhouette with a baseline, never a solid box:
 * - `bars`: columns of varied height standing on the axis;
 * - `line`: an area under a rising and falling line;
 * - `timeline`: staggered horizontal bars on a track, as the Gantt and health
 *   timeline.
 */
export function SkeletonChart({
  kind = "bars",
  className,
  seed = 0,
  well,
}: {
  kind?: "bars" | "line" | "timeline";
  className?: string;
  seed?: number;
  well?: boolean;
}) {
  if (kind === "bars")
    return (
      <div
        className={cn(
          "border-border flex h-full min-h-24 items-end gap-2 border-b px-2",
          className,
        )}
      >
        {BAR_HEIGHTS.map((height, index) => (
          <Skeleton
            key={index}
            well={well}
            className="flex-1 rounded-b-none"
            height={`${Math.round(
              height * (0.8 + skeletonUnit(seed, index) * 0.2),
            )}%`}
          />
        ))}
      </div>
    );
  if (kind === "line")
    return (
      <div className={cn("border-border h-full min-h-24 border-b", className)}>
        <Skeleton
          well={well}
          className="h-full rounded-b-none"
          style={{
            clipPath:
              "polygon(0 70%, 12% 58%, 25% 66%, 38% 40%, 52% 48%, 66% 24%, 80% 36%, 100% 12%, 100% 100%, 0 100%)",
          }}
        />
      </div>
    );
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: 6 }, (_, row) => (
        <div key={row} className="relative h-4">
          <Skeleton
            well={well}
            className="absolute h-4"
            style={{
              left: `${Math.round(skeletonUnit(seed, row) * 40)}%`,
              width: `${24 + Math.round(skeletonUnit(seed, row + 9) * 36)}%`,
            }}
          />
        </div>
      ))}
    </div>
  );
}

/** A recessed track: skeletons inside it take the well pair of tokens. */
export function SkeletonWell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-skeleton-well=""
      className={cn("bg-muted shadow-well rounded-concentric", className)}
    >
      {children}
    </div>
  );
}

/**
 * A search or text field that waits for data: the real field shell (recessed
 * well, edge, radius, 32px slim / 44px touch height), disabled, with one
 * slim line inside where the value or placeholder will be.
 */
export function SkeletonInput({
  width = "40%",
  className,
}: {
  width?: number | string;
  className?: string;
}) {
  return (
    <div className={cn("relative min-w-0", className)}>
      <Input
        disabled
        aria-hidden="true"
        tabIndex={-1}
        className="h-11 xl:h-8"
        data-skeleton-field
      />
      <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
        <Skeleton height={8} width={width} className="rounded-full" />
      </div>
    </div>
  );
}

/** A square icon button's frame: hollow, bordered, at the slim 32px size. */
export function SkeletonIconButton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "border-border block size-11 shrink-0 rounded-[var(--radius)] border xl:size-8",
        className,
      )}
    />
  );
}

/**
 * An attachment or linked-record row as a real outlined card: an icon
 * square, the file name line and a muted size/meta line.
 */
export function SkeletonFileCard({
  seed = 0,
  className,
}: {
  seed?: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-popover border-border rounded-concentric flex min-w-0 items-center gap-3 border p-3 shadow-xs",
        className,
      )}
    >
      <SkeletonMark size={32} />
      <div className="min-w-0 flex-1">
        <SkeletonText size="label" width={skeletonWidth(seed, 0, 45, 75)} />
        <SkeletonText size="caption" width={skeletonWidth(seed, 1, 25, 40)} />
      </div>
    </div>
  );
}

/**
 * A reading body in natural paragraphs: each entry is a paragraph's line
 * count (3.75 draws three full lines and a fourth at 75%), with a gap
 * between paragraphs.
 */
export function SkeletonParagraphs({
  paragraphs = [3.75, 2.55],
  size = "body",
  seed = 0,
  className,
}: {
  paragraphs?: readonly number[];
  size?: SkeletonTextSize;
  seed?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {paragraphs.map((lines, index) => (
        <SkeletonText
          key={index}
          size={size}
          lines={lines}
          seed={seed + index * 5}
        />
      ))}
    </div>
  );
}

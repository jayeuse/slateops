import type { CSSProperties, HTMLAttributes } from "react";
import ReactLoadingSkeleton from "react-loading-skeleton";

import { cn } from "@/lib/utils";

/**
 * One loading bar, drawn by react-loading-skeleton. Its colors are the
 * `--skeleton-*` tokens (set per look and mode, wired once by the
 * `SkeletonTheme` in the root layout); the shimmer stops under Reduce motion.
 *
 * The wrapper owns the size, so the library's two layout quirks cannot show:
 * it is a block (never a zero-width flex item), and its `line-height: 0`
 * keeps an explicit height from growing with the inherited line height.
 * Sizes come from `className` (`h-4 w-24`, `size-8 rounded-full`), from
 * `width` and `height`, or from the inherited text size (one line, 1em).
 */
export type SkeletonProps = Omit<
  HTMLAttributes<HTMLSpanElement>,
  "children"
> & {
  /** Width of the bar: a number is px; a string is any CSS length. */
  width?: number | string;
  /** Height of the bar. Without it the bar follows a class or one text line. */
  height?: number | string;
  /** A round bar (avatars, status dots). */
  circle?: boolean;
  /** Stacked lines of the same bar. A fraction (2.6) ends on a shorter line. */
  count?: number;
  /** The bar sits on a recessed track, so it takes the well pair. */
  well?: boolean;
};

export function Skeleton({
  className,
  style,
  width,
  height,
  circle,
  count = 1,
  well,
  ...props
}: SkeletonProps) {
  const sized: CSSProperties = { ...style };
  if (width !== undefined) sized.width = width;
  // One bar fills the wrapper, which owns its height. Several lines each take
  // the height, so the wrapper stays as tall as its lines.
  if (count === 1 && height !== undefined) sized.height = height;
  return (
    <span
      aria-hidden="true"
      data-slot="skeleton"
      data-skeleton-well={well ? "" : undefined}
      className={cn(
        "block w-full rounded-[var(--radius-sm)] leading-[0]",
        circle && "rounded-full",
        className,
      )}
      style={sized}
      {...props}
    >
      <ReactLoadingSkeleton
        count={count}
        circle={circle}
        height={count === 1 ? "100%" : height}
        borderRadius="inherit"
      />
    </span>
  );
}

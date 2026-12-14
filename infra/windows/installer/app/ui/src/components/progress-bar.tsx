import type { ReactNode } from "react";

interface ProgressBarProps {
  /** 0..1000. The bar never moves back and never shows a marquee. */
  value: number;
  label?: string;
}

/** Slate progress (R3): sunken 8px track, action fill, width transition. */
export function ProgressBar({ value, label }: ProgressBarProps): ReactNode {
  const clamped = Math.max(0, Math.min(1000, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={1000}
      aria-valuenow={clamped}
      aria-label={label ?? "Progress"}
      className="h-2 w-full overflow-hidden rounded-full bg-muted shadow-well"
    >
      <div
        className="h-full bg-primary transition-[width] motion-reduce:transition-none"
        style={{ width: `${String((clamped / 1000) * 100)}%` }}
      />
    </div>
  );
}

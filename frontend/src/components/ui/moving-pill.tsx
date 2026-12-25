"use client";

import * as React from "react";
import { pillClass } from "@/components/ui/pill";

const pillClassName = `absolute inset-0 -z-10 ${pillClass}`;

export type PillSlot = "segmented-pill" | "tabs-indicator";

export function StillPill({ slot = "segmented-pill" }: { slot?: PillSlot }) {
  return (
    <span
      aria-hidden="true"
      data-slot={slot}
      data-pill=""
      className={pillClassName}
    />
  );
}

// If the Motion pill cannot load (an old tab after a deploy), the still pill
// stays; the choice still reads, it only does not glide.
const MotionSegmentedPill = React.lazy(() =>
  import("./segmented-pill").catch(() => ({
    default: ({ slot }: { id: string; className: string; slot?: PillSlot }) => (
      <StillPill slot={slot} />
    ),
  })),
);

/**
 * One raised pill per rail that moves to the chosen item over --motion-base
 * with --ease-in-out. Until Motion loads, the same pill stands still in place,
 * so nothing flashes; under Reduce motion it jumps.
 */
export function MovingPill({
  id,
  slot = "segmented-pill",
}: {
  id: string;
  slot?: PillSlot;
}) {
  return (
    <React.Suspense fallback={<StillPill slot={slot} />}>
      <MotionSegmentedPill id={id} className={pillClassName} slot={slot} />
    </React.Suspense>
  );
}

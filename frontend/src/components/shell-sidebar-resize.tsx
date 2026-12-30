"use client";

import type { MutableRefObject } from "react";

export const SIDEBAR_COLLAPSED_KEY = "slateops-sidebar-collapsed";
export const SIDEBAR_WIDTH_KEY = "slateops-sidebar-width";
export const SIDEBAR_DEFAULT_WIDTH = 240;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 360;
// The old default (and minimum). Every browser stored it on load, so a stored
// 271 is the old default, not a choice; it opens at the new default (PD22).
export const SIDEBAR_PREVIOUS_DEFAULT_WIDTH = 271;

export function clampSidebarWidth(width: number) {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
}

export type SidebarResizeState = {
  pointerId: number;
  x: number;
  width: number;
} | null;

/** Shared vertical drag and keyboard resize handle for the primary sidebar. */
export function SidebarResizeHandle({
  sidebarWidth,
  sidebarScale,
  resizeStartRef,
  onWidthChange,
  onResizingChange,
}: {
  sidebarWidth: number;
  sidebarScale: number;
  resizeStartRef: MutableRefObject<SidebarResizeState>;
  onWidthChange: (width: number | ((current: number) => number)) => void;
  onResizingChange: (resizing: boolean) => void;
}) {
  return (
    <div
      role="separator"
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-controls="primary-sidebar"
      aria-valuemin={SIDEBAR_MIN_WIDTH * sidebarScale}
      aria-valuemax={SIDEBAR_MAX_WIDTH * sidebarScale}
      aria-valuenow={sidebarWidth * sidebarScale}
      aria-valuetext={`${Math.round(sidebarWidth * sidebarScale)} pixels`}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      // An 8px hit area that draws a 4px handle on hover and focus.
      className="focus-visible:outline-ring absolute inset-y-0 -right-1 z-40 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 after:rounded-full after:bg-transparent after:transition-colors after:duration-(--motion-fast) hover:after:bg-(--action) focus-visible:outline-2 focus-visible:after:bg-(--action) motion-reduce:after:transition-none"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeStartRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          width: sidebarWidth,
        };
        onResizingChange(true);
      }}
      onPointerMove={(event) => {
        const start = resizeStartRef.current;
        if (!start || start.pointerId !== event.pointerId) return;
        onWidthChange(
          clampSidebarWidth(
            Math.round(start.width + (event.clientX - start.x) / sidebarScale),
          ),
        );
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        resizeStartRef.current = null;
        onResizingChange(false);
      }}
      onPointerCancel={() => {
        resizeStartRef.current = null;
        onResizingChange(false);
      }}
      onLostPointerCapture={() => {
        resizeStartRef.current = null;
        onResizingChange(false);
      }}
      onDoubleClick={() => onWidthChange(SIDEBAR_DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        onWidthChange((current) =>
          event.key === "Home"
            ? SIDEBAR_MIN_WIDTH
            : event.key === "End"
              ? SIDEBAR_MAX_WIDTH
              : clampSidebarWidth(
                  current + (event.key === "ArrowRight" ? 16 : -16),
                ),
        );
      }}
    />
  );
}

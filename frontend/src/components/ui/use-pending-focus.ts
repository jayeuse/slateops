"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Focuses the row a list asked for, once that row is on screen, then forgets
 * it. `rows` is what the list shows now, or null while its rows are hidden;
 * `find` returns the row's control, or nothing while it is not drawn yet.
 */
export function usePendingFocus(
  pendingId: string | null,
  setPendingId: (id: null) => void,
  rows: readonly unknown[] | null | undefined,
  find: (id: string) => HTMLElement | null | undefined,
) {
  const focusRow = useEffectEvent((id: string) => {
    const target = find(id);
    if (!target) return;
    target.focus();
    setPendingId(null);
  });
  useEffect(() => {
    if (pendingId && rows) focusRow(pendingId);
  }, [pendingId, rows]);
}

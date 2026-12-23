"use client";

import { useEffect } from "react";

/**
 * The browser asks before the tab closes or reloads while `active` is true.
 * Links inside the app ask through `useWorkspaceNavigationGuard`.
 */
export function useBeforeUnload(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Chrome before 119 asks only when this is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}

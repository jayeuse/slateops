"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether the screen matches a media query, and again when that changes.
 * `serverMatch` is the answer while the page is static HTML: a desktop layout
 * starts as true, and a phone layout or a reduced-motion setting as false.
 */
export function useMediaQuery(query: string, serverMatch: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverMatch,
  );
}

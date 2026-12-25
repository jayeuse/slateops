"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Observes a sentinel inside `root` and calls `onLoad` as it nears the end,
 * pausing while its keyboard "Load more" button holds focus.
 */
export function useLoadNearEnd({
  root,
  enabled,
  onLoad,
  rootMargin = "240px 0px",
  contentKey,
}: {
  root: HTMLElement | null;
  enabled: boolean;
  onLoad: () => void;
  rootMargin?: string;
  contentKey?: number | string;
}) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreButtonRef = useRef<HTMLButtonElement>(null);
  const onLoadRef = useRef(onLoad);

  useLayoutEffect(() => {
    onLoadRef.current = onLoad;
  });

  useEffect(() => {
    if (!enabled || !root) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (
          loadMoreButtonRef.current &&
          document.activeElement === loadMoreButtonRef.current
        )
          return;
        onLoadRef.current();
      },
      { root, rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, root, rootMargin, contentKey]);

  return { sentinelRef, loadMoreButtonRef };
}

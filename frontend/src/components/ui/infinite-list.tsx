"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { ArrowUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ReadError } from "@/components/ui/read-error";
import { Skeleton } from "@/components/ui/skeleton";
import { listCountText } from "@/lib/list-pagination";
import { cn } from "@/lib/utils";
import type {
  InfiniteListError,
  useInfiniteList,
} from "@/components/ui/use-infinite-list";

/** The nearest ancestor of `element` that scrolls, or null for the page. */
export function findScrollParent(element: HTMLElement | null) {
  let node = element?.parentElement ?? null;
  while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
    node = node.parentElement;
  return node;
}

/** The scroll container of a list inside a panel or a dialog. */
export function useScrollParent(element: HTMLElement | null) {
  const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setScrollParent(findScrollParent(element)), [element]);
  return scrollParent;
}

/** Live-update notice shown above a frozen list until the user clicks Refresh. */
export function InfiniteListUpdates({
  onRefresh,
  message = "New updates available",
  className,
}: {
  onRefresh: () => void;
  message?: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "slim-ui bg-popover flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm",
        className,
      )}
    >
      <span>{message}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
        Refresh
      </Button>
    </div>
  );
}

/** Two compact row placeholders rendered while the next page loads. */
function DefaultLoadingRows() {
  return (
    <div aria-hidden="true" className="flex flex-col">
      {[0, 1].map((row) => (
        <div
          key={row}
          data-slot="infinite-list-skeleton-row"
          className="border-border flex h-14 items-center gap-3 border-b px-3 last:border-b-0 md:h-10"
        >
          <Skeleton className="size-6 shrink-0" circle />
          <Skeleton className="h-4 w-1/3 max-w-48" />
          <Skeleton className="h-4 w-20 max-md:hidden" />
        </div>
      ))}
    </div>
  );
}

type EndValues = {
  hasMore: boolean;
  loadingMore: boolean;
  error: InfiniteListError | null;
  loadedPages: number;
  itemCount: number;
  stalled?: boolean;
  /** Suppresses a duplicate Refresh button when the top updates bar is visible. */
  hasUpdates?: boolean;
  sentinelRef?: Ref<HTMLDivElement>;
  loadMoreButtonRef?: Ref<HTMLButtonElement>;
  containerRef?: Ref<HTMLDivElement>;
  statusRef?: Ref<HTMLDivElement>;
  endRef?: Ref<HTMLParagraphElement>;
  retryTargetRef?: Ref<HTMLDivElement>;
  loadingSkeleton?: ReactNode;
  onLoadMore: () => void;
  onRetry: () => void;
  onRefresh?: () => void;
  className?: string;
};

/** A list from `useInfiniteList`, and what it does not know itself. */
type EndOfList = {
  list: Pick<
    ReturnType<typeof useInfiniteList>,
    | "hasMore"
    | "loadingMore"
    | "error"
    | "loadedPages"
    | "stalled"
    | "hasUpdates"
    | "sentinelRef"
    | "loadMoreButtonRef"
    | "endContainerRef"
    | "statusRef"
    | "endRef"
    | "retryTargetRef"
    | "loadMore"
    | "retry"
    | "refresh"
  >;
} & Pick<
  EndValues,
  "itemCount" | "loadingSkeleton" | "onRefresh" | "className"
>;

/**
 * End region placed inside the scroll container directly after the rows.
 * Renders the auto-load sentinel, loading rows, retryable error, keyboard
 * "Load more" button, stalled notice, or "End of list" (>1 page). A caller
 * gives its list; one that keeps its own state gives the separate values.
 */
export function InfiniteListEnd(props: EndOfList | EndValues) {
  if (!("list" in props)) return <ListEnd {...props} />;
  const { list, ...own } = props;
  return (
    <ListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      stalled={list.stalled}
      hasUpdates={list.hasUpdates}
      sentinelRef={list.sentinelRef}
      loadMoreButtonRef={list.loadMoreButtonRef}
      containerRef={list.endContainerRef}
      statusRef={list.statusRef}
      endRef={list.endRef}
      retryTargetRef={list.retryTargetRef}
      onLoadMore={() => void list.loadMore()}
      onRetry={() => void list.retry()}
      onRefresh={() => void list.refresh()}
      {...own}
    />
  );
}

function ListEnd({
  hasMore,
  loadingMore,
  error,
  loadedPages,
  itemCount,
  stalled = false,
  hasUpdates = false,
  sentinelRef,
  loadMoreButtonRef,
  containerRef,
  statusRef,
  endRef,
  retryTargetRef,
  loadingSkeleton,
  onLoadMore,
  onRetry,
  onRefresh,
  className,
}: EndValues) {
  if (itemCount === 0) return null;

  const observeSentinel = hasMore && !loadingMore && !error && !stalled;

  return (
    <div
      ref={containerRef}
      data-slot="infinite-list-end"
      className={cn("slim-ui flex min-w-0 flex-col gap-2 px-3 py-2", className)}
    >
      {observeSentinel ? (
        <div
          ref={sentinelRef}
          aria-hidden="true"
          className="h-px w-full shrink-0"
        />
      ) : null}

      {stalled ? (
        hasUpdates ? null : (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-center gap-2 py-1 text-sm"
          >
            <span className="text-muted-foreground">New updates available</span>
            {onRefresh ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
              >
                Refresh
              </Button>
            ) : null}
          </div>
        )
      ) : loadingMore ? (
        <div className="flex flex-col gap-2">
          {loadingSkeleton ?? <DefaultLoadingRows />}
          <div
            ref={statusRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            className="text-muted-foreground text-center text-xs outline-none"
          >
            Loading more…
          </div>
        </div>
      ) : error ? (
        <div ref={retryTargetRef}>
          <ReadError
            message={error.message}
            reference={error.reference}
            onRetry={onRetry}
          />
        </div>
      ) : hasMore ? (
        <div className="flex justify-center py-1">
          <Button
            ref={loadMoreButtonRef}
            type="button"
            variant="outline"
            onClick={onLoadMore}
          >
            Load more
          </Button>
        </div>
      ) : loadedPages > 1 ? (
        <p
          ref={endRef}
          tabIndex={-1}
          className="text-muted-foreground py-1 text-center text-xs outline-none"
        >
          End of list
        </p>
      ) : null}
    </div>
  );
}

/** Pinned footer holding the formatted total (or `label`) and "Back to top" past 400px. */
export function InfiniteListFooter({
  total,
  totalIsCapped = false,
  one,
  many,
  label,
  showBackToTop,
  onBackToTop,
  className,
}: {
  total: number | null;
  totalIsCapped?: boolean;
  one: string;
  many: string;
  label?: string;
  showBackToTop: boolean;
  onBackToTop: () => void;
  className?: string;
}) {
  const footerRef = useRef<HTMLDivElement>(null);
  const [bottomOffset, setBottomOffset] = useState(0);

  // Align the sticky footer's lower edge with the visible scroll area when the
  // scroll container has bottom padding (e.g. below 1280px).
  useLayoutEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    const container = findScrollParent(el);
    if (!container) return;
    const measure = () => {
      const pad = Math.round(
        Number.parseFloat(window.getComputedStyle(container).paddingBottom) ||
          0,
      );
      setBottomOffset((current) => (current === pad ? current : pad));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={footerRef}
      data-slot="infinite-list-footer"
      style={bottomOffset > 0 ? { bottom: -bottomOffset } : undefined}
      className={cn(
        "slim-ui bg-card flex min-h-15 shrink-0 items-center justify-between gap-3 border-t px-3 py-2 max-xl:sticky max-xl:bottom-0 max-xl:z-10 xl:min-h-12",
        className,
      )}
    >
      <p
        className="text-muted-foreground text-sm tabular-nums"
        aria-live="polite"
      >
        {label !== undefined
          ? label
          : total !== null
            ? listCountText(total, totalIsCapped, one, many)
            : ""}
      </p>
      {showBackToTop ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={onBackToTop}
        >
          <ArrowUp aria-hidden="true" />
          Back to top
        </Button>
      ) : null}
    </div>
  );
}

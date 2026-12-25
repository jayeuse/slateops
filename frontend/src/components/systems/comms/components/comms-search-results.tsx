"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { PersonAvatar } from "@/components/person-avatar";
import { InfiniteListEnd } from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { formatWorkspaceDateTime } from "@/lib/date-time-display";
import { listTotalText } from "@/lib/list-pagination";
import { cn } from "@/lib/utils";
import type { SearchHit } from "../contract/types";

export type CommsSearchList = ReturnType<typeof useInfiniteList<SearchHit>>;

function PlainExcerpt({ hit }: { hit: SearchHit }) {
  const points = Array.from(hit.excerpt);
  const ranges: { start: number; end: number }[] = [];
  for (const match of [...hit.matches].sort((a, b) => a.start - b.start)) {
    const last = ranges.at(-1);
    if (last && match.start <= last.end)
      last.end = Math.max(last.end, match.end);
    else ranges.push({ ...match });
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    parts.push(points.slice(cursor, range.start).join(""));
    parts.push(
      <mark
        key={`${range.start}:${range.end}`}
        className="bg-accent text-accent-foreground rounded-sm"
      >
        {points.slice(range.start, range.end).join("")}
      </mark>,
    );
    cursor = range.end;
  }
  parts.push(points.slice(cursor).join(""));
  return (
    <p dir="auto" className="line-clamp-3 text-sm font-normal wrap-anywhere">
      {parts}
    </p>
  );
}

/** Bounded server page; rendering never interprets excerpts as HTML or filters authority. */
export function CommsSearchResults({
  list,
  desktop,
  refreshing,
  showAvatars,
  onOpen,
  onScrollElement,
}: {
  list: CommsSearchList;
  /** From 1280px the results scroll in their own short box; phones use Load more. */
  desktop: boolean;
  refreshing: boolean;
  /** The personal Show avatars preference. */
  showAvatars: boolean;
  onOpen: (hit: SearchHit) => void;
  onScrollElement: (element: HTMLElement | null) => void;
}) {
  const region = useWorkspaceDisplayRegion();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    onScrollElement(desktop ? scrollNode : null);
  }, [desktop, onScrollElement, scrollNode]);
  const items = list.items;
  useEffect(() => {
    const previous = pendingFocusRef.current;
    if (!previous || list.loadingMore) return;
    pendingFocusRef.current = null;
    if (list.error) {
      list.retryTargetRef.current
        ?.querySelector<HTMLElement>("button")
        ?.focus({ preventScroll: true });
      return;
    }
    const firstNew = list.items.find((hit) => !previous.has(hit.message_id));
    if (firstNew) {
      rootRef.current
        ?.querySelector<HTMLElement>(
          `[data-hit-id="${CSS.escape(firstNew.message_id)}"] button`,
        )
        ?.focus();
      return;
    }
    list.endRef.current?.focus({ preventScroll: true });
  }, [
    list.endRef,
    list.error,
    list.items,
    list.loadingMore,
    list.retryTargetRef,
  ]);
  const captureFocus = () => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      list.endContainerRef.current?.contains(active)
    )
      pendingFocusRef.current = new Set(items.map((hit) => hit.message_id));
  };
  const total = list.total ?? items.length;
  return (
    <div ref={rootRef}>
      <div className="mb-2 flex items-center justify-between gap-3 text-xs">
        <p className="text-muted-foreground">
          {listTotalText(total, list.totalIsCapped)} results
        </p>
        {refreshing && <span role="status">Updating results…</span>}
      </div>
      {!items.length ? (
        <p className="text-muted-foreground py-6 text-sm">
          No messages match these filters.
        </p>
      ) : (
        <div
          ref={setScrollNode}
          data-slot="search-results-scroll"
          className={cn(
            "bg-popover rounded-container border shadow-xs",
            desktop && "max-h-96 overflow-y-auto overscroll-auto",
          )}
        >
          <ul aria-label="Search results">
            {items.map((hit) => (
              <li
                key={hit.message_id}
                data-hit-id={hit.message_id}
                className="border-b last:border-b-0"
              >
                <button
                  type="button"
                  aria-label={`Open message from ${hit.author_name} in ${hit.conversation_name}`}
                  onClick={() => onOpen(hit)}
                  className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11 w-full items-start gap-2 px-3 py-2 text-left outline-offset-[-2px] focus-visible:outline-2"
                >
                  {showAvatars ? (
                    <PersonAvatar
                      id={hit.author_id}
                      name={hit.author_name}
                      avatarUrl={hit.avatar_url}
                      size={24}
                    />
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
                      <span className="min-w-0 truncate font-medium">
                        <bdi>{hit.author_name}</bdi>
                        <span className="text-muted-foreground font-normal">
                          {" "}
                          · <bdi>{hit.conversation_name}</bdi>
                        </span>
                      </span>
                      <time
                        dateTime={hit.created_at}
                        className="text-muted-foreground"
                      >
                        {region
                          ? formatWorkspaceDateTime(hit.created_at, region)
                          : hit.created_at.slice(0, 10)}
                      </time>
                    </span>
                    <PlainExcerpt hit={hit} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <InfiniteListEnd
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            error={list.error}
            loadedPages={list.loadedPages}
            itemCount={items.length}
            stalled={list.stalled}
            hasUpdates={list.hasUpdates}
            sentinelRef={list.sentinelRef}
            loadMoreButtonRef={list.loadMoreButtonRef}
            containerRef={list.endContainerRef}
            statusRef={list.statusRef}
            endRef={list.endRef}
            retryTargetRef={list.retryTargetRef}
            onLoadMore={() => {
              captureFocus();
              void list.loadMore();
            }}
            onRetry={() => {
              captureFocus();
              void list.retry();
            }}
            onRefresh={() => void list.refresh()}
            className="px-3 py-2"
          />
        </div>
      )}
    </div>
  );
}

"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus } from "lucide-react";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { ApiError } from "@/lib/api";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import {
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { cn } from "@/lib/utils";
import { SkeletonText, skeletonWidth } from "@/components/ui/skeleton-parts";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import {
  listCardActivity,
  type CardActivity,
} from "../adapters/board-card-sheet-api";
import { kanbanKeys } from "../adapters/board-kanban-queries";
import type { ChecklistItem } from "../adapters/board-kanban-schemas";
import {
  MAX_CHECKLIST_ITEMS,
  canAddChecklistItem,
  checklistCount,
} from "../domain/card-sheet";
import type { CardFieldContext } from "./board-card-fields";
import { apiErrorReference } from "@/lib/api-errors";

/**
 * An objective's checklist (BR64): tick, add, rename, move and delete, at
 * most 50 items, counted "3/5". Move up and Move down are the keyboard path
 * for its order (WCAG 2.5.7).
 */
export function CardChecklist({ context }: { context: CardFieldContext }) {
  const id = useId();
  const { model, canWrite } = context;
  const items = context.sheet.checklist;
  const count = checklistCount(items);
  const [text, setText] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(
    null,
  );
  // A tick shows at once; the saved item replaces it, or a refusal reads
  // the card again.
  const [ticking, setTicking] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const tick = (item: ChecklistItem, done: boolean) => {
    setTicking((current) => new Map(current).set(item.id, done));
    void model.checklist.tick(item, done).finally(() =>
      setTicking((current) => {
        const next = new Map(current);
        next.delete(item.id);
        return next;
      }),
    );
  };
  const room = canAddChecklistItem(items);
  const busy = model.saving?.startsWith("checklist:") ?? false;
  const add = () => {
    const value = text.trim();
    if (!value || !room) return;
    void model.checklist.add(value).then((done) => {
      if (done) setText("");
    });
  };
  const done = items.filter((item) => item.done).length;
  return (
    <section aria-label="Checklist" className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-sm font-semibold">
        Checklist
        {count ? (
          <span className="text-muted-foreground font-normal tabular-nums">
            {count}
          </span>
        ) : null}
      </h3>
      {items.length > 0 ? (
        <div
          aria-hidden="true"
          className="bg-muted h-1 overflow-hidden rounded-full"
        >
          <div
            className="bg-foreground/60 h-full"
            style={{ width: `${(done / items.length) * 100}%` }}
          />
        </div>
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col">
          {items.map((item, index) => (
            <li
              key={item.id}
              className="group/item flex min-h-11 items-center gap-2 xl:min-h-8"
            >
              {renaming?.id === item.id ? (
                <Input
                  autoFocus
                  aria-label={`Rename ${item.text}`}
                  maxLength={200}
                  value={renaming.text}
                  onChange={(event) =>
                    setRenaming({
                      id: item.id,
                      text: event.currentTarget.value,
                    })
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setRenaming(null);
                    }
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const value = renaming.text.trim();
                    if (value && value !== item.text)
                      void model.checklist.rename(item, value);
                    setRenaming(null);
                  }}
                  onBlur={() => setRenaming(null)}
                />
              ) : (
                <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-sm xl:min-h-8">
                  <input
                    type="checkbox"
                    className="accent-foreground size-4 shrink-0"
                    checked={ticking.get(item.id) ?? item.done}
                    disabled={!canWrite || ticking.has(item.id)}
                    onChange={(event) =>
                      tick(item, event.currentTarget.checked)
                    }
                  />
                  <span
                    className={cn(
                      "min-w-0 break-words",
                      (ticking.get(item.id) ?? item.done) &&
                        "text-muted-foreground line-through",
                    )}
                  >
                    {item.text}
                  </span>
                </label>
              )}
              {canWrite && renaming?.id !== item.id ? (
                <ItemMenu
                  item={item}
                  first={index === 0}
                  last={index === items.length - 1}
                  disabled={busy}
                  onRename={() => setRenaming({ id: item.id, text: item.text })}
                  onMove={(offset) =>
                    void model.checklist.move(items, item, offset)
                  }
                  onRemove={() => void model.checklist.remove(item)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : canWrite ? null : (
        <p className="text-muted-foreground text-sm">No checklist.</p>
      )}
      {canWrite ? (
        room ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Input
              id={id}
              aria-label="New checklist item"
              placeholder="Add an item"
              maxLength={200}
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
            />
            <DisabledReason
              reason={text.trim() ? null : "Type an item first."}
              stable
            >
              <Button
                type="submit"
                variant="outline"
                className="shrink-0"
                disabled={model.saving === "checklist:new"}
              >
                <Plus aria-hidden="true" data-icon="inline-start" />
                Add item
              </Button>
            </DisabledReason>
          </form>
        ) : (
          <p className="text-muted-foreground text-sm">
            A card has at most {MAX_CHECKLIST_ITEMS} checklist items.
          </p>
        )
      ) : null}
    </section>
  );
}

function ItemMenu({
  item,
  first,
  last,
  disabled,
  onRename,
  onMove,
  onRemove,
}: {
  item: ChecklistItem;
  first: boolean;
  last: boolean;
  disabled: boolean;
  onRename: () => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={`Checklist item actions, ${item.text}`}
            disabled={disabled}
          />
        }
      >
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="slim-ui min-w-40">
        <DropdownMenuItem onClick={onRename}>Rename</DropdownMenuItem>
        <DropdownMenuItem disabled={first} onClick={() => onMove(-1)}>
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={last} onClick={() => onMove(1)}>
          Move down
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onRemove}>
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const getCardActivityId = (row: CardActivity) => row.id;

/** The card's activity from the audit log (BR81), newest first. */
export function CardActivityList({
  boardId,
  cardId,
  region,
}: {
  boardId: string;
  cardId: string;
  region: WorkspaceRegion;
}) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  // State, not a ref: the list mounts only after page 1 loads.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLSpanElement | null>(null);
  const focusRowRef = useRef<HTMLLIElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  const resetKey = `${boardId}:${cardId}`;

  useLayoutEffect(() => {
    setScrollElement(root?.closest<HTMLElement>('[role="tabpanel"]') ?? null);
  }, [root]);

  useEffect(() => {
    if (focusId) focusRowRef.current?.focus();
  }, [focusId]);

  const queryKey = kanbanKeys.cardActivity(boardId, cardId);
  const activity = useQuery({
    queryKey,
    queryFn: ({ signal }) => listCardActivity(boardId, cardId, 0, signal),
    enabled: !suspended && deniedError === null,
    staleTime: 0,
  });

  const firstPage = useMemo<InfinitePage<CardActivity> | null>(() => {
    if (!activity.data) return null;
    return {
      items: activity.data.items,
      hasMore: activity.data.hasMore,
      nextOffset: activity.data.offset + activity.data.items.length,
      total: activity.data.total,
      totalIsCapped: activity.data.totalIsCapped,
    };
  }, [activity.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<CardActivity>> => {
      const next = await listCardActivity(boardId, cardId, offset, signal);
      return {
        items: next.items,
        hasMore: next.hasMore,
        nextOffset: next.offset + next.items.length,
        total: next.total,
        totalIsCapped: next.totalIsCapped,
      };
    },
    [boardId, cardId],
  );

  const handleRefresh = useCallback(async () => {
    const result = await activity.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [activity]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDeniedError(error);
      recordListDenial(
        client,
        [
          error.status === 404
            ? kanbanKeys.cardActivity(boardId, cardId)
            : kanbanKeys.cardActivityAll,
        ],
        error,
      );
    },
    [boardId, cardId, client],
  );

  const list = useInfiniteList<CardActivity>({
    resetKey,
    firstPage,
    firstPageError: activity.error ?? deniedError,
    readAt: readStamp(activity),
    getId: getCardActivityId,
    loadPage: loadMorePage,
    loadErrorMessage: "More activity could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended && deniedError === null,
    onFocusItem: (id) => setFocusId(id),
    focusTopRef: topRef,
  });

  const notifyRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" &&
            event.boardId === boardId &&
            (event.entity === "board_cards" ||
              event.entity === "board_events" ||
              event.entity === "boards"))
        ) {
          void notifyRef.current({ ownable: event.type === "invalidate" });
        }
      },
      () => {
        if (!subscribing) void notifyRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, [boardId]);

  const handleRetryInitial = () => {
    setDeniedError(null);
    void activity.refetch();
  };

  const activeError = deniedError ?? activity.error;
  const denied =
    deniedError !== null ||
    list.accessLost !== null ||
    (activeError instanceof ApiError && isAccessLossStatus(activeError.status));

  if (!denied && !firstPage && activity.isPending)
    return (
      <div className="flex flex-col gap-2" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex flex-wrap items-baseline gap-x-2 py-2">
            <SkeletonText
              size="label"
              seed={121}
              width={skeletonWidth(121, row, 30, 55)}
            />
            <SkeletonText
              size="caption"
              seed={122}
              width={skeletonWidth(122, row, 25, 50)}
            />
          </div>
        ))}
      </div>
    );
  if (denied || (!firstPage && activity.isError))
    return (
      <ReadError
        message="The activity could not be loaded."
        reference={apiErrorReference(list.accessLost ?? activeError)}
        onRetry={handleRetryInitial}
      />
    );
  const rows = list.items;
  if (rows.length === 0)
    return <p className="text-muted-foreground text-sm">No activity yet.</p>;
  return (
    <div ref={setRoot} className="flex flex-col gap-2">
      <span ref={topRef} tabIndex={-1} className="sr-only outline-none">
        Card activity
      </span>
      {list.hasUpdates ? (
        <InfiniteListUpdates onRefresh={() => void list.refresh()} />
      ) : null}
      <ul aria-label="Card activity" className="divide-y text-sm">
        {rows.map((row) => (
          <li
            key={row.id}
            ref={row.id === focusId ? focusRowRef : undefined}
            tabIndex={row.id === focusId ? -1 : undefined}
            className="focus:ring-ring flex flex-wrap items-baseline gap-x-2 py-2 outline-none focus:ring-2 focus:ring-inset"
          >
            <span className="font-medium">{row.summary}</span>
            <span className="text-muted-foreground text-xs">
              {[row.actor, formatWorkspaceDateTime(row.at, region)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </li>
        ))}
      </ul>
      <InfiniteListEnd
        hasMore={list.hasMore}
        loadingMore={list.loadingMore}
        error={list.error}
        loadedPages={list.loadedPages}
        itemCount={rows.length}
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
      />
      <InfiniteListFooter
        total={list.total}
        totalIsCapped={list.totalIsCapped}
        one="entry"
        many="entries"
        showBackToTop={list.showBackToTop}
        onBackToTop={list.backToTop}
        className="sticky bottom-0 z-10 px-0"
      />
    </div>
  );
}

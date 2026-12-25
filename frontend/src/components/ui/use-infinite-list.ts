"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  BACK_TO_TOP_THRESHOLD_PX,
  createInfiniteListState,
  isAccessLossStatus,
  mergePage,
  nextReadOffset,
  patchInfiniteItem,
  removeInfiniteItem,
  shouldSilentRefresh,
  type InfiniteListState,
  type InfinitePage,
} from "@/lib/infinite-list-state";

export type InfiniteListError = {
  status: number | null;
  message: string;
  reference: string | null;
};

export type UseInfiniteListOptions<Item> = {
  /** Changes on filter, sort, search, or scope change: aborts reads, clears state, scrolls to 0. */
  resetKey: string;
  /** First page (offset 0) from cache or query, or null while cold-loading. */
  firstPage: InfinitePage<Item> | null;
  /** Error from the page-1 query (required so access loss clears every row). */
  firstPageError: unknown;
  /** Positive stamp tying a successful page-1 read (`readStamp(query)`). */
  readAt: number;
  getId: (item: Item) => string;
  /** Fetch one continuation page. Receives AbortSignal and computed offset/cursor. */
  loadPage: (params: {
    offset: number;
    cursor: string | null;
    signal: AbortSignal;
  }) => Promise<InfinitePage<Item>>;
  /** Mutable offset lists step back by this many rows (default 0; use 5 for mutable). */
  overlap?: number;
  /** Generic copy shown inside `<ReadError>` when a continuation read fails. */
  loadErrorMessage?: string;
  /** Re-read page 1 on live updates or explicit Refresh. Throw on failure. */
  onRefresh?: () => Promise<void>;
  /** Called once per refusal on any read (page 1, page 2+, retry, refresh, live check). */
  onAccessLost: (error: ApiError) => void;
  /** Scroll container (`null` observes the viewport and reads document scroll). */
  scrollElement?: HTMLElement | null;
  /** IntersectionObserver rootMargin (default "240px 0px"). */
  rootMargin?: string;
  /** Pause auto-scroll, continuations, and live checks while hidden or suspended. */
  enabled?: boolean;
  /** Called after keyboard/button Load more or Try again renders a new item. */
  onFocusItem?: (id: string, index: number) => void;
  /** Element focused after Back to top or Refresh removes its own control. */
  focusTopRef?: RefObject<HTMLElement | null>;
};

type ScopedStore<Item> = {
  resetKey: string;
  extension: InfiniteListState<Item> | null;
  held: InfiniteListState<Item> | null;
  hasUpdates: boolean;
  error: InfiniteListError | null;
  accessLost: ApiError | null;
  accessLostReadAt: number | null;
  loadingMore: boolean;
};

function emptyStore<Item>(resetKey: string): ScopedStore<Item> {
  return {
    resetKey,
    extension: null,
    held: null,
    hasUpdates: false,
    error: null,
    accessLost: null,
    accessLostReadAt: null,
    loadingMore: false,
  };
}

type PendingFocus = {
  resetKey: string;
  prevIds: Set<string>;
};

function readScrollTop(element: HTMLElement | null): number {
  if (element) return element.scrollTop;
  if (typeof window === "undefined") return 0;
  return window.scrollY || document.documentElement.scrollTop || 0;
}

function scrollToTop(element: HTMLElement | null, instant: boolean): void {
  const reduced =
    instant ||
    (typeof document !== "undefined" &&
      document.documentElement.dataset.motion === "reduced") ||
    (typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const behavior: ScrollBehavior = reduced ? "instant" : "smooth";
  if (element) element.scrollTo({ top: 0, behavior });
  else if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior });
}

function toListError(error: unknown, fallback: string): InfiniteListError {
  return {
    status: error instanceof ApiError ? error.status : null,
    message: fallback,
    reference: apiErrorReference(error) ?? null,
  };
}

function toAccessLoss(error: unknown): ApiError | null {
  return error instanceof ApiError && isAccessLossStatus(error.status)
    ? error
    : null;
}

const OWN_EVENT_GRACE_MS = 2000;

export function useInfiniteList<Item>({
  resetKey,
  firstPage,
  firstPageError,
  readAt,
  getId,
  loadPage,
  overlap = 0,
  loadErrorMessage = "More items could not be loaded.",
  onRefresh,
  onAccessLost,
  scrollElement = null,
  rootMargin = "240px 0px",
  enabled = true,
  onFocusItem,
  focusTopRef,
}: UseInfiniteListOptions<Item>) {
  if (firstPage !== null && readAt <= 0) {
    throw new Error(
      "useInfiniteList requires a positive readAt when firstPage is provided.",
    );
  }

  const [trackedResetKey, setTrackedResetKey] = useState(resetKey);
  const [store, setStore] = useState<ScopedStore<Item>>(() =>
    emptyStore(resetKey),
  );
  const [showBackToTop, setShowBackToTop] = useState(false);

  // Clear the stored state immediately on any resetKey transition so returning
  // to an earlier resetKey string (e.g. search "x" -> "") can never reuse
  // stale "Loading more…" or error state from an aborted read.
  const firstPageDenial = toAccessLoss(firstPageError);
  const canRecoverFromAccessLoss =
    store.resetKey === resetKey &&
    store.accessLost !== null &&
    firstPageDenial === null &&
    firstPage !== null &&
    (store.accessLostReadAt === 0 || readAt !== store.accessLostReadAt);
  if (trackedResetKey !== resetKey) {
    setTrackedResetKey(resetKey);
    setStore(emptyStore<Item>(resetKey));
    setShowBackToTop(false);
  } else if (canRecoverFromAccessLoss) {
    setStore(emptyStore<Item>(resetKey));
  }

  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreButtonRef = useRef<HTMLButtonElement>(null);
  const endContainerRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLParagraphElement>(null);
  const retryTargetRef = useRef<HTMLDivElement>(null);

  const controllerRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const dirtyUpdateKeyRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const focusTopAfterRefreshRef = useRef(false);
  const focusStatusOnLoadRef = useRef(false);
  const ownInFlightRef = useRef(0);
  const eventsDuringOwnRef = useRef(0);
  const expectedOwnEventsRef = useRef(0);
  const suppressOwnEventsRemainingRef = useRef(0);
  const suppressOwnEventUntilRef = useRef(0);
  const lastReportedDenialRef = useRef<{
    resetKey: string;
    error: ApiError;
  } | null>(null);

  const getIdRef = useRef(getId);
  const loadPageRef = useRef(loadPage);
  const onRefreshRef = useRef(onRefresh);
  const onAccessLostRef = useRef(onAccessLost);
  const onFocusItemRef = useRef(onFocusItem);
  const scrollElementRef = useRef<HTMLElement | null>(scrollElement);
  const resetKeyRef = useRef(resetKey);
  const enabledRef = useRef(enabled);

  // Atomically scope every piece of state to `resetKey` during render so a
  // filter/sort/search change can never leak or leave "Loading more…" stuck.
  const currentStore =
    store.resetKey === resetKey && !canRecoverFromAccessLoss
      ? store
      : emptyStore<Item>(resetKey);
  const activeAccessLost = currentStore.accessLost ?? firstPageDenial;

  const baseState = useMemo(
    () =>
      firstPage ? createInfiniteListState(firstPage, getId, readAt) : null,
    [firstPage, getId, readAt],
  );

  // Loaded pages survive page-1 refetches for the same resetKey; only a reset,
  // explicit Refresh, or access loss drops them.
  const state: InfiniteListState<Item> | null = activeAccessLost
    ? null
    : (currentStore.held ?? currentStore.extension ?? baseState);

  const canAutoLoad =
    enabled &&
    Boolean(state?.hasMore) &&
    !state?.stalled &&
    !currentStore.loadingMore &&
    !currentStore.error &&
    !activeAccessLost;

  const baseStateRef = useRef<InfiniteListState<Item> | null>(baseState);
  const firstPageReadAtRef = useRef<number>(firstPage ? readAt : 0);
  const stateRef = useRef<InfiniteListState<Item> | null>(state);
  const storeRef = useRef<ScopedStore<Item>>(currentStore);
  const accessLostRef = useRef<ApiError | null>(activeAccessLost);
  const canAutoLoadRef = useRef(canAutoLoad);

  useLayoutEffect(() => {
    getIdRef.current = getId;
    loadPageRef.current = loadPage;
    onRefreshRef.current = onRefresh;
    onAccessLostRef.current = onAccessLost;
    onFocusItemRef.current = onFocusItem;
    scrollElementRef.current = scrollElement;
    resetKeyRef.current = resetKey;
    enabledRef.current = enabled;
    baseStateRef.current = baseState;
    firstPageReadAtRef.current = firstPage ? readAt : 0;
    stateRef.current = state;
    storeRef.current = currentStore;
    accessLostRef.current = activeAccessLost;
    canAutoLoadRef.current = canAutoLoad;
  });

  const updateStore = useCallback(
    (key: string, updater: (prev: ScopedStore<Item>) => ScopedStore<Item>) => {
      setStore((prev) =>
        updater(prev.resetKey === key ? prev : emptyStore<Item>(key)),
      );
    },
    [],
  );

  const clearForAccessLoss = useCallback((key: string, error: ApiError) => {
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    dirtyUpdateKeyRef.current = null;
    pendingFocusRef.current = null;
    focusStatusOnLoadRef.current = false;
    focusTopAfterRefreshRef.current = false;
    accessLostRef.current = error;
    stateRef.current = null;
    setShowBackToTop(false);
    setStore({
      ...emptyStore<Item>(key),
      accessLost: error,
      accessLostReadAt: firstPageReadAtRef.current,
    });
    if (
      lastReportedDenialRef.current?.resetKey !== key ||
      lastReportedDenialRef.current?.error !== error
    ) {
      lastReportedDenialRef.current = { resetKey: key, error };
      onAccessLostRef.current(error);
    }
  }, []);

  // Clear engine state on page-1 refusals (e.g. own re-read or fact read), and
  // track when page 1 goes empty so a later successful page 1 recovers cleanly.
  useEffect(() => {
    if (firstPageDenial) {
      if (currentStore.accessLost !== firstPageDenial) {
        clearForAccessLoss(resetKey, firstPageDenial);
      }
      return;
    }
    if (currentStore.accessLost) {
      if (firstPage === null && currentStore.accessLostReadAt !== 0) {
        updateStore(resetKey, (prev) =>
          prev.accessLost ? { ...prev, accessLostReadAt: 0 } : prev,
        );
      }
      return;
    }
    if (!activeAccessLost) {
      lastReportedDenialRef.current = null;
    }
  }, [
    activeAccessLost,
    clearForAccessLoss,
    currentStore.accessLost,
    currentStore.accessLostReadAt,
    firstPage,
    firstPageDenial,
    resetKey,
    updateStore,
  ]);

  // Abort pending reads and reset scroll when resetKey changes.
  const prevResetKeyRef = useRef(resetKey);
  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    refreshInFlightRef.current = false;
    dirtyUpdateKeyRef.current = null;
    pendingFocusRef.current = null;
    focusStatusOnLoadRef.current = false;
    focusTopAfterRefreshRef.current = false;
    ownInFlightRef.current = 0;
    eventsDuringOwnRef.current = 0;
    expectedOwnEventsRef.current = 0;
    suppressOwnEventsRemainingRef.current = 0;
    suppressOwnEventUntilRef.current = 0;
    lastReportedDenialRef.current = null;
    scrollToTop(scrollElementRef.current, true);
  }, [resetKey]);

  // Abort active continuation reads while disabled (e.g. organization switch)
  // and clear loadingMore so the list loads again when resumed.
  useEffect(() => {
    if (enabled) return;
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    pendingFocusRef.current = null;
    focusStatusOnLoadRef.current = false;
    setStore((prev) =>
      prev.loadingMore ? { ...prev, loadingMore: false } : prev,
    );
  }, [enabled]);

  useEffect(
    () => () => {
      generationRef.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  // Track scroll position for "Back to top" and start auto-load if a scroll
  // finishes near the sentinel without an IntersectionObserver callback.
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const target: HTMLElement | Window = scrollElement ?? window;
    const parsedMargin = Number.parseFloat(rootMargin) || 0;
    const measure = () => {
      setShowBackToTop(
        !accessLostRef.current &&
          readScrollTop(scrollElement) > BACK_TO_TOP_THRESHOLD_PX,
      );
      if (!canAutoLoadRef.current) return;
      const node = sentinelRef.current;
      if (!node) return;
      if (
        loadMoreButtonRef.current &&
        document.activeElement === loadMoreButtonRef.current
      )
        return;
      const rootBottom = scrollElement
        ? scrollElement.getBoundingClientRect().bottom
        : window.innerHeight;
      if (node.getBoundingClientRect().top <= rootBottom + parsedMargin) {
        void loadMoreRef.current();
      }
    };
    measure();
    target.addEventListener("scroll", measure, { passive: true });
    return () => {
      target.removeEventListener("scroll", measure);
    };
  }, [scrollElement, resetKey, rootMargin]);

  const loadMore = useCallback(async () => {
    const active = stateRef.current;
    const key = resetKeyRef.current;
    if (
      !enabledRef.current ||
      !active ||
      !active.hasMore ||
      active.stalled ||
      controllerRef.current ||
      accessLostRef.current
    )
      return;

    const focusWasInsideEnd = Boolean(
      document.activeElement &&
      endContainerRef.current?.contains(document.activeElement),
    );
    if (focusWasInsideEnd) {
      focusStatusOnLoadRef.current = true;
      pendingFocusRef.current = {
        resetKey: key,
        prevIds: new Set(active.items.map(getIdRef.current)),
      };
    }

    const controller = new AbortController();
    const generation = ++generationRef.current;
    controllerRef.current = controller;
    updateStore(key, (prev) => ({
      ...prev,
      loadingMore: true,
      error: null,
    }));

    const requestOffset = nextReadOffset(active.nextOffset, overlap);
    try {
      const next = await loadPageRef.current({
        offset: requestOffset,
        cursor: active.nextCursor,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        generationRef.current !== generation ||
        resetKeyRef.current !== key ||
        accessLostRef.current
      )
        return;

      updateStore(key, (prev) => {
        if (prev.accessLost) return prev;
        const base =
          prev.held ??
          prev.extension ??
          baseStateRef.current ??
          stateRef.current ??
          active;
        const merged = mergePage(base, next, getIdRef.current, { overlap });
        return {
          ...prev,
          held: prev.held ? merged : null,
          extension: prev.held ? prev.extension : merged,
          error: null,
          loadingMore: false,
        };
      });
    } catch (error) {
      if (
        controller.signal.aborted ||
        generationRef.current !== generation ||
        resetKeyRef.current !== key ||
        accessLostRef.current
      )
        return;
      const denial = toAccessLoss(error);
      if (denial) {
        clearForAccessLoss(key, denial);
        return;
      }
      updateStore(key, (prev) => ({
        ...prev,
        error: toListError(error, loadErrorMessage),
        loadingMore: false,
      }));
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [clearForAccessLoss, loadErrorMessage, overlap, updateStore]);

  useLayoutEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);

  // Hold focus on the loading status line while a keyboard/button load runs so
  // focus never falls to <body> when "Load more" or "Try again" unmounts.
  useEffect(() => {
    if (currentStore.loadingMore && focusStatusOnLoadRef.current) {
      focusStatusOnLoadRef.current = false;
      statusRef.current?.focus({ preventScroll: true });
    }
  }, [currentStore.loadingMore]);

  // Move focus after React draws new rows, error alert, or end line — only if
  // focus is still inside the end region, on <body>, or on the list's own
  // dialog (never steal from sheets).
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || pending.resetKey !== resetKey || currentStore.loadingMore)
      return;
    // React can run the effect of an earlier render after a load has started:
    // the new rows are not in that render yet.
    if (controllerRef.current) return;
    pendingFocusRef.current = null;

    const activeElement = document.activeElement;
    const end = endContainerRef.current;
    // The loading line had the focus and is gone: focus is on <body>, or on the
    // dialog around the list.
    const onAncestor = Boolean(
      activeElement &&
      activeElement !== document.body &&
      end &&
      activeElement !== end &&
      activeElement.contains(end),
    );
    const safeToFocus =
      !activeElement ||
      activeElement === document.body ||
      onAncestor ||
      Boolean(end?.contains(activeElement));
    if (!safeToFocus) return;

    const moveFocus = () => {
      if (currentStore.error) {
        retryTargetRef.current
          ?.querySelector<HTMLElement>("button")
          ?.focus({ preventScroll: true });
        return;
      }
      const items = state?.items ?? [];
      if (state?.stalled) {
        focusTopRef?.current?.focus({ preventScroll: true });
        return;
      }
      const newIndex = items.findIndex(
        (item) => !pending.prevIds.has(getIdRef.current(item)),
      );
      if (newIndex >= 0 && items[newIndex] !== undefined) {
        const newId = getIdRef.current(items[newIndex]);
        if (onFocusItemRef.current) onFocusItemRef.current(newId, newIndex);
        return;
      }
      if (!state?.hasMore && endRef.current) {
        endRef.current.focus({ preventScroll: true });
        return;
      }
      focusTopRef?.current?.focus({ preventScroll: true });
    };
    if (!onAncestor) {
      moveFocus();
      return;
    }
    // A dialog takes the lost focus again in the next frame. Move after that.
    requestAnimationFrame(() => {
      if (
        resetKeyRef.current === resetKey &&
        document.activeElement === activeElement
      )
        moveFocus();
    });
  }, [
    currentStore.error,
    currentStore.loadingMore,
    focusTopRef,
    resetKey,
    state,
  ]);

  // Auto-load when sentinel enters rootMargin, pausing on error, stall, or
  // while the user has keyboard focus directly on "Load more".
  useEffect(() => {
    if (!canAutoLoad) return;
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
        void loadMore();
      },
      { root: scrollElement, rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canAutoLoad, loadMore, rootMargin, scrollElement]);

  // Notify of an external live update (SSE). Keeps a dirty flag so an event
  // arriving during an in-flight check or before page 1 runs one trailing read.
  const notifyUpdate = useCallback(
    async (options?: { ownable?: boolean }) => {
      const ownable = options?.ownable ?? true;
      const key = resetKeyRef.current;
      if (!enabledRef.current || accessLostRef.current) return;

      if (ownable) {
        if (ownInFlightRef.current > 0) {
          eventsDuringOwnRef.current += 1;
          return;
        }
        if (
          suppressOwnEventsRemainingRef.current > 0 &&
          Date.now() < suppressOwnEventUntilRef.current
        ) {
          suppressOwnEventsRemainingRef.current -= 1;
          if (suppressOwnEventsRemainingRef.current === 0) {
            suppressOwnEventUntilRef.current = 0;
          }
          return;
        }
        suppressOwnEventsRemainingRef.current = 0;
        suppressOwnEventUntilRef.current = 0;
      }

      const active = stateRef.current;
      const refreshFn = onRefreshRef.current;
      if (!refreshFn) return;
      if (!active || refreshInFlightRef.current) {
        dirtyUpdateKeyRef.current = key;
        return;
      }

      const silent = shouldSilentRefresh(
        readScrollTop(scrollElementRef.current),
        active.loadedPages,
      );
      if (!silent) {
        updateStore(key, (prev) => ({
          ...prev,
          held: prev.held ?? active,
        }));
      }

      const startExtension = storeRef.current.extension;
      refreshInFlightRef.current = true;
      try {
        await refreshFn();
        if (resetKeyRef.current !== key || accessLostRef.current) return;
        if (!silent) {
          updateStore(key, (prev) =>
            prev.accessLost || !prev.held
              ? prev
              : { ...prev, hasUpdates: true },
          );
        } else {
          updateStore(key, (prev) => {
            if (prev.accessLost || prev.held) return prev;
            if (
              prev.extension &&
              (prev.extension !== startExtension ||
                prev.extension.loadedPages > 1)
            ) {
              return {
                ...prev,
                held: prev.extension,
                hasUpdates: true,
              };
            }
            return startExtension && prev.extension === startExtension
              ? { ...prev, extension: null }
              : prev;
          });
        }
      } catch (error) {
        if (resetKeyRef.current !== key || accessLostRef.current) return;
        const denial = toAccessLoss(error);
        if (denial) {
          clearForAccessLoss(key, denial);
          return;
        }
        // Keep the old rows visible with the updates notice so stale data is
        // never shown silently after a failed live check.
        updateStore(key, (prev) =>
          prev.accessLost
            ? prev
            : {
                ...prev,
                held: prev.held ?? active,
                hasUpdates: true,
              },
        );
      } finally {
        refreshInFlightRef.current = false;
        if (
          dirtyUpdateKeyRef.current === key &&
          resetKeyRef.current === key &&
          enabledRef.current &&
          !accessLostRef.current &&
          stateRef.current
        ) {
          dirtyUpdateKeyRef.current = null;
          void notifyUpdate({ ownable: false });
        }
      }
    },
    [clearForAccessLoss, updateStore],
  );

  // Flush a dirty event that arrived before page 1 loaded.
  useEffect(() => {
    if (
      enabled &&
      state !== null &&
      !activeAccessLost &&
      dirtyUpdateKeyRef.current === resetKey &&
      !refreshInFlightRef.current
    ) {
      dirtyUpdateKeyRef.current = null;
      void notifyUpdate({ ownable: false });
    }
  }, [activeAccessLost, enabled, notifyUpdate, resetKey, state]);

  const beginOwnChange = useCallback(() => {
    if (ownInFlightRef.current === 0) {
      eventsDuringOwnRef.current = 0;
      expectedOwnEventsRef.current = 0;
    }
    ownInFlightRef.current += 1;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      ownInFlightRef.current = Math.max(0, ownInFlightRef.current - 1);
      if (ownInFlightRef.current === 0) {
        const excess =
          eventsDuringOwnRef.current - expectedOwnEventsRef.current;
        const missing =
          expectedOwnEventsRef.current - eventsDuringOwnRef.current;
        eventsDuringOwnRef.current = 0;
        expectedOwnEventsRef.current = 0;
        if (excess > 0) {
          suppressOwnEventsRemainingRef.current = 0;
          suppressOwnEventUntilRef.current = 0;
          void notifyUpdate({ ownable: false });
        } else if (missing > 0) {
          suppressOwnEventsRemainingRef.current =
            Date.now() < suppressOwnEventUntilRef.current
              ? suppressOwnEventsRemainingRef.current + missing
              : missing;
          suppressOwnEventUntilRef.current = Date.now() + OWN_EVENT_GRACE_MS;
        }
      }
    };
  }, [notifyUpdate]);

  // Own edit / status / fact update: patch in place, keep all loaded pages,
  // and keep any existing updates notice so foreign changes stay announced.
  const patchItem = useCallback(
    (id: string, update: (item: Item) => Item, expectedResetKey?: string) => {
      const key = expectedResetKey ?? resetKeyRef.current;
      if (key !== resetKeyRef.current) return;
      if (ownInFlightRef.current > 0) {
        expectedOwnEventsRef.current += 1;
      }
      updateStore(key, (prev) => {
        if (prev.accessLost) return prev;
        const base = prev.held ?? prev.extension ?? stateRef.current;
        if (!base) return prev;
        const patched = patchInfiniteItem(base, id, update, getIdRef.current);
        return {
          ...prev,
          held: prev.held ? patched : null,
          extension: prev.held ? prev.extension : patched,
        };
      });
    },
    [updateStore],
  );

  // Own delete or filter exit: remove in place, keep all loaded pages,
  // adjust offset/total, and keep any existing updates notice.
  const removeItem = useCallback(
    (id: string, expectedResetKey?: string) => {
      const key = expectedResetKey ?? resetKeyRef.current;
      if (key !== resetKeyRef.current) return;
      if (ownInFlightRef.current > 0) {
        expectedOwnEventsRef.current += 1;
      }
      updateStore(key, (prev) => {
        if (prev.accessLost) return prev;
        const base = prev.held ?? prev.extension ?? stateRef.current;
        if (!base) return prev;
        const removed = removeInfiniteItem(base, id, getIdRef.current);
        return {
          ...prev,
          held: prev.held ? removed : null,
          extension: prev.held ? prev.extension : removed,
        };
      });
    },
    [updateStore],
  );

  // Explicit Refresh (or own invite): reload page 1, drop pages 2..N, scroll
  // to 0, and return focus to search/heading. On transient error keep rows and
  // keep the updates notice visible.
  const refresh = useCallback(
    async (options?: { own?: boolean }) => {
      const key = resetKeyRef.current;
      if (!enabledRef.current || accessLostRef.current) return;
      const isOwn = options?.own ?? false;
      if (isOwn) {
        if (ownInFlightRef.current > 0) {
          expectedOwnEventsRef.current += 1;
        } else {
          suppressOwnEventsRemainingRef.current =
            Date.now() < suppressOwnEventUntilRef.current
              ? suppressOwnEventsRemainingRef.current + 1
              : 1;
          suppressOwnEventUntilRef.current = Date.now() + OWN_EVENT_GRACE_MS;
        }
      }

      generationRef.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
      pendingFocusRef.current = null;
      focusStatusOnLoadRef.current = false;
      focusTopAfterRefreshRef.current = !isOwn;

      const snapshot = stateRef.current;
      const refreshFn = onRefreshRef.current;
      if (!refreshFn) {
        updateStore(key, (prev) => ({
          ...prev,
          held: null,
          extension: null,
          hasUpdates: false,
          error: null,
          loadingMore: false,
        }));
        scrollToTop(scrollElementRef.current, true);
        return;
      }

      try {
        await refreshFn();
        if (resetKeyRef.current !== key || accessLostRef.current) return;
        updateStore(key, (prev) =>
          prev.accessLost
            ? prev
            : {
                ...prev,
                held: null,
                extension: null,
                hasUpdates: false,
                error: null,
                loadingMore: false,
              },
        );
        scrollToTop(scrollElementRef.current, true);
      } catch (error) {
        if (resetKeyRef.current !== key || accessLostRef.current) return;
        const denial = toAccessLoss(error);
        if (denial) {
          clearForAccessLoss(key, denial);
          return;
        }
        focusTopAfterRefreshRef.current = false;
        updateStore(key, (prev) =>
          prev.accessLost
            ? prev
            : {
                ...prev,
                held: prev.held ?? snapshot,
                hasUpdates: true,
                loadingMore: false,
              },
        );
      }
    },
    [clearForAccessLoss, updateStore],
  );

  // Move focus to heading/search after Refresh clears the updates notice.
  useEffect(() => {
    if (
      focusTopAfterRefreshRef.current &&
      !currentStore.hasUpdates &&
      !state?.stalled
    ) {
      focusTopAfterRefreshRef.current = false;
      focusTopRef?.current?.focus({ preventScroll: true });
    }
  }, [currentStore.hasUpdates, focusTopRef, state?.stalled]);

  const backToTop = useCallback(() => {
    scrollToTop(scrollElementRef.current, false);
    focusTopRef?.current?.focus({ preventScroll: true });
  }, [focusTopRef]);

  return {
    items: state?.items ?? [],
    loadedPages: state?.loadedPages ?? 0,
    hasMore: state?.hasMore ?? false,
    total: state?.total ?? null,
    totalIsCapped: state?.totalIsCapped ?? false,
    stalled: state?.stalled ?? false,
    hasUpdates: activeAccessLost ? false : currentStore.hasUpdates,
    loadingMore: activeAccessLost ? false : currentStore.loadingMore,
    error: activeAccessLost ? null : currentStore.error,
    accessLost: activeAccessLost,
    showBackToTop: activeAccessLost ? false : showBackToTop,
    loadMore,
    retry: loadMore,
    refresh,
    notifyUpdate,
    beginOwnChange,
    patchItem,
    removeItem,
    backToTop,
    sentinelRef,
    loadMoreButtonRef,
    endContainerRef,
    statusRef,
    endRef,
    retryTargetRef,
  };
}

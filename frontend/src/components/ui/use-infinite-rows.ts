"use client";

import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type RefObject,
} from "react";
import {
  defaultRangeExtractor,
  observeWindowOffset,
  observeWindowRect,
  useVirtualizer,
  windowScroll,
  type Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/react-virtual";

import { VIRTUALIZE_THRESHOLD } from "@/lib/infinite-list-state";

let printEventActive = false;
function subscribePrinting(notify: () => void): () => void {
  const media = window.matchMedia("print");
  const onBefore = () => {
    printEventActive = true;
    notify();
  };
  const onAfter = () => {
    printEventActive = false;
    notify();
  };
  const onChange = () => notify();
  window.addEventListener("beforeprint", onBefore);
  window.addEventListener("afterprint", onAfter);
  media.addEventListener("change", onChange);
  return () => {
    window.removeEventListener("beforeprint", onBefore);
    window.removeEventListener("afterprint", onAfter);
    media.removeEventListener("change", onChange);
  };
}

/** True while printing so all loaded rows render in the document. */
export function usePrinting(): boolean {
  return useSyncExternalStore(
    subscribePrinting,
    () => printEventActive || window.matchMedia("print").matches,
    () => false,
  );
}

/** Room for the sticky app header when a row is scrolled to on a whole page. */
const PAGE_HEADER_PX = 64;

type RowOptions = VirtualizerOptions<HTMLElement, Element>;

/** The document scrolls on `window`; its root element never gets the event. */
const windowOptions = {
  getScrollElement: () =>
    typeof window === "undefined" ? null : (window as unknown as HTMLElement),
  observeElementRect:
    observeWindowRect as unknown as RowOptions["observeElementRect"],
  observeElementOffset:
    observeWindowOffset as unknown as RowOptions["observeElementOffset"],
  scrollToFn: windowScroll as unknown as RowOptions["scrollToFn"],
  initialOffset: () => (typeof window === "undefined" ? 0 : window.scrollY),
  scrollPaddingStart: PAGE_HEADER_PX,
};

/**
 * Measure the vertical offset from the top of the scrolled content to
 * `elementRef`. `scrollElement` null means that the page itself scrolls.
 */
export function useMeasuredMargin(
  elementRef: RefObject<HTMLElement | null>,
  scrollElement: HTMLElement | null,
  rowCount: number,
): number {
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const el = elementRef.current;
    if (!el || (scrollElement && !scrollElement.contains(el))) {
      setMargin(0);
      return;
    }
    const measure = () => {
      const elTop = el.getBoundingClientRect().top;
      const next = Math.max(
        0,
        Math.round(
          scrollElement
            ? elTop -
                scrollElement.getBoundingClientRect().top +
                scrollElement.scrollTop
            : elTop + window.scrollY,
        ),
      );
      setMargin((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scrollElement ?? document.body);
    if (scrollElement?.firstElementChild) {
      observer.observe(scrollElement.firstElementChild);
    }
    if (el.previousElementSibling) {
      observer.observe(el.previousElementSibling);
    }
    return () => observer.disconnect();
  }, [elementRef, scrollElement, rowCount]);
  return margin;
}

export type UseInfiniteRowsOptions<Item> = {
  items: readonly Item[];
  getId: (item: Item) => string;
  /** The panel that scrolls, or null when the page itself scrolls. */
  scrollElement: HTMLElement | null;
  /** Container holding the rendered row elements (`tbody` or `ul`). */
  containerRef: RefObject<HTMLElement | null>;
  /** CSS selector matching one rendered row inside `containerRef`. */
  rowSelector: string;
  /** Initial row height estimate before a real row is measured. */
  initialEstimate: number;
  /** Additional row IDs kept mounted while virtualized (selected, pending focus). */
  retainedIds: readonly (string | null | undefined)[];
  /** Optional ref populated with `scrollToIndex(index)`. */
  scrollToIndexRef?: RefObject<((index: number) => void) | null>;
  /** Called when the rendered row IDs change; skipped while printing. */
  onRenderedIdsChange?: (ids: string[]) => void;
};

/**
 * Shared row-window hook for virtualized infinite tables and lists: keeps one
 * container mounted across the 100-row threshold, renders all rows while
 * printing, measures row height and `scrollMargin`, retains focused and
 * selected rows, computes spacer sizes, and skips rendered-ID updates in print.
 */
export function useInfiniteRows<Item>({
  items,
  getId,
  scrollElement,
  containerRef,
  rowSelector,
  initialEstimate,
  retainedIds,
  scrollToIndexRef,
  onRenderedIdsChange,
}: UseInfiniteRowsOptions<Item>) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const printing = usePrinting();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [estimatedHeight, setEstimatedHeight] = useState(initialEstimate);
  const margin = useMeasuredMargin(containerRef, scrollElement, items.length);
  const virtualized = items.length > VIRTUALIZE_THRESHOLD && !printing;
  const keepIds = [focusedId, ...retainedIds].filter((id): id is string =>
    Boolean(id),
  );

  // The list can move between the page and a panel (1280px). The virtualizer
  // writes its last offset to the new scroller, so give it the offset that the
  // new scroller has. This effect must stay before `useVirtualizer`.
  const virtualRef = useRef<Virtualizer<HTMLElement, Element> | null>(null);
  useLayoutEffect(() => {
    const instance = virtualRef.current;
    if (!instance?.scrollElement) return;
    instance.scrollOffset = scrollElement?.scrollTop ?? window.scrollY;
  }, [scrollElement]);

  // eslint-disable-next-line react-hooks/incompatible-library -- This hook opts out above; callers opt out with "use no memo" as well.
  const virtual = useVirtualizer({
    ...(scrollElement
      ? { getScrollElement: () => scrollElement }
      : windowOptions),
    count: items.length,
    estimateSize: () => estimatedHeight,
    getItemKey: (index) => getId(items[index]!),
    scrollMargin: margin,
    initialRect: { width: 0, height: 600 },
    overscan: 8,
    rangeExtractor: (range) => {
      if (!virtualized) {
        return Array.from({ length: items.length }, (_, index) => index);
      }
      const indices = defaultRangeExtractor(range);
      if (keepIds.length === 0) return indices;
      const extra = keepIds.flatMap((id) => {
        const index = items.findIndex((item) => getId(item) === id);
        return index < 0 ? [] : [index];
      });
      if (extra.length === 0) return indices;
      return [...new Set([...indices, ...extra])].sort((a, b) => a - b);
    },
  });

  // Track the real row height (e.g. 40px at 1440, 45px at 1024). Take the mean
  // of the drawn rows, once for each load or scroller: a new estimate can draw
  // other rows, so an effect that follows the estimate can run without end.
  useLayoutEffect(() => {
    const rows = [
      ...(containerRef.current?.querySelectorAll<HTMLElement>(rowSelector) ??
        []),
    ];
    if (rows.length === 0) return;
    const total = rows.reduce(
      (sum, row) => sum + row.getBoundingClientRect().height,
      0,
    );
    const measured = Math.round(total / rows.length);
    if (measured > 0) setEstimatedHeight(measured);
  }, [containerRef, items.length, rowSelector, scrollElement]);

  useLayoutEffect(() => {
    virtualRef.current = virtual;
  }, [virtual]);

  useLayoutEffect(() => {
    if (!scrollToIndexRef) return;
    scrollToIndexRef.current = (index) =>
      virtual.scrollToIndex(index, { align: "start" });
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [scrollToIndexRef, virtual]);

  const virtualItems = virtual.getVirtualItems();
  const totalSize = virtual.getTotalSize();
  const lastEnd = virtualItems.at(-1)?.end ?? margin;
  const trailing = virtualized ? Math.max(0, totalSize + margin - lastEnd) : 0;

  const renderedSignature = virtualItems
    .map((item) => {
      const entry = items[item.index];
      return entry ? getId(entry) : "";
    })
    .filter(Boolean)
    .join(",");

  useEffect(() => {
    if (printing || !onRenderedIdsChange) return;
    onRenderedIdsChange(renderedSignature ? renderedSignature.split(",") : []);
  }, [onRenderedIdsChange, printing, renderedSignature]);

  const gapBefore = (position: number): number => {
    if (!virtualized) return 0;
    const item = virtualItems[position];
    if (!item) return 0;
    const prevEnd = position === 0 ? margin : virtualItems[position - 1]!.end;
    return Math.max(0, item.start - prevEnd);
  };

  const focusProps = {
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      const indexText = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-index]",
      )?.dataset.index;
      if (indexText === undefined) return;
      const entry = items[Number(indexText)];
      if (entry) setFocusedId(getId(entry));
    },
    onBlurCapture: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setFocusedId(null);
    },
  };

  return {
    virtualItems,
    virtualized,
    totalSize,
    margin,
    trailing,
    gapBefore,
    measureElement: virtual.measureElement,
    focusProps,
  };
}

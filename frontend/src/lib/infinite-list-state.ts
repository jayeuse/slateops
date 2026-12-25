/** Shared batch sizes and thresholds for infinite scroll (N19). */
export const FULL_PAGE_SIZE = 50;
export const PANEL_PAGE_SIZE = 20;
export const SEARCH_PAGE_SIZE = 25;
export const DEFAULT_OVERLAP = 5;
export const VIRTUALIZE_THRESHOLD = 100;
export const BACK_TO_TOP_THRESHOLD_PX = 400;
export const SILENT_REFRESH_SCROLL_TOP_PX = 48;

export type InfinitePage<Item> = {
  items: readonly Item[];
  hasMore: boolean;
  nextOffset: number;
  cursor?: string | null;
  total?: number;
  totalIsCapped?: boolean;
};

export type InfiniteListState<Item> = {
  items: Item[];
  /** Stamp tying pages 2..N to one successful page-1 read (`readStamp`). */
  readAt: number;
  loadedPages: number;
  hasMore: boolean;
  nextOffset: number;
  nextCursor: string | null;
  total: number | null;
  totalIsCapped: boolean;
  /** True when a continuation page returned zero new IDs while `hasMore` is true. */
  stalled: boolean;
};

function dedupeItems<Item>(
  items: readonly Item[],
  getId: (item: Item) => string,
): Item[] {
  const seen = new Set<string>();
  const unique: Item[] = [];
  for (const item of items) {
    const id = getId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(item);
  }
  return unique;
}

/** Offset for the next server read after stepping back by `overlap`. */
export function nextReadOffset(nextOffset: number, overlap = 0): number {
  return Math.max(0, nextOffset - Math.max(0, overlap));
}

export function createInfiniteListState<Item>(
  page: InfinitePage<Item>,
  getId: (item: Item) => string,
  readAt = 1,
): InfiniteListState<Item> {
  return {
    items: dedupeItems(page.items, getId),
    readAt: readAt > 0 ? readAt : 1,
    loadedPages: 1,
    hasMore: page.hasMore,
    nextOffset: Math.max(0, page.nextOffset),
    nextCursor: page.cursor ?? null,
    total: page.total ?? null,
    totalIsCapped: page.totalIsCapped ?? false,
    stalled: false,
  };
}

/**
 * Append a continuation page, deduplicating by ID. With `overlap > 0`, any
 * item in the trailing overlap window that disappeared from `incoming` after
 * the first matching overlap row is dropped so concurrent deletes inside the
 * window do not leave ghosts or skips.
 */
export function mergePage<Item>(
  current: InfiniteListState<Item>,
  incoming: InfinitePage<Item>,
  getId: (item: Item) => string,
  options: { overlap?: number } = {},
): InfiniteListState<Item> {
  const incomingUnique = dedupeItems(incoming.items, getId);
  const incomingById = new Map(
    incomingUnique.map((item) => [getId(item), item]),
  );
  const existingIds = new Set(current.items.map(getId));
  const newItems = incomingUnique.filter(
    (item) => !existingIds.has(getId(item)),
  );
  // Replace every loaded row that also appears in `incoming` so newer fields
  // win while order stays intact and duplicates cannot appear.
  const replaceExisting = (items: readonly Item[]): Item[] =>
    items.map((item) => incomingById.get(getId(item)) ?? item);

  if (newItems.length === 0 && incoming.hasMore) {
    return { ...current, stalled: true };
  }

  const overlap = Math.max(0, options.overlap ?? 0);
  let nextItems: Item[];
  if (overlap === 0 || incomingUnique.length === 0) {
    nextItems = [...replaceExisting(current.items), ...newItems];
  } else {
    const incomingIds = new Set(incomingUnique.map(getId));
    const windowStart = Math.max(0, current.items.length - overlap);
    let firstMatchInTail = -1;
    for (let index = windowStart; index < current.items.length; index += 1) {
      if (incomingIds.has(getId(current.items[index]!))) {
        firstMatchInTail = index;
        break;
      }
    }
    if (firstMatchInTail === -1) {
      nextItems = [...replaceExisting(current.items), ...newItems];
    } else {
      const prefix = replaceExisting(current.items.slice(0, firstMatchInTail));
      const prefixIds = new Set(prefix.map(getId));
      // Prefer incoming objects: they are newer and may carry fewer fields.
      const tail = incomingUnique.filter((item) => !prefixIds.has(getId(item)));
      nextItems = [...prefix, ...tail];
    }
  }

  return {
    items: nextItems,
    readAt: current.readAt,
    loadedPages:
      incomingUnique.length > 0 && nextItems.length > 0
        ? current.loadedPages + 1
        : current.loadedPages,
    hasMore: incoming.hasMore,
    nextOffset: Math.max(0, incoming.nextOffset),
    nextCursor: incoming.cursor ?? null,
    total: incoming.total !== undefined ? incoming.total : current.total,
    totalIsCapped:
      incoming.totalIsCapped !== undefined
        ? incoming.totalIsCapped
        : current.totalIsCapped,
    stalled: false,
  };
}

/** Remove one item locally and adjust offset (and exact total). */
export function removeInfiniteItem<Item>(
  state: InfiniteListState<Item>,
  id: string,
  getId: (item: Item) => string,
): InfiniteListState<Item> {
  const index = state.items.findIndex((item) => getId(item) === id);
  if (index < 0) return state;
  const items = state.items.slice();
  items.splice(index, 1);
  return {
    ...state,
    items,
    nextOffset: Math.max(0, state.nextOffset - 1),
    total:
      state.total !== null && !state.totalIsCapped
        ? Math.max(0, state.total - 1)
        : state.total,
  };
}

/** Patch one loaded item in place without changing order or untouched refs. */
export function patchInfiniteItem<Item>(
  state: InfiniteListState<Item>,
  id: string,
  update: (item: Item) => Item,
  getId: (item: Item) => string,
): InfiniteListState<Item> {
  const index = state.items.findIndex((item) => getId(item) === id);
  if (index < 0) return state;
  const next = update(state.items[index]!);
  if (next === state.items[index]) return state;
  const items = state.items.slice();
  items[index] = next;
  return { ...state, items };
}

/** Silent refresh only at the top of page 1; otherwise freeze rows. */
export function shouldSilentRefresh(
  scrollTop: number,
  loadedPages: number,
): boolean {
  return scrollTop <= SILENT_REFRESH_SCROLL_TOP_PX && loadedPages <= 1;
}

/** Status codes that must immediately clear every loaded row. */
export function isAccessLossStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}

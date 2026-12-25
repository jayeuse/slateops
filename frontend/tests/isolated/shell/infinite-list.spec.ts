import { expect, test } from "@playwright/test";

import {
  BACK_TO_TOP_THRESHOLD_PX,
  createInfiniteListState,
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  isAccessLossStatus,
  mergePage,
  nextReadOffset,
  PANEL_PAGE_SIZE,
  patchInfiniteItem,
  removeInfiniteItem,
  SEARCH_PAGE_SIZE,
  shouldSilentRefresh,
  VIRTUALIZE_THRESHOLD,
} from "../../../src/lib/infinite-list-state";

type Row = { id: string; label: string };
const rowId = (row: Row) => row.id;
const makeRows = (start: number, count: number): Row[] =>
  Array.from({ length: count }, (_, index) => {
    const number = start + index;
    return { id: `row-${number}`, label: `Row ${number}` };
  });

test("shared batch and threshold constants match the spec", () => {
  expect({
    FULL_PAGE_SIZE,
    PANEL_PAGE_SIZE,
    SEARCH_PAGE_SIZE,
    DEFAULT_OVERLAP,
    VIRTUALIZE_THRESHOLD,
    BACK_TO_TOP_THRESHOLD_PX,
  }).toEqual({
    FULL_PAGE_SIZE: 50,
    PANEL_PAGE_SIZE: 20,
    SEARCH_PAGE_SIZE: 25,
    DEFAULT_OVERLAP: 5,
    VIRTUALIZE_THRESHOLD: 100,
    BACK_TO_TOP_THRESHOLD_PX: 400,
  });
});

test("mergePage with overlap absorbs a deleted row inside the overlap window with zero skips", () => {
  const original = makeRows(1, 55);
  const page1 = createInfiniteListState(
    {
      items: original.slice(0, 50),
      hasMore: true,
      nextOffset: 50,
      total: 55,
      totalIsCapped: false,
    },
    rowId,
    100,
  );
  // Row #49 is deleted on the server before page 2 loads from offset 45.
  const serverAfterDelete = original.filter((row) => row.id !== "row-49");
  const requestOffset = nextReadOffset(page1.nextOffset, 5);
  expect(requestOffset).toBe(45);
  const slice = serverAfterDelete.slice(requestOffset, requestOffset + 50);

  const merged = mergePage(
    page1,
    {
      items: slice,
      hasMore: false,
      nextOffset: requestOffset + slice.length,
      total: serverAfterDelete.length,
      totalIsCapped: false,
    },
    rowId,
    { overlap: 5 },
  );

  expect(merged.items).toHaveLength(54);
  expect(new Set(merged.items.map(rowId)).size).toBe(54);
  expect(merged.items.map(rowId)).toEqual(serverAfterDelete.map(rowId));
  expect(merged.hasMore).toBe(false);
  expect(merged.loadedPages).toBe(2);
  expect(merged.total).toBe(54);
  expect(merged.stalled).toBe(false);
});

const overlapCases: readonly {
  name: string;
  deleted: readonly string[];
  expectedIds: readonly string[];
  hasMore: boolean;
  stalled: boolean;
}[] = [
  {
    name: "no deletes keeps 55 unique rows",
    deleted: [],
    expectedIds: makeRows(1, 55).map(rowId),
    hasMore: false,
    stalled: false,
  },
  {
    name: "delete at end of page 1 removes row 50 with zero skips",
    deleted: ["row-50"],
    expectedIds: makeRows(1, 55)
      .filter((row) => row.id !== "row-50")
      .map(rowId),
    hasMore: false,
    stalled: false,
  },
  {
    name: "delete before overlap preserves boundary row 46 and appends row 51 without skips",
    deleted: ["row-5"],
    expectedIds: makeRows(1, 55)
      .filter((row) => row.id !== "row-5")
      .map(rowId),
    hasMore: false,
    stalled: false,
  },
  {
    name: "three deletes inside overlap absorb all three with zero skips",
    deleted: ["row-47", "row-49", "row-50"],
    expectedIds: makeRows(1, 55)
      .filter((row) => !["row-47", "row-49", "row-50"].includes(row.id))
      .map(rowId),
    hasMore: false,
    stalled: false,
  },
];

for (const row of overlapCases) {
  test(`mergePage overlap case: ${row.name}`, () => {
    const original = makeRows(1, 55);
    const page1 = createInfiniteListState(
      {
        items: original.slice(0, 50),
        hasMore: true,
        nextOffset: 50,
        total: 55,
      },
      rowId,
      10,
    );
    const after = original.filter((item) => !row.deleted.includes(item.id));
    const offset = nextReadOffset(page1.nextOffset, 5);
    const slice = after.slice(offset, offset + 50);
    const merged = mergePage(
      page1,
      {
        items: slice,
        hasMore: row.hasMore,
        nextOffset: offset + slice.length,
        total: after.length,
      },
      rowId,
      { overlap: 5 },
    );
    expect(new Set(merged.items.map(rowId)).size).toBe(merged.items.length);
    // Row 5 was outside the overlap window so it remains until refresh.
    const expected = row.deleted.includes("row-5")
      ? makeRows(1, 55).map(rowId)
      : row.expectedIds;
    expect(merged.items.map(rowId)).toEqual(expected);
    expect(merged.stalled).toBe(row.stalled);
  });
}

test("mergePage prefers incoming objects for overlapping rows and handles a row moved into overlap", () => {
  const original = makeRows(1, 55);
  const page1 = createInfiniteListState(
    {
      items: original.slice(0, 50),
      hasMore: true,
      nextOffset: 50,
      total: 55,
    },
    rowId,
    10,
  );
  // Row 10 shifted into the overlap window while keeping its identity; rows
  // 46..50 arrived with newer labels.
  const incoming = [
    { id: "row-46", label: "Fresh 46" },
    { id: "row-10", label: "Moved 10" },
    { id: "row-47", label: "Fresh 47" },
    { id: "row-48", label: "Fresh 48" },
    { id: "row-49", label: "Fresh 49" },
    { id: "row-50", label: "Fresh 50" },
    ...makeRows(51, 5),
  ];
  const merged = mergePage(
    page1,
    { items: incoming, hasMore: false, nextOffset: 55, total: 55 },
    rowId,
    { overlap: 5 },
  );
  expect(merged.items).toHaveLength(55);
  expect(new Set(merged.items.map(rowId)).size).toBe(55);
  expect(merged.items[9]).toEqual({ id: "row-10", label: "Moved 10" });
  expect(merged.items[45]).toEqual({ id: "row-46", label: "Fresh 46" });
});

test("mergePage with overlap 0 replaces existing rows in place with no duplicates", () => {
  const page1 = createInfiniteListState(
    {
      items: makeRows(1, 5),
      hasMore: true,
      nextOffset: 5,
      total: 8,
    },
    rowId,
    10,
  );
  const merged = mergePage(
    page1,
    {
      items: [
        { id: "row-2", label: "Fresh 2" },
        { id: "row-6", label: "Row 6" },
        { id: "row-7", label: "Row 7" },
      ],
      hasMore: false,
      nextOffset: 8,
      total: 8,
    },
    rowId,
    { overlap: 0 },
  );
  expect(merged.items.map(rowId)).toEqual([
    "row-1",
    "row-2",
    "row-3",
    "row-4",
    "row-5",
    "row-6",
    "row-7",
  ]);
  expect(merged.items[1]).toEqual({ id: "row-2", label: "Fresh 2" });
  expect(merged.items[0]).toBe(page1.items[0]);
});

test("createInfiniteListState defaults readAt to a positive stamp", () => {
  const state = createInfiniteListState(
    { items: makeRows(1, 1), hasMore: false, nextOffset: 1, total: 1 },
    rowId,
  );
  expect(state.readAt).toBeGreaterThan(0);
});

test("mergePage stops with stalled when zero new IDs arrive and hasMore stays true", () => {
  const page1 = createInfiniteListState(
    {
      items: makeRows(1, 50),
      hasMore: true,
      nextOffset: 50,
      total: 60,
    },
    rowId,
    10,
  );
  const merged = mergePage(
    page1,
    {
      items: makeRows(46, 5),
      hasMore: true,
      nextOffset: 50,
      total: 60,
    },
    rowId,
    { overlap: 5 },
  );
  expect(merged.stalled).toBe(true);
  expect(merged.items).toHaveLength(50);
  expect(merged.loadedPages).toBe(1);
});

test("mergePage trims deleted overlap items when the end arrives with zero new IDs", () => {
  const original = makeRows(1, 50);
  const page1 = createInfiniteListState(
    {
      items: original,
      hasMore: true,
      nextOffset: 50,
      total: 50,
    },
    rowId,
    10,
  );
  const after = original.filter((item) => item.id !== "row-49");
  const merged = mergePage(
    page1,
    {
      items: after.slice(45),
      hasMore: false,
      nextOffset: 49,
      total: 49,
    },
    rowId,
    { overlap: 5 },
  );
  expect(merged.stalled).toBe(false);
  expect(merged.hasMore).toBe(false);
  expect(merged.items).toHaveLength(49);
  expect(merged.items.map(rowId)).not.toContain("row-49");
});

test("mergePage with cursor mode deduplicates without dropping existing rows", () => {
  const page1 = createInfiniteListState(
    {
      items: makeRows(1, 20),
      hasMore: true,
      nextOffset: 20,
      cursor: "cur-20",
      total: 25,
    },
    rowId,
    10,
  );
  const merged = mergePage(
    page1,
    {
      items: makeRows(19, 7),
      hasMore: false,
      nextOffset: 25,
      cursor: null,
      total: 25,
    },
    rowId,
    { overlap: 0 },
  );
  expect(merged.items.map(rowId)).toEqual(makeRows(1, 25).map(rowId));
  expect(merged.nextCursor).toBeNull();
  expect(merged.hasMore).toBe(false);
});

test("nextReadOffset clamps at zero", () => {
  expect(nextReadOffset(50, 5)).toBe(45);
  expect(nextReadOffset(3, 5)).toBe(0);
  expect(nextReadOffset(0, 5)).toBe(0);
  expect(nextReadOffset(50, 0)).toBe(50);
});

test("removeInfiniteItem and patchInfiniteItem update loaded rows cleanly", () => {
  const state = createInfiniteListState(
    {
      items: makeRows(1, 3),
      hasMore: true,
      nextOffset: 3,
      total: 10,
      totalIsCapped: false,
    },
    rowId,
    10,
  );
  const removed = removeInfiniteItem(state, "row-2", rowId);
  expect(removed.items.map(rowId)).toEqual(["row-1", "row-3"]);
  expect(removed.nextOffset).toBe(2);
  expect(removed.total).toBe(9);

  const capped = removeInfiniteItem(
    { ...state, total: 10_000, totalIsCapped: true },
    "row-2",
    rowId,
  );
  expect(capped.total).toBe(10_000);
  expect(capped.nextOffset).toBe(2);

  const patched = patchInfiniteItem(
    removed,
    "row-3",
    (item) => ({ ...item, label: "Updated 3" }),
    rowId,
  );
  expect(patched.items[0]).toBe(removed.items[0]);
  expect(patched.items[1]).toEqual({ id: "row-3", label: "Updated 3" });
});

test("shouldSilentRefresh and isAccessLossStatus follow spec thresholds", () => {
  expect(shouldSilentRefresh(0, 1)).toBe(true);
  expect(shouldSilentRefresh(48, 1)).toBe(true);
  expect(shouldSilentRefresh(49, 1)).toBe(false);
  expect(shouldSilentRefresh(0, 2)).toBe(false);

  expect(isAccessLossStatus(401)).toBe(true);
  expect(isAccessLossStatus(403)).toBe(true);
  expect(isAccessLossStatus(404)).toBe(true);
  expect(isAccessLossStatus(500)).toBe(false);
  expect(isAccessLossStatus(503)).toBe(false);
  expect(isAccessLossStatus(400)).toBe(false);
});

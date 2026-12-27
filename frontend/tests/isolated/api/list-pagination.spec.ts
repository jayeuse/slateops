import { expect, test } from "@playwright/test";

import {
  collectAllPages,
  hasMoreAgreesWithTotal,
  listCountText,
  listTotalText,
  pageAnswers,
  pageEndsWithinTotal,
  pageHoldsRows,
  type PageCounts,
} from "../../../src/lib/list-pagination";

// A list that the shared count helper serves counts at most 10,000 rows. Above
// that the server sends `total` 10,000 with `total_is_capped` true: the total
// is a lower bound, so only `has_more` says whether more rows exist. Every
// adapter consistency check reads the page through these two rules.

const cases: {
  name: string;
  page: PageCounts;
  ends: boolean;
  more: boolean;
}[] = [
  {
    name: "exact total, a middle page",
    page: {
      offset: 0,
      count: 10,
      total: 25,
      hasMore: true,
      totalIsCapped: false,
    },
    ends: true,
    more: true,
  },
  {
    name: "exact total, the last page",
    page: {
      offset: 20,
      count: 5,
      total: 25,
      hasMore: false,
      totalIsCapped: false,
    },
    ends: true,
    more: true,
  },
  {
    name: "exact total, has_more on the last page",
    page: {
      offset: 20,
      count: 5,
      total: 25,
      hasMore: true,
      totalIsCapped: false,
    },
    ends: true,
    more: false,
  },
  {
    name: "exact total, a page that ends past the total",
    page: {
      offset: 20,
      count: 10,
      total: 25,
      hasMore: false,
      totalIsCapped: false,
    },
    ends: false,
    more: true,
  },
  {
    name: "capped total, the page at offset 9,990",
    page: {
      offset: 9990,
      count: 10,
      total: 10_000,
      hasMore: true,
      totalIsCapped: true,
    },
    ends: true,
    more: true,
  },
  {
    name: "capped total, a page past row 10,000",
    page: {
      offset: 10_000,
      count: 10,
      total: 10_000,
      hasMore: true,
      totalIsCapped: true,
    },
    ends: true,
    more: true,
  },
  {
    name: "capped total, the last page past row 10,000",
    page: {
      offset: 10_010,
      count: 3,
      total: 10_000,
      hasMore: false,
      totalIsCapped: true,
    },
    ends: true,
    more: true,
  },
  {
    name: "capped total, no more rows before row 10,000",
    page: {
      offset: 0,
      count: 10,
      total: 10_000,
      hasMore: false,
      totalIsCapped: true,
    },
    ends: true,
    more: false,
  },
];

for (const { name, page, ends, more } of cases) {
  test(`list page counts: ${name}`, () => {
    expect([pageEndsWithinTotal(page), hasMoreAgreesWithTotal(page)]).toEqual([
      ends,
      more,
    ]);
  });
}

test("a list total is grouped in English and capped totals end with a plus", () => {
  expect([
    listTotalText(7, false),
    listTotalText(1234, false),
    listTotalText(10_000, false),
    listTotalText(10_000, true),
  ]).toEqual(["7", "1,234", "10,000", "10,000+"]);
});

test("a counted noun stays singular only for an exact 1", () => {
  expect([
    listCountText(1, false, "notification", "notifications"),
    listCountText(6_638, false, "notification", "notifications"),
    listCountText(10_000, true, "notification", "notifications"),
  ]).toEqual([
    "1 notification",
    "6,638 notifications",
    "10,000+ notifications",
  ]);
});

// Every place that reads a whole list goes through one loop. A read that
// loses its limit loops for ever on a wrong server; one that stops in silence
// where it must fail shows a short list as if it were complete.
test.describe("collectAllPages", () => {
  /** Answers each offset from `pages`, and records the offsets it was asked. */
  function server(pages: { items: number[]; more: boolean }[]) {
    const offsets: number[] = [];
    return {
      offsets,
      read: async (offset: number) => {
        const page = pages[Math.min(offsets.length, pages.length - 1)];
        offsets.push(offset);
        return { items: page.items, pagination: { hasMore: page.more } };
      },
    };
  }
  const tooMany = () => new Error("too many pages");
  const reads: {
    name: string;
    pages: { items: number[]; more: boolean }[];
    pageSize?: number;
    offsets: number[];
    items: number[];
    overflows?: boolean;
  }[] = [
    {
      name: "one page",
      pages: [{ items: [1, 2], more: false }],
      offsets: [0],
      items: [1, 2],
    },
    {
      name: "no rows",
      pages: [{ items: [], more: false }],
      offsets: [0],
      items: [],
    },
    {
      name: "many pages, by the rows read",
      pages: [
        { items: [1, 2], more: true },
        { items: [3], more: true },
        { items: [4], more: false },
      ],
      offsets: [0, 2, 3],
      items: [1, 2, 3, 4],
    },
    {
      name: "many pages, by whole pages",
      pages: [
        { items: [1, 2], more: true },
        { items: [3], more: true },
        { items: [4], more: false },
      ],
      pageSize: 2,
      offsets: [0, 2, 4],
      items: [1, 2, 3, 4],
    },
    {
      name: "an empty page that promises more",
      pages: [
        { items: [1], more: true },
        { items: [], more: true },
      ],
      offsets: [0, 1],
      items: [1],
      overflows: true,
    },
    {
      name: "more pages than the limit",
      pages: [{ items: [7], more: true }],
      offsets: [0, 1, 2],
      items: [7, 7, 7],
      overflows: true,
    },
  ];
  for (const { name, pages, pageSize, offsets, items, overflows } of reads)
    test(name, async () => {
      const silent = server(pages);
      expect(
        await collectAllPages(silent.read, {
          maxPages: 3,
          onOverflow: "stop",
          pageSize,
        }),
      ).toEqual(items);
      expect(silent.offsets).toEqual(offsets);

      const strict = server(pages);
      const read = collectAllPages(strict.read, {
        maxPages: 3,
        onOverflow: tooMany,
        pageSize,
      });
      if (overflows) await expect(read).rejects.toThrow("too many pages");
      else expect(await read).toEqual(items);
      expect(strict.offsets).toEqual(offsets);
    });

  test("reads the server's own field name", async () => {
    const offsets: number[] = [];
    const items = await collectAllPages(
      async (offset) => {
        offsets.push(offset);
        return { items: [offset], pagination: { has_more: offset < 1 } };
      },
      { maxPages: 3, onOverflow: tooMany },
    );
    expect(items).toEqual([0, 1]);
    expect(offsets).toEqual([0, 1]);
  });

  test("a cancelled read ends the loop", async () => {
    const controller = new AbortController();
    const offsets: number[] = [];
    const read = collectAllPages(
      async (offset) => {
        offsets.push(offset);
        controller.signal.throwIfAborted();
        controller.abort(new Error("cancelled"));
        return { items: [1], pagination: { hasMore: true } };
      },
      { maxPages: 3, onOverflow: "stop" },
    );
    await expect(read).rejects.toThrow("cancelled");
    expect(offsets).toEqual([0, 1]);
  });
});

// A page that does not match its request, or that miscounts its own rows, is
// refused: the list would skip rows or end early.
const page = {
  limit: 10,
  offset: 20,
  count: 5,
  total: 25,
  hasMore: false,
  totalIsCapped: false,
};

test("pageAnswers compares the limit and the offset with the request", () => {
  expect(pageAnswers(page, { limit: 10, offset: 20 })).toBe(true);
  expect(pageAnswers(page, { limit: 25, offset: 20 })).toBe(false);
  expect(pageAnswers(page, { limit: 10, offset: 0 })).toBe(false);
});

test("pageHoldsRows compares the count with the rows, the limit and the total", () => {
  expect(pageHoldsRows(page, 5)).toBe(true);
  expect(pageHoldsRows(page, 4)).toBe(false);
  expect(pageHoldsRows({ ...page, limit: 4 }, 5)).toBe(false);
  expect(pageHoldsRows({ ...page, total: 24 }, 5)).toBe(false);
  // A capped total is a lower bound, and an empty page may start after the end.
  expect(pageHoldsRows({ ...page, total: 24, totalIsCapped: true }, 5)).toBe(
    true,
  );
  expect(pageHoldsRows({ ...page, count: 0, total: 3 }, 0)).toBe(true);
});

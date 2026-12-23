import { expect, test } from "@playwright/test";

import { queryString } from "../../../src/lib/query-string";

test("queryString keeps order, encodes, skips undefined, and repeats arrays", () => {
  expect(
    queryString({
      search: "a b&c",
      limit: 25,
      missing: undefined,
      active: true,
      tag: ["red", "blue"],
    }),
  ).toBe("search=a+b%26c&limit=25&active=true&tag=red&tag=blue");
});

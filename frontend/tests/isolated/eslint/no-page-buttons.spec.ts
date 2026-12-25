import { expect, test } from "@playwright/test";
import { RuleTester } from "eslint";
import noPageButtons from "../../../eslint-rules/no-page-buttons.mjs";

// Page buttons are retired: a list loads more rows as the reader scrolls.
RuleTester.describe = (name: string, body: () => void) =>
  test.describe(name, body);
RuleTester.it = (name: string, body: () => void) =>
  test(name, () => {
    expect(body).not.toThrow();
  });

const errors = [{ messageId: "pageButtons" }];

new RuleTester({
  languageOptions: {
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("no-page-buttons", noPageButtons, {
  valid: [
    'import { InfiniteListFooter } from "@/components/ui/infinite-list";',
    'import { listCountText } from "@/lib/list-pagination";',
    'import { wirePaginationShape } from "@/lib/list-pagination-schema";',
    "export const A = () => <p>12 rows</p>;",
    'export const next = "Next record";',
  ],
  invalid: [
    {
      code: 'import { TablePagination } from "@/components/ui/table-pagination";',
      errors,
    },
    {
      code: 'import { PaginationControls } from "../ui/pagination-controls";',
      errors,
    },
    {
      code: 'import { Pagination } from "@/components/ui/pagination";',
      errors,
    },
    { code: 'import { Pagination } from "./pagination";', errors },
    {
      code: 'export { Pagination } from "@/components/ui/pagination";',
      errors,
    },
    {
      code: 'const pager = import("@/components/ui/table-pagination");',
      errors,
    },
    { code: "export const A = () => <label>Rows per page</label>;", errors },
    {
      code: 'export const B = () => <select aria-label="Rows per page" />;',
      errors,
    },
    { code: "export const C = (n) => `Rows per page: ${n}`;", errors },
  ],
});

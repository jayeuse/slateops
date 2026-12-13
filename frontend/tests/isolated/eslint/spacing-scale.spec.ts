import { expect, test } from "@playwright/test";
import { RuleTester } from "eslint";
import spacingScale from "../../../eslint-rules/spacing-scale.mjs";

// Spacing sits on a 4pt grid. The rule refuses Tailwind's half steps on
// padding, margin, gap and space-*, and honors a per-file allowlist.
RuleTester.describe = (name: string, body: () => void) =>
  test.describe(name, body);
RuleTester.it = (name: string, body: () => void) =>
  test(name, () => {
    expect(body).not.toThrow();
  });

const allow = [{ file: "components/ui/badge.", classes: ["py-0.5"] }];

new RuleTester({
  languageOptions: {
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("spacing-scale", spacingScale, {
  valid: [
    // Whole steps, sizes and non-spacing half steps are on the grid.
    'export const A = () => <div className="p-2 px-3 gap-4 mt-1 space-y-2 size-3.5 h-0.5 top-1.5" />;',
    // Variants and arbitrary classes that are not half steps.
    'export const B = () => <div className={cn("hover:px-4 md:gap-2 [&_svg]:mr-1 px-[12px]")} />;',
    // Arbitrary values on the grid, and the 1px/2px micro exception.
    'export const A2 = () => <div className="p-[12px] h-[44px] gap-[2px] mt-[1px] w-[26px] top-[3px]" />;',
    // The Badge's 2px vertical padding is allowed in badge.tsx only.
    {
      code: 'export const C = "py-0.5 px-2";',
      filename: "src/components/ui/badge.tsx",
      options: [{ allow }],
    },
  ],
  invalid: [
    {
      code: 'export const D = () => <div className="p-2.5" />;',
      errors: [{ messageId: "offGrid", data: { name: "p-2.5" } }],
    },
    // Variants, negatives and important marks still count.
    {
      code: 'export const E = cn("hover:gap-1.5", "-mt-0.5", "!px-3.5");',
      errors: [
        { messageId: "offGrid", data: { name: "hover:gap-1.5" } },
        { messageId: "offGrid", data: { name: "-mt-0.5" } },
        { messageId: "offGrid", data: { name: "!px-3.5" } },
      ],
    },
    // Arbitrary pixel values off the grid, on spacing and heights.
    {
      code: 'export const E2 = cn("p-[10px]", "h-[26px]", "hover:gap-[6px]", "-mx-[3px]");',
      errors: [
        { messageId: "offGrid", data: { name: "p-[10px]" } },
        { messageId: "offGrid", data: { name: "h-[26px]" } },
        { messageId: "offGrid", data: { name: "hover:gap-[6px]" } },
        { messageId: "offGrid", data: { name: "-mx-[3px]" } },
      ],
    },
    // A template literal is scanned too.
    {
      code: "export const F = `flex ${x} space-x-1.5`;",
      errors: [{ messageId: "offGrid", data: { name: "space-x-1.5" } }],
    },
    // The allowance covers one class in one file.
    {
      code: 'export const G = "py-0.5 px-1.5";',
      filename: "src/components/ui/badge.tsx",
      options: [{ allow }],
      errors: [{ messageId: "offGrid", data: { name: "px-1.5" } }],
    },
    {
      code: 'export const H = "py-0.5";',
      filename: "src/components/ui/card.tsx",
      options: [{ allow }],
      errors: [{ messageId: "offGrid", data: { name: "py-0.5" } }],
    },
  ],
});

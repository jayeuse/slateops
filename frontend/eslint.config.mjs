import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import playwright from "eslint-plugin-playwright";
import controlHeight from "./eslint-rules/control-height.mts";
import fieldPartsInRoot from "./eslint-rules/field-parts-in-root.mts";
import noPageButtons from "./eslint-rules/no-page-buttons.mts";
import readErrorOwner from "./eslint-rules/read-error-owner.mts";
import spacingScale from "./eslint-rules/spacing-scale.mts";

// One plugin object: ESLint refuses to redefine a plugin name across blocks.
const slateops = {
  rules: {
    "control-height": controlHeight,
    "field-parts-in-root": fieldPartsInRoot,
    "no-page-buttons": noPageButtons,
    "read-error-owner": readErrorOwner,
    "spacing-scale": spacingScale,
  },
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Async resource loaders update state after the request resolves.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "off",
      "@next/next/no-html-link-for-pages": "off",
    },
  },
  {
    // Base UI throws at render for a Field part without a Field root; this
    // catches it at edit time (tests/isolated/eslint/field-parts-in-root.spec.ts).
    files: ["src/**/*.tsx"],
    plugins: { slateops },
    rules: { "slateops/field-parts-in-root": "error" },
  },
  {
    // The shared controls have one height (DESIGN.md, Buttons).
    files: ["src/**/*.tsx"],
    plugins: { slateops },
    rules: { "slateops/control-height": "error" },
  },
  {
    // A failed read has one owner (DESIGN.md, Notices).
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/read-error.tsx"],
    plugins: { slateops },
    rules: { "slateops/read-error-owner": "error" },
  },
  {
    // The Confirmation Rules (DESIGN.md) have one owner. These files ask a
    // question with content of its own, so they build on the primitive.
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/components/ui/confirm-dialog.tsx",
      "src/components/systems/access/components/person-account.tsx",
      "src/components/systems/boards/components/board-kanban-stage.tsx",
      "src/components/systems/openview/components/calculated-field-delete-dialog.tsx",
      "src/components/systems/openview/components/guard-editor.tsx",
      "src/components/systems/openview/components/module-rules-section.tsx",
      "src/components/systems/sandbox/components/versions-workspace.tsx",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/ui/alert-dialog", "./alert-dialog"],
              // A framed purge form has the same button row.
              allowImportNames: ["AlertDialogFooter"],
              message:
                "Ask with ConfirmDialog or DiscardChangesDialog from @/components/ui/confirm-dialog.",
            },
          ],
        },
      ],
    },
  },
  {
    // Browser steps, list page fields, field errors and menu rows with one owner. Keep every selector in this block: a
    // second no-restricted-syntax block for the same files replaces this one.
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/save-file.ts",
      "src/components/use-before-unload.ts",
      // Runs before every "Leave site?" question, to skip it.
      "src/components/app-page.tsx",
      // Asks only while a batch is on its way, which it reads at that moment.
      "src/components/systems/platform/hooks/use-record-import.ts",
      "src/lib/list-pagination-schema.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "AssignmentExpression[left.property.name='download']",
          message: "Save a file with saveFile from @/lib/save-file.",
        },
        {
          selector:
            "CallExpression[callee.property.name='addEventListener'][arguments.0.value='beforeunload']",
          message:
            "Ask before the tab closes with useBeforeUnload from @/components/use-before-unload.",
        },
        {
          selector:
            "ObjectExpression:has(Property[key.name='has_more'][value.type='CallExpression'] ~ Property[key.name='total_is_capped'][value.type='CallExpression'])",
          message:
            "Read a list page's fields with wirePaginationShape from @/lib/list-pagination-schema.",
        },
        {
          // An id means that a control points at it; a failed action has none.
          selector:
            "JSXOpeningElement[name.name=/^(p|div|span)$/]:has(JSXAttribute[name.name='id']):has(JSXAttribute[name.name='role'][value.value='alert']):has(JSXAttribute[name.name='className'] Literal[value=/text-(destructive|danger-text)/])",
          message:
            "Show a field error with FieldError or FieldErrorText from @/components/ui/field.",
        },
        {
          selector:
            "JSXOpeningElement[name.name=/^(DropdownMenu|ContextMenu)(Item|CheckboxItem|RadioItem|SubTrigger)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=/\\b(min-)?h-/], TemplateElement[value.raw=/\\b(min-)?h-/])",
          message:
            "Leave the height of a menu row to menuItemHeight in @/components/ui/menu-item.",
        },
      ],
    },
  },
  {
    // Spacing stays on the 4pt grid (DESIGN.md). The rule is registered for
    // all of src/ (tests/isolated/eslint/spacing-scale.spec.ts).
    files: ["src/**/*.{ts,tsx}"],
    plugins: { slateops },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "slateops/spacing-scale": [
        "error",
        // A Badge is a 20px chip: its 2px vertical padding is the one half step.
        {
          allow: [
            { file: "components/ui/badge.", classes: ["py-0.5"] },
            // Calendar and Gantt geometry: 3px day-cell gutters and dot
            // clusters on a 7-column grid, and the 26px group summary bar.
            {
              file: "boards/components/board-calendar-",
              classes: ["mx-[3px]", "gap-[3px]"],
            },
            {
              file: "boards/components/board-gantt-chart.",
              classes: ["h-[26px]"],
            },
          ],
        },
      ],
    },
  },
  {
    // Lists load more rows on scroll (DESIGN.md, Infinite lists).
    files: ["src/**/*.{ts,tsx}"],
    rules: { "slateops/no-page-buttons": "error" },
  },
  {
    // Test-quality guards from item 10 of docs/plans/test-suite-tier-2-5.md.
    // Each rule is on with zero violations.
    files: ["tests/**/*.ts"],
    plugins: { playwright },
    rules: {
      // openMalformedRetentionPolicy (access-security.spec.ts) asserts the
      // refused policy itself; each malformed case only calls it.
      "playwright/expect-expect": [
        "error",
        { assertFunctionNames: ["openMalformedRetentionPolicy"] },
      ],
      "playwright/missing-playwright-await": "error",
      "playwright/no-commented-out-tests": "error",
      "playwright/no-element-handle": "error",
      "playwright/no-eval": "error",
      "playwright/no-focused-test": "error",
      "playwright/no-force-option": "error",
      "playwright/no-identical-title": "error",
      "playwright/no-nested-step": "error",
      "playwright/no-networkidle": "error",
      "playwright/no-page-pause": "error",
      "playwright/no-skipped-test": "error",
      "playwright/no-standalone-expect": "error",
      "playwright/no-unsafe-references": "error",
      "playwright/no-unused-locators": "error",
      "playwright/no-useless-await": "error",
      "playwright/no-useless-not": "error",
      "playwright/no-wait-for-navigation": "error",
      "playwright/no-wait-for-selector": "error",
      "playwright/no-wait-for-timeout": "error",
      "playwright/prefer-web-first-assertions": "error",
      "playwright/valid-expect": "error",
      "playwright/valid-title": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "playwright-report/**",
    "test-results/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

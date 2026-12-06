import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApiError } from "../../../src/lib/api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  automationsSummaryText,
  ModuleAutomations,
  type ModuleAutomationsProps,
} from "../../../src/components/systems/openview/components/module-automations";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const salaryId = "00000000-0000-4000-8000-000000000a02";
const taxId = "00000000-0000-4000-8000-000000000a03";
const removedId = "00000000-0000-4000-8000-000000000a99";
const takeHomeId = "00000000-0000-4000-8000-000000000a04";
const bonusId = "00000000-0000-4000-8000-000000000a05";

function makeField(
  overrides: Partial<OpenViewDataSourceField>,
): OpenViewDataSourceField {
  return {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
    ...overrides,
  };
}

const salaryField = makeField({
  id: salaryId,
  name: "Salary",
  type: "number",
  position: 0,
});
const taxField = makeField({
  id: taxId,
  name: "Tax",
  type: "decimal",
  position: 1,
});
const bonusField = makeField({
  id: bonusId,
  name: "Bonus",
  type: "calculated",
  position: 2,
  config: {
    expression: `{f:${salaryId}} * 0.1`,
    kind: "formula",
    result_type: "decimal",
    repair: null,
  },
});
const takeHomeField = makeField({
  id: takeHomeId,
  name: "Take-home pay",
  type: "calculated",
  position: 5,
  config: {
    expression: `{f:${salaryId}} - {f:${taxId}} + {f:${removedId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: { reason: "field_closed", field_id: removedId },
  },
});

const allFields: OpenViewDataSourceField[] = [
  salaryField,
  taxField,
  bonusField,
  takeHomeField,
];

function renderAutomations(
  overrides: Partial<ModuleAutomationsProps> = {},
): string {
  return renderToStaticMarkup(
    createElement(ModuleAutomations, {
      moduleName: "Paylist",
      calculatedFields: [takeHomeField, bonusField],
      allFields,
      loading: false,
      error: null,
      onRetry: () => undefined,
      onAdd: () => undefined,
      onEdit: () => undefined,
      onDelete: () => undefined,
      ...overrides,
    }),
  );
}

test("renders Calculated fields section, rows sorted by position, builder sentences with typed title fallback, Needs repair badge, and Edit/Delete labels", () => {
  const multiStepField = makeField({
    id: "00000000-0000-4000-8000-000000000a06",
    name: "Multi",
    type: "calculated",
    position: 3,
    config: {
      expression: `({f:${salaryId}} + {f:${taxId}}) * 2`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  });
  const html = renderAutomations({
    calculatedFields: [takeHomeField, multiStepField, bonusField],
  });

  expect(html).toContain("Calculated fields");
  expect(html).toContain("Worked out from other fields");
  expect(html).toContain('aria-label="Add calculated field"');

  // Position 2 ("Bonus") renders before position 5 ("Take-home pay").
  const bonusIndex = html.indexOf("Bonus");
  const takeHomeIndex = html.indexOf("Take-home pay");
  expect(bonusIndex).toBeGreaterThan(-1);
  expect(takeHomeIndex).toBeGreaterThan(bonusIndex);

  // Stored ids map to editor-form {Name} and {Removed field} in title; parseable formulas show sentence text.
  const bonusFormula = "{Salary} * 0.1";
  const multiFormula = "({Salary} + {Tax}) * 2";
  const takeHomeFormula = "{Salary} - {Tax} + {Removed field}";
  expect(html).toContain(`title="${bonusFormula}"`);
  expect(html).toContain(">= Salary times 0.1</p>");
  expect(html).toContain(`title="${multiFormula}"`);
  expect(html).toContain(">= Salary plus Tax, then times 2</p>");
  expect(html).toContain(`title="${takeHomeFormula}"`);
  expect(html).toContain(`>${takeHomeFormula}</p>`);
  expect(html).not.toContain(salaryId);
  expect(html).not.toContain(removedId);

  const describedByIds = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map(
    (match) => match[1],
  );
  expect(describedByIds.length).toBeGreaterThan(0);
  for (const id of describedByIds) {
    expect(html).toContain(`id="${id}"`);
  }

  // Needs repair badge renders only for fields with config.repair set.
  const repairMatches = html.match(/Needs repair/g) ?? [];
  expect(repairMatches).toHaveLength(1);

  // Action buttons keep "Edit <field>" and "Delete <field>" accessible names, even when in repair.
  expect(html).toContain('aria-label="Edit Bonus"');
  expect(html).toContain('aria-label="Delete Bonus"');
  expect(html).toContain('aria-label="Edit Take-home pay"');
  expect(html).toContain('aria-label="Delete Take-home pay"');
});

test("renders empty state with Add calculated field in the section header", () => {
  const html = renderAutomations({ calculatedFields: [] });

  expect(html).toContain("Calculated fields");
  expect(html).toContain('aria-label="Add calculated field"');
  expect(html).toContain("No calculated fields yet");
});

test("renders delayed skeleton region inside the page frame while loading", () => {
  const html = renderAutomations({ calculatedFields: [], loading: true });

  expect(html).toContain("Calculated fields");
  expect(html).toContain('data-slot="loading-region"');
  expect(html).toContain('aria-busy="true"');
  // LoadingRegion keeps the skeleton invisible for the first 300ms.
  expect(html).toContain("invisible");
  expect(html).not.toContain("No calculated fields yet");
});

test("renders error alert with Try again action when loading fails", () => {
  const html = renderAutomations({
    calculatedFields: [],
    error: new ApiError(
      500,
      "Failed",
      undefined,
      undefined,
      undefined,
      "req-calc-123",
    ),
  });

  expect(html).toContain('role="alert"');
  expect(html).toContain("Calculated fields could not load.");
  expect(html).toContain("Try again");
  expect(html).toContain("req-calc-123");
});

test("automationsSummaryText formats named counts and skips zero parts", () => {
  expect(
    automationsSummaryText({ calculatedCount: 0, linkCount: 0, guardCount: 0 }),
  ).toBe("nothing set up yet");
  expect(
    automationsSummaryText({ calculatedCount: 2, linkCount: 1, guardCount: 1 }),
  ).toBe("2 calculated fields · 1 link · 1 guard");
  expect(
    automationsSummaryText({ calculatedCount: 1, linkCount: 0, guardCount: 2 }),
  ).toBe("1 calculated field · 2 guards");
  expect(
    automationsSummaryText({ calculatedCount: 0, linkCount: 3, guardCount: 0 }),
  ).toBe("3 links");
  expect(
    automationsSummaryText({
      calculatedCount: 1,
      linkCount: 0,
      guardCount: 1,
      ruleCount: 2,
    }),
  ).toBe("1 calculated field · 1 guard · 2 rules");
  expect(
    automationsSummaryText({
      calculatedCount: 0,
      linkCount: 0,
      guardCount: 0,
      ruleCount: 1,
    }),
  ).toBe("1 rule");
});

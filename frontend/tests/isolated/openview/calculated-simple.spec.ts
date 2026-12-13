import { expect, test } from "@playwright/test";

import {
  type BuilderCatalog,
  type BuilderDraft,
} from "../../../src/components/systems/openview/domain/calculated-builder";
import {
  autoCalculationName,
  blankCalculationDraft,
  simpleCalculationComplete,
} from "../../../src/components/systems/openview/domain/calculated-simple";

const catalog: BuilderCatalog = {
  localOperands: [
    { id: "salary", name: "Salary" },
    { id: "tax", name: "Tax" },
  ],
  aggregateLinks: [],
  lookupLinks: [
    {
      linkId: "link-1",
      linkLabel: "Company",
      fields: [{ id: "limit", name: "Credit limit" }],
    },
  ],
};

const salaryMinusTax: BuilderDraft = {
  kind: "chain",
  first: { kind: "field", fieldId: "salary" },
  steps: [
    {
      key: "s1",
      operator: "-",
      operand: { kind: "field", fieldId: "tax" },
    },
  ],
};

test("a blank calculation is not complete until every slot is filled", () => {
  expect(simpleCalculationComplete(blankCalculationDraft(), catalog)).toBe(
    false,
  );
  expect(simpleCalculationComplete(salaryMinusTax, catalog)).toBe(true);
});

test("a field the catalog does not offer keeps the calculation incomplete", () => {
  const draft: BuilderDraft = {
    ...salaryMinusTax,
    first: { kind: "field", fieldId: "removed" },
  } as BuilderDraft;
  expect(simpleCalculationComplete(draft, catalog)).toBe(false);
});

test("the automatic name reads the formula in words", () => {
  expect(autoCalculationName(salaryMinusTax, catalog)).toBe("Salary minus Tax");
  const withNumber: BuilderDraft = {
    kind: "chain",
    first: { kind: "field", fieldId: "salary" },
    steps: [
      { key: "a", operator: "*", operand: { kind: "number", value: "2" } },
      { key: "b", operator: "+", operand: { kind: "field", fieldId: "tax" } },
    ],
  };
  expect(autoCalculationName(withNumber, catalog)).toBe(
    "Salary times 2 plus Tax",
  );
});

test("the automatic name for a linked value names the link and field", () => {
  const lookup: BuilderDraft = {
    kind: "lookup",
    linkId: "link-1",
    fieldId: "limit",
  };
  expect(autoCalculationName(lookup, catalog)).toBe("Company → Credit limit");
});

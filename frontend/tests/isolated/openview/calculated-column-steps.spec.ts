import { expect, test } from "@playwright/test";
import type {
  OpenViewDataSourceField,
  OpenViewSavedView,
} from "../../../src/components/systems/openview/adapters/views-api";
import {
  afterCreateColumnOutcome,
  appendCalculatedColumnToDefinition,
  calculatedColumnDefinition,
  resolveDisplayFields,
} from "../../../src/components/systems/openview/domain/calculated-column-steps";
import {
  draftForView,
  emptyDefinition,
} from "../../../src/components/systems/openview/domain/server-view-draft";
import { selectedFieldIds } from "../../../src/components/systems/openview/hooks/use-openview-catalog";

const moduleId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const taxId = "00000000-0000-4000-8000-000000000f03";
const takeHomeId = "00000000-0000-4000-8000-000000000f04";
const deletedCalcId = "00000000-0000-4000-8000-000000000f99";

function makeField(
  id: string,
  name: string,
  type: OpenViewDataSourceField["type"],
  position: number,
  config: Record<string, unknown> = {},
): OpenViewDataSourceField {
  return {
    id,
    moduleId,
    name,
    type,
    required: false,
    position,
    config,
  };
}

const salaryField = makeField(salaryId, "Salary", "number", 0);
const taxField = makeField(taxId, "Tax", "int", 1);
const takeHomeField = makeField(takeHomeId, "Take-home pay", "calculated", 2, {
  expression: `{f:${salaryId}} - {f:${taxId}}`,
  kind: "formula",
  result_type: "decimal",
  repair: null,
});

test("after-create column steps map calculated expectedType to result_type without duplicating columns", () => {
  expect(calculatedColumnDefinition(takeHomeField)).toEqual({
    fieldId: takeHomeId,
    expectedType: "decimal",
  });
  expect(
    calculatedColumnDefinition(
      makeField(takeHomeId, "Fallback", "calculated", 2, {
        expression: "1",
        kind: "formula",
        repair: null,
      }),
    ),
  ).toEqual({
    fieldId: takeHomeId,
    expectedType: "text",
  });

  const baseDefinition = emptyDefinition([salaryField, taxField]);
  const updated = appendCalculatedColumnToDefinition(
    baseDefinition,
    takeHomeField,
  );
  expect(updated.columns).toEqual([
    { fieldId: salaryId, expectedType: "number" },
    { fieldId: taxId, expectedType: "int" },
    { fieldId: takeHomeId, expectedType: "decimal" },
  ]);
  expect(appendCalculatedColumnToDefinition(updated, takeHomeField)).toBe(
    updated,
  );
});

test("after-create column outcome reports status only when 20 visible columns already exist", () => {
  const twentyIds = Array.from(
    { length: 20 },
    (_, index) =>
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  );

  expect(
    afterCreateColumnOutcome({
      field: takeHomeField,
      columnFieldIds: [salaryId, taxId],
      visibleFieldIds: [salaryId, taxId],
    }),
  ).toEqual({
    atColumnLimit: false,
    statusMessage: null,
    column: { fieldId: takeHomeId, expectedType: "decimal" },
  });

  expect(
    afterCreateColumnOutcome({
      field: takeHomeField,
      columnFieldIds: [],
      visibleFieldIds: twentyIds,
    }),
  ).toEqual({
    atColumnLimit: true,
    statusMessage: "Take-home pay added. Show it from Columns.",
    column: { fieldId: takeHomeId, expectedType: "decimal" },
  });

  expect(
    afterCreateColumnOutcome({
      field: takeHomeField,
      columnFieldIds: [...twentyIds.slice(0, 19), takeHomeId],
      visibleFieldIds: twentyIds,
    }),
  ).toEqual({
    atColumnLimit: false,
    statusMessage: null,
    column: { fieldId: takeHomeId, expectedType: "decimal" },
  });
});

test("a deleted calculated field named in a saved view is omitted from display columns like any closed field", () => {
  const savedView: OpenViewSavedView = {
    id: "00000000-0000-4000-8000-000000000f10",
    moduleId,
    name: "Payroll summary",
    isDefault: false,
    canEdit: true,
    revision: 1,
    isDeleted: false,
    createdAt: "2026-12-06T08:00:00Z",
    updatedAt: "2026-12-06T08:00:00Z",
    definition: {
      version: 1,
      logic: "and",
      columns: [
        { fieldId: salaryId, expectedType: "number" },
        { fieldId: deletedCalcId, expectedType: "decimal" },
        { fieldId: taxId, expectedType: "int" },
      ],
      filters: [],
      sort: [],
      deleted: "exclude",
      search: null,
      searchFields: [],
    },
    presentation: {
      version: 1,
      layout: "table",
      columnFieldIds: [salaryId, deletedCalcId, taxId],
      pinnedFieldIds: [salaryId],
      density: "comfortable",
      wrap: false,
      cardSize: "comfortable",
      primaryFieldId: salaryId,
      secondaryFieldId: deletedCalcId,
      groupByFieldId: null,
    },
  };

  const draft = draftForView(savedView);
  expect(selectedFieldIds(draft)).toContain(deletedCalcId);
  expect(
    resolveDisplayFields(
      [salaryField, taxField],
      draft.definition.columns,
      draft.presentation.columnFieldIds,
    ),
  ).toEqual([salaryField, taxField]);
});

import { expect, test } from "@playwright/test";
import {
  emptyReportDraft,
  reportDraftFrom,
  reportDraftFromView,
  reportDraftSignature,
  reportRecipeFromDraft,
} from "../../../src/components/systems/openview/components/report-draft";
import type { OpenViewReport } from "../../../src/components/systems/openview/adapters/reports-api";

const moduleId = "00000000-0000-4000-8000-000000000001";
const textFieldId = "00000000-0000-4000-8000-000000000002";
const selectFieldId = "00000000-0000-4000-8000-000000000003";
const amountFieldId = "00000000-0000-4000-8000-000000000004";

function report(): OpenViewReport {
  return {
    id: "00000000-0000-4000-8000-000000000005",
    moduleId,
    name: "Active work",
    subtitle: "Latest records",
    revision: 3,
    recipe: {
      version: 1,
      fields: [{ fieldId: textFieldId, expectedType: "text" }],
      filters: [
        {
          fieldId: selectFieldId,
          expectedType: "select",
          operator: "in",
          value: ["active", "pending"],
        },
        {
          fieldId: amountFieldId,
          expectedType: "number",
          operator: "gte",
          value: 10,
        },
      ],
      logic: "and",
      sorts: [
        { fieldId: amountFieldId, expectedType: "number", direction: "desc" },
      ],
      groupBy: { fieldId: selectFieldId, expectedType: "select" },
      includeRowCount: true,
    },
    isDeleted: false,
    createdAt: "2026-09-23T00:00:00Z",
    updatedAt: "2026-09-23T00:00:00Z",
  };
}

test("existing Report recipe remains semantically unchanged after opening its draft", () => {
  const saved = report();
  const draft = reportDraftFrom(saved);
  expect(draft.filters.map((filter) => filter.value)).toEqual([
    "active, pending",
    "10",
  ]);
  expect(reportRecipeFromDraft(draft)).toEqual(saved.recipe);
  expect(reportDraftSignature(draft)).toBe(
    reportDraftSignature(reportDraftFrom(saved)),
  );
});

test("draft validation rejects an empty recipe and unsafe numeric input before a write", () => {
  const empty = emptyReportDraft(moduleId);
  empty.name = "Active work";
  expect(() => reportRecipeFromDraft(empty)).toThrow(
    "Choose at least one Report field",
  );

  const draft = reportDraftFrom(report());
  draft.filters[1]!.value = "not-a-number";
  expect(() => reportRecipeFromDraft(draft)).toThrow(
    "Enter a valid number for each numeric filter",
  );
});

test("editing Report metadata does not rewrite untouched membership values containing commas", () => {
  const saved = report();
  saved.recipe.filters[0]!.value = ["East, Manila", "West"];
  const draft = reportDraftFrom(saved);
  draft.name = "Renamed";
  expect(reportRecipeFromDraft(draft).filters[0]?.value).toEqual([
    "East, Manila",
    "West",
  ]);
});

test("membership filter edits accept quoted choices containing commas", () => {
  const draft = reportDraftFrom(report());
  draft.filters[0]!.value = '"East, Manila", West';
  expect(reportRecipeFromDraft(draft).filters[0]?.value).toEqual([
    "East, Manila",
    "West",
  ]);
});

test("Report drafts carry no owner or audience, so dirty tracking follows the recipe only", () => {
  const empty = emptyReportDraft(moduleId);
  expect(empty).not.toHaveProperty("audience");

  const draft = reportDraftFrom(report());
  expect(draft).not.toHaveProperty("audience");
  const baseline = reportDraftSignature(draft);
  draft.subtitle = "Changed";
  expect(reportDraftSignature(draft)).not.toBe(baseline);
});

test("a report made from a view keeps its columns, ready filters, first three sorts and grouping", () => {
  const draft = reportDraftFromView(moduleId, {
    name: "Open work",
    columns: [
      { fieldId: selectFieldId, expectedType: "select" },
      { fieldId: textFieldId, expectedType: "text" },
    ],
    filters: [
      {
        fieldId: selectFieldId,
        expectedType: "select",
        operator: "in",
        value: ["active", "pending"],
      },
      // An unfinished filter row on the page is not part of the report.
      { fieldId: amountFieldId, expectedType: "number", operator: "gte" },
    ],
    logic: "or",
    sort: [
      { fieldId: amountFieldId, expectedType: "number", direction: "desc" },
      { fieldId: textFieldId, expectedType: "text", direction: "asc" },
      { fieldId: selectFieldId, expectedType: "select", direction: "asc" },
    ],
    groupBy: { fieldId: selectFieldId, expectedType: "select" },
  });

  expect(draft.moduleId).toBe(moduleId);
  expect(draft.name).toBe("Open work");
  expect(reportRecipeFromDraft(draft)).toEqual({
    version: 1,
    fields: [
      { fieldId: selectFieldId, expectedType: "select" },
      { fieldId: textFieldId, expectedType: "text" },
    ],
    filters: [
      {
        fieldId: selectFieldId,
        expectedType: "select",
        operator: "in",
        value: ["active", "pending"],
      },
    ],
    logic: "or",
    sorts: [
      { fieldId: amountFieldId, expectedType: "number", direction: "desc" },
      { fieldId: textFieldId, expectedType: "text", direction: "asc" },
      { fieldId: selectFieldId, expectedType: "select", direction: "asc" },
    ],
    groupBy: { fieldId: selectFieldId, expectedType: "select" },
    includeRowCount: false,
  });
  // A new report from a view starts unsaved, so Create is the next step.
  expect(reportDraftSignature(draft)).not.toBe(
    reportDraftSignature(emptyReportDraft(moduleId)),
  );
});

test("reportDraftFromView formats relative_date and between in plain words and swaps me to identityId", () => {
  const dueFieldId = "00000000-0000-4000-8000-000000000006";
  const ownerFieldId = "00000000-0000-4000-8000-000000000007";
  const meId = "00000000-0000-4000-8000-000000000008";
  const otherId = "00000000-0000-4000-8000-000000000009";
  const draft = reportDraftFromView(
    moduleId,
    {
      name: "This week's work",
      columns: [
        { fieldId: dueFieldId, expectedType: "date" },
        { fieldId: amountFieldId, expectedType: "number" },
        { fieldId: ownerFieldId, expectedType: "user" },
      ],
      filters: [
        {
          fieldId: dueFieldId,
          expectedType: "date",
          operator: "relative_date",
          value: "this_week",
        },
        {
          fieldId: amountFieldId,
          expectedType: "number",
          operator: "between",
          value: { min: 10, max: 50 },
        },
        {
          fieldId: ownerFieldId,
          expectedType: "user",
          operator: "eq",
          value: "me",
        },
        {
          fieldId: ownerFieldId,
          expectedType: "user",
          operator: "in",
          value: ["me", otherId],
        },
      ],
      logic: "and",
      sort: [],
      groupBy: null,
    },
    meId,
  );
  expect(draft.filters.map((filter) => filter.value)).toEqual([
    "This week",
    "10 to 50",
    meId,
    `${meId}, ${otherId}`,
  ]);
  draft.name = "Renamed";
  expect(reportRecipeFromDraft(draft).filters).toEqual([
    {
      fieldId: dueFieldId,
      expectedType: "date",
      operator: "relative_date",
      value: "this_week",
    },
    {
      fieldId: amountFieldId,
      expectedType: "number",
      operator: "between",
      value: { min: 10, max: 50 },
    },
    {
      fieldId: ownerFieldId,
      expectedType: "user",
      operator: "eq",
      value: meId,
    },
    {
      fieldId: ownerFieldId,
      expectedType: "user",
      operator: "in",
      value: [meId, otherId],
    },
  ]);

  // Without a signed-in ID, "me" is dropped rather than sent to a report.
  const withoutUser = reportDraftFromView(
    moduleId,
    {
      name: "No user",
      columns: [{ fieldId: ownerFieldId, expectedType: "user" }],
      filters: [
        {
          fieldId: ownerFieldId,
          expectedType: "user",
          operator: "eq",
          value: "me",
        },
        {
          fieldId: ownerFieldId,
          expectedType: "user",
          operator: "in",
          value: ["me", otherId],
        },
      ],
      logic: "and",
      sort: [],
      groupBy: null,
    },
    null,
  );
  expect(reportRecipeFromDraft(withoutUser).filters).toEqual([
    {
      fieldId: ownerFieldId,
      expectedType: "user",
      operator: "in",
      value: [otherId],
    },
  ]);
});

test("reportDraftFromView leaves out ranges and relative dates that are not finished", () => {
  const dueFieldId = "00000000-0000-4000-8000-000000000006";
  const draft = reportDraftFromView(moduleId, {
    name: "Unfinished",
    columns: [{ fieldId: amountFieldId, expectedType: "number" }],
    filters: [
      {
        fieldId: amountFieldId,
        expectedType: "number",
        operator: "between",
        value: { min: null, max: null },
      },
      {
        fieldId: dueFieldId,
        expectedType: "date",
        operator: "relative_date",
        value: "next_year",
      },
      {
        fieldId: amountFieldId,
        expectedType: "number",
        operator: "between",
        value: { min: 5, max: null },
      },
    ],
    logic: "and",
    sort: [],
    groupBy: null,
  });
  expect(draft.filters.map((filter) => filter.originalValue)).toEqual([
    { min: 5, max: null },
  ]);
});

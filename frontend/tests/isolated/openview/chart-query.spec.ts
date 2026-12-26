import { expect, test } from "@playwright/test";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-api";
import {
  chartEditorDraftFrom,
  compileChartEditorDraft,
  isCategoricalField,
  isNumericField,
  newChartEditorDraft,
  operatorLabel,
  operatorsFor,
  scalarForFilter,
  type ChartEditorDraft,
} from "../../../src/components/systems/openview/domain/chart-query";

const moduleId = "00000000-0000-4000-8000-000000000102";
const categoryFieldId = "00000000-0000-4000-8000-000000000103";
const amountFieldId = "00000000-0000-4000-8000-000000000107";
const dateFieldId = "00000000-0000-4000-8000-000000000108";
const unitsFieldId = "00000000-0000-4000-8000-000000000110";
const scoreFieldId = "00000000-0000-4000-8000-000000000111";

function field(
  id: string,
  name: string,
  type: OpenViewDataSourceField["type"],
  position: number,
): OpenViewDataSourceField {
  return { id, moduleId, name, type, required: false, position, config: {} };
}

// The Dashboard builder's data source: one category, three numeric measures.
const fields = [
  field(categoryFieldId, "Category", "select", 0),
  field(amountFieldId, "Amount", "decimal", 2),
  field(dateFieldId, "Occurred on", "date", 3),
  field(unitsFieldId, "Units", "int", 5),
  field(scoreFieldId, "Score", "number", 6),
];
const definition = {
  version: 1,
  logic: "and",
  columns: [],
  filters: [],
  sort: [],
  deleted: "exclude",
  search: null,
  searchFields: [],
};
const amount = { fieldId: amountFieldId, expectedType: "decimal" } as const;
const category = { fieldId: categoryFieldId, expectedType: "select" } as const;
const score = { fieldId: scoreFieldId, expectedType: "number" } as const;

type AggregateDraft = Exclude<ChartEditorDraft, { mode: "records" }>;

function grouped(chartType: "bar" | "pie"): AggregateDraft {
  const draft = newChartEditorDraft(moduleId, fields);
  if (draft.mode !== "groups" || draft.widgetType !== "chart")
    throw new Error("A new chart is a grouped chart");
  return { ...draft, chartType, aggregation: "sum" };
}
const averageOverTime: AggregateDraft = {
  widgetType: "chart",
  chartType: "line",
  mode: "date_series",
  bucket: "day",
  moduleId,
  definition: {
    version: 1,
    logic: "and",
    columns: [],
    sort: [],
    deleted: "exclude",
    search: null,
    searchFields: [],
  },
  filters: [],
  nextFilterId: 0,
  aggregation: "average",
  measure: null,
  dateField: { fieldId: dateFieldId, expectedType: "date" },
  fromDate: "2024-03-01",
  toDate: "2024-03-02",
};

test("only numeric fields are offered as a measure", () => {
  expect(
    fields.filter(isNumericField).map((candidate) => candidate.name),
  ).toEqual(["Amount", "Units", "Score"]);
});

test("a calculated field acts as its result type", () => {
  const calculated = (resultType: string): OpenViewDataSourceField => ({
    ...field("00000000-0000-4000-8000-000000000113", "Pay", "calculated", 7),
    config: { kind: "formula", result_type: resultType, repair: null },
  });

  expect(isNumericField(calculated("decimal"))).toBe(true);
  expect(isNumericField(calculated("text"))).toBe(false);
  expect(isCategoricalField(calculated("select"))).toBe(true);
  expect(isCategoricalField(calculated("decimal"))).toBe(false);
  expect(operatorsFor(calculated("decimal"))).toContain("gte");
  expect(operatorsFor(calculated("text"))).toContain("prefix");
  expect(operatorsFor(calculated("select"))).toEqual([
    "eq",
    "neq",
    "blank",
    "not_blank",
    "contains",
  ]);
  expect(scalarForFilter(calculated("int"), "12")).toBe(12);
  expect(scalarForFilter(calculated("boolean"), "false")).toBe(false);
  expect(scalarForFilter(calculated("decimal"), "12.50")).toBe("12.5");
});

for (const current of [
  {
    name: "bar Sum",
    draft: grouped("bar"),
    measure: amount,
    config: {
      version: 1,
      chartType: "bar",
      query: {
        moduleId,
        definition,
        aggregation: "sum",
        measure: amount,
        mode: "groups",
        dimension: category,
      },
    },
  },
  {
    name: "pie Sum",
    draft: grouped("pie"),
    measure: amount,
    config: {
      version: 1,
      chartType: "pie",
      query: {
        moduleId,
        definition,
        aggregation: "sum",
        measure: amount,
        mode: "groups",
        dimension: category,
      },
    },
  },
  {
    name: "line Average",
    draft: averageOverTime,
    measure: score,
    config: {
      version: 1,
      chartType: "line",
      query: {
        moduleId,
        definition,
        aggregation: "average",
        measure: score,
        dateField: { fieldId: dateFieldId, expectedType: "date" },
        fromDate: "2024-03-01",
        toDate: "2024-03-02",
        mode: "date_series",
        bucket: "day",
      },
    },
  },
] as const) {
  test(`a ${current.name} chart compiles only with a typed numeric measure`, () => {
    expect(
      compileChartEditorDraft({ ...current.draft, measure: null }, fields),
    ).toBeNull();
    expect(
      compileChartEditorDraft({ ...current.draft, measure: category }, fields),
    ).toBeNull();
    expect(
      compileChartEditorDraft(
        { ...current.draft, measure: current.measure },
        fields,
      ),
    ).toEqual({ widgetType: "chart", config: current.config });
  });
}

// UF-C9.3 in Charts: the same one "no value" pair and labels as Views.
test("UF-C9.3: a chart filter offers one no-value pair and a saved empty reads (exact) on text", () => {
  const name = field("00000000-0000-4000-8000-000000000112", "Name", "text", 7);
  const score = fields[4] as OpenViewDataSourceField;
  for (const item of [name, score]) {
    expect(operatorsFor(item)).toContain("blank");
    expect(operatorsFor(item)).not.toContain("empty");
    expect(operatorsFor(item)).not.toContain("not_empty");
  }
  expect(operatorsFor(name, "empty")).toContain("empty");
  expect([
    operatorLabel("blank", "text"),
    operatorLabel("not_blank", "number"),
    operatorLabel("empty", "text"),
    operatorLabel("not_empty", "text"),
    operatorLabel("empty", "number"),
  ]).toEqual([
    "Is empty",
    "Is not empty",
    "Is empty (exact)",
    "Is not empty (exact)",
    "Is empty",
  ]);
});

test("chartEditorDraftFrom formats relative_date and between as plain words and compiles them back unchanged", () => {
  const draft = chartEditorDraftFrom({
    widgetType: "chart",
    config: {
      version: 1,
      chartType: "bar",
      query: {
        mode: "groups",
        moduleId,
        definition: {
          version: 1,
          logic: "and",
          columns: [],
          sort: [],
          deleted: "exclude",
          search: null,
          searchFields: [],
          filters: [
            {
              fieldId: dateFieldId,
              expectedType: "date",
              operator: "relative_date",
              value: "this_week",
            },
            {
              fieldId: scoreFieldId,
              expectedType: "number",
              operator: "between",
              value: { min: 10, max: 50 },
            },
          ],
        },
        aggregation: "count",
        dimension: category,
      },
    },
  });
  expect(draft.filters.map((filter) => filter.value)).toEqual([
    "This week",
    "10 to 50",
  ]);
  const compiled = compileChartEditorDraft(draft, fields);
  expect(compiled?.config.query.definition.filters).toEqual([
    {
      fieldId: dateFieldId,
      expectedType: "date",
      operator: "relative_date",
      value: "this_week",
    },
    {
      fieldId: scoreFieldId,
      expectedType: "number",
      operator: "between",
      value: { min: 10, max: 50 },
    },
  ]);
});

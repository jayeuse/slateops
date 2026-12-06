import { expect, test } from "@playwright/test";
import {
  listOpenViewDataSourceFields,
  queryOpenViewRecords,
  type OpenViewQueryDefinition,
} from "../../../src/components/systems/openview/adapters/views-api";
import {
  fieldSchema,
  recordSchema,
} from "../../../src/components/systems/openview/adapters/views-schemas";
import { queryOpenViewWindowRecords } from "../../../src/components/systems/openview/adapters/window-api";
import { queryOpenViewGroupedRecords } from "../../../src/components/systems/openview/adapters/analytics-api";
import { listOpenViewReports } from "../../../src/components/systems/openview/adapters/reports-api";
import {
  chartConfigInputSchema,
  wireAggregateConfigSchema,
} from "../../../src/components/systems/openview/adapters/dashboard-widget-config";
import { wirePagination } from "../../helpers/pagination";
import { emptyQuery, emptyWireQuery } from "../../helpers/query-definitions";
import { wireField, wireRecord } from "../../helpers/wire";
import { installSyncFetch as installFetch } from "../helpers/fake-fetch";

// A field may be calculated (D6, AC-3): its value comes from a formula, it
// carries the department that added it, and every record response says its
// values separately from `data`. Every wire schema that spells the field type
// or the record shape must accept the new type and keys, and must keep
// refusing anything else.

const departmentId = "00000000-0000-4000-8000-000000000b02";
const moduleId = "00000000-0000-4000-8000-000000000b03";
const nameId = "00000000-0000-4000-8000-000000000b04";
const salaryId = "00000000-0000-4000-8000-000000000b05";
const taxId = "00000000-0000-4000-8000-000000000b06";
const takeHomeId = "00000000-0000-4000-8000-000000000b07";
const statusId = "00000000-0000-4000-8000-000000000b08";
const dueDateId = "00000000-0000-4000-8000-000000000b0b";
const recordId = "00000000-0000-4000-8000-000000000b09";
const reportId = "00000000-0000-4000-8000-000000000b0a";
const timestamp = "2026-12-06T08:00:00Z";

const formulaConfig = {
  expression: "{Salary} - {Tax}",
  kind: "formula",
  result_type: "decimal",
  repair: null,
};

const definition: OpenViewQueryDefinition = emptyQuery({
  columns: [
    { fieldId: nameId, expectedType: "text" },
    { fieldId: takeHomeId, expectedType: "calculated" },
  ],
  filters: [
    {
      fieldId: takeHomeId,
      expectedType: "calculated",
      operator: "eq",
      value: "17750",
    },
  ],
  sort: [{ fieldId: takeHomeId, expectedType: "calculated", direction: "asc" }],
});

const calculatedRecord = (data: Record<string, unknown>) =>
  wireRecord({
    id: recordId,
    module_id: moduleId,
    data,
    calculated: { [takeHomeId]: "17750" },
    guard_warnings: [],
    created_at: timestamp,
    updated_at: timestamp,
  });

test("D6/AC-3 the field catalog accepts a calculated field with its formula config and adding department", async () => {
  const calculated = wireField({
    id: takeHomeId,
    module_id: moduleId,
    name: "Take-home pay",
    type: "calculated",
    position: 3,
    config: formulaConfig,
    added_by_department_id: departmentId,
  });
  const mock = installFetch(() =>
    Response.json({
      items: [calculated],
      pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
    }),
  );
  try {
    const page = await listOpenViewDataSourceFields(moduleId);
    const field = page.items[0];
    expect(field).toMatchObject({
      id: takeHomeId,
      moduleId,
      name: "Take-home pay",
      type: "calculated",
      config: formulaConfig,
    });
    // The provenance survives under whichever name the catalog gives it.
    const raw = field as unknown as Record<string, unknown>;
    expect(raw.addedByDepartmentId ?? raw.added_by_department_id).toBe(
      departmentId,
    );
  } finally {
    mock.restore();
  }
});

test("D6/AC-3 a record query, its sort and its filter may name a calculated column, and the response carries calculated values and guard warnings", async () => {
  const mock = installFetch(() =>
    Response.json({
      items: [
        calculatedRecord({
          [nameId]: "Lina Ford",
          [salaryId]: 23000,
          [taxId]: 5250,
        }),
      ],
      pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
    }),
  );
  try {
    const page = await queryOpenViewRecords({
      moduleId,
      definition,
      limit: 25,
      offset: 0,
    });
    const record = page.items[0];
    expect(record.data).toEqual({
      [nameId]: "Lina Ford",
      [salaryId]: 23000,
      [taxId]: 5250,
    });
    expect(Object.keys(record.data)).not.toContain(takeHomeId);
    const raw = record as unknown as Record<string, unknown>;
    expect(raw.calculated).toEqual({ [takeHomeId]: "17750" });
    expect(raw.guardWarnings ?? raw.guard_warnings).toEqual([]);
  } finally {
    mock.restore();
  }
});

test("D6 an unknown field type and an unknown record key are still refused", () => {
  const unknownType = fieldSchema.safeParse({
    id: takeHomeId,
    module_id: moduleId,
    name: "Remaining",
    type: "rollup",
    required: false,
    position: 0,
    config: {},
  });
  expect(unknownType.success).toBe(false);

  const unknownRecordKey = recordSchema.safeParse({
    id: recordId,
    module_id: moduleId,
    data: {},
    calculated: {},
    display_values: {},
    guard_warnings: [],
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    mystery_key: true,
  });
  expect(unknownRecordKey.success).toBe(false);
});

test("D6 a calendar window response accepts calculated values and guard warnings", async () => {
  const mock = installFetch(() =>
    Response.json({
      items: [calculatedRecord({ [dueDateId]: "2026-12-06" })],
      pagination: wirePagination({ limit: 10, count: 1, total: 1 }),
      timezone: null,
    }),
  );
  try {
    const result = await queryOpenViewWindowRecords({
      moduleId,
      definition: emptyQuery({
        columns: [{ fieldId: dueDateId, expectedType: "date" }],
      }),
      mode: "calendar",
      scope: "window",
      dateField: { fieldId: dueDateId, expectedType: "date" },
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
      limit: 10,
      offset: 0,
    });
    expect(result.items).toHaveLength(1);
  } finally {
    mock.restore();
  }
});

test("D6 a grouped record response accepts calculated values and guard warnings", async () => {
  const mock = installFetch(() =>
    Response.json({
      items: [calculatedRecord({ [nameId]: "Lina Ford" })],
      pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      groups: [{ value: "active", label: "Active", count: 1 }],
      group_pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      selected_group: { kind: "value", value: "active" },
    }),
  );
  try {
    const result = await queryOpenViewGroupedRecords({
      moduleId,
      definition: emptyQuery({
        columns: [{ fieldId: nameId, expectedType: "text" }],
      }),
      groupBy: { fieldId: statusId, expectedType: "select" },
      selectedGroup: { kind: "value", value: "active" },
    });
    expect(result.items).toHaveLength(1);
  } finally {
    mock.restore();
  }
});

test("D6 a saved Report recipe and a Dashboard widget config accept a calculated field reference", async () => {
  const mock = installFetch(() =>
    Response.json({
      items: [
        {
          id: reportId,
          module_id: moduleId,
          name: "Paylist totals",
          subtitle: null,
          revision: 1,
          recipe: {
            version: 1,
            fields: [
              { field_id: nameId, expected_type: "text" },
              { field_id: takeHomeId, expected_type: "calculated" },
            ],
            filters: [],
            logic: "and",
            sorts: [],
            group_by: null,
            include_row_count: false,
          },
          is_deleted: false,
          created_at: timestamp,
          updated_at: timestamp,
        },
      ],
      pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
    }),
  );
  try {
    const reports = await listOpenViewReports({ moduleId });
    expect(reports.items[0]?.recipe.fields).toEqual([
      { fieldId: nameId, expectedType: "text" },
      { fieldId: takeHomeId, expectedType: "calculated" },
    ]);
  } finally {
    mock.restore();
  }

  const chart = chartConfigInputSchema.safeParse({
    version: 1,
    chartType: "bar",
    query: {
      mode: "groups",
      moduleId,
      definition,
      aggregation: "count",
      dimension: { fieldId: takeHomeId, expectedType: "calculated" },
    },
  });
  expect(chart.success).toBe(true);

  const stored = wireAggregateConfigSchema.safeParse({
    version: 1,
    query: {
      mode: "groups",
      module_id: moduleId,
      definition: emptyWireQuery(),
      aggregation: "count",
      measure: null,
      dimension: { field_id: takeHomeId, expected_type: "calculated" },
    },
  });
  expect(stored.success).toBe(true);
});

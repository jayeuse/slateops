import { expect, test } from "@playwright/test";
import {
  queryOpenViewAggregateSnapshot,
  type OpenViewAggregateSnapshotRequest,
} from "../../../src/components/systems/openview/adapters/analytics-api";
import { checkCalculatedField } from "../../../src/components/systems/openview/adapters/calculated-fields-api";
import {
  aggregateConfigInputSchema,
  wireAggregateConfigSchema,
} from "../../../src/components/systems/openview/adapters/dashboard-widget-config";
import { getOpenViewReport } from "../../../src/components/systems/openview/adapters/reports-api";
import { wireQueryDefinitionSchema } from "../../../src/components/systems/openview/adapters/views-schemas";
import { queryOpenViewWindowRecords } from "../../../src/components/systems/openview/adapters/window-api";
import { wirePagination } from "../../helpers/pagination";
import { emptyQuery, emptyWireQuery } from "../../helpers/query-definitions";
import { wireBucket } from "../../helpers/wire";
import { installSyncFetch } from "../helpers/fake-fetch";

// Views, Reports, Dashboard widgets, aggregates and calculated fields read the
// same field types, field references, measures and date windows.

const moduleId = "00000000-0000-4000-8000-000000000201";
const fieldId = "00000000-0000-4000-8000-000000000202";
const reportId = "00000000-0000-4000-8000-000000000203";
const timestamp = "2026-09-23T00:00:00Z";

async function accepts(read: () => unknown): Promise<boolean> {
  try {
    await read();
    return true;
  } catch {
    return false;
  }
}

async function answered(reply: unknown, read: () => Promise<unknown>) {
  const mock = installSyncFetch(() => Response.json(reply));
  try {
    return await accepts(read);
  } finally {
    mock.restore();
  }
}

const snapshotReply = {
  items: [wireBucket({ key: "a", value: "1", record_count: 1 })],
  pagination: wirePagination({ limit: 10_000, count: 1, total: 1 }),
};

function aggregate(extra: Record<string, unknown>) {
  return answered(snapshotReply, () =>
    queryOpenViewAggregateSnapshot({
      mode: "groups",
      moduleId,
      definition: emptyQuery(),
      aggregation: "count",
      dimension: { fieldId, expectedType: "select" },
      ...extra,
    } as OpenViewAggregateSnapshotRequest),
  );
}

function widgetInput(extra: Record<string, unknown>) {
  return accepts(() =>
    aggregateConfigInputSchema.parse({
      version: 1,
      query: {
        mode: "groups",
        moduleId,
        definition: emptyQuery(),
        aggregation: "count",
        dimension: { fieldId, expectedType: "select" },
        ...extra,
      },
    }),
  );
}

function storedWidget(extra: Record<string, unknown>) {
  return accepts(() =>
    wireAggregateConfigSchema.parse({
      version: 1,
      query: {
        mode: "groups",
        module_id: moduleId,
        definition: emptyWireQuery(),
        aggregation: "count",
        measure: null,
        dimension: { field_id: fieldId, expected_type: "select" },
        ...extra,
      },
    }),
  );
}

for (const row of [
  { type: "text", known: true },
  { type: "long_text", known: true },
  { type: "email", known: true },
  { type: "url", known: true },
  { type: "number", known: true },
  { type: "decimal", known: true },
  { type: "int", known: true },
  { type: "boolean", known: true },
  { type: "date", known: true },
  { type: "datetime", known: true },
  { type: "select", known: true },
  { type: "user", known: true },
  { type: "calculated", known: true },
  { type: "relationship", known: false },
])
  test(`the field type ${row.type} is ${row.known ? "read" : "refused"} by every OpenView format`, async () => {
    const wireField = { field_id: fieldId, expected_type: row.type };
    const field = { fieldId, expectedType: row.type };
    const report = {
      id: reportId,
      module_id: moduleId,
      name: "Active work",
      subtitle: null,
      revision: 1,
      recipe: {
        version: 1,
        fields: [wireField],
        filters: [{ ...wireField, operator: "not_empty", value: null }],
        logic: "and",
        sorts: [{ ...wireField, direction: "asc" }],
        group_by: wireField,
        include_row_count: false,
      },
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    };
    const check = {
      expression: "{A}",
      kind: "formula",
      result_type: row.type,
    };
    expect({
      view: await accepts(() =>
        wireQueryDefinitionSchema.parse(
          emptyWireQuery({
            columns: [wireField],
            filters: [{ ...wireField, operator: "not_empty", value: null }],
            sort: [{ ...wireField, direction: "asc" }],
          } as Parameters<typeof emptyWireQuery>[0]),
        ),
      ),
      report: await answered(report, () => getOpenViewReport(reportId)),
      storedWidget: await storedWidget({ dimension: wireField }),
      widget: await widgetInput({ dimension: field }),
      aggregate: await aggregate({ dimension: field }),
      calculated: await answered(check, () =>
        checkCalculatedField({ moduleId, expression: "{A}" }),
      ),
    }).toEqual({
      view: row.known,
      report: row.known,
      storedWidget: row.known,
      widget: row.known,
      aggregate: row.known,
      calculated: row.known,
    });
  });

for (const row of [
  { name: "a count", aggregation: "count", type: null, valid: true },
  {
    name: "a count with a field",
    aggregation: "count",
    type: "int",
    valid: false,
  },
  { name: "a sum with no field", aggregation: "sum", type: null, valid: false },
  { name: "a sum of text", aggregation: "sum", type: "text", valid: false },
  {
    name: "a sum of a number",
    aggregation: "sum",
    type: "number",
    valid: true,
  },
  {
    name: "a maximum of a decimal",
    aggregation: "max",
    type: "decimal",
    valid: true,
  },
  {
    name: "an average of an integer",
    aggregation: "average",
    type: "int",
    valid: true,
  },
  {
    name: "a distinct count of text",
    aggregation: "distinct",
    type: "text",
    valid: true,
  },
  {
    name: "a distinct count with no field",
    aggregation: "distinct",
    type: null,
    valid: false,
  },
])
  test(`${row.name} is ${row.valid ? "accepted" : "refused"} for a widget and an aggregate`, async () => {
    const input = {
      aggregation: row.aggregation,
      ...(row.type ? { measure: { fieldId, expectedType: row.type } } : {}),
    };
    expect({
      storedWidget: await storedWidget({
        aggregation: row.aggregation,
        measure: row.type
          ? { field_id: fieldId, expected_type: row.type }
          : null,
      }),
      widget: await widgetInput(input),
      aggregate: await aggregate(input),
    }).toEqual({
      storedWidget: row.valid,
      widget: row.valid,
      aggregate: row.valid,
    });
  });

for (const row of [
  { name: "one day", to: "2024-01-01", valid: true },
  { name: "366 days", to: "2024-12-31", valid: true },
  { name: "367 days", to: "2025-01-01", valid: false },
  { name: "an end before its start", to: "2023-12-31", valid: false },
])
  test(`a date window of ${row.name} is ${row.valid ? "accepted" : "refused"} for a widget, an aggregate and a calendar`, async () => {
    const window = { fromDate: "2024-01-01", toDate: row.to };
    const dateField = { fieldId, expectedType: "date" as const };
    expect({
      storedWidget: await storedWidget({
        date_field: { field_id: fieldId, expected_type: "date" },
        from_date: window.fromDate,
        to_date: window.toDate,
      }),
      widget: await widgetInput({ dateField, ...window }),
      aggregate: await aggregate({ dateField, ...window }),
      calendar: await answered(
        {
          items: [],
          pagination: wirePagination({ limit: 25, count: 0, total: 0 }),
          timezone: null,
        },
        () =>
          queryOpenViewWindowRecords({
            moduleId,
            definition: emptyQuery(),
            mode: "calendar",
            scope: "window",
            dateField,
            ...window,
          }),
      ),
    }).toEqual({
      storedWidget: row.valid,
      widget: row.valid,
      aggregate: row.valid,
      calendar: row.valid,
    });
  });

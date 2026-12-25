import { expect, test } from "@playwright/test";

import {
  batchUpdateOpenViewRecords,
  type RecordBatchResult,
} from "../../../src/components/systems/openview/adapters/record-batch-api";
import type {
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-api";
import {
  changeItems,
  changeOptions,
  filterByCondition,
  finalChangeLabel,
  headerSelectionState,
  replacedByShowOnly,
  runListChange,
  selectedOnPage,
  selectionLabel,
  showOnlyOffered,
  toggleAllRows,
  toggleRow,
  undoSent,
  type SentRecord,
} from "../../../src/components/systems/openview/domain/record-batch-change";
import {
  recordMenu,
  type RecordMenuContext,
} from "../../../src/components/systems/openview/domain/record-menu";
import { shouldUseNativeContextMenu } from "../../../src/lib/context-menu-guard";
import { ApiContractError, ApiError } from "../../../src/lib/api";

// List actions of the OpenView table (candidates 1 and 5 of
// docs/specs/subtle-interactions.md): when "Show only" is offered, which
// values a field changes to, which rows a change sends, the selection rules,
// the page status words, and the Undo items.

const moduleId = "00000000-0000-4000-8000-000000000901";
const statusId = "00000000-0000-4000-8000-000000000911";
const paidId = "00000000-0000-4000-8000-000000000912";
const nameId = "00000000-0000-4000-8000-000000000913";
const ownerId = "00000000-0000-4000-8000-000000000914";
const rowId = (index: number) =>
  `00000000-0000-4000-8000-${String(920 + index).padStart(12, "0")}`;

function field(
  id: string,
  name: string,
  type: string,
  extra: Partial<OpenViewDataSourceField> = {},
): OpenViewDataSourceField {
  return {
    id,
    name,
    type,
    required: false,
    position: 0,
    config: {},
    ...extra,
  } as OpenViewDataSourceField;
}

const statusOptions = {
  options: [
    { id: "active", label: "Active" },
    { id: "former", label: "Former" },
  ],
};
const status = field(statusId, "Status", "select", {
  required: true,
  config: statusOptions,
});
const optionalStatus = field(statusId, "Status", "select", {
  config: statusOptions,
});
const paid = field(paidId, "Paid", "boolean");
const fields = [
  status,
  paid,
  field(nameId, "Name", "text"),
  field(ownerId, "Owner", "user"),
];

function row(
  index: number,
  data: Record<string, unknown>,
  updatedAt = `2026-11-13T08:0${index}:00Z`,
): OpenViewRecord {
  return {
    id: rowId(index),
    moduleId,
    data,
    displayValues: {},
    createdAt: "2026-11-01T08:00:00Z",
    updatedAt,
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
  };
}

type Filter = OpenViewQueryDefinition["filters"][number];
const eq = (fieldId: string, value: unknown): Filter =>
  ({ fieldId, expectedType: "select", operator: "eq", value }) as Filter;

test("SI-C1.5 Show only is offered under All conditions only, and not for the condition already applied", () => {
  const cases: {
    case: string;
    logic: "and" | "or";
    filters: Filter[];
    value: unknown;
    offered: boolean;
  }[] = [
    {
      case: "no condition",
      logic: "and",
      filters: [],
      value: "former",
      offered: true,
    },
    {
      case: "All conditions, another field",
      logic: "and",
      filters: [eq(nameId, "Pump")],
      value: "former",
      offered: true,
    },
    {
      case: "All conditions, another value on the field",
      logic: "and",
      filters: [eq(statusId, "active")],
      value: "former",
      offered: true,
    },
    {
      case: "the same condition is applied",
      logic: "and",
      filters: [eq(statusId, "former")],
      value: "former",
      offered: false,
    },
    {
      case: "Any condition with one applied condition",
      logic: "or",
      filters: [eq(nameId, "Pump")],
      value: "former",
      offered: false,
    },
    {
      case: "Any condition with two applied conditions",
      logic: "or",
      filters: [eq(nameId, "Pump"), eq(statusId, "active")],
      value: "former",
      offered: false,
    },
    {
      case: "Any condition whose only row is unfinished",
      logic: "or",
      filters: [eq(nameId, "")],
      value: "former",
      offered: true,
    },
    {
      case: "an empty value",
      logic: "and",
      filters: [],
      value: null,
      offered: false,
    },
  ];
  for (const item of cases)
    expect(
      showOnlyOffered(
        { logic: item.logic, filters: item.filters },
        statusId,
        item.value,
      ),
      item.case,
    ).toBe(item.offered);
});

test("DR-SI-1.4 Show only replaces every applied condition on its field and keeps the rest", () => {
  const cases: { case: string; filter: Filter; replaced: boolean }[] = [
    { case: "is Active", filter: eq(statusId, "active"), replaced: true },
    {
      case: "is not Prospect",
      filter: { ...eq(statusId, "prospect"), operator: "neq" } as Filter,
      replaced: true,
    },
    { case: "an unfinished row", filter: eq(statusId, ""), replaced: false },
    { case: "another field", filter: eq(nameId, "Pump"), replaced: false },
  ];
  for (const item of cases)
    expect(replacedByShowOnly(item.filter, statusId), item.case).toBe(
      item.replaced,
    );
});

test("SI-C1.13 a required Choice list offers no None, an optional one offers None last, a Checkbox On and Off", () => {
  expect(changeOptions(status)).toEqual([
    { value: "active", label: "Active" },
    { value: "former", label: "Former" },
  ]);
  expect(changeOptions(optionalStatus)).toEqual([
    { value: "active", label: "Active" },
    { value: "former", label: "Former" },
    { value: null, label: "None" },
  ]);
  expect(changeOptions(paid)).toEqual([
    { value: true, label: "On" },
    { value: false, label: "Off" },
  ]);
});

test("SI-C1.13 a pick of the value a record holds sends nothing; another value sends the row's revision", () => {
  const former = row(1, { [statusId]: "former" });
  const blank = row(2, { [statusId]: "" });
  expect(changeItems([former], statusId, "former")).toEqual([]);
  // A stored empty value already is "None".
  expect(changeItems([blank], statusId, null)).toEqual([]);
  expect(changeItems([former], statusId, "active")).toEqual([
    {
      recordId: rowId(1),
      revision: "2026-11-13T08:01:00Z",
      fieldId: statusId,
      value: "active",
    },
  ]);
});

test("SI-C5.2 the final action counts only the rows that change, and SI-5.5 caps a request at 100", () => {
  const rows = Array.from({ length: 10 }, (_, index) =>
    row(index, { [statusId]: index < 2 ? "former" : "active" }),
  );
  expect(changeItems(rows, statusId, "former")).toHaveLength(8);
  const cases = [
    {
      input: { selected: 10, picked: false, changing: 0 },
      label: { label: "Change records", reason: "Choose a value first." },
    },
    {
      input: { selected: 10, picked: true, changing: 8 },
      label: { label: "Change 8 records", reason: null },
    },
    {
      input: { selected: 10, picked: true, changing: 1 },
      label: { label: "Change 1 record", reason: null },
    },
    // TASK-0061 rules 2 and 6: a blocked button keeps its action label and
    // says why in its reason.
    {
      input: { selected: 10, picked: true, changing: 0 },
      label: {
        label: "Change records",
        reason: "All 10 already have this value.",
      },
    },
    {
      input: { selected: 101, picked: true, changing: 101 },
      label: {
        label: "Change records",
        reason: "Select at most 100 records.",
      },
    },
  ];
  for (const item of cases)
    expect(finalChangeLabel(item.input), JSON.stringify(item.input)).toEqual(
      item.label,
    );
});

test("SI-C5.1 a click toggles one row, Shift-click selects the range, and the header selects the page", () => {
  const page = [rowId(1), rowId(2), rowId(3), rowId(4)];
  const first = toggleRow({ ids: [], anchor: null }, page, rowId(1), false);
  expect(first).toEqual({ ids: [rowId(1)], anchor: rowId(1) });
  const range = toggleRow(first, page, rowId(4), true);
  expect(range.ids).toEqual(page);
  expect(toggleRow(range, page, rowId(2), false).ids).toEqual([
    rowId(1),
    rowId(3),
    rowId(4),
  ]);
  expect(toggleAllRows({ ids: [rowId(2)], anchor: null }, page).ids).toEqual(
    page,
  );
  expect(toggleAllRows({ ids: page, anchor: null }, page).ids).toEqual([]);
  // DR-SI-5.10: a re-read keeps only the selected rows still on the page.
  expect(
    selectedOnPage({ ids: [rowId(1), rowId(9)], anchor: null }, page),
  ).toEqual([rowId(1)]);
  // DR-SI-5.1: a row with no title still has a named box.
  expect(selectionLabel("Ana Cruz")).toBe("Select Ana Cruz");
  expect(selectionLabel("—")).toBe("Select record");
  expect(selectionLabel("")).toBe("Select record");
  expect(selectionLabel(undefined)).toBe("Select record");
  expect(headerSelectionState(0, 4)).toBe("none");
  expect(headerSelectionState(2, 4)).toBe("some");
  expect(headerSelectionState(4, 4)).toBe("all");
});

const sentRows: SentRecord[] = [
  { recordId: rowId(1), title: "Ana Cruz", previous: "active" },
  { recordId: rowId(2), title: "Ben Ortiz", previous: "active" },
  { recordId: rowId(3), title: "Chen Wu", previous: "active" },
  { recordId: rowId(4), title: "Dana Lim", previous: "active" },
  { recordId: rowId(5), title: "Eli Park", previous: "active" },
];

function updated(index: number, updatedAt: string): RecordBatchResult {
  return {
    status: "updated",
    recordId: rowId(index),
    record: row(index, { [statusId]: "former" }, updatedAt),
  };
}

const mixedResults: RecordBatchResult[] = [
  updated(1, "2026-11-13T09:01:00Z"),
  updated(2, "2026-11-13T09:02:00Z"),
  { status: "stale", recordId: rowId(3) },
  { status: "forbidden", recordId: rowId(4) },
  {
    status: "invalid",
    recordId: rowId(5),
    errors: [
      {
        code: "invalid_user",
        fieldId: ownerId,
        message: "Choose a person who can read this module",
      },
    ],
    truncated: false,
  },
];

function change(options: {
  results?: RecordBatchResult[];
  error?: unknown;
  scope: "cell" | "selection";
  undo?: boolean;
  sent?: SentRecord[];
  value?: unknown;
}) {
  const sent = options.sent ?? sentRows;
  return runListChange({
    field: status,
    fields,
    sent,
    items: sent.map((record) => ({
      recordId: record.recordId,
      revision: "2026-11-13T08:00:00Z",
      fieldId: statusId,
      value: options.value ?? "former",
    })),
    scope: options.scope,
    undo: options.undo ?? false,
    send: async () => {
      if (options.error) throw options.error;
      return options.results ?? [];
    },
  });
}

test("SI-C5.6 Undo covers only the updated records, each with its previous value and the revision the change returned", async () => {
  const outcome = await change({ results: mixedResults, scope: "selection" });
  expect(outcome.notice.undo?.items).toEqual([
    {
      recordId: rowId(1),
      revision: "2026-11-13T09:01:00Z",
      fieldId: statusId,
      value: "active",
    },
    {
      recordId: rowId(2),
      revision: "2026-11-13T09:02:00Z",
      fieldId: statusId,
      value: "active",
    },
  ]);
  expect(outcome.updated.map((record) => record.id)).toEqual([
    rowId(1),
    rowId(2),
  ]);
  expect(outcome.readAgain).toBe(true);
  // The Undo's own request names the two records by their titles.
  expect(undoSent(outcome.notice.undo!).map((record) => record.title)).toEqual([
    "Ana Cruz",
    "Ben Ortiz",
  ]);
});

test("DR-SI-5.8 a bulk change names how many changed and lists each record that did not, with its reason", async () => {
  const partial = await change({ results: mixedResults, scope: "selection" });
  expect(partial.notice).toMatchObject({
    message: "Status changed on 2 records.",
    notChangedLabel: "3 not changed",
    notChanged: [
      { recordId: rowId(3), title: "Chen Wu", reason: "Someone changed it" },
      { recordId: rowId(4), title: "Dana Lim", reason: "You cannot change it" },
      {
        recordId: rowId(5),
        title: "Eli Park",
        reason: "Not valid: Owner: Choose a person who can read this module.",
      },
    ],
  });

  const cases: {
    case: string;
    results?: RecordBatchResult[];
    error?: unknown;
    message: string;
    label: string | null;
    reference?: string;
    undo: boolean;
    readAgain: boolean;
  }[] = [
    {
      case: "all updated",
      results: [1, 2, 3, 4, 5].map((index) =>
        updated(index, "2026-11-13T09:00:00Z"),
      ),
      message: "Status changed on 5 records.",
      label: null,
      undo: true,
      readAgain: false,
    },
    {
      case: "none updated",
      results: sentRows.map((record) => ({
        status: "stale" as const,
        recordId: record.recordId,
      })),
      message: "No records changed.",
      label: "5 not changed",
      undo: false,
      readAgain: true,
    },
    {
      case: "a request failure",
      error: new ApiError(
        500,
        "Internal error",
        undefined,
        undefined,
        undefined,
        "req-500",
      ),
      message: "No records changed. Try again.",
      label: null,
      reference: "req-500",
      undo: false,
      readAgain: false,
    },
    {
      case: "an unconfirmed outcome (N-1)",
      error: new ApiError(503, "Batch outcome could not be confirmed"),
      message: "The result could not be confirmed.",
      label: null,
      undo: false,
      readAgain: true,
    },
  ];
  for (const item of cases) {
    const outcome = await change({
      results: item.results,
      error: item.error,
      scope: "selection",
    });
    expect(outcome.notice.message, item.case).toBe(item.message);
    expect(outcome.notice.notChangedLabel, item.case).toBe(item.label);
    expect(outcome.notice.reference, item.case).toBe(item.reference);
    expect(outcome.notice.undo !== null, item.case).toBe(item.undo);
    expect(outcome.readAgain, item.case).toBe(item.readAgain);
  }
});

test("DR-SI-1.9 a cell change reports in the Status words, and a refusal offers no Undo", async () => {
  const one = [sentRows[0]];
  const cases: {
    case: string;
    results?: RecordBatchResult[];
    error?: unknown;
    message: string;
    reference?: string;
    undo: boolean;
  }[] = [
    {
      case: "updated",
      results: [updated(1, "2026-11-13T09:01:00Z")],
      message: "Status changed to Former.",
      undo: true,
    },
    {
      case: "stale",
      results: [{ status: "stale", recordId: rowId(1) }],
      message:
        "Status not changed. Someone changed this record; it shows their value now.",
      undo: false,
    },
    {
      case: "forbidden",
      results: [{ status: "forbidden", recordId: rowId(1) }],
      message: "Status not changed. You cannot change this record.",
      undo: false,
    },
    {
      case: "invalid on another field (N-8)",
      results: [
        { ...mixedResults[4], recordId: rowId(1) } as RecordBatchResult,
      ],
      message:
        "Status not changed. Owner: Choose a person who can read this module.",
      undo: false,
    },
    {
      case: "a request failure",
      error: new ApiError(
        502,
        "Bad gateway",
        undefined,
        undefined,
        undefined,
        "req-502",
      ),
      message: "Status not changed. Try again.",
      reference: "req-502",
      undo: false,
    },
    {
      case: "an unconfirmed outcome (N-1)",
      error: new ApiError(503, "Batch outcome could not be confirmed"),
      message: "The result could not be confirmed.",
      undo: false,
    },
  ];
  for (const item of cases) {
    const outcome = await change({
      results: item.results,
      error: item.error,
      scope: "cell",
      sent: one,
    });
    expect(outcome.notice.message, item.case).toBe(item.message);
    expect(outcome.notice.reference, item.case).toBe(item.reference);
    expect(outcome.notice.undo !== null, item.case).toBe(item.undo);
  }
});

test("DR-SI-1.8 and DR-SI-5.9 an Undo reports what went back, offers no further Undo, and a failed request keeps the offer", async () => {
  const cell = await change({
    results: [updated(1, "2026-11-13T09:05:00Z")],
    scope: "cell",
    undo: true,
    sent: [sentRows[0]],
    value: "active",
  });
  expect(cell.notice.message).toBe("Status changed back to Active.");
  expect(cell.notice.undo).toBeNull();

  const cellConflict = await change({
    results: [{ status: "stale", recordId: rowId(1) }],
    scope: "cell",
    undo: true,
    sent: [sentRows[0]],
    value: "active",
  });
  expect(cellConflict.notice.message).toBe(
    "Not undone. Someone changed this record after you.",
  );
  expect(cellConflict.readAgain).toBe(true);

  const back = await change({
    results: [1, 2, 3, 4, 5].map((index) =>
      updated(index, "2026-11-13T09:00:00Z"),
    ),
    scope: "selection",
    undo: true,
  });
  expect(back.notice.message).toBe("Status changed back on 5 records.");
  expect(back.notice.undo).toBeNull();

  const oneBack = await change({
    results: [updated(1, "2026-11-13T09:00:00Z")],
    scope: "selection",
    undo: true,
    sent: [sentRows[0]],
  });
  expect(oneBack.notice.message).toBe("Status changed back on 1 record.");

  const noneBack = await change({
    results: sentRows.map((record) => ({
      status: "stale" as const,
      recordId: record.recordId,
    })),
    scope: "selection",
    undo: true,
  });
  expect(noneBack.notice).toMatchObject({
    message: "No records changed back.",
    notChangedLabel: "5 not changed back",
  });
  expect(noneBack.notice.notChanged).toHaveLength(5);

  // DR-SI-1.8 with DR-SI-1.9: a refused cell Undo names the server's field.
  const cellRefusals: { results: RecordBatchResult[]; message: string }[] = [
    {
      results: [
        { ...mixedResults[4], recordId: rowId(1) } as RecordBatchResult,
      ],
      message: "Not undone. Owner: Choose a person who can read this module.",
    },
    {
      results: [{ status: "forbidden", recordId: rowId(1) }],
      message: "Not undone. You cannot change this record.",
    },
  ];
  for (const item of cellRefusals) {
    const refused = await change({
      results: item.results,
      scope: "cell",
      undo: true,
      sent: [sentRows[0]],
      value: "active",
    });
    expect(refused.notice.message).toBe(item.message);
    expect(refused.notice.undo).toBeNull();
  }

  const partBack = await change({
    results: [
      ...[1, 2, 3, 4].map((index) => updated(index, "2026-11-13T09:00:00Z")),
      { status: "stale", recordId: rowId(5) },
    ],
    scope: "selection",
    undo: true,
  });
  expect(partBack.notice).toMatchObject({
    message: "4 changed back.",
    notChangedLabel: "1 not changed back",
    notChanged: [
      { recordId: rowId(5), title: "Eli Park", reason: "Someone changed it" },
    ],
  });

  const failed = await change({
    error: new ApiError(
      500,
      "Internal error",
      undefined,
      undefined,
      undefined,
      "req-9",
    ),
    scope: "selection",
    undo: true,
  });
  expect(failed.notice.message).toBe("Not undone. Try again.");
  expect(failed.notice.reference).toBe("req-9");
  expect(failed.keepUndo).toBe(true);
});

/** Answers the next request with this JSON body; returns the restore. */
function answer(body: unknown) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(body)) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

const wireRow = (index: number) => ({
  id: rowId(index),
  module_id: moduleId,
  data: { [statusId]: "former" },
  calculated: {},
  display_values: {},
  guard_warnings: [],
  created_at: "2026-11-01T08:00:00Z",
  updated_at: "2026-11-13T09:00:00Z",
  deleted_at: null,
  is_deleted: false,
  performed_by: null,
});

test("FX-PD4-N1 a batch answer must hold exactly one known-shaped result per record sent", async () => {
  const items = [1, 2].map((index) => ({
    recordId: rowId(index),
    revision: "2026-11-13T08:00:00Z",
    fieldId: statusId,
    value: "former",
  }));
  const cases: { case: string; body: unknown }[] = [
    {
      case: "a result is missing",
      body: {
        results: [
          { status: "updated", record_id: rowId(1), record: wireRow(1) },
        ],
      },
    },
    {
      case: "a record the page did not send",
      body: {
        results: [
          { status: "stale", record_id: rowId(1) },
          { status: "stale", record_id: rowId(9) },
        ],
      },
    },
    {
      case: "one record answered twice",
      body: {
        results: [
          { status: "stale", record_id: rowId(1) },
          { status: "stale", record_id: rowId(1) },
        ],
      },
    },
    {
      case: "an unknown key on a result",
      body: {
        results: [
          { status: "stale", record_id: rowId(1), reason: "x" },
          { status: "stale", record_id: rowId(2) },
        ],
      },
    },
    {
      case: "an unknown key on the answer",
      body: {
        results: [
          { status: "forbidden", record_id: rowId(1) },
          { status: "forbidden", record_id: rowId(2) },
        ],
        partial: true,
      },
    },
  ];
  for (const item of cases) {
    const restore = answer(item.body);
    try {
      await expect(
        batchUpdateOpenViewRecords({ moduleId, items }),
        item.case,
      ).rejects.toBeInstanceOf(ApiContractError);
    } finally {
      restore();
    }
  }

  // The exact answer, in any order, parses.
  const restore = answer({
    results: [
      { status: "forbidden", record_id: rowId(2) },
      { status: "updated", record_id: rowId(1), record: wireRow(1) },
    ],
  });
  try {
    const results = await batchUpdateOpenViewRecords({ moduleId, items });
    expect(results.map((result) => [result.recordId, result.status])).toEqual([
      [rowId(2), "forbidden"],
      [rowId(1), "updated"],
    ]);
  } finally {
    restore();
  }
});

test("a cell value becomes a filter condition for its field type, or none when empty", () => {
  const numberField = field(paidId, "Amount", "number");
  const decimalField = field(paidId, "Rate", "decimal");
  const intField = field(paidId, "Count", "int");
  const dateField = field(paidId, "Due", "date");
  const datetimeField = field(paidId, "When", "datetime");
  const calculatedSelect = field(paidId, "Result", "calculated", {
    config: { result_type: "select" },
  });
  const ownerField = field(ownerId, "Owner", "user");
  expect(filterByCondition(status, "former")).toEqual({
    fieldId: statusId,
    expectedType: "select",
    operator: "eq",
    value: "former",
  });
  expect(
    filterByCondition(ownerField, "00000000-0000-4000-8000-000000000931"),
  ).toEqual({
    fieldId: ownerId,
    expectedType: "user",
    operator: "eq",
    value: "00000000-0000-4000-8000-000000000931",
  });
  expect(filterByCondition(paid, false)).toEqual({
    fieldId: paidId,
    expectedType: "boolean",
    operator: "eq",
    value: false,
  });
  expect(filterByCondition(fields[2]!, "Ana Cruz")).toEqual({
    fieldId: nameId,
    expectedType: "text",
    operator: "contains",
    value: "Ana Cruz",
  });
  expect(filterByCondition(numberField, 12)).toEqual({
    fieldId: paidId,
    expectedType: "number",
    operator: "eq",
    value: 12,
  });
  expect(filterByCondition(decimalField, "1250.50")).toEqual({
    fieldId: paidId,
    expectedType: "decimal",
    operator: "eq",
    value: "1250.50",
  });
  expect(filterByCondition(intField, 7)).toEqual({
    fieldId: paidId,
    expectedType: "int",
    operator: "eq",
    value: 7,
  });
  expect(filterByCondition(dateField, "2026-11-13")).toEqual({
    fieldId: paidId,
    expectedType: "date",
    operator: "eq",
    value: "2026-11-13",
  });
  expect(filterByCondition(datetimeField, "2026-11-13T08:00:00Z")).toBeNull();
  expect(filterByCondition(calculatedSelect, "former")).toBeNull();
  expect(
    filterByCondition(
      field(paidId, "Calc text", "calculated", {
        config: { kind: "formula", result_type: "text" },
      }),
      "Hi",
    ),
  ).toBeNull();
  expect(
    filterByCondition(
      field(paidId, "Calc number", "calculated", {
        config: { kind: "formula", result_type: "number" },
      }),
      12,
    ),
  ).toBeNull();
  expect(
    filterByCondition(
      field(paidId, "Calc flag", "calculated", {
        config: { kind: "formula", result_type: "boolean" },
      }),
      false,
    ),
  ).toBeNull();
  expect(
    filterByCondition(
      field(paidId, "Calc owner", "calculated", {
        config: { kind: "lookup", result_type: "user" },
      }),
      "00000000-0000-4000-8000-000000000931",
    ),
  ).toBeNull();
  expect(
    filterByCondition(
      field(paidId, "Calc date", "calculated", {
        config: { kind: "formula", result_type: "date" },
      }),
      "2026-11-13",
    ),
  ).toBeNull();
  for (const empty of [null, undefined, ""])
    expect(filterByCondition(status, empty)).toBeNull();
  expect(filterByCondition(intField, 2 ** 53)).toBeNull();
});

const maraId = "00000000-0000-4000-8000-000000000931";
const niaId = "00000000-0000-4000-8000-000000000932";
const people = [
  { id: maraId, displayName: "Mara Harbone", username: "mara" },
  { id: niaId, displayName: "Nia Cole", username: "nia" },
];
const nameField = fields[2]!;

function menuContext(
  overrides: Partial<RecordMenuContext> = {},
): RecordMenuContext {
  const record = row(1, {
    [nameId]: "Ana Cruz",
    [statusId]: "active",
    [paidId]: false,
    [ownerId]: maraId,
  });
  return {
    record,
    rows: [record],
    selected: false,
    value: { field: nameField!, text: "Ana Cruz", raw: "Ana Cruz" },
    fields,
    canWrite: true,
    people,
    peopleState: "ready",
    definition: { logic: "and", filters: [] },
    filterLimit: 10,
    busyReason: null,
    ...overrides,
  };
}

test("a writer's record menu lists the eight actions, with the field and person choices inside submenus", () => {
  const items = recordMenu(menuContext());
  expect(items.map((item) => [item.id, item.label, item.separated])).toEqual([
    ["open", "Open", false],
    ["open-new-tab", "Open in new tab", false],
    ["change-status", "Change status", false],
    ["assign-to", "Assign to", false],
    ["filter-by", 'Filter by "Ana Cruz"', false],
    ["copy-value", 'Copy "Ana Cruz"', false],
    ["copy-link", "Copy link", false],
    ["delete", "Delete", true],
  ]);
  expect(
    items
      .find((item) => item.id === "change-status")
      ?.options?.map(({ label, checked }) => [label, checked]),
  ).toEqual([
    ["Active", true],
    ["Former", false],
  ]);
  expect(
    items
      .find((item) => item.id === "assign-to")
      ?.options?.map(({ value, label, checked }) => [value, label, checked]),
  ).toEqual([
    [null, "No one", false],
    [maraId, "Mara Harbone", true],
    [niaId, "Nia Cole", false],
  ]);
  expect(items.every((item) => item.reason === null)).toBe(true);
});

test("a reader, a deleted record, an empty value and a selection get only their record menu actions", () => {
  expect(
    recordMenu(menuContext({ canWrite: false })).map((item) => item.label),
  ).toEqual([
    "Open",
    "Open in new tab",
    'Filter by "Ana Cruz"',
    'Copy "Ana Cruz"',
    "Copy link",
  ]);
  expect(
    recordMenu(
      menuContext({ record: { ...menuContext().record, isDeleted: true } }),
    ).map((item) => item.label),
  ).toEqual([
    "Open",
    "Open in new tab",
    'Filter by "Ana Cruz"',
    'Copy "Ana Cruz"',
    "Copy link",
  ]);
  expect(
    recordMenu(menuContext({ canWrite: false, value: null })).map(
      (item) => item.label,
    ),
  ).toEqual(["Open", "Open in new tab", "Copy link"]);
  const selected = recordMenu(
    menuContext({
      selected: true,
      rows: [row(1, {}), row(2, {}), row(3, {})],
    }),
  );
  expect(selected.map((item) => item.label)).toEqual([
    "Change status",
    "Assign to",
  ]);
  expect(
    selected.every(
      (item) =>
        item.separated === false &&
        item.options?.every((option) => option.checked === false),
    ),
  ).toBe(true);
  const overLimit = recordMenu(
    menuContext({
      selected: true,
      rows: Array.from({ length: 101 }, (_, index) => row(index, {})),
    }),
  );
  expect(overLimit.map((item) => item.reason)).toEqual([
    "Select at most 100 records.",
    "Select at most 100 records.",
  ]);
});

test("selected text, a link or an input keeps the browser's own menu", () => {
  const nativeTarget = {
    closest: (selector: string) => {
      expect(selector).toContain("a[href]");
      expect(selector).toContain("input");
      return {};
    },
  };
  const selection = {
    rangeCount: 1,
    isCollapsed: true,
    anchorNode: {},
    focusNode: {},
    toString: () => "",
    containsNode: () => false,
  };
  expect(shouldUseNativeContextMenu({ target: nativeTarget }, selection)).toBe(
    true,
  );

  const textNode = {};
  const textTarget = {
    closest: () => null,
    contains: (node: unknown) => node === textNode,
  };
  expect(
    shouldUseNativeContextMenu(
      { target: textTarget },
      {
        rangeCount: 1,
        isCollapsed: false,
        anchorNode: textNode,
        focusNode: textNode,
        toString: () => "Ana Cruz",
        containsNode: () => false,
      },
    ),
  ).toBe(true);

  expect(
    shouldUseNativeContextMenu(
      { target: { closest: () => null, contains: () => false } },
      {
        rangeCount: 1,
        isCollapsed: false,
        anchorNode: {},
        focusNode: {},
        toString: () => "Ana Cruz",
        containsNode: () => false,
      },
    ),
  ).toBe(false);
});

test("a calculated result type never becomes Change status or Assign to", () => {
  const calcSelect = field(nameId, "Result", "calculated", {
    config: { kind: "lookup", result_type: "select" },
  });
  const calcUser = field(paidId, "Person lookup", "calculated", {
    config: { kind: "lookup", result_type: "user" },
  });
  const calculatedOnly = recordMenu(
    menuContext({ fields: [calcSelect, calcUser, nameField] }),
  );
  expect(calculatedOnly.map((item) => item.id)).not.toContain("change-status");
  expect(calculatedOnly.map((item) => item.id)).not.toContain("assign-to");
  const withStored = recordMenu(
    menuContext({ fields: [calcSelect, calcUser, ...fields] }),
  );
  expect(
    withStored
      .find((item) => item.id === "change-status")
      ?.options?.map((option) => option.label),
  ).toEqual(["Active", "Former"]);
  expect(
    withStored
      .find((item) => item.id === "assign-to")
      ?.options?.map((option) => option.label),
  ).toEqual(["No one", "Mara Harbone", "Nia Cole"]);
});

test("a long cell value shortens only its menu label and keeps the filter value complete", () => {
  const longText = "A".repeat(41) + "B".repeat(30);
  const items = recordMenu(
    menuContext({
      value: { field: nameField, text: longText, raw: longText },
    }),
  );
  expect(items.find((item) => item.id === "filter-by")?.label).toBe(
    `Filter by "${"A".repeat(40)}…"`,
  );
  expect(items.find((item) => item.id === "copy-value")?.label).toBe(
    `Copy "${"A".repeat(40)}…"`,
  );
  expect(filterByCondition(nameField, longText)).toEqual({
    fieldId: nameId,
    expectedType: "text",
    operator: "contains",
    value: longText,
  });
});

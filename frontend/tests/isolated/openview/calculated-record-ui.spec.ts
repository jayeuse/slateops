import { expect, test } from "@playwright/test";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-api";
import {
  calculatedColumnMenuItems,
  LiveRecordResults,
} from "../../../src/components/systems/openview/components/live-record-results";
import { inPlaceMode } from "../../../src/components/systems/openview/domain/record-inplace-change";
import { LiveRecordInspector } from "../../../src/components/systems/openview/components/record-sheet";
import { staticMarkup } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000e01";
const recordId = "00000000-0000-4000-8000-000000000e02";
const nameId = "00000000-0000-4000-8000-000000000e03";
const salaryId = "00000000-0000-4000-8000-000000000e04";
const takeHomeId = "00000000-0000-4000-8000-000000000e05";
const bonusId = "00000000-0000-4000-8000-000000000e06";

const makeField = (
  id: string,
  name: string,
  type: OpenViewDataSourceField["type"],
  position: number,
  config: Record<string, unknown> = {},
): OpenViewDataSourceField => ({
  id,
  moduleId,
  name,
  type,
  required: false,
  position,
  config,
});

const employeeField = makeField(nameId, "Employee", "text", 0);
const salaryField = makeField(salaryId, "Salary", "number", 1);
const takeHomeField = makeField(takeHomeId, "Take-home pay", "calculated", 2, {
  expression: `{f:${salaryId}} - 5250`,
  kind: "formula",
  result_type: "decimal",
  repair: null,
});
const repairingField = makeField(bonusId, "Net bonus", "calculated", 3, {
  expression: "{f:missing}",
  kind: "formula",
  result_type: "decimal",
  repair: { reason: "field_closed", field_id: salaryId },
});

const sampleRecord = (
  calculated: Record<string, unknown> = { [takeHomeId]: "17750" },
): OpenViewRecord => ({
  id: recordId,
  moduleId,
  data: { [nameId]: "Lina Ford", [salaryId]: 23000 },
  displayValues: {},
  calculated,
  guardWarnings: [],
  createdAt: "2026-12-06T08:00:00Z",
  updatedAt: "2026-12-06T08:00:00Z",
  deletedAt: null,
  isDeleted: false,
  performedBy: null,
});

const presentation = {
  primaryFieldId: nameId,
  secondaryFieldId: null,
  cardSize: "comfortable" as const,
  wrap: false,
  density: "comfortable" as const,
};

function renderResults(
  overrides: Partial<Parameters<typeof LiveRecordResults>[0]> = {},
): string {
  const rows = overrides.page?.rows ?? [sampleRecord()];
  return staticMarkup(LiveRecordResults, {
    region: undefined,
    page: {
      rows,
      offset: 0,
      total: rows.length,
      hasMore: false,
      loading: false,
    },
    cardLayout: null,
    cardFields: [employeeField, salaryField, takeHomeField],
    tableFields: [employeeField, salaryField, takeHomeField],
    pinnedFieldId: null,
    presentation,
    pending: false,
    pageSize: 25,
    selectedId: null,
    onOpenRecord: () => undefined,
    onPageIndexChange: () => undefined,
    onPageSizeChange: () => undefined,
    ...overrides,
  });
}

function renderInspector(
  fields: readonly OpenViewDataSourceField[],
  record: OpenViewRecord = sampleRecord(),
): string {
  return staticMarkup(LiveRecordInspector, {
    region: undefined,
    actionsSlot: null,
    menuItems: null,
    record,
    recordLoading: false,
    recordError: "",
    recordErrorReference: undefined,
    inspectionLoading: false,
    inspectionError: "",
    fields,
    onRetryRecord: () => undefined,
  });
}

test("AC-U8d-1 manager sees + Calculated field header shortcut and column menu; non-manager sees neither", () => {
  const managerHtml = renderResults({
    onAddCalculated: () => undefined,
    onEditCalculated: () => undefined,
    onDeleteCalculated: () => undefined,
  });
  expect(managerHtml).toContain('aria-label="Add calculation"');
  expect(managerHtml).toContain(">+ Calculated field<");
  expect(managerHtml).toContain('aria-label="Take-home pay options"');
  // The "+ Calculated field" header sits after the last field column and before "Updated",
  // with a matching empty cell in each row.
  expect(managerHtml).toMatch(
    /aria-label="Add calculation"[\s\S]*<\/th><th[^>]*>Updated<\/th>/,
  );
  expect(managerHtml).toMatch(
    />17750<\/span><\/td><td[^>]*><\/td><td[^>]*>Date unavailable<\/td>/,
  );

  const nonManagerHtml = renderResults({
    onAddCalculated: null,
    onEditCalculated: null,
    onDeleteCalculated: null,
  });
  const nonManagerThead =
    nonManagerHtml.match(/<thead[\s\S]*?<\/thead>/)?.[0] ?? "";
  expect(nonManagerHtml).not.toContain("Add calculation");
  expect(nonManagerHtml).not.toContain("+ Calculated field");
  expect(nonManagerHtml).not.toContain("Take-home pay options");
  expect(nonManagerThead).not.toContain("disabled");
  expect(nonManagerHtml).toMatch(
    />17750<\/span><\/td><td[^>]*>Date unavailable<\/td>/,
  );
});

test("AC-U8d-1 header shortcut shows on an empty table for managers and never in card layouts", () => {
  const emptyTableHtml = renderResults({
    page: {
      rows: [],
      offset: 0,
      total: 0,
      hasMore: false,
      loading: false,
    },
    onAddCalculated: () => undefined,
    onEditCalculated: () => undefined,
    onDeleteCalculated: () => undefined,
  });
  expect(emptyTableHtml).toContain('aria-label="Add calculation"');
  expect(emptyTableHtml).toContain(">+ Calculated field<");

  for (const cardLayout of ["grid", "gallery"] as const) {
    const cardHtml = renderResults({
      cardLayout,
      onAddCalculated: () => undefined,
      onEditCalculated: () => undefined,
      onDeleteCalculated: () => undefined,
    });
    expect(cardHtml).not.toContain("Add calculation");
    expect(cardHtml).not.toContain("+ Calculated field");
    expect(cardHtml).not.toContain("Take-home pay options");
  }
});

test("AC-U8d-2 calculated column header shows calculator icon and Needs repair badge when in repair", () => {
  const normalNonManager = renderResults();
  expect(normalNonManager).toContain(">Take-home pay<");
  expect(normalNonManager).toContain('aria-label="Calculated"');
  expect(normalNonManager).not.toContain("Needs repair");
  // Stored columns stay plain text without a Calculated icon.
  expect(normalNonManager).toMatch(/<th[^>]*>Employee<\/th>/);

  const repairedNonManager = renderResults({
    tableFields: [employeeField, repairingField],
    page: {
      rows: [sampleRecord({ [bonusId]: "999" })],
      offset: 0,
      total: 1,
      hasMore: false,
      loading: false,
    },
  });
  expect(repairedNonManager).toContain(">Net bonus<");
  expect(repairedNonManager).toContain('aria-label="Calculated"');
  expect(repairedNonManager).toContain('data-slot="badge"');
  expect(repairedNonManager).toContain(">Needs repair<");

  const repairedManager = renderResults({
    tableFields: [employeeField, repairingField],
    page: {
      rows: [sampleRecord({ [bonusId]: "999" })],
      offset: 0,
      total: 1,
      hasMore: false,
      loading: false,
    },
    onAddCalculated: () => undefined,
    onEditCalculated: () => undefined,
    onDeleteCalculated: () => undefined,
  });
  expect(repairedManager).toContain('aria-label="Net bonus options"');
  expect(repairedManager).toContain('aria-label="Calculated"');
  expect(repairedManager).toContain(">Needs repair<");
});

test("AC-U8d-2 manager column menu items order Fix formula first when in repair", () => {
  expect(
    calculatedColumnMenuItems(takeHomeField, {
      canEdit: true,
      canDelete: true,
    }),
  ).toEqual([
    { kind: "edit", label: "Edit formula" },
    { kind: "delete", label: "Delete" },
  ]);
  expect(
    calculatedColumnMenuItems(repairingField, {
      canEdit: true,
      canDelete: true,
    }),
  ).toEqual([
    { kind: "edit", label: "Fix formula" },
    { kind: "delete", label: "Delete" },
  ]);
  expect(
    calculatedColumnMenuItems(repairingField, {
      canEdit: false,
      canDelete: true,
    }),
  ).toEqual([{ kind: "delete", label: "Delete" }]);
});

test("AC-U8d-3 empty and repaired calculated cells show — in table and card layouts", () => {
  const tableHtml = renderResults({
    tableFields: [employeeField, takeHomeField, repairingField],
    page: {
      rows: [sampleRecord({ [takeHomeId]: null, [bonusId]: "999" })],
      offset: 0,
      total: 1,
      hasMore: false,
      loading: false,
    },
  });
  expect(tableHtml).not.toContain("999");
  expect(tableHtml).toMatch(
    />—<\/span><\/td><td[^>]*><span[^>]*>—<\/span><\/td>/,
  );

  const cardHtml = renderResults({
    cardLayout: "grid",
    cardFields: [employeeField, takeHomeField, repairingField],
    page: {
      rows: [sampleRecord({ [takeHomeId]: null, [bonusId]: "999" })],
      offset: 0,
      total: 1,
      hasMore: false,
      loading: false,
    },
  });
  expect(cardHtml).not.toContain("999");
  expect(cardHtml).toMatch(/>Take-home pay<\/dt><dd[^>]*>—<\/dd>/);
  expect(cardHtml).toMatch(/>Net bonus<\/dt><dd[^>]*>—<\/dd>/);
});

test("AC-U8d-4 record details splits calculated fields into a second dl under Calculated", () => {
  const nullTakeHome = makeField(
    "00000000-0000-4000-8000-000000000e07",
    "Annual bonus",
    "calculated",
    4,
    {
      expression: "{f:missing2}",
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  );
  const html = renderInspector(
    [employeeField, salaryField, takeHomeField, nullTakeHome, repairingField],
    sampleRecord({ [takeHomeId]: "17750", [bonusId]: "999" }),
  );
  // Two <dl> elements: stored fields first, Calculated section second.
  const dlMatches = html.match(/<dl\b/g) ?? [];
  expect(dlMatches).toHaveLength(2);
  expect(html).toContain("<h3");
  expect(html).toContain(">Calculated</h3>");
  // Preserves sm grid stacking.
  expect(html).toContain("sm:grid-cols-[9rem_minmax(0,1fr)]");
  // Main <dl> holds stored fields only; second <dl> holds calculated rows.
  const [mainDl, calcSection] = html.split(">Calculated</h3>");
  expect(mainDl).toContain("Employee");
  expect(mainDl).toContain("Salary");
  expect(mainDl).not.toContain("Take-home pay");
  expect(mainDl).not.toContain("Net bonus");
  expect(calcSection).toContain(">Take-home pay</dt>");
  expect(calcSection).toContain(">17750<");
  expect(calcSection).toContain(">Annual bonus</dt>");
  expect(calcSection).toContain(">—<");
  expect(calcSection).toContain(">Net bonus</dt>");
  expect(calcSection).toContain(">Needs repair<");
  expect(calcSection).not.toContain("999");
});

test("AC-U8d-4 record details hides Calculated heading when module has no calculated fields", () => {
  const html = renderInspector([employeeField, salaryField]);
  expect(html.match(/<dl\b/g) ?? []).toHaveLength(1);
  expect(html).not.toContain("Calculated");
});

test("AC-U8d-4 record details still shows Calculated block when only calculated fields are present", () => {
  const html = renderInspector([takeHomeField]);
  expect(html.match(/<dl\b/g) ?? []).toHaveLength(1);
  expect(html).toContain(">Calculated</h3>");
  expect(html).toContain(">Take-home pay</dt>");
  expect(html).toContain(">17750<");
  expect(html).not.toContain("No readable fields in this view");
});

test("AC-U8d-5 calculated fields never get an in-place or table cell input control", () => {
  expect(
    inPlaceMode(takeHomeField, {
      canWrite: true,
      isDeleted: false,
      editing: false,
      fieldsComplete: true,
    }),
  ).toBe("plain");

  const tableHtml = renderResults({
    onAddCalculated: () => undefined,
    onEditCalculated: () => undefined,
    onDeleteCalculated: () => undefined,
  });
  const tbody = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/)?.[0] ?? "";
  expect(tbody).not.toContain("<input");
  expect(tbody).not.toContain("<select");
  // Only the first column's RowOpenButton is a button in the row; the
  // calculated cell itself renders plain text.
  expect(tbody).toMatch(
    /<td[^>]*><span class="block truncate">17750<\/span><\/td>/,
  );
});

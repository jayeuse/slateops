import { expect, test } from "@playwright/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "../../../src/lib/api";
import type { OpenViewRecord } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  CalculatedFieldDeleteContent,
  CalculatedFieldDeleteStatus,
} from "../../../src/components/systems/openview/components/calculated-field-delete-dialog";
import {
  AUTOMATION_DELETE_DIALOG_CLASS,
  AUTOMATION_SHEET_CONTENT_CLASS,
} from "../../../src/components/systems/openview/components/automation-sheet";
import {
  CalculatedFieldEditorBody,
  buildCalculatedUpdatePayload,
  formatCalculatedExample,
  localCalculatedSyntaxCheck,
  type CalculatedFieldEditorField,
} from "../../../src/components/systems/openview/components/calculated-field-editor";
import { ExpressionEditor } from "../../../src/components/systems/openview/components/expression-editor";
import SheetComputedField from "../../../src/components/systems/openview/components/sheet-computed-field";
import type { WorksheetDetail } from "../../../src/components/systems/openview/adapters/worksheets-api";
import { refusalMarks } from "../../../src/components/systems/openview/domain/calculated-expression";
import { EXPRESSION_FUNCTIONS } from "../../../src/components/systems/openview/domain/sheet-expression";
import { staticMarkup } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000b01";
const salaryId = "00000000-0000-4000-8000-000000000b03";
const taxId = "00000000-0000-4000-8000-000000000b04";
const statusId = "00000000-0000-4000-8000-000000000b07";
const takeHomeId = "00000000-0000-4000-8000-000000000b08";
const repairedCalcId = "00000000-0000-4000-8000-000000000b09";
const rollupCalcId = "00000000-0000-4000-8000-000000000b0a";
const employeeFieldId = "00000000-0000-4000-8000-000000000b0c";
const recordId = "00000000-0000-4000-8000-000000000c01";
const otherRecordId = "00000000-0000-4000-8000-000000000c02";

const region = {
  locale: "en-US",
  timezone: "UTC",
} as const;

const sampleFields: CalculatedFieldEditorField[] = [
  {
    id: employeeFieldId,
    moduleId,
    name: "Employee",
    type: "text",
    required: false,
    position: 0,
    config: {},
  },
  {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 1,
    config: {},
  },
  {
    id: taxId,
    moduleId,
    name: "Tax",
    type: "decimal",
    required: false,
    position: 2,
    config: {},
  },
  {
    id: statusId,
    moduleId,
    name: "Status",
    type: "text",
    required: false,
    position: 3,
    config: {},
  },
  {
    id: takeHomeId,
    moduleId,
    name: "Take-home pay",
    type: "calculated",
    required: false,
    position: 4,
    config: {
      expression: `{f:${salaryId}} - {f:${taxId}}`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
    updatedAt: "2026-12-06T08:00:00Z",
  },
  {
    id: repairedCalcId,
    moduleId,
    name: "Old bonus",
    type: "calculated",
    required: false,
    position: 5,
    config: {
      expression: `{f:${salaryId}} * 0.1`,
      kind: "formula",
      result_type: "decimal",
      repair: { reason: "field_closed", field_id: taxId },
    },
  },
  {
    id: rollupCalcId,
    moduleId,
    name: "Department total",
    type: "calculated",
    required: false,
    position: 6,
    config: {
      expression: `SUM({l:${taxId}:in:${salaryId}})`,
      kind: "rollup",
      result_type: "decimal",
      repair: null,
    },
  },
];

const sampleRows: OpenViewRecord[] = [
  {
    id: recordId,
    moduleId,
    data: {
      [employeeFieldId]: "Ana Cruz",
      [salaryId]: "15000",
      [taxId]: "2250",
    },
    displayValues: {},
    createdAt: "2026-12-06T07:00:00Z",
    updatedAt: "2026-12-06T07:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
  },
];

test("AC-U8c-1 / AC-U8c-2 ExpressionEditor renders mark layer, chips >=44px below xl, and live slots", () => {
  const html = staticMarkup(ExpressionEditor, {
    text: "{Salary} + {Status}",
    onChange: () => {},
    markedNames: ["Status"],
    insertables: [
      { id: salaryId, label: "{Salary}", snippet: "{Salary}" },
      { id: taxId, label: "{Tax}", snippet: "{Tax}" },
    ],
    functions: EXPRESSION_FUNCTIONS,
    result: createElement("span", null, "Example: Ana Cruz → 12750"),
    refusal: "{Status} is not a number",
    invalid: true,
    label: "Expression",
    insertablesLabel: "Insert a field",
    warnings: createElement(
      "div",
      { role: "status" },
      "Readers cannot see source",
    ),
  });

  expect(html).toContain(">Expression</label>");
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain("<mark");
  expect(html).toContain(">{Status}</mark>");
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain("Example: Ana Cruz → 12750");
  expect(html).toContain('role="status"');
  expect(html).toContain("Readers cannot see source");
  expect(html).toContain('role="alert"');
  expect(html).toContain("{Status} is not a number");
  expect(html).toContain('role="group" aria-label="Insert a field"');
  expect(html).toContain('role="group" aria-label="Insert a function"');
  // Touch target floor >= 44x44 below xl (min-h-11 min-w-11)
  expect(html).toContain("min-h-11 min-w-11");
  expect(html).not.toContain(">COUNT</button>");
  for (const fn of ["SUM", "AVERAGE", "MIN", "MAX", "ROUND"]) {
    expect(html).toContain(`>${fn}</button>`);
  }
});

test("AC-U8c-5 SheetComputedField preserves existing column chips, preview, and refusal markup", () => {
  const sheet: WorksheetDetail = {
    id: "00000000-0000-4000-8000-0000000009a1",
    title: "Class 1A",
    moduleId,
    moduleName: "Contacts",
    recordId,
    anchorTitle: "Ana Cruz",
    owner: {
      id: "00000000-0000-4000-8000-000000000001",
      displayName: "Manager",
    },
    state: "private",
    myLevel: "owner",
    liveRowCount: 1,
    revision: 1,
    isDeleted: false,
    deletedAt: null,
    shared: false,
    accessGroup: "personal",
    etag: "etag-1",
    createdAt: "2026-12-06T07:00:00Z",
    updatedAt: "2026-12-06T07:00:00Z",
    structure: {
      structureVersion: 1,
      nextColumnSeq: 4,
      columns: [
        { key: "c1", name: "Quiz 1", type: "int" },
        { key: "c2", name: "Quiz 2", type: "int" },
        { key: "c3", name: "Notes", type: "text" },
      ],
      groups: [],
      totals: {},
    },
  };
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(SheetComputedField, {
        sheet,
        self: "c4",
        stored: null,
        value: "{Quiz 1} + {Quiz 2}",
        onChange: () => {},
        places: 2,
        locale: "en-US",
        preview: {
          label: "Ana Cruz",
          cells: { c1: { value: 10 }, c2: { value: 12 }, c3: { value: "ok" } },
        },
        refusal: null,
      }),
    ),
  ).replaceAll("<!-- -->", "");

  expect(html).toContain('aria-label="Insert a column"');
  expect(html).toContain(">{Quiz 1}</button>");
  expect(html).toContain(">{Quiz 2}</button>");
  expect(html).not.toContain(">{Notes}</button>");
  expect(html).toContain("Row 1, Ana Cruz: 22.00");
});

test("AC-U8c-1 / AC-U8c-2 / AC-U8c-3 CalculatedFieldEditorBody renders section 2 elements, operand filter, and errors", () => {
  const expressionError = new ApiError(422, "{Status} is not a number", {
    code: "expression_invalid",
    message: "{Status} is not a number",
    reason: "not_numeric",
    reference: `f:${statusId}`,
  });
  const marks = refusalMarks(expressionError, sampleFields, "{Status} + 1");
  const createHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculation for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "Take-home pay",
    onNameChange: () => {},
    nameError: "A field named Take-home pay already exists",
    expression: "{Status} + 1",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: marks?.names ?? [],
    operandFields: sampleFields.filter((f) =>
      [salaryId, taxId, takeHomeId].includes(f.id),
    ),
    fieldsLoading: false,
    fieldsError: false,
    onRetryFields: () => {},
    resultLine: null,
    warnings: [],
    expressionRefusal: marks?.message ?? null,
    expressionInvalid: true,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(createHtml).toContain("New calculation for everyone on Paylist");
  expect(createHtml).toContain(
    "Everyone who can open a Paylist record sees this value.",
  );
  expect(createHtml).toContain(">Name</label>");
  expect(createHtml).toContain("A field named Take-home pay already exists");
  expect(createHtml).toContain('aria-invalid="true"');
  expect(createHtml).toContain('role="group" aria-label="Insert a field"');
  expect(createHtml).toContain(">{Salary}</button>");
  expect(createHtml).toContain(">{Tax}</button>");
  expect(createHtml).toContain(">{Take-home pay}</button>");
  expect(createHtml).not.toContain(">{Status}</button>");
  expect(createHtml).not.toContain(">{Old bonus}</button>");
  expect(createHtml).not.toContain(">{Department total}</button>");
  expect(createHtml).toContain(">{Status}</mark>");
  expect(createHtml).toContain('role="alert"');
  expect(createHtml).toContain("{Status} is not a number");
  expect(createHtml).toContain(">Cancel</button>");
  expect(createHtml).toContain(">Add calculation</span>");
  // Empty warnings slot is not rendered in S1
  expect(createHtml).not.toContain('role="status"');
  // Name input links to its 409 error via aria-describedby
  const describedByMatch = createHtml.match(/id="([^"]+-name-error)"/);
  expect(describedByMatch).not.toBeNull();
  expect(createHtml).toContain(`aria-describedby="${describedByMatch?.[1]}"`);

  // Edit mode + 412 + empty numeric fields + narrow bottom-panel contract
  const editHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "edit",
    moduleName: "Paylist",
    titleText: "Edit Take-home pay for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "Take-home pay",
    onNameChange: () => {},
    nameError: null,
    expression: "{Salary} - {Tax}",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: [],
    fieldsLoading: false,
    fieldsError: false,
    onRetryFields: () => {},
    resultLine: "Example: Ana Cruz → 12750",
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: true,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(editHtml).toContain("Edit Take-home pay for everyone on Paylist");
  expect(editHtml).toContain("Paylist has no number fields yet.");
  expect(editHtml).toContain(
    "Someone changed this field. Reload it to see their version.",
  );
  expect(editHtml).toContain(">Reload field</span>");
  expect(editHtml).toContain(">Save changes</span>");

  const loadingHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculation for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "",
    onNameChange: () => {},
    nameError: null,
    expression: "",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: [],
    fieldsLoading: true,
    fieldsError: false,
    onRetryFields: () => {},
    resultLine: null,
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });
  expect(loadingHtml).toContain('aria-label="Loading fields"');
  expect(loadingHtml).toContain('data-slot="skeleton"');

  const fieldsFailedHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculation for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "",
    onNameChange: () => {},
    nameError: null,
    expression: "",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: [],
    fieldsLoading: false,
    fieldsError: true,
    onRetryFields: () => {},
    resultLine: null,
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });
  expect(fieldsFailedHtml).toContain("Fields could not load.");
  expect(fieldsFailedHtml).toContain(">Try again</button>");
  expect(AUTOMATION_SHEET_CONTENT_CLASS).toContain("w-full");
  expect(AUTOMATION_SHEET_CONTENT_CLASS).toContain("sm:w-[min(92vw,40rem)]");
  expect(AUTOMATION_SHEET_CONTENT_CLASS).toContain("overflow-hidden");
  expect(AUTOMATION_DELETE_DIALOG_CLASS).toContain("w-[28rem]");
  expect(AUTOMATION_DELETE_DIALOG_CLASS).toContain("min-h-48");
});

test("localCalculatedSyntaxCheck catches syntax with '.' decimal mark and defers semantic checks to server", () => {
  expect(localCalculatedSyntaxCheck("{Salary} + 1.5", sampleFields).ok).toBe(
    true,
  );
  // Decimal mark "." only in S1: comma decimal fails syntax locally
  expect(localCalculatedSyntaxCheck("{Salary} + 1,5", sampleFields).ok).toBe(
    false,
  );
  expect(
    localCalculatedSyntaxCheck("({Salary} + 1", sampleFields),
  ).toMatchObject({ ok: false, reason: "syntax" });
  expect(
    localCalculatedSyntaxCheck("LOG({Salary})", sampleFields),
  ).toMatchObject({ ok: false, reason: "unknown_function" });
  // Non-numeric and unknown fields pass local syntax so server is authoritative
  expect(localCalculatedSyntaxCheck("{Status} + 1", sampleFields).ok).toBe(
    true,
  );
  expect(localCalculatedSyntaxCheck("{Missing} + 1", sampleFields).ok).toBe(
    true,
  );
  // Unknown field combined with syntax error still catches the syntax error locally
  expect(localCalculatedSyntaxCheck("{Missing} + (", sampleFields).ok).toBe(
    false,
  );
});

test("formatCalculatedExample covers matched row, unmatched fallback, null value, and null preview", () => {
  expect(
    formatCalculatedExample({
      moduleName: "Paylist",
      resultType: "decimal",
      preview: null,
      fields: sampleFields,
      rows: sampleRows,
      primaryFieldId: employeeFieldId,
      region,
    }),
  ).toBe("The example shows here once Paylist has a record.");

  expect(
    formatCalculatedExample({
      moduleName: "Paylist",
      resultType: "decimal",
      preview: { recordId, value: null },
      fields: sampleFields,
      rows: sampleRows,
      primaryFieldId: employeeFieldId,
      region,
    }),
  ).toBe("Example: Ana Cruz → blank");

  expect(
    formatCalculatedExample({
      moduleName: "Paylist",
      resultType: "decimal",
      preview: { recordId, value: "12750" },
      fields: sampleFields,
      rows: sampleRows,
      primaryFieldId: employeeFieldId,
      region,
    }),
  ).toBe("Example: Ana Cruz → 12750");

  expect(
    formatCalculatedExample({
      moduleName: "Paylist",
      resultType: "decimal",
      preview: { recordId: otherRecordId, value: "9500" },
      fields: sampleFields,
      rows: sampleRows,
      primaryFieldId: employeeFieldId,
      region,
    }),
  ).toBe("Example (first Paylist record) → 9500");
});

test("AC-U8c-4 buildCalculatedUpdatePayload sends only changed fields on edit", () => {
  const existingField = sampleFields[4]!;
  expect(
    buildCalculatedUpdatePayload({
      existingField,
      name: "Take-home pay",
      expression: "{Salary} - {Tax}",
      fields: sampleFields,
    }),
  ).toBeNull();

  expect(
    buildCalculatedUpdatePayload({
      existingField,
      name: "Net pay",
      expression: "{Salary} - {Tax}",
      fields: sampleFields,
    }),
  ).toEqual({ name: "Net pay" });

  expect(
    buildCalculatedUpdatePayload({
      existingField,
      name: "Take-home pay",
      expression: "{Salary} * 0.8",
      fields: sampleFields,
    }),
  ).toEqual({ expression: "{Salary} * 0.8" });

  expect(
    buildCalculatedUpdatePayload({
      existingField,
      name: "Net pay",
      expression: "{Salary} * 0.8",
      fields: sampleFields,
    }),
  ).toEqual({ name: "Net pay", expression: "{Salary} * 0.8" });

  // A field in repair allows re-sending its expression even when unchanged
  expect(
    buildCalculatedUpdatePayload({
      existingField: sampleFields[5]!,
      name: "Old bonus",
      expression: "{Salary} * 0.1",
      fields: sampleFields,
    }),
  ).toEqual({ expression: "{Salary} * 0.1" });
});

test("AC-U8c-6 CalculatedFieldDeleteContent and status render confirm, 409 dependents list, and 204 status", () => {
  const confirmHtml = staticMarkup(CalculatedFieldDeleteContent, {
    fieldName: "Tax rate",
    moduleName: "Paylist",
    dependents: null,
    error: null,
    deleting: false,
    onCancel: () => {},
    onConfirm: () => {},
    onEditDependent: () => {},
    titleAsPlainHeading: true,
  });
  expect(confirmHtml).toContain("Delete calculation?");
  expect(confirmHtml).toContain(
    "Tax rate leaves every view and record on Paylist for everyone.",
  );
  expect(confirmHtml).toContain(">Delete calculation</span>");
  expect(confirmHtml).toContain(">Cancel</button>");

  const inUseHtml = staticMarkup(CalculatedFieldDeleteContent, {
    fieldName: "Tax rate",
    moduleName: "Paylist",
    dependents: [
      { kind: "calculated_field", id: takeHomeId, name: "Take-home pay" },
      { kind: "calculated_field", id: rollupCalcId, name: "Net bonus" },
    ],
    error: null,
    deleting: false,
    onCancel: () => {},
    onConfirm: () => {},
    onEditDependent: () => {},
    titleAsPlainHeading: true,
  });
  expect(inUseHtml).toContain("Tax rate is used by:");
  expect(inUseHtml).toContain(">Edit Take-home pay</button>");
  expect(inUseHtml).toContain(">Edit Net bonus</button>");
  expect(inUseHtml).not.toContain(">Delete calculation</button>");
  expect(inUseHtml).toContain(">Cancel</button>");

  const deletedHtml = staticMarkup(CalculatedFieldDeleteStatus, {
    message: "Tax rate deleted.",
  });
  expect(deletedHtml).toContain('role="status"');
  expect(deletedHtml).toContain("Tax rate deleted.");
});

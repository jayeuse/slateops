import { expect, test } from "@playwright/test";
import { ApiError } from "../../../src/lib/api";
import {
  CalculatedFieldEditorBody,
  buildCalculatedUpdatePayload,
  localCalculatedSyntaxCheck,
  type CalculatedFieldEditorField,
} from "../../../src/components/systems/openview/components/calculated-field-editor";
import {
  ExpressionEditor,
  insertExpressionChip,
} from "../../../src/components/systems/openview/components/expression-editor";
import {
  createEmptyBuilderDraft,
  parseStoredFormula,
} from "../../../src/components/systems/openview/domain/calculated-builder";
import {
  CALCULATED_FIELD_FUNCTIONS,
  CALCULATED_FORMULA_FUNCTIONS,
  calculatedEditorExpression,
  operandOptions,
  refusalMarks,
  writeOperandOptions,
} from "../../../src/components/systems/openview/domain/calculated-expression";
import {
  EXPRESSION_FUNCTIONS,
  checkExpression,
} from "../../../src/components/systems/openview/domain/sheet-expression";
import { staticMarkup } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000b01";
const salaryId = "00000000-0000-4000-8000-000000000b03";
const statusId = "00000000-0000-4000-8000-000000000b07";
const repairedCalcId = "00000000-0000-4000-8000-000000000b09";
const validUntilId = "00000000-0000-4000-8000-000000000b11";
const createdAtId = "00000000-0000-4000-8000-000000000b12";
const daysLeftId = "00000000-0000-4000-8000-000000000b13";
const deletedDateId = "00000000-0000-4000-8000-000000000b14";
const daysPastDueId = "00000000-0000-4000-8000-000000000b15";

const sampleFields: (CalculatedFieldEditorField & { isDeleted?: boolean })[] = [
  {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
  },
  {
    id: validUntilId,
    moduleId,
    name: "Valid until",
    type: "date",
    required: false,
    position: 1,
    config: {},
  },
  {
    id: createdAtId,
    moduleId,
    name: "Created at",
    type: "datetime",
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
    id: daysLeftId,
    moduleId,
    name: "Days left",
    type: "calculated",
    required: false,
    position: 4,
    config: {
      expression: `DAYS(TODAY(), {f:${validUntilId}})`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  },
  {
    id: daysPastDueId,
    moduleId,
    name: "Days past due",
    type: "calculated",
    required: false,
    position: 5,
    config: {
      expression: `DAYS({f:${validUntilId}}, TODAY())`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  },
  {
    id: repairedCalcId,
    moduleId,
    name: "Broken calc",
    type: "calculated",
    required: false,
    position: 6,
    config: {
      expression: `{f:${salaryId}} * 0.1`,
      kind: "formula",
      result_type: "decimal",
      repair: { reason: "field_closed", field_id: salaryId },
    },
  },
  {
    id: deletedDateId,
    moduleId,
    name: "Closed date",
    type: "date",
    required: false,
    position: 7,
    isDeleted: true,
    config: {},
  },
];

test("FX-1 accepts DAYS(a, b) with date/datetime fields or TODAY(), enforces TODAY() only inside DAYS with backend wording, and keeps sheets unchanged", () => {
  const validExpressions = [
    "DAYS(TODAY(), {Valid until})",
    "DAYS({Created at}, {Valid until})",
    "DAYS(TODAY(), TODAY())",
    "days({Valid until}, today()) + 1",
    "ROUND(DAYS(TODAY(), {Valid until}) / 7, 1)",
    "-DAYS({Created at}, {Valid until})",
    "SUM(DAYS({Created at}, {Valid until}), 1)",
  ];
  for (const expr of validExpressions) {
    expect(localCalculatedSyntaxCheck(expr, sampleFields).ok, expr).toBe(true);
  }

  for (const expr of [
    "TODAY()",
    "TODAY() + 1",
    "SUM(TODAY())",
    "-TODAY()",
    "ROUND(TODAY(), 0)",
    "COUNT(TODAY())",
  ]) {
    expect(localCalculatedSyntaxCheck(expr, sampleFields), expr).toMatchObject({
      ok: false,
      reason: "today_outside_days",
      words: "TODAY() works only inside DAYS()",
    });
  }

  const invalidCases: readonly [string, string, string][] = [
    ["DAYS({Valid until})", "arguments", "DAYS takes two dates"],
    [
      "DAYS({Valid until}, TODAY(), {Created at})",
      "arguments",
      "DAYS takes two dates",
    ],
    ["TODAY(1)", "arguments", "TODAY takes no arguments"],
    ["DAYS(TODAY(1), {Valid until})", "arguments", "TODAY takes no arguments"],
    [
      "DAYS(1, 2)",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS({Valid until}, 1)",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS({Valid until} + 1, TODAY())",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS(-{Valid until}, TODAY())",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS(SUM({Salary}), TODAY())",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS(TODAY() + 1, {Valid until})",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
    [
      "DAYS({Paylists → Salary}, TODAY())",
      "days_needs_dates",
      "DAYS takes date fields of this record or TODAY()",
    ],
  ];
  for (const [expr, reason, words] of invalidCases) {
    expect(localCalculatedSyntaxCheck(expr, sampleFields), expr).toMatchObject({
      ok: false,
      reason,
      words,
    });
  }

  // Server field-type, time-based source, and Desk office_only refusals map cleanly.
  const notDateError = new ApiError(422, "{Salary} is not a date", {
    code: "expression_invalid",
    message: "{Salary} is not a date",
    reason: "days_needs_dates",
    reference: `f:${salaryId}`,
  });
  expect(refusalMarks(notDateError, sampleFields)).toEqual({
    names: ["Salary"],
    message: "{Salary} is not a date",
  });

  const timeBasedSourceError = new ApiError(
    422,
    "{Days past due} changes every day, so a rollup or lookup cannot read it",
    {
      code: "expression_invalid",
      message:
        "{Days past due} changes every day, so a rollup or lookup cannot read it",
      reason: "time_based_source",
      reference: `f:${daysPastDueId}`,
    },
  );
  expect(refusalMarks(timeBasedSourceError, sampleFields)).toEqual({
    names: ["Days past due"],
    message:
      "{Days past due} changes every day, so a rollup or lookup cannot read it",
  });

  const officeOnlyError = new ApiError(422, "TODAY() is available in Office", {
    code: "expression_invalid",
    message: "TODAY() is available in Office",
    reason: "office_only",
    reference: "",
  });
  expect(refusalMarks(officeOnlyError, sampleFields)).toEqual({
    names: [],
    message: "TODAY() is available in Office",
  });

  // Sheets remain preserved without DAYS or TODAY.
  expect(EXPRESSION_FUNCTIONS).toEqual([
    "SUM",
    "AVERAGE",
    "MIN",
    "MAX",
    "ROUND",
  ]);
  expect(CALCULATED_FIELD_FUNCTIONS).toEqual([
    "SUM",
    "AVERAGE",
    "MIN",
    "MAX",
    "ROUND",
    "COUNT",
  ]);
  const sheetColumns = [
    { key: "c1", name: "Quiz 1", numeric: true },
    { key: "c2", name: "Quiz 2", numeric: true },
  ];
  expect(
    checkExpression("DAYS({Quiz 1}, {Quiz 2})", sheetColumns, "."),
  ).toEqual({
    ok: false,
    reason: "unknown_function",
    words: "DAYS is not supported. Use SUM, AVERAGE, MIN, MAX or ROUND.",
    names: [],
  });
  expect(checkExpression("TODAY()", sheetColumns, ".")).toEqual({
    ok: false,
    reason: "unknown_function",
    words: "TODAY is not supported. Use SUM, AVERAGE, MIN, MAX or ROUND.",
    names: [],
  });
});

test("FX-2 Write mode includes date/datetime fields and DAYS/TODAY chips, and tapping TODAY produces valid DAYS(TODAY(), {Valid until})", () => {
  // Numeric-only operandOptions stays unchanged for Build mode and rule expressions.
  expect(operandOptions(sampleFields).map((field) => field.id)).toEqual([
    salaryId,
    daysLeftId,
    daysPastDueId,
  ]);

  // Write-mode operand list adds live date and datetime fields, excluding selfId and deleted/repaired fields.
  expect(
    writeOperandOptions(sampleFields, daysLeftId).map((field) => field.id),
  ).toEqual([salaryId, validUntilId, createdAtId, daysPastDueId]);

  expect(CALCULATED_FORMULA_FUNCTIONS).toEqual([
    "SUM",
    "AVERAGE",
    "MIN",
    "MAX",
    "ROUND",
    "COUNT",
    "DAYS",
    "TODAY",
  ]);

  const bodyHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Contracts",
    titleText: "New calculated field for everyone on Contracts",
    descriptionText:
      "Everyone who can open a Contracts record sees this value.",
    name: "Days left",
    onNameChange: () => {},
    nameError: null,
    expression: "",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: writeOperandOptions(sampleFields),
    fieldsLoading: false,
    fieldsError: false,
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
    editorView: "write",
  });

  expect(bodyHtml).toContain(">{Valid until}</button>");
  expect(bodyHtml).toContain(">{Created at}</button>");
  expect(bodyHtml).toContain(">{Salary}</button>");
  expect(bodyHtml).not.toContain(">{Status}</button>");
  expect(bodyHtml).not.toContain(">{Closed date}</button>");
  expect(bodyHtml).toContain(">DAYS</button>");
  expect(bodyHtml).toContain(">TODAY</button>");

  const editorHtml = staticMarkup(ExpressionEditor, {
    text: "",
    onChange: () => {},
    markedNames: [],
    insertables: [
      { id: validUntilId, label: "{Valid until}", snippet: "{Valid until}" },
    ],
    functions: CALCULATED_FORMULA_FUNCTIONS,
    result: null,
    refusal: null,
    invalid: false,
  });
  expect(editorHtml).toContain(">DAYS</button>");
  expect(editorHtml).toContain(">TODAY</button>");

  // Simulate tapping DAYS -> TODAY -> typing ", " -> tapping {Valid until}.
  const step1 = insertExpressionChip("", 0, 0, "DAYS", { call: true });
  expect(step1).toEqual({ text: "DAYS()", caret: 5 });

  const step2 = insertExpressionChip(
    step1.text,
    step1.caret,
    step1.caret,
    "TODAY",
    { call: true },
  );
  expect(step2).toEqual({ text: "DAYS(TODAY())", caret: 12 });

  const withComma = `${step2.text.slice(0, step2.caret)}, ${step2.text.slice(step2.caret)}`;
  const step3 = insertExpressionChip(
    withComma,
    step2.caret + 2,
    step2.caret + 2,
    "{Valid until}",
    { call: false },
  );
  expect(step3).toEqual({
    text: "DAYS(TODAY(), {Valid until})",
    caret: 27,
  });
  expect(localCalculatedSyntaxCheck(step3.text, sampleFields).ok).toBe(true);

  // Tapping TODAY with a selection replaces it cleanly without wrapping inside TODAY(...).
  const replaced = insertExpressionChip(
    "DAYS({Created at}, {Valid until})",
    5,
    17,
    "TODAY",
    { call: true },
  );
  expect(replaced).toEqual({
    text: "DAYS(TODAY(), {Valid until})",
    caret: 12,
  });
});

test("FX-3 saved DAYS formula reopens in Write mode with no false error and keeps Build unavailable", () => {
  const existing = sampleFields[4]!;
  const stored = String(existing.config.expression);

  const editorText = calculatedEditorExpression(stored, sampleFields);
  expect(editorText).toBe("DAYS(TODAY(), {Valid until})");

  // Build stays unavailable without extending Build steps.
  expect(parseStoredFormula(stored)).toEqual({
    ok: false,
    reason: "It uses a function the builder cannot show.",
  });

  // Write mode passes local syntax check with no false error and no spurious dirty diff.
  expect(localCalculatedSyntaxCheck(editorText, sampleFields).ok).toBe(true);
  expect(
    buildCalculatedUpdatePayload({
      existingField: existing,
      name: existing.name,
      expression: editorText,
      fields: sampleFields,
    }),
  ).toBeNull();

  const reopenHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "edit",
    moduleName: "Contracts",
    titleText: "Edit Days left for everyone on Contracts",
    descriptionText:
      "Everyone who can open a Contracts record sees this value.",
    name: existing.name,
    onNameChange: () => {},
    nameError: null,
    expression: editorText,
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: writeOperandOptions(sampleFields, existing.id),
    fieldsLoading: false,
    fieldsError: false,
    resultLine: "Example: Contract A → 14",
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
    editorView: "write",
    onEditorViewChange: () => {},
    buildUnavailableReason:
      "Build can't show this formula: It uses a function the builder cannot show.",
    builderDraft: createEmptyBuilderDraft(),
    onBuilderDraftChange: () => {},
  });

  expect(reopenHtml).toContain("DAYS(TODAY(), {Valid until})");
  expect(reopenHtml).toContain(
    "Build can&#x27;t show this formula: It uses a function the builder cannot show.",
  );
  expect(reopenHtml).not.toContain('role="alert"');
  expect(reopenHtml).not.toContain('aria-invalid="true"');
});

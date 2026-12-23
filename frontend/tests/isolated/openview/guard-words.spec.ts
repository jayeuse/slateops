import { expect, test } from "@playwright/test";

import type { ModuleGuard } from "../../../src/components/systems/openview/adapters/guards-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  compatibleCompareFields,
  conditionDraftFromWire,
  conditionWireFromDraft,
  defaultGuardOperator,
  GUARD_OPERATOR_WORDS,
  guardConditionSummary,
  guardDraftErrorTarget,
  guardDraftSentenceParts,
  guardOperatorsForType,
  guardSentence,
  guardSentenceParts,
  isGuardConditionField,
  isGuardRequiredTargetField,
} from "../../../src/components/systems/openview/domain/guard-words";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const deptId = "00000000-0000-4000-8000-000000000d01";
const remainingId = "00000000-0000-4000-8000-000000000f01";
const budgetId = "00000000-0000-4000-8000-000000000f02";
const statusId = "00000000-0000-4000-8000-000000000f03";
const actionId = "00000000-0000-4000-8000-000000000f04";
const brokenCalcId = "00000000-0000-4000-8000-000000000f05";
const noteId = "00000000-0000-4000-8000-000000000f06";
const activeFlagId = "00000000-0000-4000-8000-000000000f07";
const removedId = "00000000-0000-4000-8000-000000000f99";
const guardId = "00000000-0000-4000-8000-000000000b01";

function makeField(
  overrides: Partial<OpenViewDataSourceField>,
): OpenViewDataSourceField {
  return {
    id: budgetId,
    moduleId,
    name: "Budget",
    type: "number",
    required: false,
    position: 0,
    config: {},
    ...overrides,
  };
}

const budgetField = makeField({ id: budgetId, name: "Budget", type: "number" });
const remainingField = makeField({
  id: remainingId,
  name: "Remaining",
  type: "calculated",
  config: {
    expression: `{f:${budgetId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: null,
  },
});
const brokenCalcField = makeField({
  id: brokenCalcId,
  name: "Broken calc",
  type: "calculated",
  config: {
    expression: `{f:${budgetId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: { reason: "field_closed", field_id: removedId },
  },
});
const statusField = makeField({
  id: statusId,
  name: "Status",
  type: "select",
  config: {
    options: [
      { id: "opt-open", label: "Open" },
      { id: "opt-failed", label: "Failed" },
    ],
  },
});
const actionField = makeField({
  id: actionId,
  name: "Corrective action",
  type: "text",
});
const noteField = makeField({
  id: noteId,
  name: "Notes",
  type: "long_text",
});
const activeField = makeField({
  id: activeFlagId,
  name: "Active",
  type: "boolean",
});

const allFields = [
  budgetField,
  remainingField,
  brokenCalcField,
  statusField,
  actionField,
  noteField,
  activeField,
];

function makeGuard(overrides: Partial<ModuleGuard> = {}): ModuleGuard {
  return {
    id: guardId,
    moduleId,
    name: "Budget check",
    kind: "condition",
    severity: "refuse",
    match: "all",
    conditions: [
      { left: `{f:${remainingId}}`, operator: "<", right: { literal: 0 } },
    ],
    requiredFieldId: null,
    statusFieldId: null,
    moves: [],
    message: "Budget exceeded",
    enabled: true,
    position: 0,
    addedByDepartmentId: deptId,
    repair: null,
    createdAt: "2026-12-06T08:00:00Z",
    updatedAt: "2026-12-06T08:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
    ...overrides,
  };
}

test("formats condition, required_when, field comparison, empty checks, and removed fields into words", () => {
  expect(guardConditionSummary(makeGuard(), allFields)).toBe("Remaining < 0");

  expect(
    guardConditionSummary(
      makeGuard({
        kind: "required_when",
        requiredFieldId: actionId,
        match: "any",
        conditions: [
          {
            left: `{f:${statusId}}`,
            operator: "=",
            right: { literal: "opt-failed" },
          },
          {
            left: `{f:${budgetId}}`,
            operator: ">",
            right: `{f:${remainingId}}`,
          },
        ],
      }),
      allFields,
    ),
  ).toBe(
    "Corrective action required when Status = Failed or Budget > Remaining",
  );

  expect(
    guardConditionSummary(
      makeGuard({
        conditions: [
          { left: `{f:${removedId}}`, operator: "not_empty", right: null },
        ],
      }),
      allFields,
    ),
  ).toBe("Removed field is not empty");

  expect(
    guardConditionSummary(
      makeGuard({
        conditions: [
          { left: `{f:${budgetId}}`, operator: ">", right: { literal: null } },
        ],
      }),
      allFields,
    ),
  ).toBe("Budget > empty");
});

test("filters condition fields, required target fields, operators, and compatible right fields", () => {
  expect(
    allFields.filter(isGuardConditionField).map((f) => f.id),
  ).not.toContain(brokenCalcId);
  expect(allFields.filter(isGuardConditionField).map((f) => f.id)).toContain(
    remainingId,
  );

  const requiredIds = allFields
    .filter(isGuardRequiredTargetField)
    .map((f) => f.id);
  expect(requiredIds).toContain(actionId);
  expect(requiredIds).not.toContain(remainingId);
  expect(requiredIds).not.toContain(brokenCalcId);

  expect(guardOperatorsForType("select")).toEqual([
    "=",
    "!=",
    "empty",
    "not_empty",
  ]);
  expect(guardOperatorsForType("boolean")).toEqual([
    "=",
    "!=",
    "empty",
    "not_empty",
  ]);
  expect(guardOperatorsForType("decimal")).toEqual([
    "<",
    "<=",
    "=",
    "!=",
    ">",
    ">=",
    "empty",
    "not_empty",
  ]);

  expect(
    compatibleCompareFields(budgetField, allFields).map((f) => f.id),
  ).toEqual([budgetId, remainingId]);
  expect(
    compatibleCompareFields(actionField, allFields).map((f) => f.id),
  ).toEqual([actionId, noteId]);
});

test("round-trips condition wire shapes and typed literals", () => {
  const draft = conditionDraftFromWire(
    { left: `{f:${remainingId}}`, operator: "<", right: { literal: 0 } },
    allFields,
  );
  expect(draft).toMatchObject({
    leftFieldId: remainingId,
    operator: "<",
    rightMode: "literal",
    rightLiteral: "0",
  });
  expect(conditionWireFromDraft(draft, allFields)).toEqual({
    ok: true,
    condition: {
      left: `{f:${remainingId}}`,
      operator: "<",
      right: { literal: "0" },
    },
  });

  const numDraft = conditionDraftFromWire(
    { left: `{f:${budgetId}}`, operator: ">=", right: { literal: 100 } },
    allFields,
  );
  expect(conditionWireFromDraft(numDraft, allFields)).toEqual({
    ok: true,
    condition: {
      left: `{f:${budgetId}}`,
      operator: ">=",
      right: { literal: 100 },
    },
  });

  const emptyDraft = conditionDraftFromWire(
    { left: `{f:${actionId}}`, operator: "empty", right: null },
    allFields,
  );
  expect(conditionWireFromDraft(emptyDraft, allFields)).toEqual({
    ok: true,
    condition: { left: `{f:${actionId}}`, operator: "empty", right: null },
  });
});

test("maps guard_invalid server messages to requiredField, conditions, or form", () => {
  expect(
    guardDraftErrorTarget("required_field_id must be a writable module field"),
  ).toBe("requiredField");
  expect(guardDraftErrorTarget("Operator < is not valid for select")).toBe(
    "conditions",
  );
  expect(guardDraftErrorTarget("Unsupported guard kind")).toBe("form");
});

test("AC-L1 guardSentence formats condition, warn, all/any joins, required_when, and Map lookups", () => {
  const fieldsById = new Map(allFields.map((field) => [field.id, field]));

  expect(guardSentence(makeGuard(), fieldsById)).toBe(
    "Refuse the save when Remaining is less than 0",
  );
  expect(guardSentence(makeGuard(), fieldsById, { omitRefuseLead: true })).toBe(
    "When Remaining is less than 0",
  );
  expect(
    guardSentence(
      makeGuard({
        severity: "warn",
        conditions: [
          { left: `{f:${budgetId}}`, operator: ">", right: { literal: 100 } },
        ],
      }),
      allFields,
      { omitRefuseLead: true },
    ),
  ).toBe("Warn when Budget is greater than 100");

  expect(
    guardSentence(
      makeGuard({
        severity: "warn",
        conditions: [
          { left: `{f:${budgetId}}`, operator: ">", right: { literal: 100 } },
        ],
      }),
      allFields,
    ),
  ).toBe("Warn when Budget is greater than 100");

  expect(
    guardSentence(
      makeGuard({
        match: "all",
        conditions: [
          { left: `{f:${budgetId}}`, operator: ">=", right: { literal: 100 } },
          {
            left: `{f:${statusId}}`,
            operator: "!=",
            right: { literal: "opt-open" },
          },
        ],
      }),
      allFields,
    ),
  ).toBe(
    "Refuse the save when Budget is at least 100 and Status does not equal Open",
  );

  expect(
    guardSentence(
      makeGuard({
        kind: "required_when",
        requiredFieldId: actionId,
        match: "any",
        conditions: [
          {
            left: `{f:${statusId}}`,
            operator: "=",
            right: { literal: "opt-failed" },
          },
          {
            left: `{f:${budgetId}}`,
            operator: "<=",
            right: `{f:${remainingId}}`,
          },
        ],
      }),
      fieldsById,
    ),
  ).toBe(
    "Require Corrective action when Status equals Failed or Budget is at most Remaining",
  );

  expect(
    guardSentence(
      makeGuard({
        kind: "required_when",
        severity: "warn",
        requiredFieldId: actionId,
        conditions: [
          {
            left: `{f:${statusId}}`,
            operator: "=",
            right: { literal: "opt-failed" },
          },
        ],
      }),
      fieldsById,
    ),
  ).toBe("Warn if Corrective action is missing when Status equals Failed");

  expect(GUARD_OPERATOR_WORDS).toEqual({
    "<": "is less than",
    "<=": "is at most",
    "=": "equals",
    "!=": "does not equal",
    ">": "is greater than",
    ">=": "is at least",
    empty: "is empty",
    not_empty: "is not empty",
  });
});

test("AC-L1 guardSentenceParts and guardDraftSentenceParts render missing parts as their kind", () => {
  const missingStored = guardSentenceParts(
    makeGuard({
      kind: "required_when",
      requiredFieldId: null,
      conditions: [
        { left: "", operator: ">", right: null },
        { left: `{f:${removedId}}`, operator: "not_empty", right: null },
      ],
    }),
    allFields,
  );
  expect(missingStored.map((part) => part.text).join("")).toBe(
    "Require a field when a field is greater than a value and Removed field is not empty",
  );
  expect(missingStored.filter((part) => part.kind === "missing")).toEqual([
    { text: "a field", kind: "missing" },
    { text: "a field", kind: "missing" },
    { text: "a value", kind: "missing" },
    { text: "Removed field", kind: "missing" },
  ]);

  const draftParts = guardDraftSentenceParts(
    {
      kind: "condition",
      severity: "refuse",
      match: "all",
      requiredFieldId: "",
      conditions: [
        {
          id: "c1",
          leftFieldId: budgetId,
          operator: ">",
          rightMode: "literal",
          rightLiteral: "",
          rightFieldId: "",
        },
        {
          id: "c2",
          leftFieldId: budgetId,
          operator: "<",
          rightMode: "field",
          rightLiteral: "",
          rightFieldId: "",
        },
      ],
    },
    allFields,
  );
  expect(draftParts.map((part) => part.text).join("")).toBe(
    "Refuse the save when Budget is greater than a value and Budget is less than a field",
  );
  expect(draftParts.filter((part) => part.kind === "missing")).toEqual([
    { text: "a value", kind: "missing" },
    { text: "a field", kind: "missing" },
  ]);
  expect(draftParts.filter((part) => part.kind === "name")).toEqual([
    { text: "Budget", kind: "name" },
    { text: "Budget", kind: "name" },
  ]);
});

test("a new condition starts with equals for text and choices, less than for numbers and dates", () => {
  for (const type of ["text", "long_text", "email", "select", "user"] as const)
    expect(defaultGuardOperator(type)).toBe("=");
  for (const type of ["int", "number", "decimal", "date", "datetime"] as const)
    expect(defaultGuardOperator(type)).toBe("<");
});

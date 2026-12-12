import { expect, test } from "@playwright/test";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import {
  checkCalculatedField,
  createCalculatedField,
  deleteCalculatedField,
  getCalculatedExpressionError,
  getCalculatedFieldConflict,
  getCalculatedFieldRefusal,
  updateCalculatedField,
} from "../../../src/components/systems/openview/adapters/calculated-fields-api";
import { openViewKeys } from "../../../src/components/systems/openview/adapters/openview-queries";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  calculatedEditorExpression,
  operandOptions,
  refusalMarks,
} from "../../../src/components/systems/openview/domain/calculated-expression";
import { installSyncFetch as installFetch } from "../helpers/fake-fetch";

const moduleId = "00000000-0000-4000-8000-000000000b01";
const departmentId = "00000000-0000-4000-8000-000000000b02";
const salaryId = "00000000-0000-4000-8000-000000000b03";
const taxId = "00000000-0000-4000-8000-000000000b04";
const bonusIntId = "00000000-0000-4000-8000-000000000b05";
const rateDecimalId = "00000000-0000-4000-8000-000000000b06";
const statusTextId = "00000000-0000-4000-8000-000000000b07";
const takeHomeId = "00000000-0000-4000-8000-000000000b08";
const repairedCalcId = "00000000-0000-4000-8000-000000000b09";
const rollupCalcId = "00000000-0000-4000-8000-000000000b0a";
const deletedCalcId = "00000000-0000-4000-8000-000000000b0b";
const missingFieldId = "00000000-0000-4000-8000-000000000b99";
const recordId = "00000000-0000-4000-8000-000000000c01";
const timestamp = "2026-12-06T08:00:00Z";
const nextTimestamp = "2026-12-06T09:15:00Z";

function makeField(
  overrides: Partial<OpenViewDataSourceField> & { isDeleted?: boolean },
): OpenViewDataSourceField & { isDeleted?: boolean } {
  return {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
    ...overrides,
  };
}

const sampleFields: (OpenViewDataSourceField & { isDeleted?: boolean })[] = [
  makeField({ id: salaryId, name: "Salary", type: "number", position: 0 }),
  makeField({
    id: rateDecimalId,
    name: "Tax rate",
    type: "decimal",
    position: 1,
  }),
  makeField({ id: bonusIntId, name: "Bonus count", type: "int", position: 2 }),
  makeField({ id: statusTextId, name: "Status", type: "text", position: 3 }),
  makeField({
    id: takeHomeId,
    name: "Take-home pay",
    type: "calculated",
    position: 4,
    config: {
      expression: `{f:${salaryId}} - {f:${taxId}}`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  }),
  makeField({
    id: repairedCalcId,
    name: "Old bonus",
    type: "calculated",
    position: 5,
    config: {
      expression: `{f:${salaryId}} * 0.1`,
      kind: "formula",
      result_type: "decimal",
      repair: { reason: "field_closed", field_id: taxId },
    },
  }),
  makeField({
    id: rollupCalcId,
    name: "Department total",
    type: "calculated",
    position: 6,
    config: {
      expression: `SUM({l:${taxId}:in:${salaryId}})`,
      kind: "rollup",
      result_type: "decimal",
      repair: null,
    },
  }),
  makeField({
    id: deletedCalcId,
    name: "Closed calc",
    type: "calculated",
    position: 7,
    isDeleted: true,
    config: {
      expression: "1 + 1",
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
  }),
];

function wireCalculatedField(patch: Record<string, unknown> = {}) {
  return {
    id: takeHomeId,
    module_id: moduleId,
    name: "Take-home pay",
    type: "calculated",
    required: false,
    position: 4,
    audit_redacted: false,
    config: {
      expression: `{f:${salaryId}} * 0.8`,
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
    relationship_target_module_id: null,
    relationship_multiple_targets: null,
    relationship_multiple_sources: null,
    added_by_department_id: departmentId,
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    ...patch,
  };
}

test("AC-U8b-1 maps stored field ids to editor names and unknown ids to Removed field", () => {
  const stored = `ROUND({f:${salaryId}} * 0.5 + {f:${missingFieldId}}, 2)`;
  expect(calculatedEditorExpression(stored, sampleFields)).toBe(
    "ROUND({Salary} * 0.5 + {Removed field}, 2)",
  );

  // Renamed fields reflect their current name; unclosed braces are left intact.
  const renamed = sampleFields.map((field) =>
    field.id === salaryId ? { ...field, name: "Base salary" } : field,
  );
  expect(
    calculatedEditorExpression(
      `{f:${salaryId}} - {f:${rateDecimalId}}`,
      renamed,
    ),
  ).toBe("{Base salary} - {Tax rate}");
  expect(calculatedEditorExpression(`{f:${salaryId}`, sampleFields)).toBe(
    `{f:${salaryId}`,
  );
});

test("AC-U8b-2 operandOptions keeps only live numeric and unrepaired formula fields, excluding selfId", () => {
  const withoutSelf = operandOptions(sampleFields);
  expect(withoutSelf.map((field) => field.id)).toEqual([
    salaryId,
    rateDecimalId,
    bonusIntId,
    takeHomeId,
  ]);

  const editingTakeHome = operandOptions(sampleFields, takeHomeId);
  expect(editingTakeHome.map((field) => field.id)).toEqual([
    salaryId,
    rateDecimalId,
    bonusIntId,
  ]);
});

test("AC-U8b-3 refusalMarks implements every row of the section 2 refusal marking table", () => {
  const refByIdCases: {
    reason: string;
    reference: string;
    message: string;
    expectedNames: string[];
  }[] = [
    {
      reason: "not_numeric",
      reference: `f:${statusTextId}`,
      message: "{Status} is not a number",
      expectedNames: ["Status"],
    },
    {
      reason: "unknown_column",
      reference: `f:${repairedCalcId}`,
      message: "{Old bonus} needs repair before other fields can use it",
      expectedNames: ["Old bonus"],
    },
    {
      reason: "unknown_column",
      reference: `f:${missingFieldId}`,
      message: `the module has no field {${missingFieldId}}`,
      expectedNames: [],
    },
  ];

  for (const row of refByIdCases) {
    const error = new ApiError(422, row.message, {
      code: "expression_invalid",
      message: row.message,
      reason: row.reason,
      reference: row.reference,
    });
    expect(
      refusalMarks(error, sampleFields),
      `${row.reason}:${row.reference}`,
    ).toEqual({
      names: row.expectedNames,
      message: row.message,
    });
  }

  // unknown_column with empty reference falls back to matching typed {Name}s in the message.
  const unknownEmptyRef = new ApiError(
    422,
    "the module has no field or link {Missing}",
    {
      code: "expression_invalid",
      message: "the module has no field or link {Missing}",
      reason: "unknown_column",
      reference: "",
    },
  );
  expect(refusalMarks(unknownEmptyRef, sampleFields)).toEqual({
    names: ["Missing"],
    message: "the module has no field or link {Missing}",
  });
  expect(
    refusalMarks(unknownEmptyRef, sampleFields, "{Salary} + {missing}"),
  ).toEqual({
    names: ["missing"],
    message: "the module has no field or link {Missing}",
  });

  // Reasons that mark nothing, even when check_graph carries a field reference.
  const unmarkedReasons: {
    reason: string;
    reference: string;
    message: string;
  }[] = [
    { reason: "syntax", reference: "", message: "unexpected end" },
    {
      reason: "path_usage",
      reference: "",
      message: "a link alone is not a value",
    },
    {
      reason: "path_not_supported",
      reference: "",
      message: "COUNT is not available yet",
    },
    {
      reason: "loop",
      reference: `f:${takeHomeId}`,
      message: "Take-home pay: the fields Take-home pay use each other",
    },
    {
      reason: "chain_too_deep",
      reference: "new",
      message: "New field: at most 10 fields can build on each other",
    },
    {
      reason: "too_large",
      reference: "new",
      message:
        "New field: with the fields it uses, the expression is above 2,000 parts",
    },
    {
      reason: "too_long",
      reference: "",
      message: "use at most 1,000 characters",
    },
  ];

  for (const row of unmarkedReasons) {
    const error = new ApiError(422, row.message, {
      code: "expression_invalid",
      message: row.message,
      reason: row.reason,
      reference: row.reference,
    });
    expect(refusalMarks(error, sampleFields), row.reason).toEqual({
      names: [],
      message: row.message,
    });
  }

  const nonExpression = new ApiError(
    409,
    "A field named Salary already exists",
    {
      code: "field_name_conflict",
      message: "A field named Salary already exists",
    },
  );
  expect(refusalMarks(nonExpression, sampleFields)).toBeNull();
});

test("AC-U8b-4 openViewKeys.calculatedCheck and adapter requests match the route contract", async () => {
  expect(
    openViewKeys.calculatedCheck(moduleId, "Take-home pay", "{Salary} * 0.8"),
  ).toEqual([
    "openview",
    "calculated-check",
    moduleId,
    { name: "Take-home pay", expression: "{Salary} * 0.8" },
  ]);

  const controller = new AbortController();
  const checkMock = installFetch(() =>
    Response.json({
      expression: `{f:${salaryId}} * 0.8`,
      kind: "formula",
      result_type: "decimal",
      preview: { record_id: recordId, value: "18400.0" },
      warnings: [],
    }),
  );
  try {
    const checked = await checkCalculatedField(
      { moduleId, name: "", expression: "{Salary} * 0.8" },
      controller.signal,
    );
    expect(checked).toEqual({
      expression: `{f:${salaryId}} * 0.8`,
      kind: "formula",
      resultType: "decimal",
      preview: { recordId, value: "18400.0" },
      warnings: [],
    });
    expect(String(checkMock.requests[0]?.input)).toBe(
      `/api/modules/${moduleId}/calculated-field-checks`,
    );
    expect(checkMock.requests[0]?.init?.method).toBe("POST");
    expect(checkMock.requests[0]?.init?.signal).toBe(controller.signal);
    expect(JSON.parse(String(checkMock.requests[0]?.init?.body))).toEqual({
      expression: "{Salary} * 0.8",
    });

    await checkCalculatedField({
      moduleId,
      name: "  Take-home pay  ",
      expression: "{Salary} * 0.8",
    });
    expect(JSON.parse(String(checkMock.requests[1]?.init?.body))).toEqual({
      name: "Take-home pay",
      expression: "{Salary} * 0.8",
    });
  } finally {
    checkMock.restore();
  }

  const createMock = installFetch(() =>
    Response.json(wireCalculatedField(), { status: 201 }),
  );
  try {
    const created = await createCalculatedField({
      moduleId,
      name: "Take-home pay",
      expression: "{Salary} * 0.8",
    });
    expect(created.id).toBe(takeHomeId);
    expect(created.updatedAt).toBe(timestamp);
    expect(created.addedByDepartmentId).toBe(departmentId);
    expect(String(createMock.requests[0]?.input)).toBe(
      `/api/modules/${moduleId}/calculated-fields`,
    );
    expect(createMock.requests[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(createMock.requests[0]?.init?.body))).toEqual({
      name: "Take-home pay",
      expression: "{Salary} * 0.8",
    });
  } finally {
    createMock.restore();
  }

  const patchMock = installFetch(() =>
    Response.json(
      wireCalculatedField({
        name: "Net pay",
        updated_at: nextTimestamp,
      }),
    ),
  );
  try {
    const updated = await updateCalculatedField({
      fieldId: takeHomeId,
      updatedAt: timestamp,
      name: "Net pay",
    });
    expect(updated.name).toBe("Net pay");
    expect(updated.updatedAt).toBe(nextTimestamp);
    expect(String(patchMock.requests[0]?.input)).toBe(
      `/api/calculated-fields/${takeHomeId}`,
    );
    expect(patchMock.requests[0]?.init?.method).toBe("PATCH");
    expect(
      new Headers(patchMock.requests[0]?.init?.headers).get("If-Match"),
    ).toBe(timestamp);
    expect(JSON.parse(String(patchMock.requests[0]?.init?.body))).toEqual({
      name: "Net pay",
    });
  } finally {
    patchMock.restore();
  }

  const deleteMock = installFetch(() => new Response(null, { status: 204 }));
  try {
    await deleteCalculatedField(takeHomeId);
    expect(String(deleteMock.requests[0]?.input)).toBe(
      `/api/calculated-fields/${takeHomeId}`,
    );
    expect(deleteMock.requests[0]?.init?.method).toBe("DELETE");
  } finally {
    deleteMock.restore();
  }

  const mismatchMock = installFetch(() =>
    Response.json(wireCalculatedField({ module_id: statusTextId }), {
      status: 201,
    }),
  );
  try {
    await expect(
      createCalculatedField({
        moduleId,
        name: "Take-home pay",
        expression: "{Salary} * 0.8",
      }),
    ).rejects.toThrow(ApiContractError);
  } finally {
    mismatchMock.restore();
  }
});

test("AC-U8b-4 typed error detail helpers parse all calculated-field refusal classes", () => {
  const invalidExpr = new ApiError(422, "{Status} is not a number", {
    code: "expression_invalid",
    message: "{Status} is not a number",
    reason: "not_numeric",
    reference: `f:${statusTextId}`,
  });
  expect(getCalculatedExpressionError(invalidExpr)).toEqual({
    code: "expression_invalid",
    message: "{Status} is not a number",
    reason: "not_numeric",
    reference: `f:${statusTextId}`,
  });
  expect(getCalculatedFieldRefusal(invalidExpr)).toEqual({
    kind: "expression_invalid",
    code: "expression_invalid",
    message: "{Status} is not a number",
    reason: "not_numeric",
    reference: `f:${statusTextId}`,
  });

  const nameConflict = new ApiError(
    409,
    "A field named Salary already exists",
    {
      code: "field_name_conflict",
      message: "A field named Salary already exists",
    },
  );
  expect(getCalculatedFieldConflict(nameConflict)).toEqual({
    code: "field_name_conflict",
    message: "A field named Salary already exists",
  });
  expect(getCalculatedFieldRefusal(nameConflict)).toEqual({
    kind: "field_name_conflict",
    code: "field_name_conflict",
    message: "A field named Salary already exists",
  });

  const limitConflict = new ApiError(
    409,
    "The module already holds 50 calculated fields",
    {
      code: "limit_reached",
      message: "The module already holds 50 calculated fields",
    },
  );
  expect(getCalculatedFieldConflict(limitConflict)).toEqual({
    code: "limit_reached",
    message: "The module already holds 50 calculated fields",
  });

  const inUseConflict = new ApiError(
    409,
    "Take-home pay is used by other calculated fields",
    {
      code: "field_in_use",
      message: "Take-home pay is used by other calculated fields",
      dependents: [
        {
          kind: "calculated_field",
          id: rollupCalcId,
          name: "Double pay",
        },
      ],
    },
  );
  expect(getCalculatedFieldConflict(inUseConflict)).toEqual({
    code: "field_in_use",
    message: "Take-home pay is used by other calculated fields",
    dependents: [
      {
        kind: "calculated_field",
        id: rollupCalcId,
        name: "Double pay",
      },
    ],
  });

  const stale = new ApiError(412, "Field changed", "Field changed");
  expect(getCalculatedFieldRefusal(stale)).toEqual({
    kind: "stale_field",
    status: 412,
    message: "Field changed",
  });

  const missingIfMatch = new ApiError(
    428,
    "If-Match required",
    "If-Match required",
  );
  expect(getCalculatedFieldRefusal(missingIfMatch)).toEqual({
    kind: "missing_precondition",
    status: 428,
    message: "If-Match required",
  });
});

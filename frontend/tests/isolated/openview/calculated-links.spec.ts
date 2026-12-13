import { expect, test } from "@playwright/test";
import { ApiError } from "../../../src/lib/api";
import {
  createDepartmentLink,
  deleteDepartmentLink,
  getDepartmentLinkRefusal,
  listDepartmentLinks,
  listDepartmentModules,
  type DepartmentLinkField,
} from "../../../src/components/systems/openview/adapters/calculated-links-api";
import { getRecordCalculated } from "../../../src/components/systems/openview/adapters/record-calculated-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  CALCULATED_FIELD_FUNCTIONS,
  calculatedEditorExpression,
  formatD9Warning,
  linkInsertables,
  refusalMarks,
} from "../../../src/components/systems/openview/domain/calculated-expression";
import { listSandboxLiveModuleFields } from "../../../src/components/systems/sandbox/adapters/live-fields-api";
import { wirePagination } from "../../helpers/pagination";
import { installSyncFetch as installFetch } from "../helpers/fake-fetch";

const payrollDeptId = "00000000-0000-4000-8000-000000000d01";
const hrDeptId = "00000000-0000-4000-8000-000000000d02";
const receivableModId = "00000000-0000-4000-8000-000000000a01";
const paylistModId = "00000000-0000-4000-8000-000000000a02";
const hrModId = "00000000-0000-4000-8000-000000000a03";
const budgetFieldId = "00000000-0000-4000-8000-000000000f01";
const salaryFieldId = "00000000-0000-4000-8000-000000000f02";
const employeeFieldId = "00000000-0000-4000-8000-000000000f03";
const takeHomeFieldId = "00000000-0000-4000-8000-000000000f04";
const remainingFieldId = "00000000-0000-4000-8000-000000000f05";
const repairedPaylistFieldId = "00000000-0000-4000-8000-000000000f06";
const paylistRollupId = "00000000-0000-4000-8000-000000000f07";
const primaryLinkId = "00000000-0000-4000-8000-000000000e01";
const backupLinkId = "00000000-0000-4000-8000-000000000e02";
const crossDeptLinkId = "00000000-0000-4000-8000-000000000e03";
const multiOutLinkId = "00000000-0000-4000-8000-000000000e04";
const recordId = "00000000-0000-4000-8000-000000000c01";
const linkedRecordId = "00000000-0000-4000-8000-000000000c02";
const timestamp = "2026-12-06T08:00:00Z";

function makeField(
  overrides: Partial<OpenViewDataSourceField>,
): OpenViewDataSourceField {
  return {
    id: salaryFieldId,
    moduleId: paylistModId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
    ...overrides,
  };
}

function makeLink(
  overrides: Partial<DepartmentLinkField>,
): DepartmentLinkField {
  return {
    id: primaryLinkId,
    moduleId: paylistModId,
    name: "Receivable",
    position: 0,
    isDeleted: false,
    targetModuleId: receivableModId,
    multipleTargets: false,
    multipleSources: true,
    addedByDepartmentId: payrollDeptId,
    ...overrides,
  };
}

const modules = [
  { id: receivableModId, name: "Receivable", departmentId: payrollDeptId },
  { id: paylistModId, name: "Paylist", departmentId: payrollDeptId },
  { id: hrModId, name: "Employee directory", departmentId: hrDeptId },
];

const fieldsByModule: Record<string, OpenViewDataSourceField[]> = {
  [receivableModId]: [
    makeField({
      id: budgetFieldId,
      moduleId: receivableModId,
      name: "Budget",
      type: "number",
      position: 0,
    }),
    makeField({
      id: remainingFieldId,
      moduleId: receivableModId,
      name: "Remaining",
      type: "calculated",
      position: 1,
      config: {
        expression: `{f:${budgetFieldId}} - SUM({l:${primaryLinkId}:in:${salaryFieldId}})`,
        kind: "rollup",
        result_type: "decimal",
        repair: null,
      },
    }),
  ],
  [paylistModId]: [
    makeField({
      id: employeeFieldId,
      moduleId: paylistModId,
      name: "Employee",
      type: "text",
      position: 0,
    }),
    makeField({
      id: salaryFieldId,
      moduleId: paylistModId,
      name: "Salary",
      type: "number",
      position: 1,
    }),
    makeField({
      id: takeHomeFieldId,
      moduleId: paylistModId,
      name: "Take-home pay",
      type: "calculated",
      position: 2,
      config: {
        expression: `{f:${salaryFieldId}} * 0.9`,
        kind: "formula",
        result_type: "decimal",
        repair: null,
      },
    }),
    makeField({
      id: repairedPaylistFieldId,
      moduleId: paylistModId,
      name: "Broken calc",
      type: "calculated",
      position: 3,
      config: {
        expression: "1",
        kind: "formula",
        result_type: "decimal",
        repair: { reason: "field_closed" },
      },
    }),
    makeField({
      id: paylistRollupId,
      moduleId: paylistModId,
      name: "Nested rollup",
      type: "calculated",
      position: 4,
      config: {
        expression: `COUNT({l:${primaryLinkId}:in})`,
        kind: "rollup",
        result_type: "decimal",
        repair: null,
      },
    }),
  ],
  [hrModId]: [
    makeField({
      id: "00000000-0000-4000-8000-000000000f99",
      moduleId: hrModId,
      name: "HR Cost",
      type: "number",
      position: 0,
    }),
  ],
};

test("AC-U10-1 insert chips produce exact path text for incoming SUM, incoming COUNT, disambiguated links, and outgoing lookup", () => {
  expect(CALCULATED_FIELD_FUNCTIONS).toEqual([
    "SUM",
    "AVERAGE",
    "MIN",
    "MAX",
    "ROUND",
    "COUNT",
  ]);

  const singleIncoming = makeLink({
    id: primaryLinkId,
    moduleId: paylistModId,
    targetModuleId: receivableModId,
    name: "Receivable",
  });

  const receivableChips = linkInsertables({
    moduleId: receivableModId,
    departmentId: payrollDeptId,
    links: [singleIncoming],
    fieldsByModule,
    modules,
  });
  expect(receivableChips.map((item) => item.snippet)).toEqual([
    "COUNT({Paylist})",
    "SUM({Paylist → Salary})",
    "SUM({Paylist → Take-home pay})",
  ]);

  // Two incoming links from the same module use `<module> via <link name>`.
  const secondIncoming = makeLink({
    id: backupLinkId,
    moduleId: paylistModId,
    targetModuleId: receivableModId,
    name: "Backup receivable",
  });
  const disambiguated = linkInsertables({
    moduleId: receivableModId,
    departmentId: payrollDeptId,
    links: [singleIncoming, secondIncoming],
    fieldsByModule,
    modules,
  });
  expect(disambiguated.map((item) => item.snippet)).toEqual([
    "COUNT({Paylist via Receivable})",
    "SUM({Paylist via Receivable → Salary})",
    "SUM({Paylist via Receivable → Take-home pay})",
    "COUNT({Paylist via Backup receivable})",
    "SUM({Paylist via Backup receivable → Salary})",
    "SUM({Paylist via Backup receivable → Take-home pay})",
  ]);

  // Outgoing single-target link produces whole-expression lookup chips (including text fields, excluding rollups/repaired).
  const paylistChips = linkInsertables({
    moduleId: paylistModId,
    departmentId: payrollDeptId,
    links: [singleIncoming],
    fieldsByModule,
    modules,
  });
  expect(paylistChips).toEqual([
    {
      id: `${primaryLinkId}:out:${budgetFieldId}`,
      label: "{Receivable → Budget}",
      snippet: "{Receivable → Budget}",
      kind: "lookup",
      replace: true,
    },
  ]);
});

test("AC-U10-2 linkInsertables excludes cross-department links, repaired fields, and one-hop rollups/lookups, and converts stored paths to editor names", () => {
  const crossDeptLink = makeLink({
    id: crossDeptLinkId,
    moduleId: hrModId,
    targetModuleId: receivableModId,
    name: "HR link",
  });
  const multiTargetOutLink = makeLink({
    id: multiOutLinkId,
    moduleId: paylistModId,
    targetModuleId: receivableModId,
    name: "Receivables",
    multipleTargets: true,
  });

  // Cross-department link is excluded; repaired and nested rollup fields are excluded.
  const receivableChips = linkInsertables({
    moduleId: receivableModId,
    departmentId: payrollDeptId,
    links: [crossDeptLink],
    fieldsByModule,
    modules,
  });
  expect(receivableChips).toEqual([]);

  // Multi-target outgoing link wraps numeric fields in SUM(...) and excludes COUNT.
  const multiOutChips = linkInsertables({
    moduleId: paylistModId,
    departmentId: payrollDeptId,
    links: [multiTargetOutLink],
    fieldsByModule,
    modules,
  });
  expect(multiOutChips).toEqual([
    {
      id: `${multiOutLinkId}:out:${budgetFieldId}`,
      label: "SUM({Receivables → Budget})",
      snippet: "SUM({Receivables → Budget})",
      kind: "rollup",
      replace: false,
    },
  ]);

  // Stored -> editor form handles incoming SUM, incoming COUNT, and outgoing lookup paths.
  const link = makeLink({
    id: primaryLinkId,
    moduleId: paylistModId,
    targetModuleId: receivableModId,
    name: "Receivable",
  });
  const context = {
    moduleId: receivableModId,
    links: [link],
    fieldsByModule,
    modules,
  };
  expect(
    calculatedEditorExpression(
      `{f:${budgetFieldId}} - SUM({l:${primaryLinkId}:in:${salaryFieldId}}) + COUNT({l:${primaryLinkId}:in})`,
      fieldsByModule[receivableModId]!,
      context,
    ),
  ).toBe("{Budget} - SUM({Paylist → Salary}) + COUNT({Paylist})");

  expect(
    calculatedEditorExpression(
      `{l:${primaryLinkId}:out:${budgetFieldId}}`,
      fieldsByModule[paylistModId]!,
      { ...context, moduleId: paylistModId },
    ),
  ).toBe("{Receivable → Budget}");

  // Refusal marks highlight linked field tokens like {Paylist → Employee}.
  const error = new ApiError(422, "{Employee} is not a number", {
    code: "expression_invalid",
    message: "{Employee} is not a number",
    reason: "not_numeric",
    reference: `f:${employeeFieldId}`,
  });
  expect(
    refusalMarks(
      error,
      [...fieldsByModule[receivableModId]!, ...fieldsByModule[paylistModId]!],
      "SUM({Paylist → Employee})",
      receivableModId,
    ),
  ).toEqual({
    names: ["Paylist → Employee"],
    message: "{Employee} is not a number",
  });
});

test("AC-U10-3 formatD9Warning formats readers_cannot_read_source warnings clearly", () => {
  expect(
    formatD9Warning(
      {
        code: "readers_cannot_read_source",
        moduleName: "Paylist",
      },
      "Receivable",
    ),
  ).toBe(
    "Some readers of Receivable cannot see Paylist; they still see this value.",
  );
});

test("AC-U10-7 link, record-calculated, and sandbox live-fields adapters match backend contracts", async () => {
  const linkMock = installFetch((input, init) => {
    const url = String(input);
    if (url.startsWith("/api/modules?department_id=")) {
      return Response.json({
        items: [
          {
            id: receivableModId,
            department_id: payrollDeptId,
            module_name: "Receivable",
            title_field_id: budgetFieldId,
            created_at: timestamp,
            updated_at: timestamp,
            deleted_at: null,
            is_deleted: false,
            performed_by: null,
          },
        ],
        pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      });
    }
    if (url.startsWith("/api/fields?")) {
      return Response.json({
        items: [
          {
            id: primaryLinkId,
            module_id: paylistModId,
            name: "Receivable",
            type: "relationship",
            required: false,
            position: 0,
            audit_redacted: false,
            config: {},
            relationship_target_module_id: receivableModId,
            relationship_multiple_targets: false,
            relationship_multiple_sources: true,
            added_by_department_id: payrollDeptId,
            created_at: timestamp,
            updated_at: timestamp,
            deleted_at: null,
            is_deleted: false,
            performed_by: null,
          },
        ],
        pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
      });
    }
    if (
      url === `/api/modules/${paylistModId}/links` &&
      init?.method === "POST"
    ) {
      return Response.json(
        {
          id: primaryLinkId,
          module_id: paylistModId,
          name: "Receivable",
          type: "relationship",
          required: false,
          position: 3,
          audit_redacted: false,
          config: {},
          relationship_target_module_id: receivableModId,
          relationship_multiple_targets: false,
          relationship_multiple_sources: true,
          added_by_department_id: payrollDeptId,
          created_at: timestamp,
          updated_at: timestamp,
          deleted_at: null,
          is_deleted: false,
          performed_by: null,
        },
        { status: 201 },
      );
    }
    if (url === `/api/links/${primaryLinkId}` && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url === `/api/records/${recordId}/calculated`) {
      return Response.json({
        record_id: recordId,
        fields: [
          {
            field_id: remainingFieldId,
            name: "Remaining",
            kind: "rollup",
            result_type: "decimal",
            value: "955000",
            state: "ok",
            repair_reason: null,
            explanation: {
              operands: [
                { field_id: budgetFieldId, label: "Budget", value: 1000000 },
              ],
              links: [
                {
                  link_id: primaryLinkId,
                  link_name: "Receivable",
                  linked_module_id: paylistModId,
                  linked_module_name: "Paylist",
                  function: "SUM",
                  aggregate_value: "45000",
                  linked_count: 3,
                  can_read_linked_module: true,
                  linked_records: [{ id: linkedRecordId, title: "Lina Ford" }],
                },
              ],
            },
          },
        ],
      });
    }
    return new Response(null, { status: 404 });
  });

  try {
    const mods = await listDepartmentModules(payrollDeptId);
    expect(mods).toEqual([
      { id: receivableModId, departmentId: payrollDeptId, name: "Receivable" },
    ]);

    const links = await listDepartmentLinks();
    expect(links[0]).toMatchObject({
      id: primaryLinkId,
      moduleId: paylistModId,
      targetModuleId: receivableModId,
      multipleTargets: false,
      multipleSources: true,
      addedByDepartmentId: payrollDeptId,
    });

    const created = await createDepartmentLink({
      moduleId: paylistModId,
      name: "Receivable",
      targetModuleId: receivableModId,
      multipleTargets: false,
      multipleSources: true,
    });
    expect(created.id).toBe(primaryLinkId);
    expect(created.addedByDepartmentId).toBe(payrollDeptId);

    await deleteDepartmentLink(primaryLinkId);

    const explained = await getRecordCalculated(recordId);
    expect(explained.fields[0]?.explanation.links[0]?.linkedRecords).toEqual([
      { id: linkedRecordId, title: "Lina Ford" },
    ]);

    const liveFields = await listSandboxLiveModuleFields(paylistModId);
    expect(liveFields[0]?.addedByDepartmentId).toBe(payrollDeptId);
  } finally {
    linkMock.restore();
  }

  expect(
    getDepartmentLinkRefusal(
      new ApiError(422, "A relationship cannot link a module to itself", {
        code: "self_link",
        message: "A relationship cannot link a module to itself",
      }),
    ),
  ).toEqual({
    kind: "self_link",
    code: "self_link",
    message: "A relationship cannot link a module to itself",
  });
});

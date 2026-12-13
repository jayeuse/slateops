import { expect, test } from "@playwright/test";

import type {
  AutomationApprovalAction,
  AutomationApprovalActionValue,
} from "../../../src/components/systems/openview/adapters/automation-approvals-api";
import type { AutomationTargets } from "../../../src/components/systems/openview/adapters/rules-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import { RuleActionEditors } from "../../../src/components/systems/openview/components/rule-action-editors";
import { RuleRowStatusBadges } from "../../../src/components/systems/openview/components/module-rules-section";
import {
  approvalActionLines,
  approvalStateBadge,
  approvalValueLine,
  approvalValueText,
  isOtherDepartmentModule,
  waitingApprovalSentence,
} from "../../../src/components/systems/openview/domain/approval-words";
import { staticMarkup } from "../sandbox/static-markup";

// S8 approval words and editor marking (docs/specs/automations-approval.md
// A1, A9, AP-11).

const payrollDepartmentId = "00000000-0000-4000-8000-000000000d01";
const financeDepartmentId = "00000000-0000-4000-8000-000000000d02";
const financeModuleId = "00000000-0000-4000-8000-000000000a02";
const sourceFieldId = "00000000-0000-4000-8000-000000000f01";
const totalFieldId = "00000000-0000-4000-8000-000000000f02";
const linkFieldId = "00000000-0000-4000-8000-000000000f03";

function value(
  entry: Partial<AutomationApprovalActionValue>,
): AutomationApprovalActionValue {
  return {
    fieldId: totalFieldId,
    fieldName: "Total",
    value: { literal: 500 },
    sourceFieldId: null,
    sourceFieldName: null,
    ...entry,
  };
}

const action: AutomationApprovalAction = {
  index: 0,
  moduleName: "Disbursement",
  linkFieldName: "Paylist",
  values: [value({})],
};

test("AP-11 waiting approval names the department, never a blank", () => {
  expect(waitingApprovalSentence("Finance")).toBe(
    "Waiting for Finance approval",
  );
  expect(waitingApprovalSentence("Legal")).toBe("Waiting for Legal approval");
  expect(waitingApprovalSentence("  ")).toBe("Waiting for department approval");
});

test("AP-11 approval states map to plain labels and badge tones", () => {
  expect(approvalStateBadge("waiting")).toEqual({
    label: "Waiting",
    variant: "warning",
  });
  expect(approvalStateBadge("approved")).toEqual({
    label: "Approved",
    variant: "success",
  });
});

test("A9 approval values read as fixed values, copies, or expressions", () => {
  expect(approvalValueText(null)).toBe("empty");
  expect(approvalValueText("")).toBe("empty");
  expect(approvalValueText(true)).toBe("Yes");
  expect(approvalValueText(false)).toBe("No");
  expect(approvalValueText(500)).toBe("500");
  expect(approvalValueText("Approved")).toBe("Approved");
  expect(approvalValueText({ nested: true })).toBe("");

  expect(approvalValueLine(value({}))).toBe("Total = 500");
  expect(
    approvalValueLine(
      value({
        value: { copy: sourceFieldId },
        sourceFieldId,
        sourceFieldName: "Amount",
      }),
    ),
  ).toBe("Total from Amount");
  expect(approvalValueLine(value({ value: { copy: sourceFieldId } }))).toBe(
    "Total",
  );
  expect(
    approvalValueLine(value({ value: { expression: "{Salary} * 0.1" } })),
  ).toBe("Total = {Salary} * 0.1");
  expect(approvalValueLine(value({ value: {} }))).toBe("Total");
});

test("A9 summary names the target module, the link, and the copied values only", () => {
  expect(approvalActionLines(action)).toEqual([
    "Create a record in Disbursement, linked by Paylist",
    "Fields: Total = 500",
  ]);
  expect(approvalActionLines({ ...action, linkFieldName: null })).toEqual([
    "Create a record in Disbursement",
    "Fields: Total = 500",
  ]);
  expect(approvalActionLines({ ...action, values: [] })).toEqual([
    "Create a record in Disbursement, linked by Paylist",
  ]);
});

test("A1 a module of another department is marked, one of the same is not", () => {
  expect(
    isOtherDepartmentModule(
      { departmentId: financeDepartmentId },
      payrollDepartmentId,
    ),
  ).toBe(true);
  expect(
    isOtherDepartmentModule(
      { departmentId: payrollDepartmentId },
      payrollDepartmentId,
    ),
  ).toBe(false);
  expect(isOtherDepartmentModule({}, payrollDepartmentId)).toBe(false);
  expect(
    isOtherDepartmentModule({ departmentId: financeDepartmentId }, undefined),
  ).toBe(false);
});

const targets: AutomationTargets = {
  modules: [
    {
      id: financeModuleId,
      name: "Disbursement",
      departmentId: financeDepartmentId,
      departmentName: "Finance",
      fields: [
        {
          id: totalFieldId,
          name: "Total",
          type: "number",
          required: false,
          options: null,
        },
      ],
      linksToThis: [
        {
          id: linkFieldId,
          name: "Paylist",
          multipleTargets: false,
          multipleSources: true,
        },
      ],
    },
  ],
  channels: [],
  board: null,
  groups: [],
  people: [],
};

const allFields: OpenViewDataSourceField[] = [
  {
    id: sourceFieldId,
    moduleId: financeModuleId,
    name: "Amount",
    type: "number",
    required: false,
    position: 0,
    config: {},
  },
];

function renderCreateRecord(departmentId: string): string {
  return staticMarkup(RuleActionEditors, {
    moduleName: "Paylist",
    departmentId,
    actions: [
      {
        kind: "create_record",
        moduleId: financeModuleId,
        linkFieldId: linkFieldId,
        values: [],
      },
    ],
    allFields,
    targets,
    ownTemplateChips: [],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    onChangeAction: () => {},
    onMoveAction: () => {},
    onRemoveAction: () => {},
  });
}

test("A1 the create-record editor offers a foreign module with its department", () => {
  const html = renderCreateRecord(payrollDepartmentId);
  expect(html).toContain("Disbursement (Finance)");
  expect(html).toContain("Needs Finance approval before it can turn on.");
});

test("A1 a module of the automation's own department is offered plainly", () => {
  const html = renderCreateRecord(financeDepartmentId);
  expect(html).toContain("Disbursement");
  expect(html).not.toContain("Disbursement (Finance)");
  expect(html).not.toContain("Needs Finance approval before it can turn on.");
});

test("AP-11 the rule row says which department is waiting", () => {
  const html = staticMarkup(RuleRowStatusBadges, {
    rule: {
      enabled: false,
      repair: null,
      lastRun: null,
      approvals: [
        {
          departmentId: financeDepartmentId,
          departmentName: "Finance",
          state: "waiting",
        },
        {
          departmentId: "00000000-0000-4000-8000-000000000d03",
          departmentName: "Legal",
          state: "approved",
        },
      ],
    },
  });
  expect(html).toContain("Off");
  expect(html).toContain("Waiting for Finance approval");
  expect(html).not.toContain("Waiting for Legal approval");
});

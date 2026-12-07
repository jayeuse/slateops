import { expect, test } from "@playwright/test";

import type { ModuleGuard } from "../../../src/components/systems/openview/adapters/guards-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  guardConditionSummary,
  guardSentence,
  guardSentenceParts,
  statusPathErrorTarget,
  statusPathSentenceParts,
} from "../../../src/components/systems/openview/domain/guard-words";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const deptId = "00000000-0000-4000-8000-000000000d01";
const statusId = "00000000-0000-4000-8000-000000000f01";
const approverId = "00000000-0000-4000-8000-000000000f02";
const requestedById = "00000000-0000-4000-8000-000000000f03";
const removedFieldId = "00000000-0000-4000-8000-000000000f99";
const draftId = "00000000-0000-4000-8000-000000000101";
const submittedId = "00000000-0000-4000-8000-000000000102";
const approvedId = "00000000-0000-4000-8000-000000000103";
const removedOptionId = "00000000-0000-4000-8000-000000000199";
const leadsGroupId = "00000000-0000-4000-8000-000000000a01";
const missingGroupId = "00000000-0000-4000-8000-000000000g99";
const guardId = "00000000-0000-4000-8000-000000000b01";

const statusField: OpenViewDataSourceField = {
  id: statusId,
  moduleId,
  name: "Status",
  type: "select",
  required: false,
  position: 0,
  config: {
    options: [
      { id: draftId, label: "Draft" },
      { id: submittedId, label: "Submitted" },
      { id: approvedId, label: "Approved" },
    ],
  },
};

const approverField: OpenViewDataSourceField = {
  id: approverId,
  moduleId,
  name: "Approver",
  type: "user",
  required: false,
  position: 1,
  config: {},
};

const requestedByField: OpenViewDataSourceField = {
  id: requestedById,
  moduleId,
  name: "Requested by",
  type: "user",
  required: false,
  position: 2,
  config: {},
};

const fields = [statusField, approverField, requestedByField];
const groups = [{ id: leadsGroupId, name: "Leads" }];

function makeStatusPathGuard(
  overrides: Partial<ModuleGuard> = {},
): ModuleGuard {
  return {
    id: guardId,
    moduleId,
    name: "Request approval path",
    kind: "status_path",
    severity: "refuse",
    match: "all",
    conditions: [],
    requiredFieldId: null,
    statusFieldId: statusId,
    moves: [
      {
        from: null,
        to: draftId,
        who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
      },
      {
        from: draftId,
        to: submittedId,
        who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
      },
      {
        from: submittedId,
        to: approvedId,
        who: {
          groupIds: [],
          userFieldIds: [approverId],
          exceptUserFieldIds: [requestedById],
        },
      },
    ],
    message: "Request approval path",
    enabled: true,
    position: 0,
    addedByDepartmentId: deptId,
    repair: null,
    createdAt: "2026-12-07T08:00:00Z",
    updatedAt: "2026-12-07T08:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
    ...overrides,
  };
}

test("formats the approval status path sentence and handles groups, except-only, and removed parts", () => {
  const approvalGuard = makeStatusPathGuard();
  const sentence = statusPathSentenceParts(approvalGuard, fields, groups)
    .map((part) => part.text)
    .join("");
  expect(sentence).toBe(
    "Status: (empty) → Draft by anyone; Draft → Submitted by anyone; Submitted → Approved only by the person in Approver, never the person in Requested by",
  );
  expect(
    guardSentence(approvalGuard, fields, { omitRefuseLead: true, groups }),
  ).toBe(sentence);
  expect(guardConditionSummary(approvalGuard, fields, groups)).toBe(sentence);

  const groupGuard = makeStatusPathGuard({
    moves: [
      {
        from: draftId,
        to: submittedId,
        who: {
          groupIds: [leadsGroupId],
          userFieldIds: [approverId],
          exceptUserFieldIds: [],
        },
      },
      {
        from: submittedId,
        to: null,
        who: {
          groupIds: [],
          userFieldIds: [],
          exceptUserFieldIds: [requestedById],
        },
      },
    ],
  });
  expect(guardSentence(groupGuard, fields, { groups })).toBe(
    "Status: Draft → Submitted only by Leads or the person in Approver; Submitted → (empty) by anyone, never the person in Requested by",
  );
  expect(guardSentence(groupGuard, fields)).toBe(
    "Status: Draft → Submitted only by a permitted group or the person in Approver; Submitted → (empty) by anyone, never the person in Requested by",
  );

  const missingParts = guardSentenceParts(
    makeStatusPathGuard({
      statusFieldId: statusId,
      moves: [
        {
          from: removedOptionId,
          to: approvedId,
          who: {
            groupIds: [missingGroupId],
            userFieldIds: [removedFieldId],
            exceptUserFieldIds: [],
          },
        },
      ],
    }),
    fields,
    { groups },
  );
  expect(missingParts.map((part) => part.text).join("")).toBe(
    "Status: (removed option) → Approved only by Removed group or the person in Removed field",
  );
  expect(missingParts.filter((part) => part.kind === "missing")).toEqual([
    { text: "(removed option)", kind: "missing" },
    { text: "Removed group", kind: "missing" },
    { text: "Removed field", kind: "missing" },
  ]);

  const emptyMovesParts = statusPathSentenceParts(
    { statusFieldId: "", moves: [] },
    fields,
    groups,
  );
  expect(emptyMovesParts.map((part) => part.text).join("")).toBe(
    "a field: no moves",
  );
});

test("maps status-path 422 guard_invalid reasons to the owning control", () => {
  expect(
    statusPathErrorTarget("status_field_invalid", "Invalid status field"),
  ).toBe("statusField");
  expect(
    statusPathErrorTarget("default_not_allowed", "Default move required"),
  ).toBe("defaultMoveFrom");
  expect(
    statusPathErrorTarget("start_person_field", "No user fields from empty"),
  ).toBe("startPersonField");
  expect(statusPathErrorTarget("move_invalid", "Duplicate move")).toBe("moves");
  expect(
    statusPathErrorTarget("user_field_invalid", "Invalid user field"),
  ).toBe("moves");
  expect(
    statusPathErrorTarget("group_not_manageable", "Group outside department"),
  ).toBe("moves");
  expect(
    statusPathErrorTarget("kind_change_not_allowed", "Cannot change kind"),
  ).toBe("form");
});

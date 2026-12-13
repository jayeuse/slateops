import { expect, test } from "@playwright/test";

import type {
  AutomationTargets,
  ModuleAutomation,
} from "../../../src/components/systems/openview/adapters/rules-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  AUTOMATION_RUN_STATE_LABELS,
  automationRunReasonText,
  automationRunStateLabel,
  buildConditionLinkedOperands,
  formatAutomationRepairMessage,
  mapAutomationRefusalTarget,
  ruleConditionWireFromDraft,
  ruleDraftFromAutomation,
  ruleDraftSentenceParts,
  rulePayloadFromDraft,
  ruleSentence,
  ruleSentenceParts,
  templateInsertables,
  templateToEditorText,
  timeBasedFieldIds,
  validateAutomationTemplate,
} from "../../../src/components/systems/openview/domain/rule-words";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const disbursementId = "00000000-0000-4000-8000-000000000a02";
const statusId = "00000000-0000-4000-8000-000000000f01";
const amountId = "00000000-0000-4000-8000-000000000f02";
const budgetId = "00000000-0000-4000-8000-000000000f03";
const ownerId = "00000000-0000-4000-8000-000000000f04";
const linkId = "00000000-0000-4000-8000-000000000f05";
const disbLinkId = "00000000-0000-4000-8000-000000000f06";
const deptTierId = "00000000-0000-4000-8000-000000000f07";
const removedId = "00000000-0000-4000-8000-000000000f99";
const channelId = "00000000-0000-4000-8000-000000000e01";
const stageId = "00000000-0000-4000-8000-000000000e02";
const groupId = "00000000-0000-4000-8000-000000000e03";
const userId = "00000000-0000-4000-8000-000000000e04";

const fields: OpenViewDataSourceField[] = [
  {
    id: statusId,
    moduleId,
    name: "Status",
    type: "select",
    required: true,
    position: 0,
    config: {
      options: [
        { id: "opt-draft", label: "Draft" },
        { id: "opt-approved", label: "Approved" },
      ],
    },
  },
  {
    id: amountId,
    moduleId,
    name: "Amount",
    type: "decimal",
    required: false,
    position: 1,
    config: {},
  },
  {
    id: budgetId,
    moduleId,
    name: "Budget",
    type: "number",
    required: false,
    position: 2,
    config: {},
  },
  {
    id: ownerId,
    moduleId,
    name: "Owner",
    type: "user",
    required: false,
    position: 3,
    config: {},
  },
];

const targets: AutomationTargets = {
  modules: [
    {
      id: disbursementId,
      name: "Disbursement",
      fields: [],
      linksToThis: [
        {
          id: disbLinkId,
          name: "Paylist",
          multipleTargets: false,
          multipleSources: true,
        },
      ],
    },
  ],
  channels: [{ id: channelId, name: "payroll" }],
  board: {
    id: "00000000-0000-4000-8000-000000000e10",
    stages: [{ id: stageId, name: "To do" }],
  },
  groups: [{ id: groupId, name: "Payroll" }],
  people: [{ id: userId, name: "Mara" }],
};

const deptModuleId = "00000000-0000-4000-8000-000000000a03";

function makeRule(overrides: Partial<ModuleAutomation> = {}): ModuleAutomation {
  return {
    id: "00000000-0000-4000-8000-000000000b01",
    moduleId,
    moduleName: "Paylist",
    name: "Rule",
    enabled: false,
    enabledBy: null,
    whenKind: "record-created",
    whenFieldId: null,
    whenCondition: null,
    whenOffsetDays: null,
    schedule: null,
    match: "all",
    conditions: [],
    actions: [],
    repair: null,
    position: 0,
    lastRun: null,
    approvals: [],
    createdAt: "2026-12-06T08:00:00Z",
    updatedAt: "2026-12-06T08:00:00Z",
    performedBy: null,
    ...overrides,
  };
}

test("AC-E11 ruleSentence builds the Paylist approval -> Disbursement example and all 5 action clauses", () => {
  const approvalRule = makeRule({
    whenKind: "threshold-crossed",
    whenFieldId: statusId,
    whenCondition: {
      left: `{f:${statusId}}`,
      operator: "=",
      right: { literal: "opt-approved" },
    },
    actions: [
      {
        kind: "create_record",
        moduleId: disbursementId,
        linkFieldId: disbLinkId,
        values: [],
      },
    ],
  });
  expect(
    ruleSentence(approvalRule, { moduleName: "Paylist", fields, targets }),
  ).toBe(
    "When a Paylist's Status changes to Approved → create a Disbursement linked to it",
  );

  const multiAction = makeRule({
    whenKind: "field-changed",
    whenFieldId: amountId,
    match: "any",
    conditions: [
      { left: `{f:${amountId}}`, operator: ">", right: { literal: 500 } },
      {
        left: `{l:${linkId}:out:${deptTierId}}`,
        operator: "=",
        right: { literal: "Tier 1" },
      },
    ],
    actions: [
      {
        kind: "set_field",
        fieldId: statusId,
        value: { literal: "opt-approved" },
      },
      {
        kind: "notify",
        userIds: [userId],
        groupIds: [],
        userFieldIds: [],
        message: "Check",
      },
      { kind: "post", conversationId: channelId, message: "Posted" },
      { kind: "board_card", title: "Follow up", description: null, stageId },
    ],
  });
  expect(
    ruleSentence(multiAction, {
      moduleName: "Paylist",
      fields,
      targets,
      links: [
        {
          id: linkId,
          moduleId,
          name: "Department",
          targetModuleId: deptModuleId,
        },
      ],
      linkedFieldsByModule: {
        [deptModuleId]: [
          {
            id: deptTierId,
            moduleId: deptModuleId,
            name: "Tier",
            type: "text",
            required: false,
            position: 0,
            config: {},
          },
        ],
      },
    }),
  ).toBe(
    "When a Paylist's Amount changes, if Amount is greater than 500 or Department → Tier equals Tier 1 → set Status to Approved and notify Mara and post in #payroll and add a Board card in To do",
  );
});

test("ruleSentenceParts and ruleDraftSentenceParts render missing parts as their kind", () => {
  const parts = ruleSentenceParts(
    makeRule({
      whenKind: "threshold-crossed",
      whenFieldId: null,
      whenCondition: null,
      conditions: [
        { left: `{f:${removedId}}`, operator: "empty", right: null },
      ],
      actions: [],
    }),
    { moduleName: "", fields, targets },
  );
  expect(parts.map((p) => p.text).join("")).toBe(
    "When a field reaches a value, if Removed field is empty → no action yet",
  );
  expect(parts.filter((p) => p.kind === "missing")).toEqual([
    { text: "a field", kind: "missing" },
    { text: "a value", kind: "missing" },
    { text: "Removed field", kind: "missing" },
    { text: "no action yet", kind: "missing" },
  ]);

  const draftParts = ruleDraftSentenceParts(
    {
      name: "",
      whenKind: "record-created",
      whenFieldId: "",
      whenCondition: null,
      whenOffsetDays: 0,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [
        {
          kind: "set_field",
          fieldId: "",
          valueMode: "literal",
          literal: "",
          copyFieldId: "",
          expression: "",
        },
        { kind: "post", conversationId: "", message: "" },
      ],
    },
    { moduleName: "Paylist", fields, targets },
  );
  expect(draftParts.map((p) => p.text).join("")).toBe(
    "When a Paylist is created → set a field to a value and post in a channel",
  );
  expect(draftParts.filter((p) => p.kind === "missing")).toEqual([
    { text: "a field", kind: "missing" },
    { text: "a value", kind: "missing" },
    { text: "a channel", kind: "missing" },
  ]);
});

test("formats run-state words including Stopped: loop and Refused by guard <name>", () => {
  expect(AUTOMATION_RUN_STATE_LABELS).toEqual({
    succeeded: "Succeeded",
    failed: "Failed",
    stopped_loop: "Stopped: loop",
    skipped: "Skipped: conditions not met",
    refused: "Refused: outside the department",
  });
  expect(automationRunStateLabel("stopped_loop")).toBe("Stopped: loop");
  expect(
    automationRunReasonText({
      state: "failed",
      message: "Refused by guard Budget check",
    }),
  ).toBe("Refused by guard Budget check");
  expect(
    automationRunReasonText({
      state: "stopped_loop",
      message: "Stopped: loop (10 steps)",
    }),
  ).toBe("Stopped: loop (10 steps)");
  expect(
    automationRunReasonText({
      state: "refused",
      message: null,
    }),
  ).toBe("Refused: outside the department");
});

test("AC-E11 validates template tokens and builds insertables from own and single-valued linked fields", () => {
  const links = [
    {
      id: linkId,
      moduleId,
      name: "Department",
      targetModuleId: deptModuleId,
      multipleTargets: false,
      isDeleted: false,
    },
    {
      id: disbLinkId,
      moduleId,
      name: "Items",
      targetModuleId: disbursementId,
      multipleTargets: true,
      isDeleted: false,
    },
  ];
  const linkedFieldsByModule = {
    [deptModuleId]: [
      {
        id: deptTierId,
        moduleId: deptModuleId,
        name: "Tier",
        type: "text" as const,
        required: false,
        position: 0,
        config: {},
      },
    ],
  };

  const chips = templateInsertables({
    moduleId,
    fields,
    links,
    linkedFieldsByModule,
  });
  expect(chips.own).toContainEqual({
    id: statusId,
    label: "Status",
    snippet: "{Status}",
  });
  expect(chips.linked).toEqual([
    {
      id: `${linkId}:out:${deptTierId}`,
      label: "Department → Tier",
      snippet: "{Department → Tier}",
    },
  ]);

  expect(
    validateAutomationTemplate("Approved: {Status} ({Department → Tier})", {
      moduleId,
      fields,
      links,
      linkedFieldsByModule,
    }),
  ).toEqual({ ok: true, invalidTokens: [] });

  expect(
    validateAutomationTemplate("Hello {UnknownField} and {Items → X}", {
      moduleId,
      fields,
      links,
      linkedFieldsByModule,
    }),
  ).toMatchObject({
    ok: false,
    invalidTokens: ["UnknownField", "Items → X"],
  });

  expect(
    validateAutomationTemplate("Unclosed {Status", {
      moduleId,
      fields,
      links,
      linkedFieldsByModule,
    }),
  ).toMatchObject({ ok: false });

  expect(
    templateToEditorText(
      `Status {f:${statusId}} in {l:${linkId}:out:${deptTierId}}`,
      fields,
      { moduleId, links, fieldsByModule: linkedFieldsByModule, modules: [] },
    ),
  ).toBe("Status {Status} in {Department → Tier}");
});

test("CO-2 builds linked operands, serializes rule drafts, and maps 422 refusal paths and repair reasons", () => {
  const links = [
    {
      id: linkId,
      moduleId,
      name: "Department",
      targetModuleId: deptModuleId,
      multipleTargets: false,
      isDeleted: false,
    },
  ];
  const linkedFieldsByModule = {
    [deptModuleId]: [
      {
        id: deptTierId,
        moduleId: deptModuleId,
        name: "Tier",
        type: "text" as const,
        required: false,
        position: 0,
        config: {},
      },
    ],
  };
  const linkedOperands = buildConditionLinkedOperands({
    moduleId,
    links,
    linkedFieldsByModule,
  });
  expect(linkedOperands).toHaveLength(1);
  expect(linkedOperands[0]!.path).toBe(`{l:${linkId}:out:${deptTierId}}`);

  const linkedCond = ruleConditionWireFromDraft(
    {
      id: "c1",
      leftFieldId: "",
      rawLeft: `{l:${linkId}:out:${deptTierId}}`,
      operator: "=",
      rightMode: "literal",
      rightLiteral: "Tier 1",
      rightFieldId: "",
    },
    fields,
    linkedOperands,
  );
  expect(linkedCond).toEqual({
    ok: true,
    condition: {
      left: `{l:${linkId}:out:${deptTierId}}`,
      operator: "=",
      right: { literal: "Tier 1" },
    },
  });

  const existing = makeRule({
    name: "Alert budget",
    whenKind: "threshold-crossed",
    whenFieldId: amountId,
    whenCondition: {
      left: `{f:${amountId}}`,
      operator: "<",
      right: `{f:${budgetId}} * 0.1`,
    },
    actions: [
      {
        kind: "set_field",
        fieldId: amountId,
        value: { expression: `{f:${budgetId}} * 0.5` },
      },
      {
        kind: "notify",
        userIds: [userId],
        groupIds: [],
        userFieldIds: [],
        message: `{f:${statusId}} changed`,
      },
    ],
  });
  const draft = ruleDraftFromAutomation(existing, {
    moduleId,
    fields,
    links,
    linkedFieldsByModule,
  });
  expect(draft.whenCondition?.rightMode).toBe("expression");
  expect(draft.whenCondition?.rightLiteral).toBe("{Budget} * 0.1");
  expect(draft.actions[0]).toMatchObject({
    kind: "set_field",
    valueMode: "expression",
    expression: "{Budget} * 0.5",
  });
  expect(draft.actions[1]).toMatchObject({
    kind: "notify",
    message: "{Status} changed",
  });

  const payload = rulePayloadFromDraft(draft, {
    fields,
    linkedOperands,
  });
  expect(payload.ok).toBe(true);

  expect(mapAutomationRefusalTarget("actions[2].message")).toEqual({
    area: "action",
    index: 2,
    field: "message",
  });
  expect(mapAutomationRefusalTarget("conditions[0].right")).toEqual({
    area: "conditions",
    index: 0,
  });
  expect(mapAutomationRefusalTarget("when_field_id")).toEqual({
    area: "whenField",
  });
  expect(
    formatAutomationRepairMessage(
      { reason: "field_closed", fieldId: amountId },
      fields,
    ),
  ).toContain("Amount");
});

test("CO-3 who conditions format sentences, round-trip drafts, and preserve skipped no-person run text", () => {
  const whoRule = makeRule({
    whenKind: "field-changed",
    whenFieldId: statusId,
    match: "all",
    conditions: [
      {
        left: `{f:${statusId}}`,
        operator: "=",
        right: { literal: "opt-approved" },
      },
      { who: "is_field", fieldId: ownerId },
      { who: "not_in_group", groupId },
    ],
    actions: [
      {
        kind: "notify",
        userIds: [userId],
        groupIds: [],
        userFieldIds: [],
        message: "Approved",
      },
    ],
  });
  expect(
    ruleSentence(whoRule, { moduleName: "Paylist", fields, targets }),
  ).toBe(
    "When a Paylist's Status changes, if Status equals Approved and the change was made by the person in Owner and the change was not made by someone in Payroll → notify Mara",
  );

  const draft = ruleDraftFromAutomation(whoRule, { moduleId, fields });
  expect(draft.conditions[1]).toEqual({
    id: "init-1",
    kind: "who",
    whoOperator: "is_field",
    groupId: "",
    fieldId: ownerId,
  });
  expect(draft.conditions[2]).toEqual({
    id: "init-2",
    kind: "who",
    whoOperator: "not_in_group",
    groupId,
    fieldId: "",
  });

  const payload = rulePayloadFromDraft(draft, { fields });
  expect(payload.ok).toBe(true);
  if (payload.ok) {
    expect(payload.payload.conditions?.[1]).toEqual({
      who: "is_field",
      fieldId: ownerId,
    });
    expect(payload.payload.conditions?.[2]).toEqual({
      who: "not_in_group",
      groupId,
    });
  }

  expect(
    automationRunReasonText({
      state: "skipped",
      message: "Conditions not met: no person made this change",
    }),
  ).toBe("Conditions not met: no person made this change");
  expect(
    automationRunReasonText({
      state: "skipped",
      message: "Conditions not met",
    }),
  ).toBe("Skipped: conditions not met");
});

test("AC-T1..AC-T14 formats date-reached and schedule sentences, round-trips drafts, detects time-based formulas, and maps refusal paths", () => {
  const expiryId = "00000000-0000-4000-8000-000000000f08";
  const daysPastId = "00000000-0000-4000-8000-000000000f09";
  const doubledPastId = "00000000-0000-4000-8000-000000000f10";
  const spanDaysId = "00000000-0000-4000-8000-000000000f11";
  const endDateId = "00000000-0000-4000-8000-000000000f12";

  const timeFields: OpenViewDataSourceField[] = [
    ...fields,
    {
      id: expiryId,
      moduleId,
      name: "Expiry",
      type: "date",
      required: false,
      position: 4,
      config: {},
    },
    {
      id: endDateId,
      moduleId,
      name: "End",
      type: "date",
      required: false,
      position: 5,
      config: {},
    },
    {
      id: daysPastId,
      moduleId,
      name: "Days past due",
      type: "calculated",
      required: false,
      position: 6,
      config: {
        kind: "formula",
        expression: `DAYS({f:${expiryId}}, TODAY())`,
        result_type: "number",
        repair: null,
      },
    },
    {
      id: doubledPastId,
      moduleId,
      name: "Doubled past",
      type: "calculated",
      required: false,
      position: 7,
      config: {
        kind: "formula",
        expression: `{f:${daysPastId}} * 2`,
        result_type: "number",
        repair: null,
      },
    },
    {
      id: spanDaysId,
      moduleId,
      name: "Span days",
      type: "calculated",
      required: false,
      position: 8,
      config: {
        kind: "formula",
        expression: `DAYS({f:${expiryId}}, {f:${endDateId}})`,
        result_type: "number",
        repair: null,
      },
    },
  ];

  expect(timeBasedFieldIds(timeFields)).toEqual(
    new Set([daysPastId, doubledPastId]),
  );

  const nearExpiryRule = makeRule({
    moduleName: "Product",
    whenKind: "date-reached",
    whenFieldId: expiryId,
    whenOffsetDays: -30,
    actions: [
      {
        kind: "set_field",
        fieldId: statusId,
        value: { literal: "opt-approved" },
      },
    ],
  });
  expect(
    ruleSentence(nearExpiryRule, {
      moduleName: "Product",
      fields: timeFields,
      targets,
    }),
  ).toBe("When a Product's Expiry is 30 days away → set Status to Approved");

  expect(
    ruleSentence(
      makeRule({
        moduleName: "Product",
        whenKind: "date-reached",
        whenFieldId: expiryId,
        whenOffsetDays: 0,
        actions: [],
      }),
      { moduleName: "Product", fields: timeFields, targets },
    ),
  ).toBe("When a Product's Expiry is reached → no action yet");

  expect(
    ruleSentence(
      makeRule({
        moduleName: "Product",
        whenKind: "date-reached",
        whenFieldId: expiryId,
        whenOffsetDays: 1,
        actions: [],
      }),
      { moduleName: "Product", fields: timeFields, targets },
    ),
  ).toBe("When a Product's Expiry is 1 day past → no action yet");

  expect(
    ruleSentence(
      makeRule({
        whenKind: "schedule",
        schedule: {
          cadence: "daily",
          time: "08:00",
          weekday: null,
          monthDays: null,
        },
        actions: [
          {
            kind: "create_record",
            moduleId: disbursementId,
            linkFieldId: null,
            values: [],
          },
        ],
      }),
      { moduleName: "Product", fields: timeFields, targets },
    ),
  ).toBe("Every day at 08:00 → create a Disbursement");

  expect(
    ruleSentence(
      makeRule({
        whenKind: "schedule",
        schedule: {
          cadence: "weekly",
          time: "08:00",
          weekday: 1,
          monthDays: null,
        },
        actions: [{ kind: "post", conversationId: channelId, message: "Hi" }],
      }),
      { moduleName: "Product", fields: timeFields, targets },
    ),
  ).toBe("Every Monday at 08:00 → post in #payroll");

  const monthlyRule = makeRule({
    whenKind: "schedule",
    schedule: {
      cadence: "monthly",
      time: "08:00",
      weekday: null,
      monthDays: [15, "last"],
    },
    actions: [
      { kind: "post", conversationId: channelId, message: "Release payroll" },
    ],
  });
  expect(
    ruleSentence(monthlyRule, {
      moduleName: "Product",
      fields: timeFields,
      targets,
    }),
  ).toBe(
    "On the 15th and the last day of each month at 08:00 → post in #payroll",
  );

  const dateDraft = ruleDraftFromAutomation(nearExpiryRule, {
    moduleId,
    fields: timeFields,
  });
  expect(dateDraft.whenOffsetDays).toBe(-30);
  const datePayload = rulePayloadFromDraft(dateDraft, {
    fields: timeFields,
    targets,
  });
  expect(datePayload).toMatchObject({
    ok: true,
    payload: {
      whenKind: "date-reached",
      whenFieldId: expiryId,
      whenOffsetDays: -30,
      schedule: null,
    },
  });

  const monthlyDraft = ruleDraftFromAutomation(monthlyRule, {
    moduleId,
    fields: timeFields,
  });
  expect(monthlyDraft.schedule).toEqual({
    cadence: "monthly",
    time: "08:00",
    weekday: 1,
    monthDays: [15, "last"],
  });
  const monthlyPayload = rulePayloadFromDraft(monthlyDraft, {
    fields: timeFields,
    targets,
  });
  expect(monthlyPayload).toMatchObject({
    ok: true,
    payload: {
      whenKind: "schedule",
      whenFieldId: null,
      whenOffsetDays: null,
      schedule: {
        cadence: "monthly",
        time: "08:00",
        weekday: null,
        monthDays: [15, "last"],
      },
    },
  });

  // Schedule blocks leftover conditions and set_field actions.
  expect(
    rulePayloadFromDraft(
      {
        ...monthlyDraft,
        conditions: [
          {
            id: "c1",
            leftFieldId: statusId,
            operator: "=",
            rightMode: "literal",
            rightLiteral: "opt-approved",
            rightFieldId: "",
          },
        ],
      },
      { fields: timeFields, targets },
    ),
  ).toEqual({
    ok: false,
    error: "Not available on a schedule.",
    target: { area: "conditions", index: 0 },
  });

  expect(
    rulePayloadFromDraft(
      {
        ...monthlyDraft,
        actions: [
          {
            kind: "set_field",
            fieldId: statusId,
            valueMode: "literal",
            literal: "opt-approved",
            copyFieldId: "",
            expression: "",
          },
        ],
      },
      { fields: timeFields, targets },
    ),
  ).toEqual({
    ok: false,
    error: "Not available on a schedule.",
    target: { area: "action", index: 0, field: "form" },
  });

  expect(mapAutomationRefusalTarget("when_offset_days")).toEqual({
    area: "whenOffset",
  });
  expect(mapAutomationRefusalTarget("schedule.month_days")).toEqual({
    area: "whenSchedule",
    field: "monthDays",
  });
  expect(mapAutomationRefusalTarget("schedule.time")).toEqual({
    area: "whenSchedule",
    field: "time",
  });
});

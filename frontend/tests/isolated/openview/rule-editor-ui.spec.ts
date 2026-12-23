import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import type { AutomationTargets } from "../../../src/components/systems/openview/adapters/rules-api";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-schemas";
import { ConditionRows } from "../../../src/components/systems/openview/components/condition-rows";
import { RuleActionEditors } from "../../../src/components/systems/openview/components/rule-action-editors";
import { RuleEditorBody } from "../../../src/components/systems/openview/components/rule-editor";
import { RuleTryPanelBody } from "../../../src/components/systems/openview/components/rule-try-panel";
import { RuleWhenTime } from "../../../src/components/systems/openview/components/rule-when-time";
import { TemplateTextInput } from "../../../src/components/systems/openview/components/template-text-input";
import { staticMarkup, markupText } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const disbModuleId = "00000000-0000-4000-8000-000000000a02";
const recModuleId = "00000000-0000-4000-8000-000000000a03";

const statusId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const takeHomeId = "00000000-0000-4000-8000-000000000f03";
const ownerId = "00000000-0000-4000-8000-000000000f04";
const brokenCalcId = "00000000-0000-4000-8000-000000000f05";
const linkToRecId = "00000000-0000-4000-8000-000000000f06";
const recTierId = "00000000-0000-4000-8000-000000000f07";
const disbAmountId = "00000000-0000-4000-8000-000000000f08";
const disbLinkId = "00000000-0000-4000-8000-000000000f09";

const channelId = "00000000-0000-4000-8000-000000000e01";
const stageId = "00000000-0000-4000-8000-000000000e02";
const groupId = "00000000-0000-4000-8000-000000000e03";
const userId = "00000000-0000-4000-8000-000000000e04";
const recordId = "00000000-0000-4000-8000-000000000c01";

const statusField: OpenViewDataSourceField = {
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
};

const salaryField: OpenViewDataSourceField = {
  id: salaryId,
  moduleId,
  name: "Salary",
  type: "decimal",
  required: false,
  position: 1,
  config: {},
};

const takeHomeField: OpenViewDataSourceField = {
  id: takeHomeId,
  moduleId,
  name: "Take-home pay",
  type: "calculated",
  required: false,
  position: 2,
  config: {
    expression: `{f:${salaryId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: null,
  },
};

const ownerField: OpenViewDataSourceField = {
  id: ownerId,
  moduleId,
  name: "Approver",
  type: "user",
  required: false,
  position: 3,
  config: {},
};

const brokenCalcField: OpenViewDataSourceField = {
  id: brokenCalcId,
  moduleId,
  name: "Broken calc",
  type: "calculated",
  required: false,
  position: 4,
  config: {
    expression: `{f:${salaryId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: { reason: "field_closed", field_id: salaryId },
  },
};

const allFields: OpenViewDataSourceField[] = [
  statusField,
  salaryField,
  takeHomeField,
  ownerField,
  brokenCalcField,
];

const recTierField: OpenViewDataSourceField = {
  id: recTierId,
  moduleId: recModuleId,
  name: "Tier",
  type: "text",
  required: false,
  position: 0,
  config: {},
};

const targets: AutomationTargets = {
  modules: [
    {
      id: disbModuleId,
      name: "Disbursement",
      fields: [
        {
          id: disbAmountId,
          name: "Amount",
          type: "decimal",
          required: true,
          options: null,
        },
      ],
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

const sampleRecord: OpenViewRecord = {
  id: recordId,
  moduleId,
  data: { [statusId]: "opt-approved", [salaryId]: "1200" },
  calculated: { [takeHomeId]: "1000" },
  displayValues: { [statusId]: "Approved" },
  createdAt: "2026-12-06T08:00:00Z",
  updatedAt: "2026-12-06T08:00:00Z",
  deletedAt: null,
  isDeleted: false,
  performedBy: null,
};

test("ConditionRows extracted component preserves guard markup and renders CO-2 linked operands", () => {
  const html = staticMarkup(ConditionRows, {
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: "",
        rawLeft: `{l:${linkToRecId}:out:${recTierId}}`,
        operator: "=",
        rightMode: "literal",
        rightLiteral: "Tier 1",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    allFields,
    linkedOperands: [
      {
        path: `{l:${linkToRecId}:out:${recTierId}}`,
        label: "Receivable → Tier",
        field: recTierField,
      },
    ],
    minConditions: 0,
  });

  expect(html).toContain('aria-label="Condition 1"');
  expect(html).toContain(">Match</label>");
  expect(html).toContain('label="This module"');
  expect(html).toContain('label="Linked record"');
  expect(html).toContain("Receivable → Tier");
  expect(html).toContain('aria-label="Remove condition 1"');
  expect(html).toContain("Add condition");
});

test("AC-E11 TemplateTextInput renders insert chips and live token validation errors", () => {
  const validHtml = staticMarkup(TemplateTextInput, {
    label: "Message",
    value: "Approved {Status} for {Receivable → Tier}",
    onChange: () => {},
    ownChips: [{ id: statusId, label: "Status", snippet: "{Status}" }],
    linkedChips: [
      {
        id: `${linkToRecId}:out:${recTierId}`,
        label: "Receivable → Tier",
        snippet: "{Receivable → Tier}",
      },
    ],
    maxLength: 300,
    validation: { ok: true, invalidTokens: [] },
  });
  expect(validHtml).toContain(">Message</label>");
  expect(validHtml).toContain('aria-label="Insert a field"');
  expect(validHtml).toContain("{Status}");
  expect(validHtml).toContain("{Receivable → Tier}");
  expect(validHtml).not.toContain('role="alert"');

  const invalidHtml = staticMarkup(TemplateTextInput, {
    label: "Message",
    value: "Hello {MissingField}",
    onChange: () => {},
    ownChips: [{ id: statusId, label: "Status", snippet: "{Status}" }],
    linkedChips: [],
    maxLength: 300,
    validation: {
      ok: false,
      message: "Unknown template token {MissingField}.",
      invalidTokens: ["MissingField"],
    },
  });
  expect(invalidHtml).toContain('aria-invalid="true"');
  expect(invalidHtml).toContain('role="alert"');
  expect(invalidHtml).toContain("Unknown template token {MissingField}.");
  expect(invalidHtml).toContain("<mark");
});

test("RuleActionEditors renders all five action editors, excludes calculated set_field targets, and names reorder/remove controls", () => {
  const html = staticMarkup(RuleActionEditors, {
    moduleName: "Paylist",
    actions: [
      {
        kind: "set_field",
        fieldId: salaryId,
        valueMode: "expression",
        literal: "",
        copyFieldId: "",
        expression: "{Take-home pay} * 0.1",
      },
      {
        kind: "create_record",
        moduleId: disbModuleId,
        linkFieldId: disbLinkId,
        values: [
          {
            fieldId: disbAmountId,
            valueMode: "copy",
            literal: "",
            copyFieldId: takeHomeId,
            expression: "",
          },
        ],
      },
      {
        kind: "notify",
        userIds: [userId],
        groupIds: [groupId],
        userFieldIds: [ownerId],
        message: "Approved {Status}",
      },
      {
        kind: "post",
        conversationId: channelId,
        message: "Posted {Status}",
      },
      {
        kind: "board_card",
        title: "Release {Status}",
        description: "Amount {Salary}",
        stageId,
      },
    ],
    allFields,
    targets,
    ownTemplateChips: [{ id: statusId, label: "Status", snippet: "{Status}" }],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    actionErrors: { 3: { message: "Template token is invalid" } },
    onChangeAction: () => {},
    onMoveAction: () => {},
    onRemoveAction: () => {},
  });

  expect(html).toContain('aria-label="Action 1: Set a field"');
  expect(html).toContain('aria-label="Action 2: Create a linked record"');
  expect(html).toContain('aria-label="Action 3: Notify people"');
  expect(html).toContain('aria-label="Action 4: Post in a channel"');
  expect(html).toContain('aria-label="Action 5: Add a Board card"');
  expect(html).toContain('aria-label="Move action 1 up"');
  expect(html).toContain('aria-label="Move action 1 down"');
  expect(html).toContain('aria-label="Remove action 1"');

  // Target field picker for set_field must exclude calculated fields.
  const firstActionEnd = html.indexOf(
    'aria-label="Action 2: Create a linked record"',
  );
  const firstActionHtml = html.slice(0, firstActionEnd);
  expect(firstActionHtml).not.toContain(`value="${takeHomeId}"`);
  expect(firstActionHtml).toContain("Insert a numeric field");

  // Create record, notify, post, board card pickers & inline action error.
  expect(html).toContain("Disbursement");
  expect(html).toContain("Mara");
  expect(html).toContain("Payroll");
  expect(html).toContain("the person in Approver");
  expect(html).toContain("#payroll");
  expect(html).toContain("To do");
  expect(html).toContain("Template token is invalid");
});

test("AC-12 RuleTryPanelBody renders idle, loading, 404 Not available yet, error, and result states", () => {
  const idleHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: null,
    error: null,
    onTry: () => {},
  });
  expect(idleHtml).toContain("Try on one record");
  expect(idleHtml).toContain("Try on this record");
  expect(idleHtml).toContain("Approved");

  // A record whose title field is empty is told apart by its id, not shown as "—".
  const blankTitleHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [
      {
        ...sampleRecord,
        id: "abcdef12-0000-4000-8000-000000000000",
        data: {},
        displayValues: {},
      },
    ],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: "",
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: null,
    error: null,
    onTry: () => {},
  });
  expect(blankTitleHtml).toContain("Record abcdef12");

  const loadingHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: true,
    result: null,
    error: null,
    onTry: () => {},
  });
  expect(loadingHtml).toContain("Trying…");

  const unavailableHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: null,
    error: new ApiError(404, "Not Found"),
    onTry: () => {},
  });
  expect(unavailableHtml).toContain("Not available yet");

  const errorHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: null,
    error: new ApiError(422, "Choose a target field"),
    onTry: () => {},
  });
  expect(errorHtml).toContain('role="alert"');
  expect(errorHtml).toContain("Choose a target field");

  const resultHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: {
      when: "not_evaluated",
      conditionsMet: true,
      conditions: [{ index: 0, met: true, leftValue: "Approved" }],
      actions: [
        {
          index: 0,
          kind: "set_field",
          fieldId: salaryId,
          from: "1200",
          to: "180",
        },
        {
          index: 1,
          kind: "create_record",
          moduleId: disbModuleId,
          linkFieldId: disbLinkId,
          values: { [disbAmountId]: "1000" },
        },
        {
          index: 2,
          kind: "notify",
          recipientCount: 1,
          recipients: [{ id: userId, name: "Mara" }],
          message: "Paylist approved",
        },
        {
          index: 3,
          kind: "post",
          channelName: "payroll",
          message: "Automation: Paylist — Paylist approved",
        },
        {
          index: 4,
          kind: "board_card",
          stageName: "To do",
          title: "Release payroll",
          description: null,
        },
      ],
      refusals: [
        {
          index: 3,
          code: "outside_department",
          message: "Channel is outside the department",
        },
      ],
      guardsNote: "Guards run when the rule runs.",
    },
    error: null,
    onTry: () => {},
  });
  const resultText = markupText(resultHtml);
  expect(resultText).toContain("Would set Salary 1200 → 180");
  expect(resultText).toContain(
    "Would create a Disbursement record linked via Paylist",
  );
  expect(resultText).toContain("Would notify 1 person (Mara)");
  expect(resultText).toContain("Would post in #payroll");
  expect(resultText).toContain(
    "Would add a Board card in To do: Release payroll",
  );
  expect(resultText).toContain(
    "Action 4 refused: Channel is outside the department",
  );
  expect(resultText).toContain("Guards run when the rule runs.");
});

test("D12 RuleEditorBody renders create mode starts-off switch, presets, When incl. calculated fields, edit mode Needs repair, post note, and 412 reload", () => {
  const createHtml = staticMarkup(RuleEditorBody, {
    mode: "create",
    moduleId,
    moduleName: "Paylist",
    titleText: "New rule for everyone on Paylist",
    descriptionText: "Rules run in the background when Paylist records change.",
    draft: {
      name: "",
      whenKind: "threshold-crossed",
      whenFieldId: takeHomeId,
      whenCondition: {
        id: "when-0",
        leftFieldId: takeHomeId,
        operator: "<",
        rightMode: "expression",
        rightLiteral: "{Salary} * 0.1",
        rightFieldId: "",
      },
      whenOffsetDays: 0,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [
        {
          kind: "post",
          conversationId: channelId,
          message: "Low take-home {Take-home pay}",
        },
      ],
    },
    onDraftChange: () => {},
    enabled: false,
    onEnabledChange: () => {},
    allFields,
    linkedOperands: [],
    targets,
    targetsLoading: false,
    targetsError: false,
    ownTemplateChips: [
      { id: takeHomeId, label: "Take-home pay", snippet: "{Take-home pay}" },
    ],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    nameError: null,
    whenFieldError: null,
    whenConditionError: null,
    conditionsError: null,
    actionErrors: {},
    formError: null,
    repairMessage: null,
    staleConflict: false,
    reloading: false,
    onReloadRule: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    showExamples: true,
    onApplyExample: () => {},
    tryPanel: "Try placeholder",
    titleAsPlainHeading: true,
  });

  expect(createHtml).toContain("New rule for everyone on Paylist");
  expect(createHtml).toContain("Start from an example:");
  expect(createHtml).toContain("Notify a person when a record is created");
  expect(createHtml).toContain("Off until you turn it on");
  expect(createHtml).toContain("disabled");
  expect(createHtml).toContain(`value="${takeHomeId}"`);
  expect(createHtml).toContain("Posts in #payroll as you");
  expect(createHtml).toContain("Add workflow");

  const editHtml = staticMarkup(RuleEditorBody, {
    mode: "edit",
    moduleId,
    moduleName: "Paylist",
    titleText: "Edit Notify payroll for everyone on Paylist",
    descriptionText: "Rules run in the background when Paylist records change.",
    draft: {
      name: "Notify payroll",
      whenKind: "record-created",
      whenFieldId: "",
      whenCondition: null,
      whenOffsetDays: 0,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [
        {
          kind: "notify",
          userIds: [userId],
          groupIds: [],
          userFieldIds: [],
          message: "Created",
        },
      ],
    },
    onDraftChange: () => {},
    enabled: false,
    onEnabledChange: () => {},
    allFields,
    linkedOperands: [],
    targets,
    targetsLoading: false,
    targetsError: false,
    ownTemplateChips: [],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    nameError: "Name already exists",
    whenFieldError: null,
    whenConditionError: null,
    conditionsError: null,
    actionErrors: {},
    formError: null,
    repairMessage:
      "Salary was closed. Fix the broken reference and save to re-enable.",
    onFocusBrokenPart: () => {},
    staleConflict: true,
    reloading: false,
    onReloadRule: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    showExamples: false,
    tryPanel: "Try placeholder",
    titleAsPlainHeading: true,
  });

  expect(editHtml).toContain("Edit Notify payroll for everyone on Paylist");
  expect(editHtml).toContain("Needs repair");
  expect(editHtml).toContain("Salary was closed.");
  expect(editHtml).toContain("Go to broken part");
  expect(editHtml).toContain("Name already exists");
  expect(editHtml).toContain(
    "Someone changed this workflow. Reload it to see their version.",
  );
  expect(editHtml).toContain("Reload workflow");
  expect(editHtml).toContain("Save changes");
  expect(editHtml).not.toContain("Start from an example:");
});

test("RuleEditorBody shows the form error code only when a reference is present, in full and simple modes", () => {
  const requestId = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";
  const baseProps = {
    mode: "edit" as const,
    moduleId,
    moduleName: "Paylist",
    titleText: "Edit Notify payroll for everyone on Paylist",
    descriptionText: "Rules run in the background when Paylist records change.",
    draft: {
      name: "Notify payroll",
      whenKind: "record-created" as const,
      whenFieldId: "",
      whenCondition: null,
      whenOffsetDays: 0,
      schedule: null,
      match: "all" as const,
      conditions: [],
      actions: [
        {
          kind: "notify" as const,
          userIds: [userId],
          groupIds: [],
          userFieldIds: [],
          message: "Created",
        },
      ],
    },
    onDraftChange: () => {},
    enabled: false,
    onEnabledChange: () => {},
    allFields,
    linkedOperands: [],
    targets,
    targetsLoading: false,
    targetsError: false,
    ownTemplateChips: [],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true as const, invalidTokens: [] }),
    nameError: null,
    whenFieldError: null,
    whenConditionError: null,
    conditionsError: null,
    actionErrors: {},
    formError: "Changes could not be saved. Try again.",
    repairMessage: null,
    staleConflict: false,
    reloading: false,
    onReloadRule: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    tryPanel: "Try placeholder",
    titleAsPlainHeading: true,
  };
  const simple = {
    started: true,
    onStart: () => {},
    sampleRows: [],
    sampleLive: false,
  };

  for (const [label, extra] of [
    ["full", {}],
    ["simple", { simple }],
  ] as const) {
    const withRef = staticMarkup(RuleEditorBody, {
      ...baseProps,
      ...extra,
      formErrorReference: requestId,
    });
    expect(withRef, label).toContain("Changes could not be saved. Try again.");
    expect(withRef, label).toContain('aria-label="Copy error code 2e1a0b2c"');

    const withoutRef = staticMarkup(RuleEditorBody, {
      ...baseProps,
      ...extra,
      formErrorReference: undefined,
    });
    expect(withoutRef, label).toContain(
      "Changes could not be saved. Try again.",
    );
    expect(withoutRef, label).not.toContain("Copy error code");
  }
});

test("ConditionRows with allowWho renders Who made the change, operators, target selects, and RuleTryPanelBody shows Tried as you", () => {
  const whoHtml = staticMarkup(ConditionRows, {
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "w1",
        kind: "who",
        whoOperator: "is_field",
        groupId: "",
        fieldId: ownerId,
      },
      {
        id: "w2",
        kind: "who",
        whoOperator: "in_group",
        groupId,
        fieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    allFields,
    groups: targets.groups,
    allowWho: true,
    minConditions: 0,
  });

  expect(whoHtml).toContain("Who made the change");
  expect(whoHtml).toContain("is in group");
  expect(whoHtml).toContain("is not in group");
  expect(whoHtml).toContain("is the person in");
  expect(whoHtml).toContain("is not the person in");
  expect(whoHtml).toContain(">Person field</label>");
  expect(whoHtml).toContain(">Group</label>");
  expect(whoHtml).toContain("Approver");
  expect(whoHtml).toContain("Payroll");

  const guardNoWhoHtml = staticMarkup(ConditionRows, {
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: salaryId,
        operator: ">",
        rightMode: "literal",
        rightLiteral: "100",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    allFields,
    groups: targets.groups,
    allowWho: false,
  });
  expect(guardNoWhoHtml).not.toContain("Who made the change");

  const tryWhoHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: {
      when: "not_evaluated",
      conditionsMet: true,
      conditions: [{ index: 0, met: true, leftValue: "Mara" }],
      actions: [],
      refusals: [],
      whoAs: "Mara",
      guardsNote: "Guards run when the rule runs.",
    },
    whoConditionIndices: new Set([0]),
    error: null,
    onTry: () => {},
  });
  expect(tryWhoHtml).toContain("Condition 1: met (Mara)");
  expect(tryWhoHtml).toContain("Tried as you");
});

test("AC-T11 AC-T14 RuleWhenTime, recordless actions/templates, time-based exclusion, and Try panel date/schedule results render as specified", () => {
  const expiryId = "00000000-0000-4000-8000-000000000f10";
  const daysPastId = "00000000-0000-4000-8000-000000000f11";
  const expiryField: OpenViewDataSourceField = {
    id: expiryId,
    moduleId,
    name: "Expiry",
    type: "date",
    required: false,
    position: 5,
    config: {},
  };
  const daysPastField: OpenViewDataSourceField = {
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
  };
  const timeFields = [...allFields, expiryField, daysPastField];

  const dateWhenHtml = staticMarkup(RuleWhenTime, {
    draft: {
      name: "Near expiry",
      whenKind: "date-reached",
      whenFieldId: expiryId,
      whenCondition: null,
      whenOffsetDays: -30,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [],
    },
    onDraftChange: () => {},
    allFields: timeFields,
    timeZone: "Asia/Manila",
  });
  expect(dateWhenHtml).toContain(">Date field</label>");
  expect(dateWhenHtml).toContain("Expiry");
  expect(dateWhenHtml).not.toContain("Days past due");
  expect(dateWhenHtml).toContain('value="30"');
  expect(dateWhenHtml).toContain("days before");
  expect(dateWhenHtml).toContain(
    "Runs once per record, at the first daily check on or after that day.",
  );

  const scheduleWhenHtml = staticMarkup(RuleWhenTime, {
    draft: {
      name: "Release payroll",
      whenKind: "schedule",
      whenFieldId: "",
      whenCondition: null,
      whenOffsetDays: 0,
      schedule: {
        cadence: "monthly",
        time: "08:00",
        weekday: 1,
        monthDays: [15, "last"],
      },
      match: "all",
      conditions: [],
      actions: [],
    },
    onDraftChange: () => {},
    allFields: timeFields,
    timeZone: "Asia/Manila",
  });
  expect(scheduleWhenHtml).toContain("Every day");
  expect(scheduleWhenHtml).toContain("Every week");
  expect(scheduleWhenHtml).toContain("Every month");
  expect(scheduleWhenHtml).toContain("Last day");
  expect(scheduleWhenHtml).toContain("Times are in Asia/Manila.");

  const recordlessActionHtml = staticMarkup(RuleActionEditors, {
    moduleName: "Paylist",
    recordless: true,
    actions: [
      {
        kind: "set_field",
        fieldId: salaryId,
        valueMode: "literal",
        literal: "100",
        copyFieldId: "",
        expression: "",
      },
      {
        kind: "create_record",
        moduleId: disbModuleId,
        linkFieldId: "",
        values: [
          {
            fieldId: disbAmountId,
            valueMode: "literal",
            literal: "100",
            copyFieldId: "",
            expression: "",
          },
        ],
      },
      {
        kind: "notify",
        userIds: [userId],
        groupIds: [],
        userFieldIds: [],
        message: "Payroll run",
      },
    ],
    allFields: timeFields,
    targets,
    ownTemplateChips: [{ id: statusId, label: "Status", snippet: "{Status}" }],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    onChangeAction: () => {},
    onMoveAction: () => {},
    onRemoveAction: () => {},
  });
  expect(recordlessActionHtml).toContain("Not available on a schedule");
  expect(recordlessActionHtml).not.toContain("Link back to Paylist");
  expect(recordlessActionHtml).not.toContain("Value source");
  expect(recordlessActionHtml).not.toContain("the person in Approver");
  expect(recordlessActionHtml).not.toContain('aria-label="Insert a field"');

  const fieldChangedHtml = staticMarkup(RuleEditorBody, {
    mode: "create",
    moduleId,
    moduleName: "Paylist",
    titleText: "New rule for everyone on Paylist",
    descriptionText: "Rules run in the background when Paylist records change.",
    draft: {
      name: "",
      whenKind: "field-changed",
      whenFieldId: "",
      whenCondition: null,
      whenOffsetDays: 0,
      schedule: null,
      match: "all",
      conditions: [],
      actions: [
        {
          kind: "post",
          conversationId: channelId,
          message: "Changed",
        },
      ],
    },
    onDraftChange: () => {},
    enabled: false,
    onEnabledChange: () => {},
    allFields: timeFields,
    linkedOperands: [],
    targets,
    targetsLoading: false,
    targetsError: false,
    ownTemplateChips: [],
    linkedTemplateChips: [],
    validateTemplate: () => ({ ok: true, invalidTokens: [] }),
    nameError: null,
    whenFieldError: null,
    whenConditionError: null,
    conditionsError: null,
    actionErrors: {},
    formError: null,
    repairMessage: null,
    staleConflict: false,
    reloading: false,
    onReloadRule: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    tryPanel: "Try placeholder",
    titleAsPlainHeading: true,
  });
  expect(fieldChangedHtml).toContain("A date is reached");
  expect(fieldChangedHtml).toContain("On a schedule");
  expect(fieldChangedHtml).not.toContain(`value="${daysPastId}"`);

  const tryDateHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    whenKind: "date-reached",
    records: [sampleRecord],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: recordId,
    onSelectRecord: () => {},
    allFields: timeFields,
    targets,
    primaryFieldId: statusId,
    running: false,
    result: {
      when: "not_evaluated",
      conditionsMet: true,
      conditions: [],
      actions: [],
      refusals: [],
      date: {
        fieldId: expiryId,
        value: "2026-03-31",
        target: "2026-03-01",
        status: "due",
      },
      nextRuns: null,
      guardsNote: "Guards run when the rule runs.",
    },
    error: null,
    onTry: () => {},
  });
  expect(markupText(tryDateHtml)).toContain(
    "Expiry 2026-03-31 → runs on 2026-03-01",
  );
  expect(tryDateHtml).toContain("Due: runs at the next daily check");

  const tryScheduleHtml = staticMarkup(RuleTryPanelBody, {
    moduleName: "Paylist",
    whenKind: "schedule",
    records: [],
    recordsLoading: false,
    recordsError: false,
    searchText: "",
    onSearchChange: () => {},
    selectedRecordId: "",
    onSelectRecord: () => {},
    allFields: timeFields,
    targets: { ...targets, timeZone: "Asia/Manila" },
    primaryFieldId: statusId,
    running: false,
    result: {
      when: "not_evaluated",
      conditionsMet: true,
      conditions: [],
      actions: [
        {
          index: 0,
          kind: "post",
          channelName: "payroll",
          message: "Release payroll",
        },
      ],
      refusals: [],
      date: null,
      nextRuns: [
        "2027-02-15T00:00:00Z",
        "2027-02-28T00:00:00Z",
        "2027-03-15T00:00:00Z",
      ],
      guardsNote: "Guards run when the rule runs.",
    },
    error: null,
    onTry: () => {},
  });
  expect(tryScheduleHtml).toContain("Try this schedule");
  expect(tryScheduleHtml).not.toContain("Record to try");
  expect(tryScheduleHtml).toContain("Next runs (Asia/Manila)");
  expect(tryScheduleHtml).toContain("Feb 15, 2027");
  expect(tryScheduleHtml).toContain("8:00 AM");
});

import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import type { ModuleGuard } from "../../../src/components/systems/openview/adapters/guards-api";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  GuardDeleteContent,
  GuardEditorBody,
} from "../../../src/components/systems/openview/components/guard-editor";
import { ModuleAutomations } from "../../../src/components/systems/openview/components/module-automations";
import {
  LiveRecordInspector,
  RecordGuardWarnings,
} from "../../../src/components/systems/openview/components/record-sheet";
import { staticMarkup, markupText } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const deptId = "00000000-0000-4000-8000-000000000d01";
const budgetId = "00000000-0000-4000-8000-000000000f01";
const remainingId = "00000000-0000-4000-8000-000000000f02";
const brokenCalcId = "00000000-0000-4000-8000-000000000f03";
const statusId = "00000000-0000-4000-8000-000000000f04";
const reasonId = "00000000-0000-4000-8000-000000000f05";
const guard1Id = "00000000-0000-4000-8000-000000000b01";
const guard2Id = "00000000-0000-4000-8000-000000000b02";
const recordId = "00000000-0000-4000-8000-000000000c01";

const budgetField: OpenViewDataSourceField = {
  id: budgetId,
  moduleId,
  name: "Budget",
  type: "number",
  required: false,
  position: 0,
  config: {},
};

const remainingField: OpenViewDataSourceField = {
  id: remainingId,
  moduleId,
  name: "Remaining",
  type: "calculated",
  required: false,
  position: 1,
  config: {
    expression: `{f:${budgetId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: null,
  },
};

const brokenCalcField: OpenViewDataSourceField = {
  id: brokenCalcId,
  moduleId,
  name: "Broken calc",
  type: "calculated",
  required: false,
  position: 2,
  config: {
    expression: `{f:${budgetId}}`,
    kind: "formula",
    result_type: "decimal",
    repair: { reason: "field_closed", field_id: budgetId },
  },
};

const statusField: OpenViewDataSourceField = {
  id: statusId,
  moduleId,
  name: "Status",
  type: "select",
  required: false,
  position: 3,
  config: {
    options: [
      { id: "open", label: "Open" },
      { id: "failed", label: "Failed" },
    ],
  },
};

const reasonField: OpenViewDataSourceField = {
  id: reasonId,
  moduleId,
  name: "Corrective action",
  type: "text",
  required: false,
  position: 4,
  config: {},
};

const allFields = [
  budgetField,
  remainingField,
  brokenCalcField,
  statusField,
  reasonField,
];

const refuseGuard: ModuleGuard = {
  id: guard1Id,
  moduleId,
  name: "Non-negative budget",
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
};

const repairWarnGuard: ModuleGuard = {
  id: guard2Id,
  moduleId,
  name: "Action check",
  kind: "required_when",
  severity: "warn",
  match: "all",
  conditions: [
    { left: `{f:${statusId}}`, operator: "=", right: { literal: "failed" } },
  ],
  requiredFieldId: reasonId,
  statusFieldId: null,
  moves: [],
  message: "Add a corrective action",
  enabled: false,
  position: 3,
  addedByDepartmentId: deptId,
  repair: { reason: "field_closed", fieldId: reasonId },
  createdAt: "2026-12-06T08:00:00Z",
  updatedAt: "2026-12-06T08:00:00Z",
  deletedAt: null,
  isDeleted: false,
  performedBy: null,
};

function baseAutomationsProps(
  overrides: Record<string, unknown> = {},
): Parameters<typeof ModuleAutomations>[0] {
  return {
    moduleName: "Receivable",
    calculatedFields: [remainingField],
    allFields,
    loading: false,
    error: null,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    showGuards: true,
    guards: [repairWarnGuard, refuseGuard],
    guardsLoading: false,
    guardsError: null,
    guardsEditionRequired: false,
    onRetryGuards: () => {},
    onAddGuard: () => {},
    onEditGuard: () => {},
    onDeleteGuard: () => {},
    ...overrides,
  };
}

test("AC-U12-1 AC-L3 ModuleAutomations Guards section renders sorted rows, sentence, Shows message, severity & Needs repair badges, and Edit/Delete labels", () => {
  const html = staticMarkup(ModuleAutomations, baseAutomationsProps());

  expect(html).toContain(">Checks</h2>");
  expect(html).toContain("Stops or warns when a save looks wrong");
  expect(html).toContain('aria-label="Add check"');

  // Position 0 ("Non-negative budget") renders before position 3 ("Action check").
  const firstIdx = html.indexOf("Non-negative budget");
  const secondIdx = html.indexOf("Action check");
  expect(firstIdx).toBeGreaterThan(-1);
  expect(secondIdx).toBeGreaterThan(firstIdx);

  expect(html).toContain("When Remaining is less than 0");
  expect(html).not.toContain("Refuse the save when Remaining is less than 0");
  expect(html).toContain("Shows: &quot;Budget exceeded&quot;");
  expect(html).toContain(
    "Warn if Corrective action is missing when Status equals Failed",
  );
  expect(html).toContain("Shows: &quot;Add a corrective action&quot;");
  expect(html).toContain(">Refuse<");
  expect(html).toContain(">Warn<");
  expect(html).toContain(">Needs repair<");
  expect(html).toContain('aria-label="Edit Non-negative budget"');
  expect(html).toContain('aria-label="Delete Non-negative budget"');
  expect(html).toContain('aria-label="Edit Action check"');
  expect(html).toContain('aria-label="Delete Action check"');
});

test("AC-U12-1 ModuleAutomations Guards section renders empty, delayed loading, error, and Desk states", () => {
  const emptyHtml = staticMarkup(
    ModuleAutomations,
    baseAutomationsProps({ guards: [] }),
  );
  expect(emptyHtml).toContain("No checks yet");
  expect(emptyHtml).toContain('aria-label="Add check"');

  const loadingHtml = staticMarkup(
    ModuleAutomations,
    baseAutomationsProps({ guards: [], guardsLoading: true }),
  );
  expect(loadingHtml).toContain('aria-busy="true"');
  expect(loadingHtml).toContain('data-slot="loading-region"');
  expect(loadingHtml).toContain("invisible");
  expect(loadingHtml).not.toContain("No checks yet");

  const errorHtml = staticMarkup(
    ModuleAutomations,
    baseAutomationsProps({
      guards: [],
      guardsError: new ApiError(
        500,
        "Failed",
        undefined,
        undefined,
        undefined,
        "req-guard-123",
      ),
    }),
  );
  expect(errorHtml).toContain('role="alert"');
  expect(errorHtml).toContain("Checks could not load.");
  expect(errorHtml).toContain("Try again");
  expect(errorHtml).toContain("Copy error code uard-123");

  const deskHtml = staticMarkup(
    ModuleAutomations,
    baseAutomationsProps({
      guards: [],
      guardsEditionRequired: true,
    }),
  );
  expect(deskHtml).toContain(">Checks</h2>");
  expect(deskHtml).toContain("Available in Office");
  expect(deskHtml).not.toContain('aria-label="Add check"');
  expect(deskHtml).not.toContain("No checks yet");
  expect(deskHtml).not.toContain("Try again");
});

test("AC-U12-2 GuardEditorBody renders all fields, excludes repaired calculated fields, marks refusals, and GuardDeleteContent renders confirmation", () => {
  const html = staticMarkup(GuardEditorBody, {
    mode: "edit",
    moduleName: "Receivable",
    titleText: "Edit Non-negative budget for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "Non-negative budget",
    onNameChange: () => {},
    nameError: "A guard named Non-negative budget already exists",
    message: "Budget exceeded",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse",
    onSeverityChange: () => {},
    kind: "required_when",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: "required_field_id must be a writable module field",
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: remainingId,
        operator: "<",
        rightMode: "literal",
        rightLiteral: "0",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    enabled: false,
    onEnabledChange: () => {},
    inRepair: true,
    allFields,
    formError: null,
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(html).toContain(">Name</label>");
  expect(html).toContain(">What happens</legend>");
  expect(html).toContain(">Rule</legend>");
  expect(html).not.toContain(">Severity</legend>");
  expect(html).not.toContain(">Kind</legend>");
  expect(html).not.toContain('aria-label="What happens"');
  expect(html).not.toContain('aria-label="Rule"');
  expect(html).toContain(">Message</label>");
  expect(html).toContain("Refuse the save");
  expect(html).toContain("Warn only");
  expect(html).toContain("Check a condition");
  expect(html).toContain("Require a field");
  expect(html).toContain(">Required field</label>");
  expect(html).toContain(">Match</label>");
  expect(html).toContain('aria-label="Condition 1"');
  expect(html).toContain(">Enabled</label>");
  expect(html).toContain("Needs repair");
  expect(html).toContain("A guard named Non-negative budget already exists");
  expect(html).toContain("required_field_id must be a writable module field");
  // Field order: Name -> What happens -> Rule -> Conditions -> Message + preview -> Enabled
  const nameIdx = html.indexOf(">Name</label>");
  const whatHappensIdx = html.indexOf(">What happens</legend>");
  const ruleIdx = html.indexOf(">Rule</legend>");
  const conditionsIdx = html.indexOf(">Conditions</legend>");
  const messageIdx = html.indexOf(">Message</label>");
  const previewIdx = html.indexOf("What people will see");
  const enabledIdx = html.indexOf(">Enabled</label>");
  expect(nameIdx).toBeGreaterThan(-1);
  expect(whatHappensIdx).toBeGreaterThan(nameIdx);
  expect(ruleIdx).toBeGreaterThan(whatHappensIdx);
  expect(conditionsIdx).toBeGreaterThan(ruleIdx);
  expect(messageIdx).toBeGreaterThan(conditionsIdx);
  expect(previewIdx).toBeGreaterThan(messageIdx);
  expect(enabledIdx).toBeGreaterThan(previewIdx);
  // Live sentence under title follows the draft state and highlights missing parts.
  const plainText = markupText(html);
  expect(plainText).toContain("Require a field when Remaining is less than 0");
  expect(html).toContain("decoration-dashed");
  // "What people will see" preview box renders the refusal treatment with typed message.
  expect(html).toContain("What people will see");
  expect(html).toContain("var(--danger-rule)");
  expect(html).toContain("Budget exceeded");
  // Repaired calculated field must not be offered as a condition operand or required target.
  expect(html).not.toContain(`value="${brokenCalcId}"`);

  // Warn severity + blank message shows the warning treatment and placeholder on 390px panel.
  const warnBlankHtml = staticMarkup(GuardEditorBody, {
    mode: "create",
    moduleName: "Receivable",
    titleText: "New check for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "",
    onNameChange: () => {},
    nameError: null,
    message: "   ",
    onMessageChange: () => {},
    messageError: null,
    severity: "warn",
    onSeverityChange: () => {},
    kind: "condition",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: budgetId,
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
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields,
    formError: null,
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });
  expect(markupText(warnBlankHtml)).toContain(
    "Warn when Budget is greater than 100",
  );
  expect(warnBlankHtml).toContain("bg-warn-tint");
  expect(warnBlankHtml).toContain("Warning:");
  expect(warnBlankHtml).toContain("Your message appears here");
  expect(warnBlankHtml).not.toContain('role="alert"');
  expect(warnBlankHtml).not.toContain('role="status"');

  const deleteHtml = staticMarkup(GuardDeleteContent, {
    guardName: "Non-negative budget",
    moduleName: "Receivable",
    error: null,
    deleting: false,
    onCancel: () => {},
    onConfirm: () => {},
    titleAsPlainHeading: true,
  });
  expect(deleteHtml).toContain("Delete check?");
  expect(deleteHtml).toContain(
    "Non-negative budget stops checking Receivable records for everyone.",
  );
  expect(deleteHtml).toContain("Cancel");
});

test("AC-U12-2 GuardEditorBody simple stale conflict says check, not guard", () => {
  const html = staticMarkup(GuardEditorBody, {
    mode: "edit",
    moduleName: "Receivable",
    titleText: "Edit Non-negative budget for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "Non-negative budget",
    onNameChange: () => {},
    nameError: null,
    message: "Budget exceeded",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse",
    onSeverityChange: () => {},
    kind: "condition",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: budgetId,
        operator: "<",
        rightMode: "literal",
        rightLiteral: "100",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields,
    formError: null,
    staleConflict: true,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    simple: {
      started: true,
      onStart: () => {},
      sampleRows: [],
      sampleLive: false,
      detailed: false,
      onDetailedChange: () => {},
    },
  });

  expect(html).toContain("bg-warn-tint text-foreground");
  expect(html).toContain(
    "Someone changed this check. Reload it to see their version.",
  );
  expect(html).toContain("Reload check");
  expect(html).not.toContain("Someone changed this guard");
  expect(html).not.toContain("Reload guard");
});

test("GuardEditorBody shows the form error code only when a reference is present, in full and simple modes", () => {
  const requestId = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";
  const baseProps = {
    mode: "edit" as const,
    moduleName: "Receivable",
    titleText: "Edit Non-negative budget for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "Non-negative budget",
    onNameChange: () => {},
    nameError: null,
    message: "Budget exceeded",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse" as const,
    onSeverityChange: () => {},
    kind: "condition" as const,
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all" as const,
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: budgetId,
        operator: "<" as const,
        rightMode: "literal" as const,
        rightLiteral: "100",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields,
    formError: "Changes could not be saved. Try again.",
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  };
  const simple = {
    started: true,
    onStart: () => {},
    sampleRows: [],
    sampleLive: false,
    detailed: false,
    onDetailedChange: () => {},
  };

  for (const [label, extra] of [
    ["full", {}],
    ["simple", { simple }],
  ] as const) {
    const withRef = staticMarkup(GuardEditorBody, {
      ...baseProps,
      ...extra,
      formErrorReference: requestId,
    });
    expect(withRef, label).toContain("Changes could not be saved. Try again.");
    expect(withRef, label).toContain('aria-label="Copy error code 2e1a0b2c"');

    const withoutRef = staticMarkup(GuardEditorBody, {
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

test("AC-U12-4 RecordGuardWarnings and LiveRecordInspector show status warnings to readers", () => {
  const warningsHtml = staticMarkup(RecordGuardWarnings, {
    warnings: [
      { guardId: guard1Id, recordId, message: "Budget exceeded" },
      { guardId: guard2Id, recordId, message: "Missing review note" },
    ],
  });
  expect(warningsHtml).toContain('role="status"');
  expect(warningsHtml).toContain("Warning: Budget exceeded");
  expect(warningsHtml).toContain("Warning: Missing review note");

  const emptyWarnings = staticMarkup(RecordGuardWarnings, { warnings: [] });
  expect(emptyWarnings).toBe("");

  const record: OpenViewRecord = {
    id: recordId,
    moduleId,
    data: { [budgetId]: 100 },
    calculated: { [remainingId]: "-50" },
    displayValues: {},
    guardWarnings: [
      { guardId: guard1Id, recordId, message: "Budget exceeded" },
    ],
    createdAt: "2026-12-06T08:00:00Z",
    updatedAt: "2026-12-06T08:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
  };

  // Reader (no controls) still sees guard warnings in the details sheet.
  const inspectorHtml = staticMarkup(LiveRecordInspector, {
    region: undefined,
    actionsSlot: null,
    menuItems: null,
    record,
    recordLoading: false,
    recordError: "",
    recordErrorReference: undefined,
    inspectionLoading: false,
    inspectionError: "",
    fields: [budgetField, remainingField],
    onRetryRecord: () => {},
  });
  expect(inspectorHtml).toContain('role="status"');
  expect(inspectorHtml).toContain("Warning: Budget exceeded");
});

test("AC-N3 GuardEditorBody renders Start from an example chips when create mode is empty and hides them otherwise", () => {
  const emptyCreateHtml = staticMarkup(GuardEditorBody, {
    mode: "create",
    moduleName: "Receivable",
    titleText: "New check for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "",
    onNameChange: () => {},
    nameError: null,
    message: "",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse",
    onSeverityChange: () => {},
    kind: "condition",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: budgetId,
        operator: "<",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields,
    formError: null,
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    showExamples: true,
    onApplyExample: () => {},
  });

  expect(emptyCreateHtml).toContain("Start from an example:");
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: Limit a number"',
  );
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: Require a field when…"',
  );
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: Warn when a value is low"',
  );
  expect(emptyCreateHtml).toContain("min-h-11");

  const dirtyHtml = staticMarkup(GuardEditorBody, {
    mode: "create",
    moduleName: "Receivable",
    titleText: "New check for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "My guard",
    onNameChange: () => {},
    nameError: null,
    message: "",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse",
    onSeverityChange: () => {},
    kind: "condition",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all",
    onMatchChange: () => {},
    conditions: [
      {
        id: "c1",
        leftFieldId: budgetId,
        operator: "<",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      },
    ],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields,
    formError: null,
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    showExamples: false,
    onApplyExample: () => {},
  });
  expect(dirtyHtml).not.toContain("Start from an example:");
});

test("status_path guard row and editor hide Shows/severity/message, show repair notice, and disable Rule radio in edit mode", () => {
  const approverId = "00000000-0000-4000-8000-000000000f06";
  const requestedById = "00000000-0000-4000-8000-000000000f07";
  const approverField: OpenViewDataSourceField = {
    id: approverId,
    moduleId,
    name: "Approver",
    type: "user",
    required: false,
    position: 5,
    config: {},
  };
  const requestedByField: OpenViewDataSourceField = {
    id: requestedById,
    moduleId,
    name: "Requested by",
    type: "user",
    required: false,
    position: 6,
    config: {},
  };
  const fieldsWithUsers = [...allFields, approverField, requestedByField];
  const statusPathGuard: ModuleGuard = {
    id: guard1Id,
    moduleId,
    name: "Approval path",
    kind: "status_path",
    severity: "refuse",
    match: "all",
    conditions: [],
    requiredFieldId: null,
    statusFieldId: statusId,
    moves: [
      {
        from: null,
        to: "open",
        who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
      },
      {
        from: "open",
        to: "failed",
        who: {
          groupIds: [],
          userFieldIds: [approverId],
          exceptUserFieldIds: [requestedById],
        },
      },
    ],
    message: "Approval path",
    enabled: false,
    position: 0,
    addedByDepartmentId: deptId,
    repair: { reason: "field_closed", fieldId: approverId },
    createdAt: "2026-12-07T08:00:00Z",
    updatedAt: "2026-12-07T08:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
  };

  const listHtml = staticMarkup(
    ModuleAutomations,
    baseAutomationsProps({
      allFields: fieldsWithUsers,
      guards: [statusPathGuard],
    }),
  );
  expect(listHtml).toContain("Approval path");
  expect(listHtml).toContain(
    "Status: (empty) → Open by anyone; Open → Failed only by the person in Approver, never the person in Requested by",
  );
  expect(listHtml).toContain("Needs repair");
  expect(listHtml).toContain("Status changes are refused until this is fixed.");
  expect(listHtml).not.toContain('Shows: "Approval path"');

  const editHtml = staticMarkup(GuardEditorBody, {
    mode: "edit",
    moduleName: "Receivable",
    titleText: "Edit Approval path for everyone on Receivable",
    descriptionText: "Checks run whenever anyone saves a Receivable record.",
    name: "Approval path",
    onNameChange: () => {},
    nameError: null,
    message: "Approval path",
    onMessageChange: () => {},
    messageError: null,
    severity: "refuse",
    onSeverityChange: () => {},
    kind: "status_path",
    onKindChange: () => {},
    requiredFieldId: "",
    onRequiredFieldChange: () => {},
    requiredFieldError: null,
    match: "all",
    onMatchChange: () => {},
    conditions: [],
    onConditionChange: () => {},
    onAddCondition: () => {},
    onRemoveCondition: () => {},
    conditionsError: null,
    statusFieldId: statusId,
    onStatusFieldChange: () => {},
    moves: [
      {
        id: "m1",
        from: null,
        to: "open",
        whoMode: "only",
        who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
      },
      {
        id: "m2",
        from: "open",
        to: "failed",
        whoMode: "only",
        who: {
          groupIds: [],
          userFieldIds: [approverId],
          exceptUserFieldIds: [requestedById],
        },
      },
    ],
    groups: [{ id: "00000000-0000-4000-8000-000000000a01", name: "Leads" }],
    enabled: true,
    onEnabledChange: () => {},
    inRepair: false,
    allFields: fieldsWithUsers,
    formError: null,
    staleConflict: false,
    reloading: false,
    onReloadGuard: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(editHtml).toContain("Allow status moves");
  expect(editHtml).toContain(
    "Applies to everyone, including admins and department managers. Automations can make only moves open to anyone.",
  );
  expect(editHtml).toContain(">Status field</label>");
  expect(editHtml).toContain('aria-label="Move 1"');
  expect(editHtml).toContain('aria-label="Move 2"');
  expect(editHtml).toContain("Leads");
  expect(editHtml).toContain("the person in Approver");
  expect(editHtml).toContain("Never the person in Requested by");
  expect(editHtml).toContain("Add move");
  expect(editHtml).toContain('aria-label="Remove move 1"');
  expect(editHtml).not.toContain(">What happens</legend>");
  expect(editHtml).not.toContain(">Message</label>");
  expect(editHtml).not.toContain("What people will see");

  // Move 1 has From = (empty), so it must not render User field chips inside Allowed for move 1.
  const move1Start = editHtml.indexOf('aria-label="Move 1"');
  const move2Start = editHtml.indexOf('aria-label="Move 2"');
  const move1Html = editHtml.slice(move1Start, move2Start);
  expect(move1Html).toContain("Leads");
  expect(move1Html).not.toContain("the person in Approver");
  expect(move1Html).not.toContain("Never the person in Requested by");
});

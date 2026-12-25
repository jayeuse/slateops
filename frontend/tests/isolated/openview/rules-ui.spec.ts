import { expect, test } from "@playwright/test";
import { createElement } from "react";

import { ApiError } from "../../../src/lib/api";
import type {
  AutomationRun,
  AutomationTargets,
  ModuleAutomation,
} from "../../../src/components/systems/openview/adapters/rules-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import { DepartmentAutomationsBody } from "../../../src/components/systems/openview/components/department-automations";
import { InfiniteListEnd } from "../../../src/components/ui/infinite-list";
import { ModuleRulesSection } from "../../../src/components/systems/openview/components/module-rules-section";
import { RuleRunsPanelBody } from "../../../src/components/systems/openview/components/rule-runs-panel";
import { staticMarkup, markupText } from "../sandbox/static-markup";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const disbModuleId = "00000000-0000-4000-8000-000000000a02";
const statusId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const disbLinkId = "00000000-0000-4000-8000-000000000f06";
const rule1Id = "00000000-0000-4000-8000-000000000r01";
const rule2Id = "00000000-0000-4000-8000-000000000r02";
const record1Id = "00000000-0000-4000-8000-000000000c01";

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
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "decimal",
    required: false,
    position: 1,
    config: {},
  },
];

const targets: AutomationTargets = {
  modules: [
    {
      id: disbModuleId,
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
  channels: [],
  board: null,
  groups: [],
  people: [],
};

function makeRule(overrides: Partial<ModuleAutomation> = {}): ModuleAutomation {
  return {
    id: rule1Id,
    moduleId,
    moduleName: "Paylist",
    name: "Create disbursement",
    enabled: false,
    enabledBy: null,
    whenKind: "threshold-crossed",
    whenFieldId: statusId,
    whenCondition: {
      left: `{f:${statusId}}`,
      operator: "=",
      right: { literal: "opt-approved" },
    },
    whenOffsetDays: null,
    schedule: null,
    match: "all",
    conditions: [],
    actions: [
      {
        kind: "create_record",
        moduleId: disbModuleId,
        linkFieldId: disbLinkId,
        values: [],
      },
    ],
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

const region = { timezone: "UTC", locale: "en-US" } as const;

test("AC-20 ModuleRulesSection renders sorted rules, sentences, state badges, switch labels, inline toggle refusal, and actions", () => {
  const firstRule = makeRule({
    id: rule1Id,
    name: "Create disbursement",
    enabled: true,
    position: 0,
    lastRun: {
      state: "stopped_loop",
      createdAt: "2026-12-06T10:15:00Z",
    },
  });
  const secondRule = makeRule({
    id: rule2Id,
    name: "Clear salary",
    enabled: false,
    position: 1,
    whenKind: "record-created",
    whenFieldId: null,
    whenCondition: null,
    actions: [
      {
        kind: "set_field",
        fieldId: salaryId,
        value: { literal: 0 },
      },
    ],
    repair: { reason: "field_closed", fieldId: salaryId },
  });

  const html = staticMarkup(ModuleRulesSection, {
    moduleName: "Paylist",
    allFields: fields,
    targets,
    rules: [secondRule, firstRule],
    loading: false,
    error: null,
    region,
    toggleErrorByRuleId: {
      [rule2Id]: {
        message: "Fix the broken reference before turning this rule on.",
        reference: "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c",
      },
    },
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onToggleEnabled: () => {},
    onViewRuns: () => {},
  });

  expect(html).toContain("Workflows");
  expect(html).toContain("When something happens, does something for you");
  expect(html).toContain('aria-label="Add workflow"');

  const firstIdx = html.indexOf("Create disbursement");
  const secondIdx = html.indexOf("Clear salary");
  expect(firstIdx).toBeGreaterThan(-1);
  expect(secondIdx).toBeGreaterThan(firstIdx);

  expect(markupText(html).replaceAll("&#x27;", "'")).toContain(
    "When a Paylist's Status changes to Approved → create a Disbursement linked to it",
  );
  expect(html).toContain(">On<");
  expect(html).toContain(">Stopped: loop<");
  expect(html).toContain(">Needs repair<");
  expect(html).toContain('aria-label="Turn off Create disbursement"');
  expect(html).toContain('aria-label="Turn on Clear salary"');
  expect(html).toContain('aria-label="Runs for Create disbursement"');
  expect(html).toContain('aria-label="Edit Create disbursement"');
  expect(html).toContain('aria-label="Delete Create disbursement"');
  expect(html).toContain(
    "Fix the broken reference before turning this rule on.",
  );
  expect(html).toContain('aria-label="Copy error code 2e1a0b2c"');
});

test("ModuleRulesSection renders empty, delayed loading, Desk Available in Office, and error states", () => {
  const emptyHtml = staticMarkup(ModuleRulesSection, {
    moduleName: "Paylist",
    allFields: fields,
    rules: [],
    loading: false,
    error: null,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onToggleEnabled: () => {},
    onViewRuns: () => {},
  });
  expect(emptyHtml).toContain("No workflows yet");
  expect(emptyHtml).toContain('aria-label="Add workflow"');

  const loadingHtml = staticMarkup(ModuleRulesSection, {
    moduleName: "Paylist",
    allFields: fields,
    rules: [],
    loading: true,
    error: null,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onToggleEnabled: () => {},
    onViewRuns: () => {},
  });
  expect(loadingHtml).toContain('data-slot="loading-region"');
  expect(loadingHtml).toContain('aria-busy="true"');
  expect(loadingHtml).toContain("invisible");

  const deskHtml = staticMarkup(ModuleRulesSection, {
    moduleName: "Paylist",
    allFields: fields,
    rules: [],
    loading: false,
    error: null,
    editionRequired: true,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onToggleEnabled: () => {},
    onViewRuns: () => {},
  });
  expect(deskHtml).toContain("Available in Office");
  expect(deskHtml).not.toContain('aria-label="Add workflow"');

  const errorHtml = staticMarkup(ModuleRulesSection, {
    moduleName: "Paylist",
    allFields: fields,
    rules: [],
    loading: false,
    error: new ApiError(
      500,
      "Failed",
      undefined,
      undefined,
      undefined,
      "req-rule-500",
    ),
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onToggleEnabled: () => {},
    onViewRuns: () => {},
  });
  expect(errorHtml).toContain('role="alert"');
  expect(errorHtml).toContain("Workflows could not load.");
  expect(errorHtml).toContain("Try again");
  expect(errorHtml).toContain("Copy error code rule-500");
});

test("AC-17 RuleRunsPanelBody renders Stopped: loop, Refused by guard <name>, record title, post status, and Load more", () => {
  const runs: AutomationRun[] = [
    {
      id: "00000000-0000-4000-8000-000000000u01",
      createdAt: "2026-12-06T10:00:00Z",
      recordId: record1Id,
      recordTitle: "Lina Ford",
      state: "stopped_loop",
      message: "Stopped: loop (10 steps)",
      summary: [],
      posts: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000u02",
      createdAt: "2026-12-06T09:30:00Z",
      recordId: record1Id,
      recordTitle: "Mark Chen",
      state: "failed",
      message: "Refused by guard Budget check",
      summary: [],
      posts: [
        {
          state: "failed",
          failure: "Post failed: Mara cannot post in #payroll",
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000u03",
      createdAt: "2026-12-06T09:00:00Z",
      recordId: record1Id,
      recordTitle: null,
      state: "succeeded",
      message: null,
      summary: [],
      posts: [{ state: "sent", failure: null }],
    },
  ];

  const html = staticMarkup(RuleRunsPanelBody, {
    ruleName: "Create disbursement",
    moduleName: "Paylist",
    runs,
    loading: false,
    refreshing: false,
    error: null,
    stateFilter: "",
    region,
    titleAsPlainHeading: true,
    onStateFilterChange: () => {},
    onRefresh: () => {},
    onClose: () => {},
    end: createElement(InfiniteListEnd, {
      hasMore: true,
      loadingMore: false,
      error: null,
      loadedPages: 1,
      itemCount: runs.length,
      onLoadMore: () => {},
      onRetry: () => {},
    }),
  });

  expect(html).toContain("Create disbursement runs");
  expect(html).toContain("Stopped: loop");
  expect(html).toContain("Stopped: loop (10 steps)");
  expect(html).toContain("Lina Ford");
  expect(html).toContain("Refused by guard Budget check");
  expect(html).toContain("Post failed: Mara cannot post in #payroll");
  expect(html).toContain("Succeeded");
  expect(html).toContain("Post sent");
  expect(html).toContain("Load more");
});

test("AC-T15 RuleRunsPanelBody renders Scheduled run when recordId is null and date-reached skip message", () => {
  const runs: AutomationRun[] = [
    {
      id: "00000000-0000-4000-8000-000000000u04",
      createdAt: "2026-12-06T08:00:00Z",
      recordId: null,
      recordTitle: null,
      state: "succeeded",
      message: null,
      summary: [],
      posts: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000u05",
      createdAt: "2026-12-06T08:05:00Z",
      recordId: record1Id,
      recordTitle: "Product A",
      state: "skipped",
      message: "The date changed before the rule ran",
      summary: [],
      posts: [],
    },
  ];

  const html = staticMarkup(RuleRunsPanelBody, {
    ruleName: "Release payroll",
    moduleName: "Paylist",
    runs,
    loading: false,
    refreshing: false,
    error: null,
    stateFilter: "",
    region,
    titleAsPlainHeading: true,
    onStateFilterChange: () => {},
    onRefresh: () => {},
    onClose: () => {},
  });

  expect(html).toContain("Scheduled run");
  expect(html).toContain("Product A");
  expect(html).toContain("The date changed before the rule ran");
});

test("AC-E12 DepartmentAutomationsBody groups rules by module and links each row to its module Automations tab", () => {
  const paylistRule = makeRule({
    id: rule1Id,
    moduleId,
    moduleName: "Paylist",
    name: "Create disbursement",
    enabled: true,
  });
  const disbRule = makeRule({
    id: rule2Id,
    moduleId: disbModuleId,
    moduleName: "Disbursement",
    name: "Notify finance",
    enabled: false,
    whenKind: "record-created",
    whenFieldId: null,
    whenCondition: null,
    actions: [],
    repair: { reason: "field_closed", fieldId: salaryId },
  });

  const html = staticMarkup(DepartmentAutomationsBody, {
    departmentName: "Payroll",
    rules: [paylistRule, disbRule],
    fieldsByModule: { [moduleId]: fields },
    targetsByModule: { [moduleId]: targets },
    loading: false,
    error: null,
    region,
    onRetry: () => {},
  });

  expect(html).toContain("Payroll automations");
  expect(html).toContain("Disbursement");
  expect(html).toContain("Paylist");
  expect(html).toContain("Create disbursement");
  expect(html).toContain("Notify finance");
  expect(html).toContain("Needs repair");
  expect(html).toContain(
    `/openview?section=views&amp;module=${moduleId}&amp;tab=automations`,
  );
  expect(html).toContain(
    `/openview?section=views&amp;module=${disbModuleId}&amp;tab=automations`,
  );
});

test("DepartmentAutomationsBody lists every module, with or without rules, and a way to add a rule to each", () => {
  const html = staticMarkup(DepartmentAutomationsBody, {
    departmentName: "Payroll",
    modules: [
      { id: moduleId, name: "Paylist" },
      { id: disbModuleId, name: "Receivable" },
    ],
    rules: [],
    loading: false,
    error: null,
    region,
    onRetry: () => {},
  });

  expect(html).toContain("Add a workflow in Paylist");
  expect(html).toContain("Add a workflow in Receivable");
  expect(html).toContain(
    `/openview?section=views&amp;module=${moduleId}&amp;tab=automations&amp;add=rule`,
  );
  expect(html).not.toContain("No workflows in this department yet");
});

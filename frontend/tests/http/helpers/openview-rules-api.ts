import type { Page, Route } from "@playwright/test";
import { signedInAs } from "./test";
import {
  guardIds,
  installGuardsApi,
  type InstallGuardsApiOptions,
} from "./openview-guards-api";

export const ruleIds = {
  ...guardIds,
  rule1: "00000000-0000-4000-8000-000000000e01",
  createdRule: "00000000-0000-4000-8000-000000000e02",
  rule2: "00000000-0000-4000-8000-000000000e03",
  run1: "00000000-0000-4000-8000-000000000e11",
  run2: "00000000-0000-4000-8000-000000000e12",
  channel: "00000000-0000-4000-8000-000000000e21",
  board: "00000000-0000-4000-8000-000000000e22",
  stage: "00000000-0000-4000-8000-000000000e23",
  group: "00000000-0000-4000-8000-000000000e24",
  receivableLink: "00000000-0000-4000-8000-000000000e25",
  mara: "00000000-0000-4000-8000-000000000e26",
  disbursementTotal: "00000000-0000-4000-8000-000000000e27",
  disbursementLink: "00000000-0000-4000-8000-000000000e28",
} as const;

export type SeededAutomationRule = {
  id: string;
  module_id: string;
  module_name: string;
  name: string;
  enabled: boolean;
  enabled_by: string | null;
  when_kind:
    | "record-created"
    | "field-changed"
    | "threshold-crossed"
    | "date-reached"
    | "schedule";
  when_field_id: string | null;
  when_condition: {
    left: string;
    operator: "<" | "<=" | "=" | "!=" | ">" | ">=" | "empty" | "not_empty";
    right?: string | { literal: string | number | boolean | null } | null;
  } | null;
  when_offset_days?: number | null;
  schedule?: {
    cadence: "daily" | "weekly" | "monthly";
    time: string;
    weekday?: number | null;
    month_days?: Array<number | "last"> | null;
  } | null;
  match: "all" | "any";
  conditions: Array<
    | {
        left: string;
        operator: "<" | "<=" | "=" | "!=" | ">" | ">=" | "empty" | "not_empty";
        right?: string | { literal: string | number | boolean | null } | null;
      }
    | { who: "in_group" | "not_in_group"; group_id: string }
    | { who: "is_field" | "is_not_field"; field_id: string }
  >;
  actions: Array<Record<string, unknown>>;
  repair: { reason: string; field_id: string } | null;
  position: number;
  last_run: {
    state: "succeeded" | "failed" | "stopped_loop" | "skipped" | "refused";
    created_at: string;
  } | null;
  approvals?: Array<{
    department_id: string;
    department_name: string;
    state: "waiting" | "approved";
  }>;
  created_at: string;
  updated_at: string;
  performed_by: string | null;
};

export type SeededAutomationRun = {
  id: string;
  created_at: string;
  record_id: string | null;
  record_title: string | null;
  state: "succeeded" | "failed" | "stopped_loop" | "skipped" | "refused";
  message: string | null;
  summary: Array<Record<string, unknown>>;
  posts: Array<{
    state: "pending" | "sent" | "failed";
    failure: string | null;
  }>;
};

/** One item of a target department's approval list (S8, A9). */
export type SeededAutomationApproval = {
  /** The target department whose list this item belongs to. */
  target_department_id: string;
  target_department_name: string;
  automation_id: string;
  automation_name: string;
  source_department_id: string;
  source_department_name: string;
  source_module_name: string;
  state: "waiting" | "approved";
  fingerprint: string;
  actions: Array<Record<string, unknown>>;
  approved_by_name: string | null;
  approved_at: string | null;
};

export type InstallRulesApiOptions = Omit<InstallGuardsApiOptions, "viewer"> & {
  viewer?: InstallGuardsApiOptions["viewer"] | "reader";
  initialRules?: readonly SeededAutomationRule[];
  initialRunsByRule?: Readonly<Record<string, readonly SeededAutomationRun[]>>;
  initialApprovals?: readonly SeededAutomationApproval[];
  trialResult?:
    | Record<string, unknown>
    | ((body: Record<string, unknown>) => Record<string, unknown>);
  timeZone?: string;
  createRefusal?: { status: number; detail: Record<string, unknown> } | null;
  needsRepairOnEnableRuleIds?: readonly string[];
  /** Rule ids whose approve answers 409 `approval_stale` (A8). */
  staleApproveOnRuleIds?: readonly string[];
};

const TIMESTAMP = "2026-12-06T09:00:00Z";
const UPDATED_TIMESTAMP = "2026-12-06T09:05:00Z";

function listPage<T>(items: readonly T[], limit = 100, offset = 0) {
  const sliced = items.slice(offset, offset + limit);
  return {
    items: sliced,
    pagination: {
      limit,
      offset,
      count: sliced.length,
      total: items.length,
      has_more: offset + sliced.length < items.length,
      total_is_capped: false,
    },
  };
}

/** Seed a deterministic wire automation rule matching `automationResponseSchema`. */
export function makeSeededRule(
  overrides: Partial<SeededAutomationRule> = {},
): SeededAutomationRule {
  return {
    id: ruleIds.rule1,
    module_id: ruleIds.module,
    module_name: "Paylist",
    name: "Flag high tax",
    enabled: false,
    enabled_by: null,
    when_kind: "record-created",
    when_field_id: null,
    when_condition: null,
    when_offset_days: null,
    schedule: null,
    match: "all",
    conditions: [],
    actions: [
      {
        kind: "set_field",
        field_id: ruleIds.tax,
        value: { literal: 500 },
      },
    ],
    repair: null,
    position: 0,
    last_run: {
      state: "stopped_loop",
      created_at: TIMESTAMP,
    },
    approvals: [],
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    performed_by: ruleIds.user,
    ...overrides,
  };
}

/** Seed a deterministic approval list item matching `AutomationApprovalItem`. */
export function makeSeededApproval(
  overrides: Partial<SeededAutomationApproval> = {},
): SeededAutomationApproval {
  return {
    target_department_id: ruleIds.financeDepartment,
    target_department_name: "Finance",
    automation_id: ruleIds.rule1,
    automation_name: "Create disbursement",
    source_department_id: ruleIds.department,
    source_department_name: "Payroll",
    source_module_name: "Paylist",
    state: "waiting",
    fingerprint: "a".repeat(64),
    actions: [
      {
        index: 0,
        module_id: ruleIds.financeModule,
        module_name: "Disbursement",
        link_field_id: ruleIds.disbursementLink,
        link_field_name: "Paylist",
        values: [
          {
            field_id: ruleIds.disbursementTotal,
            field_name: "Total",
            value: { literal: 500 },
          },
        ],
      },
    ],
    approved_by_name: null,
    approved_at: null,
    ...overrides,
  };
}

/** Installs OpenView mocks including module automations, runs, targets, and department index. */
export async function installRulesApi(
  page: Page,
  options: InstallRulesApiOptions = {},
) {
  const { viewer, ...guardOptions } = options;
  const { state: guardState } = await installGuardsApi(page, {
    ...guardOptions,
    viewer: viewer === "reader" ? "writer" : viewer,
  });
  if (viewer === "reader") {
    await signedInAs(page, {
      id: ruleIds.user,
      role: "member",
      access: [
        {
          department_id: ruleIds.department,
          module_id: null,
          level: "read",
        },
      ],
    });
  }

  const rules: SeededAutomationRule[] = [...(options.initialRules ?? [])];
  const runsByRule: Record<string, SeededAutomationRun[]> = {};
  for (const [key, value] of Object.entries(options.initialRunsByRule ?? {})) {
    runsByRule[key] = [...value];
  }
  const approvals: SeededAutomationApproval[] = [
    ...(options.initialApprovals ?? []),
  ];

  const ruleState = {
    rules,
    runsByRule,
    rulePatches: [] as Array<Record<string, unknown>>,
    ruleCreates: [] as Array<Record<string, unknown>>,
    trialRequests: [] as Array<Record<string, unknown>>,
    departmentRuleRequests: 0,
  };
  const approvalState = {
    approvals,
    approves: [] as Array<{ automationId: string; fingerprint: string }>,
    withdraws: [] as string[],
    listRequests: 0,
  };

  const wireApproval = (item: SeededAutomationApproval) => ({
    automation_id: item.automation_id,
    automation_name: item.automation_name,
    source_department_id: item.source_department_id,
    source_department_name: item.source_department_name,
    source_module_name: item.source_module_name,
    state: item.state,
    fingerprint: item.fingerprint,
    actions: item.actions,
    approved_by_name: item.approved_by_name,
    approved_at: item.approved_at,
  });

  const refreshRuleApprovals = (automationId?: string) => {
    for (const rule of ruleState.rules) {
      if (automationId && rule.id !== automationId) continue;
      const seeded = approvalState.approvals.filter(
        (item) => item.automation_id === rule.id,
      );
      if (seeded.length === 0) continue;
      rule.approvals = seeded.map((item) => ({
        department_id: item.target_department_id,
        department_name: item.target_department_name,
        state: item.state,
      }));
    }
  };
  refreshRuleApprovals();

  await page.route(
    "**/api/departments/*/automation-approvals**",
    async (route: Route) => {
      const request = route.request();
      const url = new URL(request.url());
      const listMatch =
        /^\/api\/departments\/([0-9a-f-]{36})\/automation-approvals$/.exec(
          url.pathname,
        );
      const approveMatch =
        /^\/api\/departments\/([0-9a-f-]{36})\/automation-approvals\/([0-9a-f-]{36})\/approve$/.exec(
          url.pathname,
        );
      const withdrawMatch =
        /^\/api\/departments\/([0-9a-f-]{36})\/automation-approvals\/([0-9a-f-]{36})$/.exec(
          url.pathname,
        );
      if (listMatch && request.method() === "GET") {
        const departmentId = listMatch[1]!;
        approvalState.listRequests += 1;
        return route.fulfill({
          json: {
            items: approvalState.approvals
              .filter((item) => item.target_department_id === departmentId)
              .map(wireApproval),
          },
        });
      }
      if (approveMatch && request.method() === "POST") {
        const [, departmentId, automationId] = approveMatch;
        const item = approvalState.approvals.find(
          (entry) =>
            entry.target_department_id === departmentId &&
            entry.automation_id === automationId,
        );
        if (!item) {
          return route.fulfill({
            status: 404,
            json: { detail: "Automation does not target this department" },
          });
        }
        const body = request.postDataJSON() as { fingerprint?: string };
        approvalState.approves.push({
          automationId: automationId!,
          fingerprint: String(body.fingerprint ?? ""),
        });
        if (
          body.fingerprint !== item.fingerprint ||
          options.staleApproveOnRuleIds?.includes(automationId!)
        ) {
          return route.fulfill({
            status: 409,
            json: {
              detail: {
                code: "approval_stale",
                message: "The automation changed after you reviewed it",
              },
            },
          });
        }
        item.state = "approved";
        item.approved_by_name = "Mara";
        item.approved_at = TIMESTAMP;
        refreshRuleApprovals(automationId!);
        return route.fulfill({ json: wireApproval(item) });
      }
      if (withdrawMatch && request.method() === "DELETE") {
        const [, departmentId, automationId] = withdrawMatch;
        const item = approvalState.approvals.find(
          (entry) =>
            entry.target_department_id === departmentId &&
            entry.automation_id === automationId,
        );
        if (!item) {
          return route.fulfill({
            status: 404,
            json: { detail: "Automation does not target this department" },
          });
        }
        approvalState.withdraws.push(automationId!);
        item.state = "waiting";
        item.approved_by_name = null;
        item.approved_at = null;
        const rule = ruleState.rules.find((entry) => entry.id === automationId);
        if (rule) {
          rule.enabled = false;
          rule.updated_at = UPDATED_TIMESTAMP;
        }
        refreshRuleApprovals(automationId!);
        return route.fulfill({ status: 204 });
      }
      return route.fallback();
    },
  );

  await page.route("**/api/modules/*/automations*", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const match = /^\/api\/modules\/([0-9a-f-]{36})\/automations$/.exec(
      url.pathname,
    );
    if (!match) return route.fallback();
    const moduleId = match[1];

    if (guardState.edition === "desk") {
      return route.fulfill({
        status: 403,
        json: {
          detail: {
            code: "edition_required",
            feature: "automations",
            message: "Available in Office",
          },
        },
      });
    }

    if (request.method() === "GET") {
      const items = ruleState.rules.filter(
        (rule) => rule.module_id === moduleId,
      );
      return route.fulfill({ json: listPage(items) });
    }

    if (request.method() === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      ruleState.ruleCreates.push(body);
      if (options.createRefusal) {
        return route.fulfill({
          status: options.createRefusal.status,
          json: { detail: options.createRefusal.detail },
        });
      }
      const created = makeSeededRule({
        id: ruleIds.createdRule,
        module_id: moduleId,
        name: String(body.name ?? "Rule"),
        enabled: false,
        when_kind: body.when_kind as SeededAutomationRule["when_kind"],
        when_field_id: (body.when_field_id as string | null) ?? null,
        when_condition:
          (body.when_condition as SeededAutomationRule["when_condition"]) ??
          null,
        when_offset_days:
          (body.when_offset_days as number | null | undefined) ?? null,
        schedule: (body.schedule as SeededAutomationRule["schedule"]) ?? null,
        match: (body.match as SeededAutomationRule["match"]) ?? "all",
        conditions:
          (body.conditions as SeededAutomationRule["conditions"]) ?? [],
        actions: (body.actions as SeededAutomationRule["actions"]) ?? [],
        position: ruleState.rules.length,
        last_run: null,
      });
      ruleState.rules.push(created);
      return route.fulfill({
        status: 201,
        headers: { Location: `/api/automations/${created.id}` },
        json: created,
      });
    }

    return route.fallback();
  });

  await page.route(
    "**/api/modules/*/automation-targets*",
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({
        json: {
          modules: [
            ...(options.includeReceivable
              ? [
                  {
                    id: ruleIds.receivableModule,
                    name: "Receivable",
                    department_id: ruleIds.department,
                    department_name: "Payroll",
                    fields: [
                      {
                        id: ruleIds.receivableName,
                        name: "Project",
                        type: "text",
                        required: true,
                        options: null,
                      },
                      {
                        id: ruleIds.budget,
                        name: "Budget",
                        type: "number",
                        required: false,
                        options: null,
                      },
                    ],
                    links_to_this: [
                      {
                        id: ruleIds.receivableLink,
                        name: "Paylist",
                        multiple_targets: false,
                        multiple_sources: true,
                      },
                    ],
                  },
                ]
              : []),
            ...(options.financeDepartment
              ? [
                  {
                    id: ruleIds.financeModule,
                    name: "Disbursement",
                    department_id: ruleIds.financeDepartment,
                    department_name: "Finance",
                    fields: [
                      {
                        id: ruleIds.disbursementTotal,
                        name: "Total",
                        type: "number",
                        required: false,
                        options: null,
                      },
                    ],
                    links_to_this: [
                      {
                        id: ruleIds.disbursementLink,
                        name: "Paylist",
                        multiple_targets: false,
                        multiple_sources: true,
                      },
                    ],
                  },
                ]
              : []),
          ],
          channels: [{ id: ruleIds.channel, name: "payroll" }],
          board: {
            id: ruleIds.board,
            stages: [{ id: ruleIds.stage, name: "To do" }],
          },
          groups: [{ id: ruleIds.group, name: "Payroll" }],
          people: [{ id: ruleIds.user, name: "Manager" }],
          time_zone: options.timeZone ?? "UTC",
        },
      });
    },
  );

  await page.route(
    "**/api/modules/*/automation-trials*",
    async (route: Route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.fallback();
      const body = request.postDataJSON() as Record<string, unknown>;
      ruleState.trialRequests.push(body);
      const trialJson =
        typeof options.trialResult === "function"
          ? options.trialResult(body)
          : (options.trialResult ?? {
              when: "not_evaluated",
              conditions_met: true,
              conditions: [],
              actions: [],
              refusals: [],
              guards_note: "Guards run when the rule runs.",
            });
      return route.fulfill({
        json: trialJson,
      });
    },
  );

  await page.route(
    "**/api/departments/*/automations*",
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      ruleState.departmentRuleRequests += 1;
      if (guardState.edition === "desk") {
        return route.fulfill({
          status: 403,
          json: {
            detail: {
              code: "edition_required",
              feature: "automations",
              message: "Available in Office",
            },
          },
        });
      }
      if ((options.viewer ?? "manager") !== "manager") {
        return route.fulfill({
          status: 403,
          json: { detail: "Department management required" },
        });
      }
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return route.fulfill({ json: listPage(ruleState.rules, limit, offset) });
    },
  );

  await page.route("**/api/automations/*/runs*", async (route: Route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const url = new URL(request.url());
    const match = /^\/api\/automations\/([0-9a-f-]{36})\/runs$/.exec(
      url.pathname,
    );
    if (!match) return route.fallback();
    const ruleId = match[1]!;
    const stateFilter = url.searchParams.get("state");
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const all = ruleState.runsByRule[ruleId] ?? [];
    const filtered = stateFilter
      ? all.filter((run) => run.state === stateFilter)
      : all;
    return route.fulfill({ json: listPage(filtered, limit, offset) });
  });

  await page.route("**/api/automations/*", async (route: Route) => {
    const request = route.request();
    const match = /^\/api\/automations\/([0-9a-f-]{36})$/.exec(
      new URL(request.url()).pathname,
    );
    if (!match) return route.fallback();
    const ruleId = match[1]!;
    const idx = ruleState.rules.findIndex((item) => item.id === ruleId);
    if (idx < 0) {
      return route.fulfill({ status: 404, json: { detail: "Not found" } });
    }
    if (request.method() === "GET") {
      return route.fulfill({ json: ruleState.rules[idx]! });
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      ruleState.rulePatches.push(body);
      const current = ruleState.rules[idx]!;
      const waiting = approvalState.approvals.filter(
        (item) => item.automation_id === ruleId && item.state === "waiting",
      );
      if (body.enabled === true && waiting.length > 0) {
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "approval_required",
              message: `Waiting for ${waiting
                .map((item) => item.target_department_name)
                .join(", ")} approval`,
              departments: waiting.map((item) => ({
                id: item.target_department_id,
                name: item.target_department_name,
              })),
            },
          },
        });
      }
      const mustRejectRepair =
        body.enabled === true &&
        (current.repair !== null ||
          Boolean(options.needsRepairOnEnableRuleIds?.includes(ruleId)));
      if (mustRejectRepair) {
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "automation_needs_repair",
              message: "Save a valid rule before switching it on.",
            },
          },
        });
      }
      const clearsRepair =
        body.when_kind !== undefined ||
        body.when_field_id !== undefined ||
        body.when_condition !== undefined ||
        body.when_offset_days !== undefined ||
        body.schedule !== undefined ||
        body.match !== undefined ||
        body.conditions !== undefined ||
        body.actions !== undefined;
      const next: SeededAutomationRule = {
        ...current,
        name: body.name !== undefined ? String(body.name) : current.name,
        enabled:
          body.enabled !== undefined ? Boolean(body.enabled) : current.enabled,
        when_kind:
          (body.when_kind as SeededAutomationRule["when_kind"]) ??
          current.when_kind,
        when_field_id:
          body.when_field_id !== undefined
            ? (body.when_field_id as string | null)
            : current.when_field_id,
        when_condition:
          body.when_condition !== undefined
            ? (body.when_condition as SeededAutomationRule["when_condition"])
            : current.when_condition,
        when_offset_days:
          body.when_offset_days !== undefined
            ? (body.when_offset_days as number | null)
            : (current.when_offset_days ?? null),
        schedule:
          body.schedule !== undefined
            ? (body.schedule as SeededAutomationRule["schedule"])
            : (current.schedule ?? null),
        match: (body.match as SeededAutomationRule["match"]) ?? current.match,
        conditions:
          (body.conditions as SeededAutomationRule["conditions"]) ??
          current.conditions,
        actions:
          (body.actions as SeededAutomationRule["actions"]) ?? current.actions,
        repair: clearsRepair ? null : current.repair,
        updated_at: UPDATED_TIMESTAMP,
      };
      ruleState.rules[idx] = next;
      return route.fulfill({ json: next });
    }
    if (request.method() === "DELETE") {
      ruleState.rules.splice(idx, 1);
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });

  return { guardState, ruleState, approvalState };
}

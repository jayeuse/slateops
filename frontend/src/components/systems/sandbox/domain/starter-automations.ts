import type { CreateModuleAutomationInput } from "@/components/systems/openview/adapters/rules-api";
import type { SandboxBinding } from "../state/lifecycle-api";

/**
 * Starter automations for the organization templates (docs/specs/
 * automations-approval.md, AP-10 and its S9 design rule; plan D17, AC-25).
 *
 * A starter is plain data: the template's module and field KEYS, never live
 * ids. Applying an organization template only replaces the draft. When that
 * draft is published, the live Sandbox bindings give each key its UUID and
 * the runner creates the automation off through the OpenView create route.
 * Names are fixed, so a second publish of the same template lists them as
 * taken and creates none.
 *
 * Only shapes whose ids exist after a template publish are used: a record is
 * created, a field changes, or a threshold is crossed, and the action sets a
 * field or adds a Board card. Notify, post and create-record need live
 * people, channels or reverse link fields that a template does not resolve.
 */

export type StarterOperator = "<" | "<=" | "=" | "!=" | ">" | ">=";
export type StarterLiteral = string | number | boolean;

export type StarterWhen =
  | { kind: "record-created" }
  | { kind: "field-changed"; fieldKey: string }
  | {
      kind: "threshold-crossed";
      fieldKey: string;
      operator: StarterOperator;
      value: StarterLiteral;
    };

export type StarterCondition = {
  fieldKey: string;
  operator: StarterOperator;
  value: StarterLiteral;
};

export type StarterValue = { literal: StarterLiteral };

export type StarterAction =
  | { kind: "set-field"; fieldKey: string; value: StarterValue }
  | { kind: "board-card"; title: string; description?: string };

export type StarterAutomation = {
  /** The template module's document id, such as "inv-purchase-orders". */
  moduleKey: string;
  /** Fixed, so a second apply finds it by name and adds nothing. */
  name: string;
  when: StarterWhen;
  conditions: readonly StarterCondition[];
  actions: readonly StarterAction[];
};

/**
 * The starters of each organization template. Names come from the rules in
 * docs/plans/sample-organization-research/ that fit the supported shapes.
 */
export const SANDBOX_TEMPLATE_STARTERS: Readonly<
  Record<string, readonly StarterAutomation[]>
> = {
  "inventory-procurement": [
    {
      moduleKey: "inv-suppliers",
      name: "Review every new supplier",
      when: { kind: "record-created" },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
    {
      moduleKey: "inv-purchase-orders",
      name: "Flag purchase orders above 10,000 for review",
      when: { kind: "record-created" },
      conditions: [{ fieldKey: "order-total", operator: ">", value: 10_000 }],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
  "finance-accounting-sales": [
    {
      moduleKey: "fas-customers",
      name: "Review every new customer",
      when: { kind: "record-created" },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
    {
      moduleKey: "fas-invoices",
      name: "Flag invoices with a balance due above 10,000 for review",
      when: {
        kind: "threshold-crossed",
        fieldKey: "balance-due",
        operator: ">",
        value: 10_000,
      },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
  "retail-commerce": [
    {
      moduleKey: "ret-returns",
      name: "Review every new return",
      when: { kind: "record-created" },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
    {
      moduleKey: "ret-orders",
      name: "Flag orders above 500 for review",
      when: {
        kind: "threshold-crossed",
        fieldKey: "order-total",
        operator: ">",
        value: 500,
      },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
  "professional-services": [
    {
      moduleKey: "ps-proposals",
      name: "Review every new proposal",
      when: { kind: "record-created" },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
    {
      moduleKey: "ps-time",
      name: "Flag time entries above 12 hours for review",
      when: {
        kind: "threshold-crossed",
        fieldKey: "billable-hours",
        operator: ">",
        value: 12,
      },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
  "field-service-maintenance": [
    {
      moduleKey: "fsm-work-orders",
      name: "Add a board card for every new work order",
      when: { kind: "record-created" },
      conditions: [],
      actions: [{ kind: "board-card", title: "Dispatch work order" }],
    },
    {
      moduleKey: "fsm-parts-usage",
      name: "Flag parts usage above 10 units for review",
      when: {
        kind: "threshold-crossed",
        fieldKey: "quantity",
        operator: ">",
        value: 10,
      },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
  "light-manufacturing": [
    {
      moduleKey: "mfg-orders",
      name: "Review every new production order",
      when: { kind: "record-created" },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
    {
      moduleKey: "mfg-inspections",
      name: "Flag inspections with defects for review",
      when: {
        kind: "threshold-crossed",
        fieldKey: "defect-count",
        operator: ">",
        value: 0,
      },
      conditions: [],
      actions: [
        {
          kind: "set-field",
          fieldKey: "needs-review",
          value: { literal: true },
        },
      ],
    },
  ],
};

/** The starters of one organization template; none for an unknown id. */
export function templateStarters(
  templateId: string,
): readonly StarterAutomation[] {
  return SANDBOX_TEMPLATE_STARTERS[templateId] ?? [];
}

/** The template field's document id, the same form templates.ts builds. */
export function templateFieldId(moduleKey: string, fieldKey: string): string {
  return `${moduleKey}-${fieldKey}`;
}

function liveId(
  bindings: readonly SandboxBinding[],
  kind: "module" | "field",
  sandboxId: string,
  parentSandboxId: string | null,
): string | null {
  const binding = bindings.find(
    (item) =>
      item.kind === kind &&
      item.sandbox_id === sandboxId &&
      item.parent_sandbox_id === parentSandboxId &&
      !item.is_deleted,
  );
  return binding?.live_id ?? null;
}

/** The module ids a starter's design exposes: the template's own ids. */
export type StarterAutomationDesign = {
  modules: ReadonlyArray<{ id: string; closed?: boolean }>;
};

function fieldKeys(starter: StarterAutomation): string[] {
  const keys = new Set<string>();
  if (starter.when.kind !== "record-created") keys.add(starter.when.fieldKey);
  for (const condition of starter.conditions) keys.add(condition.fieldKey);
  for (const action of starter.actions) {
    if (action.kind === "set-field") keys.add(action.fieldKey);
  }
  return [...keys];
}

/**
 * The create-route input for one starter, or null when a key it names has no
 * live binding (the template's publish did not create that field).
 */
function resolveStarter(
  starter: StarterAutomation,
  moduleId: string,
  bindings: readonly SandboxBinding[],
): CreateModuleAutomationInput | null {
  const fieldIds = new Map<string, string>();
  for (const key of fieldKeys(starter)) {
    const fieldId = liveId(
      bindings,
      "field",
      templateFieldId(starter.moduleKey, key),
      starter.moduleKey,
    );
    if (!fieldId) return null;
    fieldIds.set(key, fieldId);
  }

  const whenFieldId =
    starter.when.kind === "record-created"
      ? null
      : (fieldIds.get(starter.when.fieldKey) ?? null);
  const whenCondition =
    starter.when.kind === "threshold-crossed"
      ? {
          left: `{f:${whenFieldId}}`,
          operator: starter.when.operator,
          right: { literal: starter.when.value },
        }
      : null;
  const conditions = starter.conditions.map((condition) => ({
    left: `{f:${fieldIds.get(condition.fieldKey)!}}`,
    operator: condition.operator,
    right: { literal: condition.value },
  }));
  const actions: CreateModuleAutomationInput["actions"] = starter.actions.map(
    (action) =>
      action.kind === "set-field"
        ? {
            kind: "set_field",
            fieldId: fieldIds.get(action.fieldKey)!,
            value: { literal: action.value.literal },
          }
        : {
            kind: "board_card",
            title: action.title,
            ...(action.description === undefined
              ? {}
              : { description: action.description }),
          },
  );

  return {
    moduleId,
    name: starter.name,
    whenKind: starter.when.kind,
    whenFieldId,
    whenCondition,
    match: "all",
    conditions,
    actions,
  };
}

export type ResolvedStarterAutomation = {
  moduleKey: string;
  moduleId: string;
  input: CreateModuleAutomationInput;
};

/**
 * Starter automations for the modules the published design holds, with their
 * live ids. A starter whose module is absent from the design belongs to a
 * template that was not applied; a starter whose binding is missing counts as
 * unresolved, so the caller reports it and never fails the publish.
 */
export function resolveStarterAutomations(input: {
  design: StarterAutomationDesign;
  bindings: readonly SandboxBinding[];
}): { resolved: ResolvedStarterAutomation[]; unresolved: number } {
  const moduleIds = new Set(
    input.design.modules
      .filter((module) => !module.closed)
      .map((module) => module.id),
  );
  const resolved: ResolvedStarterAutomation[] = [];
  let unresolved = 0;
  for (const starters of Object.values(SANDBOX_TEMPLATE_STARTERS)) {
    for (const starter of starters) {
      if (!moduleIds.has(starter.moduleKey)) continue;
      const moduleId = liveId(
        input.bindings,
        "module",
        starter.moduleKey,
        null,
      );
      if (moduleId) {
        const automation = resolveStarter(starter, moduleId, input.bindings);
        if (automation) {
          resolved.push({
            moduleKey: starter.moduleKey,
            moduleId,
            input: automation,
          });
          continue;
        }
      }
      unresolved += 1;
    }
  }
  return { resolved, unresolved };
}

export type StarterAutomationClient = {
  listModuleAutomations(
    moduleId: string,
  ): Promise<ReadonlyArray<{ name: string }>>;
  createModuleAutomation(input: CreateModuleAutomationInput): Promise<unknown>;
};

export type StarterAutomationResult = {
  created: number;
  failed: number;
};

/**
 * AP-10: creates each starter once, off, and never fails the publish. A name
 * that the module already holds is left in place, so applying a template
 * again adds none. Each failure is counted and the rest still run.
 */
export async function createStarterAutomations(input: {
  design: StarterAutomationDesign;
  bindings: readonly SandboxBinding[];
  client: StarterAutomationClient;
}): Promise<StarterAutomationResult> {
  const { resolved, unresolved } = resolveStarterAutomations(input);
  let created = 0;
  let failed = unresolved;
  const modules = new Map<string, ResolvedStarterAutomation[]>();
  for (const starter of resolved) {
    const starters = modules.get(starter.moduleId) ?? [];
    starters.push(starter);
    modules.set(starter.moduleId, starters);
  }
  for (const [moduleId, starters] of modules) {
    let names: Set<string>;
    try {
      names = new Set(
        (await input.client.listModuleAutomations(moduleId)).map(
          (item) => item.name,
        ),
      );
    } catch {
      failed += starters.length;
      continue;
    }
    for (const starter of starters) {
      if (names.has(starter.input.name)) continue;
      try {
        await input.client.createModuleAutomation(starter.input);
        names.add(starter.input.name);
        created += 1;
      } catch {
        failed += 1;
      }
    }
  }
  return { created, failed };
}

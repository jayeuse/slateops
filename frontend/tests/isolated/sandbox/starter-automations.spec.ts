import { expect, test } from "@playwright/test";

import {
  createModuleAutomation,
  type CreateModuleAutomationInput,
} from "../../../src/components/systems/openview/adapters/rules-api";
import type { SandboxOrganizationTemplate } from "../../../src/components/systems/sandbox/domain/templates";
import { SANDBOX_ORGANIZATION_TEMPLATES } from "../../../src/components/systems/sandbox/domain/templates";
import {
  createStarterAutomations,
  resolveStarterAutomations,
  SANDBOX_TEMPLATE_STARTERS,
  templateFieldId,
  templateStarters,
  type StarterAutomationClient,
} from "../../../src/components/systems/sandbox/domain/starter-automations";
import type { SandboxBinding } from "../../../src/components/systems/sandbox/state/lifecycle-api";
import { installSyncFetch } from "../helpers/fake-fetch";

// Starter automations (docs/specs/automations-approval.md AP-10, the S9
// design rule; plan D17, AC-25). A template's starters are plain data using
// the template's module and field keys; after the published bindings give
// those keys live ids, the OpenView create route creates each starter off.

const UUID_PREFIX = "00000000-0000-4000-8000-";
let uuidCounter = 0;

function nextUuid(): string {
  uuidCounter += 1;
  return `${UUID_PREFIX}${uuidCounter.toString(16).padStart(12, "0")}`;
}

/** Every module and field of a template as a live binding after its publish. */
function bindingsFor(template: SandboxOrganizationTemplate): SandboxBinding[] {
  const items: SandboxBinding[] = [];
  for (const department of template.document.design.departments) {
    items.push({
      kind: "department",
      sandbox_id: department.id,
      parent_sandbox_id: null,
      live_id: nextUuid(),
      is_deleted: false,
    });
  }
  for (const moduleDefinition of template.document.design.modules) {
    items.push({
      kind: "module",
      sandbox_id: moduleDefinition.id,
      parent_sandbox_id: null,
      live_id: nextUuid(),
      is_deleted: false,
    });
    for (const field of moduleDefinition.fields) {
      items.push({
        kind: "field",
        sandbox_id: field.id,
        parent_sandbox_id: moduleDefinition.id,
        live_id: nextUuid(),
        is_deleted: false,
      });
    }
  }
  return items;
}

function designOf(template: SandboxOrganizationTemplate) {
  return {
    modules: template.document.design.modules.map((module) => ({
      id: module.id,
    })),
  };
}

function templateOf(id: string): SandboxOrganizationTemplate {
  const template = SANDBOX_ORGANIZATION_TEMPLATES.find(
    (item) => item.id === id,
  );
  if (!template) throw new Error(`No organization template ${id}`);
  return template;
}

test("AP-10: every organization template has 1-3 starters that name only its own modules and fields", () => {
  const templateIds = SANDBOX_ORGANIZATION_TEMPLATES.map(
    (template) => template.id,
  ).sort();
  expect(Object.keys(SANDBOX_TEMPLATE_STARTERS).sort()).toEqual(templateIds);

  for (const template of SANDBOX_ORGANIZATION_TEMPLATES) {
    const starters = templateStarters(template.id);
    expect(starters.length, template.name).toBeGreaterThanOrEqual(1);
    expect(starters.length, template.name).toBeLessThanOrEqual(3);
    const modules = new Map(
      template.document.design.modules.map((module) => [module.id, module]),
    );
    const moduleOf = (key: string) => {
      const moduleDefinition = modules.get(key);
      expect(
        moduleDefinition,
        `${template.name}: module ${key}`,
      ).not.toBeUndefined();
      return moduleDefinition!;
    };
    const fieldOf = (moduleKey: string, fieldKey: string) => {
      const field = moduleOf(moduleKey).fields.find(
        (item) => item.id === templateFieldId(moduleKey, fieldKey),
      );
      expect(
        field,
        `${template.name}: ${moduleKey}.${fieldKey}`,
      ).not.toBeUndefined();
      return field!;
    };
    const names = new Set<string>();
    for (const starter of starters) {
      // The name starts with the verb of what it does and fits the route.
      expect(starter.name, template.name).toMatch(/^[A-Z][a-z]+ /);
      expect(starter.name.length, template.name).toBeLessThanOrEqual(120);
      expect(names.has(starter.name), `${template.name}: ${starter.name}`).toBe(
        false,
      );
      names.add(starter.name);
      moduleOf(starter.moduleKey);
      if (starter.when.kind !== "record-created") {
        fieldOf(starter.moduleKey, starter.when.fieldKey);
      }
      for (const condition of starter.conditions) {
        fieldOf(starter.moduleKey, condition.fieldKey);
      }
      for (const action of starter.actions) {
        if (action.kind === "board-card") {
          expect(action.title.trim(), template.name).not.toBe("");
          expect(action.title.length, template.name).toBeLessThanOrEqual(200);
          continue;
        }
        const field = fieldOf(starter.moduleKey, action.fieldKey);
        // A literal cannot name a Select option (it needs the option's UUID),
        // and the other managed types are not writable.
        expect(field.type, `${template.name}: ${action.fieldKey}`).not.toBe(
          "Select",
        );
        expect(field.type, `${template.name}: ${action.fieldKey}`).not.toBe(
          "Relationship",
        );
        expect(field.type, `${template.name}: ${action.fieldKey}`).not.toBe(
          "User",
        );
        if (field.type === "Checkbox") {
          expect(action.value.literal).toBe(true);
        } else if (field.type === "Integer") {
          expect(Number.isInteger(action.value.literal)).toBe(true);
        } else if (field.type === "Number") {
          expect(typeof action.value.literal).toBe("number");
        }
      }
    }
  }
});

test("AP-10: mapped starters use live ids and pass the create route's own schema", async () => {
  const template = templateOf("inventory-procurement");
  const bindings = bindingsFor(template);
  const { resolved, unresolved } = resolveStarterAutomations({
    design: designOf(template),
    bindings,
  });
  expect(unresolved).toBe(0);
  expect(resolved).toHaveLength(templateStarters(template.id).length);
  for (const starter of resolved) {
    const moduleBinding = bindings.find(
      (item) => item.kind === "module" && item.sandbox_id === starter.moduleKey,
    );
    expect(starter.moduleId).toBe(moduleBinding?.live_id);
    expect(starter.input).not.toHaveProperty("enabled");
  }

  // createModuleAutomation validates the mapped input with its own schema.
  const starter = resolved.find(
    (item) => item.moduleKey === "inv-purchase-orders",
  )!;
  const moduleBinding = bindings.find(
    (item) => item.kind === "module" && item.sandbox_id === starter.moduleKey,
  )!;
  const orderTotal = bindings.find(
    (item) =>
      item.kind === "field" &&
      item.sandbox_id === templateFieldId(starter.moduleKey, "order-total"),
  )!;
  const needsReview = bindings.find(
    (item) =>
      item.kind === "field" &&
      item.sandbox_id === templateFieldId(starter.moduleKey, "needs-review"),
  )!;
  const requests: Array<{ method: string; body: string | null }> = [];
  const mock = installSyncFetch((_input, init) => {
    requests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
    });
    return Response.json(
      {
        id: nextUuid(),
        module_id: moduleBinding.live_id,
        module_name: "Purchase orders",
        name: starter.input.name,
        enabled: false,
        enabled_by: null,
        when_kind: "record-created",
        when_field_id: null,
        when_condition: null,
        when_offset_days: null,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [],
        repair: null,
        position: 0,
        last_run: null,
        created_at: "2026-12-12T00:00:00Z",
        updated_at: "2026-12-12T00:00:00Z",
        performed_by: null,
      },
      { status: 201 },
    );
  });
  try {
    const created = await createModuleAutomation(starter.input);
    expect(created.enabled).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    const body = JSON.parse(requests[0]!.body!) as Record<string, unknown>;
    expect(body).not.toHaveProperty("enabled");
    expect(body.when_kind).toBe("record-created");
    expect(body.when_field_id).toBeNull();
    expect(body.conditions).toEqual([
      {
        left: `{f:${orderTotal.live_id}}`,
        operator: ">",
        right: { literal: 10_000 },
      },
    ]);
    expect(body.actions).toEqual([
      {
        kind: "set_field",
        field_id: needsReview.live_id,
        value: { literal: true },
      },
    ]);
  } finally {
    mock.restore();
  }
});

test("AP-10: a publish creates each template's starters once, off, and a second run adds none", async () => {
  for (const template of SANDBOX_ORGANIZATION_TEMPLATES) {
    const bindings = bindingsFor(template);
    const starters = templateStarters(template.id);
    const starterByModule = new Map(
      starters.map((starter) => [starter.name, starter.moduleKey]),
    );
    const created: CreateModuleAutomationInput[] = [];
    const names = new Map<string, string[]>();
    const client: StarterAutomationClient = {
      async listModuleAutomations(moduleId) {
        return (names.get(moduleId) ?? []).map((name) => ({ name }));
      },
      async createModuleAutomation(input) {
        created.push(input);
        names.set(input.moduleId, [
          ...(names.get(input.moduleId) ?? []),
          input.name,
        ]);
        return { enabled: false };
      },
    };

    const first = await createStarterAutomations({
      design: designOf(template),
      bindings,
      client,
    });
    expect(first, template.name).toEqual({
      created: starters.length,
      failed: 0,
    });
    expect(created, template.name).toHaveLength(starters.length);
    for (const input of created) {
      expect(input, `${template.name}: ${input.name}`).not.toHaveProperty(
        "enabled",
      );
      const moduleKey = starterByModule.get(input.name);
      const binding = bindings.find(
        (item) => item.kind === "module" && item.sandbox_id === moduleKey,
      );
      expect(input.moduleId, `${template.name}: ${input.name}`).toBe(
        binding?.live_id,
      );
    }

    const second = await createStarterAutomations({
      design: designOf(template),
      bindings,
      client,
    });
    expect(second, template.name).toEqual({ created: 0, failed: 0 });
    expect(created, template.name).toHaveLength(starters.length);
  }
});

test("AP-10: one failed starter is counted and the rest are still added", async () => {
  const template = templateOf("inventory-procurement");
  const created: string[] = [];
  const result = await createStarterAutomations({
    design: designOf(template),
    bindings: bindingsFor(template),
    client: {
      async listModuleAutomations() {
        return [];
      },
      async createModuleAutomation(input) {
        if (input.name.startsWith("Flag")) throw new Error("refused");
        created.push(input.name);
        return { enabled: false };
      },
    },
  });
  expect(result).toEqual({ created: 1, failed: 1 });
  expect(created).toEqual(["Review every new supplier"]);
});

test("AP-10: modules the design does not hold are untouched, and a missing binding is counted", async () => {
  const template = templateOf("inventory-procurement");
  const untouched = await createStarterAutomations({
    design: { modules: [{ id: "sample-requests" }] },
    bindings: bindingsFor(template),
    client: {
      async listModuleAutomations() {
        return [];
      },
      async createModuleAutomation() {
        throw new Error("no starter should be created");
      },
    },
  });
  expect(untouched).toEqual({ created: 0, failed: 0 });

  const closed = await createStarterAutomations({
    design: { modules: [{ id: "inv-purchase-orders", closed: true }] },
    bindings: bindingsFor(template),
    client: {
      async listModuleAutomations() {
        return [];
      },
      async createModuleAutomation() {
        throw new Error("a closed module gets no starter");
      },
    },
  });
  expect(closed).toEqual({ created: 0, failed: 0 });

  const bindings = bindingsFor(template).filter(
    (item) => item.kind !== "module" || item.sandbox_id !== "inv-suppliers",
  );
  const unresolved = await createStarterAutomations({
    design: designOf(template),
    bindings,
    client: {
      async listModuleAutomations() {
        return [];
      },
      async createModuleAutomation() {
        return { enabled: false };
      },
    },
  });
  // The supplier starter has no live module binding; the purchase-order one
  // still runs.
  expect(unresolved).toEqual({ created: 1, failed: 1 });
});

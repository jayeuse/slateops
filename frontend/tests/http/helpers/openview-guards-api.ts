import type { Page, Route } from "@playwright/test";
import { wireField } from "../../helpers/wire";
import { deskLicense, mockLicense, officeLicense } from "./license";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
  type CalculatedFieldsApiOptions,
} from "./openview-calculated-fields-api";

export const guardIds = {
  ...calculatedFieldIds,
  guard1: "00000000-0000-4000-8000-000000000d01",
  guard2: "00000000-0000-4000-8000-000000000d02",
  createdGuard: "00000000-0000-4000-8000-000000000d03",
  createdRecord: "00000000-0000-4000-8000-000000000d10",
  status: "00000000-0000-4000-8000-000000000c31",
  approver: "00000000-0000-4000-8000-000000000c32",
  requestedBy: "00000000-0000-4000-8000-000000000c33",
  draftOpt: "00000000-0000-4000-8000-000000000c41",
  submittedOpt: "00000000-0000-4000-8000-000000000c42",
  approvedOpt: "00000000-0000-4000-8000-000000000c43",
  leadsGroup: "00000000-0000-4000-8000-000000000e24",
} as const;

export type SeededStatusMove = {
  from: string | null;
  to: string | null;
  who: {
    group_ids: string[];
    user_field_ids: string[];
    except_user_field_ids: string[];
  };
};

export type SeededGuardCondition = {
  left: string;
  operator: "<" | "<=" | "=" | "!=" | ">" | ">=" | "empty" | "not_empty";
  right?: string | { literal: string | number | boolean | null } | null;
};

export type SeededGuard = {
  id: string;
  module_id: string;
  name: string;
  kind: "condition" | "required_when" | "status_path";
  severity: "refuse" | "warn";
  match: "all" | "any";
  conditions: SeededGuardCondition[];
  required_field_id: string | null;
  status_field_id?: string | null;
  moves?: SeededStatusMove[] | null;
  message: string;
  enabled: boolean;
  position: number;
  added_by_department_id: string | null;
  repair: { reason: string; field_id: string } | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  is_deleted: boolean;
  performed_by: string | null;
};

export type SeededGuardWarning = {
  guard_id: string;
  record_id?: string;
  message: string;
};

export type InstallGuardsApiOptions = CalculatedFieldsApiOptions & {
  edition?: "office" | "desk";
  initialGuards?: readonly SeededGuard[];
  initialWarnings?: readonly SeededGuardWarning[];
  staleOnPatch?: boolean;
  guardListError?: boolean;
  guardRefusal?: { status: number; detail: unknown };
  includeStatusPathFields?: boolean;
  /** Open the plain guard builder; by default the full form opens (Advanced on). */
  plainBuilder?: boolean;
  groups?: readonly { id: string; name: string }[];
};

const TIMESTAMP = "2026-04-01T12:00:00Z";
const UPDATED_TIMESTAMP = "2026-04-01T12:05:00Z";

function listPage<T>(items: readonly T[]) {
  return {
    items: [...items],
    pagination: {
      limit: 100,
      offset: 0,
      count: items.length,
      total: items.length,
      has_more: false,
      total_is_capped: false,
    },
  };
}

function fieldIdFromRef(ref: string): string | null {
  const match = /^\{f:([0-9a-f-]{36})\}$/i.exec(ref.trim());
  return match ? match[1] : null;
}

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function resolveRightValue(
  right: SeededGuardCondition["right"],
  data: Record<string, unknown>,
): unknown {
  if (right === undefined || right === null) return null;
  if (typeof right === "object" && "literal" in right) return right.literal;
  if (typeof right === "string") {
    const refId = fieldIdFromRef(right);
    return refId ? data[refId] : right;
  }
  return null;
}

function evaluateCondition(
  cond: SeededGuardCondition,
  data: Record<string, unknown>,
): boolean {
  const leftId = fieldIdFromRef(cond.left);
  const left = leftId ? data[leftId] : null;
  if (cond.operator === "empty") return isEmptyValue(left);
  if (cond.operator === "not_empty") return !isEmptyValue(left);
  const right = resolveRightValue(cond.right, data);
  const leftNum = Number(left);
  const rightNum = Number(right);
  const bothNumeric =
    left !== null &&
    left !== "" &&
    right !== null &&
    right !== "" &&
    Number.isFinite(leftNum) &&
    Number.isFinite(rightNum);

  if (cond.operator === "=") {
    return bothNumeric
      ? leftNum === rightNum
      : String(left ?? "") === String(right ?? "");
  }
  if (cond.operator === "!=") {
    return bothNumeric
      ? leftNum !== rightNum
      : String(left ?? "") !== String(right ?? "");
  }
  if (!bothNumeric) return false;
  switch (cond.operator) {
    case ">":
      return leftNum > rightNum;
    case ">=":
      return leftNum >= rightNum;
    case "<":
      return leftNum < rightNum;
    case "<=":
      return leftNum <= rightNum;
  }
}

function guardTriggered(
  guard: SeededGuard,
  data: Record<string, unknown>,
): boolean {
  if (guard.is_deleted || !guard.enabled || guard.repair !== null) return false;
  const conditionMet =
    guard.conditions.length === 0
      ? false
      : guard.match === "any"
        ? guard.conditions.some((cond) => evaluateCondition(cond, data))
        : guard.conditions.every((cond) => evaluateCondition(cond, data));
  if (!conditionMet) return false;
  if (guard.kind === "required_when" && guard.required_field_id) {
    return isEmptyValue(data[guard.required_field_id]);
  }
  return true;
}

function evaluateGuards(
  guards: readonly SeededGuard[],
  recordId: string,
  data: Record<string, unknown>,
) {
  const errors: {
    code: string;
    guard_id: string;
    record_id: string;
    message: string;
  }[] = [];
  const warnings: SeededGuardWarning[] = [];

  for (const guard of guards) {
    if (!guardTriggered(guard, data)) continue;
    if (guard.severity === "refuse") {
      errors.push({
        code: "guard_refused",
        guard_id: guard.id,
        record_id: recordId,
        message: guard.message,
      });
    } else {
      warnings.push({
        guard_id: guard.id,
        record_id: recordId,
        message: guard.message,
      });
    }
  }
  return { errors, warnings };
}

function buildPaylistDisplayValues(data: Record<string, unknown>) {
  const display: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && value !== undefined && value !== "") {
      display[key] = String(value);
    }
  }
  return display;
}

/** Seed a deterministic wire guard for `Paylist` (all strict schema fields populated). */
export function makeSeededGuard(
  overrides: Partial<SeededGuard> = {},
): SeededGuard {
  return {
    id: guardIds.guard1,
    module_id: guardIds.module,
    name: "Tax limit",
    kind: "condition",
    severity: "refuse",
    match: "all",
    conditions: [
      {
        left: `{f:${guardIds.tax}}`,
        operator: ">",
        right: { literal: 6000 },
      },
    ],
    required_field_id: null,
    message: "Tax cannot exceed 6,000",
    enabled: true,
    position: 0,
    added_by_department_id: guardIds.department,
    repair: null,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    deleted_at: null,
    is_deleted: false,
    performed_by: guardIds.user,
    ...overrides,
  };
}

/**
 * Installs OpenView mocks including module guards, license edition, and
 * guard evaluation on single record create/edit routes.
 */
export async function installGuardsApi(
  page: Page,
  options: InstallGuardsApiOptions = {},
) {
  const statusExtraFields = options.includeStatusPathFields
    ? [
        wireField({
          id: guardIds.status,
          module_id: guardIds.module,
          name: "Status",
          type: "select",
          position: 3,
          config: {
            options: [
              { id: guardIds.draftOpt, label: "Draft" },
              { id: guardIds.submittedOpt, label: "Submitted" },
              { id: guardIds.approvedOpt, label: "Approved" },
            ],
          },
        }),
        wireField({
          id: guardIds.approver,
          module_id: guardIds.module,
          name: "Approver",
          type: "user",
          position: 4,
        }),
        wireField({
          id: guardIds.requestedBy,
          module_id: guardIds.module,
          name: "Requested by",
          type: "user",
          position: 5,
        }),
      ]
    : [];

  if (!options.plainBuilder) {
    await page.addInitScript((key) => {
      window.localStorage.setItem(key, "on");
    }, `slateops-builder-advanced:${guardIds.user}`);
  }
  await installCalculatedFieldsApi(page, {
    ...options,
    extraFields: [...(options.extraFields ?? []), ...statusExtraFields],
  });

  if (options.groups !== undefined || options.includeStatusPathFields) {
    await page.route(
      "**/api/modules/*/automation-targets*",
      async (route: Route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({
          json: {
            modules: [],
            channels: [],
            board: null,
            groups: [
              ...(options.groups ?? [
                { id: guardIds.leadsGroup, name: "Leads" },
              ]),
            ],
            people: [],
          },
        });
      },
    );
  }

  const guards: SeededGuard[] = [...(options.initialGuards ?? [])];
  const initialRecord: {
    id: string;
    module_id: string;
    data: Record<string, unknown>;
    calculated: Record<string, unknown>;
    display_values: Record<string, string>;
    guard_warnings: SeededGuardWarning[];
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
    is_deleted: boolean;
    performed_by: string | null;
  } = {
    id: guardIds.record,
    module_id: guardIds.module,
    data: {
      [guardIds.employee]: "Lina Ford",
      [guardIds.salary]: 23000,
      [guardIds.tax]: 5250,
    },
    calculated: {},
    display_values: {},
    guard_warnings: [...(options.initialWarnings ?? [])],
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    deleted_at: null,
    is_deleted: false,
    performed_by: guardIds.user,
  };
  initialRecord.display_values = buildPaylistDisplayValues(initialRecord.data);
  const records = [initialRecord];

  const guardState = {
    edition: options.edition ?? "office",
    guards,
    records,
    guardListRequests: 0,
    guardCreates: [] as Record<string, unknown>[],
    guardPatches: [] as Record<string, unknown>[],
    guardDeletes: [] as string[],
    staleConsumed: false,
    listErrorConsumed: false,
    recordPatchRequests: 0,
    recordCreateRequests: 0,
  };

  await page.route("**/api/modules/*/guards*", async (route: Route) => {
    const request = route.request();
    const method = request.method();
    guardState.guardListRequests += method === "GET" ? 1 : 0;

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

    const match = /^\/api\/modules\/([0-9a-f-]{36})\/guards$/.exec(
      new URL(request.url()).pathname,
    );
    if (!match) return route.fallback();
    const moduleId = match[1];

    if (method === "GET") {
      if (options.guardListError && !guardState.listErrorConsumed) {
        guardState.listErrorConsumed = true;
        return route.fulfill({
          status: 500,
          json: { detail: "Temporary failure" },
        });
      }
      const items = guardState.guards.filter(
        (item) => item.module_id === moduleId && !item.is_deleted,
      );
      return route.fulfill({ json: listPage(items) });
    }

    if (method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      guardState.guardCreates.push(body);
      if (options.guardRefusal) {
        return route.fulfill({
          status: options.guardRefusal.status,
          json: { detail: options.guardRefusal.detail },
        });
      }
      const created: SeededGuard = {
        id: guardIds.createdGuard,
        module_id: moduleId,
        name: String(body.name ?? "Guard"),
        kind: (body.kind as SeededGuard["kind"]) ?? "condition",
        severity: (body.severity as SeededGuard["severity"]) ?? "refuse",
        match: (body.match as SeededGuard["match"]) ?? "all",
        conditions: (body.conditions as SeededGuardCondition[]) ?? [],
        required_field_id: (body.required_field_id as string | null) ?? null,
        status_field_id: (body.status_field_id as string | null) ?? null,
        moves: (body.moves as SeededStatusMove[] | null) ?? null,
        message:
          body.kind === "status_path"
            ? String(body.name ?? "Status path")
            : String(body.message ?? ""),
        enabled: body.enabled === undefined ? true : Boolean(body.enabled),
        position: guardState.guards.length,
        added_by_department_id: guardIds.department,
        repair: null,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        deleted_at: null,
        is_deleted: false,
        performed_by: guardIds.user,
      };
      guardState.guards.push(created);
      return route.fulfill({
        status: 201,
        headers: { Location: `/api/guards/${created.id}` },
        json: created,
      });
    }

    return route.fallback();
  });

  await page.route("**/api/guards/*", async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const match = /^\/api\/guards\/([0-9a-f-]{36})$/.exec(
      new URL(request.url()).pathname,
    );
    if (!match) return route.fallback();
    const guardId = match[1];
    const index = guardState.guards.findIndex((item) => item.id === guardId);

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

    if (method === "PATCH") {
      if (index < 0)
        return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (options.staleOnPatch && !guardState.staleConsumed) {
        guardState.staleConsumed = true;
        guardState.guards[index] = {
          ...guardState.guards[index]!,
          updated_at: UPDATED_TIMESTAMP,
        };
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "stale_guard",
              message: "Guard changed since you opened it",
            },
          },
        });
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      guardState.guardPatches.push(body);
      const next: SeededGuard = {
        ...guardState.guards[index]!,
        name:
          body.name !== undefined
            ? String(body.name)
            : guardState.guards[index]!.name,
        kind:
          (body.kind as SeededGuard["kind"]) ?? guardState.guards[index]!.kind,
        severity:
          (body.severity as SeededGuard["severity"]) ??
          guardState.guards[index]!.severity,
        match:
          (body.match as SeededGuard["match"]) ??
          guardState.guards[index]!.match,
        conditions:
          (body.conditions as SeededGuardCondition[]) ??
          guardState.guards[index]!.conditions,
        required_field_id:
          body.required_field_id !== undefined
            ? (body.required_field_id as string | null)
            : guardState.guards[index]!.required_field_id,
        status_field_id:
          body.status_field_id !== undefined
            ? (body.status_field_id as string | null)
            : (guardState.guards[index]!.status_field_id ?? null),
        moves:
          body.moves !== undefined
            ? (body.moves as SeededStatusMove[] | null)
            : (guardState.guards[index]!.moves ?? null),
        message:
          body.message !== undefined
            ? String(body.message)
            : guardState.guards[index]!.kind === "status_path" &&
                body.name !== undefined
              ? String(body.name)
              : guardState.guards[index]!.message,
        enabled:
          body.enabled !== undefined
            ? Boolean(body.enabled)
            : guardState.guards[index]!.enabled,
        repair: null,
        updated_at: UPDATED_TIMESTAMP,
      };
      guardState.guards[index] = next;
      return route.fulfill({ json: next });
    }

    if (method === "DELETE") {
      guardState.guardDeletes.push(guardId);
      if (index >= 0) guardState.guards.splice(index, 1);
      return route.fulfill({ status: 204 });
    }

    return route.fallback();
  });

  await page.route("**/api/records/query", async (route: Route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataJSON() as {
      module_id?: string;
      limit?: number;
      offset?: number;
    };
    if (body.module_id !== guardIds.module) return route.fallback();
    return route.fulfill({ json: listPage(guardState.records) });
  });

  await page.route("**/api/records", async (route: Route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname !== "/api/records" || request.method() !== "POST") {
      return route.fallback();
    }
    const body = request.postDataJSON() as {
      module_id: string;
      data: Record<string, unknown>;
    };
    if (body.module_id !== guardIds.module) return route.fallback();
    guardState.recordCreateRequests += 1;

    const { errors, warnings } = evaluateGuards(
      guardState.guards,
      guardIds.createdRecord,
      body.data,
    );
    if (errors.length > 0) {
      return route.fulfill({
        status: 409,
        json: {
          detail: {
            code: "guard_refused",
            message: errors.map((item) => item.message).join("; "),
            errors,
            warnings,
            truncated: false,
          },
        },
      });
    }

    const created = {
      id: guardIds.createdRecord,
      module_id: body.module_id,
      data: body.data,
      calculated: {},
      display_values: buildPaylistDisplayValues(body.data),
      guard_warnings: warnings,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
      deleted_at: null,
      is_deleted: false,
      performed_by: guardIds.user,
    };
    guardState.records.push(created);
    return route.fulfill({ status: 201, json: created });
  });

  await page.route("**/api/records/*", async (route: Route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const match = /^\/api\/records\/([0-9a-f-]{36})$/.exec(pathname);
    if (!match) return route.fallback();

    const recordId = match[1];
    const index = guardState.records.findIndex((item) => item.id === recordId);
    if (index < 0) return route.fallback();
    const current = guardState.records[index]!;

    if (request.method() === "GET") {
      return route.fulfill({ json: current });
    }

    if (request.method() === "PATCH") {
      guardState.recordPatchRequests += 1;
      const body = request.postDataJSON() as { data?: Record<string, unknown> };
      const mergedData = { ...current.data, ...(body.data ?? {}) };
      const { errors, warnings } = evaluateGuards(
        guardState.guards,
        recordId,
        mergedData,
      );
      if (errors.length > 0) {
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "guard_refused",
              message: errors.map((item) => item.message).join("; "),
              errors,
              warnings,
              truncated: false,
            },
          },
        });
      }
      const next = {
        ...current,
        data: mergedData,
        display_values: buildPaylistDisplayValues(mergedData),
        guard_warnings: warnings,
        updated_at: UPDATED_TIMESTAMP,
      };
      guardState.records[index] = next;
      return route.fulfill({ json: next });
    }

    return route.fallback();
  });

  await mockLicense(
    page,
    guardState.edition === "desk" ? deskLicense() : officeLicense(),
  );

  return { state: guardState };
}

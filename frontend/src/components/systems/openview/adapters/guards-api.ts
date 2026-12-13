import { z } from "zod";
import { ApiError, apiContractError, apiFetch } from "@/lib/api";
import { apiErrorMessage, isEditionRefusal } from "@/lib/api-errors";
import {
  recordGuardWarningWireSchema,
  type RecordGuardWarning,
} from "./views-schemas";

export { recordGuardWarningWireSchema, type RecordGuardWarning };

const uuidSchema = z.string().uuid();

const paginationSchema = z
  .object({
    limit: z.number().int().min(1).max(100),
    offset: z.number().int().min(0),
    count: z.number().int().min(0),
    total: z.number().int().min(0),
    has_more: z.boolean(),
    total_is_capped: z.boolean(),
  })
  .strict()
  .transform(({ has_more, total_is_capped, ...pagination }) => ({
    ...pagination,
    hasMore: has_more,
    totalIsCapped: total_is_capped,
  }));

function listSchema<Item extends z.ZodType>(item: Item) {
  return z
    .object({ items: z.array(item), pagination: paginationSchema })
    .strict();
}

// Manager-added synchronous module guards (docs/specs/automations-calculated-fields.md
// section 3.4 & 5, Q4). Guard management routes require department `manage`
// and the Office edition (`automations` feature), so reads use `apiFetch`
// rather than `openViewReadFetch` (a 403 edition/manage refusal must not
// trip the OpenView records.read latch).

const timestampSchema = z.iso.datetime({ offset: true });

export const guardKindSchema = z.enum([
  "condition",
  "required_when",
  "status_path",
]);
export const guardSeveritySchema = z.enum(["refuse", "warn"]);
export const guardMatchSchema = z.enum(["all", "any"]);
export const guardOperatorSchema = z.enum([
  "<",
  "<=",
  "=",
  "!=",
  ">",
  ">=",
  "empty",
  "not_empty",
]);

export type GuardKind = z.output<typeof guardKindSchema>;
export type GuardSeverity = z.output<typeof guardSeveritySchema>;
export type GuardMatch = z.output<typeof guardMatchSchema>;
export type GuardOperator = z.output<typeof guardOperatorSchema>;

const statusMoveWhoWireSchema = z
  .object({
    group_ids: z.array(uuidSchema).default([]),
    user_field_ids: z.array(uuidSchema).default([]),
    except_user_field_ids: z.array(uuidSchema).default([]),
  })
  .strict()
  .transform(({ group_ids, user_field_ids, except_user_field_ids }) => ({
    groupIds: group_ids,
    userFieldIds: user_field_ids,
    exceptUserFieldIds: except_user_field_ids,
  }));

const statusMoveWireSchema = z
  .object({
    from: uuidSchema.nullable(),
    to: uuidSchema.nullable(),
    who: statusMoveWhoWireSchema.optional(),
  })
  .strict()
  .transform(({ from, to, who }) => ({
    from,
    to,
    who: who ?? {
      groupIds: [],
      userFieldIds: [],
      exceptUserFieldIds: [],
    },
  }));

export type StatusMoveWho = z.output<typeof statusMoveWhoWireSchema>;
export type StatusMove = z.output<typeof statusMoveWireSchema>;

const statusMoveWhoInputSchema = z
  .object({
    groupIds: z.array(uuidSchema).default([]),
    userFieldIds: z.array(uuidSchema).default([]),
    exceptUserFieldIds: z.array(uuidSchema).default([]),
  })
  .strict();

const statusMoveInputSchema = z
  .object({
    from: uuidSchema.nullable(),
    to: uuidSchema.nullable(),
    who: statusMoveWhoInputSchema.optional(),
  })
  .strict()
  .transform(({ from, to, who }) => ({
    from,
    to,
    who: who ?? {
      groupIds: [],
      userFieldIds: [],
      exceptUserFieldIds: [],
    },
  }));

const guardLiteralSchema = z
  .object({
    literal: z.union([z.string(), z.number().finite(), z.boolean(), z.null()]),
  })
  .strict();

export type GuardLiteral = z.output<typeof guardLiteralSchema>;

const guardConditionSchema = z
  .object({
    left: z.string().min(1).max(2000),
    operator: guardOperatorSchema,
    right: z
      .union([z.string(), guardLiteralSchema, z.null()])
      .optional()
      .transform((value) => value ?? null),
  })
  .strict();

export type GuardCondition = z.output<typeof guardConditionSchema>;

const guardRepairSchema = z
  .object({
    reason: z.string().min(1),
    field_id: z.string().min(1),
  })
  .strict()
  .transform(({ reason, field_id }) => ({
    reason,
    fieldId: field_id,
  }));

export type GuardRepairInfo = z.output<typeof guardRepairSchema>;

const guardResponseSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1).max(120),
    kind: guardKindSchema,
    severity: guardSeveritySchema,
    match: guardMatchSchema,
    conditions: z.array(guardConditionSchema),
    required_field_id: uuidSchema.nullable(),
    status_field_id: uuidSchema.nullable().optional(),
    moves: z.array(statusMoveWireSchema).nullable().optional(),
    message: z.string().min(1).max(200),
    enabled: z.boolean(),
    position: z.number().int().min(0),
    added_by_department_id: uuidSchema.nullable(),
    repair: guardRepairSchema.nullable().optional(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    deleted_at: timestampSchema.nullable(),
    is_deleted: z.boolean(),
    performed_by: uuidSchema.nullable(),
  })
  .strict()
  .transform((guard) => ({
    id: guard.id,
    moduleId: guard.module_id,
    name: guard.name,
    kind: guard.kind,
    severity: guard.severity,
    match: guard.match,
    conditions: guard.conditions,
    requiredFieldId: guard.required_field_id,
    statusFieldId: guard.status_field_id ?? null,
    moves: guard.moves ?? null,
    message: guard.message,
    enabled: guard.enabled,
    position: guard.position,
    addedByDepartmentId: guard.added_by_department_id,
    repair: guard.repair ?? null,
    createdAt: guard.created_at,
    updatedAt: guard.updated_at,
    deletedAt: guard.deleted_at,
    isDeleted: guard.is_deleted,
    performedBy: guard.performed_by,
  }));

export type ModuleGuard = z.output<typeof guardResponseSchema>;

const createGuardInputSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().trim().min(1).max(120),
    kind: guardKindSchema,
    severity: guardSeveritySchema.default("refuse"),
    match: guardMatchSchema.default("all"),
    conditions: z.array(guardConditionSchema).max(10).default([]),
    requiredFieldId: uuidSchema.nullable().optional(),
    statusFieldId: uuidSchema.nullable().optional(),
    moves: z.array(statusMoveInputSchema).max(50).nullable().optional(),
    message: z.string().trim().min(1).max(200).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.kind === "status_path") {
      if (input.severity !== "refuse") {
        context.addIssue({
          code: "custom",
          message: "Status paths must have severity 'refuse'",
        });
      }
      if (input.conditions.length > 0) {
        context.addIssue({
          code: "custom",
          message: "Status paths cannot define conditions",
        });
      }
      if (input.requiredFieldId) {
        context.addIssue({
          code: "custom",
          message: "Status paths cannot define requiredFieldId",
        });
      }
      if (!input.statusFieldId) {
        context.addIssue({
          code: "custom",
          message: "statusFieldId is required for status_path guards",
        });
      }
      if (!input.moves || input.moves.length === 0) {
        context.addIssue({
          code: "custom",
          message: "At least one move is required for status_path guards",
        });
      }
      return;
    }

    if (input.conditions.length === 0) {
      context.addIssue({
        code: "custom",
        message: "At least one condition is required",
      });
    }
    if (!input.message) {
      context.addIssue({
        code: "custom",
        message: "message is required for this guard kind",
      });
    }
    if (input.statusFieldId != null || input.moves != null) {
      context.addIssue({
        code: "custom",
        message:
          "statusFieldId and moves are only allowed for status_path guards",
      });
    }
  });

const updateGuardInputSchema = z
  .object({
    guardId: uuidSchema,
    updatedAt: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    kind: guardKindSchema.optional(),
    severity: guardSeveritySchema.optional(),
    match: guardMatchSchema.optional(),
    conditions: z.array(guardConditionSchema).max(10).optional(),
    requiredFieldId: uuidSchema.nullable().optional(),
    statusFieldId: uuidSchema.nullable().optional(),
    moves: z.array(statusMoveInputSchema).min(1).max(50).nullable().optional(),
    message: z.string().trim().min(1).max(200).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.name === undefined &&
      input.kind === undefined &&
      input.severity === undefined &&
      input.match === undefined &&
      input.conditions === undefined &&
      input.requiredFieldId === undefined &&
      input.statusFieldId === undefined &&
      input.moves === undefined &&
      input.message === undefined &&
      input.enabled === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "At least one guard change is required",
      });
    }
  });

export type CreateModuleGuardInput = z.input<typeof createGuardInputSchema>;
export type UpdateModuleGuardInput = z.input<typeof updateGuardInputSchema>;

function moduleGuardsPath(moduleId: string): string {
  return `/modules/${encodeURIComponent(uuidSchema.parse(moduleId))}/guards`;
}

function guardItemPath(guardId: string): string {
  return `/guards/${encodeURIComponent(uuidSchema.parse(guardId))}`;
}

/** Lists active guards on a module in position order (spec 3.4). */
export async function listModuleGuards(
  moduleId: string,
  signal?: AbortSignal,
): Promise<ModuleGuard[]> {
  const validModuleId = uuidSchema.parse(moduleId);
  const items: ModuleGuard[] = [];
  for (let page = 0; page < 5; page += 1) {
    const query = new URLSearchParams({
      sort: "position",
      order: "asc",
      deleted: "exclude",
      limit: "100",
      offset: String(page * 100),
    });
    const result = await apiFetch(
      `${moduleGuardsPath(validModuleId)}?${query}`,
      listSchema(guardResponseSchema),
      { cache: "no-store", signal },
    );
    items.push(...result.items.filter((item) => !item.isDeleted));
    if (!result.pagination.hasMore) break;
  }
  return items;
}

function serializeStatusMove(move: StatusMove) {
  return {
    from: move.from,
    to: move.to,
    who: {
      group_ids: move.who.groupIds,
      user_field_ids: move.who.userFieldIds,
      except_user_field_ids: move.who.exceptUserFieldIds,
    },
  };
}

/** Creates a synchronous guard on a module (spec 3.4). */
export async function createModuleGuard(
  input: CreateModuleGuardInput,
): Promise<ModuleGuard> {
  const parsed = createGuardInputSchema.parse(input);
  const body =
    parsed.kind === "status_path"
      ? {
          name: parsed.name,
          kind: parsed.kind,
          severity: parsed.severity,
          match: parsed.match,
          conditions: [],
          required_field_id: null,
          status_field_id: parsed.statusFieldId ?? null,
          moves: (parsed.moves ?? []).map(serializeStatusMove),
          ...(parsed.message ? { message: parsed.message } : {}),
          enabled: parsed.enabled,
        }
      : {
          name: parsed.name,
          kind: parsed.kind,
          severity: parsed.severity,
          match: parsed.match,
          conditions: parsed.conditions,
          required_field_id: parsed.requiredFieldId ?? null,
          message: parsed.message,
          enabled: parsed.enabled,
        };
  const created = await apiFetch(
    moduleGuardsPath(parsed.moduleId),
    guardResponseSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify(body),
    },
  );
  if (created.moduleId !== parsed.moduleId || created.isDeleted) {
    throw apiContractError(created);
  }
  return created;
}

/** Updates a guard with `If-Match` set to its latest `updatedAt` revision. */
export async function updateModuleGuard(
  input: UpdateModuleGuardInput,
): Promise<ModuleGuard> {
  const parsed = updateGuardInputSchema.parse(input);
  const body: Record<string, unknown> = {};
  if (parsed.name !== undefined) body.name = parsed.name;
  if (parsed.kind !== undefined) body.kind = parsed.kind;
  if (parsed.severity !== undefined) body.severity = parsed.severity;
  if (parsed.match !== undefined) body.match = parsed.match;
  if (parsed.conditions !== undefined) body.conditions = parsed.conditions;
  if (parsed.requiredFieldId !== undefined) {
    body.required_field_id = parsed.requiredFieldId;
  }
  if (parsed.statusFieldId !== undefined) {
    body.status_field_id = parsed.statusFieldId;
  }
  if (parsed.moves !== undefined) {
    body.moves =
      parsed.moves === null ? null : parsed.moves.map(serializeStatusMove);
  }
  if (parsed.message !== undefined) body.message = parsed.message;
  if (parsed.enabled !== undefined) body.enabled = parsed.enabled;

  const updated = await apiFetch(
    guardItemPath(parsed.guardId),
    guardResponseSchema,
    {
      method: "PATCH",
      cache: "no-store",
      headers: { "If-Match": parsed.updatedAt },
      body: JSON.stringify(body),
    },
  );
  if (updated.id !== parsed.guardId || updated.isDeleted) {
    throw apiContractError(updated);
  }
  return updated;
}

/** Soft-closes a guard and compacts remaining guard positions (spec 3.4). */
export async function deleteModuleGuard(guardId: string): Promise<void> {
  await apiFetch(guardItemPath(guardId), z.null(), {
    method: "DELETE",
    cache: "no-store",
  });
}

const guardRefusedErrorItemSchema = z
  .object({
    code: z.literal("guard_refused").optional(),
    guard_id: uuidSchema,
    record_id: uuidSchema,
    message: z.string().min(1),
  })
  .passthrough();

const guardRefusedWarningItemSchema = z
  .object({
    guard_id: uuidSchema,
    record_id: uuidSchema,
    message: z.string().min(1),
  })
  .passthrough();

const guardRefusedDetailSchema = z
  .object({
    code: z.literal("guard_refused"),
    message: z.string(),
    errors: z.array(guardRefusedErrorItemSchema).default([]),
    warnings: z.array(guardRefusedWarningItemSchema).default([]),
    truncated: z.boolean().default(false),
  })
  .passthrough();

export type GuardRefusedDetail = {
  code: "guard_refused";
  message: string;
  errors: Array<{
    code: "guard_refused";
    guardId: string;
    recordId: string;
    message: string;
  }>;
  warnings: Array<{
    guardId: string;
    recordId: string;
    message: string;
  }>;
  truncated: boolean;
};

/** Extracts a 409 `guard_refused` detail from a refused record or link write. */
export function getGuardRefusal(error: unknown): GuardRefusedDetail | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const parsed = guardRefusedDetailSchema.safeParse(error.details);
  if (!parsed.success) return null;
  return {
    code: "guard_refused",
    message: parsed.data.message,
    errors: parsed.data.errors.map((item) => ({
      code: "guard_refused",
      guardId: item.guard_id,
      recordId: item.record_id,
      message: item.message,
    })),
    warnings: parsed.data.warnings.map((item) => ({
      guardId: item.guard_id,
      recordId: item.record_id,
      message: item.message,
    })),
    truncated: parsed.data.truncated,
  };
}

/**
 * Formats every failed guard's message on a refused save, including any
 * `warn` guards that fired alongside the refusal (AC-10, AC-11).
 */
export function formatGuardRefusalMessage(error: unknown): string | null {
  const detail = getGuardRefusal(error);
  if (!detail) return null;
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const item of detail.errors) {
    const trimmed = item.message.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      parts.push(trimmed);
    }
  }
  for (const warning of detail.warnings) {
    const trimmed = warning.message.trim();
    if (trimmed) {
      const label = `Warning: ${trimmed}`;
      if (!seen.has(label)) {
        seen.add(label);
        parts.push(label);
      }
    }
  }
  if (parts.length === 0) {
    return detail.message.trim() || "Refused by a guard.";
  }
  return parts.join("; ");
}

/**
 * Maps a refused record or link write to a user-facing message, preserving
 * server-authored guard messages while keeping generic copy for other errors.
 */
export function recordSaveErrorMessage(
  error: unknown,
  fallback: string,
): string {
  return formatGuardRefusalMessage(error) ?? apiErrorMessage(error, fallback);
}

/**
 * The error a save form hands to its reference line: a guard's refusal is a
 * message for the person to act on, so it carries no "give this reference to
 * your administrator" footer. Any other failure keeps its reference.
 */
export function referenceableSaveError(error: unknown): unknown {
  return getGuardRefusal(error) ? undefined : error;
}

export type GuardInvalidReason =
  | "status_field_invalid"
  | "move_invalid"
  | "user_field_invalid"
  | "group_not_manageable"
  | "start_person_field"
  | "default_not_allowed"
  | "kind_change_not_allowed"
  | (string & {});

const moduleGuardConflictSchema = z
  .object({
    code: z.enum([
      "guard_name_conflict",
      "limit_reached",
      "status_path_exists",
    ]),
    message: z.string(),
  })
  .passthrough();

const moduleGuardInvalidSchema = z
  .object({
    code: z.literal("guard_invalid"),
    message: z.string(),
    reason: z.string().min(1).optional(),
  })
  .passthrough();

export type ModuleGuardRefusal =
  | { kind: "edition_required"; message: string }
  | { kind: "stale_guard"; status: 412; message: string }
  | { kind: "missing_precondition"; status: 428; message: string }
  | {
      kind: "guard_name_conflict" | "limit_reached" | "status_path_exists";
      code: "guard_name_conflict" | "limit_reached" | "status_path_exists";
      message: string;
    }
  | {
      kind: "guard_invalid";
      code: "guard_invalid";
      message: string;
      reason?: GuardInvalidReason;
    };

/** Classifies refusals from the module guard management routes (spec 3.4). */
export function getModuleGuardRefusal(
  error: unknown,
): ModuleGuardRefusal | null {
  if (!(error instanceof ApiError)) return null;
  if (isEditionRefusal(error)) {
    return { kind: "edition_required", message: error.message };
  }
  if (error.status === 412) {
    return { kind: "stale_guard", status: 412, message: error.message };
  }
  if (error.status === 428) {
    return {
      kind: "missing_precondition",
      status: 428,
      message: error.message,
    };
  }
  if (error.status === 409) {
    const conflict = moduleGuardConflictSchema.safeParse(error.details);
    if (conflict.success) {
      return {
        kind: conflict.data.code,
        code: conflict.data.code,
        message: conflict.data.message,
      };
    }
  }
  if (error.status === 422) {
    const invalid = moduleGuardInvalidSchema.safeParse(error.details);
    if (invalid.success) {
      return {
        kind: "guard_invalid",
        code: "guard_invalid",
        message: invalid.data.message,
        ...(invalid.data.reason !== undefined
          ? { reason: invalid.data.reason }
          : {}),
      };
    }
  }
  return null;
}

const normalizedWarningSchema = z
  .object({
    guardId: z.string().min(1),
    recordId: z.string().min(1).optional(),
    message: z.string().min(1),
  })
  .passthrough();

/**
 * Extracts normalized `RecordGuardWarning` entries from a record response or
 * test fixture, accepting both camelCase and wire snake_case shapes.
 */
export function recordGuardWarnings(record: {
  guardWarnings?: readonly unknown[];
}): RecordGuardWarning[] {
  const raw = record.guardWarnings;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const warnings: RecordGuardWarning[] = [];
  for (const item of raw) {
    const camel = normalizedWarningSchema.safeParse(item);
    if (camel.success) {
      warnings.push({
        guardId: camel.data.guardId,
        ...(camel.data.recordId !== undefined
          ? { recordId: camel.data.recordId }
          : {}),
        message: camel.data.message,
      });
      continue;
    }
    const wire = recordGuardWarningWireSchema.safeParse(item);
    if (wire.success) {
      warnings.push(wire.data);
    }
  }
  return warnings;
}

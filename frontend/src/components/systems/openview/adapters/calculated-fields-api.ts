import { z } from "zod";
import { ApiError, apiContractError, apiFetch } from "@/lib/api";
import { openViewReadFetch } from "./openview-access";
import {
  uuidSchema,
  type OpenViewDataSourceField,
  type OpenViewQueryFieldType,
} from "./views-schemas";

// Manager-added calculated fields (docs/specs/automations-calculated-fields.md
// section 3.2, automations-calculated-fields-ui.md section 5). These routes
// check department `manage` on the server; writes never report to the
// OpenView records.read latch.

const timestampSchema = z.iso.datetime({ offset: true });
const numericDecimalSchema = z.union([
  z.number().finite(),
  z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/),
]);
const resultTypeSchema: z.ZodType<OpenViewQueryFieldType> = z.enum([
  "text",
  "long_text",
  "email",
  "url",
  "number",
  "decimal",
  "int",
  "boolean",
  "date",
  "datetime",
  "select",
  "user",
  "calculated",
]);

const checkPreviewSchema = z
  .object({
    record_id: uuidSchema,
    value: numericDecimalSchema.nullable(),
  })
  .strict()
  .transform(({ record_id, value }) => ({
    recordId: record_id,
    value,
  }));

const checkWarningSchema = z
  .object({
    code: z.string().min(1),
    module_id: uuidSchema,
    module_name: z.string().min(1),
  })
  .strict()
  .transform(({ code, module_id, module_name }) => ({
    code,
    moduleId: module_id,
    moduleName: module_name,
  }));

const calculatedFieldCheckSchema = z
  .object({
    expression: z.string().min(1),
    kind: z.string().min(1),
    result_type: resultTypeSchema,
    preview: checkPreviewSchema.nullable().default(null),
    warnings: z.array(checkWarningSchema).default([]),
  })
  .strict()
  .transform(({ result_type, ...check }) => ({
    ...check,
    resultType: result_type,
  }));

const calculatedFieldSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1).max(150),
    type: z.literal("calculated"),
    required: z.boolean(),
    position: z.number().int().min(0),
    audit_redacted: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()),
    relationship_target_module_id: uuidSchema.nullable().optional(),
    relationship_multiple_targets: z.boolean().nullable().optional(),
    relationship_multiple_sources: z.boolean().nullable().optional(),
    added_by_department_id: uuidSchema.nullable().optional(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    deleted_at: timestampSchema.nullable().optional(),
    is_deleted: z.boolean().optional(),
    performed_by: uuidSchema.nullable().optional(),
  })
  .strict()
  .transform((field) => ({
    id: field.id,
    moduleId: field.module_id,
    name: field.name,
    type: field.type,
    required: field.required,
    position: field.position,
    config: field.config,
    addedByDepartmentId: field.added_by_department_id ?? null,
    createdAt: field.created_at,
    updatedAt: field.updated_at,
    deletedAt: field.deleted_at ?? null,
    isDeleted: field.is_deleted ?? false,
    performedBy: field.performed_by ?? null,
  }));

export type CalculatedFieldPreview = z.output<typeof checkPreviewSchema>;
export type CalculatedFieldWarning = z.output<typeof checkWarningSchema>;
export type CalculatedFieldCheck = z.output<typeof calculatedFieldCheckSchema>;
export type CalculatedField = z.output<typeof calculatedFieldSchema>;

const checkInputSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().trim().max(150).optional(),
    expression: z.string().trim().min(1).max(1000),
  })
  .strict();

const createInputSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().trim().min(1).max(150),
    expression: z.string().trim().min(1).max(1000),
  })
  .strict();

const updateInputSchema = z
  .object({
    fieldId: uuidSchema,
    updatedAt: z.string().trim().min(1),
    name: z.string().trim().min(1).max(150).optional(),
    expression: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.name === undefined && input.expression === undefined) {
      context.addIssue({
        code: "custom",
        message: "At least one of name or expression is required",
      });
    }
  });

/**
 * Validates a candidate expression on the server and computes the preview on
 * the module's first live record. Omits `name` when empty so the server does
 * not reject an empty name before the manager enters one.
 */
export async function checkCalculatedField(
  input: {
    moduleId: string;
    name?: string;
    expression: string;
    signal?: AbortSignal;
  },
  signal?: AbortSignal,
): Promise<CalculatedFieldCheck> {
  const { signal: inputSignal, ...raw } = input;
  const parsed = checkInputSchema.parse(raw);
  const body: { name?: string; expression: string } = {
    expression: parsed.expression,
  };
  if (parsed.name) body.name = parsed.name;
  return apiFetch(
    `/modules/${encodeURIComponent(parsed.moduleId)}/calculated-field-checks`,
    calculatedFieldCheckSchema,
    {
      method: "POST",
      cache: "no-store",
      signal: signal ?? inputSignal,
      body: JSON.stringify(body),
    },
  );
}

/** Creates a calculated field on a module and backfills its records. */
export async function createCalculatedField(input: {
  moduleId: string;
  name: string;
  expression: string;
}): Promise<CalculatedField> {
  const parsed = createInputSchema.parse(input);
  const field = await apiFetch(
    `/modules/${encodeURIComponent(parsed.moduleId)}/calculated-fields`,
    calculatedFieldSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        name: parsed.name,
        expression: parsed.expression,
      }),
    },
  );
  if (field.moduleId !== parsed.moduleId || field.isDeleted) {
    throw apiContractError(field);
  }
  return field;
}

/**
 * Renames or updates a calculated field's expression with `If-Match` set to
 * the `updatedAt` revision the editor read.
 */
export async function updateCalculatedField(input: {
  fieldId: string;
  updatedAt: string;
  name?: string;
  expression?: string;
}): Promise<CalculatedField> {
  const parsed = updateInputSchema.parse(input);
  const body: { name?: string; expression?: string } = {};
  if (parsed.name !== undefined) body.name = parsed.name;
  if (parsed.expression !== undefined) body.expression = parsed.expression;
  const field = await apiFetch(
    `/calculated-fields/${encodeURIComponent(parsed.fieldId)}`,
    calculatedFieldSchema,
    {
      method: "PATCH",
      cache: "no-store",
      headers: { "If-Match": parsed.updatedAt },
      body: JSON.stringify(body),
    },
  );
  if (field.id !== parsed.fieldId || field.isDeleted) {
    throw apiContractError(field);
  }
  return field;
}

/** Soft-closes a calculated field; refuses with 409 `field_in_use` when referenced. */
export async function deleteCalculatedField(fieldId: string): Promise<void> {
  const validFieldId = uuidSchema.parse(fieldId);
  await apiFetch(
    `/calculated-fields/${encodeURIComponent(validFieldId)}`,
    z.null(),
    { method: "DELETE", cache: "no-store" },
  );
}

const expressionInvalidDetailSchema = z
  .object({
    code: z.literal("expression_invalid"),
    message: z.string(),
    reason: z.string(),
    reference: z.string(),
  })
  .passthrough();

const dependentSchema = z
  .object({
    kind: z.string().min(1),
    id: uuidSchema,
    name: z.string().min(1),
  })
  .passthrough();

const fieldInUseDetailSchema = z
  .object({
    code: z.literal("field_in_use"),
    message: z.string(),
    dependents: z.array(dependentSchema),
  })
  .passthrough();

const simpleConflictDetailSchema = z
  .object({
    code: z.enum(["field_name_conflict", "limit_reached"]),
    message: z.string(),
  })
  .passthrough();

export type CalculatedExpressionErrorDetail = {
  code: "expression_invalid";
  message: string;
  reason: string;
  reference: string;
};

export type CalculatedFieldDependent = {
  kind: string;
  id: string;
  name: string;
};

export type CalculatedFieldConflict =
  | { code: "field_name_conflict" | "limit_reached"; message: string }
  | {
      code: "field_in_use";
      message: string;
      dependents: CalculatedFieldDependent[];
    };

export type CalculatedFieldRefusal =
  | ({ kind: "expression_invalid" } & CalculatedExpressionErrorDetail)
  | ({ kind: "field_name_conflict" | "limit_reached" } & {
      code: "field_name_conflict" | "limit_reached";
      message: string;
    })
  | ({ kind: "field_in_use" } & {
      code: "field_in_use";
      message: string;
      dependents: CalculatedFieldDependent[];
    })
  | { kind: "stale_field"; status: 412; message: string }
  | { kind: "missing_precondition"; status: 428; message: string };

/** Extracts a 422 `expression_invalid` refusal detail, or `null` otherwise. */
export function getCalculatedExpressionError(
  error: unknown,
): CalculatedExpressionErrorDetail | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  const parsed = expressionInvalidDetailSchema.safeParse(error.details);
  if (!parsed.success) return null;
  return {
    code: parsed.data.code,
    message: parsed.data.message,
    reason: parsed.data.reason,
    reference: parsed.data.reference,
  };
}

/** Extracts a 409 calculated-field conflict detail, or `null` otherwise. */
export function getCalculatedFieldConflict(
  error: unknown,
): CalculatedFieldConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const inUse = fieldInUseDetailSchema.safeParse(error.details);
  if (inUse.success) {
    return {
      code: inUse.data.code,
      message: inUse.data.message,
      dependents: inUse.data.dependents.map(({ kind, id, name }) => ({
        kind,
        id,
        name,
      })),
    };
  }
  const simple = simpleConflictDetailSchema.safeParse(error.details);
  if (simple.success) {
    return { code: simple.data.code, message: simple.data.message };
  }
  return null;
}

/** Classifies any calculated-field route refusal (`422`, `409`, `412`, `428`). */
export function getCalculatedFieldRefusal(
  error: unknown,
): CalculatedFieldRefusal | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 412) {
    return { kind: "stale_field", status: 412, message: error.message };
  }
  if (error.status === 428) {
    return {
      kind: "missing_precondition",
      status: 428,
      message: error.message,
    };
  }
  const expressionError = getCalculatedExpressionError(error);
  if (expressionError) {
    return { kind: "expression_invalid", ...expressionError };
  }
  const conflict = getCalculatedFieldConflict(error);
  if (!conflict) return null;
  if (conflict.code === "field_in_use") {
    return { kind: "field_in_use", ...conflict };
  }
  return { kind: conflict.code, ...conflict };
}

const fieldRevisionSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1),
    type: z.string(),
    required: z.boolean(),
    position: z.number().int().min(0),
    config: z.record(z.string(), z.unknown()),
    added_by_department_id: uuidSchema.nullable().optional(),
    updated_at: z.iso.datetime({ offset: true }),
    is_deleted: z.boolean(),
  })
  .passthrough();

/** One field with its `updatedAt`, the value the editor sends as `If-Match`. */
export async function readCalculatedFieldRevision(
  moduleId: string,
  fieldId: string,
  signal?: AbortSignal,
): Promise<OpenViewDataSourceField & { updatedAt: string }> {
  const raw = await openViewReadFetch(
    `/fields/${encodeURIComponent(uuidSchema.parse(fieldId))}`,
    fieldRevisionSchema,
    { cache: "no-store", signal },
  );
  if (raw.id !== fieldId || raw.module_id !== moduleId || raw.is_deleted) {
    throw apiContractError(raw);
  }
  return {
    id: raw.id,
    moduleId: raw.module_id,
    name: raw.name,
    type: raw.type as OpenViewDataSourceField["type"],
    required: raw.required,
    position: raw.position,
    config: raw.config,
    updatedAt: raw.updated_at,
    ...(raw.added_by_department_id !== undefined
      ? { addedByDepartmentId: raw.added_by_department_id }
      : {}),
  };
}

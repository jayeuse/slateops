import { z } from "zod";
import { ApiError, apiContractError, apiFetch } from "@/lib/api";
import {
  getCalculatedFieldConflict,
  type CalculatedFieldDependent,
} from "./calculated-fields-api";
import { openViewReadFetch } from "./openview-access";
import { listSchema, uuidSchema } from "./views-schemas";

// Manager-added in-department links (docs/specs/automations-calculated-fields.md
// section 3.3, D4, AC-5). Reads go through openViewReadFetch; writes check
// department `manage` on the server and never report to the records.read latch.

const timestampSchema = z.iso.datetime({ offset: true });

const departmentLinkSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1).max(150),
    type: z.literal("relationship"),
    required: z.boolean(),
    position: z.number().int().min(0),
    audit_redacted: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    relationship_target_module_id: uuidSchema.nullable(),
    relationship_multiple_targets: z.boolean().nullable(),
    relationship_multiple_sources: z.boolean().nullable(),
    added_by_department_id: uuidSchema.nullable().optional(),
    created_at: timestampSchema.optional(),
    updated_at: timestampSchema.optional(),
    deleted_at: timestampSchema.nullable().optional(),
    is_deleted: z.boolean(),
    performed_by: uuidSchema.nullable().optional(),
  })
  .passthrough()
  .transform((field) => ({
    id: field.id,
    moduleId: field.module_id,
    name: field.name,
    position: field.position,
    isDeleted: field.is_deleted,
    targetModuleId: field.relationship_target_module_id,
    multipleTargets: field.relationship_multiple_targets !== false,
    multipleSources: field.relationship_multiple_sources !== false,
    addedByDepartmentId: field.added_by_department_id ?? null,
  }));

const departmentModuleSchema = z
  .object({
    id: uuidSchema,
    department_id: uuidSchema,
    module_name: z.string().min(1),
    is_deleted: z.boolean().optional(),
  })
  .passthrough()
  .transform((item) => ({
    id: item.id,
    departmentId: item.department_id,
    name: item.module_name,
  }));

const createLinkInputSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().trim().min(1).max(150),
    targetModuleId: uuidSchema,
    multipleTargets: z.boolean(),
    multipleSources: z.boolean(),
  })
  .strict();

export type DepartmentLinkField = z.output<typeof departmentLinkSchema>;
export type DepartmentModuleSummary = z.output<typeof departmentModuleSchema>;

const linkConflictCodeSchema = z.enum([
  "field_name_conflict",
  "link_outside_department",
  "not_manager_link",
]);

const linkConflictSchema = z
  .object({
    code: linkConflictCodeSchema,
    message: z.string(),
  })
  .passthrough();

const selfLinkDetailSchema = z
  .object({
    code: z.literal("self_link"),
    message: z.string(),
  })
  .passthrough();

export type DepartmentLinkRefusal =
  | {
      kind:
        "field_name_conflict" | "link_outside_department" | "not_manager_link";
      code:
        "field_name_conflict" | "link_outside_department" | "not_manager_link";
      message: string;
    }
  | {
      kind: "field_in_use";
      code: "field_in_use";
      message: string;
      dependents: CalculatedFieldDependent[];
    }
  | {
      kind: "self_link";
      code: "self_link";
      message: string;
    };

/**
 * Lists active relationship fields visible to the signed-in user (one page of
 * 100, continuing up to 20 pages if more exist).
 */
export async function listDepartmentLinks(
  signal?: AbortSignal,
): Promise<DepartmentLinkField[]> {
  const items: DepartmentLinkField[] = [];
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({
      type: "relationship",
      deleted: "exclude",
      limit: "100",
      offset: String(page * 100),
    });
    const result = await openViewReadFetch(
      `/fields?${query}`,
      listSchema(departmentLinkSchema),
      { cache: "no-store", signal },
    );
    items.push(...result.items.filter((item) => !item.isDeleted));
    if (!result.pagination.hasMore) break;
  }
  return items;
}

/** Lists live modules in a department for the link target selector (spec 3.3). */
export async function listDepartmentModules(
  departmentId: string,
  signal?: AbortSignal,
): Promise<DepartmentModuleSummary[]> {
  const validDeptId = uuidSchema.parse(departmentId);
  const items: DepartmentModuleSummary[] = [];
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({
      department_id: validDeptId,
      deleted: "exclude",
      limit: "100",
      offset: String(page * 100),
    });
    const result = await openViewReadFetch(
      `/modules?${query}`,
      listSchema(departmentModuleSchema),
      { cache: "no-store", signal },
    );
    items.push(...result.items);
    if (!result.pagination.hasMore) break;
  }
  return items;
}

/** Creates an in-department link field from OpenView (D4, AC-5). */
export async function createDepartmentLink(input: {
  moduleId: string;
  name: string;
  targetModuleId: string;
  multipleTargets: boolean;
  multipleSources: boolean;
}): Promise<DepartmentLinkField> {
  const parsed = createLinkInputSchema.parse(input);
  const field = await apiFetch(
    `/modules/${encodeURIComponent(parsed.moduleId)}/links`,
    departmentLinkSchema,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        name: parsed.name,
        target_module_id: parsed.targetModuleId,
        multiple_targets: parsed.multipleTargets,
        multiple_sources: parsed.multipleSources,
      }),
    },
  );
  if (field.moduleId !== parsed.moduleId || field.isDeleted) {
    throw apiContractError(field);
  }
  return field;
}

/** Soft-closes a manager-added link; refuses bound links or in-use links. */
export async function deleteDepartmentLink(fieldId: string): Promise<void> {
  const validFieldId = uuidSchema.parse(fieldId);
  await apiFetch(`/links/${encodeURIComponent(validFieldId)}`, z.null(), {
    method: "DELETE",
    cache: "no-store",
  });
}

/** Classifies 409 / 422 refusals from the department link routes. */
export function getDepartmentLinkRefusal(
  error: unknown,
): DepartmentLinkRefusal | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 422) {
    const selfLink = selfLinkDetailSchema.safeParse(error.details);
    if (selfLink.success) {
      return {
        kind: "self_link",
        code: selfLink.data.code,
        message: selfLink.data.message,
      };
    }
    return null;
  }
  const calcConflict = getCalculatedFieldConflict(error);
  if (calcConflict?.code === "field_in_use") {
    return { kind: "field_in_use", ...calcConflict };
  }
  if (calcConflict?.code === "field_name_conflict") {
    return {
      kind: "field_name_conflict",
      code: "field_name_conflict",
      message: calcConflict.message,
    };
  }
  if (error.status === 409) {
    const parsed = linkConflictSchema.safeParse(error.details);
    if (parsed.success) {
      return {
        kind: parsed.data.code,
        code: parsed.data.code,
        message: parsed.data.message,
      };
    }
  }
  return null;
}

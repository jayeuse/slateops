import { z } from "zod";
import { apiFetch } from "@/lib/api";

// Live module fields read for the Sandbox inspector so manager-added fields
// and links (added_by_department_id !== null) appear read-only with their
// OpenView origin (D5, AC-5).

const uuidSchema = z.string().uuid();

const liveFieldSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1),
    type: z.string().min(1),
    required: z.boolean(),
    position: z.number().int().min(0),
    config: z.record(z.string(), z.unknown()).default({}),
    relationship_target_module_id: uuidSchema.nullable().optional(),
    relationship_multiple_targets: z.boolean().nullable().optional(),
    relationship_multiple_sources: z.boolean().nullable().optional(),
    added_by_department_id: uuidSchema.nullable().optional(),
    is_deleted: z.boolean().optional(),
  })
  .passthrough()
  .transform((field) => ({
    id: field.id,
    moduleId: field.module_id,
    name: field.name,
    type: field.type,
    required: field.required,
    position: field.position,
    config: field.config,
    relationshipTargetModuleId: field.relationship_target_module_id ?? null,
    relationshipMultipleTargets: field.relationship_multiple_targets ?? null,
    relationshipMultipleSources: field.relationship_multiple_sources ?? null,
    addedByDepartmentId: field.added_by_department_id ?? null,
    isDeleted: field.is_deleted ?? false,
  }));

const liveFieldListSchema = z
  .object({
    items: z.array(liveFieldSchema),
    pagination: z
      .object({
        has_more: z.boolean(),
      })
      .passthrough(),
  })
  .passthrough();

export type SandboxLiveModuleField = z.output<typeof liveFieldSchema>;

/** Lists active live fields for a bound module in the Sandbox inspector. */
export async function listSandboxLiveModuleFields(
  moduleId: string,
  signal?: AbortSignal,
): Promise<SandboxLiveModuleField[]> {
  const validModuleId = uuidSchema.parse(moduleId);
  const items: SandboxLiveModuleField[] = [];
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({
      module_id: validModuleId,
      deleted: "exclude",
      limit: "100",
      offset: String(page * 100),
    });
    const result = await apiFetch(`/fields?${query}`, liveFieldListSchema, {
      cache: "no-store",
      signal,
    });
    items.push(
      ...result.items.filter(
        (item) => item.moduleId === validModuleId && !item.isDeleted,
      ),
    );
    if (!result.pagination.has_more) break;
  }
  return items;
}

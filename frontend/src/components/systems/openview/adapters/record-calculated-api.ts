import { z } from "zod";
import { apiContractError } from "@/lib/api";
import { openViewReadFetch } from "./openview-access";
import { uuidSchema } from "./views-schemas";

// Per-record calculated explanation read (docs/specs/automations-calculated-fields.md
// section 3.5, AC-7). Requires records.read on the record and hides linked
// record titles when the caller cannot read the linked module (D9).

const operandSchema = z
  .object({
    field_id: uuidSchema,
    label: z.string(),
    value: z.unknown().default(null),
  })
  .strict()
  .transform(({ field_id, label, value }) => ({
    fieldId: field_id,
    label,
    value: value ?? null,
  }));

const linkedRecordSchema = z
  .object({
    id: uuidSchema,
    title: z.string(),
  })
  .strict();

const explanationLinkSchema = z
  .object({
    link_id: uuidSchema,
    link_name: z.string().nullable(),
    linked_module_id: uuidSchema.nullable(),
    linked_module_name: z.string().nullable(),
    function: z.string().nullable().default(null),
    aggregate_value: z.unknown().default(null),
    linked_count: z.number().int().min(0),
    can_read_linked_module: z.boolean(),
    linked_records: z.array(linkedRecordSchema).default([]),
  })
  .strict()
  .transform((link) => ({
    linkId: link.link_id,
    linkName: link.link_name ?? "",
    linkedModuleId: link.linked_module_id,
    linkedModuleName: link.linked_module_name ?? "",
    function: link.function,
    aggregateValue: link.aggregate_value ?? null,
    linkedCount: link.linked_count,
    canReadLinkedModule: link.can_read_linked_module,
    linkedRecords: link.linked_records,
  }));

const explanationSchema = z
  .object({
    operands: z.array(operandSchema).default([]),
    links: z.array(explanationLinkSchema).default([]),
  })
  .strict();

const recordCalculatedFieldSchema = z
  .object({
    field_id: uuidSchema,
    name: z.string().min(1),
    kind: z.string().min(1),
    result_type: z.string().min(1),
    value: z.unknown().default(null),
    state: z.enum(["ok", "needs_repair"]),
    repair_reason: z.string().nullable().default(null),
    explanation: explanationSchema.default({ operands: [], links: [] }),
  })
  .strict()
  .transform((field) => ({
    fieldId: field.field_id,
    name: field.name,
    kind: field.kind,
    resultType: field.result_type,
    value: field.value ?? null,
    state: field.state,
    repairReason: field.repair_reason,
    explanation: field.explanation,
  }));

const recordCalculatedResponseSchema = z
  .object({
    record_id: uuidSchema,
    fields: z.array(recordCalculatedFieldSchema).default([]),
  })
  .strict()
  .transform(({ record_id, fields }) => ({
    recordId: record_id,
    fields,
  }));

export type RecordCalculatedOperand = z.output<typeof operandSchema>;
export type RecordCalculatedLinkedRecord = z.output<typeof linkedRecordSchema>;
export type RecordCalculatedLink = z.output<typeof explanationLinkSchema>;
export type RecordCalculatedExplanation = z.output<typeof explanationSchema>;
export type RecordCalculatedField = z.output<
  typeof recordCalculatedFieldSchema
>;
export type RecordCalculatedResponse = z.output<
  typeof recordCalculatedResponseSchema
>;

/** Reads calculated values and access-aware explanations for one record. */
export async function getRecordCalculated(
  recordId: string,
  signal?: AbortSignal,
): Promise<RecordCalculatedResponse> {
  const validRecordId = uuidSchema.parse(recordId);
  const result = await openViewReadFetch(
    `/records/${encodeURIComponent(validRecordId)}/calculated`,
    recordCalculatedResponseSchema,
    { cache: "no-store", signal },
  );
  if (result.recordId !== validRecordId) {
    throw apiContractError(result);
  }
  return result;
}

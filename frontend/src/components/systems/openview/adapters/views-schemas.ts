import { z } from "zod";

import { ApiError } from "@/lib/api";

import {
  wirePaginationSchema,
  wirePaginationShape,
} from "@/lib/list-pagination-schema";

const uuidSchema = z.string().uuid();
const timestampSchema = z.iso.datetime({ offset: true });

export const recordGuardWarningWireSchema = z
  .object({
    guard_id: uuidSchema,
    record_id: uuidSchema.optional(),
    message: z.string().min(1),
  })
  .passthrough()
  .transform(({ guard_id, record_id, message }) => ({
    guardId: guard_id,
    ...(record_id !== undefined ? { recordId: record_id } : {}),
    message,
  }));

export type RecordGuardWarning = {
  guardId: string;
  recordId?: string;
  message: string;
};

/** The one list of field types that every OpenView format reads. */
const fieldTypeSchema = z.enum([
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
  // A manager-added field whose value the server computes and stores
  // separately from `data` (D6); `config.result_type` says how it reads.
  "calculated",
]);
const viewLayoutSchema = z.enum(["table", "grid"]);
/**
 * A saved View's layout as the server sends it. A stored Gallery view opens
 * as Grid (N7); any other unknown value opens as Table instead of refusing
 * the whole View (BR77).
 */
const wireViewLayoutSchema = z
  .string()
  .transform((layout) =>
    layout === "gallery"
      ? "grid"
      : viewLayoutSchema.catch("table").parse(layout),
  );

const pageRequestSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0),
  })
  .strict();
const savedViewListRequestSchema = z
  .object({
    moduleId: uuidSchema,
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0),
    deleted: z.enum(["exclude", "include", "only"]).optional(),
  })
  .strict();
/**
 * A keyset list (relationships, record history). `next_cursor` is opaque and
 * names the position after the page; on the default order, which the
 * frontend always reads, it is a string exactly when more rows exist. The
 * server accepts at most 128 characters back.
 */
const keysetPaginationSchema = z
  .object({
    ...wirePaginationShape,
    next_cursor: z.string().min(1).max(128).nullable(),
  })
  .strict()
  .refine(({ has_more, next_cursor }) => has_more === (next_cursor !== null))
  .transform(({ has_more, total_is_capped, next_cursor, ...pagination }) => ({
    ...pagination,
    hasMore: has_more,
    totalIsCapped: total_is_capped,
    nextCursor: next_cursor,
  }));

const queryFieldReferenceSchema = z
  .object({
    fieldId: uuidSchema,
    expectedType: fieldTypeSchema,
  })
  .strict();
const wireQueryFieldReferenceSchema = z
  .object({
    field_id: uuidSchema,
    expected_type: fieldTypeSchema,
  })
  .strict()
  .transform(({ field_id, expected_type }) => ({
    fieldId: field_id,
    expectedType: expected_type,
  }));

const scalarSchema = z.union([
  z.string().max(4000),
  z.boolean(),
  z.number().finite(),
]);
export const relativeDateTokenSchema = z.enum([
  "today",
  "this_week",
  "this_month",
]);
export const rangeValueSchema = z
  .object({
    min: scalarSchema.nullable(),
    max: scalarSchema.nullable(),
  })
  .strict()
  .superRefine((range, context) => {
    if (range.min === null && range.max === null) {
      context.addIssue({
        code: "custom",
        message: "Range requires at least one bound",
      });
    }
  });
export const filterOperatorSchema = z.enum([
  "eq",
  "neq",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "prefix",
  "suffix",
  "in",
  "empty",
  "not_empty",
  "blank",
  "not_blank",
  "relative_date",
  "between",
]);
export const filterValueSchema = z
  .union([
    scalarSchema,
    z.array(scalarSchema).min(1).max(100),
    rangeValueSchema,
  ])
  .nullish();

const DECIMAL_PATTERN = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
const DATE_TYPES = new Set(["date", "datetime"]);
const BETWEEN_TYPES = new Set(["number", "decimal", "int", "date", "datetime"]);

function isRangeObject(value: unknown): value is {
  min: string | number | boolean | null;
  max: string | number | boolean | null;
} {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareDecimalStrings(left: string, right: string): number {
  const parse = (raw: string) => {
    const match = DECIMAL_PATTERN.exec(raw);
    if (!match) return null;
    const [, sign, integer, frac = ""] = match;
    const trimmedFrac = frac.replace(/0+$/, "");
    const zero = integer === "0" && !trimmedFrac;
    return { negative: !zero && sign === "-", integer, frac: trimmedFrac };
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return Number.NaN;
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const order = a.negative ? -1 : 1;
  if (a.integer.length !== b.integer.length)
    return (a.integer.length < b.integer.length ? -1 : 1) * order;
  if (a.integer !== b.integer) return (a.integer < b.integer ? -1 : 1) * order;
  const len = Math.max(a.frac.length, b.frac.length);
  const af = a.frac.padEnd(len, "0");
  const bf = b.frac.padEnd(len, "0");
  return af === bf ? 0 : (af < bf ? -1 : 1) * order;
}

/** Whether the server takes this value as one end of a range. */
export function validBound(
  type: string,
  bound: string | number | boolean,
): boolean {
  if (DATE_TYPES.has(type))
    return typeof bound === "string" && z.iso.date().safeParse(bound).success;
  if (type === "int")
    return typeof bound === "number" && Number.isInteger(bound);
  if (type === "number")
    return typeof bound === "number" && Number.isFinite(bound);
  if (type === "decimal") {
    if (typeof bound !== "string" || bound.length > 58) return false;
    const match = DECIMAL_PATTERN.exec(bound);
    return (
      match !== null && match[2]!.length <= 38 && (match[3]?.length ?? 0) <= 18
    );
  }
  return false;
}

export function compareBounds(
  type: string,
  min: string | number | boolean,
  max: string | number | boolean,
): number {
  if (DATE_TYPES.has(type)) {
    const a = String(min);
    const b = String(max);
    return a === b ? 0 : a < b ? -1 : 1;
  }
  if (type === "decimal")
    return compareDecimalStrings(String(min), String(max));
  return Number(min) - Number(max);
}

const queryFilterSchema = z
  .object({
    fieldId: uuidSchema,
    expectedType: fieldTypeSchema,
    operator: filterOperatorSchema,
    value: filterValueSchema,
  })
  .strict()
  .superRefine((filter, context) => {
    const emptyOperators = new Set([
      "empty",
      "not_empty",
      "blank",
      "not_blank",
    ]);
    if (emptyOperators.has(filter.operator)) {
      if (filter.value !== undefined && filter.value !== null) {
        context.addIssue({
          code: "custom",
          message: "Empty checks do not accept a value",
        });
      }
    } else if (filter.operator === "relative_date") {
      if (!DATE_TYPES.has(filter.expectedType)) {
        context.addIssue({
          code: "custom",
          message: "Operator is unsupported for this field type",
        });
      } else if (!relativeDateTokenSchema.safeParse(filter.value).success) {
        context.addIssue({
          code: "custom",
          message: "Relative date must be today, this_week, or this_month",
        });
      }
      return;
    } else if (filter.operator === "between") {
      if (!BETWEEN_TYPES.has(filter.expectedType)) {
        context.addIssue({
          code: "custom",
          message: "Operator is unsupported for this field type",
        });
      } else if (!isRangeObject(filter.value)) {
        context.addIssue({
          code: "custom",
          message: "Between requires a range object",
        });
      } else {
        const { min, max } = filter.value;
        if (
          (min !== null && !validBound(filter.expectedType, min)) ||
          (max !== null && !validBound(filter.expectedType, max))
        ) {
          context.addIssue({
            code: "custom",
            message: "Range bound does not match the field type",
          });
        } else if (
          min !== null &&
          max !== null &&
          compareBounds(filter.expectedType, min, max) > 0
        ) {
          context.addIssue({
            code: "custom",
            message: "Range start must not exceed its end",
          });
        }
      }
      return;
    } else if (filter.value === undefined || filter.value === null) {
      context.addIssue({
        code: "custom",
        message: "Comparison requires a value",
      });
    } else if (isRangeObject(filter.value)) {
      context.addIssue({
        code: "custom",
        message: "Only between accepts a range object",
      });
    } else if ((filter.operator === "in") !== Array.isArray(filter.value)) {
      context.addIssue({
        code: "custom",
        message: "Only membership accepts a list",
      });
    }

    const basic = new Set<string>([
      "eq",
      "neq",
      "empty",
      "not_empty",
      "blank",
      "not_blank",
    ]);
    const supported = new Set(basic);
    if (["text", "long_text", "email", "url"].includes(filter.expectedType)) {
      ["contains", "prefix", "suffix"].forEach((operator) =>
        supported.add(operator),
      );
    } else if (filter.expectedType === "select") {
      ["contains", "in"].forEach((operator) => supported.add(operator));
    } else if (filter.expectedType === "user") {
      supported.add("in");
    } else if (BETWEEN_TYPES.has(filter.expectedType)) {
      ["lt", "lte", "gt", "gte"].forEach((operator) => supported.add(operator));
    }
    if (!supported.has(filter.operator)) {
      context.addIssue({
        code: "custom",
        message: "Operator is unsupported for this field type",
      });
    }
  });
const querySortSchema = queryFieldReferenceSchema.extend({
  direction: z.enum(["asc", "desc"]),
});
const queryDefinitionSchema = z
  .object({
    version: z.literal(1),
    logic: z.enum(["and", "or"]),
    columns: z.array(queryFieldReferenceSchema).max(100),
    filters: z.array(queryFilterSchema).max(10),
    sort: z.array(querySortSchema).max(3),
    deleted: z.enum(["exclude", "include", "only"]),
    search: z.string().max(240).nullable(),
    searchFields: z.array(queryFieldReferenceSchema).max(100),
  })
  .strict()
  .superRefine((definition, context) => {
    for (const fieldList of [definition.columns, definition.sort]) {
      if (
        new Set(fieldList.map(({ fieldId }) => fieldId)).size !==
        fieldList.length
      ) {
        context.addIssue({
          code: "custom",
          message: "Duplicate field references are not permitted",
        });
      }
    }
  });
const wireQueryFilterSchema = z
  .object({
    field_id: uuidSchema,
    expected_type: fieldTypeSchema,
    operator: filterOperatorSchema,
    value: filterValueSchema,
  })
  .strict()
  .transform(({ field_id, expected_type, ...filter }) => ({
    fieldId: field_id,
    expectedType: expected_type,
    ...filter,
  }))
  .pipe(queryFilterSchema);
const wireQuerySortSchema = z
  .object({
    field_id: uuidSchema,
    expected_type: fieldTypeSchema,
    direction: z.enum(["asc", "desc"]),
  })
  .strict()
  .transform(({ field_id, expected_type, direction }) => ({
    fieldId: field_id,
    expectedType: expected_type,
    direction,
  }));
const wireQueryDefinitionSchema = z
  .object({
    version: z.literal(1),
    logic: z.enum(["and", "or"]),
    columns: z.array(wireQueryFieldReferenceSchema).max(100),
    filters: z.array(wireQueryFilterSchema).max(10),
    sort: z.array(wireQuerySortSchema).max(3),
    deleted: z.enum(["exclude", "include", "only"]),
    search: z.string().max(240).nullable(),
    search_fields: z.array(wireQueryFieldReferenceSchema).max(100),
  })
  .strict()
  .transform(({ search_fields, ...definition }) => ({
    ...definition,
    searchFields: search_fields,
  }))
  .pipe(queryDefinitionSchema);

const presentationSchema = z
  .object({
    version: z.literal(1),
    layout: viewLayoutSchema,
    columnFieldIds: z.array(uuidSchema).max(20),
    pinnedFieldIds: z.array(uuidSchema).max(1),
    density: z.enum(["comfortable", "compact"]),
    wrap: z.boolean(),
    cardSize: z.enum(["comfortable", "compact"]),
    primaryFieldId: uuidSchema.nullable(),
    secondaryFieldId: uuidSchema.nullable(),
    groupByFieldId: uuidSchema.nullable(),
  })
  .strict()
  .superRefine((presentation, context) => {
    if (
      presentation.pinnedFieldIds.some(
        (fieldId) => !presentation.columnFieldIds.includes(fieldId),
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Pinned fields must also be visible columns",
      });
    }
  });
const wirePresentationSchema = z
  .object({
    version: z.literal(1),
    layout: wireViewLayoutSchema,
    column_field_ids: z.array(uuidSchema).max(20),
    pinned_field_ids: z.array(uuidSchema).max(1),
    density: z.enum(["comfortable", "compact"]),
    wrap: z.boolean(),
    card_size: z.enum(["comfortable", "compact"]),
    primary_field_id: uuidSchema.nullable(),
    secondary_field_id: uuidSchema.nullable(),
    group_by_field_id: uuidSchema.nullable(),
  })
  .strict()
  .transform(
    ({
      column_field_ids,
      pinned_field_ids,
      card_size,
      primary_field_id,
      secondary_field_id,
      group_by_field_id,
      ...presentation
    }) => ({
      ...presentation,
      columnFieldIds: column_field_ids,
      pinnedFieldIds: pinned_field_ids,
      cardSize: card_size,
      primaryFieldId: primary_field_id,
      secondaryFieldId: secondary_field_id,
      groupByFieldId: group_by_field_id,
    }),
  );

const savedViewResponseSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1).max(200),
    is_default: z.boolean(),
    definition: wireQueryDefinitionSchema,
    presentation: wirePresentationSchema,
    revision: z.number().int().min(1),
    is_deleted: z.boolean(),
    can_edit: z.boolean(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict()
  .transform((view) => ({
    id: view.id,
    moduleId: view.module_id,
    name: view.name,
    isDefault: view.is_default,
    definition: view.definition,
    presentation: view.presentation,
    revision: view.revision,
    isDeleted: view.is_deleted,
    canEdit: view.can_edit,
    createdAt: view.created_at,
    updatedAt: view.updated_at,
  }));

const dataSourceSchema = z
  .object({
    id: uuidSchema,
    name: z.string().min(1),
    department_id: uuidSchema,
    title_field_id: uuidSchema.nullable(),
  })
  .strict()
  .transform(({ id, name, department_id, title_field_id }) => ({
    id,
    name,
    departmentId: department_id,
    titleFieldId: title_field_id,
  }));
/** A field of a data source, as the frontend reads it (`fieldSchema`). */
export type OpenViewDataSourceField = {
  id: string;
  moduleId: string;
  name: string;
  type: z.infer<typeof fieldTypeSchema>;
  required: boolean;
  position: number;
  config: Record<string, unknown>;
  /**
   * The department that added this field from OpenView (D2); the key is
   * present only when the server sends it.
   */
  addedByDepartmentId?: string | null;
};

/** A record, as the frontend reads it (`recordSchema`). */
export type OpenViewRecord = {
  id: string;
  moduleId: string;
  data: Record<string, unknown>;
  /** Values of the module's calculated fields, by field id; `data` never holds a calculated key (D6). */
  calculated?: Record<string, unknown>;
  displayValues: Record<string, string>;
  /** Guard warnings for this record (D10). */
  guardWarnings?: RecordGuardWarning[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  isDeleted: boolean;
  performedBy: string | null;
};

const fieldSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    name: z.string().min(1),
    type: fieldTypeSchema,
    required: z.boolean(),
    position: z.number().int().min(0),
    config: z.record(z.string(), z.unknown()),
    // The department that added this field from OpenView (D2); absent on
    // every field a Sandbox publish owns.
    added_by_department_id: uuidSchema.nullable().optional(),
  })
  .strict()
  .transform(
    ({
      module_id,
      added_by_department_id,
      ...field
    }): OpenViewDataSourceField => ({
      ...field,
      moduleId: module_id,
      // Present only when the server sends it, so a field the Sandbox
      // publishes keeps its exact shape.
      ...(added_by_department_id !== undefined
        ? { addedByDepartmentId: added_by_department_id }
        : {}),
    }),
  );
const recordSchema = z
  .object({
    id: uuidSchema,
    module_id: uuidSchema,
    data: z.record(uuidSchema, z.unknown()),
    // Values of the module's calculated fields, by field id; `data` never
    // holds a calculated key (D6).
    calculated: z.record(uuidSchema, z.unknown()).optional(),
    display_values: z.record(uuidSchema, z.string()),
    // Guard warnings for this record (D10).
    guard_warnings: z.array(recordGuardWarningWireSchema).optional(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    deleted_at: timestampSchema.nullable(),
    is_deleted: z.boolean(),
    performed_by: uuidSchema.nullable(),
  })
  .strict()
  .transform(
    ({
      module_id,
      guard_warnings,
      display_values,
      created_at,
      updated_at,
      deleted_at,
      is_deleted,
      performed_by,
      ...record
    }): OpenViewRecord => ({
      ...record,
      moduleId: module_id,
      displayValues: display_values,
      ...(guard_warnings !== undefined
        ? { guardWarnings: guard_warnings }
        : {}),
      createdAt: created_at,
      updatedAt: updated_at,
      deletedAt: deleted_at,
      isDeleted: is_deleted,
      performedBy: performed_by,
    }),
  );

function listSchema<Item extends z.ZodType>(item: Item) {
  return z
    .object({ items: z.array(item), pagination: wirePaginationSchema })
    .strict();
}

function keysetListSchema<Item extends z.ZodType>(item: Item) {
  return z
    .object({ items: z.array(item), pagination: keysetPaginationSchema })
    .strict();
}

const dataSourceListSchema = listSchema(dataSourceSchema);
const savedViewListSchema = listSchema(savedViewResponseSchema);
const recordListSchema = listSchema(recordSchema);

const savedViewCreateSchema = z
  .object({
    moduleId: uuidSchema,
    name: z.string().min(1).max(200),
    isDefault: z.boolean().default(false),
    definition: queryDefinitionSchema,
    presentation: presentationSchema,
  })
  .strict();
const savedViewUpdateSchema = z
  .object({
    id: uuidSchema,
    revision: z.number().int().min(1),
    name: z.string().min(1).max(200).optional(),
    isDefault: z.boolean().optional(),
    definition: queryDefinitionSchema.optional(),
    presentation: presentationSchema.optional(),
  })
  .strict()
  .superRefine((update, context) => {
    if (
      update.name === undefined &&
      update.isDefault === undefined &&
      update.definition === undefined &&
      update.presentation === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "At least one change is required",
      });
    }
  });
const archiveSchema = z
  .object({ id: uuidSchema, revision: z.number().int().min(1) })
  .strict();
const restoreSchema = archiveSchema;
const recordQuerySchema = z
  .object({
    moduleId: uuidSchema,
    definition: queryDefinitionSchema,
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
  })
  .strict();

export type OpenViewQueryFieldType = z.infer<typeof fieldTypeSchema>;
export type OpenViewQueryFieldReference = z.infer<
  typeof queryFieldReferenceSchema
>;
export type OpenViewQueryFilter = z.infer<typeof queryFilterSchema>;
export type OpenViewQueryDefinition = z.infer<typeof queryDefinitionSchema>;
export type OpenViewPresentation = z.infer<typeof presentationSchema>;
export type OpenViewSavedView = z.output<typeof savedViewResponseSchema>;
export type OpenViewPage<T> = {
  items: T[];
  pagination: z.output<typeof wirePaginationSchema>;
};
export type OpenViewKeysetPage<T> = {
  items: T[];
  pagination: z.output<typeof keysetPaginationSchema>;
};
export type OpenViewDataSource = z.output<typeof dataSourceSchema>;
export type OpenViewConflict = {
  code: "stale_revision";
  message?: string;
  currentRevision?: number;
};

const staleRevisionDetailSchema = z
  .object({
    code: z.literal("stale_revision"),
    message: z.string().optional(),
    current_revision: z.number().int().min(1).optional(),
  })
  .passthrough();

/** The 409 of a save from an old copy, or null for any other error. */
export function parseStaleRevisionConflict(
  error: unknown,
): OpenViewConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const parsed = staleRevisionDetailSchema.safeParse(error.details);
  if (!parsed.success) return null;
  return {
    code: parsed.data.code,
    ...(parsed.data.message === undefined
      ? {}
      : { message: parsed.data.message }),
    ...(parsed.data.current_revision === undefined
      ? {}
      : { currentRevision: parsed.data.current_revision }),
  };
}

export {
  archiveSchema,
  dataSourceListSchema,
  fieldSchema,
  fieldTypeSchema,
  keysetListSchema,
  listSchema,
  pageRequestSchema,
  presentationSchema,
  queryDefinitionSchema,
  queryFieldReferenceSchema,
  queryFilterSchema,
  querySortSchema,
  recordListSchema,
  recordQuerySchema,
  recordSchema,
  restoreSchema,
  savedViewCreateSchema,
  savedViewListRequestSchema,
  savedViewListSchema,
  savedViewResponseSchema,
  savedViewUpdateSchema,
  wireQueryDefinitionSchema,
  wireQueryFieldReferenceSchema,
  wireQueryFilterSchema,
  wireQuerySortSchema,
  uuidSchema,
};

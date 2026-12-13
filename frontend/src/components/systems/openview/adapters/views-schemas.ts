import { z } from "zod";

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
const queryFieldTypeSchema = fieldTypeSchema;
const viewLayoutSchema = z.enum(["table", "grid", "gallery"]);
/**
 * A saved View's layout as the server sends it. Only Table, Grid and Gallery
 * remain (BR77); a value the frontend does not know opens as Table instead
 * of refusing the whole View.
 */
const wireViewLayoutSchema = z
  .string()
  .transform((layout) => viewLayoutSchema.catch("table").parse(layout));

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
const wirePaginationShape = {
  limit: z.number().int().min(1).max(100),
  offset: z.number().int().min(0),
  count: z.number().int().min(0),
  total: z.number().int().min(0),
  has_more: z.boolean(),
  total_is_capped: z.boolean(),
};
const paginationSchema = z
  .object(wirePaginationShape)
  .strict()
  .transform(({ has_more, total_is_capped, ...pagination }) => ({
    ...pagination,
    hasMore: has_more,
    totalIsCapped: total_is_capped,
  }));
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
    expectedType: queryFieldTypeSchema,
  })
  .strict();
const wireQueryFieldReferenceSchema = z
  .object({
    field_id: uuidSchema,
    expected_type: queryFieldTypeSchema,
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
const queryFilterSchema = z
  .object({
    fieldId: uuidSchema,
    expectedType: queryFieldTypeSchema,
    operator: z.enum([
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
    ]),
    value: z
      .union([scalarSchema, z.array(scalarSchema).min(1).max(100)])
      .nullish(),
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
    } else if (filter.value === undefined || filter.value === null) {
      context.addIssue({
        code: "custom",
        message: "Comparison requires a value",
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
    } else if (
      ["number", "decimal", "int", "date", "datetime"].includes(
        filter.expectedType,
      )
    ) {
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
    expected_type: queryFieldTypeSchema,
    operator: z.enum([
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
    ]),
    value: z
      .union([scalarSchema, z.array(scalarSchema).min(1).max(100)])
      .nullish(),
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
    expected_type: queryFieldTypeSchema,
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
    .object({ items: z.array(item), pagination: paginationSchema })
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

export type OpenViewQueryFieldType = z.infer<typeof queryFieldTypeSchema>;
export type OpenViewQueryFieldReference = z.infer<
  typeof queryFieldReferenceSchema
>;
export type OpenViewQueryFilter = z.infer<typeof queryFilterSchema>;
export type OpenViewQueryDefinition = z.infer<typeof queryDefinitionSchema>;
export type OpenViewPresentation = z.infer<typeof presentationSchema>;
export type OpenViewSavedView = z.output<typeof savedViewResponseSchema>;
export type OpenViewPage<T> = {
  items: T[];
  pagination: z.output<typeof paginationSchema>;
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

export {
  archiveSchema,
  dataSourceListSchema,
  fieldSchema,
  keysetListSchema,
  listSchema,
  pageRequestSchema,
  presentationSchema,
  queryDefinitionSchema,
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
  uuidSchema,
};

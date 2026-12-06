import type {
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
  OpenViewQueryFieldType,
} from "../adapters/views-api";
import { openViewEffectiveFieldType } from "./record-display";

export const MAX_VISIBLE_COLUMNS = 20;

/** Maps a field to its query column reference using its effective server type. */
export function calculatedColumnDefinition(
  field: Pick<OpenViewDataSourceField, "id" | "type" | "config">,
): { fieldId: string; expectedType: OpenViewQueryFieldType } {
  return {
    fieldId: field.id,
    expectedType: openViewEffectiveFieldType(field),
  };
}

/**
 * Appends `{ fieldId, expectedType }` to `definition.columns` when absent so
 * record queries include the newly created calculated field.
 */
export function appendCalculatedColumnToDefinition(
  definition: OpenViewQueryDefinition,
  field: Pick<OpenViewDataSourceField, "id" | "type" | "config">,
): OpenViewQueryDefinition {
  if (definition.columns.some((column) => column.fieldId === field.id)) {
    return definition;
  }
  return {
    ...definition,
    columns: [...definition.columns, calculatedColumnDefinition(field)],
  };
}

/**
 * Computes whether showing `fieldId` hits the 20-column cap and returns the
 * status message and query column entry for the after-create workspace flow.
 */
export function afterCreateColumnOutcome({
  field,
  columnFieldIds,
  visibleFieldIds,
}: {
  field: Pick<OpenViewDataSourceField, "id" | "name" | "type" | "config">;
  columnFieldIds: readonly string[];
  visibleFieldIds: readonly string[];
}): {
  atColumnLimit: boolean;
  statusMessage: string | null;
  column: { fieldId: string; expectedType: OpenViewQueryFieldType };
} {
  const effectiveIds = columnFieldIds.length ? columnFieldIds : visibleFieldIds;
  const atColumnLimit =
    !effectiveIds.includes(field.id) &&
    effectiveIds.length >= MAX_VISIBLE_COLUMNS;
  return {
    atColumnLimit,
    statusMessage: atColumnLimit
      ? `${field.name} added. Show it from Columns.`
      : null,
    column: calculatedColumnDefinition(field),
  };
}

/**
 * Resolves the visible display fields for a view, omitting any field IDs that
 * are no longer present in active module fields or `definition.columns`.
 */
export function resolveDisplayFields(
  fields: readonly OpenViewDataSourceField[],
  definitionColumns: OpenViewQueryDefinition["columns"],
  columnFieldIds: readonly string[],
): OpenViewDataSourceField[] {
  const queryFieldIds = new Set(
    definitionColumns.map(({ fieldId }) => fieldId),
  );
  return columnFieldIds.flatMap((fieldId) => {
    const field = fields.find(
      (candidate) => candidate.id === fieldId && queryFieldIds.has(fieldId),
    );
    return field ? [field] : [];
  });
}

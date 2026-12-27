import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";

/** The stored field types a calculated field's `result_type` may name. */
const RESULT_TYPES: ReadonlySet<
  Exclude<OpenViewDataSourceField["type"], "calculated">
> = new Set([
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
]);

/** Whether a value names a stored field type a `result_type` may take. */
function isResultType(
  value: unknown,
): value is Exclude<OpenViewDataSourceField["type"], "calculated"> {
  return (
    typeof value === "string" &&
    RESULT_TYPES.has(
      value as Exclude<OpenViewDataSourceField["type"], "calculated">,
    )
  );
}

/**
 * The type a field's value follows: a calculated field reads as its
 * `config.result_type`, every stored field as its own type (D6). The server
 * compares this effective type, so it is what a view column, sort or filter
 * sends as `expectedType`, and what formats a value.
 */
export function openViewEffectiveFieldType(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): OpenViewDataSourceField["type"] {
  if (field.type !== "calculated") return field.type;
  return isResultType(field.config.result_type)
    ? field.config.result_type
    : "text";
}

/** The types whose values are numbers, for a field's effective type. */
export const NUMERIC_TYPES: ReadonlySet<string> = new Set([
  "number",
  "decimal",
  "int",
]);

/** Whether a calculated field's inputs closed, so it shows no value (D16). */
export function isCalculatedInRepair(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  if (field.type !== "calculated") return false;
  return field.config.repair !== null && field.config.repair !== undefined;
}

/** Present read-authorized labels while keeping stable IDs in record data. */
export function openViewRecordFieldValue(
  record: Pick<OpenViewRecord, "id" | "data" | "displayValues" | "calculated">,
  field: Pick<OpenViewDataSourceField, "id" | "type" | "config">,
): unknown {
  if (field.type === "calculated") {
    // A field in repair shows no value, and `data` never holds the key (D6).
    if (isCalculatedInRepair(field)) return undefined;
    const raw = record.calculated?.[field.id];
    if (raw === null || raw === undefined || raw === "") return raw;
    const label = record.displayValues[field.id];
    if (typeof label === "string" && label.trim()) return label;
    const resultType = openViewEffectiveFieldType(field);
    if (resultType === "user") return "Unavailable user";
    if (resultType === "select") return "Unavailable option";
    return raw;
  }
  const raw = record.data[field.id];
  if (raw === null || raw === undefined || raw === "") return raw;
  const label = record.displayValues[field.id];
  if (typeof label === "string" && label.trim()) return label;
  if (field.type === "user") return "Unavailable user";
  if (field.type === "select") return "Unavailable option";
  return raw;
}

/** A short name for a record: its title field's value, or its ID. */
export function openViewRecordTitle(
  record: Pick<OpenViewRecord, "id" | "data" | "displayValues">,
  titleFieldId: string | null | undefined,
): string {
  if (titleFieldId) {
    const label = record.displayValues[titleFieldId];
    if (typeof label === "string" && label.trim()) return label;
    const raw = record.data[titleFieldId];
    if (typeof raw === "string" && raw.trim()) return raw;
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  }
  return `Record ${record.id.slice(0, 8)}`;
}

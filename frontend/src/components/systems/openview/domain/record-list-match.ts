import type {
  OpenViewQueryDefinition,
  OpenViewQueryFilter,
  OpenViewRecord,
} from "../adapters/views-api";
import type { OpenViewGroupSelector } from "../adapters/analytics-api";
import { isFilterApplied } from "./server-view-draft";

const TEXT_TYPES: readonly string[] = ["text", "long_text", "email", "url"];
/** Types whose stored value is the exact value a condition or group names. */
const EXACT_TYPES: readonly string[] = [...TEXT_TYPES, "select", "boolean"];

function fold(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

/** Equal as stored; null when only the server's normal form can tell. */
function sameValue(value: unknown, expected: unknown): boolean | null {
  if (value === expected) return true;
  return fold(value) === fold(expected) ? null : false;
}

/**
 * Whether a stored value meets one condition, as far as the browser can tell.
 * The server owns the rules for people ("me"), dates, numbers, and choice
 * labels, so those give null: not certain.
 */
function meetsCondition(
  value: unknown,
  filter: OpenViewQueryFilter,
): boolean | null {
  const missing = value === null || value === undefined;
  const spaces = typeof value === "string" && value.trim() === "";
  switch (filter.operator) {
    case "empty":
      return missing;
    case "not_empty":
      return !missing;
    case "blank":
      return missing ? true : spaces ? null : false;
    case "not_blank":
      return missing ? false : spaces ? null : true;
  }
  // No comparison matches a missing value.
  if (missing) return false;
  const expected = filter.value;
  if (EXACT_TYPES.includes(filter.expectedType)) {
    if (filter.operator === "eq") return sameValue(value, expected);
    if (filter.operator === "neq") {
      const same = sameValue(value, expected);
      return same === null ? null : !same;
    }
    if (filter.operator === "in" && Array.isArray(expected)) {
      const results = (expected as unknown[]).map((item) =>
        sameValue(value, item),
      );
      if (results.includes(true)) return true;
      return results.includes(null) ? null : false;
    }
  }
  if (
    TEXT_TYPES.includes(filter.expectedType) &&
    typeof value === "string" &&
    typeof expected === "string"
  ) {
    // The server ignores letter case here.
    const text = value.toLowerCase();
    const part = expected.toLowerCase();
    if (filter.operator === "contains") return text.includes(part);
    if (filter.operator === "prefix") return text.startsWith(part);
    if (filter.operator === "suffix") return text.endsWith(part);
  }
  return null;
}

/**
 * Whether a changed record stays in the applied list. It leaves only when it
 * certainly no longer matches; any doubt keeps the row until the next read.
 */
export function recordStaysInList(
  record: Pick<OpenViewRecord, "data" | "isDeleted">,
  definition: OpenViewQueryDefinition,
): boolean {
  if (definition.deleted === "exclude" && record.isDeleted) return false;
  if (definition.deleted === "only" && !record.isDeleted) return false;
  const filters = definition.filters.filter(isFilterApplied);
  if (filters.length === 0) return true;
  const results = filters.map((filter) => {
    // A row holds only the view's columns: an absent value is an empty one
    // only for a field that the view reads.
    const known =
      filter.fieldId in record.data ||
      definition.columns.some((column) => column.fieldId === filter.fieldId);
    return known ? meetsCondition(record.data[filter.fieldId], filter) : null;
  });
  return definition.logic === "and"
    ? !results.includes(false)
    : results.some((result) => result !== false);
}

/** Whether a saved record is still in the chosen group; doubt keeps it. */
export function recordStaysInGroup(
  saved: Pick<OpenViewRecord, "data">,
  previous: Pick<OpenViewRecord, "data"> | undefined,
  groupBy: { fieldId: string; expectedType: string },
  selected: OpenViewGroupSelector,
): boolean {
  const value = saved.data[groupBy.fieldId] ?? null;
  if (value === null || selected.kind === "unspecified")
    return value === null && selected.kind === "unspecified";
  if (String(value) === selected.value) return true;
  if (EXACT_TYPES.includes(groupBy.expectedType)) return false;
  // Another type can write one value in two ways: compare with the row.
  return !(
    previous &&
    groupBy.fieldId in previous.data &&
    previous.data[groupBy.fieldId] !== value
  );
}

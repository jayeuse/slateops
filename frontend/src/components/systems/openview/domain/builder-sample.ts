import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  openViewEffectiveFieldType,
  openViewRecordFieldValue,
} from "./record-display";
import { selectOptions } from "./record-form";
import type { GuardConditionDraft } from "./guard-words";

/** One line of the sample record a builder shows. */
export type SampleRow = {
  fieldId: string;
  name: string;
  type: OpenViewDataSourceField["type"];
  /** The value the builder works on (a select reads as its option id). */
  value: unknown;
  /** What a person reads. */
  text: string;
  /** True when the value was made up because the module has no record. */
  sample: boolean;
};

const SKIPPED = new Set(["relationship", "file"]);

function madeUpValue(field: OpenViewDataSourceField, today: string): unknown {
  switch (openViewEffectiveFieldType(field)) {
    case "number":
    case "decimal":
    case "int":
      return 25000;
    case "boolean":
      return true;
    case "date":
      return today;
    case "datetime":
      return `${today}T09:00:00Z`;
    case "select":
      return selectOptions(field)[0]?.id ?? null;
    case "user":
      return null;
    case "email":
      return "name@example.com";
    default:
      return field.name;
  }
}

/** A number as a person reads it: digits grouped, no currency invented. */
export function sampleText(value: unknown): string {
  if (typeof value === "number")
    return Number.isFinite(value) ? value.toLocaleString("en-US") : "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value.trim() === "" ? "—" : value;
  return "—";
}

/**
 * The sample record: the first real record the person can read, field by
 * field, or values made up from the field types when the module has none.
 */
export function buildSampleRows(
  fields: readonly OpenViewDataSourceField[],
  record: OpenViewRecord | null,
  today: string,
): SampleRow[] {
  return fields
    .filter((field) => !SKIPPED.has(field.type as string))
    .map((field) => {
      const sample = record === null;
      const value = sample
        ? madeUpValue(field, today)
        : (record.data[field.id] ?? record.calculated?.[field.id] ?? null);
      const shown = sample ? value : openViewRecordFieldValue(record, field);
      const label =
        record && typeof record.displayValues[field.id] === "string"
          ? record.displayValues[field.id]
          : null;
      const optionLabel =
        sample && field.type === "select"
          ? (selectOptions(field).find((option) => option.id === value)
              ?.label ?? null)
          : null;
      return {
        fieldId: field.id,
        name: field.name,
        type: field.type,
        value,
        text: label ?? optionLabel ?? sampleText(shown),
        sample,
      };
    });
}

/** The values by field id, for the check preview. */
export function sampleValues(
  rows: readonly SampleRow[],
): Record<string, unknown> {
  return Object.fromEntries(rows.map((row) => [row.fieldId, row.value]));
}

/**
 * Changes the first condition's field on the sample so the check fires or
 * passes, for "Show a record that passes / fails". Only a number compared with
 * a number, or an equals on a literal, can be moved; anything else is returned
 * unchanged.
 */
export function sampleForVerdict(
  values: Readonly<Record<string, unknown>>,
  condition: GuardConditionDraft | undefined,
  want: "fires" | "passes",
  field?: OpenViewDataSourceField,
): Record<string, unknown> {
  const next = { ...values };
  if (!condition || condition.rightMode !== "literal" || !condition.leftFieldId)
    return next;
  const limit = Number(condition.rightLiteral);
  const numeric =
    condition.rightLiteral.trim() !== "" && Number.isFinite(limit);
  const fieldId = condition.leftFieldId;
  const fires = want === "fires";
  if (numeric) {
    const step = Math.max(1, Math.abs(limit) * 0.2);
    const above = limit + step;
    const below = limit - step;
    const table: Record<string, number | undefined> = {
      ">": fires ? above : below,
      ">=": fires ? limit : below,
      "<": fires ? below : above,
      "<=": fires ? limit : above,
      "=": fires ? limit : above,
      "!=": fires ? above : limit,
    };
    const picked = table[condition.operator];
    if (picked !== undefined) next[fieldId] = Math.round(picked);
    return next;
  }
  if (condition.operator === "=" || condition.operator === "!=") {
    const equal = (condition.operator === "=") === fires;
    const other = field
      ? selectOptions(field).find(
          (option) => option.id !== condition.rightLiteral,
        )?.id
      : undefined;
    next[fieldId] = equal
      ? condition.rightLiteral
      : (other ?? `${condition.rightLiteral} (other)`);
    return next;
  }
  if (condition.operator === "empty" || condition.operator === "not_empty") {
    const empty = (condition.operator === "empty") === fires;
    next[fieldId] = empty ? null : "Filled";
  }
  return next;
}

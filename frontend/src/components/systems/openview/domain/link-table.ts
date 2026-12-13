/** Most records one "Link N records" press may save. */
export const LINK_BATCH_LIMIT = 50;

/** Columns shown after the title in the link tables. */
export const LINK_EXTRA_COLUMNS = 3;

/** Field types a person reads as a plain cell; the rest stay out of the table. */
const CELL_TYPES: ReadonlySet<string> = new Set([
  "text",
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

/**
 * The fields to show after the title: the first few readable, non-title
 * fields in field order.
 */
export function linkExtraFields<T extends { id: string; type: string }>(
  fields: readonly T[],
  titleFieldId: string | null | undefined,
): T[] {
  return fields
    .filter((field) => field.id !== titleFieldId && CELL_TYPES.has(field.type))
    .slice(0, LINK_EXTRA_COLUMNS);
}

/** A table cell's text for a stored value; an empty value reads as a dash. */
export function linkCellText(value: unknown): string {
  if (typeof value === "string") return value.trim() || "—";
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return "—";
}

/** The ids still to link, in the order they were picked. */
export function linkQueue(
  picked: readonly string[],
  alreadyLinked: ReadonlySet<string>,
): string[] {
  return picked.filter((id) => !alreadyLinked.has(id));
}

/** The message that follows a run of links that stopped early. */
export function linkStopMessage(input: {
  saved: number;
  total: number;
  title: string;
  reason: string | null;
}): string {
  const head = `Linked ${input.saved} of ${input.total}.`;
  return input.reason
    ? `${head} ${input.title} could not be linked: ${input.reason}`
    : `${head} Stopped at ${input.title}.`;
}

/** The message after every picked record linked. */
export function linkDoneMessage(count: number, fieldName: string): string {
  return count === 1
    ? `Linked in ${fieldName}.`
    : `Linked ${count} records in ${fieldName}.`;
}

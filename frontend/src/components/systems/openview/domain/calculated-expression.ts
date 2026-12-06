import {
  getCalculatedExpressionError,
  type CalculatedExpressionErrorDetail,
} from "../adapters/calculated-fields-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";

// Pure helpers for the calculated-field editor (docs/specs/automations-calculated-fields-ui.md
// section 2). The stored form uses `{f:<uuid>}` with "." as the decimal mark;
// the editor shows `{Name}` (or `{Removed field}` for missing ids) and sends
// typed text directly to the server.

export const REMOVED_FIELD_NAME = "Removed field";

const NUMERIC_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set(["number", "decimal", "int"]);

export type CalculatedFieldLike = Pick<
  OpenViewDataSourceField,
  "id" | "name" | "type" | "config"
> & { isDeleted?: boolean };

export type RefusalMarkResult = {
  names: string[];
  message: string;
};

/**
 * Maps a stored calculated-field expression (`{f:<uuid>}`) into the editor
 * form (`{Name}`), replacing unknown field ids with `{Removed field}`. Keeps
 * `.` as the decimal mark and leaves `,` separators unchanged.
 */
export function calculatedEditorExpression(
  stored: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
): string {
  const names = new Map(
    fields.map((field) => [field.id.toLowerCase(), field.name]),
  );
  let out = "";
  let index = 0;
  while (index < stored.length) {
    const char = stored[index];
    if (char === "{") {
      const end = stored.indexOf("}", index);
      if (end < 0) return out + stored.slice(index);
      const token = stored.slice(index + 1, end);
      if (token.startsWith("f:")) {
        const id = token.slice(2).trim().toLowerCase();
        out += `{${names.get(id) ?? REMOVED_FIELD_NAME}}`;
      } else {
        out += `{${token}}`;
      }
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * Returns only the live operands accepted by the calculated-field route:
 * `number`, `decimal`, `int`, and live formula calculated fields with no
 * pending repair (`config.kind === "formula" && config.repair === null`),
 * excluding `selfId`.
 */
export function operandOptions<F extends CalculatedFieldLike>(
  fields: readonly F[],
  selfId?: string,
): F[] {
  return fields.filter((field) => {
    if (field.isDeleted === true) return false;
    if (selfId !== undefined && field.id === selfId) return false;
    if (NUMERIC_OPERAND_TYPES.has(field.type)) return true;
    return (
      field.type === "calculated" &&
      field.config.kind === "formula" &&
      field.config.repair === null
    );
  });
}

function asExpressionDetail(
  error: unknown,
): CalculatedExpressionErrorDetail | null {
  const fromApi = getCalculatedExpressionError(error);
  if (fromApi) return fromApi;
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as Record<string, unknown>;
  if (candidate.code !== undefined && candidate.code !== "expression_invalid") {
    return null;
  }
  if (
    typeof candidate.reason === "string" &&
    typeof candidate.reference === "string" &&
    typeof candidate.message === "string"
  ) {
    return {
      code: "expression_invalid",
      reason: candidate.reason,
      reference: candidate.reference,
      message: candidate.message,
    };
  }
  return null;
}

function bracedNamesFromMessage(message: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of message.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || seen.has(folded)) continue;
    seen.add(folded);
    names.push(name);
  }
  return names;
}

function bracedNamesFromText(text: string, message: string): string[] {
  const lowerMessage = message.toLowerCase();
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || !lowerMessage.includes(folded) || seen.has(folded)) {
      continue;
    }
    seen.add(folded);
    names.push(name);
  }
  return names;
}

/**
 * Maps a 422 `expression_invalid` refusal to the typed field names to highlight
 * and the refusal message (spec section 2 "Refusal marking"). Returns `null`
 * when the error is not an `expression_invalid` refusal.
 */
export function refusalMarks(
  error: unknown,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
  text?: string,
): RefusalMarkResult | null {
  const detail = asExpressionDetail(error);
  if (!detail) return null;

  const { reason, reference, message } = detail;
  if (reason === "not_numeric" || reason === "unknown_column") {
    if (reference.startsWith("f:")) {
      const targetId = reference.slice(2).trim().toLowerCase();
      const field = fields.find((item) => item.id.toLowerCase() === targetId);
      return { names: field ? [field.name] : [], message };
    }
    if (reason === "unknown_column" && reference === "") {
      return {
        names:
          text !== undefined
            ? bracedNamesFromText(text, message)
            : bracedNamesFromMessage(message),
        message,
      };
    }
  }

  return { names: [], message };
}

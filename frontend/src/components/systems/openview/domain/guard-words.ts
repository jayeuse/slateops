import type {
  GuardCondition,
  GuardOperator,
  ModuleGuard,
} from "../adapters/guards-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";

const FIELD_REF_RE = /^\{f:([0-9a-f-]{36})\}$/i;
const ANY_FIELD_REF_RE = /\{f:([0-9a-f-]{36})\}/gi;
const NUMERIC_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "number",
  "decimal",
  "int",
]);
const TEXT_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "text",
  "long_text",
  "email",
  "url",
]);
const ORDER_INCOMPATIBLE_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "boolean",
  "select",
  "user",
]);

export const ALL_GUARD_OPERATORS: readonly GuardOperator[] = [
  "<",
  "<=",
  "=",
  "!=",
  ">",
  ">=",
  "empty",
  "not_empty",
];

export const UNORDERED_GUARD_OPERATORS: readonly GuardOperator[] = [
  "=",
  "!=",
  "empty",
  "not_empty",
];

export const GUARD_OPERATOR_LABELS: Record<GuardOperator, string> = {
  "<": "is less than (<)",
  "<=": "is at most (<=)",
  "=": "equals (=)",
  "!=": "does not equal (!=)",
  ">": "is greater than (>)",
  ">=": "is at least (>=)",
  empty: "is empty",
  not_empty: "is not empty",
};

/** Whether a calculated field is currently flagged as Needs repair. */
export function isCalculatedFieldInRepair(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  return (
    field.type === "calculated" &&
    field.config.repair !== null &&
    field.config.repair !== undefined &&
    field.config.repair !== false
  );
}

/** Live module fields that may appear in a guard condition (excludes repaired calculated fields and links). */
export function isGuardConditionField(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  if ((field.type as string) === "relationship") return false;
  return !isCalculatedFieldInRepair(field);
}

/** Writable module fields that `required_when` may require. */
export function isGuardRequiredTargetField(
  field: Pick<OpenViewDataSourceField, "type">,
): boolean {
  return (
    field.type !== "calculated" && (field.type as string) !== "relationship"
  );
}

/** Operators allowed for a left-hand field's effective type (matches `guards/service.py`). */
export function guardOperatorsForType(
  fieldType: OpenViewDataSourceField["type"],
): readonly GuardOperator[] {
  return ORDER_INCOMPATIBLE_TYPES.has(fieldType)
    ? UNORDERED_GUARD_OPERATORS
    : ALL_GUARD_OPERATORS;
}

/** Whether two effective field types can be compared to each other in a guard condition. */
export function areGuardTypesCompatible(
  leftType: OpenViewDataSourceField["type"],
  rightType: OpenViewDataSourceField["type"],
): boolean {
  if (NUMERIC_TYPES.has(leftType) && NUMERIC_TYPES.has(rightType)) return true;
  if (TEXT_TYPES.has(leftType) && TEXT_TYPES.has(rightType)) return true;
  return leftType === rightType;
}

/** Fields on the module compatible with `leftField` for field-to-field comparisons. */
export function compatibleCompareFields(
  leftField: Pick<OpenViewDataSourceField, "type" | "config"> | undefined,
  allFields: readonly OpenViewDataSourceField[],
): OpenViewDataSourceField[] {
  const candidates = allFields.filter(isGuardConditionField);
  if (!leftField) return candidates;
  const leftType = openViewEffectiveFieldType(leftField);
  return candidates.filter((candidate) =>
    areGuardTypesCompatible(leftType, openViewEffectiveFieldType(candidate)),
  );
}

function fieldNameById(
  fieldId: string,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const match = allFields.find(
    (field) => field.id.toLowerCase() === fieldId.toLowerCase(),
  );
  return match ? match.name : "Removed field";
}

function formatExprWords(
  expr: string,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const single = FIELD_REF_RE.exec(expr.trim());
  if (single) {
    return fieldNameById(single[1]!, allFields);
  }
  return expr.replace(ANY_FIELD_REF_RE, (_whole, id: string) =>
    fieldNameById(id, allFields),
  );
}

function formatLiteralWords(
  value: unknown,
  leftField: OpenViewDataSourceField | undefined,
): string {
  if (value === null || value === undefined) return "blank";
  if (leftField) {
    const effective = openViewEffectiveFieldType(leftField);
    if (effective === "select" && typeof value === "string") {
      const option = selectOptions(leftField).find((opt) => opt.id === value);
      if (option) return option.label;
    }
    if (effective === "boolean" && typeof value === "boolean") {
      return value ? "On" : "Off";
    }
  }
  return String(value);
}

function formatSingleCondition(
  condition: GuardCondition,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const leftMatch = FIELD_REF_RE.exec(condition.left.trim());
  const leftField = leftMatch
    ? allFields.find(
        (field) => field.id.toLowerCase() === leftMatch[1]!.toLowerCase(),
      )
    : undefined;
  const leftText = formatExprWords(condition.left, allFields);

  if (condition.operator === "empty") return `${leftText} is empty`;
  if (condition.operator === "not_empty") return `${leftText} is not empty`;

  let rightText = "";
  if (typeof condition.right === "string") {
    rightText = formatExprWords(condition.right, allFields);
  } else if (
    condition.right !== null &&
    typeof condition.right === "object" &&
    "literal" in condition.right
  ) {
    rightText = formatLiteralWords(condition.right.literal, leftField);
  }
  return rightText
    ? `${leftText} ${condition.operator} ${rightText}`
    : `${leftText} ${condition.operator}`;
}

/** One-line plain-language summary of a guard's rule for the Automations list. */
export function guardConditionSummary(
  guard: Pick<ModuleGuard, "kind" | "match" | "conditions" | "requiredFieldId">,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const joiner = guard.match === "any" ? " or " : " and ";
  const conditionsText = guard.conditions
    .map((condition) => formatSingleCondition(condition, allFields))
    .join(joiner);
  if (guard.kind === "required_when") {
    const requiredName = guard.requiredFieldId
      ? fieldNameById(guard.requiredFieldId, allFields)
      : "Field";
    return conditionsText
      ? `${requiredName} required when ${conditionsText}`
      : `${requiredName} required`;
  }
  return conditionsText;
}

export type GuardConditionDraft = {
  id: string;
  leftFieldId: string;
  /** Preserves a non-single-field expression from the server until replaced. */
  rawLeft?: string;
  operator: GuardOperator;
  rightMode: "literal" | "field";
  rightLiteral: string;
  rightFieldId: string;
};

/** Converts a stored wire condition into editor draft state. */
export function conditionDraftFromWire(
  condition: GuardCondition,
  allFields: readonly OpenViewDataSourceField[],
  draftId = "cond-0",
): GuardConditionDraft {
  const leftMatch = FIELD_REF_RE.exec(condition.left.trim());
  const leftFieldId = leftMatch ? leftMatch[1]! : "";
  const rawLeft = leftMatch ? undefined : condition.left;

  let rightMode: "literal" | "field" = "literal";
  let rightLiteral = "";
  let rightFieldId = "";

  if (typeof condition.right === "string") {
    const rightMatch = FIELD_REF_RE.exec(condition.right.trim());
    if (rightMatch) {
      rightMode = "field";
      rightFieldId = rightMatch[1]!;
    } else {
      rightMode = "literal";
      rightLiteral = condition.right;
    }
  } else if (
    condition.right !== null &&
    typeof condition.right === "object" &&
    "literal" in condition.right
  ) {
    const lit = condition.right.literal;
    rightLiteral = lit === null || lit === undefined ? "" : String(lit);
  }

  // Ensure boolean fields start with a valid "true"/"false" when coming from wire
  const leftField = leftFieldId
    ? allFields.find((f) => f.id === leftFieldId)
    : undefined;
  if (
    leftField &&
    openViewEffectiveFieldType(leftField) === "boolean" &&
    rightMode === "literal" &&
    rightLiteral === ""
  ) {
    rightLiteral = "true";
  }

  return {
    id: draftId,
    leftFieldId,
    ...(rawLeft !== undefined ? { rawLeft } : {}),
    operator: condition.operator,
    rightMode,
    rightLiteral,
    rightFieldId,
  };
}

export type ConditionSerializeResult =
  { ok: true; condition: GuardCondition } | { ok: false; error: string };

const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

/** Validates and converts one editor condition draft back to the wire format. */
export function conditionWireFromDraft(
  draft: GuardConditionDraft,
  allFields: readonly OpenViewDataSourceField[],
): ConditionSerializeResult {
  const leftField = draft.leftFieldId
    ? allFields.find((field) => field.id === draft.leftFieldId)
    : undefined;
  const left = draft.leftFieldId
    ? `{f:${draft.leftFieldId}}`
    : (draft.rawLeft?.trim() ?? "");

  if (!left) {
    return { ok: false, error: "Choose a field for each condition." };
  }

  if (draft.operator === "empty" || draft.operator === "not_empty") {
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: null },
    };
  }

  if (draft.rightMode === "field") {
    if (!draft.rightFieldId) {
      return { ok: false, error: "Choose a field to compare against." };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: `{f:${draft.rightFieldId}}`,
      },
    };
  }

  const trimmed = draft.rightLiteral.trim();
  const effective = leftField
    ? openViewEffectiveFieldType(leftField)
    : "decimal";

  if (effective === "number") {
    if (!trimmed) return { ok: false, error: "Enter a numeric value." };
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: "Enter a valid number." };
    }
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: { literal: parsed } },
    };
  }

  if (effective === "int") {
    if (!trimmed) return { ok: false, error: "Enter a whole number." };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return { ok: false, error: "Enter a whole number." };
    }
    return {
      ok: true,
      condition: { left, operator: draft.operator, right: { literal: parsed } },
    };
  }

  if (effective === "decimal") {
    if (!trimmed || !DECIMAL_RE.test(trimmed)) {
      return {
        ok: false,
        error: "Enter a decimal number, such as 0 or 12.50.",
      };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed },
      },
    };
  }

  if (effective === "boolean") {
    if (trimmed !== "true" && trimmed !== "false") {
      return { ok: false, error: "Choose true or false." };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed === "true" },
      },
    };
  }

  if (effective === "select" || effective === "user") {
    if (!trimmed) {
      return {
        ok: false,
        error:
          effective === "select" ? "Choose an option." : "Enter a user ID.",
      };
    }
    return {
      ok: true,
      condition: {
        left,
        operator: draft.operator,
        right: { literal: trimmed },
      },
    };
  }

  if (!trimmed) {
    return { ok: false, error: "Enter a value or use is empty." };
  }

  return {
    ok: true,
    condition: {
      left,
      operator: draft.operator,
      right: {
        literal: TEXT_TYPES.has(effective) ? draft.rightLiteral : trimmed,
      },
    },
  };
}

/** Places a server 422 `guard_invalid` message next to the field it names. */
export function guardDraftErrorTarget(
  message: string,
): "requiredField" | "conditions" | "form" {
  const lower = message.toLowerCase();
  if (lower.includes("required_field_id") || lower.includes("required field")) {
    return "requiredField";
  }
  if (
    lower.includes("condition") ||
    lower.includes("operator") ||
    lower.includes("literal") ||
    lower.includes("operand") ||
    lower.includes("needs repair") ||
    lower.includes("right-hand") ||
    lower.includes("left side")
  ) {
    return "conditions";
  }
  return "form";
}

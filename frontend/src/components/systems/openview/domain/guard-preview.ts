import type { GuardKind, GuardMatch } from "../adapters/guards-api";
import type { GuardConditionDraft } from "./guard-words";

/** What a check does to the sample record. "unknown" means it cannot be told here. */
export type GuardPreviewVerdict = "fires" | "passes" | "unknown";

type Truth = boolean | "unknown";

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function compare(
  operator: GuardConditionDraft["operator"],
  left: unknown,
  right: unknown,
): Truth {
  if (operator === "empty") return isEmpty(left);
  if (operator === "not_empty") return !isEmpty(left);
  if (isEmpty(left) || isEmpty(right)) return "unknown";
  const leftNumber = asNumber(left);
  const rightNumber = asNumber(right);
  const ordered = leftNumber !== null && rightNumber !== null;
  const a = ordered ? leftNumber : String(left);
  const b = ordered ? rightNumber : String(right);
  switch (operator) {
    case "=":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return ordered ? a < b : "unknown";
    case "<=":
      return ordered ? a <= b : "unknown";
    case ">":
      return ordered ? a > b : "unknown";
    case ">=":
      return ordered ? a >= b : "unknown";
  }
}

function conditionTruth(
  condition: GuardConditionDraft,
  values: Readonly<Record<string, unknown>>,
): Truth {
  if (!condition.leftFieldId || condition.rawLeft) return "unknown";
  const left = values[condition.leftFieldId];
  if (condition.operator === "empty" || condition.operator === "not_empty")
    return compare(condition.operator, left, null);
  if (condition.rightMode === "field") {
    if (!condition.rightFieldId) return "unknown";
    return compare(condition.operator, left, values[condition.rightFieldId]);
  }
  if (condition.rightLiteral.trim() === "") return "unknown";
  return compare(condition.operator, left, condition.rightLiteral);
}

/**
 * Whether a check would stop (or warn on) a save of the sample record, worked
 * out from the record's own values. The server has no dry run, so a status path,
 * a half-filled condition or a value that is not on the sample says "unknown".
 */
export function evaluateGuardPreview(input: {
  kind: GuardKind;
  match: GuardMatch;
  conditions: readonly GuardConditionDraft[];
  requiredFieldId: string;
  values: Readonly<Record<string, unknown>>;
}): GuardPreviewVerdict {
  if (input.kind === "status_path") return "unknown";
  if (input.conditions.length === 0) return "unknown";
  const truths = input.conditions.map((condition) =>
    conditionTruth(condition, input.values),
  );
  let holds: Truth;
  if (input.match === "any") {
    holds = truths.includes(true)
      ? true
      : truths.includes("unknown")
        ? "unknown"
        : false;
  } else {
    holds = truths.includes(false)
      ? false
      : truths.includes("unknown")
        ? "unknown"
        : true;
  }
  if (holds === "unknown") return "unknown";
  if (input.kind === "required_when") {
    if (!input.requiredFieldId) return "unknown";
    return holds && isEmpty(input.values[input.requiredFieldId])
      ? "fires"
      : "passes";
  }
  return holds ? "fires" : "passes";
}

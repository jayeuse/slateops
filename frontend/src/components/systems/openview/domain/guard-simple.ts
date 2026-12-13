import type {
  GuardKind,
  GuardMatch,
  GuardSeverity,
} from "../adapters/guards-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { defaultGuardLiteralForField } from "./guard-presets";
import {
  conditionWireFromDraft,
  defaultGuardOperator,
  guardDraftSentenceParts,
  guardOperatorsForType,
  type GuardConditionDraft,
} from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";

type SimpleDraft = {
  kind: GuardKind;
  severity: GuardSeverity;
  match: GuardMatch;
  requiredFieldId: string;
  conditions: readonly GuardConditionDraft[];
  message: string;
};

/**
 * Whether the plain builder can show this check without losing anything: one
 * condition on a single field compared with a typed value. Status paths, field
 * to field comparisons, several conditions and raw expressions stay in the
 * full form.
 */
export function guardFitsSimple(draft: {
  kind: GuardKind;
  conditions: readonly GuardConditionDraft[];
}): boolean {
  if (draft.kind === "status_path") return false;
  if (draft.conditions.length !== 1) return false;
  const [condition] = draft.conditions;
  return (
    condition !== undefined &&
    !condition.rawLeft &&
    condition.rightMode === "literal"
  );
}

/** A condition with nothing chosen yet: it checks nothing until filled in. */
export function emptyConditionDraft(id: string): GuardConditionDraft {
  return {
    id,
    leftFieldId: "",
    operator: "=",
    rightMode: "literal",
    rightLiteral: "",
    rightFieldId: "",
  };
}

/**
 * The condition after a person points at another field: keeps the operator
 * when the new field allows it, otherwise falls back to that type's default,
 * and clears a value that no longer fits.
 */
export function conditionForField(
  condition: GuardConditionDraft,
  field: OpenViewDataSourceField,
): GuardConditionDraft {
  const type = openViewEffectiveFieldType(field);
  const allowed = guardOperatorsForType(type);
  const ordering = ["<", "<=", ">", ">="].includes(condition.operator);
  const keep =
    allowed.includes(condition.operator) &&
    !(ordering && defaultGuardOperator(type) === "=");
  const sameField = condition.leftFieldId === field.id;
  return {
    ...condition,
    leftFieldId: field.id,
    rawLeft: undefined,
    operator: keep ? condition.operator : defaultGuardOperator(type),
    rightMode: "literal",
    rightFieldId: "",
    rightLiteral: sameField
      ? condition.rightLiteral
      : type === "boolean" || type === "select"
        ? defaultGuardLiteralForField(field)
        : "",
  };
}

/** Save stays off until the check names a field, a value and a message. */
export function simpleGuardComplete(
  draft: SimpleDraft,
  allFields: readonly OpenViewDataSourceField[],
): boolean {
  if (draft.message.trim() === "") return false;
  if (draft.kind === "required_when" && !draft.requiredFieldId) return false;
  const [condition] = draft.conditions;
  if (!condition) return false;
  return conditionWireFromDraft(condition, allFields).ok;
}

/** The name a check gets when the person gives none: its own sentence. */
export function autoGuardName(
  draft: SimpleDraft,
  allFields: readonly OpenViewDataSourceField[],
): string {
  const text = guardDraftSentenceParts(draft, allFields)
    .map((part) => part.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.:]$/, "");
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

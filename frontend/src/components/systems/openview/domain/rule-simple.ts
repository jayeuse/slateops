import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import type { AutomationTargets } from "../adapters/rules-api";
import { defaultGuardLiteralForField } from "./guard-presets";
import { guardOperatorsForType } from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";
import {
  rulePayloadFromDraft,
  ruleDraftSentenceParts,
  type AutomationRuleDraft,
  type ConditionLinkedOperandItem,
} from "./rule-words";

/**
 * Whether the plain Workflow builder can show this rule without losing
 * anything. A limit compared with another field or an expression stays in the
 * full form; every other part (conditions, actions, dates, schedules) is
 * shown by the same editors in both views.
 */
export function ruleFitsSimple(draft: AutomationRuleDraft): boolean {
  if (draft.whenKind !== "threshold-crossed") return true;
  return (
    draft.whenCondition === null || draft.whenCondition.rightMode === "literal"
  );
}

/** A workflow that starts blank: it does nothing until a recipient is chosen. */
export function blankRuleDraft(
  action: AutomationRuleDraft["actions"][number],
): AutomationRuleDraft {
  return {
    name: "",
    whenKind: "record-created",
    whenFieldId: "",
    whenCondition: null,
    whenOffsetDays: 0,
    schedule: null,
    match: "all",
    conditions: [],
    actions: [action],
  };
}

/** Save stays off until every part passes the same checks Save runs. */
export function simpleRuleComplete(
  draft: AutomationRuleDraft,
  context: {
    fields: readonly OpenViewDataSourceField[];
    linkedOperands?: readonly ConditionLinkedOperandItem[];
    targets?: AutomationTargets;
  },
): boolean {
  return rulePayloadFromDraft(draft, {
    ...context,
    allowBlankNameForTrial: true,
  }).ok;
}

/** The name a workflow gets when the person gives none: its own sentence. */
export function autoRuleName(
  draft: AutomationRuleDraft,
  context: Parameters<typeof ruleDraftSentenceParts>[1],
): string {
  const text = ruleDraftSentenceParts(draft, context)
    .map((part) => part.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.:]$/, "");
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

/**
 * The draft after a person chooses the field a "field changes" or "crosses a
 * limit" trigger watches. A limit keeps its operator when the new field allows
 * it and resets a value that no longer fits.
 */
export function draftWithWhenField(
  draft: AutomationRuleDraft,
  fieldId: string,
  fields: readonly OpenViewDataSourceField[],
): AutomationRuleDraft {
  if (draft.whenKind === "field-changed")
    return { ...draft, whenFieldId: fieldId };
  const next = fields.find((field) => field.id === fieldId);
  const effective = next ? openViewEffectiveFieldType(next) : "decimal";
  const operators = guardOperatorsForType(effective);
  const current = draft.whenCondition ?? {
    id: "when-cond",
    leftFieldId: fieldId,
    operator: operators[0]!,
    rightMode: "literal" as const,
    rightLiteral: defaultGuardLiteralForField(next),
    rightFieldId: "",
  };
  return {
    ...draft,
    whenFieldId: fieldId,
    whenCondition: {
      ...current,
      leftFieldId: fieldId,
      operator: operators.includes(current.operator)
        ? current.operator
        : operators[0]!,
      rightLiteral:
        current.rightMode === "literal" &&
        (effective === "boolean" || effective === "select")
          ? defaultGuardLiteralForField(next)
          : current.rightLiteral,
    },
  };
}

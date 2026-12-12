import {
  builderExpressionSentenceParts,
  formulaFromDraft,
  type BuilderCatalog,
  type BuilderDraft,
  type CalculatedPresetId,
} from "./calculated-builder";

const NAME_LIMIT = 150;

/** The start cards of the plain Calculation builder, in plain words. */
export const CALCULATION_CARDS: Record<
  CalculatedPresetId,
  { label: string; hint: string }
> = {
  "a-minus-b": {
    label: "Take one field from another",
    hint: "Like Salary minus Tax.",
  },
  "remaining-after-linked-totals": {
    label: "What is left after linked records",
    hint: "A field minus the total of linked records.",
  },
  "linked-total": {
    label: "Add up linked records",
    hint: "The total of a field on linked records.",
  },
  "lookup-linked-field": {
    label: "Show a field from a linked record",
    hint: "Copy a value over from the record it links to.",
  },
};

/** A new blank calculation: one empty start and one empty step. */
export function blankCalculationDraft(): BuilderDraft {
  return {
    kind: "chain",
    first: { kind: "field", fieldId: "" },
    steps: [
      {
        key: "blank-step-1",
        operator: "-",
        operand: { kind: "field", fieldId: "" },
      },
    ],
  };
}

/** True when the draft turns into a formula the server can check. */
export function simpleCalculationComplete(
  draft: BuilderDraft,
  catalog: BuilderCatalog,
): boolean {
  return formulaFromDraft(draft, catalog) !== null;
}

/** A name made of the formula in words, used when the person types none. */
export function autoCalculationName(
  draft: BuilderDraft,
  catalog: BuilderCatalog,
): string {
  const text = builderExpressionSentenceParts(draft, catalog)
    .map((part) => part.text)
    .join("")
    .replace(/^=\s*/, "")
    .replace(/, then /g, " ")
    .trim();
  return text.length > NAME_LIMIT ? text.slice(0, NAME_LIMIT).trim() : text;
}

import type {
  GuardKind,
  GuardMatch,
  GuardSeverity,
  StatusMove,
} from "../adapters/guards-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  guardOperatorsForType,
  isGuardConditionField,
  type GuardConditionDraft,
} from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";

export type GuardPresetId =
  "limit-number" | "require-field-when" | "warn-low-value" | "approval-path";

export type GuardPresetDraft = {
  name: string;
  message: string;
  severity: GuardSeverity;
  kind: GuardKind;
  requiredFieldId: string;
  match: GuardMatch;
  conditions: GuardConditionDraft[];
  statusFieldId?: string;
  moves?: StatusMove[];
};

export type GuardPreset = {
  id: GuardPresetId;
  label: string;
  draft: GuardPresetDraft;
};

/** Default literal value for a newly selected condition field in the guard editor. */
export function defaultGuardLiteralForField(
  field: OpenViewDataSourceField | undefined,
): string {
  if (!field) return "";
  const effective = openViewEffectiveFieldType(field);
  if (effective === "boolean") return "true";
  if (effective === "select") {
    return selectOptions(field)[0]?.id ?? "";
  }
  return "";
}

function isNumericField(field: OpenViewDataSourceField): boolean {
  const effective = openViewEffectiveFieldType(field);
  return (
    effective === "number" || effective === "decimal" || effective === "int"
  );
}

/**
 * Pure preset constructors for the guard editor's "Start from an example"
 * chips in create mode.
 */
export function getGuardPresets(
  allFields: readonly OpenViewDataSourceField[],
): GuardPreset[] {
  const conditionFields = allFields.filter(isGuardConditionField);
  const firstNumberField = conditionFields.find(isNumericField);
  const firstOrderedField =
    firstNumberField ??
    conditionFields.find((field) =>
      guardOperatorsForType(openViewEffectiveFieldType(field)).includes("<"),
    );
  const firstConditionField = conditionFields[0];
  const selectFields = allFields.filter((field) => field.type === "select");

  let approvalFieldId = selectFields[0]?.id ?? "";
  let approvalMoves: StatusMove[] = [];
  for (const field of selectFields) {
    const opts = selectOptions(field);
    const findLabel = (target: string) =>
      opts.find((opt) => opt.label.trim().toLowerCase() === target);
    const draftOpt = findLabel("draft");
    const submittedOpt = findLabel("submitted");
    const approvedOpt = findLabel("approved");
    if (draftOpt && submittedOpt && approvedOpt) {
      approvalFieldId = field.id;
      approvalMoves = [
        {
          from: null,
          to: draftOpt.id,
          who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
        },
        {
          from: draftOpt.id,
          to: submittedOpt.id,
          who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
        },
        {
          from: submittedOpt.id,
          to: approvedOpt.id,
          who: { groupIds: [], userFieldIds: [], exceptUserFieldIds: [] },
        },
      ];
      break;
    }
  }

  return [
    {
      id: "limit-number",
      label: "Limit a number",
      draft: {
        name: "",
        message: firstNumberField ? `${firstNumberField.name} is too high` : "",
        severity: "refuse",
        kind: "condition",
        requiredFieldId: "",
        match: "all",
        conditions: [
          {
            id: "preset-0",
            leftFieldId: firstNumberField?.id ?? "",
            operator: ">",
            rightMode: "literal",
            rightLiteral: "",
            rightFieldId: "",
          },
        ],
      },
    },
    {
      id: "require-field-when",
      label: "Require a field when…",
      draft: {
        name: "",
        message: "",
        severity: "refuse",
        kind: "required_when",
        requiredFieldId: "",
        match: "all",
        conditions: [
          {
            id: "preset-0",
            leftFieldId: firstConditionField?.id ?? "",
            operator: "=",
            rightMode: "literal",
            rightLiteral: defaultGuardLiteralForField(firstConditionField),
            rightFieldId: "",
          },
        ],
      },
    },
    {
      id: "warn-low-value",
      label: "Warn when a value is low",
      draft: {
        name: "",
        message: "",
        severity: "warn",
        kind: "condition",
        requiredFieldId: "",
        match: "all",
        conditions: [
          {
            id: "preset-0",
            leftFieldId: firstOrderedField?.id ?? "",
            operator: "<",
            rightMode: "literal",
            rightLiteral: "",
            rightFieldId: "",
          },
        ],
      },
    },
    {
      id: "approval-path",
      label: "Approval path",
      draft: {
        name: "",
        message: "",
        severity: "refuse",
        kind: "status_path",
        requiredFieldId: "",
        match: "all",
        conditions: [],
        statusFieldId: approvalFieldId,
        moves: approvalMoves,
      },
    },
  ];
}

/**
 * Applies a guard preset only while the create form is still empty and
 * untouched so non-empty forms are never overwritten.
 */
export function applyGuardPreset(
  current: { name: string; message: string; isDirty: boolean },
  preset: GuardPresetDraft,
): GuardPresetDraft | null {
  if (
    current.isDirty ||
    current.name.trim().length > 0 ||
    current.message.trim().length > 0
  ) {
    return null;
  }
  return preset;
}

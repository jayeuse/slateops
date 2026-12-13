import type { AutomationTargets } from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { isGuardConditionField } from "./guard-words";
import { openViewEffectiveFieldType } from "./record-display";
import { selectOptions } from "./record-form";
import type { AutomationRuleDraft } from "./rule-words";

export type RulePresetId =
  | "notify-on-create"
  | "set-field-on-status"
  | "create-linked-on-approved"
  | "set-field-before-date";

export type RulePresetDraft = AutomationRuleDraft;

export type RulePreset = {
  id: RulePresetId;
  label: string;
  draft: RulePresetDraft;
};

function isWritableField(field: OpenViewDataSourceField): boolean {
  return (
    field.type !== "calculated" && (field.type as string) !== "relationship"
  );
}

/**
 * Pure preset constructors for the rule editor's "Start from an example"
 * chips in create mode. Only fills draft state.
 */
export function getRulePresets(input: {
  fields: readonly OpenViewDataSourceField[];
  targets?: Pick<AutomationTargets, "modules" | "people">;
}): RulePreset[] {
  const writableFields = input.fields.filter(isWritableField);
  const selectField = writableFields.find(
    (field) => openViewEffectiveFieldType(field) === "select",
  );
  const statusField =
    writableFields.find(
      (field) =>
        openViewEffectiveFieldType(field) === "select" &&
        field.name.toLowerCase().includes("status"),
    ) ?? selectField;
  const statusOptions = statusField ? selectOptions(statusField) : [];
  const approvedOption =
    statusOptions.find((opt) => opt.label.toLowerCase().includes("approve")) ??
    statusOptions[0];
  const firstWritable = writableFields[0];
  const firstLinkModule = input.targets?.modules.find(
    (mod) => mod.linksToThis.length > 0,
  );
  const firstLink = firstLinkModule?.linksToThis[0];
  const dateFields = input.fields.filter(
    (field) =>
      isGuardConditionField(field) &&
      (field.type === "date" || field.type === "datetime"),
  );
  const dateField =
    dateFields.find(
      (field) =>
        field.name.toLowerCase().includes("expiry") ||
        field.name.toLowerCase().includes("due"),
    ) ?? dateFields[0];
  const nearExpiryOption = statusOptions.find((opt) =>
    opt.label.toLowerCase().includes("near"),
  );

  const presets: RulePreset[] = [
    {
      id: "notify-on-create",
      label: "Notify a person when a record is created",
      draft: {
        name: "",
        whenKind: "record-created",
        whenFieldId: "",
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "notify",
            userIds: [],
            groupIds: [],
            userFieldIds: [],
            message: "",
          },
        ],
      },
    },
    {
      id: "set-field-on-status",
      label: "Set a field when a status changes",
      draft: {
        name: "",
        whenKind: "field-changed",
        whenFieldId: statusField?.id ?? "",
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "set_field",
            fieldId: firstWritable?.id ?? "",
            valueMode: "literal",
            literal: "",
            copyFieldId: "",
            expression: "",
          },
        ],
      },
    },
    {
      id: "create-linked-on-approved",
      label: "Create a linked record when approved",
      draft: {
        name: "",
        whenKind: "threshold-crossed",
        whenFieldId: statusField?.id ?? "",
        whenCondition: {
          id: "preset-when",
          leftFieldId: statusField?.id ?? "",
          operator: "=",
          rightMode: "literal",
          rightLiteral: approvedOption?.id ?? "",
          rightFieldId: "",
        },
        whenOffsetDays: 0,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "create_record",
            moduleId: firstLinkModule?.id ?? "",
            linkFieldId: firstLink?.id ?? "",
            values: [],
          },
        ],
      },
    },
  ];

  if (dateField) {
    presets.push({
      id: "set-field-before-date",
      label: "Set a field 30 days before a date",
      draft: {
        name: "",
        whenKind: "date-reached",
        whenFieldId: dateField.id,
        whenCondition: null,
        whenOffsetDays: -30,
        schedule: null,
        match: "all",
        conditions: [],
        actions: [
          {
            kind: "set_field",
            fieldId: statusField?.id ?? firstWritable?.id ?? "",
            valueMode: "literal",
            literal: nearExpiryOption?.id ?? "",
            copyFieldId: "",
            expression: "",
          },
        ],
      },
    });
  }

  return presets;
}

/**
 * Applies a rule preset only while the create form is still empty and
 * untouched so non-empty forms are never overwritten.
 */
export function applyRulePreset(
  current: { name: string; isDirty: boolean },
  preset: RulePresetDraft,
): RulePresetDraft | null {
  if (current.isDirty || current.name.trim().length > 0) {
    return null;
  }
  return preset;
}

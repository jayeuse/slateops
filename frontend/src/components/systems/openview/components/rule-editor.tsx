"use client";

import {
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Plus } from "lucide-react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SheetDescription } from "@/components/ui/sheet";
import type { WorkspaceRegion } from "@/lib/date-time";
import { Toggle } from "../../shared/components/ui";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import {
  createModuleAutomation,
  getModuleAutomation,
  getModuleAutomationRefusal,
  updateModuleAutomation,
  type AutomationConditionOperator,
  type AutomationTargets,
  type ModuleAutomation,
  type WhenKind,
} from "../adapters/rules-api";
import { ruleTargetsOptions } from "../adapters/rules-queries";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { operandOptions } from "../domain/calculated-expression";
import { defaultGuardLiteralForField } from "../domain/guard-presets";
import {
  compatibleCompareFields,
  GUARD_OPERATOR_LABELS,
  defaultGuardOperator,
  guardOperatorsForType,
  isGuardConditionField,
  isGuardRequiredTargetField,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import {
  applyRulePreset,
  getRulePresets,
  type RulePresetDraft,
} from "../domain/rule-presets";
import {
  buildConditionLinkedOperands,
  defaultScheduleDraft,
  formatAutomationRepairMessage,
  isWhoConditionDraft,
  mapAutomationRefusalTarget,
  ruleDraftFromAutomation,
  ruleDraftSentenceParts,
  rulePayloadFromDraft,
  templateInsertables,
  timeBasedFieldIds,
  validateAutomationTemplate,
  type AutomationActionDraft,
  type AutomationRuleDraft,
  type ConditionLinkedOperandItem,
  type RuleDraftValidationTarget,
  type TemplateChipItem,
  type TemplateValidationResult,
} from "../domain/rule-words";
import {
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import {
  ConditionRows,
  ConditionValueInput,
  FieldInlineAlert,
} from "./condition-rows";
import { SentencePartsText } from "./guard-message-preview";
import {
  RuleActionEditors,
  RuleExpressionInput,
  type ActionFieldErrors,
} from "./rule-action-editors";
import { RuleTryPanel } from "./rule-try-panel";
import { RuleWhenTime } from "./rule-when-time";

const NUMERIC_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "number",
  "decimal",
  "int",
]);

const ACTION_MENU_ITEMS: readonly {
  kind: AutomationActionDraft["kind"];
  label: string;
}[] = [
  { kind: "set_field", label: "Set a field" },
  { kind: "create_record", label: "Create a linked record" },
  { kind: "notify", label: "Notify people" },
  { kind: "post", label: "Post in a channel" },
  { kind: "board_card", label: "Add a Board card" },
];

export type RuleEditorProps = {
  moduleId: string;
  moduleName: string;
  allFields: readonly OpenViewDataSourceField[];
  links?: readonly DepartmentLinkField[];
  modules?: readonly { id: string; name: string; departmentId?: string }[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
  primaryFieldId?: string | null;
  region?: WorkspaceRegion;
  mode: "create" | "edit";
  existingRule?: ModuleAutomation;
  targets?: AutomationTargets;
  targetsLoading?: boolean;
  targetsError?: boolean;
  onRetryTargets?: () => void;
  onSaved: (rule: ModuleAutomation, mode: "create" | "edit") => void;
  onClose: () => void;
  onReloadRule?: () =>
    Promise<ModuleAutomation | void> | ModuleAutomation | void;
  onEditionRequired?: (message: string) => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

export type RuleEditorBodyProps = {
  mode: "create" | "edit";
  moduleId: string;
  moduleName: string;
  titleText: string;
  descriptionText: string;
  draft: AutomationRuleDraft;
  onDraftChange: (next: AutomationRuleDraft) => void;
  enabled: boolean;
  onEnabledChange: (next: boolean) => void;
  allFields: readonly OpenViewDataSourceField[];
  linkedOperands: readonly ConditionLinkedOperandItem[];
  targets?: AutomationTargets;
  targetsLoading: boolean;
  targetsError: boolean;
  onRetryTargets?: () => void;
  ownTemplateChips: readonly TemplateChipItem[];
  linkedTemplateChips: readonly TemplateChipItem[];
  validateTemplate: (text: string) => TemplateValidationResult;
  links?: readonly DepartmentLinkField[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
  nameError: string | null;
  whenFieldError: string | null;
  whenConditionError: string | null;
  whenOffsetError?: string | null;
  whenScheduleError?: string | null;
  conditionsError: string | null;
  actionErrors: Readonly<Record<number, ActionFieldErrors>>;
  formError: string | null;
  repairMessage: string | null;
  onFocusBrokenPart?: () => void;
  staleConflict: boolean;
  reloading: boolean;
  onReloadRule: () => void;
  saving: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  showExamples?: boolean;
  onApplyExample?: (preset: RulePresetDraft) => void;
  region?: WorkspaceRegion;
  tryPanel: ReactNode;
  nameContainerRef?: RefObject<HTMLDivElement | null>;
  whenFieldRef?: RefObject<HTMLSelectElement | null>;
  whenConditionRef?: RefObject<HTMLSelectElement | null>;
  whenOffsetRef?: RefObject<HTMLInputElement | null>;
  whenScheduleRef?: RefObject<HTMLInputElement | null>;
  firstConditionFieldRef?: RefObject<HTMLSelectElement | null>;
  firstActionRef?: (node: HTMLElement | null) => void;
  titleAsPlainHeading?: boolean;
};

function defaultActionForKind(
  kind: AutomationActionDraft["kind"],
  allFields: readonly OpenViewDataSourceField[],
  targets?: AutomationTargets,
): AutomationActionDraft {
  const firstWritable = allFields.filter(isGuardRequiredTargetField)[0];
  switch (kind) {
    case "set_field":
      return {
        kind: "set_field",
        fieldId: firstWritable?.id ?? "",
        valueMode: "literal",
        literal: defaultGuardLiteralForField(firstWritable),
        copyFieldId: "",
        expression: "",
      };
    case "create_record": {
      const firstMod = targets?.modules.find(
        (mod) => mod.linksToThis.length > 0,
      );
      return {
        kind: "create_record",
        moduleId: firstMod?.id ?? "",
        linkFieldId: firstMod?.linksToThis[0]?.id ?? "",
        values: [],
      };
    }
    case "notify":
      return {
        kind: "notify",
        userIds: [],
        groupIds: [],
        userFieldIds: [],
        message: "",
      };
    case "post":
      return {
        kind: "post",
        conversationId: targets?.channels[0]?.id ?? "",
        message: "",
      };
    case "board_card":
      return {
        kind: "board_card",
        title: "",
        description: "",
        stageId: targets?.board?.stages[0]?.id ?? "",
      };
  }
}

/** Presentational rule editor form inside the right-side automation panel. */
export function RuleEditorBody({
  mode,
  moduleName,
  titleText,
  descriptionText,
  draft,
  onDraftChange,
  enabled,
  onEnabledChange,
  allFields,
  linkedOperands,
  targets,
  targetsLoading,
  targetsError,
  onRetryTargets,
  ownTemplateChips,
  linkedTemplateChips,
  validateTemplate,
  links,
  linkedFieldsByModule,
  nameError,
  whenFieldError,
  whenConditionError,
  whenOffsetError = null,
  whenScheduleError = null,
  conditionsError,
  actionErrors,
  formError,
  repairMessage,
  onFocusBrokenPart,
  staleConflict,
  reloading,
  onReloadRule,
  saving,
  onCancel,
  onSubmit,
  showExamples = false,
  onApplyExample,
  region,
  tryPanel,
  nameContainerRef,
  whenFieldRef,
  whenConditionRef,
  whenOffsetRef,
  whenScheduleRef,
  firstConditionFieldRef,
  firstActionRef,
  titleAsPlainHeading = false,
}: RuleEditorBodyProps) {
  const id = useId();
  const examplesLabelId = `${id}-examples`;
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const whenFieldId = `${id}-when-field`;
  const whenFieldErrorId = `${id}-when-field-error`;
  const whenOpId = `${id}-when-op`;
  const whenModeId = `${id}-when-mode`;
  const whenValueId = `${id}-when-value`;
  const whenCompareId = `${id}-when-compare`;
  const whenExprId = `${id}-when-expr`;
  const whenCondErrorId = `${id}-when-cond-error`;
  const enabledId = `${id}-enabled`;
  const sentenceId = `${id}-sentence`;

  const nextCondId = useRef(1);
  const whenSelectableFields = allFields.filter(isGuardConditionField);
  const timeBasedIds = timeBasedFieldIds(allFields);
  const whenTriggerFields = whenSelectableFields.filter(
    (field) => !timeBasedIds.has(field.id),
  );
  const whenDateFields = whenSelectableFields.filter(
    (field) => field.type === "date" || field.type === "datetime",
  );
  const numericSourceFields = operandOptions(allFields);
  const isSchedule = draft.whenKind === "schedule";
  const availableActionMenuItems = isSchedule
    ? ACTION_MENU_ITEMS.filter((item) => item.kind !== "set_field")
    : ACTION_MENU_ITEMS;

  const sentenceParts = ruleDraftSentenceParts(draft, {
    moduleName,
    fields: allFields,
    targets,
    links,
    linkedFieldsByModule,
  });

  const sentenceNode = (
    <SentencePartsText
      id={sentenceId}
      parts={sentenceParts}
      className="text-sm leading-relaxed max-sm:text-xs"
    />
  );
  const descriptionNode = titleAsPlainHeading ? (
    <p className="text-muted-foreground text-xs">{descriptionText}</p>
  ) : (
    <SheetDescription className="text-xs">{descriptionText}</SheetDescription>
  );
  const headerDescription = (
    <>
      {sentenceNode}
      {descriptionNode}
    </>
  );

  const examplePresets =
    mode === "create" && showExamples && onApplyExample
      ? getRulePresets({ fields: allFields, targets })
      : [];

  const selectedWhenField = draft.whenFieldId
    ? allFields.find((field) => field.id === draft.whenFieldId)
    : undefined;
  const whenEffective = selectedWhenField
    ? openViewEffectiveFieldType(selectedWhenField)
    : "decimal";
  const allowedWhenOps = guardOperatorsForType(whenEffective);
  const whenCompareFields = compatibleCompareFields(
    selectedWhenField,
    allFields,
  );
  const whenHasRight =
    draft.whenCondition !== null &&
    draft.whenCondition.operator !== "empty" &&
    draft.whenCondition.operator !== "not_empty";

  const postChannelNames = draft.actions
    .filter(
      (action): action is Extract<AutomationActionDraft, { kind: "post" }> =>
        action.kind === "post",
    )
    .map((action) => {
      const ch = targets?.channels.find((c) => c.id === action.conversationId);
      return ch ? `#${ch.name}` : null;
    })
    .filter((name): name is string => name !== null);

  const inRepair = Boolean(repairMessage);

  const updateWhenKind = (nextKind: WhenKind) => {
    if (nextKind === "record-created") {
      onDraftChange({
        ...draft,
        whenKind: "record-created",
        whenFieldId: "",
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: null,
      });
      return;
    }
    if (nextKind === "field-changed") {
      onDraftChange({
        ...draft,
        whenKind: "field-changed",
        whenFieldId: timeBasedIds.has(draft.whenFieldId)
          ? ""
          : draft.whenFieldId,
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: null,
      });
      return;
    }
    if (nextKind === "date-reached") {
      const currentIsDate = whenDateFields.some(
        (field) => field.id === draft.whenFieldId,
      );
      onDraftChange({
        ...draft,
        whenKind: "date-reached",
        whenFieldId: currentIsDate
          ? draft.whenFieldId
          : (whenDateFields[0]?.id ?? ""),
        whenCondition: null,
        whenOffsetDays:
          draft.whenKind === "date-reached" ? draft.whenOffsetDays : 0,
        schedule: null,
      });
      return;
    }
    if (nextKind === "schedule") {
      const untouchedDefaultSetField =
        mode === "create" &&
        draft.conditions.length === 0 &&
        draft.actions.length === 1 &&
        draft.actions[0]?.kind === "set_field" &&
        JSON.stringify(draft.actions[0]) ===
          JSON.stringify(defaultActionForKind("set_field", allFields, targets));
      onDraftChange({
        ...draft,
        whenKind: "schedule",
        whenFieldId: "",
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: draft.schedule ?? defaultScheduleDraft(),
        actions: untouchedDefaultSetField
          ? [
              defaultActionForKind(
                targets?.channels.length ? "post" : "notify",
                allFields,
                targets,
              ),
            ]
          : draft.actions,
      });
      return;
    }
    const candidateWhenField =
      selectedWhenField && !timeBasedIds.has(selectedWhenField.id)
        ? selectedWhenField
        : undefined;
    const targetField =
      candidateWhenField ??
      whenTriggerFields.find((f) =>
        NUMERIC_TYPES.has(openViewEffectiveFieldType(f)),
      ) ??
      whenTriggerFields[0];
    const targetEffective = targetField
      ? openViewEffectiveFieldType(targetField)
      : "decimal";
    onDraftChange({
      ...draft,
      whenKind: "threshold-crossed",
      whenFieldId: targetField?.id ?? "",
      whenOffsetDays: 0,
      schedule: null,
      whenCondition: {
        id: "when-cond",
        leftFieldId: targetField?.id ?? "",
        operator: defaultGuardOperator(targetEffective),
        rightMode: "literal",
        rightLiteral: defaultGuardLiteralForField(targetField),
        rightFieldId: "",
      },
    });
  };

  const formFields = (
    <>
      {examplePresets.length > 0 && onApplyExample ? (
        <div
          role="group"
          aria-labelledby={examplesLabelId}
          className="flex flex-col gap-1.5"
        >
          <span
            id={examplesLabelId}
            className="text-muted-foreground text-xs font-medium"
          >
            Start from an example:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {examplePresets.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                aria-label={`Start from example: ${preset.label}`}
                className="min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-2.5"
                onClick={() => onApplyExample(preset.draft)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {repairMessage ? (
        <div
          role="status"
          className="bg-warn-tint text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] px-3 py-2 text-xs"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Badge variant="warning" className="shrink-0">
              Needs repair
            </Badge>
            <span className="min-w-0 wrap-anywhere">{repairMessage}</span>
          </div>
          {onFocusBrokenPart ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 shrink-0 xl:min-h-7"
              onClick={onFocusBrokenPart}
            >
              Go to broken part
            </Button>
          ) : null}
        </div>
      ) : null}

      <div ref={nameContainerRef} className="flex flex-col gap-1.5">
        <label htmlFor={nameId} className="text-xs font-medium">
          Name
        </label>
        <Input
          id={nameId}
          type="text"
          required
          maxLength={120}
          value={draft.name}
          disabled={saving}
          onChange={(event) =>
            onDraftChange({ ...draft, name: event.target.value })
          }
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
        />
        {nameError ? (
          <FieldInlineAlert id={nameErrorId} message={nameError} />
        ) : null}
      </div>

      <fieldset className="flex flex-col gap-2.5">
        <legend className="text-xs font-medium">When</legend>
        <RadioGroup
          value={draft.whenKind}
          disabled={saving}
          className="gap-1"
          onValueChange={(value) => updateWhenKind(value as WhenKind)}
        >
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="record-created" />
            <span>A {moduleName} record is created</span>
          </label>
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="field-changed" />
            <span>A field changes</span>
          </label>
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="threshold-crossed" />
            <span>A field crosses a limit</span>
          </label>
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="date-reached" />
            <span>A date is reached</span>
          </label>
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="schedule" />
            <span>On a schedule</span>
          </label>
        </RadioGroup>

        {draft.whenKind === "date-reached" || draft.whenKind === "schedule" ? (
          <RuleWhenTime
            draft={draft}
            onDraftChange={onDraftChange}
            allFields={allFields}
            timeZone={targets?.timeZone ?? region?.timezone ?? "UTC"}
            disabled={saving}
            whenFieldError={whenFieldError}
            whenOffsetError={whenOffsetError}
            whenScheduleError={whenScheduleError}
            whenFieldRef={whenFieldRef}
            whenOffsetRef={whenOffsetRef}
            whenScheduleRef={whenScheduleRef}
          />
        ) : null}

        {draft.whenKind === "field-changed" ||
        draft.whenKind === "threshold-crossed" ? (
          <div className="bg-muted/30 flex flex-col gap-2.5 rounded-[var(--radius)] border p-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={whenFieldId}
                className="text-muted-foreground text-xs"
              >
                Field
              </label>
              <NativeSelect
                ref={whenFieldRef}
                id={whenFieldId}
                className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                value={draft.whenFieldId}
                disabled={saving}
                aria-invalid={whenFieldError ? true : undefined}
                aria-describedby={whenFieldError ? whenFieldErrorId : undefined}
                onChange={(event) => {
                  const nextFieldId = event.target.value;
                  const nextField = whenSelectableFields.find(
                    (item) => item.id === nextFieldId,
                  );
                  const nextEffective = nextField
                    ? openViewEffectiveFieldType(nextField)
                    : "decimal";
                  const ops = guardOperatorsForType(nextEffective);
                  if (draft.whenKind === "field-changed") {
                    onDraftChange({ ...draft, whenFieldId: nextFieldId });
                    return;
                  }
                  const curCond = draft.whenCondition ?? {
                    id: "when-cond",
                    leftFieldId: nextFieldId,
                    operator: ops[0]!,
                    rightMode: "literal" as const,
                    rightLiteral: defaultGuardLiteralForField(nextField),
                    rightFieldId: "",
                  };
                  onDraftChange({
                    ...draft,
                    whenFieldId: nextFieldId,
                    whenCondition: {
                      ...curCond,
                      leftFieldId: nextFieldId,
                      operator: ops.includes(curCond.operator)
                        ? curCond.operator
                        : ops[0]!,
                      rightLiteral:
                        curCond.rightMode === "literal"
                          ? nextEffective === "boolean" ||
                            nextEffective === "select"
                            ? defaultGuardLiteralForField(nextField)
                            : curCond.rightLiteral
                          : curCond.rightLiteral,
                    },
                  });
                }}
              >
                <NativeSelectOption value="">
                  {draft.whenKind === "field-changed"
                    ? "Any field"
                    : "Select a field"}
                </NativeSelectOption>
                {draft.whenFieldId && timeBasedIds.has(draft.whenFieldId) ? (
                  <NativeSelectOption value={draft.whenFieldId} disabled>
                    {selectedWhenField
                      ? `${selectedWhenField.name} (time-based)`
                      : "Time-based field"}
                  </NativeSelectOption>
                ) : null}
                {whenTriggerFields.map((field) => (
                  <NativeSelectOption key={field.id} value={field.id}>
                    {field.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {whenFieldError ? (
                <FieldInlineAlert
                  id={whenFieldErrorId}
                  message={whenFieldError}
                />
              ) : null}
            </div>

            {draft.whenKind === "threshold-crossed" && draft.whenCondition ? (
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor={whenOpId}
                      className="text-muted-foreground text-xs"
                    >
                      Crossing
                    </label>
                    <NativeSelect
                      ref={whenConditionRef}
                      id={whenOpId}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={draft.whenCondition.operator}
                      disabled={saving}
                      aria-invalid={whenConditionError ? true : undefined}
                      aria-describedby={
                        whenConditionError ? whenCondErrorId : undefined
                      }
                      onChange={(event) =>
                        onDraftChange({
                          ...draft,
                          whenCondition: {
                            ...draft.whenCondition!,
                            operator: event.target
                              .value as AutomationConditionOperator,
                          },
                        })
                      }
                    >
                      {allowedWhenOps.map((op) => (
                        <NativeSelectOption key={op} value={op}>
                          {GUARD_OPERATOR_LABELS[op]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>

                  {whenHasRight ? (
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={whenModeId}
                        className="text-muted-foreground text-xs"
                      >
                        Compare to
                      </label>
                      <NativeSelect
                        id={whenModeId}
                        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                        value={draft.whenCondition.rightMode}
                        disabled={saving}
                        onChange={(event) => {
                          const nextMode = event.target.value as
                            "literal" | "field" | "expression";
                          onDraftChange({
                            ...draft,
                            whenCondition: {
                              ...draft.whenCondition!,
                              rightMode: nextMode,
                              rightLiteral:
                                nextMode === "literal"
                                  ? defaultGuardLiteralForField(
                                      selectedWhenField,
                                    )
                                  : nextMode === "expression"
                                    ? draft.whenCondition!.rightLiteral
                                    : "",
                              rightFieldId:
                                nextMode === "field"
                                  ? (whenCompareFields[0]?.id ?? "")
                                  : "",
                            },
                          });
                        }}
                      >
                        <NativeSelectOption value="literal">
                          Value
                        </NativeSelectOption>
                        <NativeSelectOption
                          value="field"
                          disabled={whenCompareFields.length === 0}
                        >
                          Another field
                        </NativeSelectOption>
                        {NUMERIC_TYPES.has(whenEffective) ? (
                          <NativeSelectOption value="expression">
                            Field expression
                          </NativeSelectOption>
                        ) : null}
                      </NativeSelect>
                    </div>
                  ) : null}
                </div>

                {whenHasRight ? (
                  draft.whenCondition.rightMode === "field" ? (
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={whenCompareId}
                        className="text-muted-foreground text-xs"
                      >
                        Compare field
                      </label>
                      <NativeSelect
                        id={whenCompareId}
                        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                        value={draft.whenCondition.rightFieldId}
                        disabled={saving}
                        onChange={(event) =>
                          onDraftChange({
                            ...draft,
                            whenCondition: {
                              ...draft.whenCondition!,
                              rightFieldId: event.target.value,
                            },
                          })
                        }
                      >
                        <NativeSelectOption value="">
                          Select a field
                        </NativeSelectOption>
                        {whenCompareFields.map((field) => (
                          <NativeSelectOption key={field.id} value={field.id}>
                            {field.name}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </div>
                  ) : draft.whenCondition.rightMode === "expression" ? (
                    <RuleExpressionInput
                      id={whenExprId}
                      label="Limit expression"
                      value={draft.whenCondition.rightLiteral}
                      placeholder="{Budget} * 0.1"
                      numericFields={numericSourceFields}
                      disabled={saving}
                      onChange={(nextExpr) =>
                        onDraftChange({
                          ...draft,
                          whenCondition: {
                            ...draft.whenCondition!,
                            rightLiteral: nextExpr,
                          },
                        })
                      }
                    />
                  ) : (
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={whenValueId}
                        className="text-muted-foreground text-xs"
                      >
                        Limit value
                      </label>
                      <ConditionValueInput
                        id={whenValueId}
                        leftField={selectedWhenField}
                        value={draft.whenCondition.rightLiteral}
                        disabled={saving}
                        people={targets?.people}
                        onChange={(nextValue) =>
                          onDraftChange({
                            ...draft,
                            whenCondition: {
                              ...draft.whenCondition!,
                              rightLiteral: nextValue,
                            },
                          })
                        }
                      />
                    </div>
                  )
                ) : null}

                {whenConditionError ? (
                  <FieldInlineAlert
                    id={whenCondErrorId}
                    message={whenConditionError}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </fieldset>

      {isSchedule && draft.conditions.length === 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium">If</legend>
          <p className="text-muted-foreground text-xs">
            A scheduled rule runs once, not for a record, so it has no
            conditions.
          </p>
        </fieldset>
      ) : (
        <ConditionRows
          legend="If"
          match={draft.match}
          onMatchChange={(nextMatch) =>
            onDraftChange({ ...draft, match: nextMatch })
          }
          conditions={draft.conditions}
          onConditionChange={(index, nextCond) =>
            onDraftChange({
              ...draft,
              conditions: draft.conditions.map((item, idx) =>
                idx === index ? nextCond : item,
              ),
            })
          }
          onAddCondition={() => {
            const firstField = whenSelectableFields[0];
            const condId = `added-${nextCondId.current++}`;
            onDraftChange({
              ...draft,
              conditions: [
                ...draft.conditions,
                {
                  id: condId,
                  leftFieldId: firstField?.id ?? "",
                  operator: firstField
                    ? defaultGuardOperator(
                        openViewEffectiveFieldType(firstField),
                      )
                    : "<",
                  rightMode: "literal",
                  rightLiteral: defaultGuardLiteralForField(firstField),
                  rightFieldId: "",
                },
              ],
            });
          }}
          onRemoveCondition={(index) =>
            onDraftChange({
              ...draft,
              conditions: draft.conditions.filter((_, idx) => idx !== index),
            })
          }
          conditionsError={conditionsError}
          allFields={allFields}
          linkedOperands={linkedOperands}
          people={targets?.people}
          groups={targets?.groups}
          allowWho
          recordless={isSchedule}
          disabled={saving}
          minConditions={0}
          emptyLabel={
            isSchedule
              ? "A scheduled rule runs once, not for a record, so it has no conditions."
              : "No conditions — runs every time the trigger fires."
          }
          firstConditionFieldRef={firstConditionFieldRef}
        />
      )}

      <fieldset className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <legend className="text-xs font-medium">Then</legend>
          {draft.actions.length < 10 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={saving}
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 xl:min-h-8"
                  />
                }
              >
                <Plus aria-hidden="true" />
                Add action
                <ChevronDown
                  aria-hidden="true"
                  className="text-muted-foreground"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="slim-ui min-w-52">
                {availableActionMenuItems.map((item) => (
                  <DropdownMenuItem
                    key={item.kind}
                    className="min-h-11 xl:min-h-8"
                    onClick={() =>
                      onDraftChange({
                        ...draft,
                        actions: [
                          ...draft.actions,
                          defaultActionForKind(item.kind, allFields, targets),
                        ],
                      })
                    }
                  >
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        <RuleActionEditors
          moduleName={moduleName}
          actions={draft.actions}
          allFields={allFields}
          targets={targets}
          targetsLoading={targetsLoading}
          targetsError={targetsError}
          onRetryTargets={onRetryTargets}
          ownTemplateChips={ownTemplateChips}
          linkedTemplateChips={linkedTemplateChips}
          validateTemplate={validateTemplate}
          actionErrors={actionErrors}
          disabled={saving}
          recordless={isSchedule}
          firstActionRef={firstActionRef}
          onChangeAction={(index, nextAction) =>
            onDraftChange({
              ...draft,
              actions: draft.actions.map((item, idx) =>
                idx === index ? nextAction : item,
              ),
            })
          }
          onMoveAction={(index, direction) => {
            const targetIdx = direction === "up" ? index - 1 : index + 1;
            if (targetIdx < 0 || targetIdx >= draft.actions.length) return;
            const nextActions = [...draft.actions];
            const [moved] = nextActions.splice(index, 1);
            nextActions.splice(targetIdx, 0, moved!);
            onDraftChange({ ...draft, actions: nextActions });
          }}
          onRemoveAction={(index) => {
            if (draft.actions.length <= 1) return;
            onDraftChange({
              ...draft,
              actions: draft.actions.filter((_, idx) => idx !== index),
            });
          }}
        />
      </fieldset>

      {tryPanel}

      <div className="flex flex-col gap-1">
        <Toggle
          id={enabledId}
          control="switch"
          label={mode === "create" ? "Off until you turn it on" : "Enabled"}
          checked={mode === "create" ? false : enabled}
          disabled={saving || mode === "create" || inRepair}
          onCheckedChange={onEnabledChange}
        />
        {inRepair ? (
          <p className="text-muted-foreground text-xs">
            Save a valid rule before switching it on.
          </p>
        ) : null}
        {postChannelNames.length > 0 ? (
          <p className="text-muted-foreground text-xs">
            Posts in {postChannelNames.join(", ")} as you
          </p>
        ) : null}
      </div>

      {staleConflict ? (
        <div
          role="alert"
          className="bg-warn-tint text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
        >
          <span>
            Someone changed this rule. Reload it to see their version.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 xl:min-h-8"
            pending={reloading}
            pendingLabel="Reloading…"
            onClick={onReloadRule}
          >
            Reload rule
          </Button>
        </div>
      ) : null}

      {formError ? <FieldInlineAlert message={formError} /> : null}
    </>
  );

  const primaryLabel = mode === "create" ? "Add rule" : "Save changes";

  return (
    <AutomationSheetFrame
      titleText={titleText}
      description={headerDescription}
      closeDisabled={saving}
      saving={saving}
      primaryLabel={primaryLabel}
      pendingLabel="Saving…"
      onCancel={onCancel}
      onSubmit={onSubmit}
      titleAsPlainHeading={titleAsPlainHeading}
    >
      {formFields}
    </AutomationSheetFrame>
  );
}

/**
 * Right-side panel for creating and editing module automations (D12, D13, AC-12);
 * full screen below 640px.
 */
export function RuleEditor({
  moduleId,
  moduleName,
  allFields,
  links,
  modules,
  linkedFieldsByModule,
  primaryFieldId,
  region,
  mode,
  existingRule,
  targets: targetsProp,
  targetsLoading: targetsLoadingProp = false,
  targetsError: targetsErrorProp = false,
  onRetryTargets: onRetryTargetsProp,
  onSaved,
  onClose,
  onReloadRule,
  onEditionRequired,
  returnFocus,
}: RuleEditorProps) {
  const nameContainerRef = useRef<HTMLDivElement | null>(null);
  const whenFieldRef = useRef<HTMLSelectElement | null>(null);
  const whenConditionRef = useRef<HTMLSelectElement | null>(null);
  const whenOffsetRef = useRef<HTMLInputElement | null>(null);
  const whenScheduleRef = useRef<HTMLInputElement | null>(null);
  const firstConditionFieldRef = useRef<HTMLSelectElement | null>(null);
  const firstActionElRef = useRef<HTMLElement | null>(null);
  const submitLock = useRef(false);

  const focusNameInput = () =>
    nameContainerRef.current?.querySelector<HTMLInputElement>("input") ?? null;

  const {
    open: sheetOpen,
    closing,
    requestClose: closeSheet,
    onOpenChangeComplete,
  } = useAutomationSheetPresence(onClose);

  const targetsQuery = useQuery(
    ruleTargetsOptions(moduleId, targetsProp === undefined),
  );
  const targets = targetsProp ?? targetsQuery.data;
  const targetsLoading =
    targetsProp !== undefined ? targetsLoadingProp : targetsQuery.isPending;
  const targetsError =
    targetsProp !== undefined
      ? targetsErrorProp
      : targetsQuery.isError && !targetsQuery.data;
  const retryTargets =
    onRetryTargetsProp ?? (() => void targetsQuery.refetch());

  const [loadedRule, setLoadedRule] = useState<ModuleAutomation | null>(null);
  const activeRule = loadedRule ?? existingRule;

  const linkedOperands = useMemo(
    () =>
      buildConditionLinkedOperands({
        moduleId,
        links,
        linkedFieldsByModule,
      }),
    [moduleId, links, linkedFieldsByModule],
  );

  const templateChips = useMemo(
    () =>
      templateInsertables({
        moduleId,
        fields: allFields,
        links,
        linkedFieldsByModule,
      }),
    [moduleId, allFields, links, linkedFieldsByModule],
  );

  const validateTemplate = (text: string) =>
    validateAutomationTemplate(text, {
      moduleId,
      fields: allFields,
      links,
      linkedFieldsByModule,
    });

  const initialState = useMemo(() => {
    if (mode === "edit" && activeRule) {
      return {
        draft: ruleDraftFromAutomation(activeRule, {
          moduleId,
          fields: allFields,
          links,
          linkedFieldsByModule,
        }),
        enabled: activeRule.enabled,
      };
    }
    return {
      draft: {
        name: "",
        whenKind: "record-created" as WhenKind,
        whenFieldId: "",
        whenCondition: null,
        whenOffsetDays: 0,
        schedule: null,
        match: "all" as const,
        conditions: [],
        actions: [defaultActionForKind("set_field", allFields, targets)],
      },
      enabled: false,
    };
  }, [
    mode,
    activeRule,
    moduleId,
    allFields,
    links,
    linkedFieldsByModule,
    targets,
  ]);

  // The baseline is the draft the panel opened with. Field and target data that arrives later
  // must not make an untouched panel look edited (it hides the starter chips and asks to discard).
  const [baseline] = useState(initialState);
  const [draft, setDraft] = useState<AutomationRuleDraft>(initialState.draft);
  const [enabled, setEnabled] = useState<boolean>(initialState.enabled);
  const [presetApplied, setPresetApplied] = useState(false);

  const [nameError, setNameError] = useState<string | null>(null);
  const [whenFieldError, setWhenFieldError] = useState<string | null>(null);
  const [whenConditionError, setWhenConditionError] = useState<string | null>(
    null,
  );
  const [whenOffsetError, setWhenOffsetError] = useState<string | null>(null);
  const [whenScheduleError, setWhenScheduleError] = useState<string | null>(
    null,
  );
  const [conditionsError, setConditionsError] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<
    Record<number, ActionFieldErrors>
  >({});
  const [formError, setFormError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const clearErrors = () => {
    setNameError(null);
    setWhenFieldError(null);
    setWhenConditionError(null);
    setWhenOffsetError(null);
    setWhenScheduleError(null);
    setConditionsError(null);
    setActionErrors({});
    setFormError(null);
  };

  const isDirty =
    enabled !== baseline.enabled ||
    JSON.stringify(draft) !== JSON.stringify(baseline.draft);

  const showExamples =
    mode === "create" && !presetApplied && !isDirty && draft.name.trim() === "";

  const handleApplyExample = (presetDraft: RulePresetDraft) => {
    const next = applyRulePreset(
      { name: draft.name, isDirty: isDirty || presetApplied },
      presetDraft,
    );
    if (!next) return;
    setPresetApplied(true);
    setDraft(next);
    clearErrors();
    requestAnimationFrame(() => focusNameInput()?.focus());
  };

  const requestClose = () => {
    if (saving || confirmDiscardOpen || closing) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeSheet();
  };

  const focusValidationTarget = (target: RuleDraftValidationTarget) => {
    requestAnimationFrame(() => {
      switch (target.area) {
        case "name":
          focusNameInput()?.focus();
          break;
        case "whenField":
          whenFieldRef.current?.focus();
          break;
        case "whenCondition":
          whenConditionRef.current?.focus();
          break;
        case "whenOffset":
          whenOffsetRef.current?.focus();
          break;
        case "whenSchedule":
          whenScheduleRef.current?.focus();
          break;
        case "conditions":
          firstConditionFieldRef.current?.focus();
          break;
        case "action":
          firstActionElRef.current?.focus();
          break;
        case "form":
          break;
      }
    });
  };

  const applyValidationFailure = (
    target: RuleDraftValidationTarget,
    message: string,
  ) => {
    switch (target.area) {
      case "name":
        setNameError(message);
        break;
      case "whenField":
        setWhenFieldError(message);
        break;
      case "whenCondition":
        setWhenConditionError(message);
        break;
      case "whenOffset":
        setWhenOffsetError(message);
        break;
      case "whenSchedule":
        setWhenScheduleError(message);
        break;
      case "conditions":
        setConditionsError(message);
        break;
      case "action": {
        const key = (target.field ?? "form") as keyof ActionFieldErrors;
        setActionErrors({ [target.index]: { [key]: message } });
        break;
      }
      case "form":
        setFormError(message);
        break;
    }
    focusValidationTarget(target);
  };

  const repairTarget = useMemo<RuleDraftValidationTarget | null>(() => {
    const brokenId = activeRule?.repair?.fieldId?.toLowerCase();
    if (!brokenId) return null;
    if (draft.whenFieldId.toLowerCase() === brokenId) {
      return { area: "whenField" };
    }
    if (
      draft.conditions.some((cond) =>
        isWhoConditionDraft(cond)
          ? cond.fieldId.toLowerCase() === brokenId
          : cond.leftFieldId.toLowerCase() === brokenId ||
            cond.rightFieldId.toLowerCase() === brokenId ||
            cond.rawLeft?.toLowerCase().includes(brokenId),
      )
    ) {
      return { area: "conditions" };
    }
    if (draft.actions.length > 0) {
      return { area: "action", index: 0 };
    }
    return null;
  }, [activeRule?.repair, draft]);

  const repairMessage =
    mode === "edit" && activeRule?.repair
      ? formatAutomationRepairMessage(activeRule.repair, allFields, modules)
      : null;

  const handleReloadRule = async () => {
    if (!activeRule || reloading) return;
    setReloading(true);
    setFormError(null);
    try {
      const fresh =
        (await onReloadRule?.()) ?? (await getModuleAutomation(activeRule.id));
      if (fresh) {
        setLoadedRule(fresh);
        setDraft(
          ruleDraftFromAutomation(fresh, {
            moduleId,
            fields: allFields,
            links,
            linkedFieldsByModule,
          }),
        );
        setEnabled(fresh.enabled);
      }
      setStaleConflict(false);
    } catch {
      setFormError("The rule could not be reloaded. Try again.");
    } finally {
      setReloading(false);
    }
  };

  const submit = async () => {
    if (submitLock.current || saving || closing) return;
    clearErrors();
    setStaleConflict(false);

    const built = rulePayloadFromDraft(draft, {
      fields: allFields,
      linkedOperands,
      targets,
    });
    if (!built.ok) {
      applyValidationFailure(built.target, built.error);
      return;
    }

    submitLock.current = true;
    setSaving(true);
    try {
      if (mode === "create") {
        const created = await createModuleAutomation({
          moduleId,
          ...built.payload,
        });
        onSaved(created, "create");
        closeSheet();
        return;
      }

      if (!activeRule) return;
      const updated = await updateModuleAutomation({
        automationId: activeRule.id,
        updatedAt: activeRule.updatedAt,
        name: built.payload.name,
        whenKind: built.payload.whenKind,
        whenFieldId: built.payload.whenFieldId,
        whenCondition: built.payload.whenCondition,
        whenOffsetDays: built.payload.whenOffsetDays ?? null,
        schedule: built.payload.schedule ?? null,
        match: built.payload.match,
        conditions: built.payload.conditions,
        actions: built.payload.actions,
        enabled: activeRule.repair ? false : enabled,
      });
      onSaved(updated, "edit");
      closeSheet();
    } catch (error) {
      const refusal = getModuleAutomationRefusal(error);
      if (refusal?.kind === "edition_required") {
        onEditionRequired?.(refusal.message);
        setFormError(refusal.message);
      } else if (refusal?.kind === "name_conflict") {
        setNameError(refusal.message);
        focusNameInput()?.focus();
      } else if (refusal?.kind === "stale_automation") {
        setStaleConflict(true);
      } else if (refusal?.kind === "automation_invalid") {
        applyValidationFailure(
          mapAutomationRefusalTarget(refusal.path),
          refusal.message,
        );
      } else if (
        refusal?.kind === "limit_reached" ||
        refusal?.kind === "automation_needs_repair" ||
        refusal?.kind === "poster_cannot_post" ||
        refusal?.kind === "missing_precondition"
      ) {
        setFormError(refusal.message);
      } else {
        setFormError("Changes could not be saved. Try again.");
      }
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const titleText =
    mode === "create"
      ? `New rule for everyone on ${moduleName}`
      : `Edit ${activeRule?.name ?? ""} for everyone on ${moduleName}`;
  const descriptionText =
    draft.whenKind === "schedule"
      ? "Rules run in the background at the times you set."
      : draft.whenKind === "date-reached"
        ? `Rules run in the background as dates on ${moduleName} records arrive.`
        : `Rules run in the background when ${moduleName} records change.`;

  const initialFocus = () => {
    if (mode === "edit" && repairTarget) {
      if (repairTarget.area === "whenField" && whenFieldRef.current) {
        return whenFieldRef.current;
      }
      if (
        repairTarget.area === "conditions" &&
        firstConditionFieldRef.current
      ) {
        return firstConditionFieldRef.current;
      }
      if (repairTarget.area === "action" && firstActionElRef.current) {
        return firstActionElRef.current;
      }
    }
    return mode === "create" ? focusNameInput() : focusNameInput();
  };

  const tryPanel = (
    <RuleTryPanel
      moduleId={moduleId}
      moduleName={moduleName}
      whenKind={draft.whenKind}
      allFields={allFields}
      targets={targets}
      primaryFieldId={primaryFieldId}
      region={region}
      disabled={saving}
      buildDraftPayload={() => {
        const result = rulePayloadFromDraft(draft, {
          fields: allFields,
          linkedOperands,
          targets,
          allowBlankNameForTrial: true,
        });
        if (!result.ok) {
          return { ok: false, error: result.error };
        }
        return { ok: true, automation: result.payload };
      }}
    />
  );

  return (
    <>
      <AutomationSheet
        open={sheetOpen}
        dismissible={!saving && !confirmDiscardOpen && !closing}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
        onOpenChangeComplete={onOpenChangeComplete}
        initialFocus={initialFocus}
        finalFocus={returnFocus}
      >
        <RuleEditorBody
          mode={mode}
          moduleId={moduleId}
          moduleName={moduleName}
          titleText={titleText}
          descriptionText={descriptionText}
          draft={draft}
          onDraftChange={(nextDraft) => {
            setDraft(nextDraft);
            clearErrors();
          }}
          enabled={enabled}
          onEnabledChange={setEnabled}
          allFields={allFields}
          linkedOperands={linkedOperands}
          targets={targets}
          targetsLoading={targetsLoading}
          targetsError={targetsError}
          onRetryTargets={retryTargets}
          ownTemplateChips={templateChips.own}
          linkedTemplateChips={templateChips.linked}
          validateTemplate={validateTemplate}
          links={links}
          linkedFieldsByModule={linkedFieldsByModule}
          nameError={nameError}
          whenFieldError={whenFieldError}
          whenConditionError={whenConditionError}
          whenOffsetError={whenOffsetError}
          whenScheduleError={whenScheduleError}
          conditionsError={conditionsError}
          actionErrors={actionErrors}
          formError={formError}
          repairMessage={repairMessage}
          onFocusBrokenPart={
            repairTarget ? () => focusValidationTarget(repairTarget) : undefined
          }
          staleConflict={staleConflict}
          reloading={reloading}
          onReloadRule={() => void handleReloadRule()}
          saving={saving}
          onCancel={requestClose}
          onSubmit={() => void submit()}
          showExamples={showExamples}
          onApplyExample={handleApplyExample}
          region={region}
          tryPanel={tryPanel}
          nameContainerRef={nameContainerRef}
          whenFieldRef={whenFieldRef}
          whenConditionRef={whenConditionRef}
          whenOffsetRef={whenOffsetRef}
          whenScheduleRef={whenScheduleRef}
          firstConditionFieldRef={firstConditionFieldRef}
          firstActionRef={(node) => {
            firstActionElRef.current = node;
          }}
        />
      </AutomationSheet>

      <AlertDialog
        open={confirmDiscardOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmDiscardOpen(false);
        }}
      >
        <AlertDialogContent className="slim-ui">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your unsaved changes will be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-auto pt-4">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 xl:min-h-9"
              onClick={() => setConfirmDiscardOpen(false)}
            >
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 xl:min-h-9"
              onClick={() => {
                setConfirmDiscardOpen(false);
                closeSheet();
              }}
            >
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

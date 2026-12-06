"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Plus, Trash2 } from "lucide-react";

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
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SheetDescription } from "@/components/ui/sheet";
import { Toggle } from "../../shared/components/ui";
import {
  createModuleGuard,
  deleteModuleGuard,
  getModuleGuardRefusal,
  updateModuleGuard,
  type GuardCondition,
  type GuardKind,
  type GuardMatch,
  type GuardOperator,
  type GuardSeverity,
  type ModuleGuard,
} from "../adapters/guards-api";
import { assignableUsersOptions } from "../adapters/openview-queries";
import type { OpenViewAssignableUser } from "../adapters/views-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  applyGuardPreset,
  defaultGuardLiteralForField,
  getGuardPresets,
  type GuardPresetDraft,
} from "../domain/guard-presets";
import {
  compatibleCompareFields,
  conditionDraftFromWire,
  conditionWireFromDraft,
  GUARD_OPERATOR_LABELS,
  guardDraftErrorTarget,
  guardDraftSentenceParts,
  guardOperatorsForType,
  isGuardConditionField,
  isGuardRequiredTargetField,
  type GuardConditionDraft,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import {
  AUTOMATION_DELETE_DIALOG_CLASS,
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import {
  GuardMessagePreview,
  SentencePartsText,
} from "./guard-message-preview";

export type GuardEditorProps = {
  moduleId: string;
  moduleName: string;
  allFields: readonly OpenViewDataSourceField[];
  mode: "create" | "edit";
  existingGuard?: ModuleGuard;
  onSaved: (guard: ModuleGuard) => void;
  onClose: () => void;
  onReloadGuard?: () => Promise<ModuleGuard | void> | ModuleGuard | void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

export type GuardEditorBodyProps = {
  mode: "create" | "edit";
  moduleName: string;
  titleText: string;
  descriptionText: string;
  name: string;
  onNameChange: (next: string) => void;
  nameError: string | null;
  message: string;
  onMessageChange: (next: string) => void;
  messageError: string | null;
  severity: GuardSeverity;
  onSeverityChange: (next: GuardSeverity) => void;
  kind: GuardKind;
  onKindChange: (next: GuardKind) => void;
  requiredFieldId: string;
  onRequiredFieldChange: (next: string) => void;
  requiredFieldError: string | null;
  match: GuardMatch;
  onMatchChange: (next: GuardMatch) => void;
  conditions: readonly GuardConditionDraft[];
  onConditionChange: (index: number, next: GuardConditionDraft) => void;
  onAddCondition: () => void;
  onRemoveCondition: (index: number) => void;
  conditionsError: string | null;
  enabled: boolean;
  onEnabledChange: (next: boolean) => void;
  inRepair: boolean;
  allFields: readonly OpenViewDataSourceField[];
  assignableUsers?: readonly OpenViewAssignableUser[];
  formError: string | null;
  staleConflict: boolean;
  reloading: boolean;
  onReloadGuard: () => void;
  saving: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  nameContainerRef?: RefObject<HTMLDivElement | null>;
  messageContainerRef?: RefObject<HTMLDivElement | null>;
  requiredFieldRef?: RefObject<HTMLSelectElement | null>;
  firstConditionFieldRef?: RefObject<HTMLSelectElement | null>;
  titleAsPlainHeading?: boolean;
  showExamples?: boolean;
  onApplyExample?: (preset: GuardPresetDraft) => void;
};

function FieldInlineAlert({ id, message }: { id?: string; message: string }) {
  return (
    <p
      id={id}
      role="alert"
      className="text-danger-text flex items-start gap-1.5 text-xs"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

function ConditionValueInput({
  id,
  leftField,
  value,
  disabled,
  assignableUsers,
  onChange,
}: {
  id: string;
  leftField: OpenViewDataSourceField | undefined;
  value: string;
  disabled: boolean;
  assignableUsers?: readonly OpenViewAssignableUser[];
  onChange: (next: string) => void;
}) {
  const effective = leftField
    ? openViewEffectiveFieldType(leftField)
    : "decimal";

  if (effective === "select" && leftField) {
    const options = selectOptions(leftField);
    return (
      <NativeSelect
        id={id}
        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="">Choose an option</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option.id} value={option.id}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }

  if (effective === "boolean") {
    return (
      <NativeSelect
        id={id}
        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
        value={value === "false" ? "false" : "true"}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="true">True</NativeSelectOption>
        <NativeSelectOption value="false">False</NativeSelectOption>
      </NativeSelect>
    );
  }

  if (effective === "user" && assignableUsers && assignableUsers.length > 0) {
    return (
      <NativeSelect
        id={id}
        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="">Choose a person</NativeSelectOption>
        {assignableUsers.map((person) => (
          <NativeSelectOption key={person.id} value={person.id}>
            {person.displayName ?? person.username}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }

  const inputType =
    effective === "number" || effective === "int"
      ? "number"
      : effective === "date"
        ? "date"
        : effective === "datetime"
          ? "datetime-local"
          : "text";

  return (
    <Input
      id={id}
      type={inputType}
      step={
        effective === "int" ? "1" : effective === "number" ? "any" : undefined
      }
      inputMode={effective === "decimal" ? "decimal" : undefined}
      value={value}
      disabled={disabled}
      placeholder={effective === "user" ? "User ID" : "Value"}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Presentational guard editor form inside the right-side guard panel. */
export function GuardEditorBody({
  mode,
  titleText,
  descriptionText,
  name,
  onNameChange,
  nameError,
  message,
  onMessageChange,
  messageError,
  severity,
  onSeverityChange,
  kind,
  onKindChange,
  requiredFieldId,
  onRequiredFieldChange,
  requiredFieldError,
  match,
  onMatchChange,
  conditions,
  onConditionChange,
  onAddCondition,
  onRemoveCondition,
  conditionsError,
  enabled,
  onEnabledChange,
  inRepair,
  allFields,
  assignableUsers,
  formError,
  staleConflict,
  reloading,
  onReloadGuard,
  saving,
  onCancel,
  onSubmit,
  nameContainerRef,
  messageContainerRef,
  requiredFieldRef,
  firstConditionFieldRef,
  titleAsPlainHeading = false,
  showExamples = false,
  onApplyExample,
}: GuardEditorBodyProps) {
  const id = useId();
  const examplesLabelId = `${id}-examples`;
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const messageId = `${id}-message`;
  const messageErrorId = `${id}-message-error`;
  const requiredSelectId = `${id}-required-field`;
  const requiredErrorId = `${id}-required-field-error`;
  const matchId = `${id}-match`;
  const conditionsErrorId = `${id}-conditions-error`;
  const enabledId = `${id}-enabled`;
  const sentenceId = `${id}-sentence`;
  const previewLabelId = `${id}-preview-label`;

  const conditionFields = allFields.filter(isGuardConditionField);
  const requiredTargetFields = allFields.filter(isGuardRequiredTargetField);
  const sentenceParts = guardDraftSentenceParts(
    { kind, severity, match, requiredFieldId, conditions },
    allFields,
  );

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

  const handleLeftFieldChange = (
    index: number,
    cond: GuardConditionDraft,
    nextFieldId: string,
  ) => {
    const nextField = conditionFields.find((item) => item.id === nextFieldId);
    const nextType = nextField
      ? openViewEffectiveFieldType(nextField)
      : "decimal";
    const allowedOps = guardOperatorsForType(nextType);
    const nextOperator = allowedOps.includes(cond.operator)
      ? cond.operator
      : allowedOps[0]!;
    const compatibleRights = compatibleCompareFields(nextField, allFields);
    const keepRightField = compatibleRights.some(
      (item) => item.id === cond.rightFieldId,
    );
    onConditionChange(index, {
      ...cond,
      leftFieldId: nextFieldId,
      rawLeft: undefined,
      operator: nextOperator,
      rightLiteral:
        cond.rightMode === "literal"
          ? nextType === "boolean" || nextType === "select"
            ? defaultGuardLiteralForField(nextField)
            : cond.rightLiteral
          : "",
      rightFieldId: keepRightField ? cond.rightFieldId : "",
    });
  };

  const examplePresets =
    mode === "create" && showExamples && onApplyExample
      ? getGuardPresets(allFields)
      : [];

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

      {inRepair ? (
        <div
          role="status"
          className="bg-warn-tint text-foreground flex items-center gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] px-3 py-2 text-xs"
        >
          <Badge variant="warning" className="shrink-0">
            Needs repair
          </Badge>
          <span>Update the broken field reference and save to re-enable.</span>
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
          value={name}
          disabled={saving}
          onChange={(event) => onNameChange(event.target.value)}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
        />
        {nameError ? (
          <FieldInlineAlert id={nameErrorId} message={nameError} />
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium">What happens</legend>
          <RadioGroup
            value={severity}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onSeverityChange(value as GuardSeverity)}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="refuse" />
              <span>Refuse the save</span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="warn" />
              <span>Warn only</span>
            </label>
          </RadioGroup>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium">Rule</legend>
          <RadioGroup
            value={kind}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onKindChange(value as GuardKind)}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="condition" />
              <span>Check a condition</span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="required_when" />
              <span>Require a field</span>
            </label>
          </RadioGroup>
        </fieldset>
      </div>

      {kind === "required_when" ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={requiredSelectId} className="text-xs font-medium">
            Required field
          </label>
          <NativeSelect
            ref={requiredFieldRef}
            id={requiredSelectId}
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
            value={requiredFieldId}
            disabled={saving}
            aria-invalid={requiredFieldError ? true : undefined}
            aria-describedby={requiredFieldError ? requiredErrorId : undefined}
            onChange={(event) => onRequiredFieldChange(event.target.value)}
          >
            <NativeSelectOption value="">Select a field</NativeSelectOption>
            {requiredTargetFields.map((field) => (
              <NativeSelectOption key={field.id} value={field.id}>
                {field.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {requiredFieldError ? (
            <FieldInlineAlert
              id={requiredErrorId}
              message={requiredFieldError}
            />
          ) : null}
        </div>
      ) : null}

      <fieldset className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <legend className="text-xs font-medium">Conditions</legend>
          <div className="flex items-center gap-2">
            <label
              htmlFor={matchId}
              className="text-muted-foreground text-xs font-medium"
            >
              Match
            </label>
            <NativeSelect
              id={matchId}
              className="[&_select]:min-h-11 xl:[&_select]:min-h-8"
              value={match}
              disabled={saving}
              onChange={(event) =>
                onMatchChange(event.target.value as GuardMatch)
              }
            >
              <NativeSelectOption value="all">
                All conditions
              </NativeSelectOption>
              <NativeSelectOption value="any">Any condition</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          {conditions.map((cond, index) => {
            const leftField = cond.leftFieldId
              ? allFields.find((field) => field.id === cond.leftFieldId)
              : undefined;
            const leftInAvailable = conditionFields.some(
              (field) => field.id === cond.leftFieldId,
            );
            const leftEffective = leftField
              ? openViewEffectiveFieldType(leftField)
              : "decimal";
            const allowedOps = guardOperatorsForType(leftEffective);
            const hasRightOperand =
              cond.operator !== "empty" && cond.operator !== "not_empty";
            const compareFields = compatibleCompareFields(leftField, allFields);

            const fieldSelectId = `${id}-cond-${cond.id}-field`;
            const opSelectId = `${id}-cond-${cond.id}-op`;
            const modeSelectId = `${id}-cond-${cond.id}-mode`;
            const valueInputId = `${id}-cond-${cond.id}-value`;
            const compareFieldId = `${id}-cond-${cond.id}-compare-field`;

            return (
              <div
                key={cond.id}
                role="group"
                aria-label={`Condition ${index + 1}`}
                className="bg-muted/30 flex flex-col gap-2.5 rounded-[var(--radius)] border p-3"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor={fieldSelectId}
                      className="text-muted-foreground text-xs"
                    >
                      Field
                    </label>
                    <NativeSelect
                      ref={index === 0 ? firstConditionFieldRef : undefined}
                      id={fieldSelectId}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={cond.leftFieldId}
                      disabled={saving}
                      aria-invalid={conditionsError ? true : undefined}
                      aria-describedby={
                        conditionsError ? conditionsErrorId : undefined
                      }
                      onChange={(event) =>
                        handleLeftFieldChange(index, cond, event.target.value)
                      }
                    >
                      <NativeSelectOption value="">
                        {cond.rawLeft ? "Custom expression" : "Select a field"}
                      </NativeSelectOption>
                      {cond.leftFieldId && !leftInAvailable ? (
                        <NativeSelectOption value={cond.leftFieldId} disabled>
                          {leftField
                            ? `${leftField.name} (repair)`
                            : "Removed field"}
                        </NativeSelectOption>
                      ) : null}
                      {conditionFields.map((field) => (
                        <NativeSelectOption key={field.id} value={field.id}>
                          {field.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor={opSelectId}
                      className="text-muted-foreground text-xs"
                    >
                      Operator
                    </label>
                    <NativeSelect
                      id={opSelectId}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={cond.operator}
                      disabled={saving}
                      onChange={(event) =>
                        onConditionChange(index, {
                          ...cond,
                          operator: event.target.value as GuardOperator,
                        })
                      }
                    >
                      {allowedOps.map((op) => (
                        <NativeSelectOption key={op} value={op}>
                          {GUARD_OPERATOR_LABELS[op]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>

                  {conditions.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                      aria-label={`Remove condition ${index + 1}`}
                      disabled={saving}
                      onClick={() => onRemoveCondition(index)}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  ) : null}
                </div>

                {hasRightOperand ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-end">
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={modeSelectId}
                        className="text-muted-foreground text-xs"
                      >
                        Compare to
                      </label>
                      <NativeSelect
                        id={modeSelectId}
                        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                        value={cond.rightMode}
                        disabled={saving}
                        onChange={(event) => {
                          const nextMode = event.target.value as
                            "literal" | "field";
                          onConditionChange(index, {
                            ...cond,
                            rightMode: nextMode,
                            rightLiteral:
                              nextMode === "literal"
                                ? defaultGuardLiteralForField(leftField)
                                : "",
                            rightFieldId:
                              nextMode === "field"
                                ? (compareFields[0]?.id ?? "")
                                : "",
                          });
                        }}
                      >
                        <NativeSelectOption value="literal">
                          Value
                        </NativeSelectOption>
                        <NativeSelectOption
                          value="field"
                          disabled={compareFields.length === 0}
                        >
                          Another field
                        </NativeSelectOption>
                      </NativeSelect>
                    </div>

                    {cond.rightMode === "field" ? (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={compareFieldId}
                          className="text-muted-foreground text-xs"
                        >
                          Compare field
                        </label>
                        <NativeSelect
                          id={compareFieldId}
                          className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                          value={cond.rightFieldId}
                          disabled={saving}
                          onChange={(event) =>
                            onConditionChange(index, {
                              ...cond,
                              rightFieldId: event.target.value,
                            })
                          }
                        >
                          <NativeSelectOption value="">
                            Select a field
                          </NativeSelectOption>
                          {compareFields.map((field) => (
                            <NativeSelectOption key={field.id} value={field.id}>
                              {field.name}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={valueInputId}
                          className="text-muted-foreground text-xs"
                        >
                          Value
                        </label>
                        <ConditionValueInput
                          id={valueInputId}
                          leftField={leftField}
                          value={cond.rightLiteral}
                          disabled={saving}
                          assignableUsers={assignableUsers}
                          onChange={(nextValue) =>
                            onConditionChange(index, {
                              ...cond,
                              rightLiteral: nextValue,
                            })
                          }
                        />
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {conditions.length < 10 ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 self-start xl:h-8 xl:min-h-8"
            disabled={saving}
            onClick={onAddCondition}
          >
            <Plus aria-hidden="true" />
            Add condition
          </Button>
        ) : null}

        {conditionsError ? (
          <FieldInlineAlert id={conditionsErrorId} message={conditionsError} />
        ) : null}
      </fieldset>

      <div ref={messageContainerRef} className="flex flex-col gap-1.5">
        <label htmlFor={messageId} className="text-xs font-medium">
          Message
        </label>
        <Input
          id={messageId}
          type="text"
          required
          maxLength={200}
          value={message}
          disabled={saving}
          placeholder="Shown when a save is refused or warned"
          onChange={(event) => onMessageChange(event.target.value)}
          aria-invalid={messageError ? true : undefined}
          aria-describedby={messageError ? messageErrorId : undefined}
        />
        {messageError ? (
          <FieldInlineAlert id={messageErrorId} message={messageError} />
        ) : null}
      </div>

      <div aria-labelledby={previewLabelId} className="flex flex-col gap-1.5">
        <p
          id={previewLabelId}
          className="text-muted-foreground text-xs font-medium"
        >
          What people will see
        </p>
        <GuardMessagePreview severity={severity} message={message} />
      </div>

      <Toggle
        id={enabledId}
        control="switch"
        label="Enabled"
        checked={enabled}
        disabled={saving}
        onCheckedChange={onEnabledChange}
      />

      {staleConflict ? (
        <div
          role="alert"
          className="bg-warn-tint text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
        >
          <span>
            Someone changed this guard. Reload it to see their version.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 xl:min-h-8"
            pending={reloading}
            pendingLabel="Reloading…"
            onClick={onReloadGuard}
          >
            Reload guard
          </Button>
        </div>
      ) : null}

      {formError ? <FieldInlineAlert message={formError} /> : null}
    </>
  );

  const primaryLabel = mode === "create" ? "Add guard" : "Save changes";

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

/** Create/edit right-side panel for synchronous module guards; full screen below 640px. */
export function GuardEditor({
  moduleId,
  moduleName,
  allFields,
  mode,
  existingGuard,
  onSaved,
  onClose,
  onReloadGuard,
  returnFocus,
}: GuardEditorProps) {
  const nameContainerRef = useRef<HTMLDivElement | null>(null);
  const messageContainerRef = useRef<HTMLDivElement | null>(null);
  const focusNameInput = () =>
    nameContainerRef.current?.querySelector<HTMLInputElement>("input") ?? null;
  const focusMessageInput = () =>
    messageContainerRef.current?.querySelector<HTMLInputElement>("input") ??
    null;
  const requiredFieldRef = useRef<HTMLSelectElement | null>(null);
  const firstConditionFieldRef = useRef<HTMLSelectElement | null>(null);
  const submitLock = useRef(false);
  const nextCondId = useRef(1);
  const {
    open: sheetOpen,
    closing,
    requestClose: closeSheet,
    onOpenChangeComplete,
  } = useAutomationSheetPresence(onClose);

  const [loadedGuard, setLoadedGuard] = useState<ModuleGuard | null>(null);
  const activeGuard = loadedGuard ?? existingGuard;

  const conditionFields = useMemo(
    () => allFields.filter(isGuardConditionField),
    [allFields],
  );

  const initialDraft = useMemo(() => {
    if (mode === "edit" && activeGuard) {
      return {
        name: activeGuard.name,
        message: activeGuard.message,
        severity: activeGuard.severity,
        kind: activeGuard.kind,
        requiredFieldId: activeGuard.requiredFieldId ?? "",
        match: activeGuard.match,
        conditions: activeGuard.conditions.map((cond, index) =>
          conditionDraftFromWire(cond, allFields, `init-${index}`),
        ),
        enabled: activeGuard.enabled,
      };
    }
    const firstField = conditionFields[0];
    return {
      name: "",
      message: "",
      severity: "refuse" as GuardSeverity,
      kind: "condition" as GuardKind,
      requiredFieldId: "",
      match: "all" as GuardMatch,
      conditions: [
        {
          id: "init-0",
          leftFieldId: firstField?.id ?? "",
          operator: (firstField &&
          openViewEffectiveFieldType(firstField) === "select"
            ? "="
            : "<") as GuardOperator,
          rightMode: "literal" as const,
          rightLiteral: defaultGuardLiteralForField(firstField),
          rightFieldId: "",
        },
      ],
      enabled: true,
    };
  }, [mode, activeGuard, allFields, conditionFields]);

  const [name, setName] = useState(initialDraft.name);
  const [message, setMessage] = useState(initialDraft.message);
  const [severity, setSeverity] = useState<GuardSeverity>(
    initialDraft.severity,
  );
  const [kind, setKind] = useState<GuardKind>(initialDraft.kind);
  const [requiredFieldId, setRequiredFieldId] = useState(
    initialDraft.requiredFieldId,
  );
  const [match, setMatch] = useState<GuardMatch>(initialDraft.match);
  const [conditions, setConditions] = useState<GuardConditionDraft[]>(
    initialDraft.conditions,
  );
  const [enabled, setEnabled] = useState(initialDraft.enabled);

  const [nameError, setNameError] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [requiredFieldError, setRequiredFieldError] = useState<string | null>(
    null,
  );
  const [conditionsError, setConditionsError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [presetApplied, setPresetApplied] = useState(false);

  const hasUserFieldCondition = conditions.some((cond) => {
    const field = allFields.find((item) => item.id === cond.leftFieldId);
    return field && openViewEffectiveFieldType(field) === "user";
  });
  const usersQuery = useQuery(
    assignableUsersOptions(moduleId, "", hasUserFieldCondition),
  );

  const isDirty =
    name !== initialDraft.name ||
    message !== initialDraft.message ||
    severity !== initialDraft.severity ||
    kind !== initialDraft.kind ||
    requiredFieldId !== initialDraft.requiredFieldId ||
    match !== initialDraft.match ||
    enabled !== initialDraft.enabled ||
    JSON.stringify(conditions) !== JSON.stringify(initialDraft.conditions);

  const showExamples =
    mode === "create" &&
    !presetApplied &&
    !isDirty &&
    name.trim() === "" &&
    message.trim() === "";

  const handleApplyExample = (presetDraft: GuardPresetDraft) => {
    const next = applyGuardPreset(
      { name, message, isDirty: isDirty || presetApplied },
      presetDraft,
    );
    if (!next) return;
    setPresetApplied(true);
    setName(next.name);
    setMessage(next.message);
    setSeverity(next.severity);
    setKind(next.kind);
    setRequiredFieldId(next.requiredFieldId);
    setMatch(next.match);
    setConditions(
      next.conditions.map((cond) => ({
        ...cond,
        id: `preset-${nextCondId.current++}`,
      })),
    );
    setNameError(null);
    setMessageError(null);
    setRequiredFieldError(null);
    setConditionsError(null);
    setFormError(null);
    requestAnimationFrame(() => {
      if (next.kind === "required_when") {
        requiredFieldRef.current?.focus();
      } else {
        firstConditionFieldRef.current?.focus();
      }
    });
  };

  const requestClose = () => {
    if (saving || confirmDiscardOpen || closing) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeSheet();
  };

  const handleReloadGuard = async () => {
    if (!activeGuard || reloading) return;
    setReloading(true);
    setFormError(null);
    try {
      const fresh = await onReloadGuard?.();
      if (fresh) {
        setLoadedGuard(fresh);
        setName(fresh.name);
        setMessage(fresh.message);
        setSeverity(fresh.severity);
        setKind(fresh.kind);
        setRequiredFieldId(fresh.requiredFieldId ?? "");
        setMatch(fresh.match);
        setConditions(
          fresh.conditions.map((cond, index) =>
            conditionDraftFromWire(cond, allFields, `reload-${index}`),
          ),
        );
        setEnabled(fresh.enabled);
      }
      setStaleConflict(false);
    } catch {
      setFormError("The guard could not be reloaded. Try again.");
    } finally {
      setReloading(false);
    }
  };

  const submit = async () => {
    if (submitLock.current || saving || closing) return;
    setNameError(null);
    setMessageError(null);
    setRequiredFieldError(null);
    setConditionsError(null);
    setFormError(null);
    setStaleConflict(false);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError("Enter a guard name.");
      focusNameInput()?.focus();
      return;
    }
    const trimmedMessage = message.trim();
    if (!trimmedMessage) {
      setMessageError("Enter a message.");
      focusMessageInput()?.focus();
      return;
    }
    if (kind === "required_when" && !requiredFieldId) {
      setRequiredFieldError("Choose a required field.");
      requiredFieldRef.current?.focus();
      return;
    }

    const wireConditions: GuardCondition[] = [];
    for (const cond of conditions) {
      const result = conditionWireFromDraft(cond, allFields);
      if (!result.ok) {
        setConditionsError(result.error);
        return;
      }
      wireConditions.push(result.condition);
    }

    submitLock.current = true;
    setSaving(true);
    try {
      if (mode === "create") {
        const created = await createModuleGuard({
          moduleId,
          name: trimmedName,
          kind,
          severity,
          match,
          conditions: wireConditions,
          requiredFieldId: kind === "required_when" ? requiredFieldId : null,
          message: trimmedMessage,
          enabled,
        });
        onSaved(created);
        closeSheet();
        return;
      }

      if (!activeGuard) return;
      const updated = await updateModuleGuard({
        guardId: activeGuard.id,
        updatedAt: activeGuard.updatedAt,
        name: trimmedName,
        kind,
        severity,
        match,
        conditions: wireConditions,
        requiredFieldId: kind === "required_when" ? requiredFieldId : null,
        message: trimmedMessage,
        enabled,
      });
      onSaved(updated);
      closeSheet();
    } catch (error) {
      const refusal = getModuleGuardRefusal(error);
      if (refusal?.kind === "guard_name_conflict") {
        setNameError(refusal.message);
        focusNameInput()?.focus();
      } else if (refusal?.kind === "guard_invalid") {
        const target = guardDraftErrorTarget(refusal.message);
        if (target === "requiredField") {
          setRequiredFieldError(refusal.message);
          requiredFieldRef.current?.focus();
        } else if (target === "conditions") {
          setConditionsError(refusal.message);
          firstConditionFieldRef.current?.focus();
        } else {
          setFormError(refusal.message);
        }
      } else if (refusal?.kind === "stale_guard") {
        setStaleConflict(true);
      } else if (
        refusal?.kind === "edition_required" ||
        refusal?.kind === "limit_reached"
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
      ? `New guard for everyone on ${moduleName}`
      : `Edit ${activeGuard?.name ?? ""} for everyone on ${moduleName}`;
  const descriptionText = `Checks run whenever anyone saves a ${moduleName} record.`;

  const initialFocus = () =>
    mode === "create"
      ? focusNameInput()
      : (firstConditionFieldRef.current ?? focusMessageInput());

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
        <GuardEditorBody
          mode={mode}
          moduleName={moduleName}
          titleText={titleText}
          descriptionText={descriptionText}
          name={name}
          onNameChange={(next) => {
            setName(next);
            if (nameError) setNameError(null);
          }}
          nameError={nameError}
          message={message}
          onMessageChange={(next) => {
            setMessage(next);
            if (messageError) setMessageError(null);
          }}
          messageError={messageError}
          severity={severity}
          onSeverityChange={setSeverity}
          kind={kind}
          onKindChange={(next) => {
            setKind(next);
            if (next === "condition" && requiredFieldError) {
              setRequiredFieldError(null);
            }
          }}
          requiredFieldId={requiredFieldId}
          onRequiredFieldChange={(next) => {
            setRequiredFieldId(next);
            if (requiredFieldError) setRequiredFieldError(null);
          }}
          requiredFieldError={requiredFieldError}
          match={match}
          onMatchChange={setMatch}
          conditions={conditions}
          onConditionChange={(index, nextCond) => {
            setConditions((prev) =>
              prev.map((item, idx) => (idx === index ? nextCond : item)),
            );
            if (conditionsError) setConditionsError(null);
          }}
          onAddCondition={() => {
            const firstField = conditionFields[0];
            const id = `added-${nextCondId.current++}`;
            setConditions((prev) => [
              ...prev,
              {
                id,
                leftFieldId: firstField?.id ?? "",
                operator:
                  firstField &&
                  openViewEffectiveFieldType(firstField) === "select"
                    ? "="
                    : "<",
                rightMode: "literal",
                rightLiteral: defaultGuardLiteralForField(firstField),
                rightFieldId: "",
              },
            ]);
          }}
          onRemoveCondition={(index) => {
            setConditions((prev) => prev.filter((_, idx) => idx !== index));
            if (conditionsError) setConditionsError(null);
          }}
          conditionsError={conditionsError}
          enabled={enabled}
          onEnabledChange={setEnabled}
          inRepair={Boolean(activeGuard?.repair)}
          allFields={allFields}
          assignableUsers={usersQuery.data?.items}
          formError={formError}
          staleConflict={staleConflict}
          reloading={reloading}
          onReloadGuard={() => void handleReloadGuard()}
          saving={saving}
          onCancel={requestClose}
          onSubmit={() => void submit()}
          nameContainerRef={nameContainerRef}
          messageContainerRef={messageContainerRef}
          requiredFieldRef={requiredFieldRef}
          firstConditionFieldRef={firstConditionFieldRef}
          showExamples={showExamples}
          onApplyExample={handleApplyExample}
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

export type GuardDeleteContentProps = {
  guardName: string;
  moduleName: string;
  error: string | null;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  titleAsPlainHeading?: boolean;
};

/** Presentational body of the guard delete confirmation dialog. */
export function GuardDeleteContent({
  guardName,
  moduleName,
  error,
  deleting,
  onCancel,
  onConfirm,
  titleAsPlainHeading = false,
}: GuardDeleteContentProps) {
  const descriptionText = `${guardName} stops checking ${moduleName} records for everyone.`;
  const titleNode = titleAsPlainHeading ? (
    <h2 className="text-base font-semibold">Delete {guardName}?</h2>
  ) : (
    <AlertDialogTitle>Delete {guardName}?</AlertDialogTitle>
  );
  const descriptionNode = titleAsPlainHeading ? (
    <p className="text-muted-foreground text-sm">{descriptionText}</p>
  ) : (
    <AlertDialogDescription>{descriptionText}</AlertDialogDescription>
  );

  return (
    <>
      <AlertDialogHeader>
        {titleNode}
        {descriptionNode}
      </AlertDialogHeader>

      {error ? (
        <p
          role="alert"
          className="text-danger-text mt-3 flex items-start gap-1.5 text-xs"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span>{error}</span>
        </p>
      ) : null}

      <AlertDialogFooter className="mt-auto pt-4">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 xl:min-h-9"
          disabled={deleting}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          className="min-h-11 xl:min-h-9"
          pending={deleting}
          pendingLabel="Deleting…"
          onClick={onConfirm}
        >
          Delete guard
        </Button>
      </AlertDialogFooter>
    </>
  );
}

/** Confirmation dialog for soft-closing a module guard. */
export function GuardDeleteDialog({
  guard,
  moduleName,
  onClose,
  onDeleted,
  returnFocus,
}: {
  guard: Pick<ModuleGuard, "id" | "name"> | null;
  moduleName: string;
  onClose: () => void;
  onDeleted: (
    guard: Pick<ModuleGuard, "id" | "name">,
    statusMessage: string,
  ) => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
}) {
  const [trackedId, setTrackedId] = useState<string | null>(guard?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletedMessage, setDeletedMessage] = useState<string | null>(null);
  const deleteLock = useRef(false);

  const nextId = guard?.id ?? null;
  if (nextId !== trackedId) {
    setTrackedId(nextId);
    setError(null);
    setDeleting(false);
    if (nextId !== null) setDeletedMessage(null);
  }

  const handleConfirm = async () => {
    if (!guard || deleteLock.current || deleting) return;
    deleteLock.current = true;
    setDeleting(true);
    setError(null);
    try {
      await deleteModuleGuard(guard.id);
      const statusMessage = `${guard.name} deleted.`;
      setDeletedMessage(statusMessage);
      onDeleted(guard, statusMessage);
    } catch {
      setError(`${guard.name} could not be deleted. Try again.`);
    } finally {
      deleteLock.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <AlertDialog
        open={guard !== null}
        dismissible={!deleting}
        onOpenChange={(open) => {
          if (!open && !deleting) onClose();
        }}
      >
        <AlertDialogContent
          className={AUTOMATION_DELETE_DIALOG_CLASS}
          finalFocus={returnFocus}
        >
          {guard ? (
            <GuardDeleteContent
              guardName={guard.name}
              moduleName={moduleName}
              error={error}
              deleting={deleting}
              onCancel={() => {
                if (!deleting) onClose();
              }}
              onConfirm={() => void handleConfirm()}
            />
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
      {guard === null && deletedMessage ? (
        <p role="status" className="sr-only">
          {deletedMessage}
        </p>
      ) : null}
    </>
  );
}

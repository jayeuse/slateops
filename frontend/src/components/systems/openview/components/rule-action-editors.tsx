"use client";

import { useId, useRef } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

import { FieldErrorText } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type {
  AutomationTargetField,
  AutomationTargets,
} from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { isOtherDepartmentModule } from "../domain/approval-words";
import { operandOptions } from "../domain/calculated-expression";
import { defaultGuardLiteralForField } from "../domain/guard-presets";
import {
  compatibleCompareFields,
  isGuardConditionField,
  isGuardRequiredTargetField,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import type {
  AutomationActionDraft,
  TemplateChipItem,
  TemplateValidationResult,
} from "../domain/rule-words";
import { ConditionValueInput } from "./condition-rows";
import {
  PeopleCheckSkeleton,
  SelectShellSkeleton,
} from "./openview-sheet-skeletons";
import { TemplateTextInput } from "./template-text-input";

const NUMERIC_TYPES = new Set<OpenViewDataSourceField["type"]>([
  "number",
  "decimal",
  "int",
]);

const ACTION_KIND_LABELS: Record<AutomationActionDraft["kind"], string> = {
  set_field: "Set a field",
  create_record: "Create a linked record",
  notify: "Notify people",
  post: "Post in a channel",
  board_card: "Add a Board card",
};

const CHIP_BUTTON_CLASS =
  "bg-accent text-accent-foreground hover:over-tint-hover focus-visible:outline-ring min-h-11 min-w-11 rounded-md px-3 text-xs outline-offset-1 focus-visible:outline-2 xl:min-h-6 xl:min-w-0 xl:px-2";

export type ActionFieldErrors = {
  fieldId?: string;
  value?: string;
  moduleId?: string;
  linkFieldId?: string;
  values?: string;
  recipients?: string;
  conversationId?: string;
  stageId?: string;
  title?: string;
  description?: string;
  message?: string;
  form?: string;
};

/**
 * Single-line expression input with `{Field}` insert chips for numeric
 * same-record expressions (set-field math and threshold limits, Q6).
 */
export function RuleExpressionInput({
  id,
  label,
  value,
  onChange,
  numericFields,
  placeholder = "{Salary} * 0.1",
  disabled = false,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  numericFields: readonly OpenViewDataSourceField[];
  placeholder?: string;
  disabled?: boolean;
  error?: string | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const errorId = `${id}-error`;

  const focusInput = () =>
    containerRef.current?.querySelector<HTMLInputElement>("input") ?? null;

  const insertToken = (fieldName: string) => {
    if (disabled) return;
    const snippet = `{${fieldName}}`;
    const el = focusInput();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    const caret = start + snippet.length;
    requestAnimationFrame(() => {
      const target = focusInput();
      target?.focus();
      target?.setSelectionRange(caret, caret);
    });
  };

  return (
    <div ref={containerRef} className="flex flex-col gap-2">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <Input
        id={id}
        type="text"
        spellCheck={false}
        autoComplete="off"
        maxLength={1000}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        className="font-mono"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? <FieldErrorText id={errorId}>{error}</FieldErrorText> : null}
      {numericFields.length > 0 ? (
        <div
          role="group"
          aria-label="Insert a numeric field"
          className="flex flex-wrap gap-1"
        >
          {numericFields.map((field) => (
            <button
              key={field.id}
              type="button"
              disabled={disabled}
              className={CHIP_BUTTON_CLASS}
              onClick={() => insertToken(field.name)}
            >
              {`{${field.name}}`}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function targetFieldAsDataSourceField(
  field: AutomationTargetField,
  moduleId: string,
): OpenViewDataSourceField {
  return {
    id: field.id,
    moduleId,
    name: field.name,
    type: field.type as OpenViewDataSourceField["type"],
    required: field.required,
    position: 0,
    config: field.options ? { options: field.options } : {},
  };
}

function isWritableTargetField(field: { type: string }): boolean {
  return field.type !== "calculated" && field.type !== "relationship";
}

function ValueSpecEditor({
  idPrefix,
  targetField,
  valueMode,
  literal,
  copyFieldId,
  expression,
  allFields,
  numericSourceFields,
  people,
  disabled,
  recordless = false,
  error,
  onChange,
}: {
  idPrefix: string;
  targetField: OpenViewDataSourceField | undefined;
  valueMode: "literal" | "copy" | "expression";
  literal: string;
  copyFieldId: string;
  expression: string;
  allFields: readonly OpenViewDataSourceField[];
  numericSourceFields: readonly OpenViewDataSourceField[];
  people?: readonly { id: string; name: string }[];
  disabled: boolean;
  recordless?: boolean;
  error?: string;
  onChange: (next: {
    valueMode: "literal" | "copy" | "expression";
    literal: string;
    copyFieldId: string;
    expression: string;
  }) => void;
}) {
  const modeId = `${idPrefix}-mode`;
  const valId = `${idPrefix}-val`;
  const copyId = `${idPrefix}-copy`;
  const exprId = `${idPrefix}-expr`;
  const effective = targetField
    ? openViewEffectiveFieldType(targetField)
    : "text";
  const allowExpression = !recordless && NUMERIC_TYPES.has(effective);
  const copyCandidates = compatibleCompareFields(targetField, allFields);
  const fixedOnly = recordless && valueMode === "literal";
  const effectiveError =
    error ??
    (recordless && valueMode !== "literal"
      ? "Not available on a schedule"
      : undefined);

  return (
    <div className="flex flex-col gap-2">
      <div
        className={
          fixedOnly
            ? "flex flex-col gap-1"
            : "grid grid-cols-1 gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-end"
        }
      >
        {!fixedOnly ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={modeId} className="text-muted-foreground text-xs">
              Value source
            </label>
            <NativeSelect
              id={modeId}
              className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={valueMode}
              disabled={disabled}
              onChange={(event) => {
                const nextMode = event.target.value as
                  "literal" | "copy" | "expression";
                onChange({
                  valueMode: nextMode,
                  literal:
                    nextMode === "literal"
                      ? defaultGuardLiteralForField(targetField)
                      : "",
                  copyFieldId:
                    nextMode === "copy" ? (copyCandidates[0]?.id ?? "") : "",
                  expression: nextMode === "expression" ? expression : "",
                });
              }}
            >
              <NativeSelectOption value="literal">
                Fixed value
              </NativeSelectOption>
              {!recordless || valueMode === "copy" ? (
                <NativeSelectOption
                  value="copy"
                  disabled={recordless || copyCandidates.length === 0}
                >
                  Copy a field
                </NativeSelectOption>
              ) : null}
              {allowExpression || valueMode === "expression" ? (
                <NativeSelectOption value="expression" disabled={recordless}>
                  Expression
                </NativeSelectOption>
              ) : null}
            </NativeSelect>
          </div>
        ) : null}

        {valueMode === "copy" ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={copyId} className="text-muted-foreground text-xs">
              Copy from
            </label>
            <NativeSelect
              id={copyId}
              className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={copyFieldId}
              disabled={disabled}
              onChange={(event) =>
                onChange({
                  valueMode: "copy",
                  literal: "",
                  copyFieldId: event.target.value,
                  expression: "",
                })
              }
            >
              <NativeSelectOption value="">Select a field</NativeSelectOption>
              {copyCandidates.map((field) => (
                <NativeSelectOption key={field.id} value={field.id}>
                  {field.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        ) : valueMode === "literal" ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={valId} className="text-muted-foreground text-xs">
              Value
            </label>
            <ConditionValueInput
              id={valId}
              leftField={targetField}
              value={literal}
              disabled={disabled}
              people={people}
              onChange={(nextValue) =>
                onChange({
                  valueMode: "literal",
                  literal: nextValue,
                  copyFieldId: "",
                  expression: "",
                })
              }
            />
          </div>
        ) : null}
      </div>

      {valueMode === "expression" ? (
        <RuleExpressionInput
          id={exprId}
          label="Expression"
          value={expression}
          numericFields={numericSourceFields}
          disabled={disabled}
          error={effectiveError}
          onChange={(nextExpr) =>
            onChange({
              valueMode: "expression",
              literal: "",
              copyFieldId: "",
              expression: nextExpr,
            })
          }
        />
      ) : effectiveError ? (
        <FieldErrorText>{effectiveError}</FieldErrorText>
      ) : null}
    </div>
  );
}

function toggleListId(list: readonly string[], itemId: string): string[] {
  return list.includes(itemId)
    ? list.filter((entry) => entry !== itemId)
    : [...list, itemId];
}

export type RuleActionEditorsProps = {
  moduleName: string;
  /** The module's own department; marks target modules of other departments (A1). */
  departmentId?: string;
  actions: readonly AutomationActionDraft[];
  allFields: readonly OpenViewDataSourceField[];
  targets?: AutomationTargets;
  targetsLoading?: boolean;
  targetsError?: boolean;
  onRetryTargets?: () => void;
  ownTemplateChips: readonly TemplateChipItem[];
  linkedTemplateChips: readonly TemplateChipItem[];
  validateTemplate: (text: string) => TemplateValidationResult;
  actionErrors?: Readonly<Record<number, ActionFieldErrors>>;
  disabled?: boolean;
  recordless?: boolean;
  onChangeAction: (index: number, next: AutomationActionDraft) => void;
  onMoveAction: (index: number, direction: "up" | "down") => void;
  onRemoveAction: (index: number) => void;
  firstActionRef?: (node: HTMLElement | null) => void;
};

/**
 * Ordered list of per-kind automation action editors (set_field, create_record,
 * notify, post, board_card) with accessible reorder and remove controls.
 */
export function RuleActionEditors({
  moduleName,
  departmentId,
  actions,
  allFields,
  targets,
  targetsLoading = false,
  targetsError = false,
  onRetryTargets,
  ownTemplateChips,
  linkedTemplateChips,
  validateTemplate,
  actionErrors = {},
  disabled = false,
  recordless = false,
  onChangeAction,
  onMoveAction,
  onRemoveAction,
  firstActionRef,
}: RuleActionEditorsProps) {
  const id = useId();
  const writableOwnFields = allFields.filter(isGuardRequiredTargetField);
  const numericSourceFields = operandOptions(allFields);
  const userFields = allFields.filter(
    (field) =>
      isGuardConditionField(field) &&
      openViewEffectiveFieldType(field) === "user",
  );

  return (
    <div className="flex flex-col gap-3">
      {actions.map((action, index) => {
        const errors = actionErrors[index] ?? {};
        const actionPrefix = `${id}-act-${index}`;
        const label = `Action ${index + 1}: ${ACTION_KIND_LABELS[action.kind]}`;

        return (
          <div
            key={`${action.kind}-${index}`}
            role="group"
            aria-label={label}
            className="bg-popover rounded-container flex flex-col gap-3 border p-3 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold">
                {index + 1}. {ACTION_KIND_LABELS[action.kind]}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 xl:size-8"
                  aria-label={`Move action ${index + 1} up`}
                  disabled={disabled || index === 0}
                  onClick={() => onMoveAction(index, "up")}
                >
                  <ArrowUp aria-hidden="true" className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 xl:size-8"
                  aria-label={`Move action ${index + 1} down`}
                  disabled={disabled || index === actions.length - 1}
                  onClick={() => onMoveAction(index, "down")}
                >
                  <ArrowDown aria-hidden="true" className="size-4" />
                </Button>
                {actions.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-8"
                    aria-label={`Remove action ${index + 1}`}
                    disabled={disabled}
                    onClick={() => onRemoveAction(index)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>
            </div>

            {action.kind === "set_field" ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${actionPrefix}-field`}
                    className="text-muted-foreground text-xs"
                  >
                    Field to update
                  </label>
                  <NativeSelect
                    ref={index === 0 ? firstActionRef : undefined}
                    id={`${actionPrefix}-field`}
                    className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                    value={action.fieldId}
                    disabled={disabled}
                    aria-invalid={errors.fieldId ? true : undefined}
                    aria-describedby={
                      errors.fieldId ? `${actionPrefix}-field-error` : undefined
                    }
                    onChange={(event) => {
                      const nextFieldId = event.target.value;
                      const nextTarget = writableOwnFields.find(
                        (f) => f.id === nextFieldId,
                      );
                      const nextEffective = nextTarget
                        ? openViewEffectiveFieldType(nextTarget)
                        : "text";
                      const keepMode =
                        action.valueMode === "expression" &&
                        !NUMERIC_TYPES.has(nextEffective)
                          ? "literal"
                          : action.valueMode;
                      onChangeAction(index, {
                        ...action,
                        fieldId: nextFieldId,
                        valueMode: keepMode,
                        literal:
                          keepMode === "literal"
                            ? defaultGuardLiteralForField(nextTarget)
                            : "",
                        copyFieldId: "",
                      });
                    }}
                  >
                    <NativeSelectOption value="">
                      Select a field
                    </NativeSelectOption>
                    {writableOwnFields.map((field) => (
                      <NativeSelectOption key={field.id} value={field.id}>
                        {field.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {errors.fieldId ? (
                    <FieldErrorText id={`${actionPrefix}-field-error`}>
                      {errors.fieldId}
                    </FieldErrorText>
                  ) : null}
                </div>

                <ValueSpecEditor
                  idPrefix={`${actionPrefix}-val`}
                  targetField={writableOwnFields.find(
                    (f) => f.id === action.fieldId,
                  )}
                  valueMode={action.valueMode}
                  literal={action.literal}
                  copyFieldId={action.copyFieldId}
                  expression={action.expression}
                  allFields={allFields}
                  numericSourceFields={numericSourceFields}
                  people={targets?.people}
                  disabled={disabled}
                  recordless={recordless}
                  error={errors.value}
                  onChange={(nextVal) =>
                    onChangeAction(index, {
                      ...action,
                      ...nextVal,
                    })
                  }
                />
              </div>
            ) : null}

            {action.kind === "create_record" ? (
              targetsError ? (
                <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
                  <span>Department targets could not load.</span>
                  {onRetryTargets ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11 xl:min-h-7"
                      onClick={onRetryTargets}
                    >
                      Try again
                    </Button>
                  ) : null}
                </div>
              ) : targetsLoading ? (
                <SelectShellSkeleton selectClassName="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />
              ) : (
                <CreateRecordActionBody
                  actionPrefix={actionPrefix}
                  moduleName={moduleName}
                  departmentId={departmentId}
                  action={action}
                  modules={targets?.modules ?? []}
                  allFields={allFields}
                  numericSourceFields={numericSourceFields}
                  people={targets?.people}
                  errors={errors}
                  disabled={disabled}
                  recordless={recordless}
                  firstSelectRef={index === 0 ? firstActionRef : undefined}
                  onChange={(next) => onChangeAction(index, next)}
                />
              )
            ) : null}

            {action.kind === "notify" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <fieldset className="flex flex-col gap-2">
                    <legend className="text-muted-foreground text-xs font-medium">
                      People
                    </legend>
                    {targetsLoading ? (
                      <PeopleCheckSkeleton />
                    ) : !targets?.people.length ? (
                      <p className="text-muted-foreground text-xs">
                        No module readers listed.
                      </p>
                    ) : (
                      <div className="flex max-h-36 flex-col gap-1 overflow-y-auto pr-1">
                        {targets.people.map((person) => (
                          <label
                            key={person.id}
                            className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-xs xl:min-h-8"
                          >
                            <Checkbox
                              checked={action.userIds.includes(person.id)}
                              disabled={disabled}
                              onCheckedChange={() =>
                                onChangeAction(index, {
                                  ...action,
                                  userIds: toggleListId(
                                    action.userIds,
                                    person.id,
                                  ),
                                })
                              }
                            />
                            <span className="min-w-0 wrap-anywhere">
                              {person.name}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </fieldset>

                  <div className="flex flex-col gap-3">
                    {targets?.groups.length ? (
                      <fieldset className="flex flex-col gap-2">
                        <legend className="text-muted-foreground text-xs font-medium">
                          Groups
                        </legend>
                        <div className="flex max-h-32 flex-col gap-1 overflow-y-auto pr-1">
                          {targets.groups.map((group) => (
                            <label
                              key={group.id}
                              className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-xs xl:min-h-8"
                            >
                              <Checkbox
                                checked={action.groupIds.includes(group.id)}
                                disabled={disabled}
                                onCheckedChange={() =>
                                  onChangeAction(index, {
                                    ...action,
                                    groupIds: toggleListId(
                                      action.groupIds,
                                      group.id,
                                    ),
                                  })
                                }
                              />
                              <span className="min-w-0 wrap-anywhere">
                                {group.name}
                              </span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ) : null}

                    {userFields.length > 0 &&
                    (!recordless || action.userFieldIds.length > 0) ? (
                      <fieldset className="flex flex-col gap-2">
                        <legend className="text-muted-foreground text-xs font-medium">
                          Person fields on this record
                        </legend>
                        <div className="flex flex-col gap-1">
                          {userFields.map((field) => (
                            <label
                              key={field.id}
                              className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-xs xl:min-h-8"
                            >
                              <Checkbox
                                checked={action.userFieldIds.includes(field.id)}
                                disabled={disabled}
                                onCheckedChange={() =>
                                  onChangeAction(index, {
                                    ...action,
                                    userFieldIds: toggleListId(
                                      action.userFieldIds,
                                      field.id,
                                    ),
                                  })
                                }
                              />
                              <span className="min-w-0 wrap-anywhere">
                                the person in {field.name}
                              </span>
                            </label>
                          ))}
                        </div>
                        {recordless && action.userFieldIds.length > 0 ? (
                          <FieldErrorText>
                            Not available on a schedule
                          </FieldErrorText>
                        ) : null}
                      </fieldset>
                    ) : null}
                  </div>
                </div>
                {errors.recipients ? (
                  <FieldErrorText>{errors.recipients}</FieldErrorText>
                ) : null}
                <TemplateTextInput
                  label="Message"
                  value={action.message}
                  maxLength={300}
                  disabled={disabled}
                  recordless={recordless}
                  ownChips={ownTemplateChips}
                  linkedChips={linkedTemplateChips}
                  validation={validateTemplate(action.message)}
                  error={errors.message}
                  textareaRef={index === 0 ? firstActionRef : undefined}
                  onChange={(nextMsg) =>
                    onChangeAction(index, { ...action, message: nextMsg })
                  }
                />
              </div>
            ) : null}

            {action.kind === "post" ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${actionPrefix}-channel`}
                    className="text-muted-foreground text-xs"
                  >
                    Channel
                  </label>
                  {targetsLoading ? (
                    <SelectShellSkeleton selectClassName="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />
                  ) : !targets?.channels.length ? (
                    <p className="text-muted-foreground text-xs">
                      No active channels in this department.
                    </p>
                  ) : (
                    <NativeSelect
                      ref={index === 0 ? firstActionRef : undefined}
                      id={`${actionPrefix}-channel`}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={action.conversationId}
                      disabled={disabled}
                      aria-invalid={errors.conversationId ? true : undefined}
                      aria-describedby={
                        errors.conversationId
                          ? `${actionPrefix}-channel-error`
                          : undefined
                      }
                      onChange={(event) =>
                        onChangeAction(index, {
                          ...action,
                          conversationId: event.target.value,
                        })
                      }
                    >
                      <NativeSelectOption value="">
                        Select a channel
                      </NativeSelectOption>
                      {targets.channels.map((channel) => (
                        <NativeSelectOption key={channel.id} value={channel.id}>
                          #{channel.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                  {errors.conversationId ? (
                    <FieldErrorText id={`${actionPrefix}-channel-error`}>
                      {errors.conversationId}
                    </FieldErrorText>
                  ) : null}
                </div>

                <TemplateTextInput
                  label="Message"
                  value={action.message}
                  maxLength={1000}
                  disabled={disabled}
                  recordless={recordless}
                  ownChips={ownTemplateChips}
                  linkedChips={linkedTemplateChips}
                  validation={validateTemplate(action.message)}
                  error={errors.message}
                  onChange={(nextMsg) =>
                    onChangeAction(index, { ...action, message: nextMsg })
                  }
                />
              </div>
            ) : null}

            {action.kind === "board_card" ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${actionPrefix}-stage`}
                    className="text-muted-foreground text-xs"
                  >
                    Stage
                  </label>
                  {targetsLoading ? (
                    <p className="text-muted-foreground text-xs">
                      Loading Board stages…
                    </p>
                  ) : !targets?.board ? (
                    <p className="text-muted-foreground text-xs">
                      No active Board in this department.
                    </p>
                  ) : (
                    <NativeSelect
                      ref={index === 0 ? firstActionRef : undefined}
                      id={`${actionPrefix}-stage`}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={action.stageId}
                      disabled={disabled}
                      aria-invalid={errors.stageId ? true : undefined}
                      aria-describedby={
                        errors.stageId
                          ? `${actionPrefix}-stage-error`
                          : undefined
                      }
                      onChange={(event) =>
                        onChangeAction(index, {
                          ...action,
                          stageId: event.target.value,
                        })
                      }
                    >
                      <NativeSelectOption value="">
                        First active stage
                      </NativeSelectOption>
                      {targets.board.stages.map((stage) => (
                        <NativeSelectOption key={stage.id} value={stage.id}>
                          {stage.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                  {errors.stageId ? (
                    <FieldErrorText id={`${actionPrefix}-stage-error`}>
                      {errors.stageId}
                    </FieldErrorText>
                  ) : null}
                </div>

                <TemplateTextInput
                  label="Card title"
                  value={action.title}
                  maxLength={200}
                  rows={2}
                  disabled={disabled}
                  recordless={recordless}
                  ownChips={ownTemplateChips}
                  linkedChips={linkedTemplateChips}
                  validation={validateTemplate(action.title)}
                  error={errors.title}
                  onChange={(nextTitle) =>
                    onChangeAction(index, { ...action, title: nextTitle })
                  }
                />

                <TemplateTextInput
                  label="Description (optional)"
                  value={action.description}
                  maxLength={5000}
                  rows={2}
                  disabled={disabled}
                  recordless={recordless}
                  ownChips={ownTemplateChips}
                  linkedChips={linkedTemplateChips}
                  validation={validateTemplate(action.description)}
                  error={errors.description}
                  onChange={(nextDesc) =>
                    onChangeAction(index, { ...action, description: nextDesc })
                  }
                />
              </div>
            ) : null}

            {recordless && action.kind === "set_field" ? (
              <FieldErrorText>
                {errors.form ?? "Not available on a schedule"}
              </FieldErrorText>
            ) : errors.form ? (
              <FieldErrorText>{errors.form}</FieldErrorText>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function CreateRecordActionBody({
  actionPrefix,
  moduleName,
  departmentId,
  action,
  modules,
  allFields,
  numericSourceFields,
  people,
  errors,
  disabled,
  recordless = false,
  firstSelectRef,
  onChange,
}: {
  actionPrefix: string;
  moduleName: string;
  departmentId?: string;
  action: Extract<AutomationActionDraft, { kind: "create_record" }>;
  modules: AutomationTargets["modules"];
  allFields: readonly OpenViewDataSourceField[];
  numericSourceFields: readonly OpenViewDataSourceField[];
  people?: readonly { id: string; name: string }[];
  errors: ActionFieldErrors;
  disabled: boolean;
  recordless?: boolean;
  firstSelectRef?: (node: HTMLElement | null) => void;
  onChange: (
    next: Extract<AutomationActionDraft, { kind: "create_record" }>,
  ) => void;
}) {
  const selectedModule = modules.find((mod) => mod.id === action.moduleId);
  const selectedOtherDepartment = selectedModule
    ? isOtherDepartmentModule(selectedModule, departmentId)
    : false;
  const availableLinks = selectedModule?.linksToThis ?? [];
  const writableTargetFields = (selectedModule?.fields ?? []).filter(
    isWritableTargetField,
  );
  const usedTargetIds = new Set(action.values.map((entry) => entry.fieldId));

  return (
    <div className="flex flex-col gap-3">
      <div
        className={
          recordless
            ? "flex flex-col gap-1"
            : "grid grid-cols-1 gap-2 sm:grid-cols-2"
        }
      >
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${actionPrefix}-mod`}
            className="text-muted-foreground text-xs"
          >
            Module
          </label>
          <NativeSelect
            ref={firstSelectRef}
            id={`${actionPrefix}-mod`}
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
            value={action.moduleId}
            disabled={disabled}
            aria-invalid={errors.moduleId ? true : undefined}
            aria-describedby={
              errors.moduleId ? `${actionPrefix}-mod-error` : undefined
            }
            onChange={(event) => {
              const nextModId = event.target.value;
              const nextMod = modules.find((mod) => mod.id === nextModId);
              onChange({
                kind: "create_record",
                moduleId: nextModId,
                linkFieldId: recordless
                  ? ""
                  : (nextMod?.linksToThis[0]?.id ?? ""),
                values: [],
              });
            }}
          >
            <NativeSelectOption value="">Select a module</NativeSelectOption>
            {modules.map((mod) => (
              <NativeSelectOption key={mod.id} value={mod.id}>
                {isOtherDepartmentModule(mod, departmentId) &&
                mod.departmentName
                  ? `${mod.name} (${mod.departmentName})`
                  : mod.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {errors.moduleId ? (
            <FieldErrorText id={`${actionPrefix}-mod-error`}>
              {errors.moduleId}
            </FieldErrorText>
          ) : null}
          {selectedOtherDepartment && selectedModule?.departmentName ? (
            <p className="text-muted-foreground text-xs">
              Needs {selectedModule.departmentName} approval before it can turn
              on.
            </p>
          ) : null}
        </div>

        {!recordless ? (
          <div className="flex flex-col gap-1">
            <label
              htmlFor={`${actionPrefix}-link`}
              className="text-muted-foreground text-xs"
            >
              Link back to {moduleName}
            </label>
            <NativeSelect
              id={`${actionPrefix}-link`}
              className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={action.linkFieldId}
              disabled={disabled || !selectedModule}
              aria-invalid={errors.linkFieldId ? true : undefined}
              aria-describedby={
                errors.linkFieldId ? `${actionPrefix}-link-error` : undefined
              }
              onChange={(event) =>
                onChange({ ...action, linkFieldId: event.target.value })
              }
            >
              <NativeSelectOption value="">Select a link</NativeSelectOption>
              {availableLinks.map((link) => (
                <NativeSelectOption key={link.id} value={link.id}>
                  {link.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {selectedModule && availableLinks.length === 0 ? (
              <p className="text-warn-text text-xs">
                Add a link from {selectedModule.name} to {moduleName} first.
              </p>
            ) : null}
            {errors.linkFieldId ? (
              <FieldErrorText id={`${actionPrefix}-link-error`}>
                {errors.linkFieldId}
              </FieldErrorText>
            ) : null}
          </div>
        ) : null}
      </div>

      {selectedModule && writableTargetFields.length > 0 ? (
        <div className="flex flex-col gap-2">
          <span className="text-muted-foreground text-xs font-medium">
            Fields to fill on the new record
          </span>
          {action.values.map((entry, valIndex) => {
            const rawTargetField = writableTargetFields.find(
              (f) => f.id === entry.fieldId,
            );
            const targetField = rawTargetField
              ? targetFieldAsDataSourceField(rawTargetField, selectedModule.id)
              : undefined;

            return (
              <div
                key={`${entry.fieldId}-${valIndex}`}
                className="bg-muted shadow-well rounded-concentric flex flex-col gap-2 border p-3 [--r-inset:12px] [--r-parent:var(--radius-container)]"
              >
                <div className="flex items-end gap-2">
                  <div className="flex flex-1 flex-col gap-1">
                    <label
                      htmlFor={`${actionPrefix}-val-field-${valIndex}`}
                      className="text-muted-foreground text-xs"
                    >
                      Target field
                    </label>
                    <NativeSelect
                      id={`${actionPrefix}-val-field-${valIndex}`}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={entry.fieldId}
                      disabled={disabled}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        const nextRaw = writableTargetFields.find(
                          (f) => f.id === nextId,
                        );
                        const nextTarget = nextRaw
                          ? targetFieldAsDataSourceField(
                              nextRaw,
                              selectedModule.id,
                            )
                          : undefined;
                        const nextEffective = nextTarget
                          ? openViewEffectiveFieldType(nextTarget)
                          : "text";
                        const nextMode =
                          entry.valueMode === "expression" &&
                          !NUMERIC_TYPES.has(nextEffective)
                            ? "literal"
                            : entry.valueMode;
                        onChange({
                          ...action,
                          values: action.values.map((row, idx) =>
                            idx === valIndex
                              ? {
                                  fieldId: nextId,
                                  valueMode: nextMode,
                                  literal:
                                    nextMode === "literal"
                                      ? defaultGuardLiteralForField(nextTarget)
                                      : "",
                                  copyFieldId: "",
                                  expression: "",
                                }
                              : row,
                          ),
                        });
                      }}
                    >
                      <NativeSelectOption value="">
                        Select a field
                      </NativeSelectOption>
                      {writableTargetFields.map((field) => (
                        <NativeSelectOption
                          key={field.id}
                          value={field.id}
                          disabled={
                            field.id !== entry.fieldId &&
                            usedTargetIds.has(field.id)
                          }
                        >
                          {field.required
                            ? `${field.name} (required)`
                            : field.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-8"
                    aria-label={`Remove value ${valIndex + 1}`}
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...action,
                        values: action.values.filter(
                          (_, idx) => idx !== valIndex,
                        ),
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>

                <ValueSpecEditor
                  idPrefix={`${actionPrefix}-row-${valIndex}`}
                  targetField={targetField}
                  valueMode={entry.valueMode}
                  literal={entry.literal}
                  copyFieldId={entry.copyFieldId}
                  expression={entry.expression}
                  allFields={allFields}
                  numericSourceFields={numericSourceFields}
                  people={people}
                  disabled={disabled}
                  recordless={recordless}
                  onChange={(nextVal) =>
                    onChange({
                      ...action,
                      values: action.values.map((row, idx) =>
                        idx === valIndex ? { ...row, ...nextVal } : row,
                      ),
                    })
                  }
                />
              </div>
            );
          })}

          {action.values.length < writableTargetFields.length ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 self-start xl:min-h-8"
              disabled={disabled}
              onClick={() => {
                const nextField = writableTargetFields.find(
                  (f) => !usedTargetIds.has(f.id),
                );
                const nextTarget = nextField
                  ? targetFieldAsDataSourceField(nextField, selectedModule.id)
                  : undefined;
                onChange({
                  ...action,
                  values: [
                    ...action.values,
                    {
                      fieldId: nextField?.id ?? "",
                      valueMode: "literal",
                      literal: defaultGuardLiteralForField(nextTarget),
                      copyFieldId: "",
                      expression: "",
                    },
                  ],
                });
              }}
            >
              <Plus aria-hidden="true" />
              Add field value
            </Button>
          ) : null}
          {errors.values ? (
            <FieldErrorText>{errors.values}</FieldErrorText>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

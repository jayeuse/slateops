"use client";

import { useId, type RefObject } from "react";
import { AlertCircle, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { GuardMatch, GuardOperator } from "../adapters/guards-api";
import type { OpenViewAssignableUser } from "../adapters/views-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { defaultGuardLiteralForField } from "../domain/guard-presets";
import {
  compatibleCompareFields,
  GUARD_OPERATOR_LABELS,
  defaultGuardOperator,
  guardOperatorsForType,
  isGuardConditionField,
  type GuardConditionDraft,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import {
  isWhoConditionDraft,
  WHO_OPERATOR_LABELS,
  type ConditionRowDraft,
  type WhoConditionOperator,
} from "../domain/rule-words";

/** Single-valued outgoing link path available as a condition left operand (CO-2). */
export type ConditionLinkedOperand = {
  /** Stored link path, e.g. `{l:<linkId>:out:<fieldId>}`. */
  path: string;
  /** Human label, e.g. `Receivable → Status`. */
  label: string;
  field: OpenViewDataSourceField;
};

/** Inline validation alert connected to a form control via `aria-describedby`. */
export function FieldInlineAlert({
  id,
  message,
}: {
  id?: string;
  message: string;
}) {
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

/** Typed literal value input matching a field's effective OpenView type. */
export function ConditionValueInput({
  id,
  leftField,
  value,
  disabled,
  assignableUsers,
  people,
  ariaLabel,
  onChange,
}: {
  id: string;
  leftField: OpenViewDataSourceField | undefined;
  value: string;
  disabled: boolean;
  assignableUsers?: readonly OpenViewAssignableUser[];
  people?: readonly { id: string; name: string }[];
  ariaLabel?: string;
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
        aria-label={ariaLabel}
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
        aria-label={ariaLabel}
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

  const userChoices =
    assignableUsers && assignableUsers.length > 0
      ? assignableUsers.map((person) => ({
          id: person.id,
          label: person.displayName ?? person.username,
        }))
      : people && people.length > 0
        ? people.map((person) => ({ id: person.id, label: person.name }))
        : null;

  if (effective === "user" && userChoices) {
    return (
      <NativeSelect
        id={id}
        aria-label={ariaLabel}
        className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="">Choose a person</NativeSelectOption>
        {userChoices.map((person) => (
          <NativeSelectOption key={person.id} value={person.id}>
            {person.label}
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
      aria-label={ariaLabel}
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

export type ConditionRowsProps = {
  match: GuardMatch;
  onMatchChange: (next: GuardMatch) => void;
  conditions: readonly ConditionRowDraft[];
  onConditionChange: (index: number, next: ConditionRowDraft) => void;
  onAddCondition: () => void;
  onRemoveCondition: (index: number) => void;
  conditionsError: string | null;
  allFields: readonly OpenViewDataSourceField[];
  linkedOperands?: readonly ConditionLinkedOperand[];
  assignableUsers?: readonly OpenViewAssignableUser[];
  people?: readonly { id: string; name: string }[];
  groups?: readonly { id: string; name: string }[];
  allowWho?: boolean;
  recordless?: boolean;
  disabled?: boolean;
  minConditions?: number;
  maxConditions?: number;
  legend?: string;
  emptyLabel?: string;
  firstConditionFieldRef?: RefObject<HTMLSelectElement | null>;
};

const WHO_OPERAND_VALUE = "__who__";
const WHO_OPERATORS: readonly WhoConditionOperator[] = [
  "in_group",
  "not_in_group",
  "is_field",
  "is_not_field",
];

/**
 * Shared condition builder rows extracted from `GuardEditor` and reused by
 * `RuleEditor` (with optional single-valued outgoing link-path operands, CO-2,
 * and "who made the change" conditions when `allowWho` is true, CO-3).
 */
export function ConditionRows({
  match,
  onMatchChange,
  conditions,
  onConditionChange,
  onAddCondition,
  onRemoveCondition,
  conditionsError,
  allFields,
  linkedOperands = [],
  assignableUsers,
  people,
  groups = [],
  allowWho = false,
  recordless = false,
  disabled = false,
  minConditions = 1,
  maxConditions = 10,
  legend = "Conditions",
  emptyLabel,
  firstConditionFieldRef,
}: ConditionRowsProps) {
  const id = useId();
  const matchId = `${id}-match`;
  const conditionsErrorId = `${id}-conditions-error`;
  const conditionFields = allFields.filter(isGuardConditionField);
  const userFields = allFields.filter((field) => field.type === "user");

  const resolveLeftField = (cond: GuardConditionDraft) => {
    if (cond.leftFieldId) {
      return {
        leftField: allFields.find((field) => field.id === cond.leftFieldId),
        linkedMatch: undefined as ConditionLinkedOperand | undefined,
      };
    }
    if (cond.rawLeft) {
      const lowered = cond.rawLeft.trim().toLowerCase();
      const linkedMatch = linkedOperands.find(
        (item) => item.path.toLowerCase() === lowered,
      );
      return { leftField: linkedMatch?.field, linkedMatch };
    }
    return { leftField: undefined, linkedMatch: undefined };
  };

  const handleLeftFieldChange = (
    index: number,
    cond: ConditionRowDraft,
    nextValue: string,
  ) => {
    if (allowWho && nextValue === WHO_OPERAND_VALUE) {
      onConditionChange(index, {
        id: cond.id,
        kind: "who",
        whoOperator: "in_group",
        groupId: "",
        fieldId: "",
      });
      return;
    }

    const baseCond: GuardConditionDraft = isWhoConditionDraft(cond)
      ? {
          id: cond.id,
          leftFieldId: "",
          operator: "=",
          rightMode: "literal",
          rightLiteral: "",
          rightFieldId: "",
        }
      : cond;

    const linkedMatch = linkedOperands.find(
      (item) => item.path.toLowerCase() === nextValue.trim().toLowerCase(),
    );
    const nextField = linkedMatch
      ? linkedMatch.field
      : conditionFields.find((item) => item.id === nextValue);
    const nextType = nextField
      ? openViewEffectiveFieldType(nextField)
      : "decimal";
    const allowedOps = guardOperatorsForType(nextType);
    const ordering = ["<", "<=", ">", ">="].includes(baseCond.operator);
    const nextOperator =
      allowedOps.includes(baseCond.operator) &&
      !(ordering && defaultGuardOperator(nextType) === "=")
        ? baseCond.operator
        : defaultGuardOperator(nextType);
    const compatibleRights = compatibleCompareFields(nextField, allFields);
    const keepRightField = compatibleRights.some(
      (item) => item.id === baseCond.rightFieldId,
    );
    onConditionChange(index, {
      ...baseCond,
      leftFieldId: linkedMatch ? "" : nextValue,
      rawLeft: linkedMatch ? linkedMatch.path : undefined,
      operator: nextOperator,
      rightLiteral:
        baseCond.rightMode === "literal"
          ? nextType === "boolean" || nextType === "select"
            ? defaultGuardLiteralForField(nextField)
            : baseCond.rightLiteral
          : "",
      rightFieldId: keepRightField ? baseCond.rightFieldId : "",
    });
  };

  const renderFieldOptions = (
    cond: ConditionRowDraft,
    leftField: OpenViewDataSourceField | undefined,
    leftInAvailable: boolean,
    linkedMatch: ConditionLinkedOperand | undefined,
  ) => {
    const isWho = isWhoConditionDraft(cond);
    const rawLeft = isWho ? undefined : cond.rawLeft;
    const leftFieldId = isWho ? "" : cond.leftFieldId;

    if (linkedOperands.length === 0) {
      return (
        <>
          <NativeSelectOption value="">
            {rawLeft ? "Custom expression" : "Select a field"}
          </NativeSelectOption>
          {allowWho ? (
            <NativeSelectOption value={WHO_OPERAND_VALUE}>
              Who made the change
            </NativeSelectOption>
          ) : null}
          {leftFieldId && !leftInAvailable ? (
            <NativeSelectOption value={leftFieldId} disabled>
              {leftField ? `${leftField.name} (repair)` : "Removed field"}
            </NativeSelectOption>
          ) : null}
          {conditionFields.map((field) => (
            <NativeSelectOption key={field.id} value={field.id}>
              {field.name}
            </NativeSelectOption>
          ))}
        </>
      );
    }

    return (
      <>
        <NativeSelectOption value="">
          {rawLeft && !linkedMatch
            ? "Unavailable field reference"
            : "Select a field"}
        </NativeSelectOption>
        {allowWho ? (
          <NativeSelectOption value={WHO_OPERAND_VALUE}>
            Who made the change
          </NativeSelectOption>
        ) : null}
        {leftFieldId && !leftInAvailable ? (
          <NativeSelectOption value={leftFieldId} disabled>
            {leftField ? `${leftField.name} (repair)` : "Removed field"}
          </NativeSelectOption>
        ) : null}
        {!leftFieldId && rawLeft && !linkedMatch ? (
          <NativeSelectOption value={rawLeft} disabled>
            Removed linked field (repair)
          </NativeSelectOption>
        ) : null}
        <NativeSelectOptGroup label="This module">
          {conditionFields.map((field) => (
            <NativeSelectOption key={field.id} value={field.id}>
              {field.name}
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
        <NativeSelectOptGroup label="Linked record">
          {linkedOperands.map((item) => (
            <NativeSelectOption key={item.path} value={item.path}>
              {item.label}
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
      </>
    );
  };

  return (
    <fieldset className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <legend className="text-xs font-medium">{legend}</legend>
        {conditions.length > 0 || minConditions > 0 ? (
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
              disabled={disabled}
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
        ) : null}
      </div>

      {conditions.length === 0 && emptyLabel ? (
        <p className="text-muted-foreground text-xs">{emptyLabel}</p>
      ) : null}

      <div className="flex flex-col gap-2.5">
        {conditions.map((cond, index) => {
          const fieldSelectId = `${id}-cond-${cond.id}-field`;
          const opSelectId = `${id}-cond-${cond.id}-op`;

          if (isWhoConditionDraft(cond)) {
            const whoTargetId = `${id}-cond-${cond.id}-who-target`;
            const isGroupOp =
              cond.whoOperator === "in_group" ||
              cond.whoOperator === "not_in_group";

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
                      value={WHO_OPERAND_VALUE}
                      disabled={disabled}
                      aria-invalid={conditionsError ? true : undefined}
                      aria-describedby={
                        conditionsError ? conditionsErrorId : undefined
                      }
                      onChange={(event) =>
                        handleLeftFieldChange(index, cond, event.target.value)
                      }
                    >
                      {renderFieldOptions(cond, undefined, false, undefined)}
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
                      value={cond.whoOperator}
                      disabled={disabled}
                      onChange={(event) => {
                        const nextOp = event.target
                          .value as WhoConditionOperator;
                        const nextIsGroup =
                          nextOp === "in_group" || nextOp === "not_in_group";
                        onConditionChange(index, {
                          ...cond,
                          whoOperator: nextOp,
                          groupId: nextIsGroup ? cond.groupId : "",
                          fieldId: nextIsGroup ? "" : cond.fieldId,
                        });
                      }}
                    >
                      {WHO_OPERATORS.map((op) => (
                        <NativeSelectOption key={op} value={op}>
                          {WHO_OPERATOR_LABELS[op]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>

                  {conditions.length > minConditions ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                      aria-label={`Remove condition ${index + 1}`}
                      disabled={disabled}
                      onClick={() => onRemoveCondition(index)}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={whoTargetId}
                    className="text-muted-foreground text-xs"
                  >
                    {isGroupOp ? "Group" : "Person field"}
                  </label>
                  {isGroupOp ? (
                    <NativeSelect
                      id={whoTargetId}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={cond.groupId}
                      disabled={disabled}
                      onChange={(event) =>
                        onConditionChange(index, {
                          ...cond,
                          groupId: event.target.value,
                        })
                      }
                    >
                      <NativeSelectOption value="">
                        Select a group
                      </NativeSelectOption>
                      {cond.groupId &&
                      !groups.some((g) => g.id === cond.groupId) ? (
                        <NativeSelectOption value={cond.groupId} disabled>
                          Removed group
                        </NativeSelectOption>
                      ) : null}
                      {groups.map((group) => (
                        <NativeSelectOption key={group.id} value={group.id}>
                          {group.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  ) : (
                    <NativeSelect
                      id={whoTargetId}
                      className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={cond.fieldId}
                      disabled={disabled}
                      onChange={(event) =>
                        onConditionChange(index, {
                          ...cond,
                          fieldId: event.target.value,
                        })
                      }
                    >
                      <NativeSelectOption value="">
                        Select a person field
                      </NativeSelectOption>
                      {cond.fieldId &&
                      !userFields.some((f) => f.id === cond.fieldId) ? (
                        <NativeSelectOption value={cond.fieldId} disabled>
                          Removed field
                        </NativeSelectOption>
                      ) : null}
                      {userFields.map((field) => (
                        <NativeSelectOption key={field.id} value={field.id}>
                          {field.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                </div>
                {recordless ? (
                  <FieldInlineAlert message="Not available on a schedule" />
                ) : null}
              </div>
            );
          }

          const { leftField, linkedMatch } = resolveLeftField(cond);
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

          const modeSelectId = `${id}-cond-${cond.id}-mode`;
          const valueInputId = `${id}-cond-${cond.id}-value`;
          const compareFieldId = `${id}-cond-${cond.id}-compare-field`;

          const selectedLeftValue = cond.leftFieldId
            ? cond.leftFieldId
            : linkedMatch
              ? linkedMatch.path
              : cond.rawLeft && linkedOperands.length > 0
                ? cond.rawLeft
                : "";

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
                    value={selectedLeftValue}
                    disabled={disabled}
                    aria-invalid={conditionsError ? true : undefined}
                    aria-describedby={
                      conditionsError ? conditionsErrorId : undefined
                    }
                    onChange={(event) =>
                      handleLeftFieldChange(index, cond, event.target.value)
                    }
                  >
                    {renderFieldOptions(
                      cond,
                      leftField,
                      leftInAvailable,
                      linkedMatch,
                    )}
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
                    disabled={disabled}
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

                {conditions.length > minConditions ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                    aria-label={`Remove condition ${index + 1}`}
                    disabled={disabled}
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
                      disabled={disabled}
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
                        disabled={disabled}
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
                        disabled={disabled}
                        assignableUsers={assignableUsers}
                        people={people}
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
              {recordless ? (
                <FieldInlineAlert message="Not available on a schedule" />
              ) : null}
            </div>
          );
        })}
      </div>

      {!recordless && conditions.length < maxConditions ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start xl:h-8 xl:min-h-8"
          disabled={disabled}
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
  );
}

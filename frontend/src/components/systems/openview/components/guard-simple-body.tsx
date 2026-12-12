"use client";

import { useId, useState, type ReactNode } from "react";
import { ArrowLeft, MousePointerClick } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  sampleForVerdict,
  sampleText,
  sampleValues,
  type SampleRow,
} from "../domain/builder-sample";
import { evaluateGuardPreview } from "../domain/guard-preview";
import { getGuardPresets, type GuardPresetId } from "../domain/guard-presets";
import { conditionForField, guardFitsSimple } from "../domain/guard-simple";
import { selectOptions } from "../domain/record-form";
import {
  GUARD_OPERATOR_WORDS,
  guardOperatorsForType,
  isGuardConditionField,
  isGuardRequiredTargetField,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { BuilderBlock, MoreOptions, StartOverButton } from "./builder-blocks";
import { ConditionValueInput, FieldInlineAlert } from "./condition-rows";
import type { GuardEditorBodyProps } from "./guard-editor";
import { GuardMessagePreview } from "./guard-message-preview";
import { SampleRecord } from "./sample-record";

/** What the plain builder needs beyond the full form's props. */
export type GuardSimpleOptions = {
  /** False on the choose-first screen of a new check. */
  started: boolean;
  onStart: (id: GuardPresetId | "blank") => void;
  /** Back to the start cards; only a new check has them. */
  onStartOver?: () => void;
  sampleRows: readonly SampleRow[];
  sampleLive: boolean;
  /** True when "More options" asked for field-to-field or several conditions. */
  detailed: boolean;
  onDetailedChange: (next: boolean) => void;
  /** The condition editor that replaces the pointing row in detail mode. */
  conditionRows: ReactNode;
  /** The status-moves editor of an "Allow status moves" check. */
  statusPath: ReactNode;
};

const CARDS: readonly {
  id: GuardPresetId;
  title: string;
  hint: string;
}[] = [
  {
    id: "limit-number",
    title: "Limit a number",
    hint: "Stop a save when a number goes over a limit.",
  },
  {
    id: "warn-low-value",
    title: "Warn about a low value",
    hint: "Show a warning when a number is too low.",
  },
  {
    id: "require-field-when",
    title: "Require a field",
    hint: "Make a field required when something is true.",
  },
  {
    id: "approval-path",
    title: "Control status moves",
    hint: "Choose which status changes are allowed.",
  },
];

export function AdvancedSwitch({
  checked,
  onChange,
  onStartOver,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Adds a "Start over" button that goes back to the choose-first cards. */
  onStartOver?: () => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2">
      {onStartOver ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11 text-xs xl:min-h-8"
          disabled={disabled}
          onClick={onStartOver}
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          Start over
        </Button>
      ) : (
        <span />
      )}
      <div className="flex items-center gap-2">
        <span id={id} className="text-muted-foreground text-xs font-medium">
          Advanced
        </span>
        <Switch
          size="sm"
          aria-labelledby={id}
          checked={checked}
          onCheckedChange={onChange}
        />
      </div>
    </div>
  );
}

function StartCards({
  allFields,
  simple,
}: {
  allFields: readonly OpenViewDataSourceField[];
  simple: GuardSimpleOptions;
}) {
  const presets = getGuardPresets(allFields);
  const hasField = allFields.some(isGuardConditionField);
  const cards = CARDS.filter((card) => {
    const preset = presets.find((item) => item.id === card.id);
    if (!preset) return false;
    if (card.id === "approval-path") return preset.draft.statusFieldId !== "";
    if (card.id === "require-field-when") return hasField;
    return preset.draft.conditions[0]?.leftFieldId !== "";
  });
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">What should this check do?</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {cards.map((card) => (
          <button
            key={card.id}
            type="button"
            className="hover:bg-tint-hover bg-card focus-visible:outline-ring flex min-h-16 flex-col items-start gap-0.5 rounded-[var(--radius)] border p-3 text-left focus-visible:outline-2"
            onClick={() => simple.onStart(card.id)}
          >
            <span className="text-sm font-semibold">{card.title}</span>
            <span className="text-muted-foreground text-xs">{card.hint}</span>
          </button>
        ))}
        <button
          type="button"
          className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-16 flex-col items-start gap-0.5 rounded-[var(--radius)] border border-dashed p-3 text-left focus-visible:outline-2"
          onClick={() => simple.onStart("blank")}
        >
          <span className="text-sm font-semibold">Start blank</span>
          <span className="text-muted-foreground text-xs">
            Build the check yourself.
          </span>
        </button>
      </div>
    </div>
  );
}

/**
 * The plain guard builder: a sample record to point at, an If block and a Then
 * block, and what the check does to the record. Same state and payload as the
 * full form; presentation only.
 */
export function GuardSimpleBody(
  props: GuardEditorBodyProps & { simple: GuardSimpleOptions },
) {
  const {
    simple,
    allFields,
    conditions,
    kind,
    severity,
    message,
    assignableUsers,
    conditionsError,
    enabled,
    formError,
    messageContainerRef,
    messageError,
    name,
    nameContainerRef,
    nameError,
    onConditionChange,
    onEnabledChange,
    onMessageChange,
    onNameChange,
    onKindChange,
    onReloadGuard,
    onRequiredFieldChange,
    onSeverityChange,
    reloading,
    requiredFieldError,
    requiredFieldId,
    saving,
    staleConflict,
    mode,
  } = props;
  const isStatusPath = kind === "status_path";
  const fitsOne = guardFitsSimple({ kind, conditions });
  const detailMode = !isStatusPath && (simple.detailed || !fitsOne);
  const id = useId();
  const [pointing, setPointing] = useState<"condition" | "required" | null>(
    null,
  );
  const [want, setWant] = useState<"fires" | "passes" | null>(null);

  if (!simple.started) {
    return <StartCards allFields={allFields} simple={simple} />;
  }

  const condition = conditions[0];
  const leftField = allFields.find((f) => f.id === condition?.leftFieldId);
  const requiredField = allFields.find((f) => f.id === requiredFieldId);
  const isRequire = kind === "required_when";
  const unary =
    condition?.operator === "empty" || condition?.operator === "not_empty";
  const conditionDone =
    !!leftField && (unary || (condition?.rightLiteral.trim() ?? "") !== "");

  const target =
    pointing ??
    (!leftField
      ? "condition"
      : isRequire && !requiredField
        ? "required"
        : null);

  const baseValues = sampleValues(simple.sampleRows);
  const values = want
    ? sampleForVerdict(baseValues, condition, want, leftField)
    : baseValues;
  const shownRows = simple.sampleRows.map((row) => {
    if (values[row.fieldId] === row.value) return row;
    const rowField = allFields.find((f) => f.id === row.fieldId);
    const label =
      rowField && row.type === "select"
        ? selectOptions(rowField).find(
            (option) => option.id === values[row.fieldId],
          )?.label
        : undefined;
    return {
      ...row,
      value: values[row.fieldId],
      text: label ?? sampleText(values[row.fieldId]),
    };
  });
  const verdict = evaluateGuardPreview({
    kind,
    match: "all",
    conditions: condition ? [condition] : [],
    requiredFieldId: requiredFieldId,
    values,
  });

  const pick = (fieldId: string) => {
    const field = allFields.find((f) => f.id === fieldId);
    if (!field || !condition) return;
    if (target === "required") onRequiredFieldChange(fieldId);
    else onConditionChange(0, conditionForField(condition, field));
    setPointing(null);
  };

  const invalid = new Set(
    simple.sampleRows
      .filter((row) => {
        const field = allFields.find((f) => f.id === row.fieldId);
        if (!field) return true;
        return target === "required"
          ? !isGuardRequiredTargetField(field)
          : !isGuardConditionField(field);
      })
      .map((row) => row.fieldId),
  );

  const rowIds = new Set(simple.sampleRows.map((row) => row.fieldId));
  const withoutRow = (which: "condition" | "required") =>
    allFields.filter(
      (field) =>
        !rowIds.has(field.id) &&
        (which === "required"
          ? isGuardRequiredTargetField(field)
          : isGuardConditionField(field)),
    );
  const otherFields = (which: "condition" | "required") =>
    target === which && withoutRow(which).length > 0 ? (
      <NativeSelect
        aria-label="Or choose another field"
        className="w-auto [&_select]:min-h-11 xl:[&_select]:min-h-9"
        value=""
        onChange={(event) => pick(event.target.value)}
      >
        <NativeSelectOption value="">Other fields…</NativeSelectOption>
        {withoutRow(which).map((field) => (
          <NativeSelectOption key={field.id} value={field.id}>
            {field.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    ) : null;

  const banner = (
    <div className="flex flex-col gap-1.5">
      {verdict === "fires" ? (
        <>
          <p className="text-muted-foreground text-xs">
            {severity === "refuse"
              ? "This save would be stopped:"
              : "This save would go through with a warning:"}
          </p>
          <GuardMessagePreview severity={severity} message={message} />
        </>
      ) : verdict === "passes" ? (
        <p className="text-muted-foreground bg-muted rounded-[var(--radius)] px-3 py-2 text-xs">
          Nothing happens. This record saves normally.
        </p>
      ) : (
        <p className="text-muted-foreground bg-muted rounded-[var(--radius)] px-3 py-2 text-xs">
          {!conditionDone
            ? "Finish the check to see what it does to this record."
            : want
              ? "This preview can't tell for this kind of value."
              : "Choose a record below to see what the check does."}
        </p>
      )}
      <div className={cn("flex flex-wrap gap-1.5", !conditionDone && "hidden")}>
        {(
          [
            [
              "fires",
              severity === "refuse"
                ? "A record it stops"
                : "A record it warns on",
            ],
            ["passes", "A record that passes"],
          ] as const
        ).map(([key, label]) => (
          <Button
            key={key}
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={want === key}
            className={cn(
              "min-h-11 text-xs font-normal xl:min-h-7",
              want === key && "bg-action-tint",
            )}
            onClick={() => setWant(want === key ? null : key)}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );

  const chip = (
    label: string,
    chosen: boolean,
    which: "condition" | "required",
  ) => (
    <button
      type="button"
      aria-label={chosen ? `Change field: ${label}` : "Pick a field"}
      className={cn(
        "focus-visible:outline-ring inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius)] border px-2.5 text-sm xl:min-h-9",
        chosen
          ? "bg-card font-semibold"
          : "text-action-text border-dashed font-medium",
        target === which && "ring-action-text/60 ring-2",
      )}
      onClick={() => setPointing(which)}
    >
      {chosen ? null : <MousePointerClick aria-hidden className="size-3.5" />}
      {chosen ? label : "Pick a field"}
    </button>
  );

  const operators = leftField
    ? guardOperatorsForType(openViewEffectiveFieldType(leftField))
    : [];

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="order-2 flex min-w-0 flex-col gap-3 xl:order-1">
        {simple.onStartOver ? (
          <StartOverButton onClick={simple.onStartOver} disabled={saving} />
        ) : null}
        {isStatusPath ? (
          <BuilderBlock kind="then" label="Status moves" state="active">
            {simple.statusPath}
          </BuilderBlock>
        ) : null}
        {isStatusPath ? null : (
          <BuilderBlock
            kind="if"
            state={
              conditionDone
                ? "done"
                : target === "condition"
                  ? "active"
                  : "empty"
            }
          >
            {detailMode ? (
              simple.conditionRows
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {chip(leftField?.name ?? "", !!leftField, "condition")}
                {otherFields("condition")}
                {leftField && condition ? (
                  <>
                    <NativeSelect
                      aria-label="Comparison"
                      className="w-auto [&_select]:min-h-11 xl:[&_select]:min-h-9"
                      value={condition.operator}
                      disabled={saving}
                      onChange={(event) =>
                        onConditionChange(0, {
                          ...condition,
                          operator: event.target
                            .value as typeof condition.operator,
                        })
                      }
                    >
                      {operators.map((op) => (
                        <NativeSelectOption key={op} value={op}>
                          {GUARD_OPERATOR_WORDS[op]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    {unary ? null : (
                      <div className="w-40 max-w-full">
                        <ConditionValueInput
                          id={`${id}-value`}
                          ariaLabel="Value"
                          leftField={leftField}
                          value={condition.rightLiteral}
                          disabled={saving}
                          assignableUsers={assignableUsers}
                          onChange={(next) =>
                            onConditionChange(0, {
                              ...condition,
                              rightLiteral: next,
                            })
                          }
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground text-xs">
                    Point at a field on the sample record.
                  </span>
                )}
              </div>
            )}
            {conditionsError && !detailMode ? (
              <FieldInlineAlert message={conditionsError} />
            ) : null}
          </BuilderBlock>
        )}

        {isStatusPath ? null : (
          <BuilderBlock
            kind="then"
            state={conditionDone || detailMode ? "active" : "dimmed"}
          >
            {isRequire ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">Require</span>
                {chip(requiredField?.name ?? "", !!requiredField, "required")}
                {otherFields("required")}
              </div>
            ) : null}
            {requiredFieldError ? (
              <FieldInlineAlert message={requiredFieldError} />
            ) : null}
            <fieldset className="flex flex-col gap-1">
              <legend className="sr-only">What happens</legend>
              <RadioGroup
                value={severity}
                disabled={saving}
                className="gap-1"
                onValueChange={(value) =>
                  onSeverityChange(value as typeof severity)
                }
              >
                <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
                  <RadioGroupItem value="refuse" />
                  <span>Don&apos;t allow saving</span>
                </label>
                <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
                  <RadioGroupItem value="warn" />
                  <span>Just warn</span>
                </label>
              </RadioGroup>
            </fieldset>
            <div ref={messageContainerRef} className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-message`} className="text-xs font-medium">
                Message people see
              </label>
              <Input
                id={`${id}-message`}
                type="text"
                maxLength={200}
                value={message}
                disabled={saving}
                placeholder="For example: Amount is too high"
                onChange={(event) => onMessageChange(event.target.value)}
                aria-invalid={messageError ? true : undefined}
              />
              {messageError ? (
                <FieldInlineAlert message={messageError} />
              ) : null}
            </div>
          </BuilderBlock>
        )}

        <MoreOptions forceOpen={!!nameError}>
          <div ref={nameContainerRef} className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-name`} className="text-xs font-medium">
              Name
            </label>
            <Input
              id={`${id}-name`}
              type="text"
              maxLength={120}
              value={name}
              disabled={saving}
              placeholder="Named after what it checks"
              onChange={(event) => onNameChange(event.target.value)}
              aria-invalid={nameError ? true : undefined}
            />
            {nameError ? <FieldInlineAlert message={nameError} /> : null}
          </div>
          <label className="flex min-h-11 items-center gap-2.5 text-sm xl:min-h-8">
            <Switch
              size="sm"
              checked={enabled}
              disabled={saving}
              onCheckedChange={onEnabledChange}
            />
            <span>On</span>
          </label>
          <fieldset className="flex flex-col gap-1">
            <legend className="text-xs font-medium">Kind of check</legend>
            <RadioGroup
              value={kind}
              disabled={saving || (mode === "edit" && isStatusPath)}
              className="gap-1"
              onValueChange={(value) => onKindChange(value as typeof kind)}
            >
              <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
                <RadioGroupItem value="condition" />
                <span>Check a condition</span>
              </label>
              <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
                <RadioGroupItem value="required_when" />
                <span>Require a field</span>
              </label>
              <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
                <RadioGroupItem
                  value="status_path"
                  disabled={saving || mode === "edit"}
                />
                <span>Allow status moves</span>
              </label>
            </RadioGroup>
          </fieldset>
          {!isStatusPath && fitsOne ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 self-start text-xs xl:min-h-8"
              disabled={saving}
              onClick={() => simple.onDetailedChange(!simple.detailed)}
            >
              {simple.detailed
                ? "Back to one simple condition"
                : "Compare two fields or add conditions"}
            </Button>
          ) : null}
        </MoreOptions>

        {staleConflict ? (
          <div
            role="alert"
            className="bg-warn-tint flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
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
      </div>

      {detailMode || isStatusPath ? null : (
        <div className="order-1 min-w-0 max-xl:max-h-72 max-xl:overflow-y-auto xl:sticky xl:top-0 xl:order-2 xl:self-start">
          <SampleRecord
            rows={shownRows}
            live={simple.sampleLive}
            banner={banner}
            invalidFieldIds={invalid}
            onPick={target ? pick : undefined}
            pickLabel={
              target === "required"
                ? "Choose the field to require."
                : "Choose the field to check."
            }
            selectedFieldIds={[
              ...(leftField ? [leftField.id] : []),
              ...(requiredField ? [requiredField.id] : []),
            ]}
          />
        </div>
      )}
    </div>
  );
}

"use client";

import { useId, useState, type ReactNode, type Ref } from "react";
import {
  AlertCircle,
  ArrowLeft,
  MousePointerClick,
  Plus,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { SampleRow } from "../domain/builder-sample";
import {
  BUILDER_OPERATOR_OPTIONS,
  formatResultTypeLabel,
  getCalculatedBuilderPresets,
  type BuilderCatalog,
  type BuilderDraft,
  type BuilderOperandDraft,
  type BuilderOperator,
  type CalculatedPresetId,
} from "../domain/calculated-builder";
import { CALCULATION_CARDS } from "../domain/calculated-simple";
import { BuilderBlock } from "./builder-blocks";
import { OperandPicker } from "./calculated-builder";
import { AdvancedSwitch } from "./guard-simple-body";
import { SampleRecord } from "./sample-record";

/** What the plain Calculation builder needs beyond the full form's props. */
export type CalculatedSimpleOptions = {
  /** False on the choose-first screen of a new calculation. */
  started: boolean;
  onStart: (id: CalculatedPresetId | "blank") => void;
  /** Back to the start cards; only a new calculation has them. */
  onStartOver?: () => void;
  advancedOn: boolean;
  onAdvancedChange: (next: boolean) => void;
  sampleRows: readonly SampleRow[];
  sampleLive: boolean;
  /** The name used when the person types none. */
  autoName: string;
  /** Why the plain view cannot show this calculation, when it opened the full form. */
  note?: string;
};

const SELECT_CLASS = "w-full [&_select]:min-h-11 xl:[&_select]:min-h-9";

function StartCards({
  catalog,
  loading,
  simple,
}: {
  catalog: BuilderCatalog;
  loading: boolean;
  simple: CalculatedSimpleOptions;
}) {
  const cardClass =
    "hover:bg-tint-hover focus-visible:outline-ring flex min-h-16 flex-col items-start gap-0.5 rounded-[var(--radius)] border p-3 text-left focus-visible:outline-2";
  const presets = getCalculatedBuilderPresets(catalog).filter(
    (preset) => preset.id !== "a-minus-b" || catalog.localOperands.length >= 2,
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">What should this field work out?</p>
      {loading ? (
        <Skeleton className="h-16 w-full" aria-label="Loading fields" />
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={cn(cardClass, "bg-card")}
              onClick={() => simple.onStart(preset.id)}
            >
              <span className="text-sm font-semibold">
                {CALCULATION_CARDS[preset.id].label}
              </span>
              <span className="text-muted-foreground text-xs">
                {CALCULATION_CARDS[preset.id].hint}
              </span>
            </button>
          ))}
          <button
            type="button"
            className={cn(cardClass, "border-dashed")}
            onClick={() => simple.onStart("blank")}
          >
            <span className="text-sm font-semibold">Start blank</span>
            <span className="text-muted-foreground text-xs">
              Build the calculation yourself.
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Pick a field by pointing at the sample record, with a list for the rest. */
function FieldSlot({
  labelPrefix,
  fieldId,
  catalog,
  rows,
  pointing,
  disabled,
  onPoint,
  onPick,
  selectRef,
}: {
  labelPrefix: string;
  fieldId: string;
  catalog: BuilderCatalog;
  rows: readonly SampleRow[];
  pointing: boolean;
  disabled: boolean;
  onPoint: () => void;
  onPick: (fieldId: string) => void;
  selectRef?: Ref<HTMLButtonElement>;
}) {
  const field = catalog.localOperands.find((item) => item.id === fieldId);
  const row = rows.find((item) => item.fieldId === fieldId);
  const rowIds = new Set(rows.map((item) => item.fieldId));
  const others = catalog.localOperands.filter((item) => !rowIds.has(item.id));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button
        ref={selectRef}
        type="button"
        disabled={disabled}
        aria-label={
          field
            ? `Change field ${field.name} (${labelPrefix})`
            : `Pick a field (${labelPrefix})`
        }
        className={cn(
          "focus-visible:outline-ring inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius)] border px-2.5 text-sm xl:min-h-9",
          field
            ? "bg-card font-semibold"
            : "text-action-text border-dashed font-medium",
          pointing && "ring-action-text/60 ring-2",
        )}
        onClick={onPoint}
      >
        {field ? null : <MousePointerClick aria-hidden className="size-3.5" />}
        {field ? field.name : "Pick a field"}
      </button>
      {field && row ? (
        <span className="text-muted-foreground text-xs">{row.text}</span>
      ) : null}
      {pointing && others.length > 0 ? (
        <NativeSelect
          aria-label={`Or choose another field (${labelPrefix})`}
          className="w-auto [&_select]:min-h-11 xl:[&_select]:min-h-9"
          value=""
          onChange={(event) => onPick(event.target.value)}
        >
          <NativeSelectOption value="">Other fields…</NativeSelectOption>
          {others.map((item) => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : null}
    </div>
  );
}

export type CalculatedSimpleBodyProps = {
  simple: CalculatedSimpleOptions;
  moduleName: string;
  draft: BuilderDraft;
  onDraftChange: (next: BuilderDraft) => void;
  catalog: BuilderCatalog;
  fieldsLoading: boolean;
  fieldsError: boolean;
  onRetryFields?: () => void;
  name: string;
  onNameChange: (next: string) => void;
  nameError: string | null;
  nameContainerRef?: Ref<HTMLDivElement>;
  resultType: string | null;
  resultLine: ReactNode;
  warnings: ReactNode;
  refusal: string | null;
  complete: boolean;
  saving: boolean;
  /** Stale-conflict and save-error notices, shown under the blocks. */
  notices?: ReactNode;
};

/**
 * The plain Calculation builder: a Start-with block that takes fields by
 * pointing at the sample record, steps in words, and a Result block. Same
 * draft, formula and payload as the full form; presentation only.
 */
export function CalculatedSimpleBody({
  simple,
  moduleName,
  draft,
  onDraftChange,
  catalog,
  fieldsLoading,
  fieldsError,
  onRetryFields,
  name,
  onNameChange,
  nameError,
  nameContainerRef,
  resultType,
  resultLine,
  warnings,
  refusal,
  complete,
  saving,
  notices,
}: CalculatedSimpleBodyProps) {
  const id = useId();
  const [pointing, setPointing] = useState<string | null>(null);

  if (!simple.started) {
    return (
      <>
        <AdvancedSwitch
          checked={simple.advancedOn}
          onChange={simple.onAdvancedChange}
        />
        <StartCards catalog={catalog} loading={fieldsLoading} simple={simple} />
      </>
    );
  }

  const localIds = new Set(catalog.localOperands.map((field) => field.id));
  const invalidFieldIds = new Set(
    simple.sampleRows
      .filter((row) => !localIds.has(row.fieldId))
      .map((row) => row.fieldId),
  );

  const setFirst = (first: BuilderOperandDraft) => {
    if (draft.kind === "chain") onDraftChange({ ...draft, first });
  };
  const setStepOperand = (index: number, operand: BuilderOperandDraft) => {
    if (draft.kind !== "chain") return;
    onDraftChange({
      ...draft,
      steps: draft.steps.map((step, idx) =>
        idx === index ? { ...step, operand } : step,
      ),
    });
  };
  const pickFieldFor = (slotKey: string, fieldId: string) => {
    if (draft.kind !== "chain" || !fieldId) return;
    const operand: BuilderOperandDraft = { kind: "field", fieldId };
    if (slotKey === "first") setFirst(operand);
    else {
      const index = draft.steps.findIndex((step) => step.key === slotKey);
      if (index >= 0) setStepOperand(index, operand);
    }
    setPointing(null);
  };
  const addStep = () => {
    if (draft.kind !== "chain") return;
    const key = `added-step-${draft.steps.length + 1}-${Date.now()}`;
    onDraftChange({
      ...draft,
      steps: [
        ...draft.steps,
        { key, operator: "+", operand: { kind: "field", fieldId: "" } },
      ],
    });
    setPointing(key);
  };

  const slot = (
    slotKey: string,
    labelPrefix: string,
    operand: BuilderOperandDraft,
  ) => (
    <OperandPicker
      labelPrefix={labelPrefix}
      operand={operand}
      catalog={catalog}
      moduleName={moduleName}
      fieldsLoading={fieldsLoading}
      fieldsError={fieldsError}
      onRetryFields={onRetryFields}
      disabled={saving}
      onChange={(next) => {
        setPointing(next.kind === "field" ? slotKey : null);
        if (slotKey === "first") setFirst(next);
        else if (draft.kind === "chain") {
          const index = draft.steps.findIndex((step) => step.key === slotKey);
          if (index >= 0) setStepOperand(index, next);
        }
      }}
      fieldSlot={
        operand.kind === "field" ? (
          <FieldSlot
            labelPrefix={labelPrefix}
            fieldId={operand.fieldId}
            catalog={catalog}
            rows={simple.sampleRows}
            pointing={pointing === slotKey}
            disabled={saving}
            onPoint={() => setPointing(slotKey)}
            onPick={(fieldId) => pickFieldFor(slotKey, fieldId)}
          />
        ) : undefined
      }
    />
  );

  const lookupLink =
    draft.kind === "lookup"
      ? catalog.lookupLinks.find((link) => link.linkId === draft.linkId)
      : undefined;

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:items-start">
      <div className="order-2 flex min-w-0 flex-col gap-3 xl:col-start-1 xl:row-start-1">
        <div className="flex items-center justify-between gap-2">
          {simple.onStartOver ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 text-xs xl:min-h-8"
              disabled={saving}
              onClick={() => {
                setPointing(null);
                simple.onStartOver?.();
              }}
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Start over
            </Button>
          ) : (
            <span />
          )}
          <AdvancedSwitch
            checked={simple.advancedOn}
            onChange={simple.onAdvancedChange}
          />
        </div>

        {draft.kind === "lookup" ? (
          <BuilderBlock kind="when" label="Show" state="active">
            {catalog.lookupLinks.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {moduleName} has no single-valued linked records yet.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <NativeSelect
                  aria-label="Linked record"
                  className={SELECT_CLASS}
                  value={draft.linkId}
                  disabled={saving}
                  onChange={(event) =>
                    onDraftChange({
                      kind: "lookup",
                      linkId: event.target.value,
                      fieldId: "",
                    })
                  }
                >
                  <NativeSelectOption value="">
                    Select a link
                  </NativeSelectOption>
                  {catalog.lookupLinks.map((link) => (
                    <NativeSelectOption key={link.linkId} value={link.linkId}>
                      {link.linkLabel}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label="Linked field"
                  className={SELECT_CLASS}
                  value={draft.fieldId}
                  disabled={saving || !lookupLink}
                  onChange={(event) =>
                    onDraftChange({ ...draft, fieldId: event.target.value })
                  }
                >
                  <NativeSelectOption value="">
                    Select a field
                  </NativeSelectOption>
                  {(lookupLink?.fields ?? []).map((field) => (
                    <NativeSelectOption key={field.id} value={field.id}>
                      {field.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
          </BuilderBlock>
        ) : (
          <BuilderBlock
            kind="when"
            label="Start with"
            state={
              draft.first.kind === "field" && !draft.first.fieldId
                ? "active"
                : "done"
            }
          >
            {slot("first", "First", draft.first)}
            {draft.steps.map((step, index) => (
              <div
                key={step.key}
                role="group"
                aria-label={`Step ${index + 1}`}
                className="flex flex-col gap-2 border-t pt-2"
              >
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <NativeSelect
                    aria-label={`Step ${index + 1} operator`}
                    className={SELECT_CLASS}
                    value={step.operator}
                    disabled={saving}
                    onChange={(event) =>
                      onDraftChange({
                        ...draft,
                        steps: draft.steps.map((item, idx) =>
                          idx === index
                            ? {
                                ...item,
                                operator: event.target.value as BuilderOperator,
                              }
                            : item,
                        ),
                      })
                    }
                  >
                    {BUILDER_OPERATOR_OPTIONS.map((option) => (
                      <NativeSelectOption
                        key={option.value}
                        value={option.value}
                      >
                        {option.word}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                    aria-label={`Remove step ${index + 1}`}
                    disabled={saving}
                    onClick={() =>
                      onDraftChange({
                        ...draft,
                        steps: draft.steps.filter((_, idx) => idx !== index),
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>
                {slot(step.key, `Step ${index + 1}`, step.operand)}
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 self-start xl:min-h-8"
              disabled={saving}
              onClick={addStep}
            >
              <Plus aria-hidden="true" className="size-4" />
              Add a step
            </Button>
          </BuilderBlock>
        )}

        <BuilderBlock
          kind="then"
          label="Result"
          state={complete ? "done" : "empty"}
        >
          <div className="flex flex-col gap-3">
            <p aria-live="polite" className="text-sm">
              {complete ? (
                resultLine
              ) : (
                <span className="text-muted-foreground">
                  Finish the steps to see the result.
                </span>
              )}
            </p>
            {complete && resultType ? (
              <p className="text-muted-foreground text-xs">
                Result type:{" "}
                <span className="text-foreground font-medium">
                  {formatResultTypeLabel(resultType)}
                </span>
              </p>
            ) : null}
            {warnings}
            {refusal ? (
              <p
                role="alert"
                className="text-danger-text flex items-start gap-1.5 text-xs"
              >
                <AlertCircle
                  aria-hidden="true"
                  className="mt-0.5 size-3.5 shrink-0"
                />
                <span>{refusal}</span>
              </p>
            ) : null}
            <div ref={nameContainerRef} className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-name`} className="text-xs font-medium">
                Name
              </label>
              <Input
                id={`${id}-name`}
                type="text"
                maxLength={150}
                value={name}
                disabled={saving}
                placeholder={simple.autoName || "Named after what it works out"}
                onChange={(event) => onNameChange(event.target.value)}
                aria-invalid={nameError ? true : undefined}
              />
              {nameError ? (
                <p
                  role="alert"
                  className="text-danger-text flex items-start gap-1.5 text-xs"
                >
                  <AlertCircle
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>{nameError}</span>
                </p>
              ) : null}
            </div>
          </div>
        </BuilderBlock>

        {notices}
      </div>

      <div className="order-1 max-xl:max-h-72 max-xl:overflow-y-auto xl:col-start-2 xl:row-start-1">
        <SampleRecord
          rows={simple.sampleRows}
          live={simple.sampleLive}
          onPick={
            pointing !== null
              ? (fieldId) => pickFieldFor(pointing, fieldId)
              : undefined
          }
          pickLabel="Choose the field to use."
          invalidFieldIds={invalidFieldIds}
        />
      </div>
    </div>
  );
}

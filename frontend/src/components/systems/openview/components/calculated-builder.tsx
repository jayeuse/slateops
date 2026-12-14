"use client";

import { useEffect, useId, useRef, type ReactNode, type Ref } from "react";
import { AlertCircle, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SelectShellSkeleton } from "./openview-sheet-skeletons";
import {
  BUILDER_AGGREGATE_OPTIONS,
  BUILDER_OPERATOR_OPTIONS,
  formatResultTypeLabel,
  getCalculatedBuilderPresets,
  isValidBuilderNumber,
  type BuilderAggregateFunction,
  type BuilderCatalog,
  type BuilderDraft,
  type BuilderOperandDraft,
  type BuilderOperator,
} from "../domain/calculated-builder";

export type CalculatedBuilderProps = {
  moduleName: string;
  draft: BuilderDraft;
  onChange: (next: BuilderDraft) => void;
  catalog: BuilderCatalog;
  fieldsLoading: boolean;
  fieldsError: boolean;
  onRetryFields?: () => void;
  resultType?: string | null;
  result: ReactNode;
  warnings?: ReactNode;
  refusal: string | null;
  disabled?: boolean;
  firstControlRef?: Ref<HTMLSelectElement>;
  showExamples?: boolean;
  onApplyExample?: (draft: BuilderDraft) => void;
};

const SELECT_CLASS = "w-full [&_select]:min-h-11 xl:[&_select]:min-h-9";

function defaultOperandForKind(
  kind: BuilderOperandDraft["kind"],
  catalog: BuilderCatalog,
): BuilderOperandDraft {
  if (kind === "field") return { kind: "field", fieldId: "" };
  if (kind === "number") return { kind: "number", value: "" };
  const hasRollup = catalog.aggregateLinks.some(
    (link) => link.fields.length > 0,
  );
  const hasIncoming = catalog.aggregateLinks.some((link) => link.allowsCount);
  const fn: BuilderAggregateFunction = hasRollup
    ? "SUM"
    : hasIncoming
      ? "COUNT"
      : "SUM";
  const matchingLink =
    fn === "COUNT"
      ? catalog.aggregateLinks.find((link) => link.allowsCount)
      : catalog.aggregateLinks.find((link) => link.fields.length > 0);
  return {
    kind: "aggregate",
    fn,
    linkId: matchingLink?.linkId ?? "",
    direction: matchingLink?.direction ?? "in",
    fieldId: "",
  };
}

export function OperandPicker({
  labelPrefix,
  operand,
  catalog,
  moduleName,
  fieldsLoading,
  fieldsError,
  onRetryFields,
  disabled,
  selectRef,
  fieldSlot,
  onChange,
}: {
  labelPrefix: string;
  operand: BuilderOperandDraft;
  catalog: BuilderCatalog;
  moduleName: string;
  fieldsLoading: boolean;
  fieldsError: boolean;
  onRetryFields?: () => void;
  disabled?: boolean;
  selectRef?: Ref<HTMLSelectElement>;
  /** Replaces the field select when the operand is a field (the plain builder points instead). */
  fieldSlot?: ReactNode;
  onChange: (next: BuilderOperandDraft) => void;
}) {
  const id = useId();
  const numberHintId = `${id}-number-hint`;
  const hasAggregateLinks = catalog.aggregateLinks.length > 0;
  const hasIncomingCount = catalog.aggregateLinks.some(
    (link) => link.allowsCount,
  );
  const hasRollupFields = catalog.aggregateLinks.some(
    (link) => link.fields.length > 0,
  );

  const invalidNumber =
    operand.kind === "number" &&
    operand.value.trim().length > 0 &&
    !isValidBuilderNumber(operand.value);

  const aggregateFunctions = BUILDER_AGGREGATE_OPTIONS.filter((option) =>
    option.value === "COUNT"
      ? hasIncomingCount ||
        (operand.kind === "aggregate" && operand.fn === "COUNT")
      : hasRollupFields ||
        (operand.kind === "aggregate" && operand.fn === option.value),
  );

  const eligibleAggregateLinks =
    operand.kind === "aggregate"
      ? catalog.aggregateLinks.filter((link) =>
          operand.fn === "COUNT" ? link.allowsCount : link.fields.length > 0,
        )
      : [];

  const selectedAggregateLink =
    operand.kind === "aggregate"
      ? eligibleAggregateLinks.find(
          (link) =>
            link.linkId === operand.linkId &&
            link.direction === operand.direction,
        )
      : undefined;

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-2">
        <NativeSelect
          ref={
            operand.kind === "field" && catalog.localOperands.length > 0
              ? undefined
              : operand.kind === "number"
                ? undefined
                : selectRef
          }
          aria-label={`${labelPrefix} value type`}
          className={SELECT_CLASS}
          value={operand.kind}
          disabled={disabled}
          onChange={(event) => {
            const nextKind = event.target.value as BuilderOperandDraft["kind"];
            onChange(defaultOperandForKind(nextKind, catalog));
          }}
        >
          <NativeSelectOption value="field">Field</NativeSelectOption>
          <NativeSelectOption value="number">Number</NativeSelectOption>
          {hasAggregateLinks || operand.kind === "aggregate" ? (
            <NativeSelectOption value="aggregate">
              Linked total
            </NativeSelectOption>
          ) : null}
        </NativeSelect>

        {operand.kind === "field" && fieldSlot ? (
          fieldSlot
        ) : operand.kind === "field" ? (
          fieldsLoading ? (
            <SelectShellSkeleton selectClassName="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />
          ) : fieldsError ? (
            <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
              <span>Fields could not load.</span>
              {onRetryFields ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 xl:min-h-7"
                  onClick={onRetryFields}
                >
                  Try again
                </Button>
              ) : null}
            </div>
          ) : catalog.localOperands.length === 0 ? (
            <p className="text-muted-foreground flex min-h-11 items-center text-xs xl:min-h-9">
              {moduleName} has no number fields yet.
            </p>
          ) : (
            <NativeSelect
              ref={selectRef}
              aria-label={`${labelPrefix} field`}
              className={SELECT_CLASS}
              value={operand.fieldId}
              disabled={disabled}
              onChange={(event) =>
                onChange({ kind: "field", fieldId: event.target.value })
              }
            >
              <NativeSelectOption value="">Select a field</NativeSelectOption>
              {catalog.localOperands.map((field) => (
                <NativeSelectOption key={field.id} value={field.id}>
                  {field.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )
        ) : operand.kind === "number" ? (
          <div className="flex flex-col gap-1">
            <Input
              type="text"
              inputMode="decimal"
              aria-label={`${labelPrefix} number`}
              placeholder="0"
              className="min-h-11 xl:min-h-9"
              value={operand.value}
              disabled={disabled}
              aria-invalid={invalidNumber ? true : undefined}
              aria-describedby={invalidNumber ? numberHintId : undefined}
              onChange={(event) =>
                onChange({ kind: "number", value: event.target.value })
              }
            />
            {invalidNumber ? (
              <p id={numberHintId} className="text-danger-text text-xs">
                Use digits and . for decimals.
              </p>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2">
            <NativeSelect
              aria-label={`${labelPrefix} linked calculation`}
              className={SELECT_CLASS}
              value={operand.fn}
              disabled={disabled}
              onChange={(event) => {
                const nextFn = event.target.value as BuilderAggregateFunction;
                if (nextFn === "COUNT") {
                  const firstIncoming = catalog.aggregateLinks.find(
                    (link) => link.allowsCount,
                  );
                  const keepCurrent =
                    selectedAggregateLink?.allowsCount === true;
                  onChange({
                    kind: "aggregate",
                    fn: "COUNT",
                    linkId: keepCurrent
                      ? operand.linkId
                      : (firstIncoming?.linkId ?? ""),
                    direction: "in",
                    fieldId: "",
                  });
                  return;
                }
                const nextEligible = catalog.aggregateLinks.filter(
                  (link) => link.fields.length > 0,
                );
                const keepLink = nextEligible.find(
                  (link) =>
                    link.linkId === operand.linkId &&
                    link.direction === operand.direction,
                );
                onChange({
                  kind: "aggregate",
                  fn: nextFn,
                  linkId: keepLink
                    ? keepLink.linkId
                    : (nextEligible[0]?.linkId ?? ""),
                  direction: keepLink
                    ? keepLink.direction
                    : (nextEligible[0]?.direction ?? "in"),
                  fieldId: keepLink ? operand.fieldId : "",
                });
              }}
            >
              {aggregateFunctions.map((option) => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <NativeSelect
              aria-label={`${labelPrefix} linked module`}
              className={SELECT_CLASS}
              value={
                selectedAggregateLink
                  ? `${selectedAggregateLink.linkId}:${selectedAggregateLink.direction}`
                  : ""
              }
              disabled={disabled}
              onChange={(event) => {
                const raw = event.target.value;
                if (!raw) {
                  onChange({ ...operand, linkId: "", fieldId: "" });
                  return;
                }
                const [nextLinkId, nextDirectionRaw] = raw.split(":");
                const nextDirection = nextDirectionRaw === "out" ? "out" : "in";
                onChange({
                  ...operand,
                  linkId: nextLinkId ?? "",
                  direction: nextDirection,
                  fieldId: "",
                });
              }}
            >
              <NativeSelectOption value="">Select a link</NativeSelectOption>
              {eligibleAggregateLinks.map((link) => (
                <NativeSelectOption
                  key={`${link.linkId}:${link.direction}`}
                  value={`${link.linkId}:${link.direction}`}
                >
                  {link.linkLabel}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            {operand.fn !== "COUNT" ? (
              <NativeSelect
                aria-label={`${labelPrefix} linked field`}
                className={SELECT_CLASS}
                value={operand.fieldId}
                disabled={disabled || !selectedAggregateLink}
                onChange={(event) =>
                  onChange({ ...operand, fieldId: event.target.value })
                }
              >
                <NativeSelectOption value="">Select a field</NativeSelectOption>
                {(selectedAggregateLink?.fields ?? []).map((field) => (
                  <NativeSelectOption key={field.id} value={field.id}>
                    {field.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Row-based formula builder ("Build" view) patterned after Sandbox triggers:
 * a live one-sentence summary, a chain of `operator operand` rows or a
 * single-valued outgoing lookup, and shared live example / refusal slots.
 */
export function CalculatedBuilder({
  moduleName,
  draft,
  onChange,
  catalog,
  fieldsLoading,
  fieldsError,
  onRetryFields,
  resultType,
  result,
  warnings,
  refusal,
  disabled = false,
  firstControlRef,
  showExamples = false,
  onApplyExample,
}: CalculatedBuilderProps) {
  const id = useId();
  const examplesLabelId = `${id}-examples`;
  const nextStepKeyRef = useRef(1);
  const pendingFocusStepKeyRef = useRef<string | null>(null);
  const stepOperatorRefs = useRef(new Map<string, HTMLSelectElement>());
  const addStepButtonRef = useRef<HTMLButtonElement | null>(null);

  const examplePresets =
    showExamples && onApplyExample && !fieldsLoading && !fieldsError
      ? getCalculatedBuilderPresets(catalog)
      : [];

  useEffect(() => {
    const targetKey = pendingFocusStepKeyRef.current;
    if (!targetKey) return;
    pendingFocusStepKeyRef.current = null;
    stepOperatorRefs.current.get(targetKey)?.focus();
  }, [draft]);

  const selectedLookupLink =
    draft.kind === "lookup"
      ? catalog.lookupLinks.find((link) => link.linkId === draft.linkId)
      : undefined;

  const handleAddStep = () => {
    if (draft.kind !== "chain") return;
    const key = `added-step-${nextStepKeyRef.current++}`;
    pendingFocusStepKeyRef.current = key;
    onChange({
      ...draft,
      steps: [
        ...draft.steps,
        {
          key,
          operator: "+",
          operand: { kind: "field", fieldId: "" },
        },
      ],
    });
  };

  const handleRemoveStep = (index: number) => {
    if (draft.kind !== "chain") return;
    const nextSteps = draft.steps.filter((_, i) => i !== index);
    onChange({ ...draft, steps: nextSteps });
    const focusTarget =
      nextSteps[index - 1]?.key ?? nextSteps[index]?.key ?? null;
    requestAnimationFrame(() => {
      if (focusTarget) {
        stepOperatorRefs.current.get(focusTarget)?.focus();
      } else {
        addStepButtonRef.current?.focus();
      }
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {examplePresets.length > 0 && onApplyExample ? (
        <div
          role="group"
          aria-labelledby={examplesLabelId}
          className="flex flex-col gap-2"
        >
          <span
            id={examplesLabelId}
            className="text-muted-foreground text-xs font-medium"
          >
            Start from an example:
          </span>
          <div className="flex flex-wrap gap-2">
            {examplePresets.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                aria-label={`Start from example: ${preset.label}`}
                className="min-h-11 rounded-full px-3 text-xs font-normal xl:min-h-7 xl:px-3"
                onClick={() => onApplyExample(preset.draft)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <fieldset className="flex flex-col gap-1">
        <legend className="text-xs font-medium">Formula type</legend>
        <RadioGroup
          value={draft.kind}
          disabled={disabled}
          className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-4"
          onValueChange={(value) => {
            if (value === "chain") {
              onChange({
                kind: "chain",
                first: { kind: "field", fieldId: "" },
                steps: [],
              });
            } else if (value === "lookup") {
              onChange({
                kind: "lookup",
                linkId: catalog.lookupLinks[0]?.linkId ?? "",
                fieldId: "",
              });
            }
          }}
        >
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="chain" />
            <span>Calculate a value</span>
          </label>
          <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm xl:min-h-8">
            <RadioGroupItem value="lookup" />
            <span>Show a value from a linked record</span>
          </label>
        </RadioGroup>
      </fieldset>

      {draft.kind === "lookup" ? (
        fieldsLoading ? (
          <SelectShellSkeleton selectClassName="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />
        ) : fieldsError ? (
          <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
            <span>Fields could not load.</span>
            {onRetryFields ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 xl:min-h-7"
                onClick={onRetryFields}
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : catalog.lookupLinks.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {moduleName} has no single-valued linked records yet.
          </p>
        ) : (
          <div className="bg-popover rounded-container grid grid-cols-1 gap-2 border p-3 shadow-xs sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={`${id}-lookup-link`}
                className="text-muted-foreground text-xs"
              >
                Linked record
              </label>
              <NativeSelect
                ref={firstControlRef}
                id={`${id}-lookup-link`}
                aria-label="Linked record"
                className={SELECT_CLASS}
                value={draft.linkId}
                disabled={disabled}
                onChange={(event) =>
                  onChange({
                    kind: "lookup",
                    linkId: event.target.value,
                    fieldId: "",
                  })
                }
              >
                <NativeSelectOption value="">Select a link</NativeSelectOption>
                {catalog.lookupLinks.map((link) => (
                  <NativeSelectOption key={link.linkId} value={link.linkId}>
                    {link.linkLabel}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor={`${id}-lookup-field`}
                className="text-muted-foreground text-xs"
              >
                Linked field
              </label>
              <NativeSelect
                id={`${id}-lookup-field`}
                aria-label="Linked field"
                className={SELECT_CLASS}
                value={draft.fieldId}
                disabled={disabled || !selectedLookupLink}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    fieldId: event.target.value,
                  })
                }
              >
                <NativeSelectOption value="">Select a field</NativeSelectOption>
                {(selectedLookupLink?.fields ?? []).map((field) => (
                  <NativeSelectOption key={field.id} value={field.id}>
                    {field.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </div>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <div
            role="group"
            aria-label="Start with"
            className="bg-popover rounded-container flex flex-col gap-2 border p-3 shadow-xs"
          >
            <span className="text-muted-foreground text-xs font-medium">
              Start with
            </span>
            <OperandPicker
              labelPrefix="First"
              operand={draft.first}
              catalog={catalog}
              moduleName={moduleName}
              fieldsLoading={fieldsLoading}
              fieldsError={fieldsError}
              onRetryFields={onRetryFields}
              disabled={disabled}
              selectRef={firstControlRef}
              onChange={(nextFirst) => onChange({ ...draft, first: nextFirst })}
            />
          </div>

          {draft.steps.map((step, index) => (
            <div
              key={step.key}
              role="group"
              aria-label={`Step ${index + 1}`}
              className="bg-popover rounded-container flex flex-col gap-3 border p-3 shadow-xs"
            >
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${id}-step-${step.key}-op`}
                    className="text-muted-foreground text-xs font-medium"
                  >
                    Step {index + 1}
                  </label>
                  <NativeSelect
                    ref={(node) => {
                      if (node) stepOperatorRefs.current.set(step.key, node);
                      else stepOperatorRefs.current.delete(step.key);
                    }}
                    id={`${id}-step-${step.key}-op`}
                    aria-label={`Step ${index + 1} operator`}
                    className={SELECT_CLASS}
                    value={step.operator}
                    disabled={disabled}
                    onChange={(event) => {
                      const nextOp = event.target.value as BuilderOperator;
                      onChange({
                        ...draft,
                        steps: draft.steps.map((item, idx) =>
                          idx === index ? { ...item, operator: nextOp } : item,
                        ),
                      });
                    }}
                  >
                    {BUILDER_OPERATOR_OPTIONS.map((option) => (
                      <NativeSelectOption
                        key={option.value}
                        value={option.value}
                      >
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-destructive hover:text-destructive size-11 shrink-0 xl:size-9"
                  aria-label={`Remove step ${index + 1}`}
                  disabled={disabled}
                  onClick={() => handleRemoveStep(index)}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </Button>
              </div>

              <OperandPicker
                labelPrefix={`Step ${index + 1}`}
                operand={step.operand}
                catalog={catalog}
                moduleName={moduleName}
                fieldsLoading={fieldsLoading}
                fieldsError={fieldsError}
                onRetryFields={onRetryFields}
                disabled={disabled}
                onChange={(nextOperand) =>
                  onChange({
                    ...draft,
                    steps: draft.steps.map((item, idx) =>
                      idx === index ? { ...item, operand: nextOperand } : item,
                    ),
                  })
                }
              />
            </div>
          ))}

          <Button
            ref={addStepButtonRef}
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 self-start xl:min-h-8"
            disabled={disabled}
            onClick={handleAddStep}
          >
            <Plus aria-hidden="true" className="size-4" />
            Add step
          </Button>
        </div>
      )}

      {resultType ? (
        <p className="text-muted-foreground text-xs">
          Result type:{" "}
          <span className="text-foreground font-medium">
            {formatResultTypeLabel(resultType)}
          </span>
        </p>
      ) : null}

      <p id={`${id}-result`} aria-live="polite" className="text-xs">
        {result}
      </p>

      {warnings ?? null}

      {refusal ? (
        <p
          id={`${id}-refusal`}
          role="alert"
          className="text-danger-text flex items-start gap-2 text-xs"
        >
          <AlertCircle aria-hidden="true" className="mt-0 size-3.5 shrink-0" />
          <span>{refusal}</span>
        </p>
      ) : null}
    </div>
  );
}

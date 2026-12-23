"use client";

import { useId, useState, type ReactNode } from "react";
import { MousePointerClick } from "lucide-react";

import { FieldErrorText } from "@/components/ui/field";
import { ErrorReference } from "@/components/ui/error-reference";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { Toggle } from "../../shared/components/ui";
import type {
  AutomationConditionOperator,
  WhenKind,
} from "../adapters/rules-api";
import type { SampleRow } from "../domain/builder-sample";
import {
  GUARD_OPERATOR_WORDS,
  guardOperatorsForType,
  isGuardConditionField,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { getRulePresets, type RulePresetId } from "../domain/rule-presets";
import { draftWithWhenField } from "../domain/rule-simple";
import { timeBasedFieldIds } from "../domain/rule-words";
import { BuilderBlock, MoreOptions, StartOverButton } from "./builder-blocks";
import { ConditionRows, ConditionValueInput } from "./condition-rows";
import type { RuleEditorBodyProps } from "./rule-editor";
import { RuleActionsBlock } from "./rule-actions-block";
import { RuleWhenTime } from "./rule-when-time";
import { SampleRecord } from "./sample-record";

/** What the plain Workflow builder needs beyond the full form's props. */
export type RuleSimpleOptions = {
  /** False on the choose-first screen of a new workflow. */
  started: boolean;
  onStart: (id: RulePresetId | "blank") => void;
  /** Back to the start cards; only a new workflow has them. */
  onStartOver?: () => void;
  sampleRows: readonly SampleRow[];
  sampleLive: boolean;
  /** "Compare to" (value, another field, a formula), shown under More options. */
  compareMode: ReactNode;
  /** The field or formula input that replaces the limit value in the When block. */
  compareTarget: ReactNode;
};

/** The options plus the two actions only the full form's body can build. */
export type RuleSimpleBodyOptions = RuleSimpleOptions & {
  onWhenKindChange: (kind: WhenKind) => void;
  onAddCondition: () => void;
};

const WHEN_WORDS: readonly {
  kind: WhenKind;
  label: (module: string) => string;
}[] = [
  { kind: "record-created", label: (m) => `A ${m} record is created` },
  { kind: "field-changed", label: () => "A field changes" },
  { kind: "threshold-crossed", label: () => "A field crosses a limit" },
  { kind: "date-reached", label: () => "A date is reached" },
  { kind: "schedule", label: () => "On a schedule" },
];

const CARD_HINTS: Record<RulePresetId, string> = {
  "notify-on-create": "Tell someone when a new record is added.",
  "set-field-on-status": "Update a field when a status changes.",
  "create-linked-on-approved": "Add a record in another module.",
  "set-field-before-date": "Change a field ahead of a date.",
};

function StartCards({
  allFields,
  targets,
  simple,
}: Pick<RuleEditorBodyProps, "allFields" | "targets"> & {
  simple: RuleSimpleOptions;
}) {
  const presets = getRulePresets({ fields: allFields, targets });
  const cardClass =
    "hover:bg-tint-hover focus-visible:outline-ring flex min-h-16 flex-col items-start gap-1 rounded-container border p-3 text-left focus-visible:outline-2";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">What should this workflow do?</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={cn(cardClass, "bg-popover shadow-xs")}
            onClick={() => simple.onStart(preset.id)}
          >
            <span className="text-sm font-semibold">{preset.label}</span>
            <span className="text-muted-foreground text-xs">
              {CARD_HINTS[preset.id]}
            </span>
          </button>
        ))}
        <button
          type="button"
          className={cn(cardClass, "bg-popover border-dashed shadow-xs")}
          onClick={() => simple.onStart("blank")}
        >
          <span className="text-sm font-semibold">Start blank</span>
          <span className="text-muted-foreground text-xs">
            Build the workflow yourself.
          </span>
        </button>
      </div>
    </div>
  );
}

/**
 * The plain Workflow builder: a When block, an optional If block and a Then
 * block beside a sample record, with the existing Try panel under the record.
 * Same draft, validation and payload as the full form; presentation only.
 */
export function RuleSimpleBody(
  props: RuleEditorBodyProps & { simple: RuleSimpleBodyOptions },
) {
  const {
    simple,
    mode,
    moduleName,
    draft,
    onDraftChange,
    enabled,
    onEnabledChange,
    allFields,
    linkedOperands,
    targets,
    region,
    tryPanel,
    nameError,
    whenFieldError,
    whenConditionError,
    whenOffsetError = null,
    whenScheduleError = null,
    conditionsError,
    formError,
    formErrorReference,
    repairMessage,
    onFocusBrokenPart,
    staleConflict,
    reloading,
    onReloadRule,
    saving,
    nameContainerRef,
    whenFieldRef,
    whenConditionRef,
    whenOffsetRef,
    whenScheduleRef,
    firstConditionFieldRef,
  } = props;
  const id = useId();
  const [pointing, setPointing] = useState(false);
  const [conditionsOpen, setConditionsOpen] = useState(false);

  if (!simple.started) {
    return (
      <StartCards allFields={allFields} targets={targets} simple={simple} />
    );
  }

  const isSchedule = draft.whenKind === "schedule";
  const watchesField =
    draft.whenKind === "field-changed" ||
    draft.whenKind === "threshold-crossed";
  const timeBasedIds = timeBasedFieldIds(allFields);
  const whenFields = allFields
    .filter(isGuardConditionField)
    .filter((field) => !timeBasedIds.has(field.id));
  const watched = allFields.find((field) => field.id === draft.whenFieldId);
  const limit = draft.whenCondition;
  const limitOps = watched
    ? guardOperatorsForType(openViewEffectiveFieldType(watched))
    : [];
  const limitUnary =
    limit?.operator === "empty" || limit?.operator === "not_empty";

  const target =
    watchesField &&
    (pointing || (draft.whenKind === "threshold-crossed" && !watched));
  const whenFieldIds = new Set(whenFields.map((field) => field.id));
  const rowIds = new Set(simple.sampleRows.map((row) => row.fieldId));
  const withoutRow = whenFields.filter((field) => !rowIds.has(field.id));

  const pick = (fieldId: string) => {
    onDraftChange(draftWithWhenField(draft, fieldId, whenFields));
    setPointing(false);
  };

  const showConditions = draft.conditions.length > 0 || conditionsOpen;
  const timeZone = targets?.timeZone ?? region?.timezone ?? "UTC";

  const fieldChip = (
    <button
      type="button"
      aria-label={watched ? `Change field: ${watched.name}` : "Pick a field"}
      className={cn(
        "focus-visible:outline-ring inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border px-3 text-sm xl:min-h-9",
        watched
          ? "bg-popover font-semibold shadow-xs"
          : "text-action-text border-dashed font-medium",
        target && "ring-action-text/60 ring-2",
      )}
      onClick={() => setPointing(true)}
    >
      {watched ? null : <MousePointerClick aria-hidden className="size-3.5" />}
      {watched
        ? watched.name
        : draft.whenKind === "field-changed"
          ? "Any field"
          : "Pick a field"}
    </button>
  );

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:items-start">
      <div className="order-2 flex min-w-0 flex-col gap-3 xl:col-start-1 xl:row-span-2 xl:row-start-1">
        {simple.onStartOver ? (
          <StartOverButton onClick={simple.onStartOver} disabled={saving} />
        ) : null}

        {repairMessage ? (
          <div
            role="status"
            className="bg-warn-tint flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] px-3 py-2 text-xs"
          >
            <span className="min-w-0 wrap-anywhere">
              Needs repair: {repairMessage}
            </span>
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

        <BuilderBlock
          kind="when"
          state={
            watchesField && !watched && draft.whenKind === "threshold-crossed"
              ? "active"
              : "done"
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="When"
              className="w-auto max-w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
              value={draft.whenKind}
              disabled={saving}
              onChange={(event) =>
                simple.onWhenKindChange(event.target.value as WhenKind)
              }
            >
              {WHEN_WORDS.map((item) => (
                <NativeSelectOption key={item.kind} value={item.kind}>
                  {item.label(moduleName)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {watchesField ? (
              <>
                {fieldChip}
                {draft.whenKind === "field-changed" && watched ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11 text-xs xl:min-h-8"
                    onClick={() => pick("")}
                  >
                    Any field
                  </Button>
                ) : null}
                {target && withoutRow.length > 0 ? (
                  <NativeSelect
                    aria-label="Or choose another field"
                    className="w-auto [&_select]:min-h-11 xl:[&_select]:min-h-9"
                    value=""
                    onChange={(event) => pick(event.target.value)}
                  >
                    <NativeSelectOption value="">
                      Other fields…
                    </NativeSelectOption>
                    {withoutRow.map((field) => (
                      <NativeSelectOption key={field.id} value={field.id}>
                        {field.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : null}
              </>
            ) : null}
          </div>
          {whenFieldError ? (
            <FieldErrorText>{whenFieldError}</FieldErrorText>
          ) : null}

          {draft.whenKind === "threshold-crossed" && watched && limit ? (
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                ref={whenConditionRef}
                aria-label="Crossing"
                className="w-auto [&_select]:min-h-11 xl:[&_select]:min-h-9"
                value={limit.operator}
                disabled={saving}
                onChange={(event) =>
                  onDraftChange({
                    ...draft,
                    whenCondition: {
                      ...limit,
                      operator: event.target
                        .value as AutomationConditionOperator,
                    },
                  })
                }
              >
                {limitOps.map((op) => (
                  <NativeSelectOption key={op} value={op}>
                    {GUARD_OPERATOR_WORDS[op]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {limitUnary ? null : limit.rightMode !== "literal" ? (
                simple.compareTarget
              ) : (
                <div className="w-40 max-w-full">
                  <ConditionValueInput
                    id={`${id}-limit`}
                    ariaLabel="Limit value"
                    leftField={watched}
                    value={limit.rightLiteral}
                    disabled={saving}
                    people={targets?.people}
                    onChange={(next) =>
                      onDraftChange({
                        ...draft,
                        whenCondition: { ...limit, rightLiteral: next },
                      })
                    }
                  />
                </div>
              )}
            </div>
          ) : null}
          {whenConditionError ? (
            <FieldErrorText>{whenConditionError}</FieldErrorText>
          ) : null}

          {draft.whenKind === "date-reached" || isSchedule ? (
            <RuleWhenTime
              draft={draft}
              onDraftChange={onDraftChange}
              allFields={allFields}
              timeZone={timeZone}
              disabled={saving}
              whenFieldError={whenFieldError}
              whenOffsetError={whenOffsetError}
              whenScheduleError={whenScheduleError}
              whenFieldRef={whenFieldRef}
              whenOffsetRef={whenOffsetRef}
              whenScheduleRef={whenScheduleRef}
            />
          ) : null}
        </BuilderBlock>

        {isSchedule && draft.conditions.length === 0 ? null : (
          <BuilderBlock kind="if" state={showConditions ? "done" : "empty"}>
            {showConditions ? (
              <ConditionRows
                legend="Only if"
                match={draft.match}
                onMatchChange={(next) =>
                  onDraftChange({ ...draft, match: next })
                }
                conditions={draft.conditions}
                onConditionChange={(index, next) =>
                  onDraftChange({
                    ...draft,
                    conditions: draft.conditions.map((item, idx) =>
                      idx === index ? next : item,
                    ),
                  })
                }
                onAddCondition={simple.onAddCondition}
                onRemoveCondition={(index) =>
                  onDraftChange({
                    ...draft,
                    conditions: draft.conditions.filter(
                      (_, idx) => idx !== index,
                    ),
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
                emptyLabel="No conditions: runs every time."
                firstConditionFieldRef={firstConditionFieldRef}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground text-sm">
                  Every time
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 xl:min-h-8"
                  disabled={saving}
                  onClick={() => {
                    setConditionsOpen(true);
                    simple.onAddCondition();
                  }}
                >
                  Only if…
                </Button>
              </div>
            )}
            {conditionsError && !showConditions ? (
              <FieldErrorText>{conditionsError}</FieldErrorText>
            ) : null}
          </BuilderBlock>
        )}

        <BuilderBlock kind="then" state="active">
          <RuleActionsBlock
            moduleName={moduleName}
            departmentId={props.departmentId}
            draft={draft}
            onDraftChange={onDraftChange}
            allFields={allFields}
            targets={targets}
            targetsLoading={props.targetsLoading}
            targetsError={props.targetsError}
            onRetryTargets={props.onRetryTargets}
            ownTemplateChips={props.ownTemplateChips}
            linkedTemplateChips={props.linkedTemplateChips}
            validateTemplate={props.validateTemplate}
            actionErrors={props.actionErrors}
            disabled={saving}
            isSchedule={isSchedule}
            firstActionRef={props.firstActionRef}
            legend={false}
          />
        </BuilderBlock>

        <MoreOptions
          forceOpen={
            !!nameError ||
            !!repairMessage ||
            (draft.whenKind === "threshold-crossed" &&
              limit?.rightMode !== undefined &&
              limit.rightMode !== "literal")
          }
        >
          <div ref={nameContainerRef} className="flex flex-col gap-2">
            <label htmlFor={`${id}-name`} className="text-xs font-medium">
              Name
            </label>
            <Input
              id={`${id}-name`}
              type="text"
              maxLength={120}
              value={draft.name}
              disabled={saving}
              placeholder="Named after what it does"
              onChange={(event) =>
                onDraftChange({ ...draft, name: event.target.value })
              }
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${id}-name-error` : undefined}
            />
            {nameError ? (
              <FieldErrorText id={`${id}-name-error`}>
                {nameError}
              </FieldErrorText>
            ) : null}
          </div>
          <Toggle
            id={`${id}-enabled`}
            control="switch"
            label={mode === "create" ? "Off until you turn it on" : "Enabled"}
            checked={mode === "create" ? false : enabled}
            disabled={saving || mode === "create" || Boolean(repairMessage)}
            onCheckedChange={onEnabledChange}
          />
          {repairMessage ? (
            <p className="text-muted-foreground text-xs">
              Save a valid workflow before switching it on.
            </p>
          ) : null}
          {draft.whenKind === "threshold-crossed" && watched && limit
            ? simple.compareMode
            : null}
        </MoreOptions>

        {staleConflict ? (
          <div
            role="alert"
            className="bg-warn-tint flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
          >
            <span>
              Someone changed this workflow. Reload it to see their version.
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
              Reload workflow
            </Button>
          </div>
        ) : null}
        {formError ? (
          <FieldErrorText>
            {formError}
            <ErrorReference id={formErrorReference} />
          </FieldErrorText>
        ) : null}
      </div>

      <div className="order-1 max-xl:max-h-72 max-xl:overflow-y-auto xl:col-start-2 xl:row-start-1">
        <SampleRecord
          rows={simple.sampleRows}
          live={simple.sampleLive}
          onPick={target ? pick : undefined}
          pickLabel="Choose the field to watch."
          invalidFieldIds={
            new Set(
              simple.sampleRows
                .filter((row) => !whenFieldIds.has(row.fieldId))
                .map((row) => row.fieldId),
            )
          }
          selectedFieldIds={watched ? [watched.id] : []}
        />
      </div>
      <div className="order-3 min-w-0 xl:col-start-2 xl:row-start-2">
        {tryPanel}
      </div>
    </div>
  );
}

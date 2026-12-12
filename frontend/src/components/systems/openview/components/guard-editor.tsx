"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";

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
import type { AutomationTargets } from "../adapters/rules-api";
import { ruleTargetsOptions } from "../adapters/rules-queries";
import type { OpenViewAssignableUser } from "../adapters/views-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  applyGuardPreset,
  defaultGuardLiteralForField,
  getGuardPresets,
  type GuardPresetDraft,
  type GuardPresetId,
} from "../domain/guard-presets";
import {
  autoGuardName,
  emptyConditionDraft,
  guardFitsSimple,
  simpleGuardComplete,
} from "../domain/guard-simple";
import {
  defaultGuardOperator,
  conditionDraftFromWire,
  conditionWireFromDraft,
  guardDraftErrorTarget,
  guardDraftSentenceParts,
  isGuardConditionField,
  isGuardRequiredTargetField,
  statusPathErrorTarget,
  type GuardConditionDraft,
} from "../domain/guard-words";
import { openViewEffectiveFieldType } from "../domain/record-display";
import { selectOptions } from "../domain/record-form";
import { isWhoConditionDraft } from "../domain/rule-words";
import {
  AUTOMATION_DELETE_DIALOG_CLASS,
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import { ConditionRows, FieldInlineAlert } from "./condition-rows";
import {
  GuardMessagePreview,
  SentencePartsText,
} from "./guard-message-preview";
import {
  AdvancedSwitch,
  GuardSimpleBody,
  type GuardSimpleOptions,
} from "./guard-simple-body";
import { useBuilderAdvanced } from "./use-builder-advanced";
import { useSampleRecord } from "./use-sample-record";
import {
  emptyStatusMoveWho,
  statusMoveDraftFromWire,
  statusMovesFromDrafts,
  StatusPathMoves,
  type StatusMoveDraft,
} from "./status-path-moves";

export type GuardEditorProps = {
  moduleId: string;
  moduleName: string;
  allFields: readonly OpenViewDataSourceField[];
  mode: "create" | "edit";
  existingGuard?: ModuleGuard;
  existingGuards?: readonly ModuleGuard[];
  targets?: AutomationTargets;
  targetsLoading?: boolean;
  targetsError?: boolean;
  onRetryTargets?: () => void;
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
  statusFieldId?: string;
  onStatusFieldChange?: (next: string) => void;
  statusFieldError?: string | null;
  takenStatusFieldIds?: ReadonlySet<string>;
  moves?: readonly StatusMoveDraft[];
  onMoveChange?: (index: number, next: StatusMoveDraft) => void;
  onAddMove?: () => void;
  onRemoveMove?: (index: number) => void;
  movesError?: string | null;
  moveRowError?: { index: number; message: string } | null;
  groups?: readonly { id: string; name: string }[];
  targetsLoading?: boolean;
  targetsError?: boolean;
  onRetryTargets?: () => void;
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
  statusFieldRef?: RefObject<HTMLSelectElement | null>;
  moveRowFromRef?: RefObject<HTMLSelectElement | null>;
  titleAsPlainHeading?: boolean;
  showExamples?: boolean;
  onApplyExample?: (preset: GuardPresetDraft) => void;
  /** The plain builder's options; without them the full form always shows. */
  simple?: GuardSimpleOptions;
  /** True while the plain builder shows instead of the full form. */
  simpleView?: boolean;
};

/** Presentational guard editor form inside the right-side guard panel. */
export function GuardEditorBody({
  mode,
  moduleName,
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
  statusFieldId = "",
  onStatusFieldChange,
  statusFieldError = null,
  takenStatusFieldIds,
  moves = [],
  onMoveChange,
  onAddMove,
  onRemoveMove,
  movesError = null,
  moveRowError = null,
  groups,
  targetsLoading = false,
  targetsError = false,
  onRetryTargets,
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
  statusFieldRef,
  moveRowFromRef,
  titleAsPlainHeading = false,
  showExamples = false,
  onApplyExample,
  simple,
  simpleView = false,
}: GuardEditorBodyProps) {
  const id = useId();
  const examplesLabelId = `${id}-examples`;
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const messageId = `${id}-message`;
  const messageErrorId = `${id}-message-error`;
  const requiredSelectId = `${id}-required-field`;
  const requiredErrorId = `${id}-required-field-error`;
  const enabledId = `${id}-enabled`;
  const sentenceId = `${id}-sentence`;
  const previewLabelId = `${id}-preview-label`;

  const isStatusPath = kind === "status_path";
  const requiredTargetFields = allFields.filter(isGuardRequiredTargetField);
  const sentenceParts = guardDraftSentenceParts(
    { kind, severity, match, requiredFieldId, conditions },
    allFields,
    { groups },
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
  const headerDescription = isStatusPath ? (
    descriptionNode
  ) : (
    <>
      {sentenceNode}
      {descriptionNode}
    </>
  );

  const examplePresets =
    mode === "create" && showExamples && onApplyExample
      ? getGuardPresets(allFields)
      : [];

  const formFields = (
    <>
      {simple ? (
        <>
          <AdvancedSwitch checked onChange={simple.onAdvancedChange} />
          {simple.note ? (
            <p className="text-muted-foreground text-xs">{simple.note}</p>
          ) : null}
        </>
      ) : null}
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

      <div
        className={
          isStatusPath
            ? "grid grid-cols-1 gap-4"
            : "grid grid-cols-1 gap-4 sm:grid-cols-2"
        }
      >
        {!isStatusPath ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-xs font-medium">What happens</legend>
            <RadioGroup
              value={severity}
              disabled={saving}
              className="gap-1"
              onValueChange={(value) =>
                onSeverityChange(value as GuardSeverity)
              }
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
        ) : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="text-xs font-medium">Rule</legend>
          <RadioGroup
            value={kind}
            disabled={saving || (mode === "edit" && isStatusPath)}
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
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem
                value="status_path"
                disabled={saving || mode === "edit"}
              />
              <span>Allow status moves</span>
            </label>
          </RadioGroup>
        </fieldset>
      </div>

      {isStatusPath ? (
        <StatusPathMoves
          statusFieldId={statusFieldId}
          onStatusFieldChange={onStatusFieldChange ?? (() => {})}
          statusFieldError={statusFieldError}
          takenStatusFieldIds={takenStatusFieldIds}
          moves={moves}
          onMoveChange={onMoveChange ?? (() => {})}
          onAddMove={onAddMove ?? (() => {})}
          onRemoveMove={onRemoveMove ?? (() => {})}
          movesError={movesError}
          rowError={moveRowError}
          allFields={allFields}
          groups={groups}
          targetsLoading={targetsLoading}
          targetsError={targetsError}
          onRetryTargets={onRetryTargets}
          disabled={saving}
          statusFieldRef={statusFieldRef}
          rowFromRef={moveRowFromRef}
        />
      ) : (
        <>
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
                aria-describedby={
                  requiredFieldError ? requiredErrorId : undefined
                }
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

          <ConditionRows
            match={match}
            onMatchChange={onMatchChange}
            conditions={conditions}
            onConditionChange={(index, nextCond) => {
              if (!isWhoConditionDraft(nextCond)) {
                onConditionChange(index, nextCond);
              }
            }}
            onAddCondition={onAddCondition}
            onRemoveCondition={onRemoveCondition}
            conditionsError={conditionsError}
            allFields={allFields}
            assignableUsers={assignableUsers}
            disabled={saving}
            firstConditionFieldRef={firstConditionFieldRef}
          />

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

          <div
            aria-labelledby={previewLabelId}
            className="flex flex-col gap-1.5"
          >
            <p
              id={previewLabelId}
              className="text-muted-foreground text-xs font-medium"
            >
              What people will see
            </p>
            <GuardMessagePreview severity={severity} message={message} />
          </div>
        </>
      )}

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
            Someone changed this check. Reload it to see their version.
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
            Reload check
          </Button>
        </div>
      ) : null}

      {formError ? <FieldInlineAlert message={formError} /> : null}
    </>
  );

  const primaryLabel = mode === "create" ? "Add check" : "Save changes";

  if (simple && simpleView) {
    const complete = simpleGuardComplete(
      { kind, severity, match, requiredFieldId, conditions, message },
      allFields,
    );
    return (
      <AutomationSheetFrame
        titleText={titleText}
        description={simple.started ? headerDescription : descriptionNode}
        closeDisabled={saving}
        saving={saving}
        primaryLabel={primaryLabel}
        primaryDisabled={!complete}
        hideFooter={!simple.started}
        pendingLabel="Saving…"
        onCancel={onCancel}
        onSubmit={onSubmit}
        titleAsPlainHeading={titleAsPlainHeading}
      >
        <GuardSimpleBody
          mode={mode}
          moduleName={moduleName}
          titleText={titleText}
          descriptionText={descriptionText}
          name={name}
          onNameChange={onNameChange}
          nameError={nameError}
          message={message}
          onMessageChange={onMessageChange}
          messageError={messageError}
          severity={severity}
          onSeverityChange={onSeverityChange}
          kind={kind}
          onKindChange={onKindChange}
          requiredFieldId={requiredFieldId}
          onRequiredFieldChange={onRequiredFieldChange}
          requiredFieldError={requiredFieldError}
          match={match}
          onMatchChange={onMatchChange}
          conditions={conditions}
          onConditionChange={onConditionChange}
          onAddCondition={onAddCondition}
          onRemoveCondition={onRemoveCondition}
          conditionsError={conditionsError}
          enabled={enabled}
          onEnabledChange={onEnabledChange}
          inRepair={inRepair}
          allFields={allFields}
          assignableUsers={assignableUsers}
          formError={formError}
          staleConflict={staleConflict}
          reloading={reloading}
          onReloadGuard={onReloadGuard}
          saving={saving}
          onCancel={onCancel}
          onSubmit={onSubmit}
          nameContainerRef={nameContainerRef}
          messageContainerRef={messageContainerRef}
          simple={simple}
        />
      </AutomationSheetFrame>
    );
  }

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
  existingGuards,
  targets: targetsProp,
  targetsLoading: targetsLoadingProp = false,
  targetsError: targetsErrorProp = false,
  onRetryTargets: onRetryTargetsProp,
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
  const statusFieldRef = useRef<HTMLSelectElement | null>(null);
  const moveRowFromRef = useRef<HTMLSelectElement | null>(null);
  const submitLock = useRef(false);
  const nextCondId = useRef(1);
  const nextMoveId = useRef(1);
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
        statusFieldId: activeGuard.statusFieldId ?? "",
        moves: (activeGuard.moves ?? []).map((move, index) =>
          statusMoveDraftFromWire(move, `init-move-${index}`),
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
          operator: (firstField
            ? defaultGuardOperator(openViewEffectiveFieldType(firstField))
            : "<") as GuardOperator,
          rightMode: "literal" as const,
          rightLiteral: defaultGuardLiteralForField(firstField),
          rightFieldId: "",
        },
      ],
      statusFieldId: "",
      moves: [] as StatusMoveDraft[],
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
  const [statusFieldId, setStatusFieldId] = useState(
    initialDraft.statusFieldId,
  );
  const [moves, setMoves] = useState<StatusMoveDraft[]>(initialDraft.moves);
  const [enabled, setEnabled] = useState(initialDraft.enabled);

  const [nameError, setNameError] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [requiredFieldError, setRequiredFieldError] = useState<string | null>(
    null,
  );
  const [conditionsError, setConditionsError] = useState<string | null>(null);
  const [statusFieldError, setStatusFieldError] = useState<string | null>(null);
  const [movesError, setMovesError] = useState<string | null>(null);
  const [moveRowError, setMoveRowError] = useState<{
    index: number;
    message: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [presetApplied, setPresetApplied] = useState(false);
  const [advancedPref, setAdvancedPref] = useBuilderAdvanced();
  const [escalated, setEscalated] = useState(false);
  const [startedByCard, setStarted] = useState(mode === "edit");
  const fitsSimple = guardFitsSimple({ kind, conditions });
  const simpleView = !advancedPref && !escalated && fitsSimple;

  const targetsQuery = useQuery(
    ruleTargetsOptions(
      moduleId,
      targetsProp === undefined && kind === "status_path",
    ),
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

  const takenStatusFieldIds = useMemo(() => {
    const set = new Set<string>();
    for (const guard of existingGuards ?? []) {
      if (
        !guard.isDeleted &&
        guard.kind === "status_path" &&
        guard.statusFieldId &&
        guard.id !== activeGuard?.id
      ) {
        set.add(guard.statusFieldId);
      }
    }
    return set;
  }, [existingGuards, activeGuard?.id]);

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
    statusFieldId !== initialDraft.statusFieldId ||
    enabled !== initialDraft.enabled ||
    JSON.stringify(conditions) !== JSON.stringify(initialDraft.conditions) ||
    JSON.stringify(moves) !== JSON.stringify(initialDraft.moves);

  // Typing in the full form counts as started, so going back to the plain
  // builder never hides a draft behind the choose-first cards.
  const started = startedByCard || isDirty;
  const sample = useSampleRecord(moduleId, allFields, simpleView && started);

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
    setStatusFieldId(next.statusFieldId ?? "");
    setMoves(
      (next.moves ?? []).map((move) =>
        statusMoveDraftFromWire(move, `preset-move-${nextMoveId.current++}`),
      ),
    );
    setNameError(null);
    setMessageError(null);
    setRequiredFieldError(null);
    setConditionsError(null);
    setStatusFieldError(null);
    setMovesError(null);
    setMoveRowError(null);
    setFormError(null);
    requestAnimationFrame(() => {
      if (next.kind === "status_path") {
        statusFieldRef.current?.focus();
      } else if (next.kind === "required_when") {
        requiredFieldRef.current?.focus();
      } else {
        firstConditionFieldRef.current?.focus();
      }
    });
  };

  const startFromCard = (id: GuardPresetId | "blank") => {
    setStarted(true);
    if (id === "blank") {
      setConditions([emptyConditionDraft(`blank-${nextCondId.current++}`)]);
      return;
    }
    const preset = getGuardPresets(allFields).find((item) => item.id === id);
    if (!preset) return;
    if (id === "approval-path") setEscalated(true);
    handleApplyExample(preset.draft);
  };

  const startOver = () => {
    setName(initialDraft.name);
    setMessage(initialDraft.message);
    setSeverity(initialDraft.severity);
    setKind(initialDraft.kind);
    setRequiredFieldId(initialDraft.requiredFieldId);
    setMatch(initialDraft.match);
    setConditions(initialDraft.conditions);
    setStatusFieldId(initialDraft.statusFieldId);
    setMoves(initialDraft.moves);
    setEnabled(initialDraft.enabled);
    setNameError(null);
    setMessageError(null);
    setRequiredFieldError(null);
    setConditionsError(null);
    setStatusFieldError(null);
    setMovesError(null);
    setMoveRowError(null);
    setFormError(null);
    setPresetApplied(false);
    setEscalated(false);
    setStarted(false);
  };

  const changeAdvanced = (next: boolean) => {
    setAdvancedPref(next);
    setEscalated(false);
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
        setStatusFieldId(fresh.statusFieldId ?? "");
        setMoves(
          (fresh.moves ?? []).map((move, index) =>
            statusMoveDraftFromWire(move, `reload-move-${index}`),
          ),
        );
        setEnabled(fresh.enabled);
      }
      setStaleConflict(false);
    } catch {
      setFormError("The check could not be reloaded. Try again.");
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
    setStatusFieldError(null);
    setMovesError(null);
    setMoveRowError(null);
    setFormError(null);
    setStaleConflict(false);

    const trimmedName =
      name.trim() ||
      (simpleView
        ? autoGuardName(
            { kind, severity, match, requiredFieldId, conditions, message },
            allFields,
          )
        : "");
    if (!trimmedName) {
      setNameError("Enter a check name.");
      focusNameInput()?.focus();
      return;
    }

    if (kind === "status_path") {
      if (!statusFieldId) {
        setStatusFieldError("Choose a status field.");
        statusFieldRef.current?.focus();
        return;
      }
      if (moves.length === 0) {
        setMovesError("Add at least one move.");
        return;
      }
      const seenPairs = new Set<string>();
      for (let i = 0; i < moves.length; i += 1) {
        const move = moves[i]!;
        if (move.from === move.to) {
          setMoveRowError({
            index: i,
            message: "From and To must be different.",
          });
          return;
        }
        const pairKey = `${move.from ?? ""}->${move.to ?? ""}`;
        if (seenPairs.has(pairKey)) {
          setMoveRowError({ index: i, message: "Duplicate move." });
          return;
        }
        seenPairs.add(pairKey);
        if (
          move.from === null &&
          move.whoMode === "only" &&
          (move.who.userFieldIds.length > 0 ||
            move.who.exceptUserFieldIds.length > 0)
        ) {
          setMoveRowError({
            index: i,
            message: "Moves from (empty) cannot restrict by User fields.",
          });
          return;
        }
      }

      const wireMoves = statusMovesFromDrafts(moves);
      submitLock.current = true;
      setSaving(true);
      try {
        if (mode === "create") {
          const created = await createModuleGuard({
            moduleId,
            name: trimmedName,
            kind: "status_path",
            severity: "refuse",
            match: "all",
            conditions: [],
            requiredFieldId: null,
            statusFieldId,
            moves: wireMoves,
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
          statusFieldId,
          moves: wireMoves,
          enabled,
        });
        onSaved(updated);
        closeSheet();
        return;
      } catch (error) {
        const refusal = getModuleGuardRefusal(error);
        if (refusal?.kind === "guard_name_conflict") {
          setNameError(refusal.message);
          focusNameInput()?.focus();
        } else if (refusal?.kind === "status_path_exists") {
          setStatusFieldError(refusal.message);
          statusFieldRef.current?.focus();
        } else if (refusal?.kind === "guard_invalid") {
          const target = statusPathErrorTarget(refusal.reason, refusal.message);
          if (target === "statusField") {
            setStatusFieldError(refusal.message);
            statusFieldRef.current?.focus();
          } else if (target === "defaultMoveFrom") {
            const statusField = allFields.find((f) => f.id === statusFieldId);
            const defaultVal =
              typeof statusField?.config.defaultValue === "string"
                ? statusField.config.defaultValue
                : null;
            const defaultRowIdx = moves.findIndex(
              (m) =>
                defaultVal !== null && m.to === defaultVal && m.from !== null,
            );
            const fallbackIdx =
              defaultRowIdx >= 0
                ? defaultRowIdx
                : moves.findIndex((m) => m.from === null);
            const rowIdx = fallbackIdx >= 0 ? fallbackIdx : 0;
            if (moves.length > 0) {
              setMoveRowError({ index: rowIdx, message: refusal.message });
              requestAnimationFrame(() => moveRowFromRef.current?.focus());
            } else {
              setMovesError(refusal.message);
            }
          } else if (target === "startPersonField") {
            const badIdx = moves.findIndex(
              (m) =>
                m.from === null &&
                (m.who.userFieldIds.length > 0 ||
                  m.who.exceptUserFieldIds.length > 0),
            );
            const rowIdx =
              badIdx >= 0
                ? badIdx
                : Math.max(
                    0,
                    moves.findIndex((m) => m.from === null),
                  );
            if (moves.length > 0) {
              setMoveRowError({ index: rowIdx, message: refusal.message });
              requestAnimationFrame(() => moveRowFromRef.current?.focus());
            } else {
              setMovesError(refusal.message);
            }
          } else if (target === "moves") {
            setMovesError(refusal.message);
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
        return;
      } finally {
        submitLock.current = false;
        setSaving(false);
      }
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
      ? `New check for everyone on ${moduleName}`
      : `Edit ${activeGuard?.name ?? ""} for everyone on ${moduleName}`;
  const descriptionText = `Checks run whenever anyone saves a ${moduleName} record.`;

  const initialFocus = () =>
    simpleView
      ? undefined
      : mode === "create"
        ? focusNameInput()
        : (firstConditionFieldRef.current ??
          statusFieldRef.current ??
          focusMessageInput() ??
          focusNameInput());

  return (
    <>
      <AutomationSheet
        open={sheetOpen}
        wide={simpleView}
        dismissible={!saving && !confirmDiscardOpen && !closing}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
        onOpenChangeComplete={onOpenChangeComplete}
        initialFocus={initialFocus}
        finalFocus={returnFocus}
      >
        <GuardEditorBody
          simpleView={simpleView}
          simple={{
            started,
            onStart: startFromCard,
            onStartOver: mode === "create" ? startOver : undefined,
            advancedOn: advancedPref,
            onAdvancedChange: changeAdvanced,
            sampleRows: sample.rows,
            sampleLive: sample.live,
            note:
              !simpleView && !advancedPref && !fitsSimple
                ? "This check uses options the plain view cannot show."
                : undefined,
          }}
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
            if (next === "status_path") {
              setSeverity("refuse");
              if (moves.length === 0) {
                setMoves([
                  {
                    id: `move-${nextMoveId.current++}`,
                    from: null,
                    to: null,
                    whoMode: "anyone",
                    who: emptyStatusMoveWho(),
                  },
                ]);
              }
            }
            if (next === "condition" && requiredFieldError) {
              setRequiredFieldError(null);
            }
            if (next !== "status_path") {
              setStatusFieldError(null);
              setMovesError(null);
              setMoveRowError(null);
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
                operator: firstField
                  ? defaultGuardOperator(openViewEffectiveFieldType(firstField))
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
          statusFieldId={statusFieldId}
          onStatusFieldChange={(nextFieldId) => {
            setStatusFieldId(nextFieldId);
            if (statusFieldError) setStatusFieldError(null);
            if (movesError) setMovesError(null);
            if (moveRowError) setMoveRowError(null);
            const nextField = allFields.find((f) => f.id === nextFieldId);
            const validOptIds = new Set(
              nextField ? selectOptions(nextField).map((opt) => opt.id) : [],
            );
            setMoves((prev) =>
              prev.map((move) => ({
                ...move,
                from:
                  move.from && validOptIds.has(move.from) ? move.from : null,
                to: move.to && validOptIds.has(move.to) ? move.to : null,
              })),
            );
          }}
          statusFieldError={statusFieldError}
          takenStatusFieldIds={takenStatusFieldIds}
          moves={moves}
          onMoveChange={(index, nextMove) => {
            setMoves((prev) =>
              prev.map((item, idx) => (idx === index ? nextMove : item)),
            );
            if (movesError) setMovesError(null);
            if (moveRowError) setMoveRowError(null);
          }}
          onAddMove={() => {
            setMoves((prev) => [
              ...prev,
              {
                id: `move-${nextMoveId.current++}`,
                from: null,
                to: null,
                whoMode: "anyone",
                who: emptyStatusMoveWho(),
              },
            ]);
            if (movesError) setMovesError(null);
          }}
          onRemoveMove={(index) => {
            setMoves((prev) => prev.filter((_, idx) => idx !== index));
            if (movesError) setMovesError(null);
            if (moveRowError) setMoveRowError(null);
          }}
          movesError={movesError}
          moveRowError={moveRowError}
          groups={targets?.groups}
          targetsLoading={targetsLoading}
          targetsError={targetsError}
          onRetryTargets={retryTargets}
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
          statusFieldRef={statusFieldRef}
          moveRowFromRef={moveRowFromRef}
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
          Delete check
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

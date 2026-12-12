"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SheetDescription } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { recordTitle } from "@/components/systems/shared/components/record-sheet";
import type { WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import {
  checkCalculatedField,
  createCalculatedField,
  getCalculatedFieldRefusal,
  readCalculatedFieldRevision,
  updateCalculatedField,
  type CalculatedField,
  type CalculatedFieldPreview,
  type CalculatedFieldWarning,
} from "../adapters/calculated-fields-api";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import { allFieldsOptions, openViewKeys } from "../adapters/openview-queries";
import {
  type OpenViewDataSourceField,
  type OpenViewQueryFieldType,
  type OpenViewRecord,
} from "../adapters/views-schemas";
import {
  applyCalculatedBuilderPreset,
  buildBuilderCatalog,
  getCalculatedBuilderPresets,
  builderSentenceParts,
  createEmptyBuilderDraft,
  draftFromFormula,
  emitBuilderEditorExpression,
  formulaFromDraft,
  parseStoredFormula,
  type BuilderCatalog,
  type BuilderDraft,
  type CalculatedPresetId,
} from "../domain/calculated-builder";
import {
  autoCalculationName,
  blankCalculationDraft,
  simpleCalculationComplete,
} from "../domain/calculated-simple";
import {
  CALCULATED_FORMULA_FUNCTIONS,
  calculatedEditorExpression,
  checkCalculatedExpression,
  formatD9Warning,
  linkInsertables,
  refusalMarks,
  writeOperandOptions,
  type CalculatedExpressionCheck,
  type CalculatedLinkContext,
  type LinkInsertable,
} from "../domain/calculated-expression";
import {
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import { CalculatedBuilder } from "./calculated-builder";
import {
  CalculatedSimpleBody,
  type CalculatedSimpleOptions,
} from "./calculated-simple-body";
import { AdvancedSwitch } from "./guard-simple-body";
import { useBuilderAdvanced } from "./use-builder-advanced";
import { useSampleRecord } from "./use-sample-record";
import { ExpressionEditor } from "./expression-editor";
import { SentencePartsText } from "./guard-message-preview";
import { formatOpenViewFieldValue } from "./live-record-cards";

const LIVE_CHECK_DEBOUNCE_MS = 400;
const CHECKING_INDICATOR_DELAY_MS = 400;

export type CalculatedFieldEditorField = OpenViewDataSourceField & {
  updatedAt?: string;
};

export type CalculatedFieldEditorProps = {
  moduleId: string;
  moduleName: string;
  departmentId?: string;
  fields: readonly CalculatedFieldEditorField[];
  links?: readonly DepartmentLinkField[];
  modules?: readonly { id: string; name: string; departmentId?: string }[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly CalculatedFieldEditorField[]>
  >;
  rows?: readonly OpenViewRecord[];
  primaryFieldId?: string | null;
  region?: WorkspaceRegion;
  mode: "create" | "edit";
  existingField?: CalculatedFieldEditorField;
  initialCreateDraft?: { name: string; draft: BuilderDraft };
  fieldsLoading?: boolean;
  fieldsError?: boolean;
  onRetryFields?: () => void;
  onSaved: (field: CalculatedField) => void;
  onClose: () => void;
  onReloadField?: () =>
    | Promise<CalculatedField | CalculatedFieldEditorField | void>
    | CalculatedField
    | CalculatedFieldEditorField
    | void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

async function fetchFieldWithRevision(
  moduleId: string,
  fieldId: string,
  signal?: AbortSignal,
): Promise<CalculatedFieldEditorField> {
  return readCalculatedFieldRevision(moduleId, fieldId, signal);
}

/**
 * Checks calculated-field syntax locally with `"."` as the decimal mark while
 * leaving field-type, link, and graph authority to the server.
 */
export function localCalculatedSyntaxCheck(
  text: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
): CalculatedExpressionCheck {
  return checkCalculatedExpression(text, fields);
}

/** Formats the preview line using the loaded row title when present. */
export function formatCalculatedExample({
  moduleName,
  resultType,
  preview,
  fields,
  rows,
  primaryFieldId,
  region,
}: {
  moduleName: string;
  resultType: OpenViewQueryFieldType;
  preview: CalculatedFieldPreview | null;
  fields: readonly OpenViewDataSourceField[];
  rows: readonly OpenViewRecord[];
  primaryFieldId: string | null;
  region: WorkspaceRegion | undefined;
}): string {
  if (!preview) {
    return `The example shows here once ${moduleName} has a record.`;
  }
  const matched = rows.find((row) => row.id === preview.recordId);
  const prefix = matched
    ? `Example: ${recordTitle(matched, fields, primaryFieldId)}`
    : `Example (first ${moduleName} record)`;
  const valueText =
    preview.value === null
      ? "blank"
      : formatOpenViewFieldValue(preview.value, resultType, region);
  return `${prefix} → ${valueText}`;
}

/**
 * Computes the PATCH body for edit mode so only changed fields are sent.
 * Returns `null` when nothing changed and the field is not in repair.
 */
export function buildCalculatedUpdatePayload({
  existingField,
  name,
  expression,
  fields,
  linkContext,
}: {
  existingField: CalculatedFieldEditorField;
  name: string;
  expression: string;
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[];
  linkContext?: CalculatedLinkContext;
}): { name?: string; expression?: string } | null {
  const stored =
    typeof existingField.config.expression === "string"
      ? existingField.config.expression
      : "";
  const initialExpression = calculatedEditorExpression(
    stored,
    fields,
    linkContext,
  ).trim();
  const trimmedName = name.trim();
  const trimmedExpression = expression.trim();
  const nameChanged = trimmedName !== existingField.name.trim();
  const inRepair =
    existingField.config.repair !== undefined &&
    existingField.config.repair !== null;
  const expressionChanged = trimmedExpression !== initialExpression || inRepair;
  if (!nameChanged && !expressionChanged) return null;
  const payload: { name?: string; expression?: string } = {};
  if (nameChanged) payload.name = trimmedName;
  if (expressionChanged) payload.expression = trimmedExpression;
  return payload;
}

export type CalculatedFieldEditorBodyProps = {
  mode: "create" | "edit";
  moduleName: string;
  titleText: string;
  descriptionText: string;
  name: string;
  onNameChange: (next: string) => void;
  nameError: string | null;
  nameContainerRef?: Ref<HTMLDivElement>;
  expression: string;
  onExpressionChange: (next: string) => void;
  onExpressionKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onExpressionTextareaMount?: (node: HTMLTextAreaElement | null) => void;
  markedNames: readonly string[];
  operandFields: readonly CalculatedFieldEditorField[];
  linkedInsertables?: readonly LinkInsertable[];
  fieldsLoading: boolean;
  fieldsError: boolean;
  onRetryFields?: () => void;
  resultLine: ReactNode;
  warnings: readonly CalculatedFieldWarning[];
  expressionRefusal: string | null;
  expressionInvalid: boolean;
  formError: string | null;
  staleConflict: boolean;
  reloading?: boolean;
  onReloadField: () => void;
  saving: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  titleAsPlainHeading?: boolean;
  editorView?: "build" | "write";
  onEditorViewChange?: (next: "build" | "write") => void;
  buildUnavailableReason?: string | null;
  buildChecking?: boolean;
  builderDraft?: BuilderDraft;
  onBuilderDraftChange?: (next: BuilderDraft) => void;
  builderCatalog?: BuilderCatalog;
  builderResultType?: string | null;
  builderRefusal?: string | null;
  builderFirstControlRef?: Ref<HTMLSelectElement>;
  showExamples?: boolean;
  onApplyExample?: (draft: BuilderDraft) => void;
  /** Plain-builder options; with `simpleView` the plain Calculation builder shows. */
  simple?: CalculatedSimpleOptions;
  simpleView?: boolean;
  simpleComplete?: boolean;
};

/** Presentational form body inside the right-side calculated-field panel. */
export function CalculatedFieldEditorBody({
  mode,
  moduleName,
  titleText,
  descriptionText,
  name,
  onNameChange,
  nameError,
  nameContainerRef,
  expression,
  onExpressionChange,
  onExpressionKeyDown,
  onExpressionTextareaMount,
  markedNames,
  operandFields,
  linkedInsertables = [],
  fieldsLoading,
  fieldsError,
  onRetryFields,
  resultLine,
  warnings,
  expressionRefusal,
  expressionInvalid,
  formError,
  staleConflict,
  reloading = false,
  onReloadField,
  saving,
  onCancel,
  onSubmit,
  titleAsPlainHeading = false,
  editorView = "write",
  onEditorViewChange,
  buildUnavailableReason = null,
  buildChecking = false,
  builderDraft,
  onBuilderDraftChange,
  builderCatalog,
  builderResultType = null,
  builderRefusal = null,
  builderFirstControlRef,
  showExamples = false,
  onApplyExample,
  simple,
  simpleView = false,
  simpleComplete = false,
}: CalculatedFieldEditorBodyProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const buildNoteId = `${id}-build-note`;
  const sentenceId = `${id}-sentence`;

  const sentenceParts =
    editorView === "build" && builderDraft && builderCatalog
      ? builderSentenceParts(name, builderDraft, builderCatalog)
      : null;
  const sentenceNode = sentenceParts ? (
    <SentencePartsText
      id={sentenceId}
      parts={sentenceParts}
      className="text-sm leading-relaxed max-sm:text-xs"
    />
  ) : null;
  const descriptionNode = titleAsPlainHeading ? (
    <p
      className={cn(
        "text-muted-foreground",
        sentenceNode ? "text-xs" : "text-sm max-sm:text-xs",
      )}
    >
      {descriptionText}
    </p>
  ) : (
    <SheetDescription
      className={sentenceNode ? "text-xs" : "text-sm max-sm:text-xs"}
    >
      {descriptionText}
    </SheetDescription>
  );
  const headerDescription = sentenceNode ? (
    <>
      {sentenceNode}
      {descriptionNode}
    </>
  ) : (
    descriptionNode
  );
  const buildNote =
    editorView === "write"
      ? buildChecking
        ? "Checking…"
        : buildUnavailableReason
      : null;

  const insertablesFallback = fieldsLoading ? (
    <div aria-label="Loading fields" className="flex flex-wrap gap-1">
      <Skeleton className="h-11 w-20 rounded-sm xl:h-6" />
      <Skeleton className="h-11 w-24 rounded-sm xl:h-6" />
      <Skeleton className="h-11 w-16 rounded-sm xl:h-6" />
    </div>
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
  ) : (
    <p className="text-muted-foreground text-xs">
      {moduleName} has no number fields yet.
    </p>
  );

  const warningsSlot =
    warnings.length > 0 ? (
      <div role="status" className="text-warn-text flex flex-col gap-1 text-xs">
        {warnings.map((warning) => (
          <p key={`${warning.code}:${warning.moduleId}`}>
            {formatD9Warning(warning, moduleName)}
          </p>
        ))}
      </div>
    ) : null;

  const notices = (
    <>
      {staleConflict ? (
        <div
          role="alert"
          className="bg-warn-tint text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
        >
          <span>
            Someone changed this field. Reload it to see their version.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 xl:min-h-8"
            pending={reloading}
            pendingLabel="Reloading…"
            onClick={onReloadField}
          >
            Reload field
          </Button>
        </div>
      ) : null}

      {formError ? (
        <p
          role="alert"
          className="text-danger-text flex items-start gap-1.5 text-xs"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span>{formError}</span>
        </p>
      ) : null}
    </>
  );

  const formFields = (
    <>
      {simple ? (
        <>
          <AdvancedSwitch
            checked={simple.advancedOn}
            onChange={simple.onAdvancedChange}
          />
          {simple.note ? (
            <p className="text-muted-foreground text-xs">{simple.note}</p>
          ) : null}
        </>
      ) : null}
      <div ref={nameContainerRef} className="flex flex-col gap-1.5">
        <label htmlFor={nameId} className="text-xs font-medium">
          Name
        </label>
        <Input
          id={nameId}
          type="text"
          required
          maxLength={150}
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
        />
        {nameError ? (
          <p
            id={nameErrorId}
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

      {onEditorViewChange ? (
        <div className="flex flex-col gap-1.5">
          <ToggleGroup
            aria-label="Formula mode"
            variant="segmented"
            multiple={false}
            value={[editorView]}
            className="w-fit"
            onValueChange={(selection) => {
              const next = selection[0];
              if (next === "build" || next === "write") {
                onEditorViewChange(next);
              }
            }}
          >
            <ToggleGroupItem
              value="build"
              disabled={Boolean(
                editorView === "write" && buildUnavailableReason,
              )}
              title={
                editorView === "write" && buildUnavailableReason
                  ? "Build can't show this formula."
                  : undefined
              }
              aria-describedby={buildNote ? buildNoteId : undefined}
              className="flex-none px-4"
            >
              Build
            </ToggleGroupItem>
            <ToggleGroupItem value="write" className="flex-none px-4">
              Write
            </ToggleGroupItem>
          </ToggleGroup>
          {buildNote ? (
            <p id={buildNoteId} className="text-muted-foreground text-xs">
              {buildNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {editorView === "build" &&
      builderDraft &&
      onBuilderDraftChange &&
      builderCatalog ? (
        <CalculatedBuilder
          moduleName={moduleName}
          draft={builderDraft}
          onChange={onBuilderDraftChange}
          catalog={builderCatalog}
          fieldsLoading={fieldsLoading}
          fieldsError={fieldsError}
          onRetryFields={onRetryFields}
          resultType={builderResultType}
          result={resultLine}
          warnings={warningsSlot}
          refusal={builderRefusal ?? expressionRefusal}
          disabled={saving}
          firstControlRef={builderFirstControlRef}
          showExamples={showExamples}
          onApplyExample={onApplyExample}
        />
      ) : (
        <ExpressionEditor
          text={expression}
          onChange={onExpressionChange}
          markedNames={markedNames}
          insertables={operandFields.map((field) => ({
            id: field.id,
            label: `{${field.name}}`,
            snippet: `{${field.name}}`,
          }))}
          linkedInsertables={linkedInsertables}
          functions={CALCULATED_FORMULA_FUNCTIONS}
          result={resultLine}
          warnings={warningsSlot}
          refusal={expressionRefusal}
          invalid={expressionInvalid}
          label="Expression"
          placeholder="{Salary} - {Tax}"
          insertablesLabel="Insert a field"
          insertablesFallback={
            fieldsLoading || fieldsError || linkedInsertables.length === 0
              ? insertablesFallback
              : null
          }
          onTextareaMount={onExpressionTextareaMount}
          onKeyDown={onExpressionKeyDown}
        />
      )}

      {notices}
    </>
  );

  const primaryLabel = mode === "create" ? "Add calculation" : "Save changes";

  if (simple && simpleView && builderDraft && builderCatalog) {
    return (
      <AutomationSheetFrame
        titleText={titleText}
        description={descriptionNode}
        closeDisabled={saving}
        saving={saving}
        primaryLabel={primaryLabel}
        pendingLabel="Saving…"
        primaryDisabled={!simpleComplete}
        hideFooter={!simple.started}
        onCancel={onCancel}
        onSubmit={onSubmit}
        titleAsPlainHeading={titleAsPlainHeading}
      >
        <CalculatedSimpleBody
          simple={simple}
          moduleName={moduleName}
          draft={builderDraft}
          onDraftChange={onBuilderDraftChange ?? (() => undefined)}
          catalog={builderCatalog}
          fieldsLoading={fieldsLoading}
          fieldsError={fieldsError}
          onRetryFields={onRetryFields}
          name={name}
          onNameChange={onNameChange}
          nameError={nameError}
          nameContainerRef={nameContainerRef}
          resultType={builderResultType}
          resultLine={resultLine}
          warnings={warningsSlot}
          refusal={builderRefusal ?? expressionRefusal}
          complete={simpleComplete}
          saving={saving}
          notices={notices}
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

/**
 * Create/edit right-side panel for module-wide calculated fields (full screen
 * below 640px), running live debounced checks on the server.
 */
export function CalculatedFieldEditor({
  moduleId,
  moduleName,
  departmentId,
  fields,
  links = [],
  modules = [],
  linkedFieldsByModule = {},
  rows = [],
  primaryFieldId = null,
  region,
  mode,
  existingField,
  initialCreateDraft,
  fieldsLoading = false,
  fieldsError = false,
  onRetryFields,
  onSaved,
  onClose,
  onReloadField,
  returnFocus,
}: CalculatedFieldEditorProps) {
  const nameContainerRef = useRef<HTMLDivElement | null>(null);
  const expressionAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const builderFirstControlRef = useRef<HTMLSelectElement | null>(null);
  const submitLock = useRef(false);
  const {
    open: sheetOpen,
    closing,
    requestClose: closeSheet,
    onOpenChangeComplete,
  } = useAutomationSheetPresence(onClose);

  const focusNameInput = () => {
    nameContainerRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  };

  const [loadedField, setLoadedField] =
    useState<CalculatedFieldEditorField | null>(null);
  const activeField = loadedField ?? existingField;

  const linkedModuleIds = useMemo(() => {
    const ownDepartment =
      departmentId ??
      modules.find((item) => item.id === moduleId)?.departmentId;
    const modulesById = new Map(modules.map((item) => [item.id, item]));
    const ids = new Set<string>();
    for (const link of links) {
      if (link.isDeleted || !link.targetModuleId) continue;
      if (link.moduleId !== moduleId && link.targetModuleId !== moduleId) {
        continue;
      }
      const otherId =
        link.moduleId === moduleId ? link.targetModuleId : link.moduleId;
      if (otherId in linkedFieldsByModule) continue;
      if (ownDepartment !== undefined) {
        const otherMod = modulesById.get(otherId);
        if (!otherMod || otherMod.departmentId !== ownDepartment) continue;
      }
      ids.add(otherId);
    }
    return [...ids];
  }, [links, moduleId, departmentId, modules, linkedFieldsByModule]);

  const linkedQueries = useQueries({
    queries: linkedModuleIds.map((linkedId) => allFieldsOptions(linkedId)),
  });

  const resolvedFieldsByModule = useMemo(() => {
    const merged: Record<string, readonly CalculatedFieldEditorField[]> = {
      ...linkedFieldsByModule,
      [moduleId]: fields,
    };
    linkedModuleIds.forEach((linkedId, index) => {
      const data = linkedQueries[index]?.data;
      if (data) merged[linkedId] = data;
    });
    return merged;
  }, [linkedFieldsByModule, moduleId, fields, linkedModuleIds, linkedQueries]);

  const linkContext: CalculatedLinkContext | undefined = useMemo(
    () =>
      links.length > 0
        ? {
            moduleId,
            links,
            fieldsByModule: resolvedFieldsByModule,
            modules,
          }
        : undefined,
    [moduleId, links, resolvedFieldsByModule, modules],
  );

  const allKnownFields = useMemo(
    () => [
      ...fields,
      ...Object.entries(resolvedFieldsByModule).flatMap(([id, list]) =>
        id === moduleId ? [] : list,
      ),
    ],
    [fields, resolvedFieldsByModule, moduleId],
  );

  const [typedName, setTypedName] = useState<string | null>(null);
  const [typedExpression, setTypedExpression] = useState<string | null>(null);
  const [userView, setUserView] = useState<"build" | "write" | null>(null);
  const [editedBuilderDraft, setEditedBuilderDraft] =
    useState<BuilderDraft | null>(null);
  const [lastBuiltSnapshot, setLastBuiltSnapshot] = useState<{
    expression: string;
    draft: BuilderDraft;
  } | null>(null);
  const [builderValidationError, setBuilderValidationError] = useState<
    string | null
  >(null);
  const [pendingSwitchToBuild, setPendingSwitchToBuild] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitExpressionError, setSubmitExpressionError] =
    useState<unknown>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [advancedPref, setAdvancedPref] = useBuilderAdvanced();
  const [startedByCard, setStartedByCard] = useState(
    mode === "edit" || Boolean(initialCreateDraft),
  );

  const builderCatalog = useMemo(
    () =>
      buildBuilderCatalog({
        moduleId,
        departmentId,
        fields,
        selfId: mode === "edit" ? activeField?.id : undefined,
        links,
        modules,
        fieldsByModule: resolvedFieldsByModule,
      }),
    [
      moduleId,
      departmentId,
      fields,
      mode,
      activeField?.id,
      links,
      modules,
      resolvedFieldsByModule,
    ],
  );

  const storedExpression =
    mode === "edit" &&
    activeField &&
    typeof activeField.config.expression === "string"
      ? activeField.config.expression
      : "";
  const initialExpression = useMemo(() => {
    if (mode === "edit" && storedExpression) {
      return calculatedEditorExpression(storedExpression, fields, linkContext);
    }
    if (mode === "create" && initialCreateDraft) {
      const formula = formulaFromDraft(
        initialCreateDraft.draft,
        builderCatalog,
      );
      return formula
        ? emitBuilderEditorExpression(formula, builderCatalog)
        : "";
    }
    return "";
  }, [
    mode,
    storedExpression,
    fields,
    linkContext,
    initialCreateDraft,
    builderCatalog,
  ]);
  const initialName =
    mode === "edit" && activeField
      ? activeField.name
      : (initialCreateDraft?.name ?? "");

  const name = typedName ?? initialName;
  const expression = typedExpression ?? initialExpression;
  const isDirty = name !== initialName || expression !== initialExpression;

  const catalogLoading =
    fieldsLoading || linkedQueries.some((query) => query.isPending);
  const editStructuralParse = useMemo(
    () =>
      mode === "edit" && storedExpression
        ? parseStoredFormula(storedExpression)
        : null,
    [mode, storedExpression],
  );
  const editCatalogParse = useMemo(() => {
    if (mode !== "edit" || !storedExpression) return null;
    if (editStructuralParse && !editStructuralParse.ok) {
      return editStructuralParse;
    }
    if (catalogLoading) {
      return editStructuralParse;
    }
    return parseStoredFormula(storedExpression, builderCatalog);
  }, [
    mode,
    storedExpression,
    editStructuralParse,
    catalogLoading,
    builderCatalog,
  ]);
  const defaultView: "build" | "write" =
    mode === "create" || editCatalogParse?.ok ? "build" : "write";
  const editorView: "build" | "write" = userView ?? defaultView;

  // The plain builder shows only what the Build view can show; a formula that
  // was written out, or a Write view in progress, keeps the full form.
  const fitsSimple = editorView === "build";
  const simpleView = !advancedPref && fitsSimple;

  const initialBuilderDraft = useMemo(
    () =>
      mode === "edit" && editCatalogParse?.ok
        ? draftFromFormula(editCatalogParse.formula)
        : (initialCreateDraft?.draft ?? createEmptyBuilderDraft()),
    [mode, editCatalogParse, initialCreateDraft],
  );
  const activeBuilderDraft = editedBuilderDraft ?? initialBuilderDraft;
  const started = startedByCard || isDirty;
  const sample = useSampleRecord(moduleId, fields, simpleView && started);
  const autoName = simpleCalculationComplete(activeBuilderDraft, builderCatalog)
    ? autoCalculationName(activeBuilderDraft, builderCatalog)
    : "";
  const simpleComplete =
    simpleView && simpleCalculationComplete(activeBuilderDraft, builderCatalog);
  const showExamples =
    mode === "create" &&
    editorView === "build" &&
    !initialCreateDraft &&
    editedBuilderDraft === null &&
    expression.trim() === "";

  // Edit mode may open from `allFieldsOptions`, whose rows omit `updatedAt`.
  // Fetch the field record once so `PATCH` always has a current `If-Match`.
  const revisionQuery = useQuery({
    queryKey: [
      "openview",
      "calculated-field-revision",
      moduleId,
      activeField?.id ?? "",
    ],
    queryFn: ({ signal }) =>
      fetchFieldWithRevision(moduleId, activeField!.id, signal),
    enabled: Boolean(mode === "edit" && activeField && !activeField.updatedAt),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const currentUpdatedAt =
    activeField?.updatedAt ?? revisionQuery.data?.updatedAt;

  const localSyntax = useMemo(
    () => localCalculatedSyntaxCheck(expression, fields),
    [expression, fields],
  );
  const hasExpressionText = expression.trim().length > 0;
  const localProblem =
    hasExpressionText && !localSyntax.ok ? localSyntax : null;

  const [debouncedInput, setDebouncedInput] = useState<{
    name: string;
    expression: string;
  }>(() => ({
    name: initialName.trim(),
    expression: initialExpression.trim(),
  }));

  useEffect(() => {
    const trimmedName = name.trim();
    const trimmedExpression = expression.trim();
    if (!trimmedExpression || !localSyntax.ok) {
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedInput({
        name: trimmedName,
        expression: trimmedExpression,
      });
    }, LIVE_CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [name, expression, localSyntax.ok]);

  const checkEnabled =
    hasExpressionText &&
    localSyntax.ok &&
    debouncedInput.expression.length > 0 &&
    debouncedInput.expression === expression.trim() &&
    debouncedInput.name === name.trim();

  const checkQuery = useQuery({
    queryKey: openViewKeys.calculatedCheck(
      moduleId,
      debouncedInput.name,
      debouncedInput.expression,
    ),
    queryFn: ({ signal }) =>
      checkCalculatedField(
        {
          moduleId,
          name: debouncedInput.name,
          expression: debouncedInput.expression,
        },
        signal,
      ),
    enabled: checkEnabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const [showCheckingDelayed, setShowCheckingDelayed] = useState(false);
  useEffect(() => {
    if (!checkQuery.isFetching) {
      setShowCheckingDelayed(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowCheckingDelayed(true);
    }, CHECKING_INDICATOR_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [checkQuery.isFetching]);

  const checking = checkQuery.isFetching && showCheckingDelayed;

  const liveExpressionError =
    checkEnabled && checkQuery.isError ? checkQuery.error : null;
  const activeExpressionError = submitExpressionError ?? liveExpressionError;
  const activeMarks =
    !localProblem && activeExpressionError
      ? refusalMarks(
          activeExpressionError,
          allKnownFields,
          expression,
          moduleId,
        )
      : null;

  const checkFailedUnexpectedly =
    checkEnabled && checkQuery.isError && !activeMarks && !checking;

  type BuildAvailability =
    | { available: true; draft: BuilderDraft }
    | { available: false; reason: string }
    | { available: "pending" };

  const buildAvailability: BuildAvailability = useMemo(() => {
    const trimmed = expression.trim();
    if (!trimmed) {
      return { available: true, draft: createEmptyBuilderDraft() };
    }
    if (
      lastBuiltSnapshot !== null &&
      expression === lastBuiltSnapshot.expression
    ) {
      return { available: true, draft: lastBuiltSnapshot.draft };
    }
    if (mode === "edit" && trimmed === initialExpression.trim()) {
      if (editCatalogParse?.ok) {
        return {
          available: true,
          draft: draftFromFormula(editCatalogParse.formula),
        };
      }
      const reason =
        editCatalogParse && !editCatalogParse.ok
          ? editCatalogParse.reason
          : null;
      return {
        available: false,
        reason:
          !reason || reason === "The builder cannot show this formula."
            ? "Build can't show this formula."
            : `Build can't show this formula: ${reason}`,
      };
    }
    if (localProblem || activeMarks) {
      return {
        available: false,
        reason: "Build can't show this formula: Fix the formula errors first.",
      };
    }
    if (checkFailedUnexpectedly) {
      return {
        available: false,
        reason:
          "Build can't show this formula: Check the formula before switching to Build.",
      };
    }
    if (checkEnabled && checkQuery.data && !checkQuery.isFetching) {
      const parsed = parseStoredFormula(
        checkQuery.data.expression,
        builderCatalog,
      );
      if (parsed.ok) {
        return { available: true, draft: draftFromFormula(parsed.formula) };
      }
      return {
        available: false,
        reason:
          parsed.reason === "The builder cannot show this formula."
            ? "Build can't show this formula."
            : `Build can't show this formula: ${parsed.reason}`,
      };
    }
    return { available: "pending" };
  }, [
    expression,
    lastBuiltSnapshot,
    mode,
    initialExpression,
    editCatalogParse,
    localProblem,
    activeMarks,
    checkFailedUnexpectedly,
    checkEnabled,
    checkQuery.data,
    checkQuery.isFetching,
    builderCatalog,
  ]);

  useEffect(() => {
    if (!pendingSwitchToBuild || editorView !== "write") return;
    if (buildAvailability.available === true) {
      setPendingSwitchToBuild(false);
      setEditedBuilderDraft(buildAvailability.draft);
      setBuilderValidationError(null);
      setUserView("build");
    } else if (buildAvailability.available === false) {
      setPendingSwitchToBuild(false);
    }
  }, [pendingSwitchToBuild, editorView, buildAvailability]);

  const handleBuilderDraftChange = (nextDraft: BuilderDraft) => {
    setEditedBuilderDraft(nextDraft);
    setBuilderValidationError(null);
    if (submitExpressionError) setSubmitExpressionError(null);
    if (formError) setFormError(null);

    const formula = formulaFromDraft(nextDraft, builderCatalog);
    if (formula) {
      const emitted = emitBuilderEditorExpression(formula, builderCatalog);
      setTypedExpression(emitted);
      setLastBuiltSnapshot({ expression: emitted, draft: nextDraft });
      return;
    }

    const isBlankCreateDraft =
      mode === "create" &&
      ((nextDraft.kind === "chain" &&
        nextDraft.steps.length === 0 &&
        ((nextDraft.first.kind === "field" && !nextDraft.first.fieldId) ||
          (nextDraft.first.kind === "number" &&
            !nextDraft.first.value.trim()))) ||
        (nextDraft.kind === "lookup" && !nextDraft.fieldId));
    if (isBlankCreateDraft) {
      setTypedExpression("");
      setLastBuiltSnapshot({ expression: "", draft: nextDraft });
    } else {
      setLastBuiltSnapshot({ expression, draft: nextDraft });
    }
  };

  const handleEditorViewChange = (next: "build" | "write") => {
    if (next === editorView) return;
    if (next === "write") {
      setPendingSwitchToBuild(false);
      setBuilderValidationError(null);
      setUserView("write");
      return;
    }
    if (buildAvailability.available === true) {
      setEditedBuilderDraft(buildAvailability.draft);
      setBuilderValidationError(null);
      setUserView("build");
      return;
    }
    if (buildAvailability.available === "pending") {
      setDebouncedInput({
        name: name.trim(),
        expression: expression.trim(),
      });
      setPendingSwitchToBuild(true);
    }
  };

  const builderResultType =
    checkEnabled && checkQuery.data && !activeMarks
      ? checkQuery.data.resultType
      : mode === "edit" &&
          expression.trim() === initialExpression.trim() &&
          typeof activeField?.config.result_type === "string"
        ? activeField.config.result_type
        : null;

  let resultLine: ReactNode = null;
  if (localProblem) {
    resultLine = (
      <span className="text-danger-text flex items-start gap-1.5">
        <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>{localProblem.words}</span>
      </span>
    );
  } else if (checking) {
    resultLine = <span className="text-muted-foreground">Checking…</span>;
  } else if (checkFailedUnexpectedly) {
    resultLine = (
      <span className="text-muted-foreground inline-flex flex-wrap items-center gap-2">
        <span>The example could not be checked.</span>
        <button
          type="button"
          className="text-action-text underline underline-offset-4"
          onClick={() => void checkQuery.refetch()}
        >
          Check again
        </button>
      </span>
    );
  } else if (checkEnabled && checkQuery.data && !activeMarks) {
    const example = formatCalculatedExample({
      moduleName,
      resultType: checkQuery.data.resultType,
      preview: checkQuery.data.preview,
      fields,
      rows,
      primaryFieldId,
      region,
    });
    resultLine = (
      <span className="text-muted-foreground tabular-nums">{example}</span>
    );
  }

  const operandFields = useMemo(
    () =>
      writeOperandOptions(
        fields,
        mode === "edit" ? activeField?.id : undefined,
      ),
    [fields, mode, activeField?.id],
  );

  const linkedChips = useMemo(
    () =>
      links.length > 0
        ? linkInsertables({
            moduleId,
            departmentId,
            links,
            fieldsByModule: resolvedFieldsByModule,
            modules,
          })
        : [],
    [links, moduleId, departmentId, resolvedFieldsByModule, modules],
  );

  const titleText =
    mode === "create"
      ? `New calculation for everyone on ${moduleName}`
      : `Edit ${activeField?.name ?? ""} for everyone on ${moduleName}`;
  const descriptionText = `Everyone who can open a ${moduleName} record sees this value.`;

  const requestClose = () => {
    if (saving || confirmDiscardOpen || closing) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeSheet();
  };

  const handleReloadField = async () => {
    if (!activeField || reloading) return;
    setReloading(true);
    setFormError(null);
    try {
      const result = await onReloadField?.();
      const fresh =
        result && "updatedAt" in result && result.updatedAt
          ? result
          : await fetchFieldWithRevision(moduleId, activeField.id);
      setLoadedField(fresh);
      setStaleConflict(false);
    } catch {
      setFormError("The field could not be reloaded. Try again.");
    } finally {
      setReloading(false);
    }
  };

  const submit = async () => {
    if (submitLock.current || saving || closing) return;
    setNameError(null);
    setSubmitExpressionError(null);
    setFormError(null);
    setStaleConflict(false);

    const trimmedName = name.trim() || (simpleView ? autoName : "");
    const trimmedExpression = expression.trim();
    if (!trimmedName) {
      setNameError("Enter a field name.");
      focusNameInput();
      return;
    }
    if (editorView === "build") {
      const formula = formulaFromDraft(activeBuilderDraft, builderCatalog);
      if (!formula) {
        setBuilderValidationError(
          activeBuilderDraft.kind === "lookup"
            ? "Choose a linked record and field."
            : "Complete or remove any unfinished step, and use digits with . for numbers.",
        );
        builderFirstControlRef.current?.focus();
        return;
      }
    }
    if (!trimmedExpression || !localSyntax.ok) {
      expressionAreaRef.current?.focus();
      return;
    }

    submitLock.current = true;
    setSaving(true);
    try {
      if (mode === "create") {
        const created = await createCalculatedField({
          moduleId,
          name: trimmedName,
          expression: trimmedExpression,
        });
        onSaved(created);
        closeSheet();
        return;
      }

      if (!activeField) return;
      const patch = buildCalculatedUpdatePayload({
        existingField: activeField,
        name: trimmedName,
        expression: trimmedExpression,
        fields,
        linkContext,
      });
      if (!patch) {
        closeSheet();
        return;
      }
      const updatedAt =
        currentUpdatedAt ??
        (await fetchFieldWithRevision(moduleId, activeField.id)).updatedAt;
      if (!updatedAt) {
        setFormError("Changes could not be saved. Try again.");
        return;
      }
      const updated = await updateCalculatedField({
        fieldId: activeField.id,
        updatedAt,
        ...patch,
      });
      onSaved(updated);
      closeSheet();
    } catch (error) {
      const refusal = getCalculatedFieldRefusal(error);
      if (refusal?.kind === "field_name_conflict") {
        setNameError(refusal.message);
        focusNameInput();
      } else if (refusal?.kind === "expression_invalid") {
        setSubmitExpressionError(error);
        expressionAreaRef.current?.focus();
      } else if (refusal?.kind === "stale_field") {
        setStaleConflict(true);
      } else if (refusal?.kind === "limit_reached") {
        setFormError(refusal.message);
      } else {
        // Includes 428 missing_precondition and unexpected server failures.
        setFormError("Changes could not be saved. Try again.");
      }
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const handleExpressionKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const startFromCard = (id: CalculatedPresetId | "blank") => {
    const draft =
      id === "blank"
        ? blankCalculationDraft()
        : getCalculatedBuilderPresets(builderCatalog).find(
            (preset) => preset.id === id,
          )?.draft;
    if (!draft) return;
    setStartedByCard(true);
    handleBuilderDraftChange(draft);
  };

  const startOver = () => {
    setEditedBuilderDraft(createEmptyBuilderDraft());
    setTypedExpression(null);
    setTypedName(null);
    setLastBuiltSnapshot(null);
    setBuilderValidationError(null);
    setSubmitExpressionError(null);
    setStartedByCard(false);
  };

  const initialFocus = () =>
    simpleView
      ? undefined
      : mode === "create"
        ? (nameContainerRef.current?.querySelector<HTMLInputElement>("input") ??
          null)
        : editorView === "write"
          ? expressionAreaRef.current
          : (builderFirstControlRef.current ??
            nameContainerRef.current?.querySelector<HTMLInputElement>(
              "input",
            ) ??
            null);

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
        wide={simpleView}
      >
        <CalculatedFieldEditorBody
          mode={mode}
          moduleName={moduleName}
          titleText={titleText}
          descriptionText={descriptionText}
          name={name}
          onNameChange={(next) => {
            setTypedName(next);
            if (nameError) setNameError(null);
          }}
          nameError={nameError}
          nameContainerRef={nameContainerRef}
          expression={expression}
          onExpressionChange={(next) => {
            setTypedExpression(next);
            setPendingSwitchToBuild(false);
            if (submitExpressionError) setSubmitExpressionError(null);
            if (formError) setFormError(null);
          }}
          onExpressionKeyDown={handleExpressionKeyDown}
          onExpressionTextareaMount={(node) => {
            expressionAreaRef.current = node;
          }}
          markedNames={
            localProblem ? localProblem.names : (activeMarks?.names ?? [])
          }
          operandFields={operandFields}
          linkedInsertables={linkedChips}
          fieldsLoading={fieldsLoading}
          fieldsError={fieldsError}
          onRetryFields={onRetryFields}
          resultLine={resultLine}
          warnings={checkEnabled ? (checkQuery.data?.warnings ?? []) : []}
          expressionRefusal={
            localProblem ? null : (activeMarks?.message ?? null)
          }
          expressionInvalid={Boolean(localProblem || activeMarks)}
          formError={formError}
          staleConflict={staleConflict}
          reloading={reloading}
          onReloadField={() => void handleReloadField()}
          saving={saving}
          onCancel={requestClose}
          onSubmit={() => void submit()}
          editorView={editorView}
          onEditorViewChange={handleEditorViewChange}
          buildUnavailableReason={
            editorView === "write" && buildAvailability.available === false
              ? buildAvailability.reason
              : null
          }
          buildChecking={editorView === "write" && pendingSwitchToBuild}
          builderDraft={activeBuilderDraft}
          onBuilderDraftChange={handleBuilderDraftChange}
          builderCatalog={builderCatalog}
          builderResultType={builderResultType}
          builderRefusal={builderValidationError}
          builderFirstControlRef={builderFirstControlRef}
          simple={{
            started,
            onStart: startFromCard,
            onStartOver:
              mode === "create" && !initialCreateDraft ? startOver : undefined,
            advancedOn: advancedPref,
            onAdvancedChange: setAdvancedPref,
            sampleRows: sample.rows,
            sampleLive: sample.live,
            autoName,
            note:
              !simpleView && !advancedPref && !fitsSimple
                ? "This formula is written out, so the full form opens."
                : undefined,
          }}
          simpleView={simpleView}
          simpleComplete={simpleComplete}
          showExamples={showExamples}
          onApplyExample={(presetDraft) => {
            const guarded = applyCalculatedBuilderPreset(
              activeBuilderDraft,
              expression,
              presetDraft,
            );
            if (!guarded) return;
            handleBuilderDraftChange(guarded);
            requestAnimationFrame(() =>
              builderFirstControlRef.current?.focus(),
            );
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
          <AlertDialogFooter>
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

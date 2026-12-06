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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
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
  buildBuilderCatalog,
  createEmptyBuilderDraft,
  draftFromFormula,
  emitBuilderEditorExpression,
  formulaFromDraft,
  parseStoredFormula,
  type BuilderCatalog,
  type BuilderDraft,
} from "../domain/calculated-builder";
import {
  CALCULATED_FIELD_FUNCTIONS,
  calculatedEditorExpression,
  formatD9Warning,
  linkInsertables,
  operandOptions,
  refusalMarks,
  type CalculatedLinkContext,
  type LinkInsertable,
} from "../domain/calculated-expression";
import {
  checkExpression,
  type ExpressionCheck,
  type ExpressionColumn,
} from "../domain/sheet-expression";
import { CalculatedBuilder } from "./calculated-builder";
import { ExpressionEditor } from "./expression-editor";
import { formatOpenViewFieldValue } from "./live-record-cards";
import { useNarrowScreen } from "./live-record-results";

export const NARROW_PANEL_CLASS =
  "-m-4 flex max-h-[88dvh] w-[calc(100%+2rem)] max-w-none flex-col gap-0 self-end rounded-b-none p-0";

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

function normalizeCountCalls(
  text: string,
): { ok: true; rewritten: string } | { ok: false; check: ExpressionCheck } {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "{") {
      const end = text.indexOf("}", index);
      if (end < 0) return { ok: true, rewritten: out + text.slice(index) };
      out += text.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (/[a-zA-Z_]/.test(char)) {
      let end = index;
      while (end < text.length && /[a-zA-Z0-9_]/.test(text[end]!)) end += 1;
      const word = text.slice(index, end);
      let ws = end;
      while (ws < text.length && /\s/.test(text[ws]!)) ws += 1;
      if (word.toUpperCase() === "COUNT" && text[ws] === "(") {
        let depth = 1;
        let cursor = ws + 1;
        let commas = 0;
        let hasContent = false;
        while (cursor < text.length && depth > 0) {
          const ch = text[cursor]!;
          if (ch === "{") {
            hasContent = true;
            const closeBrace = text.indexOf("}", cursor);
            if (closeBrace < 0) break;
            cursor = closeBrace + 1;
            continue;
          }
          if (ch === "(") depth += 1;
          else if (ch === ")") depth -= 1;
          else if (depth === 1 && (ch === "," || ch === ";")) commas += 1;
          else if (!/\s/.test(ch)) hasContent = true;
          cursor += 1;
        }
        if (depth > 0) {
          return {
            ok: false,
            check: {
              ok: false,
              reason: "syntax",
              words: "COUNT( is missing its ).",
              names: [],
            },
          };
        }
        if (!hasContent || commas > 0) {
          return {
            ok: false,
            check: {
              ok: false,
              reason: "arguments",
              words: "COUNT takes one link, such as COUNT({Paylists}).",
              names: [],
            },
          };
        }
        out += "SUM";
        index = end;
        continue;
      }
      out += word;
      index = end;
      continue;
    }
    out += char;
    index += 1;
  }
  return { ok: true, rewritten: out };
}

/**
 * Reuses `checkExpression` with field ids as keys and `"."` as the decimal
 * mark to catch syntax errors locally while leaving field/type/graph authority
 * to the server. Supports `COUNT` in addition to sheet functions.
 */
export function localCalculatedSyntaxCheck(
  text: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
): ExpressionCheck {
  if (/\{\s*\}/.test(text)) {
    return {
      ok: false,
      reason: "syntax",
      words: "Enter a field name inside {}.",
      names: [],
    };
  }
  const normalized = normalizeCountCalls(text);
  if (!normalized.ok) return normalized.check;

  const knownNames = new Set(
    fields.map((field) => field.name.trim().toLowerCase()),
  );
  const columns: ExpressionColumn[] = fields.map((field) => ({
    key: field.id,
    name: field.name,
    numeric: true,
  }));
  // Keep unknown `{Name}` and link path placeholders out of `unknown_column`
  // so the parser still catches syntax errors immediately and the server owns
  // missing names.
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const raw = match[1].trim();
    if (!raw) continue;
    const folded = raw.toLowerCase();
    if (!knownNames.has(folded)) {
      knownNames.add(folded);
      columns.push({ key: "__unknown__", name: raw, numeric: true });
    }
  }
  return checkExpression(normalized.rewritten, columns, ".");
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
  narrow: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  titleAsPlainHeading?: boolean;
  editorView?: "build" | "write";
  onEditorViewChange?: (next: "build" | "write") => void;
  buildUnavailableReason?: string | null;
  builderDraft?: BuilderDraft;
  onBuilderDraftChange?: (next: BuilderDraft) => void;
  builderCatalog?: BuilderCatalog;
  builderResultType?: string | null;
  builderRefusal?: string | null;
  builderFirstControlRef?: Ref<HTMLSelectElement>;
};

/** Presentational form body shared between the desktop dialog and narrow bottom panel. */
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
  narrow,
  onCancel,
  onSubmit,
  titleAsPlainHeading = false,
  editorView = "write",
  onEditorViewChange,
  buildUnavailableReason = null,
  builderDraft,
  onBuilderDraftChange,
  builderCatalog,
  builderResultType = null,
  builderRefusal = null,
  builderFirstControlRef,
}: CalculatedFieldEditorBodyProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const buildNoteId = `${id}-build-note`;

  const titleNode = titleAsPlainHeading ? (
    <h2 className="text-base font-semibold">{titleText}</h2>
  ) : (
    <DialogTitle className={narrow ? "truncate" : undefined}>
      {titleText}
    </DialogTitle>
  );
  const descriptionNode = titleAsPlainHeading ? (
    <p className="text-muted-foreground text-sm">{descriptionText}</p>
  ) : (
    <DialogDescription className={narrow ? "text-xs" : undefined}>
      {descriptionText}
    </DialogDescription>
  );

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

  const formFields = (
    <>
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
                  ? "Not available for this formula"
                  : undefined
              }
              aria-describedby={
                editorView === "write" && buildUnavailableReason
                  ? buildNoteId
                  : undefined
              }
              className="flex-none px-4"
            >
              Build
            </ToggleGroupItem>
            <ToggleGroupItem value="write" className="flex-none px-4">
              Write
            </ToggleGroupItem>
          </ToggleGroup>
          {editorView === "write" && buildUnavailableReason ? (
            <p id={buildNoteId} className="text-muted-foreground text-xs">
              {buildUnavailableReason}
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
          fieldName={name}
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
          functions={CALCULATED_FIELD_FUNCTIONS}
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

  const primaryLabel = mode === "create" ? "Add field" : "Save changes";

  if (narrow) {
    return (
      <>
        <header className="flex items-start justify-between gap-2 border-b px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {titleNode}
            {descriptionNode}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="-mr-2 size-11 shrink-0"
            aria-label="Close"
            disabled={saving}
            onClick={onCancel}
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ×
            </span>
          </Button>
        </header>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
            {formFields}
          </div>
          <div className="bg-card sticky bottom-0 flex items-center justify-end gap-2 border-t px-4 py-3">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={saving}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="min-h-11 flex-1"
              pending={saving}
              pendingLabel="Saving…"
            >
              {primaryLabel}
            </Button>
          </div>
        </form>
      </>
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <DialogFrameHeader
        title={titleNode}
        description={descriptionNode}
        closeLabel="Close"
        closeDisabled={saving}
        onClose={onCancel}
      />
      {formFields}
      <DialogFrameFooter>
        <DialogFooter className="mt-0">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 xl:min-h-9"
            disabled={saving}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            className="min-h-11 xl:min-h-9"
            pending={saving}
            pendingLabel="Saving…"
          >
            {primaryLabel}
          </Button>
        </DialogFooter>
      </DialogFrameFooter>
    </form>
  );
}

/**
 * Create/edit modal for module-wide calculated fields. Renders a centered dialog
 * from 768px and a bottom panel below it, running live debounced checks on the server.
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
  fieldsLoading = false,
  fieldsError = false,
  onRetryFields,
  onSaved,
  onClose,
  onReloadField,
  returnFocus,
}: CalculatedFieldEditorProps) {
  const narrow = useNarrowScreen();
  const nameContainerRef = useRef<HTMLDivElement | null>(null);
  const expressionAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const builderFirstControlRef = useRef<HTMLSelectElement | null>(null);
  const submitLock = useRef(false);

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

  const storedExpression =
    mode === "edit" &&
    activeField &&
    typeof activeField.config.expression === "string"
      ? activeField.config.expression
      : "";
  const initialExpression = useMemo(
    () =>
      mode === "edit" && storedExpression
        ? calculatedEditorExpression(storedExpression, fields, linkContext)
        : "",
    [mode, storedExpression, fields, linkContext],
  );
  const initialName = mode === "edit" && activeField ? activeField.name : "";

  const name = typedName ?? initialName;
  const expression = typedExpression ?? initialExpression;
  const isDirty = name !== initialName || expression !== initialExpression;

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

  const initialBuilderDraft = useMemo(
    () =>
      mode === "edit" && editCatalogParse?.ok
        ? draftFromFormula(editCatalogParse.formula)
        : createEmptyBuilderDraft(),
    [mode, editCatalogParse],
  );
  const activeBuilderDraft = editedBuilderDraft ?? initialBuilderDraft;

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
      return {
        available: false,
        reason:
          "Not available for this formula. The builder cannot show this formula.",
      };
    }
    if (localProblem || activeMarks) {
      return {
        available: false,
        reason: "Not available for this formula: Fix the formula errors first.",
      };
    }
    if (checkFailedUnexpectedly) {
      return {
        available: false,
        reason:
          "Not available for this formula: Check the formula before switching to Build.",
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
        reason: `Not available for this formula: ${parsed.reason}`,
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
    () => operandOptions(fields, mode === "edit" ? activeField?.id : undefined),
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
      ? `New calculated field for everyone on ${moduleName}`
      : `Edit ${activeField?.name ?? ""} for everyone on ${moduleName}`;
  const descriptionText = `Everyone who can open a ${moduleName} record sees this value.`;

  const requestClose = () => {
    if (saving || confirmDiscardOpen) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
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
    if (submitLock.current || saving) return;
    setNameError(null);
    setSubmitExpressionError(null);
    setFormError(null);
    setStaleConflict(false);

    const trimmedName = name.trim();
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
        onClose();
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
        onClose();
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
      onClose();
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

  const initialFocus = () =>
    mode === "create"
      ? (nameContainerRef.current?.querySelector<HTMLInputElement>("input") ??
        null)
      : editorView === "write"
        ? expressionAreaRef.current
        : (builderFirstControlRef.current ??
          nameContainerRef.current?.querySelector<HTMLInputElement>("input") ??
          null);

  return (
    <>
      <Dialog
        open
        dismissible={!saving && !confirmDiscardOpen}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          className={
            narrow
              ? cn("slim-ui", NARROW_PANEL_CLASS)
              : cn(dialogFrameContentClass, "sm:max-w-lg")
          }
          initialFocus={initialFocus}
          finalFocus={returnFocus}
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
            narrow={narrow}
            onCancel={requestClose}
            onSubmit={() => void submit()}
            editorView={editorView}
            onEditorViewChange={handleEditorViewChange}
            buildUnavailableReason={
              editorView === "write" && buildAvailability.available === false
                ? buildAvailability.reason
                : null
            }
            builderDraft={activeBuilderDraft}
            onBuilderDraftChange={handleBuilderDraftChange}
            builderCatalog={builderCatalog}
            builderResultType={builderResultType}
            builderRefusal={builderValidationError}
            builderFirstControlRef={builderFirstControlRef}
          />
        </DialogContent>
      </Dialog>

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
                onClose();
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

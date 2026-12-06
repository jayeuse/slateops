"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { AlertCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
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
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import {
  createDepartmentLink,
  getDepartmentLinkRefusal,
  type DepartmentLinkField,
  type DepartmentModuleSummary,
} from "../adapters/calculated-links-api";
import { linkWhereItShowsParts, pluralModuleName } from "../domain/link-words";
import { NARROW_PANEL_CLASS } from "./calculated-field-editor";
import { SentencePartsText } from "./guard-message-preview";
import { useNarrowScreen } from "./live-record-results";

export type CalculatedLinkEditorProps = {
  moduleId: string;
  moduleName: string;
  departmentName?: string;
  targetModules: readonly DepartmentModuleSummary[];
  modulesLoading?: boolean;
  modulesError?: boolean;
  onRetryModules?: () => void;
  onSaved: (link: DepartmentLinkField) => void;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

export type CalculatedLinkEditorBodyProps = {
  moduleName: string;
  departmentName?: string;
  name: string;
  onNameChange: (next: string) => void;
  nameError: string | null;
  targetModuleId: string;
  onTargetModuleChange: (next: string) => void;
  targetModules: readonly DepartmentModuleSummary[];
  modulesLoading: boolean;
  modulesError: boolean;
  onRetryModules?: () => void;
  multipleTargets: boolean;
  onMultipleTargetsChange: (next: boolean) => void;
  multipleSources: boolean;
  onMultipleSourcesChange: (next: boolean) => void;
  formError: string | null;
  saving: boolean;
  narrow: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  titleAsPlainHeading?: boolean;
};

/** Presentational form body shared between desktop dialog and 390px bottom panel. */
export function CalculatedLinkEditorBody({
  moduleName,
  departmentName,
  name,
  onNameChange,
  nameError,
  targetModuleId,
  onTargetModuleChange,
  targetModules,
  modulesLoading,
  modulesError,
  onRetryModules,
  multipleTargets,
  onMultipleTargetsChange,
  multipleSources,
  onMultipleSourcesChange,
  formError,
  saving,
  narrow,
  onCancel,
  onSubmit,
  titleAsPlainHeading = false,
}: CalculatedLinkEditorBodyProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const whereItShowsId = `${id}-where-it-shows`;
  const targetId = `${id}-target`;

  const selectedTargetName = targetModules.find(
    (mod) => mod.id === targetModuleId,
  )?.name;
  const targetSingular = selectedTargetName || "target module";
  const targetPlural = pluralModuleName(targetSingular);
  const sourcePlural = pluralModuleName(moduleName);
  const firstHalfLegend = `Each ${moduleName} picks`;
  const secondHalfLegend = `A ${targetSingular} can have`;

  const titleText = `New link on ${moduleName}`;
  const descriptionText = `Connects ${moduleName} to another module in ${departmentName || "this department"}.`;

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

  const formFields = (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={nameId} className="text-xs font-medium">
          Name
        </label>
        <Input
          id={nameId}
          type="text"
          required
          maxLength={150}
          value={name}
          placeholder="Receivable"
          onChange={(event) => onNameChange(event.target.value)}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={
            nameError ? `${nameErrorId} ${whereItShowsId}` : whereItShowsId
          }
        />
        <SentencePartsText
          id={whereItShowsId}
          parts={linkWhereItShowsParts(name, moduleName)}
          className="text-muted-foreground text-xs leading-relaxed"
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

      <div className="flex flex-col gap-1.5">
        <label htmlFor={targetId} className="text-xs font-medium">
          Target module
        </label>
        {modulesError ? (
          <div className="text-danger-text flex flex-wrap items-center gap-2 text-xs">
            <span>Modules could not load.</span>
            {onRetryModules ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 xl:min-h-7"
                onClick={onRetryModules}
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : modulesLoading ? (
          <p className="text-muted-foreground text-xs">Loading modules…</p>
        ) : targetModules.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No other modules in this department.
          </p>
        ) : (
          <NativeSelect
            id={targetId}
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
            value={targetModuleId}
            disabled={saving}
            onChange={(event) => onTargetModuleChange(event.target.value)}
          >
            <NativeSelectOption value="">Select a module</NativeSelectOption>
            {targetModules.map((mod) => (
              <NativeSelectOption key={mod.id} value={mod.id}>
                {mod.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-xs font-medium">{firstHalfLegend}</legend>
          <RadioGroup
            aria-label={firstHalfLegend}
            value={multipleTargets ? "many" : "one"}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onMultipleTargetsChange(value === "many")}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="one" />
              <span className="min-w-0 wrap-anywhere">
                one {targetSingular}
              </span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="many" />
              <span className="min-w-0 wrap-anywhere">
                several {targetPlural}
              </span>
            </label>
          </RadioGroup>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-xs font-medium">{secondHalfLegend}</legend>
          <RadioGroup
            aria-label={secondHalfLegend}
            value={multipleSources ? "many" : "one"}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onMultipleSourcesChange(value === "many")}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="one" />
              <span className="min-w-0 wrap-anywhere">one {moduleName}</span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="many" />
              <span className="min-w-0 wrap-anywhere">many {sourcePlural}</span>
            </label>
          </RadioGroup>
        </fieldset>
      </div>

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
              pendingLabel="Adding…"
            >
              Add link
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
            pendingLabel="Adding…"
          >
            Add link
          </Button>
        </DialogFooter>
      </DialogFrameFooter>
    </form>
  );
}

/**
 * Dialog for creating an in-department link field from OpenView (D4, AC-5).
 * Opens centered on desktop and as a bottom panel at 390px.
 */
export function CalculatedLinkEditor({
  moduleId,
  moduleName,
  departmentName,
  targetModules,
  modulesLoading = false,
  modulesError = false,
  onRetryModules,
  onSaved,
  onClose,
  returnFocus,
}: CalculatedLinkEditorProps) {
  const narrow = useNarrowScreen();
  const submitLock = useRef(false);

  const availableTargets = useMemo(
    () => targetModules.filter((mod) => mod.id !== moduleId),
    [targetModules, moduleId],
  );

  const [name, setName] = useState("");
  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [multipleTargets, setMultipleTargets] = useState(false);
  const [multipleSources, setMultipleSources] = useState(true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const effectiveTargetId =
    selectedTargetId ||
    (availableTargets.length === 1 ? availableTargets[0]!.id : "");

  const submit = async () => {
    if (submitLock.current || saving) return;
    setNameError(null);
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError("Enter a link name.");
      return;
    }
    if (!effectiveTargetId) {
      setFormError("Select a target module.");
      return;
    }

    submitLock.current = true;
    setSaving(true);
    try {
      const created = await createDepartmentLink({
        moduleId,
        name: trimmedName,
        targetModuleId: effectiveTargetId,
        multipleTargets,
        multipleSources,
      });
      onSaved(created);
      onClose();
    } catch (error) {
      const refusal = getDepartmentLinkRefusal(error);
      if (refusal?.kind === "field_name_conflict") {
        setNameError(refusal.message);
      } else if (refusal) {
        setFormError(refusal.message);
      } else {
        setFormError("Link could not be created. Try again.");
      }
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      dismissible={!saving}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        className={
          narrow
            ? cn("slim-ui", NARROW_PANEL_CLASS)
            : cn(dialogFrameContentClass, "sm:max-w-md")
        }
        finalFocus={returnFocus}
      >
        <CalculatedLinkEditorBody
          moduleName={moduleName}
          departmentName={departmentName}
          name={name}
          onNameChange={(next) => {
            setName(next);
            if (nameError) setNameError(null);
          }}
          nameError={nameError}
          targetModuleId={effectiveTargetId}
          onTargetModuleChange={(next) => {
            setSelectedTargetId(next);
            if (formError) setFormError(null);
          }}
          targetModules={availableTargets}
          modulesLoading={modulesLoading}
          modulesError={modulesError}
          onRetryModules={onRetryModules}
          multipleTargets={multipleTargets}
          onMultipleTargetsChange={setMultipleTargets}
          multipleSources={multipleSources}
          onMultipleSourcesChange={setMultipleSources}
          formError={formError}
          saving={saving}
          narrow={narrow}
          onCancel={() => {
            if (!saving) onClose();
          }}
          onSubmit={() => void submit()}
        />
      </DialogContent>
    </Dialog>
  );
}

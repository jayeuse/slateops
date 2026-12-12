"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SheetDescription } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  createDepartmentLink,
  getDepartmentLinkRefusal,
  type DepartmentLinkField,
  type DepartmentModuleSummary,
} from "../adapters/calculated-links-api";
import { connectionPlan, type ConnectionShape } from "../domain/link-simple";
import { linkSentenceParts, linkWhereItShowsParts } from "../domain/link-words";
import {
  AutomationSheet,
  AutomationSheetFrame,
  useAutomationSheetPresence,
} from "./automation-sheet";
import {
  ConnectionSimpleFields,
  type ConnectionSimpleOptions,
} from "./calculated-link-simple-body";
import { SentencePartsText } from "./guard-message-preview";
import { AdvancedSwitch } from "./guard-simple-body";
import { useBuilderAdvanced } from "./use-builder-advanced";

export type CalculatedLinkEditorProps = {
  moduleId: string;
  moduleName: string;
  departmentName?: string;
  targetModules: readonly DepartmentModuleSummary[];
  modulesLoading?: boolean;
  modulesError?: boolean;
  onRetryModules?: () => void;
  onSaved: (link: DepartmentLinkField) => void;
  onAddTotal?: (link: DepartmentLinkField) => void;
  canAddTotal?: (targetModuleId: string) => boolean;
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
  onCancel: () => void;
  onSubmit: () => void;
  titleAsPlainHeading?: boolean;
  /** Plain-builder options; with `simpleView` the plain Connection builder shows. */
  simple?: ConnectionSimpleOptions;
  simpleView?: boolean;
  simpleComplete?: boolean;
};

/** Presentational form body inside the right-side link panel. */
export function CalculatedLinkEditorBody({
  moduleName,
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
  onCancel,
  onSubmit,
  titleAsPlainHeading = false,
  simple,
  simpleView = false,
  simpleComplete = false,
}: CalculatedLinkEditorBodyProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const nameErrorId = `${id}-name-error`;
  const whereItShowsId = `${id}-where-it-shows`;
  const sentenceId = `${id}-sentence`;
  const targetId = `${id}-target`;

  const selectedTargetName = targetModules.find(
    (mod) => mod.id === targetModuleId,
  )?.name;
  const targetSingular = selectedTargetName || "target module";
  const firstHalfLegend = `Each ${moduleName} record picks`;
  const secondHalfLegend = `A ${targetSingular} record can have`;

  const titleText = `New connection on ${moduleName}`;
  const sentenceParts = linkSentenceParts({
    sourceModuleName: moduleName,
    targetModuleName: selectedTargetName,
    multipleTargets,
    multipleSources,
  });

  const descriptionNode = titleAsPlainHeading ? (
    <SentencePartsText
      id={sentenceId}
      parts={sentenceParts}
      className="text-sm leading-relaxed max-sm:text-xs"
    />
  ) : (
    <SheetDescription
      id={sentenceId}
      className="text-sm leading-relaxed max-sm:text-xs"
    >
      <SentencePartsText
        as="span"
        parts={sentenceParts}
        className="text-sm leading-relaxed max-sm:text-xs"
      />
    </SheetDescription>
  );

  const formFields = (
    <>
      {simple ? (
        <AdvancedSwitch
          checked={simple.advancedOn}
          onChange={simple.onAdvancedChange}
        />
      ) : null}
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
            value={multipleTargets ? "many" : "one"}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onMultipleTargetsChange(value === "many")}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="one" />
              <span className="min-w-0 wrap-anywhere">
                one {targetSingular} record
              </span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="many" />
              <span className="min-w-0 wrap-anywhere">
                several {targetSingular} records
              </span>
            </label>
          </RadioGroup>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-xs font-medium">{secondHalfLegend}</legend>
          <RadioGroup
            value={multipleSources ? "many" : "one"}
            disabled={saving}
            className="gap-1"
            onValueChange={(value) => onMultipleSourcesChange(value === "many")}
          >
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="one" />
              <span className="min-w-0 wrap-anywhere">
                one {moduleName} record
              </span>
            </label>
            <label className="hover:bg-tint-hover flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm xl:min-h-8">
              <RadioGroupItem value="many" />
              <span className="min-w-0 wrap-anywhere">
                many {moduleName} records
              </span>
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

  if (simple && simpleView) {
    return (
      <AutomationSheetFrame
        titleText={titleText}
        description={descriptionNode}
        closeDisabled={saving}
        saving={saving}
        primaryLabel="Add connection"
        pendingLabel="Adding…"
        primaryDisabled={!simpleComplete}
        hideFooter={!simple.picked}
        onCancel={onCancel}
        onSubmit={onSubmit}
        titleAsPlainHeading={titleAsPlainHeading}
      >
        <ConnectionSimpleFields
          simple={simple}
          moduleName={moduleName}
          name={name}
          onNameChange={onNameChange}
          nameError={nameError}
          targetModuleId={targetModuleId}
          onTargetModuleChange={onTargetModuleChange}
          targetModules={targetModules}
          modulesLoading={modulesLoading}
          modulesError={modulesError}
          onRetryModules={onRetryModules}
          multipleTargets={multipleTargets}
          multipleSources={multipleSources}
          formError={formError}
          saving={saving}
        />
      </AutomationSheetFrame>
    );
  }

  return (
    <AutomationSheetFrame
      titleText={titleText}
      description={descriptionNode}
      closeDisabled={saving}
      saving={saving}
      primaryLabel="Add connection"
      pendingLabel="Adding…"
      onCancel={onCancel}
      onSubmit={onSubmit}
      titleAsPlainHeading={titleAsPlainHeading}
    >
      {formFields}
    </AutomationSheetFrame>
  );
}

export type CalculatedLinkAddedBodyProps = {
  sourceModuleName: string;
  targetModuleName: string;
  linkName: string;
  multipleTargets: boolean;
  multipleSources: boolean;
  canAddTotal: boolean;
  onAddTotal: () => void;
  onDone: () => void;
  closing?: boolean;
  titleAsPlainHeading?: boolean;
};

/** Success step inside the link panel offering a direct jump to total on the target module. */
export function CalculatedLinkAddedBody({
  sourceModuleName,
  targetModuleName,
  linkName,
  multipleTargets,
  multipleSources,
  canAddTotal,
  onAddTotal,
  onDone,
  closing = false,
  titleAsPlainHeading = false,
}: CalculatedLinkAddedBodyProps) {
  const id = useId();
  const sentenceId = `${id}-added-sentence`;
  const sentenceParts = linkSentenceParts({
    sourceModuleName,
    targetModuleName,
    multipleTargets,
    multipleSources,
  });

  const descriptionNode = titleAsPlainHeading ? (
    <SentencePartsText
      id={sentenceId}
      parts={sentenceParts}
      className="text-sm leading-relaxed max-sm:text-xs"
    />
  ) : (
    <SheetDescription
      id={sentenceId}
      className="text-sm leading-relaxed max-sm:text-xs"
    >
      <SentencePartsText
        as="span"
        parts={sentenceParts}
        className="text-sm leading-relaxed max-sm:text-xs"
      />
    </SheetDescription>
  );

  const footer = (
    <>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 xl:min-h-9"
        disabled={closing}
        onClick={onDone}
      >
        Done
      </Button>
      {canAddTotal ? (
        <Button
          type="button"
          className="min-h-11 max-sm:flex-1 xl:min-h-9"
          disabled={closing}
          onClick={onAddTotal}
        >
          Add a total on {targetModuleName}
        </Button>
      ) : null}
    </>
  );

  return (
    <AutomationSheetFrame
      titleText="Connection added"
      description={descriptionNode}
      closeDisabled={closing}
      onCancel={onDone}
      footer={footer}
      titleAsPlainHeading={titleAsPlainHeading}
    >
      <div className="bg-muted/30 flex items-start gap-2.5 rounded-[var(--radius)] border p-3.5 text-sm">
        <CheckCircle2
          aria-hidden="true"
          className="text-success-text mt-0.5 size-4 shrink-0"
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium wrap-anywhere">{linkName}</p>
          <SentencePartsText
            parts={linkWhereItShowsParts(linkName, sourceModuleName)}
            className="text-muted-foreground text-xs leading-relaxed"
          />
        </div>
      </div>
    </AutomationSheetFrame>
  );
}

/**
 * Right-side panel for creating an in-department link field from OpenView
 * (D4, AC-5); full screen below 640px.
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
  onAddTotal,
  canAddTotal,
  onClose,
  returnFocus,
}: CalculatedLinkEditorProps) {
  const submitLock = useRef(false);
  const postCloseActionRef = useRef<(() => void) | null>(null);
  const {
    open: sheetOpen,
    closing,
    requestClose: closeSheet,
    onOpenChangeComplete,
  } = useAutomationSheetPresence(() => {
    const postAction = postCloseActionRef.current;
    postCloseActionRef.current = null;
    onClose();
    postAction?.();
  });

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
  const [createdLink, setCreatedLink] = useState<DepartmentLinkField | null>(
    null,
  );
  const [createdOwnerName, setCreatedOwnerName] = useState(moduleName);
  const [advancedPref, setAdvancedPref] = useBuilderAdvanced();
  const [picked, setPicked] = useState(false);

  const effectiveTargetId =
    selectedTargetId ||
    (availableTargets.length === 1 ? availableTargets[0]!.id : "");

  const targetName = availableTargets.find(
    (mod) => mod.id === effectiveTargetId,
  )?.name;
  // The plain view stores the link on the module that holds the "many".
  const plan = advancedPref
    ? { ownerIsOpened: true, multipleTargets, multipleSources }
    : connectionPlan(multipleTargets, multipleSources);
  const ownerModuleId = plan.ownerIsOpened ? moduleId : effectiveTargetId;
  const ownerName = plan.ownerIsOpened ? moduleName : (targetName ?? "");
  const linkTargetId = plan.ownerIsOpened ? effectiveTargetId : moduleId;
  const linkTargetName = plan.ownerIsOpened ? targetName : moduleName;
  const autoName = linkTargetName ?? "";
  const simpleComplete = !advancedPref && picked && effectiveTargetId !== "";

  const pickShape = (shape: ConnectionShape) => {
    setPicked(true);
    if (shape === "one-to-one") {
      setMultipleTargets(false);
      setMultipleSources(false);
    } else if (shape === "many-to-many") {
      setMultipleTargets(true);
      setMultipleSources(true);
    } else {
      // Keep the side already chosen; the first pick has the opened module
      // as the "many" (each of its records points at one record).
      setMultipleTargets(multipleTargets && !multipleSources);
      setMultipleSources(!(multipleTargets && !multipleSources));
    }
    if (formError) setFormError(null);
  };

  const submit = async () => {
    if (submitLock.current || saving || closing || createdLink) return;
    setNameError(null);
    setFormError(null);

    const trimmedName = name.trim() || (advancedPref ? "" : autoName);
    if (!trimmedName) {
      setNameError("Enter a connection name.");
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
        moduleId: ownerModuleId,
        name: trimmedName,
        targetModuleId: linkTargetId,
        multipleTargets: plan.multipleTargets,
        multipleSources: plan.multipleSources,
      });
      onSaved(created);
      setCreatedOwnerName(ownerName);
      setCreatedLink(created);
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

  const createdTargetName = createdLink?.targetModuleId
    ? createdLink.targetModuleId === moduleId
      ? moduleName
      : (availableTargets.find((mod) => mod.id === createdLink.targetModuleId)
          ?.name ?? "target module")
    : "target module";
  // The "Add a total" jump reads the opened module's fields, so it is offered
  // only when the link sits on the opened module.
  const allowAddTotal = Boolean(
    createdLink?.moduleId === moduleId &&
    createdLink?.targetModuleId &&
    onAddTotal &&
    (canAddTotal ? canAddTotal(createdLink.targetModuleId) : true),
  );

  return (
    <AutomationSheet
      open={sheetOpen}
      dismissible={!saving && !closing}
      onOpenChange={(open) => {
        if (!open && !saving) closeSheet();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
      finalFocus={returnFocus}
    >
      {createdLink ? (
        <CalculatedLinkAddedBody
          sourceModuleName={createdOwnerName}
          targetModuleName={createdTargetName}
          linkName={createdLink.name}
          multipleTargets={createdLink.multipleTargets}
          multipleSources={createdLink.multipleSources}
          canAddTotal={allowAddTotal}
          closing={closing}
          onDone={() => {
            if (!closing) closeSheet();
          }}
          onAddTotal={() => {
            if (!onAddTotal || closing) return;
            postCloseActionRef.current = () => onAddTotal(createdLink);
            closeSheet();
          }}
        />
      ) : (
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
          onCancel={() => {
            if (!saving) closeSheet();
          }}
          onSubmit={() => void submit()}
          simpleView={!advancedPref}
          simpleComplete={simpleComplete}
          simple={{
            advancedOn: advancedPref,
            onAdvancedChange: setAdvancedPref,
            picked,
            onPick: pickShape,
            onSwap: () => {
              setMultipleTargets(!multipleTargets);
              setMultipleSources(!multipleSources);
            },
            autoName,
            ownerName,
          }}
        />
      )}
    </AutomationSheet>
  );
}

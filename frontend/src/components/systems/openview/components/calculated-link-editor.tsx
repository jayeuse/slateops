"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SheetDescription } from "@/components/ui/sheet";
import { useErrorText } from "@/lib/use-error-text";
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
import { ConnectionSimpleFields } from "./calculated-link-simple-body";
import { SentencePartsText } from "./guard-message-preview";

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
  multipleSources: boolean;
  /** False until a picture is chosen; Save waits for it. */
  picked: boolean;
  onPick: (shape: ConnectionShape) => void;
  /** Flip which side of a one-to-many is the "one". */
  onSwap: () => void;
  /** The name used when the person types none. */
  autoName: string;
  /** Name of the module that will hold the link. */
  ownerName: string;
  formError: string | null;
  formErrorReference?: string | null;
  saving: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  titleAsPlainHeading?: boolean;
};

/** Presentational form body inside the right-side connection panel. */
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
  multipleSources,
  picked,
  onPick,
  onSwap,
  autoName,
  ownerName,
  formError,
  formErrorReference,
  saving,
  onCancel,
  onSubmit,
  titleAsPlainHeading = false,
}: CalculatedLinkEditorBodyProps) {
  const id = useId();
  const sentenceId = `${id}-sentence`;
  const selectedTargetName = targetModules.find(
    (mod) => mod.id === targetModuleId,
  )?.name;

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

  return (
    <AutomationSheetFrame
      titleText={titleText}
      description={descriptionNode}
      closeDisabled={saving}
      saving={saving}
      primaryLabel="Add connection"
      pendingLabel="Adding…"
      primaryDisabled={!(picked && targetModuleId !== "")}
      hideFooter={!picked}
      onCancel={onCancel}
      onSubmit={onSubmit}
      titleAsPlainHeading={titleAsPlainHeading}
    >
      <ConnectionSimpleFields
        moduleName={moduleName}
        ownerName={ownerName}
        autoName={autoName}
        picked={picked}
        onPick={onPick}
        onSwap={onSwap}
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
        formErrorReference={formErrorReference}
        saving={saving}
      />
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
      <div className="bg-popover rounded-container flex items-start gap-3 border p-4 text-sm shadow-xs">
        <CheckCircle2
          aria-hidden="true"
          className="text-success-text mt-0 size-4 shrink-0"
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
  const [formError, setFormError] = useErrorText();
  const [saving, setSaving] = useState(false);
  const [createdLink, setCreatedLink] = useState<DepartmentLinkField | null>(
    null,
  );
  const [createdOwnerName, setCreatedOwnerName] = useState(moduleName);
  const [picked, setPicked] = useState(false);

  const effectiveTargetId =
    selectedTargetId ||
    (availableTargets.length === 1 ? availableTargets[0]!.id : "");

  const targetName = availableTargets.find(
    (mod) => mod.id === effectiveTargetId,
  )?.name;
  // The link is stored on the module that holds the "many".
  const plan = connectionPlan(multipleTargets, multipleSources);
  const ownerModuleId = plan.ownerIsOpened ? moduleId : effectiveTargetId;
  const ownerName = plan.ownerIsOpened ? moduleName : (targetName ?? "");
  const linkTargetId = plan.ownerIsOpened ? effectiveTargetId : moduleId;
  const linkTargetName = plan.ownerIsOpened ? targetName : moduleName;
  const autoName = linkTargetName ?? "";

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

    const trimmedName = name.trim() || autoName;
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
        setFormError("Link could not be created. Try again.", error);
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
      wide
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
          multipleSources={multipleSources}
          formError={formError?.message ?? null}
          formErrorReference={formError?.reference}
          saving={saving}
          onCancel={() => {
            if (!saving) closeSheet();
          }}
          onSubmit={() => void submit()}
          picked={picked}
          onPick={pickShape}
          onSwap={() => {
            setMultipleTargets(!multipleTargets);
            setMultipleSources(!multipleSources);
          }}
          autoName={autoName}
          ownerName={ownerName}
        />
      )}
    </AutomationSheet>
  );
}

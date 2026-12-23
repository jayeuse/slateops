"use client";

import { useId } from "react";
import { AlertCircle, ArrowLeftRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { DepartmentModuleSummary } from "../adapters/calculated-links-api";
import {
  connectionCaption,
  connectionShape,
  type ConnectionShape,
} from "../domain/link-simple";
import { linkWhereItShowsParts } from "../domain/link-words";
import { BuilderBlock } from "./builder-blocks";
import { SentencePartsText } from "./guard-message-preview";
import { SelectShellSkeleton } from "./openview-sheet-skeletons";

const SHAPES: readonly { shape: ConnectionShape; title: string }[] = [
  { shape: "one-to-one", title: "One to one" },
  { shape: "one-to-many", title: "One to many" },
  { shape: "many-to-many", title: "Many to many" },
];

function Picture({
  shape,
  openedName,
  targetName,
  openedHoldsOne,
}: {
  shape: ConnectionShape;
  openedName: string;
  targetName: string;
  openedHoldsOne: boolean;
}) {
  const caption = connectionCaption(
    shape,
    openedName,
    targetName,
    openedHoldsOne,
  );
  const side = (name: string, count: "one" | "many") => (
    <span className="flex min-w-0 flex-1 flex-col items-center gap-1">
      <span className="text-muted-foreground text-xs">{count}</span>
      <span className="bg-accent text-accent-foreground max-w-full rounded-md px-2 py-1 text-center text-xs font-medium wrap-anywhere">
        {name}
      </span>
    </span>
  );
  return (
    <span className="flex w-full items-end gap-1" aria-hidden="true">
      {side(caption.left, caption.leftCount)}
      <span className="bg-border mb-3 h-px w-6 shrink-0" />
      {side(caption.right, caption.rightCount)}
    </span>
  );
}

/**
 * The plain Connection builder: pick the other module, then one of three
 * pictures drawn with the real module names. Same link and payload as the full
 * form; the link is stored on the module that holds the "many".
 */
export function ConnectionSimpleFields({
  moduleName,
  ownerName,
  autoName,
  picked,
  onPick,
  onSwap,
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
  formError,
  formErrorReference,
  saving,
}: {
  moduleName: string;
  ownerName: string;
  autoName: string;
  picked: boolean;
  onPick: (shape: ConnectionShape) => void;
  onSwap: () => void;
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
  formError: string | null;
  formErrorReference?: string | null;
  saving: boolean;
}) {
  const id = useId();
  const target = targetModules.find((mod) => mod.id === targetModuleId);
  const shape = picked
    ? connectionShape(multipleTargets, multipleSources)
    : null;
  const openedHoldsOne = multipleTargets && !multipleSources;

  return (
    <>
      <BuilderBlock
        kind="when"
        label="Connect to"
        state={target ? "done" : "active"}
      >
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
          <SelectShellSkeleton selectClassName="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />
        ) : targetModules.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No other modules in this department.
          </p>
        ) : (
          <NativeSelect
            aria-label="Connect to"
            className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9"
            value={targetModuleId}
            disabled={saving}
            onChange={(event) => onTargetModuleChange(event.target.value)}
          >
            <NativeSelectOption value="">Choose a module</NativeSelectOption>
            {targetModules.map((mod) => (
              <NativeSelectOption key={mod.id} value={mod.id}>
                {mod.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </BuilderBlock>

      <BuilderBlock
        kind="then"
        label="How they relate"
        state={target ? (picked ? "done" : "active") : "dimmed"}
      >
        <div
          role="radiogroup"
          aria-label="How they relate"
          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {SHAPES.map((item) => {
            const checked = shape === item.shape;
            return (
              <button
                key={item.shape}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={!target || saving}
                className={cn(
                  "bg-popover hover:bg-tint-hover focus-visible:outline-ring rounded-container flex min-h-11 flex-col items-start gap-2 border p-3 text-left shadow-xs focus-visible:outline-2 disabled:opacity-60",
                  checked && "bg-action-tint border-action-text",
                )}
                onClick={() => onPick(item.shape)}
              >
                <span className="text-sm font-semibold">{item.title}</span>
                <Picture
                  shape={item.shape}
                  openedName={moduleName}
                  targetName={target?.name ?? "…"}
                  openedHoldsOne={openedHoldsOne}
                />
              </button>
            );
          })}
        </div>
        {shape === "one-to-many" ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 self-start text-xs xl:min-h-8"
            disabled={saving}
            onClick={onSwap}
          >
            <ArrowLeftRight aria-hidden="true" className="size-3.5" />
            Switch which side has one
          </Button>
        ) : null}
      </BuilderBlock>

      {picked && target ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-name`} className="text-xs font-medium">
            Name
          </label>
          <Input
            id={`${id}-name`}
            type="text"
            maxLength={150}
            value={name}
            disabled={saving}
            placeholder={autoName}
            onChange={(event) => onNameChange(event.target.value)}
            aria-invalid={nameError ? true : undefined}
          />
          <SentencePartsText
            parts={linkWhereItShowsParts(name.trim() || autoName, ownerName)}
            className="text-muted-foreground text-xs leading-relaxed"
          />
          {nameError ? (
            <p
              role="alert"
              className="text-danger-text flex items-start gap-2 text-xs"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0 size-3.5 shrink-0"
              />
              <span>{nameError}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {formError ? (
        <p
          role="alert"
          className="text-danger-text flex items-start gap-2 text-xs"
        >
          <AlertCircle aria-hidden="true" className="mt-0 size-3.5 shrink-0" />
          <span>
            {formError}
            <ErrorReference id={formErrorReference} />
          </span>
        </p>
      ) : null}
    </>
  );
}

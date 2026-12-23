"use client";

import { useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DiscardChangesDialog } from "@/components/ui/confirm-dialog";
import {
  AutomationSheet,
  useAutomationSheetPresence,
} from "./automation-sheet";

/**
 * Coordinates the slide-in/out lifecycle and "Discard changes?" prompt for
 * automation editors that guard unsaved drafts.
 */
export function useAutomationEditorSheet({
  isDirty,
  saving,
  onClose,
}: {
  isDirty: boolean;
  saving: boolean;
  onClose: () => void;
}) {
  const {
    open,
    closing,
    requestClose: closeSheet,
    onOpenChangeComplete,
  } = useAutomationSheetPresence(onClose);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const requestClose = () => {
    if (saving || confirmDiscardOpen || closing) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeSheet();
  };

  return {
    open,
    closing,
    dismissible: !saving && !confirmDiscardOpen && !closing,
    confirmDiscardOpen,
    requestClose,
    closeSheet,
    keepEditing: () => setConfirmDiscardOpen(false),
    discardChanges: () => {
      setConfirmDiscardOpen(false);
      closeSheet();
    },
    onOpenChangeComplete,
  };
}

export type AutomationEditorSheetState = ReturnType<
  typeof useAutomationEditorSheet
>;

/** Shared sheet and discard-confirmation shell for check, workflow, and calculation editors. */
export function AutomationEditorShell({
  sheet,
  discardDescription,
  initialFocus,
  finalFocus,
  children,
}: {
  sheet: AutomationEditorSheetState;
  discardDescription: string;
  initialFocus?: ComponentProps<typeof AutomationSheet>["initialFocus"];
  finalFocus?: ComponentProps<typeof AutomationSheet>["finalFocus"];
  children: ReactNode;
}) {
  return (
    <>
      <AutomationSheet
        open={sheet.open}
        wide
        dismissible={sheet.dismissible}
        onOpenChange={(open) => {
          if (!open) sheet.requestClose();
        }}
        onOpenChangeComplete={sheet.onOpenChangeComplete}
        initialFocus={initialFocus}
        finalFocus={finalFocus}
      >
        {children}
      </AutomationSheet>

      <DiscardChangesDialog
        open={sheet.confirmDiscardOpen}
        title="Discard changes?"
        description={discardDescription}
        onKeep={sheet.keepEditing}
        onDiscard={sheet.discardChanges}
      />
    </>
  );
}

/** Shown after a 412 save conflict so the editor can reload the newer version. */
export function StaleConflictNotice({
  message,
  reloadLabel,
  reloading,
  onReload,
}: {
  message: string;
  reloadLabel: string;
  reloading: boolean;
  onReload: () => void;
}) {
  return (
    <div
      role="alert"
      className="bg-warn-tint text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] p-3 text-xs"
    >
      <span>{message}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11 xl:min-h-8"
        pending={reloading}
        pendingLabel="Reloading…"
        onClick={onReload}
      >
        {reloadLabel}
      </Button>
    </div>
  );
}

"use client";

import { DiscardChangesDialog } from "@/components/ui/confirm-dialog";

/**
 * The shell's question before a sign-out or an organization switch clears an
 * Access save that may have completed. The navigation guard owns its state
 * and loads this file only when the question first shows.
 */
export function WorkspaceUncertainSaveDialog({
  open,
  discardFailed,
  onKeepEditing,
  onDiscard,
}: {
  open: boolean;
  discardFailed: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  return (
    <DiscardChangesDialog
      open={open}
      title="Discard unsaved changes?"
      description="A change in Access may not have been saved. Leaving this page discards it."
      error={
        discardFailed
          ? "Your draft could not be cleared from this browser. Keep editing, or try again."
          : undefined
      }
      onKeep={onKeepEditing}
      onDiscard={onDiscard}
    />
  );
}

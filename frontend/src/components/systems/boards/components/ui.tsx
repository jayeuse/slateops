"use client";

import { type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

export function BoardEmpty({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Empty className="border-card-edge bg-card text-card-foreground shadow-card rounded-container min-h-64 border border-dashed">
      <EmptyHeader>
        {icon && <EmptyMedia variant="icon">{icon}</EmptyMedia>}
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children}
    </Empty>
  );
}

export function ConfirmAction({
  open,
  title,
  description,
  action,
  onConfirm,
  onCancel,
  disabled = false,
  disabledReason,
  pending = false,
  pendingLabel,
  finalFocus,
  tone = "destructive",
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  action: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Locks the dialog: Cancel, Escape, and the action. */
  disabled?: boolean;
  /**
   * Why the action waits while `disabled` and not `pending` (TASK-0061 rule
   * 6), for example "Wait for the save to finish."
   */
  disabledReason?: string;
  /** The action runs: its button says so ("Archiving…") and keeps its width. */
  pending?: boolean;
  pendingLabel?: string;
  /** Where focus goes on close, when the trigger is gone after the action. */
  finalFocus?: () => HTMLElement | null;
  /** Danger marks only destruction (One Meaning Rule); a reversible step is neutral. */
  tone?: "destructive" | "neutral";
}) {
  return (
    <AlertDialog
      open={open}
      dismissible={!disabled}
      onOpenChange={(next) => {
        if (!next && !disabled) onCancel();
      }}
    >
      <AlertDialogContent
        className="slim-ui"
        finalFocus={finalFocus ? () => finalFocus() ?? true : undefined}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 xl:min-h-8"
            disabled={disabled}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <DisabledReason
            stable
            reason={
              disabled && !pending
                ? (disabledReason ?? "Wait for the change to finish.")
                : null
            }
          >
            <Button
              type="button"
              variant={tone === "destructive" ? "destructive" : "default"}
              className="min-h-11 xl:min-h-8"
              onClick={onConfirm}
              disabled={disabled && !pending}
              pending={pending}
              pendingLabel={pendingLabel}
            >
              {action}
            </Button>
          </DisabledReason>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

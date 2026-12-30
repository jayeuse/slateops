"use client";

import { Children, useRef, type ComponentProps, type ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";

type ContentProps = ComponentProps<typeof AlertDialogContent>;

type ConfirmDialogProps = {
  open: boolean;
  /** A verb and its noun: "Delete group?". */
  title: ReactNode;
  /** Names the item and says what changes. */
  description: ReactNode;
  /** Says what happens: "Delete group", never "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** A second answer, between Cancel and the main one. */
  otherAnswer?: { label: string; onSelect: () => void };
  /** Danger marks only destruction (One Meaning Rule). */
  tone: "destructive" | "neutral";
  onConfirm: () => void;
  /** Cancel, the X and Escape. */
  onCancel: () => void;
  /** This action runs: its button says so and keeps its width. */
  pending?: boolean;
  pendingLabel?: string;
  /**
   * Cancel, the X and Escape wait. By default they wait while this action
   * runs; pass it when another change also holds the dialog.
   */
  locked?: boolean;
  /**
   * Why the action cannot run now, in one short sentence. Any text turns the
   * action off, so pass null while it can run.
   */
  disabledReason?: string | null;
  /** Why the action failed. The dialog stays open. */
  error?: string;
  /** The failed request behind `error` (D1.4). */
  errorReference?: string;
  /** The default is Cancel, or the first control in `children`. */
  initialFocus?: ContentProps["initialFocus"];
  /** The default, and a missing element, is the control that opened it. */
  finalFocus?: () => HTMLElement | boolean | null | undefined;
  /** Mount the portal inside a modal top-layer host such as the session curtain. */
  container?: ContentProps["container"];
  onOpenChangeComplete?: (open: boolean) => void;
  /** What the answer needs, for example a checkbox. */
  children?: ReactNode;
};

/**
 * Asks before an action. The Confirmation Rules (DESIGN.md) live here: text
 * left, buttons right, the safe one first and focused, and an X that waits
 * with Cancel.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  otherAnswer,
  tone,
  onConfirm,
  onCancel,
  pending = false,
  pendingLabel,
  locked = pending,
  disabledReason,
  error,
  errorReference,
  initialFocus,
  finalFocus,
  container,
  onOpenChangeComplete,
  children,
}: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  const reason = pending
    ? null
    : disabledReason || (locked ? "Wait for the change to finish." : null);
  return (
    <AlertDialog
      open={open}
      dismissible={!locked}
      onOpenChange={(next) => {
        if (!next && !locked) onCancel();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <AlertDialogContent
        className="slim-ui"
        container={container}
        initialFocus={
          initialFocus ??
          (Children.toArray(children).length > 0 ? undefined : cancel)
        }
        finalFocus={finalFocus ? () => finalFocus() ?? true : undefined}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <Alert
            variant="destructive"
            reference={errorReference}
            className="mt-4"
          >
            {error}
          </Alert>
        ) : null}
        {children}
        <AlertDialogFooter>
          <Button
            ref={cancel}
            type="button"
            variant="ghost"
            disabled={locked}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          {otherAnswer ? (
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={otherAnswer.onSelect}
            >
              {otherAnswer.label}
            </Button>
          ) : null}
          <DisabledReason stable reason={reason}>
            <Button
              type="button"
              variant={tone === "destructive" ? "destructive" : "default"}
              disabled={reason !== null}
              pending={pending}
              pendingLabel={pendingLabel}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </DisabledReason>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Asks before unsaved changes are thrown away. A discard that fails keeps
 * the dialog open with its `error`.
 */
export function DiscardChangesDialog({
  onKeep,
  onDiscard,
  ...props
}: Pick<
  ConfirmDialogProps,
  | "open"
  | "title"
  | "description"
  | "error"
  | "finalFocus"
  | "locked"
  | "disabledReason"
> & {
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <ConfirmDialog
      {...props}
      tone="destructive"
      cancelLabel="Keep editing"
      confirmLabel="Discard changes"
      onCancel={onKeep}
      onConfirm={onDiscard}
    />
  );
}

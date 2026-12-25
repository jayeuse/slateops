"use client";

import { useId } from "react";

import { ErrorReference } from "@/components/ui/error-reference";
import { AlertDialogFooter } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { WorkspaceRegion } from "@/lib/date-time";
import type { LifecyclePurgePreview } from "@/lib/lifecycle";
import { LifecyclePurgeReview } from "../../shared/lifecycle-purge-review";
import type { BoardEventLifecycleAction } from "./server-backed-board-event-lifecycle";

/** Archive asks once with its consequence; Restore confirms the series. */
export function BoardEventLifecycleDialog({
  open,
  target,
  error,
  reference,
  pending,
  canConfirm,
  restoreStage = null,
  onRestoreStage,
  finalFocus,
  onOpenChangeComplete,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  target: BoardEventLifecycleAction | null;
  error: string | null;
  /** The failed request's ID, shown under the error (D1.4). */
  reference?: string;
  pending: boolean;
  canConfirm: boolean;
  /** The archived card's stage was archived: choose a stage to restore into. */
  restoreStage?: {
    options: { id: string; name: string }[];
    value: string;
  } | null;
  onRestoreStage?: (value: string) => void;
  finalFocus?: () => HTMLElement | boolean | null | undefined;
  onOpenChangeComplete?: (open: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const stagePrompt = target?.kind === "restore" ? restoreStage : null;
  return (
    <ConfirmDialog
      open={open}
      title={target?.kind === "archive" ? "Archive event?" : "Restore event?"}
      description={
        target?.kind === "archive"
          ? `“${target.title}” leaves the calendar. A board manager can restore it.`
          : `“${target?.title ?? "This event"}” returns to the calendar.`
      }
      confirmLabel={
        target?.kind === "archive" ? "Archive event" : "Restore event"
      }
      tone={target?.kind === "archive" ? "destructive" : "neutral"}
      pending={pending}
      pendingLabel={target?.kind === "archive" ? "Archiving…" : "Restoring…"}
      disabledReason={
        pending || !canConfirm
          ? pending
            ? null
            : target?.kind === "archive"
              ? "This event changed, or you can no longer archive it."
              : "This event changed, or you can no longer restore it."
          : stagePrompt && !stagePrompt.value
            ? "Choose a stage."
            : null
      }
      error={error ?? undefined}
      errorReference={reference}
      finalFocus={finalFocus}
      onOpenChangeComplete={onOpenChangeComplete}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      {stagePrompt ? (
        <label className="mt-4 block space-y-2 text-sm">
          Stage
          <NativeSelect
            className="w-full"
            value={stagePrompt.value}
            disabled={pending}
            onChange={(event) => onRestoreStage?.(event.target.value)}
          >
            {stagePrompt.options.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
          </NativeSelect>
        </label>
      ) : null}
    </ConfirmDialog>
  );
}

/** Delete forever (admins, archived events): the existing guarded review. */
export function BoardEventPurgeDialog({
  open,
  pending,
  enabled,
  preview,
  error,
  reference,
  name,
  password,
  region,
  onName,
  onPassword,
  onConfirm,
  onReviewAgain,
  onClose,
}: {
  open: boolean;
  pending: boolean;
  enabled: boolean;
  preview: LifecyclePurgePreview | null;
  error: string;
  reference?: string;
  name: string;
  password: string;
  region: WorkspaceRegion | undefined;
  onName: (value: string) => void;
  onPassword: (value: string) => void;
  onConfirm: () => void;
  onReviewAgain: () => void;
  onClose: () => void;
}) {
  const formId = useId();
  return (
    <Dialog
      open={open}
      dismissible={!pending}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent className="slim-ui">
        <DialogHeader>
          <DialogTitle className="pr-10">Delete event forever?</DialogTitle>
          <DialogDescription>
            This removes the archived event forever.
          </DialogDescription>
        </DialogHeader>
        {pending && !preview ? <p role="status">Preparing review…</p> : null}
        {error ? (
          <div>
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
            <ErrorReference id={reference} />
          </div>
        ) : null}
        {preview ? (
          <div className="mt-4 space-y-4">
            <LifecyclePurgeReview preview={preview} region={region} />
            {preview.impact.blockers.length === 0 ? (
              <form
                id={formId}
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  onConfirm();
                }}
              >
                <p className="text-sm break-words">
                  Event name: <code>{preview.confirmation_name}</code>
                </p>
                <label className="block space-y-2 text-sm">
                  Type the event name
                  <Input
                    autoComplete="off"
                    value={name}
                    disabled={pending}
                    onChange={(event) => onName(event.target.value)}
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  Administrator password
                  <Input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    disabled={pending}
                    onChange={(event) => onPassword(event.target.value)}
                  />
                </label>
              </form>
            ) : null}
          </div>
        ) : null}
        <AlertDialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          {!preview && !pending ? (
            <Button variant="outline" onClick={onReviewAgain}>
              Review again
            </Button>
          ) : null}
          {preview && preview.impact.blockers.length === 0 ? (
            <DisabledReason
              stable
              reason={
                pending
                  ? null
                  : !enabled
                    ? "Deleting forever is turned off for this workspace."
                    : name !== preview.confirmation_name
                      ? "Type the event name to confirm."
                      : !password
                        ? "Enter your administrator password."
                        : null
              }
            >
              <Button
                type="submit"
                form={formId}
                variant="destructive"
                pending={pending}
                pendingLabel="Deleting…"
              >
                Delete event forever
              </Button>
            </DisabledReason>
          ) : null}
        </AlertDialogFooter>
        <DialogCloseButton label="Close dialog" disabled={pending} />
      </DialogContent>
    </Dialog>
  );
}

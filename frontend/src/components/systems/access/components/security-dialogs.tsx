"use client";

import type { ReactNode, RefObject } from "react";
import { useMfaFlow } from "@/components/mfa-flow";
import { MfaPresentation } from "@/components/mfa-presentation";
import { useQuery } from "@tanstack/react-query";
import { workspaceCalendarQueryOptions } from "../../manage/adapters/workspace-api";
import { useDisplayRegion } from "@/components/use-display-region";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export type ConfirmState = {
  origin?: "admin-sessions";
  /** End all remote sessions states its count, read when it opens. */
  kind?: "end-all";
  title: string;
  description: string;
  confirmLabel: string;
  /** The confirm button's label while the action runs ("Ending…"). */
  pendingLabel?: string;
  requiresDraftAck?: boolean;
  body?: ReactNode;
  action: () => Promise<boolean>;
};

type AccessConfirmationDialogProps = {
  confirm: ConfirmState | null;
  pending: boolean;
  /** Why the confirm cannot run now (rule 6, TASK-0061), or null. */
  blockedReason: string | null;
  error: string;
  /** The failed request behind `error` (D1.4). */
  errorReference?: string;
  draftAcknowledged: boolean;
  confirmOpener: RefObject<HTMLElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onDraftAcknowledgedChange: (checked: boolean) => void;
};

export function AccessConfirmationDialog({
  confirm,
  pending,
  blockedReason,
  error,
  errorReference,
  draftAcknowledged,
  confirmOpener,
  headingRef,
  onClose,
  onDraftAcknowledgedChange,
}: AccessConfirmationDialogProps) {
  const reason =
    blockedReason ??
    (confirm?.requiresDraftAck && !draftAcknowledged
      ? 'Select "Discard affected unsaved drafts" first.'
      : null);
  return (
    <ConfirmDialog
      open={confirm !== null}
      title={confirm?.title ?? "Confirm action"}
      description={confirm?.description}
      confirmLabel={confirm?.confirmLabel ?? "Confirm action"}
      tone="destructive"
      pending={pending}
      pendingLabel={confirm?.pendingLabel ?? "Saving…"}
      disabledReason={reason}
      error={error}
      errorReference={errorReference}
      finalFocus={() =>
        confirmOpener.current?.isConnected
          ? confirmOpener.current
          : headingRef.current
      }
      onCancel={onClose}
      onConfirm={async () => {
        if (!confirm || pending || blockedReason) return;
        if (await confirm.action()) onClose();
      }}
    >
      {confirm?.body}
      {confirm?.requiresDraftAck ? (
        <Field className="mt-4 flex-row items-center gap-3">
          <Checkbox
            id="discard-affected-drafts"
            disabled={pending}
            checked={draftAcknowledged}
            onCheckedChange={(checked) =>
              onDraftAcknowledgedChange(checked === true)
            }
          />
          <FieldLabel htmlFor="discard-affected-drafts" className="font-normal">
            Discard affected unsaved drafts
          </FieldLabel>
        </Field>
      ) : null}
    </ConfirmDialog>
  );
}

type AccessMfaDialogProps = {
  opener: RefObject<HTMLButtonElement | null>;
};

export function AccessMfaDialog({ opener }: AccessMfaDialogProps) {
  const flow = useMfaFlow();
  const region = useQuery({
    ...workspaceCalendarQueryOptions(),
    enabled: flow.open && flow.mode === "workspace",
  });
  const displayRegion = useDisplayRegion(region.data);
  // Visibility changes belong to the AppPage identity gate, not cancellation.
  // Only actual dialog dismissal or leaving Access removes owned setup.
  return (
    <Dialog
      open={flow.open && flow.mode === "workspace"}
      onOpenChange={(open) => {
        if (!open) flow.cancel();
      }}
    >
      <DialogContent
        className="max-w-lg"
        finalFocus={() =>
          opener.current?.isConnected ? opener.current : false
        }
      >
        <DialogHeader>
          <DialogTitle>Two-step verification</DialogTitle>
          <DialogDescription>
            Set up an authenticator app for this account. Ask your administrator
            if you need to recover your account.
          </DialogDescription>
        </DialogHeader>
        <MfaPresentation flow={flow} region={displayRegion} />
      </DialogContent>
    </Dialog>
  );
}

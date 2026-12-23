"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export type ConfirmActionRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  /** Focus returns here when the dialog closes. */
  opener?: HTMLElement | null;
};

/** Asks before an OpenComms action that is hard to notice or reverse. */
export function ConfirmActionDialog({
  request,
  onClose,
}: {
  request: ConfirmActionRequest | null;
  onClose: () => void;
}) {
  if (!request) return null;
  return (
    <ConfirmDialog
      open
      title={request.title}
      description={request.description}
      confirmLabel={request.confirmLabel}
      tone={request.destructive ? "destructive" : "neutral"}
      finalFocus={() =>
        request.opener?.isConnected ? request.opener : undefined
      }
      onCancel={onClose}
      onConfirm={() => {
        onClose();
        request.onConfirm();
      }}
    />
  );
}

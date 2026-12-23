"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/** Delete row's confirmation (F4; no Undo in v1). Loads on first use. */
export default function SheetDeleteRowDialog({
  index,
  onCancel,
  onConfirm,
}: {
  index: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open
      title="Delete row?"
      description={
        <>
          Row {index + 1} leaves this sheet for everyone who can see it. You
          cannot undo this.
        </>
      }
      confirmLabel="Delete row"
      tone="destructive"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

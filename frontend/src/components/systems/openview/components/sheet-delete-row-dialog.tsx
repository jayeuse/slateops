"use client";

import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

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
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete row?</AlertDialogTitle>
          <AlertDialogDescription>
            Row {index + 1} leaves this sheet for everyone who can see it. You
            cannot undo this.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            render={<Button variant="ghost" className="min-h-11" />}
          >
            Cancel
          </AlertDialogCancel>
          <Button
            variant="destructive"
            className="min-h-11"
            onClick={onConfirm}
          >
            Delete row
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

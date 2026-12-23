"use client";

import { useRef, useState, type RefObject } from "react";
import { AlertCircle } from "lucide-react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { useErrorText } from "@/lib/use-error-text";
import {
  deleteCalculatedField,
  getCalculatedFieldConflict,
  type CalculatedFieldDependent,
} from "../adapters/calculated-fields-api";
import {
  deleteDepartmentLink,
  getDepartmentLinkRefusal,
} from "../adapters/calculated-links-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { AUTOMATION_DELETE_DIALOG_CLASS } from "./automation-sheet";

export type CalculatedFieldDeleteTarget = Pick<
  OpenViewDataSourceField,
  "id" | "name"
>;

export type CalculatedFieldDeleteDialogProps = {
  kind?: "calculated" | "link";
  field: CalculatedFieldDeleteTarget | null;
  moduleName: string;
  onClose: () => void;
  onDeleted: (
    field: CalculatedFieldDeleteTarget,
    statusMessage: string,
  ) => void;
  onEditDependent: (dependent: CalculatedFieldDependent) => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
};

export function CalculatedFieldDeleteStatus({
  message,
}: {
  message: string | null;
}) {
  if (!message) return null;
  return (
    <p role="status" className="sr-only">
      {message}
    </p>
  );
}

export type CalculatedFieldDeleteContentProps = {
  kind?: "calculated" | "link";
  fieldName: string;
  moduleName: string;
  dependents: readonly CalculatedFieldDependent[] | null;
  error: string | null;
  errorReference?: string | null;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onEditDependent: (dependent: CalculatedFieldDependent) => void;
  titleAsPlainHeading?: boolean;
};

/** Presentational body of the calculated-field or link delete confirmation dialog. */
export function CalculatedFieldDeleteContent({
  kind = "calculated",
  fieldName,
  moduleName,
  dependents,
  error,
  errorReference,
  deleting,
  onCancel,
  onConfirm,
  onEditDependent,
  titleAsPlainHeading = false,
}: CalculatedFieldDeleteContentProps) {
  const descriptionText =
    kind === "link"
      ? `${fieldName} leaves ${moduleName} and stops linking its records for everyone.`
      : `${fieldName} leaves every view and record on ${moduleName} for everyone.`;
  // The title asks what the button does; the description names the item.
  const buttonLabel =
    kind === "link" ? "Delete connection" : "Delete calculation";

  const titleNode = titleAsPlainHeading ? (
    <h2 className="text-base font-semibold">{buttonLabel}?</h2>
  ) : (
    <AlertDialogTitle>{buttonLabel}?</AlertDialogTitle>
  );
  const descriptionNode = titleAsPlainHeading ? (
    <p className="text-muted-foreground text-sm">{descriptionText}</p>
  ) : (
    <AlertDialogDescription>{descriptionText}</AlertDialogDescription>
  );

  return (
    <>
      <AlertDialogHeader>
        {titleNode}
        {descriptionNode}
      </AlertDialogHeader>

      {dependents !== null ? (
        <div className="mt-4 flex flex-col gap-2">
          <p className="text-sm font-medium">{fieldName} is used by:</p>
          <ul className="flex flex-col gap-2">
            {dependents.map((dependent) => (
              <li key={dependent.id}>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full justify-start xl:min-h-9"
                  onClick={() => onEditDependent(dependent)}
                >
                  Edit {dependent.name}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="text-danger-text mt-3 flex items-start gap-2 text-xs"
        >
          <AlertCircle aria-hidden="true" className="mt-0 size-3.5 shrink-0" />
          <span>
            {error}
            <ErrorReference id={errorReference} />
          </span>
        </p>
      ) : null}

      <AlertDialogFooter className="mt-auto pt-4">
        <Button
          type="button"
          variant="ghost"
          className="min-h-11 xl:min-h-9"
          disabled={deleting}
          onClick={onCancel}
        >
          Cancel
        </Button>
        {dependents === null ? (
          <Button
            type="button"
            variant="destructive"
            className="min-h-11 xl:min-h-9"
            pending={deleting}
            pendingLabel="Deleting…"
            onClick={onConfirm}
          >
            {buttonLabel}
          </Button>
        ) : null}
      </AlertDialogFooter>
    </>
  );
}

/**
 * Confirmation dialog for soft-closing a calculated field or manager link.
 * Stays open with "Edit <name>" links on `409 field_in_use`, and announces
 * "<field> deleted." in a status line on `204`.
 */
export function CalculatedFieldDeleteDialog({
  kind = "calculated",
  field,
  moduleName,
  onClose,
  onDeleted,
  onEditDependent,
  returnFocus,
}: CalculatedFieldDeleteDialogProps) {
  const [trackedFieldId, setTrackedFieldId] = useState<string | null>(
    field?.id ?? null,
  );
  const [dependents, setDependents] = useState<
    CalculatedFieldDependent[] | null
  >(null);
  const [error, setError] = useErrorText();
  const [deleting, setDeleting] = useState(false);
  const [deletedMessage, setDeletedMessage] = useState<string | null>(null);
  const deleteLock = useRef(false);

  const nextFieldId = field?.id ?? null;
  if (nextFieldId !== trackedFieldId) {
    setTrackedFieldId(nextFieldId);
    setDependents(null);
    setError(null);
    setDeleting(false);
    if (nextFieldId !== null) setDeletedMessage(null);
  }

  const handleConfirm = async () => {
    if (!field || deleteLock.current || deleting) return;
    deleteLock.current = true;
    setDeleting(true);
    setError(null);
    try {
      if (kind === "link") {
        await deleteDepartmentLink(field.id);
      } else {
        await deleteCalculatedField(field.id);
      }
      const statusMessage = `${field.name} deleted.`;
      setDeletedMessage(statusMessage);
      onDeleted(field, statusMessage);
    } catch (caught) {
      if (kind === "link") {
        const refusal = getDepartmentLinkRefusal(caught);
        if (refusal?.kind === "field_in_use") {
          setDependents(refusal.dependents);
        } else if (refusal?.kind === "not_manager_link") {
          setError(refusal.message);
        } else {
          setError(`${field.name} could not be deleted. Try again.`, caught);
        }
      } else {
        const conflict = getCalculatedFieldConflict(caught);
        if (conflict?.code === "field_in_use") {
          setDependents(conflict.dependents);
        } else {
          setError(`${field.name} could not be deleted. Try again.`, caught);
        }
      }
    } finally {
      deleteLock.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <AlertDialog
        open={field !== null}
        dismissible={!deleting}
        onOpenChange={(open) => {
          if (!open && !deleting) onClose();
        }}
      >
        <AlertDialogContent
          className={AUTOMATION_DELETE_DIALOG_CLASS}
          finalFocus={returnFocus}
        >
          {field ? (
            <CalculatedFieldDeleteContent
              kind={kind}
              fieldName={field.name}
              moduleName={moduleName}
              dependents={dependents}
              error={error?.message ?? null}
              errorReference={error?.reference}
              deleting={deleting}
              onCancel={() => {
                if (!deleting) onClose();
              }}
              onConfirm={() => void handleConfirm()}
              onEditDependent={onEditDependent}
            />
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
      <CalculatedFieldDeleteStatus
        message={field === null ? deletedMessage : null}
      />
    </>
  );
}

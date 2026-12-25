"use client";

import { useEffect, useId, useState } from "react";
import { ErrorReference } from "@/components/ui/error-reference";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useErrorText } from "@/lib/use-error-text";
import { cn } from "@/lib/utils";
import { kanbanErrorMessage } from "../adapters/board-kanban-api";
import { CARD_TAB_NAMES, type CardTab } from "../domain/kanban";

/**
 * Remove one tab or delete everywhere (BR81): a card in two or more tabs
 * asks which one the person means. Removing keeps it in the other tabs;
 * deleting everywhere archives it in every tab and can be restored. The
 * dialog stays mounted so Cancel and Escape return focus to their opener.
 */
export function BoardRemoveItemDialog({
  open,
  tab,
  otherTabs,
  hideDelete = false,
  remindersPause = false,
  finalFocus,
  onOpenChangeComplete,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  tab: CardTab;
  otherTabs: readonly CardTab[];
  /** Non-author writers on an event card cannot archive it everywhere. */
  hideDelete?: boolean;
  /** Removing an event from Calendar pauses its reminders. */
  remindersPause?: boolean;
  finalFocus?: () => HTMLElement | boolean | null | undefined;
  onOpenChangeComplete?: (open: boolean) => void;
  onCancel: () => void;
  onConfirm: (choice: "remove" | "delete") => Promise<void>;
}) {
  const id = useId();
  const [choice, setChoice] = useState<"remove" | "delete">("remove");
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? null;
  const name = CARD_TAB_NAMES[tab];
  const canRemove = otherTabs.length > 0;
  const showDelete = !hideDelete;
  const effectiveChoice = showDelete
    ? canRemove
      ? choice
      : "delete"
    : "remove";
  const others = otherTabs.map((item) => CARD_TAB_NAMES[item]).join(", ");
  useEffect(() => {
    if (!open) return;
    setChoice("remove");
    setError(null);
  }, [open, setError]);
  const close = () => {
    if (pending) return;
    setChoice("remove");
    setError(null);
    onCancel();
  };
  const option =
    "flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-lg px-2 py-2 text-sm xl:min-h-8";
  return (
    <Dialog
      open={open}
      dismissible={!pending}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent
        role="alertdialog"
        className="slim-ui"
        initialFocus={() =>
          document.getElementById(`${id}-${canRemove ? "remove" : "delete"}`)
        }
        finalFocus={finalFocus ? () => finalFocus() ?? true : undefined}
      >
        <DialogHeader>
          <DialogTitle className="pr-10">
            {hideDelete
              ? `Remove from ${name}?`
              : `Remove from ${name}, or delete everywhere?`}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {canRemove && showDelete
              ? `Choose whether to remove this item from ${name} only or delete it everywhere.`
              : showDelete
                ? "Choose whether to delete this item everywhere."
                : `Remove this item from ${name} only.`}
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-1">
          {canRemove ? (
            <label className={option}>
              <input
                id={`${id}-remove`}
                type="radio"
                name={`${id}-choice`}
                className="peer sr-only"
                checked={effectiveChoice === "remove"}
                disabled={pending}
                onChange={() => {
                  setChoice("remove");
                  setError(null);
                }}
              />
              <span
                aria-hidden="true"
                className="peer-focus-visible:outline-ring mt-1 grid size-4 shrink-0 place-items-center rounded-full border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
              >
                <span
                  className={cn(
                    "size-2 rounded-full bg-[var(--action)]",
                    effectiveChoice !== "remove" && "invisible",
                  )}
                />
              </span>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">Remove from {name} only</span>
                <span className="text-muted-foreground text-xs">
                  Keeps this item in {others}.
                </span>
                {tab === "calendar" && remindersPause ? (
                  <span className="text-muted-foreground text-xs">
                    Reminders pause while it is not in Calendar.
                  </span>
                ) : null}
              </span>
            </label>
          ) : null}
          {showDelete ? (
            <label className={option}>
              <input
                id={`${id}-delete`}
                type="radio"
                name={`${id}-choice`}
                className="peer sr-only"
                checked={effectiveChoice === "delete"}
                disabled={pending}
                onChange={() => {
                  setChoice("delete");
                  setError(null);
                }}
              />
              <span
                aria-hidden="true"
                className="peer-focus-visible:outline-ring mt-1 grid size-4 shrink-0 place-items-center rounded-full border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
              >
                <span
                  className={cn(
                    "size-2 rounded-full bg-[var(--action)]",
                    effectiveChoice !== "delete" && "invisible",
                  )}
                />
              </span>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">Delete everywhere</span>
                <span className="text-muted-foreground text-xs">
                  Archives this item in every tab. It can be restored later.
                </span>
              </span>
            </label>
          ) : null}
        </div>
        {error ? (
          <div>
            <p role="alert" className="text-danger-text mt-4 text-sm">
              {error}
            </p>
            <ErrorReference id={errorFailure?.reference} />
          </div>
        ) : null}
        <DialogFooter className="max-sm:flex-col-reverse max-sm:items-stretch">
          <Button
            type="button"
            variant="ghost"
            className="max-sm:w-full"
            disabled={pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={effectiveChoice === "delete" ? "destructive" : "default"}
            className="max-sm:w-full"
            pending={pending}
            pendingLabel={
              effectiveChoice === "delete" ? "Deleting…" : "Removing…"
            }
            onClick={async () => {
              setPending(true);
              setError(null);
              try {
                await onConfirm(effectiveChoice);
                setChoice("remove");
                setError(null);
              } catch (failure) {
                setError(kanbanErrorMessage(failure), failure);
              } finally {
                setPending(false);
              }
            }}
          >
            {effectiveChoice === "delete" ? "Delete everywhere" : "Remove"}
          </Button>
        </DialogFooter>
        <DialogCloseButton label="Close dialog" disabled={pending} />
      </DialogContent>
    </Dialog>
  );
}

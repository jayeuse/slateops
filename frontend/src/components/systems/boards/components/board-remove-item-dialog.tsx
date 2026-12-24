"use client";

import { useId, useState } from "react";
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
import { cn } from "@/lib/utils";
import { CARD_TAB_NAMES, type CardTab } from "../domain/kanban";

/**
 * Remove one tab or delete everywhere (BR81): a card in two or more tabs
 * asks which one the person means. Removing keeps it in the other tabs;
 * deleting everywhere archives it in every tab and can be restored.
 */
export function BoardRemoveItemDialog({
  open,
  tab,
  otherTabs,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  tab: CardTab;
  otherTabs: readonly CardTab[];
  onCancel: () => void;
  onConfirm: (choice: "remove" | "delete") => Promise<void> | void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<"remove" | "delete">("remove");
  const [pending, setPending] = useState(false);
  const name = CARD_TAB_NAMES[tab];
  const others = otherTabs.map((item) => CARD_TAB_NAMES[item]).join(", ");
  const close = () => {
    if (pending) return;
    setChoice("remove");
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
    >
      <DialogContent
        role="alertdialog"
        className="slim-ui"
        initialFocus={() => document.getElementById(`${id}-remove`)}
      >
        <DialogHeader>
          <DialogTitle className="pr-10">
            Remove from {name}, or delete everywhere?
          </DialogTitle>
          <DialogDescription className="sr-only">
            Choose whether to remove this item from {name} only or delete it
            everywhere.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-1">
          <label className={option}>
            <input
              id={`${id}-remove`}
              type="radio"
              name={`${id}-choice`}
              className="peer sr-only"
              checked={choice === "remove"}
              disabled={pending}
              onChange={() => setChoice("remove")}
            />
            <span
              aria-hidden="true"
              className="peer-focus-visible:outline-ring mt-1 grid size-4 shrink-0 place-items-center rounded-full border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
            >
              <span
                className={cn(
                  "size-2 rounded-full bg-[var(--action)]",
                  choice !== "remove" && "invisible",
                )}
              />
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-medium">Remove from {name} only</span>
              <span className="text-muted-foreground text-xs">
                Keeps this item in {others}.
              </span>
            </span>
          </label>
          <label className={option}>
            <input
              type="radio"
              name={`${id}-choice`}
              className="peer sr-only"
              checked={choice === "delete"}
              disabled={pending}
              onChange={() => setChoice("delete")}
            />
            <span
              aria-hidden="true"
              className="peer-focus-visible:outline-ring mt-1 grid size-4 shrink-0 place-items-center rounded-full border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
            >
              <span
                className={cn(
                  "size-2 rounded-full bg-[var(--action)]",
                  choice !== "delete" && "invisible",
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
        </div>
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
            variant={choice === "delete" ? "destructive" : "default"}
            className="max-sm:w-full"
            pending={pending}
            pendingLabel={choice === "delete" ? "Deleting…" : "Removing…"}
            onClick={async () => {
              setPending(true);
              try {
                await onConfirm(choice);
                setChoice("remove");
              } finally {
                setPending(false);
              }
            }}
          >
            {choice === "delete" ? "Delete everywhere" : "Remove"}
          </Button>
        </DialogFooter>
        <DialogCloseButton label="Close dialog" disabled={pending} />
      </DialogContent>
    </Dialog>
  );
}

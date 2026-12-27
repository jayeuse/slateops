"use client";

import type { ReactNode } from "react";
import type { ApiErrorText } from "@/lib/api-errors";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { OpenViewSavedView } from "../adapters/views-api";
import {
  changedSavedViewFields,
  type SavedDraft,
} from "../domain/server-view-draft";

/**
 * The two dialogs of a module's saved views. They show what the Records
 * screen gives them and send no request: the screen owns the draft, the save
 * and its request guards.
 */

/** What the save button says, and the action the screen names while it runs. */
export const UPDATING_VIEW = "Updating saved view…";
export const SAVING_VIEW = "Saving saved view…";

/** Another person saved the view first: their version and the local one. */
export type SaveConflict = {
  base: OpenViewSavedView;
  latest: OpenViewSavedView;
  local: SavedDraft;
};

export function SaveViewDialog({
  open,
  onOpenChange,
  onClose,
  renaming,
  department,
  name,
  onNameChange,
  busy,
  incompleteFilters,
  error,
  conflict,
  onReloadLatest,
  onKeepMine,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  renaming: boolean;
  /** The name of the module's department. */
  department: ReactNode;
  name: string;
  onNameChange: (name: string) => void;
  /** A saved view action is running, here or in the page header. */
  busy: boolean;
  incompleteFilters: boolean;
  error: ApiErrorText | null;
  conflict: SaveConflict | null;
  onReloadLatest: () => void;
  onKeepMine: () => void;
  onSave: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={dialogFrameContentClass}>
        <DialogFrameHeader
          title={
            <DialogTitle>
              {conflict
                ? "Update saved view"
                : renaming
                  ? "Rename view"
                  : "Save view"}
            </DialogTitle>
          }
          description={
            <DialogDescription>
              {renaming ? "Rename" : "Save"} this view for everyone who can read
              this module in the {department} department. Record access still
              follows each person’s access.
            </DialogDescription>
          }
          closeLabel="Close without saving"
          closeDisabled={busy || conflict !== null}
          onClose={onClose}
        />
        {conflict ? (
          <Alert
            role="alert"
            variant="destructive"
            className="flex flex-col gap-3"
          >
            <p className="font-medium">
              Another edit was saved at revision {conflict.latest.revision}.
            </p>
            <p>
              Latest saved fields changed:{" "}
              {changedSavedViewFields(conflict.base, conflict.latest).join(
                ", ",
              )}
              .
            </p>
            <p>
              Your local version remains open: “{conflict.local.name}
              ”, local search “{conflict.local.definition.search ??
                "none"}”, {conflict.local.definition.filters.length} filters,{" "}
              {conflict.local.definition.sort.length} sort rules, and{" "}
              {conflict.local.presentation.layout} layout with{" "}
              {conflict.local.presentation.columnFieldIds.length} columns.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onReloadLatest}
              >
                Reload latest
              </Button>
              <DisabledReason
                stable
                reason={
                  busy
                    ? null
                    : !name.trim()
                      ? "Name the view first."
                      : incompleteFilters
                        ? "Complete or remove the unfinished filter first."
                        : null
                }
              >
                <Button
                  type="button"
                  disabled={!name.trim() || incompleteFilters}
                  pending={busy}
                  pendingLabel={UPDATING_VIEW}
                  onClick={onKeepMine}
                >
                  Keep my changes
                </Button>
              </DisabledReason>
            </div>
          </Alert>
        ) : null}
        {error?.message ? (
          <Alert role="alert" variant="destructive" reference={error.reference}>
            {error.message}
          </Alert>
        ) : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="openview-save-name">View name</FieldLabel>
            <Input
              id="openview-save-name"
              maxLength={200}
              value={name}
              disabled={busy}
              onChange={(event) => onNameChange(event.target.value)}
            />
          </Field>
        </FieldGroup>
        <DialogFrameFooter>
          <DialogFooter className="mt-0">
            <Button
              type="button"
              variant="ghost"
              disabled={busy || conflict !== null}
              onClick={onClose}
            >
              Cancel
            </Button>
            {!conflict ? (
              <DisabledReason
                stable
                reason={
                  busy
                    ? null
                    : !name.trim()
                      ? "Name the view first."
                      : incompleteFilters
                        ? "Complete or remove the unfinished filter first."
                        : null
                }
              >
                <Button
                  type="button"
                  disabled={incompleteFilters || !name.trim()}
                  pending={busy}
                  pendingLabel={renaming ? UPDATING_VIEW : SAVING_VIEW}
                  onClick={onSave}
                >
                  {renaming ? "Rename view" : "Save view"}
                </Button>
              </DisabledReason>
            ) : null}
          </DialogFooter>
        </DialogFrameFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ArchivedViewsDialog({
  open,
  onOpenChange,
  onClose,
  views,
  canManage,
  busy,
  error,
  notice,
  onRestore,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  views: readonly OpenViewSavedView[];
  canManage: boolean;
  busy: boolean;
  error: ApiErrorText | null;
  notice: string;
  onRestore: (view: OpenViewSavedView) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={dialogFrameContentClass}>
        <DialogFrameHeader
          title={<DialogTitle>Archived views</DialogTitle>}
          description={
            <DialogDescription>
              Only your archived saved views can be restored here.
            </DialogDescription>
          }
          closeLabel="Close archived views"
          closeDisabled={busy}
          onClose={onClose}
        />
        {error?.message ? (
          <Alert role="alert" variant="destructive" reference={error.reference}>
            {error.message}
          </Alert>
        ) : null}
        {notice ? <Alert role="status">{notice}</Alert> : null}
        {views.length ? (
          <ul className="flex max-h-[min(24rem,60vh)] flex-col gap-2 overflow-y-auto">
            {views.map((view) => (
              <li
                key={view.id}
                className="bg-popover rounded-concentric flex flex-wrap items-center justify-between gap-3 border p-3 shadow-xs [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]"
              >
                <div>
                  <p className="font-medium">{view.name}</p>
                  <p className="text-muted-foreground text-xs">
                    Revision {view.revision}
                  </p>
                </div>
                {canManage && view.canEdit ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    aria-label={`Restore ${view.name}`}
                    onClick={() => onRestore(view)}
                  >
                    Restore {view.name}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No archived views</EmptyTitle>
              <EmptyDescription>
                Your archived saved views will appear here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </DialogContent>
    </Dialog>
  );
}

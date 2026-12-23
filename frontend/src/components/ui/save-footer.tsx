"use client";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { unsavedChangesLabel } from "@/lib/unsaved-changes";
import { cn } from "@/lib/utils";

/**
 * The pinned footer of a settings panel (Account settings, Manage ›
 * Organization): the save-state chip, Discard changes while there is a draft,
 * and the one primary Save button, which says why it waits at rest. A save
 * error shows here, beside the button that caused it. Each panel passes its
 * own surface, radius, shadow and placement classes through `className`.
 */
export function SaveFooter({
  ariaLabel,
  unsavedCount,
  specialStateLabel,
  savedLabel = "Saved",
  saveLabel,
  error,
  errorReference,
  saving,
  disabled,
  discardDisabled = disabled,
  waitReason,
  onDiscard,
  form,
  className,
}: {
  /** The footer group's accessible name: "Profile actions", "Organization actions". */
  ariaLabel: string;
  /** Changes in the draft; 0 means nothing to save. */
  unsavedCount: number;
  /**
   * Words for a special state instead of the count or saved chip, for example
   * "Checking saved changes…" or "Saving profile…".
   */
  specialStateLabel?: string;
  /** The saved chip's words; "Saved" by default. */
  savedLabel?: string;
  saveLabel: string;
  /** Why the save failed, shown in an alert above the buttons. */
  error?: string;
  /** The failed save request's ID, shown as its error reference. */
  errorReference?: string;
  /**
   * A save is running. Save is busy (`pending`): it stays focusable and
   * ignores clicks, so focus does not drop to the page while it runs.
   */
  saving: boolean;
  /** The settings cannot be saved now (loading, a refusal, a pending save). */
  disabled: boolean;
  /** The draft cannot be dropped now; by default whenever Save cannot run. */
  discardDisabled?: boolean;
  /** Why Save waits while there is a draft or a special state. */
  waitReason?: string;
  onDiscard: () => void;
  /** The form id Save submits, when the footer is outside the form. */
  form?: string;
  /** Surface, radius, shadow and placement of the panel's footer. */
  className?: string;
}) {
  const dirty = unsavedCount > 0;
  // Rules 4 and 6 (TASK-0061): busy is pending, never a reason.
  const reason = saving
    ? null
    : !dirty && !specialStateLabel
      ? "No changes to save."
      : (waitReason ?? null);
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "border-border sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3 sm:px-6",
        className,
      )}
    >
      {error ? (
        <Alert
          role="alert"
          variant="destructive"
          className="basis-full"
          reference={errorReference}
        >
          {error}
        </Alert>
      ) : null}
      <span role="status" className="inline-flex items-center">
        {specialStateLabel ? (
          <Badge variant="outline">{specialStateLabel}</Badge>
        ) : dirty ? (
          <Badge variant="warning">{unsavedChangesLabel(unsavedCount)}</Badge>
        ) : (
          <Badge variant="outline" data-save-state="saved">
            {savedLabel}
          </Badge>
        )}
      </span>
      <span className="ml-auto flex items-center gap-2">
        {dirty ? (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            disabled={saving || discardDisabled}
            onClick={onDiscard}
          >
            Discard changes
          </Button>
        ) : null}
        <DisabledReason stable reason={reason}>
          <Button
            type="submit"
            form={form}
            className="min-h-11"
            disabled={!dirty || disabled}
            pending={saving}
            pendingLabel="Saving…"
          >
            {saveLabel}
          </Button>
        </DisabledReason>
      </span>
    </div>
  );
}

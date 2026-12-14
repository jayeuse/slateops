"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import type { SandboxCommandResult } from "../state/commands";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import {
  SANDBOX_ORGANIZATION_TEMPLATES,
  sandboxTemplateStats,
  type SandboxOrganizationTemplate,
} from "../domain/templates";
import type { ApiErrorText } from "@/lib/api-errors";
import { DisabledReason } from "@/components/ui/disabled-reason";

type OrganizationTemplateDialogProps = {
  open: boolean;
  pending: boolean;
  /** The Build save queue holds the draft: Apply waits and says "Wait for the save to finish." */
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (
    template: SandboxOrganizationTemplate,
  ) => Promise<SandboxCommandResult<unknown>>;
};

export function OrganizationTemplateDialog({
  open,
  pending,
  saving,
  onOpenChange,
  onApply,
}: OrganizationTemplateDialogProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    SANDBOX_ORGANIZATION_TEMPLATES[0]?.id ?? "",
  );
  const [errorFailure, setFailure] = useState<ApiErrorText | null>(null);
  const error = errorFailure?.message ?? "";
  const setError = (message: string, reference?: string) =>
    setFailure(message ? { message, reference } : null);
  const [applying, setApplying] = useState(false);
  const idPrefix = useId();
  /** One choice, so the cards are a radio group: arrows move and choose. */
  function onTemplateKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step || pending) return;
    event.preventDefault();
    const index = SANDBOX_ORGANIZATION_TEMPLATES.findIndex(
      (template) => template.id === selectedTemplateId,
    );
    const count = SANDBOX_ORGANIZATION_TEMPLATES.length;
    const next = SANDBOX_ORGANIZATION_TEMPLATES[(index + step + count) % count];
    if (!next) return;
    setSelectedTemplateId(next.id);
    setError("");
    event.currentTarget
      .querySelector<HTMLElement>(`[data-template-id="${next.id}"]`)
      ?.focus();
  }
  const selectedTemplate = SANDBOX_ORGANIZATION_TEMPLATES.find(
    (template) => template.id === selectedTemplateId,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && pending) return;
        if (!nextOpen) setError("");
        onOpenChange(nextOpen);
      }}
    >
      {/* One scroller: the header and the footer with the warning and the
          confirm button stay in view (Dialogs in Access). */}
      <DialogContent
        aria-busy={applying || undefined}
        className={`${dialogFrameContentClass} max-w-6xl max-xl:[&_button]:min-h-11 max-xl:[&_button]:min-w-11`}
      >
        <DialogFrameHeader
          title={<DialogTitle>Organization templates</DialogTitle>}
          description={
            <DialogDescription>
              Nothing changes until you confirm.
            </DialogDescription>
          }
          closeLabel="Close organization templates"
          closeDisabled={pending}
          onClose={() => {
            setError("");
            onOpenChange(false);
          }}
        />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.7fr)]">
          <div
            role="radiogroup"
            aria-label="Templates"
            className="grid gap-3 sm:grid-cols-2"
            onKeyDown={onTemplateKeyDown}
          >
            {SANDBOX_ORGANIZATION_TEMPLATES.map((template) => {
              const stats = sandboxTemplateStats(template);
              const selected = template.id === selectedTemplateId;
              const id = `${idPrefix}-${template.id}`;
              return (
                <button
                  key={template.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-labelledby={`${id}-name`}
                  aria-describedby={`${id}-description ${id}-stats`}
                  tabIndex={selected ? 0 : -1}
                  data-template-id={template.id}
                  className="focus-visible:outline-ring rounded-concentric text-left outline-hidden [--r-inset:20px] [--r-parent:var(--radius-overlay)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                  disabled={pending}
                  onClick={() => {
                    setSelectedTemplateId(template.id);
                    setError("");
                  }}
                >
                  <section
                    data-slot="card"
                    className={
                      selected
                        ? "border-primary bg-popover text-popover-foreground ring-primary rounded-concentric h-full self-start border shadow-xs ring-1 [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]"
                        : "border-card-edge bg-popover text-popover-foreground hover:border-foreground/30 rounded-concentric h-full self-start border shadow-xs [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]"
                    }
                  >
                    <CardHeader>
                      <p className="text-muted-foreground text-xs font-medium">
                        {template.category}
                      </p>
                      <CardTitle id={`${id}-name`}>{template.name}</CardTitle>
                      <CardDescription id={`${id}-description`}>
                        {template.description}
                      </CardDescription>
                    </CardHeader>
                    <CardContent
                      id={`${id}-stats`}
                      className="text-muted-foreground text-xs tabular-nums"
                    >
                      {stats.departments} departments · {stats.modules} modules
                      · {stats.fields} fields
                    </CardContent>
                  </section>
                </button>
              );
            })}
          </div>
          {selectedTemplate ? (
            // Sticks below the pinned dialog header.
            <section
              data-slot="card"
              className="border-card-edge bg-popover text-popover-foreground rounded-concentric h-fit self-start border shadow-xs [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)] lg:sticky lg:top-18"
            >
              <CardHeader>
                <CardTitle>{selectedTemplate.name}</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 text-sm">
                {(() => {
                  const stats = sandboxTemplateStats(selectedTemplate);
                  return (
                    // Each count stays on one line with its noun.
                    <p className="text-muted-foreground flex flex-wrap gap-x-1 tabular-nums">
                      {[
                        `${stats.departments} departments`,
                        `${stats.modules} modules`,
                        `${stats.fields} fields`,
                        `${stats.relationships} relationships`,
                      ].map((part, index, parts) => (
                        // The separator ends its part, so no line starts with it.
                        <span key={part} className="whitespace-nowrap">
                          {part}
                          {index < parts.length - 1 ? " ·" : ""}
                        </span>
                      ))}
                    </p>
                  );
                })()}
                <section>
                  <h3 data-slot="section-title" className="font-medium">
                    Recommended for
                  </h3>
                  <ul className="text-muted-foreground mt-2 list-inside list-disc space-y-1">
                    {selectedTemplate.recommendedFor.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>
                <section>
                  <h3 data-slot="section-title" className="font-medium">
                    What&apos;s included
                  </h3>
                  <ul className="text-muted-foreground mt-2 list-inside list-disc space-y-1">
                    {selectedTemplate.highlights.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>
              </CardContent>
            </section>
          ) : null}
        </div>
        <DialogFrameFooter>
          {error ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={errorFailure?.reference}
            >
              {error}
            </Alert>
          ) : null}
          <p className="text-warn-text text-sm">
            Replaces the shared draft. The import is saved in History.
          </p>
          <DialogFooter className="mt-0">
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            {/* TASK-0061 rules 4 and 6: its own apply is its busy state. */}
            <DisabledReason
              stable
              reason={
                applying
                  ? null
                  : saving
                    ? "Wait for the save to finish."
                    : pending
                      ? "Finish the current change first."
                      : !selectedTemplate
                        ? "Choose a template first."
                        : null
              }
            >
              <Button
                pending={applying}
                pendingLabel="Applying…"
                disabled={pending || saving || !selectedTemplate}
                onClick={async () => {
                  if (!selectedTemplate) return;
                  setError("");
                  setApplying(true);
                  const result = await onApply(selectedTemplate);
                  setApplying(false);
                  if (!result.ok) {
                    setError(result.error, result.reference);
                    return;
                  }
                  onOpenChange(false);
                }}
              >
                {`Use ${selectedTemplate?.name ?? "template"}`}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </DialogFrameFooter>
        {applying ? (
          <p role="status" aria-live="polite" className="sr-only">
            Applying template
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

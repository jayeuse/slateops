"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { Lock, Plus, Zap } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiErrorReference, isEditionRefusal } from "@/lib/api-errors";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import {
  deleteModuleAutomation,
  type AutomationRunState,
  type AutomationTargets,
  type ModuleAutomation,
} from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { waitingApprovalSentence } from "../domain/approval-words";
import {
  AUTOMATION_RUN_STATE_LABELS,
  ruleSentenceParts,
  type RuleLinkLookup,
} from "../domain/rule-words";
import { AUTOMATION_DELETE_DIALOG_CLASS } from "./automation-sheet";
import { SentencePartsText } from "./guard-message-preview";

const SKELETON_ROWS = ["a", "b", "c"] as const;

/** Maps an automation run state to a semantic Badge variant. */
export function automationRunBadgeVariant(
  state: AutomationRunState,
): "success" | "warning" | "destructive" | "outline" {
  switch (state) {
    case "succeeded":
      return "success";
    case "stopped_loop":
      return "warning";
    case "failed":
    case "refused":
      return "destructive";
    case "skipped":
      return "outline";
  }
}

/** Formats an ISO timestamp for rule rows and runs using the workspace region when known. */
export function formatAutomationTimestamp(
  value: string,
  region?: WorkspaceRegion,
): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  if (region) {
    return formatWorkspaceDateTime(value, region, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
}

/** Shared status badges (On/Off, Needs repair, waiting approval, last run state + time) for a rule row. */
export function RuleRowStatusBadges({
  rule,
  region,
}: {
  rule: Pick<ModuleAutomation, "enabled" | "repair" | "lastRun" | "approvals">;
  region?: WorkspaceRegion;
}) {
  const needsRepair = rule.repair !== null;
  const lastRunTime = rule.lastRun
    ? formatAutomationTimestamp(rule.lastRun.createdAt, region)
    : "";
  return (
    <>
      {needsRepair ? (
        <Badge variant="warning" className="shrink-0">
          Needs repair
        </Badge>
      ) : rule.enabled ? (
        <Badge variant="success" className="shrink-0">
          On
        </Badge>
      ) : (
        <Badge variant="outline" className="shrink-0">
          Off
        </Badge>
      )}
      {rule.approvals
        .filter((approval) => approval.state === "waiting")
        .map((approval) => (
          <span
            key={approval.departmentId}
            className="text-warn-text text-xs font-medium wrap-anywhere"
          >
            {waitingApprovalSentence(approval.departmentName)}
          </span>
        ))}
      {rule.lastRun ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Badge
            variant={automationRunBadgeVariant(rule.lastRun.state)}
            className="shrink-0"
          >
            {AUTOMATION_RUN_STATE_LABELS[rule.lastRun.state]}
          </Badge>
          {lastRunTime ? (
            <span className="text-muted-foreground text-xs tabular-nums">
              {lastRunTime}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function RulesSkeleton() {
  return (
    <Card
      aria-hidden="true"
      className="w-full min-w-0 self-auto overflow-hidden"
    >
      <ul className="divide-border flex min-w-0 flex-col divide-y">
        {SKELETON_ROWS.map((row) => (
          <li
            key={row}
            className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-44 max-w-full" />
              <Skeleton className="h-3.5 w-72 max-w-full" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Skeleton className="h-11 w-10 xl:h-8" />
              <Skeleton className="h-11 w-14 xl:h-8" />
              <Skeleton className="h-11 w-14 xl:h-8" />
              <Skeleton className="h-11 w-16 xl:h-8" />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export type ModuleRulesSectionProps = {
  moduleName: string;
  allFields: readonly OpenViewDataSourceField[];
  targets?: Pick<
    AutomationTargets,
    "modules" | "channels" | "board" | "groups" | "people"
  >;
  links?: readonly RuleLinkLookup[];
  linkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
  rules: readonly ModuleAutomation[];
  loading: boolean;
  error: unknown;
  editionRequired?: boolean;
  region?: WorkspaceRegion;
  togglingRuleIds?: ReadonlySet<string>;
  toggleErrorByRuleId?: Readonly<Record<string, string>>;
  onRetry: () => void;
  onAdd: (trigger: HTMLElement | null) => void;
  onEdit: (rule: ModuleAutomation, trigger: HTMLElement | null) => void;
  onDelete: (rule: ModuleAutomation, trigger: HTMLElement | null) => void;
  onToggleEnabled: (rule: ModuleAutomation, enabled: boolean) => void;
  onViewRuns: (rule: ModuleAutomation, trigger: HTMLElement | null) => void;
};

/**
 * Rules section of the module Automations tab (`docs/specs/automations-engine.md` section 7.1).
 * Lists module rules in run order with sentences, On/Off switch, state/last-run badges,
 * Runs, Edit, and Delete controls.
 */
export function ModuleRulesSection({
  moduleName,
  allFields,
  targets,
  links,
  linkedFieldsByModule,
  rules,
  loading,
  error,
  editionRequired = false,
  region,
  togglingRuleIds,
  toggleErrorByRuleId,
  onRetry,
  onAdd,
  onEdit,
  onDelete,
  onToggleEnabled,
  onViewRuns,
}: ModuleRulesSectionProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const isDeskRules = editionRequired || isEditionRefusal(error);
  const sortedRules = [...rules].sort(
    (a, b) =>
      a.position - b.position ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 xl:min-h-8">
          <h2
            id={headingId}
            data-slot="section-title"
            className="text-base font-semibold"
          >
            Workflows
          </h2>
          {!isDeskRules ? (
            <Button
              type="button"
              variant="outline"
              className="ml-auto min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              aria-label="Add workflow"
              onClick={(event) => onAdd(event.currentTarget)}
            >
              <Plus aria-hidden="true" />
              Workflow
            </Button>
          ) : null}
        </div>
        <p className="text-muted-foreground text-xs">
          When something happens, does something for you
        </p>
      </div>

      {isDeskRules ? (
        <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
          <Lock
            aria-hidden="true"
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="font-medium">Available in Office</span>
        </div>
      ) : (
        <LoadingRegion
          loading={loading}
          label="Loading workflows…"
          skeleton={<RulesSkeleton />}
        >
          {error ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={apiErrorReference(error)}
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <span>Workflows could not load.</span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                onClick={onRetry}
              >
                Try again
              </Button>
            </Alert>
          ) : sortedRules.length === 0 ? (
            <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
              <Zap
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="flex flex-col gap-1">
                <span className="font-medium">No workflows yet</span>
                <span className="text-muted-foreground text-xs">
                  Add one to tell someone or change a field when a record
                  changes.
                </span>
              </span>
            </div>
          ) : (
            <Card className="w-full min-w-0 self-auto overflow-hidden">
              <ul
                aria-label={`${moduleName} workflows`}
                className="divide-border flex min-w-0 flex-col divide-y"
              >
                {sortedRules.map((rule) => {
                  const sentenceId = `${id}-rule-sentence-${rule.id}`;
                  const sentenceParts = ruleSentenceParts(rule, {
                    moduleName,
                    fields: allFields,
                    targets,
                    links,
                    linkedFieldsByModule,
                  });
                  const needsRepair = rule.repair !== null;
                  const isToggling = Boolean(togglingRuleIds?.has(rule.id));
                  const toggleError = toggleErrorByRuleId?.[rule.id];

                  return (
                    <li
                      key={rule.id}
                      aria-describedby={sentenceId}
                      className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Zap
                            aria-hidden="true"
                            className="text-muted-foreground size-4 shrink-0"
                          />
                          <span className="min-w-0 truncate text-sm font-medium">
                            {rule.name}
                          </span>
                          <RuleRowStatusBadges rule={rule} region={region} />
                        </div>
                        <SentencePartsText
                          id={sentenceId}
                          parts={sentenceParts}
                          className="text-xs leading-relaxed wrap-anywhere"
                        />
                        {toggleError ? (
                          <p
                            role="status"
                            className="text-danger-text text-xs wrap-anywhere"
                          >
                            {toggleError}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-3">
                        <Switch
                          checked={rule.enabled}
                          disabled={needsRepair || isToggling}
                          aria-label={
                            rule.enabled
                              ? `Turn off ${rule.name}`
                              : `Turn on ${rule.name}`
                          }
                          onCheckedChange={(checked) =>
                            onToggleEnabled(rule, checked)
                          }
                        />
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                            aria-label={`Runs for ${rule.name}`}
                            onClick={(event) =>
                              onViewRuns(rule, event.currentTarget)
                            }
                          >
                            Runs
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                            aria-label={`Edit ${rule.name}`}
                            aria-describedby={sentenceId}
                            onClick={(event) =>
                              onEdit(rule, event.currentTarget)
                            }
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            className="text-destructive hover:text-destructive min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                            aria-label={`Delete ${rule.name}`}
                            onClick={(event) =>
                              onDelete(rule, event.currentTarget)
                            }
                          >
                            Delete
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </LoadingRegion>
      )}
    </section>
  );
}

function RuleDeleteContent({
  ruleName,
  moduleName,
  error,
  deleting,
  onCancel,
  onConfirm,
}: {
  ruleName: string;
  moduleName: string;
  error: string | null;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete {ruleName}?</AlertDialogTitle>
        <AlertDialogDescription>
          This removes {ruleName} from {moduleName} and stops future runs.
          Existing records stay as they are.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error ? (
        <Alert role="alert" variant="destructive">
          {error}
        </Alert>
      ) : null}
      <AlertDialogFooter className="mt-auto pt-4">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 xl:min-h-9"
          disabled={deleting}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          className="min-h-11 xl:min-h-9"
          pending={deleting}
          pendingLabel="Deleting…"
          onClick={onConfirm}
        >
          Delete workflow
        </Button>
      </AlertDialogFooter>
    </>
  );
}

/** Confirmation dialog for soft-closing a module automation rule. */
export function RuleDeleteDialog({
  rule,
  moduleName,
  onClose,
  onDeleted,
  returnFocus,
}: {
  rule: Pick<ModuleAutomation, "id" | "name"> | null;
  moduleName: string;
  onClose: () => void;
  onDeleted: (
    rule: Pick<ModuleAutomation, "id" | "name">,
    statusMessage: string,
  ) => void;
  returnFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
}) {
  const [trackedId, setTrackedId] = useState<string | null>(rule?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletedMessage, setDeletedMessage] = useState<string | null>(null);
  const deleteLock = useRef(false);

  const nextId = rule?.id ?? null;
  if (nextId !== trackedId) {
    setTrackedId(nextId);
    setError(null);
    setDeleting(false);
    if (nextId !== null) setDeletedMessage(null);
  }

  const handleConfirm = async () => {
    if (!rule || deleteLock.current || deleting) return;
    deleteLock.current = true;
    setDeleting(true);
    setError(null);
    try {
      await deleteModuleAutomation(rule.id);
      const statusMessage = `${rule.name} deleted.`;
      setDeletedMessage(statusMessage);
      onDeleted(rule, statusMessage);
    } catch {
      setError(`${rule.name} could not be deleted. Try again.`);
    } finally {
      deleteLock.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <AlertDialog
        open={rule !== null}
        dismissible={!deleting}
        onOpenChange={(open) => {
          if (!open && !deleting) onClose();
        }}
      >
        <AlertDialogContent
          className={AUTOMATION_DELETE_DIALOG_CLASS}
          finalFocus={returnFocus}
        >
          {rule ? (
            <RuleDeleteContent
              ruleName={rule.name}
              moduleName={moduleName}
              error={error}
              deleting={deleting}
              onCancel={() => {
                if (!deleting) onClose();
              }}
              onConfirm={() => void handleConfirm()}
            />
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
      {rule === null && deletedMessage ? (
        <p role="status" className="sr-only">
          {deletedMessage}
        </p>
      ) : null}
    </>
  );
}

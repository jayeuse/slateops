"use client";

import { useId } from "react";
import { Calculator, Link2, Lock, Plus, ShieldCheck } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorReference, isEditionRefusal } from "@/lib/api-errors";
import type { WorkspaceRegion } from "@/lib/date-time";

import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type { ModuleGuard } from "../adapters/guards-api";
import type {
  AutomationTargets,
  ModuleAutomation,
} from "../adapters/rules-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import {
  buildBuilderCatalog,
  builderExpressionSentenceParts,
  parseStoredFormula,
} from "../domain/calculated-builder";
import {
  calculatedEditorExpression,
  type CalculatedLinkContext,
} from "../domain/calculated-expression";
import { guardSentence } from "../domain/guard-words";
import {
  linkSentence,
  linkUsedByCalculatedFields,
  type CalculatedFieldCandidate,
} from "../domain/link-words";
import type { RuleLinkLookup } from "../domain/rule-words";
import { ModuleRulesSection } from "./module-rules-section";

/** Props for the module Automations view (`ModuleAutomations`). */
export type ModuleAutomationsProps = {
  /** Display name of the current OpenView module. */
  moduleName: string;
  /** Already-filtered calculated fields (`type === "calculated"`) for this module. */
  calculatedFields: readonly OpenViewDataSourceField[];
  /** Full module field catalog used to map `{f:<uuid>}` references to `{Name}`. */
  allFields: readonly OpenViewDataSourceField[];
  /** Optional link context so stored `{l:...}` references show human-readable paths. */
  linkContext?: CalculatedLinkContext;
  /** True during a cold load (`isPending`) before field data has arrived. */
  loading: boolean;
  /** Load error when the module's fields failed to fetch, or `null` when healthy. */
  error: unknown;
  /** Retries fetching the module's fields from the error state. */
  onRetry: () => void;
  /** Opens the calculated-field editor in create mode. */
  onAdd: () => void;
  /** Opens the calculated-field editor for an existing calculated field. */
  onEdit: (field: OpenViewDataSourceField) => void;
  /** Opens the delete confirmation dialog for a calculated field. */
  onDelete: (field: OpenViewDataSourceField) => void;
  /** Manager-added outgoing links for this module. */
  links?: readonly DepartmentLinkField[];
  /** Map of module id to module display name for target labels. */
  moduleNamesById?: ReadonlyMap<string, string>;
  /** True while the links query is pending its first response. */
  linksLoading?: boolean;
  /** Load error when links failed to fetch, or `null` when healthy. */
  linksError?: unknown;
  /** Retries fetching links from the error state. */
  onRetryLinks?: () => void;
  /** Opens the create-link dialog. */
  onAddLink?: () => void;
  /** Opens the delete confirmation dialog for a manager-added link. */
  onDeleteLink?: (link: DepartmentLinkField) => void;
  /** Show the Guards section (S3). */
  showGuards?: boolean;
  /** Active guards on this module. */
  guards?: readonly ModuleGuard[];
  /** True during a cold load (`isPending`) before guard data has arrived. */
  guardsLoading?: boolean;
  /** Load error when guards failed to fetch, or `null` when healthy. */
  guardsError?: unknown;
  /** True on Desk edition where guards are unavailable (Q4). */
  guardsEditionRequired?: boolean;
  /** Retries fetching the module's guards from the error state. */
  onRetryGuards?: () => void;
  /** Opens the guard editor in create mode. */
  onAddGuard?: () => void;
  /** Opens the guard editor for an existing guard. */
  onEditGuard?: (guard: ModuleGuard) => void;
  /** Opens the delete confirmation dialog for a guard. */
  onDeleteGuard?: (guard: ModuleGuard) => void;
  /** Show the Rules section (S4/S5). */
  showRules?: boolean;
  /** Active rules on this module. */
  rules?: readonly ModuleAutomation[];
  /** True during a cold load (`isPending`) before rule data has arrived. */
  rulesLoading?: boolean;
  /** Load error when rules failed to fetch, or `null` when healthy. */
  rulesError?: unknown;
  /** True on Desk edition where rules are unavailable. */
  rulesEditionRequired?: boolean;
  /** Optional targets lookup for resolving rule action labels. */
  rulesTargets?: AutomationTargets;
  /** Optional links lookup for CO-2 path sentences. */
  rulesLinks?: readonly RuleLinkLookup[];
  /** Optional linked module fields lookup for CO-2 path sentences. */
  rulesLinkedFieldsByModule?: Readonly<
    Record<string, readonly OpenViewDataSourceField[]>
  >;
  /** Rule ids whose On/Off switch request is in flight. */
  togglingRuleIds?: ReadonlySet<string>;
  /** Inline refusal messages keyed by rule id. */
  ruleToggleErrors?: Readonly<Record<string, string>>;
  /** Workspace display region for last-run timestamps. */
  region?: WorkspaceRegion;
  /** Retries fetching the module's rules from the error state. */
  onRetryRules?: () => void;
  /** Opens the rule editor in create mode. */
  onAddRule?: (trigger: HTMLElement | null) => void;
  /** Opens the rule editor for an existing rule. */
  onEditRule?: (rule: ModuleAutomation, trigger: HTMLElement | null) => void;
  /** Opens the delete confirmation dialog for a rule. */
  onDeleteRule?: (rule: ModuleAutomation, trigger: HTMLElement | null) => void;
  /** Toggles a rule's enabled state. */
  onToggleRuleEnabled?: (rule: ModuleAutomation, enabled: boolean) => void;
  /** Opens the runs side panel for a rule. */
  onViewRuleRuns?: (
    rule: ModuleAutomation,
    trigger: HTMLElement | null,
  ) => void;
};

const SKELETON_ROWS = ["a", "b", "c"] as const;

function CalculatedFieldsSkeleton() {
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
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="h-3.5 w-64 max-w-full" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Skeleton className="h-11 w-14 xl:h-8" />
              <Skeleton className="h-11 w-16 xl:h-8" />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function editorFormulaFor(
  field: OpenViewDataSourceField,
  allFields: readonly OpenViewDataSourceField[],
  linkContext?: CalculatedLinkContext,
): string {
  const stored =
    typeof field.config.expression === "string" ? field.config.expression : "";
  return stored
    ? calculatedEditorExpression(stored, allFields, linkContext)
    : "";
}

function formulaSentenceFor(
  field: OpenViewDataSourceField,
  allFields: readonly OpenViewDataSourceField[],
  linkContext?: CalculatedLinkContext,
): string | null {
  const stored =
    typeof field.config.expression === "string" ? field.config.expression : "";
  if (!stored) return null;
  const catalog = buildBuilderCatalog({
    moduleId: linkContext?.moduleId ?? field.moduleId,
    fields: allFields,
    selfId: field.id,
    links: linkContext?.links,
    modules: linkContext?.modules,
    fieldsByModule: linkContext?.fieldsByModule,
  });
  const parsed = parseStoredFormula(stored, catalog);
  if (!parsed.ok) return null;
  return builderExpressionSentenceParts(parsed.formula, catalog)
    .map((part) => part.text)
    .join("");
}

/** Named counts for the Automations page subtitle, omitting zero parts. */
export function automationsSummaryText({
  calculatedCount,
  linkCount,
  guardCount,
  ruleCount = 0,
}: {
  calculatedCount: number;
  linkCount: number;
  guardCount: number;
  ruleCount?: number;
}): string {
  const parts: string[] = [];
  if (calculatedCount > 0) {
    parts.push(
      `${calculatedCount} ${calculatedCount === 1 ? "calculation" : "calculations"}`,
    );
  }
  if (linkCount > 0) {
    parts.push(
      `${linkCount} ${linkCount === 1 ? "connection" : "connections"}`,
    );
  }
  if (guardCount > 0) {
    parts.push(`${guardCount} ${guardCount === 1 ? "check" : "checks"}`);
  }
  if (ruleCount > 0) {
    parts.push(`${ruleCount} ${ruleCount === 1 ? "workflow" : "workflows"}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "nothing set up yet";
}

function isInRepair(field: OpenViewDataSourceField): boolean {
  return (
    field.config.repair !== null &&
    field.config.repair !== undefined &&
    field.config.repair !== false
  );
}

/**
 * Manager-only Automations tab page for an OpenView module
 * (`docs/specs/automations-calculated-fields-ui.md` sections 1, 3, and 4).
 * Lists the module's calculated fields and manager-added links sorted by
 * field position, with empty, delayed-skeleton loading, and retryable error states.
 */
export function ModuleAutomations({
  moduleName,
  calculatedFields,
  allFields,
  linkContext,
  loading,
  error,
  onRetry,
  onAdd,
  onEdit,
  onDelete,
  links = [],
  moduleNamesById,
  linksLoading = false,
  linksError = null,
  onRetryLinks,
  onAddLink,
  onDeleteLink,
  showGuards = false,
  guards = [],
  guardsLoading = false,
  guardsError = null,
  guardsEditionRequired = false,
  onRetryGuards,
  onAddGuard,
  onEditGuard,
  onDeleteGuard,
  showRules = false,
  rules = [],
  rulesLoading = false,
  rulesError = null,
  rulesEditionRequired = false,
  rulesTargets,
  rulesLinks,
  rulesLinkedFieldsByModule,
  togglingRuleIds,
  ruleToggleErrors,
  region,
  onRetryRules,
  onAddRule,
  onEditRule,
  onDeleteRule,
  onToggleRuleEnabled,
  onViewRuleRuns,
}: ModuleAutomationsProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const linksHeadingId = `${id}-links-heading`;
  const guardsHeadingId = `${id}-guards-heading`;
  const sortedFields = [...calculatedFields].sort(
    (a, b) => a.position - b.position,
  );
  const managerLinks = [...links]
    .filter((link) => link.addedByDepartmentId !== null)
    .sort((a, b) => a.position - b.position);
  const sortedGuards = [...guards].sort((a, b) => a.position - b.position);
  const showLinksSection = Boolean(onAddLink);
  const isDeskGuards = guardsEditionRequired || isEditionRefusal(guardsError);
  const showGuardsSection = showGuards || Boolean(onAddGuard) || isDeskGuards;
  const isDeskRules = rulesEditionRequired || isEditionRefusal(rulesError);
  const showRulesSection = showRules || Boolean(onAddRule) || isDeskRules;
  const loadedCalculatedCandidates: CalculatedFieldCandidate[] = [
    ...calculatedFields,
    ...allFields,
    ...Object.values(linkContext?.fieldsByModule ?? {}).flat(),
  ];

  // One column: each kind of automation reads as its own full-width list, so a
  // module with many of them stays in order instead of three ragged columns.
  const topSections = (
    <div className="flex min-w-0 flex-col gap-8">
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
              Calculations
            </h2>
            <Button
              type="button"
              variant="outline"
              className="ml-auto min-h-11 shrink-0 xl:h-8 xl:min-h-8"
              aria-label="Add calculation"
              onClick={onAdd}
            >
              <Plus aria-hidden="true" />
              Calculation
            </Button>
          </div>
          <p className="text-muted-foreground text-xs">
            A number worked out for you
          </p>
        </div>

        <LoadingRegion
          loading={loading}
          label="Loading calculations…"
          skeleton={<CalculatedFieldsSkeleton />}
        >
          {error ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={apiErrorReference(error)}
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <span>Calculations could not load.</span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                onClick={onRetry}
              >
                Try again
              </Button>
            </Alert>
          ) : sortedFields.length === 0 ? (
            <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
              <Calculator
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="flex flex-col gap-1">
                <span className="font-medium">No calculations yet</span>
                <span className="text-muted-foreground text-xs">
                  Add one to work out a number, like Salary minus Tax.
                </span>
              </span>
            </div>
          ) : (
            <Card className="w-full min-w-0 self-auto overflow-hidden">
              <ul
                aria-label={`${moduleName} calculations`}
                className="divide-border flex min-w-0 flex-col divide-y"
              >
                {sortedFields.map((field) => {
                  const formula = editorFormulaFor(
                    field,
                    allFields,
                    linkContext,
                  );
                  const sentence = formulaSentenceFor(
                    field,
                    allFields,
                    linkContext,
                  );
                  const formulaId = `${id}-formula-${field.id}`;
                  const needsRepair = isInRepair(field);
                  return (
                    <li
                      key={field.id}
                      aria-describedby={formula ? formulaId : undefined}
                      className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Calculator
                            aria-hidden="true"
                            className="text-muted-foreground size-4 shrink-0"
                          />
                          <span className="min-w-0 truncate text-sm font-medium">
                            {field.name}
                          </span>
                          {needsRepair ? (
                            <Badge variant="warning" className="shrink-0">
                              Needs repair
                            </Badge>
                          ) : null}
                        </div>
                        {formula ? (
                          <p
                            id={formulaId}
                            title={formula}
                            className={
                              sentence
                                ? "text-muted-foreground text-xs leading-relaxed wrap-anywhere"
                                : "text-muted-foreground truncate font-mono text-xs"
                            }
                          >
                            {sentence ?? formula}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                          aria-label={`Edit ${field.name}`}
                          aria-describedby={formula ? formulaId : undefined}
                          onClick={() => onEdit(field)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          className="text-destructive hover:text-destructive min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                          aria-label={`Delete ${field.name}`}
                          onClick={() => onDelete(field)}
                        >
                          Delete
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </LoadingRegion>
      </section>

      {showLinksSection ? (
        <section
          aria-labelledby={linksHeadingId}
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 xl:min-h-8">
              <h2
                id={linksHeadingId}
                data-slot="section-title"
                className="text-base font-semibold"
              >
                Connections
              </h2>
              <Button
                type="button"
                variant="outline"
                className="ml-auto min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                aria-label="Add connection"
                onClick={onAddLink}
              >
                <Plus aria-hidden="true" />
                Connection
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              Connect records of two modules
            </p>
          </div>

          <LoadingRegion
            loading={linksLoading}
            label="Loading connections…"
            skeleton={<CalculatedFieldsSkeleton />}
          >
            {linksError ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={apiErrorReference(linksError)}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <span>Links could not load.</span>
                {onRetryLinks ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                    onClick={onRetryLinks}
                  >
                    Try again
                  </Button>
                ) : null}
              </Alert>
            ) : managerLinks.length === 0 ? (
              <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
                <Link2
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="flex flex-col gap-1">
                  <span className="font-medium">No connections yet</span>
                  <span className="text-muted-foreground text-xs">
                    Connect the records of two modules, like a payslip and its
                    employee.
                  </span>
                </span>
              </div>
            ) : (
              <Card className="w-full min-w-0 self-auto overflow-hidden">
                <ul
                  aria-label={`${moduleName} connections`}
                  className="divide-border flex min-w-0 flex-col divide-y"
                >
                  {managerLinks.map((link) => {
                    const targetName = link.targetModuleId
                      ? moduleNamesById?.get(link.targetModuleId)
                      : undefined;
                    const sentence = linkSentence({
                      sourceModuleName: moduleName,
                      targetModuleName: targetName,
                      multipleTargets: link.multipleTargets,
                      multipleSources: link.multipleSources,
                    });
                    const sentenceId = `${id}-link-sentence-${link.id}`;
                    const usedBy = linkUsedByCalculatedFields(
                      link.id,
                      loadedCalculatedCandidates,
                    );
                    return (
                      <li
                        key={link.id}
                        aria-describedby={sentenceId}
                        className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <Link2
                              aria-hidden="true"
                              className="text-muted-foreground size-4 shrink-0"
                            />
                            <span className="min-w-0 truncate text-sm font-medium">
                              {link.name}
                            </span>
                          </div>
                          <p
                            id={sentenceId}
                            className="text-muted-foreground text-xs leading-relaxed wrap-anywhere"
                          >
                            {sentence}
                          </p>
                          {usedBy.length > 0 ? (
                            <p className="text-muted-foreground text-xs wrap-anywhere">
                              Used by {usedBy.join(", ")}
                            </p>
                          ) : null}
                        </div>
                        {onDeleteLink ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              className="text-destructive hover:text-destructive min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                              aria-label={`Delete ${link.name}`}
                              onClick={() => onDeleteLink(link)}
                            >
                              Delete
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </LoadingRegion>
        </section>
      ) : null}

      {showGuardsSection ? (
        <section
          aria-labelledby={guardsHeadingId}
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 xl:min-h-8">
              <h2
                id={guardsHeadingId}
                data-slot="section-title"
                className="text-base font-semibold"
              >
                Checks
              </h2>
              {!isDeskGuards && onAddGuard ? (
                <Button
                  type="button"
                  variant="outline"
                  className="ml-auto min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                  aria-label="Add check"
                  onClick={onAddGuard}
                >
                  <Plus aria-hidden="true" />
                  Check
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground text-xs">
              Stops or warns when a save looks wrong
            </p>
          </div>

          {isDeskGuards ? (
            <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
              <Lock
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="font-medium">Available in Office</span>
            </div>
          ) : (
            <LoadingRegion
              loading={guardsLoading}
              label="Loading checks…"
              skeleton={<CalculatedFieldsSkeleton />}
            >
              {guardsError ? (
                <Alert
                  role="alert"
                  variant="destructive"
                  reference={apiErrorReference(guardsError)}
                  className="flex flex-wrap items-center justify-between gap-3"
                >
                  <span>Checks could not load.</span>
                  {onRetryGuards ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                      onClick={onRetryGuards}
                    >
                      Try again
                    </Button>
                  ) : null}
                </Alert>
              ) : sortedGuards.length === 0 ? (
                <div className="bg-card shadow-card/50 border-border rounded-container flex min-h-14 items-center gap-3 border border-dashed px-4 py-5 text-sm">
                  <ShieldCheck
                    aria-hidden="true"
                    className="text-muted-foreground size-4 shrink-0"
                  />
                  <span className="flex flex-col gap-1">
                    <span className="font-medium">No checks yet</span>
                    <span className="text-muted-foreground text-xs">
                      Add one to stop or warn when a save looks wrong.
                    </span>
                  </span>
                </div>
              ) : (
                <Card className="w-full min-w-0 self-auto overflow-hidden">
                  <ul
                    aria-label={`${moduleName} checks`}
                    className="divide-border flex min-w-0 flex-col divide-y"
                  >
                    {sortedGuards.map((guard) => {
                      const summary = guardSentence(guard, allFields, {
                        omitRefuseLead: true,
                        groups: rulesTargets?.groups,
                      });
                      const summaryId = `${id}-guard-summary-${guard.id}`;
                      const needsRepair = guard.repair !== null;
                      return (
                        <li
                          key={guard.id}
                          aria-describedby={summary ? summaryId : undefined}
                          className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <ShieldCheck
                                aria-hidden="true"
                                className="text-muted-foreground size-4 shrink-0"
                              />
                              <span className="min-w-0 truncate text-sm font-medium">
                                {guard.name}
                              </span>
                              <Badge
                                variant={
                                  guard.severity === "refuse"
                                    ? "destructive"
                                    : "warning"
                                }
                                className="shrink-0"
                              >
                                {guard.severity === "refuse"
                                  ? "Refuse"
                                  : "Warn"}
                              </Badge>
                              {!guard.enabled && !needsRepair ? (
                                <Badge variant="outline" className="shrink-0">
                                  Off
                                </Badge>
                              ) : null}
                              {needsRepair ? (
                                <Badge variant="warning" className="shrink-0">
                                  Needs repair
                                </Badge>
                              ) : null}
                            </div>
                            {summary ? (
                              <p
                                id={summaryId}
                                className="text-muted-foreground text-xs leading-relaxed wrap-anywhere"
                              >
                                {summary}
                              </p>
                            ) : null}
                            {guard.kind === "status_path" && needsRepair ? (
                              <p className="text-warn-text text-xs wrap-anywhere">
                                Status changes are refused until this is fixed.
                              </p>
                            ) : null}
                            {guard.kind !== "status_path" ? (
                              <p className="text-muted-foreground text-xs wrap-anywhere">
                                Shows: &quot;{guard.message}&quot;
                              </p>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {onEditGuard ? (
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                                aria-label={`Edit ${guard.name}`}
                                aria-describedby={
                                  summary ? summaryId : undefined
                                }
                                onClick={() => onEditGuard(guard)}
                              >
                                Edit
                              </Button>
                            ) : null}
                            {onDeleteGuard ? (
                              <Button
                                type="button"
                                variant="ghost"
                                className="text-destructive hover:text-destructive min-h-11 shrink-0 xl:h-8 xl:min-h-8"
                                aria-label={`Delete ${guard.name}`}
                                onClick={() => onDeleteGuard(guard)}
                              >
                                Delete
                              </Button>
                            ) : null}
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
      ) : null}
    </div>
  );

  if (!showRulesSection) {
    return topSections;
  }

  return (
    <div className="flex min-w-0 flex-col gap-6 pb-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
      {topSections}
      <ModuleRulesSection
        moduleName={moduleName}
        allFields={allFields}
        targets={rulesTargets}
        links={rulesLinks ?? linkContext?.links}
        linkedFieldsByModule={rulesLinkedFieldsByModule}
        rules={rules}
        loading={rulesLoading}
        error={rulesError}
        editionRequired={isDeskRules}
        region={region}
        togglingRuleIds={togglingRuleIds}
        toggleErrorByRuleId={ruleToggleErrors}
        onRetry={onRetryRules ?? (() => {})}
        onAdd={(trigger) => onAddRule?.(trigger)}
        onEdit={(rule, trigger) => onEditRule?.(rule, trigger)}
        onDelete={(rule, trigger) => onDeleteRule?.(rule, trigger)}
        onToggleEnabled={(rule, enabled) =>
          onToggleRuleEnabled?.(rule, enabled)
        }
        onViewRuns={(rule, trigger) => onViewRuleRuns?.(rule, trigger)}
      />
    </div>
  );
}

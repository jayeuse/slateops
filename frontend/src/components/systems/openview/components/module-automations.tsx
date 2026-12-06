"use client";

import { useId } from "react";
import { Calculator, Plus } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorReference } from "@/lib/api-errors";

import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { calculatedEditorExpression } from "../domain/calculated-expression";

/** Props for the module Automations view (`ModuleAutomations`). */
export type ModuleAutomationsProps = {
  /** Display name of the current OpenView module. */
  moduleName: string;
  /** Already-filtered calculated fields (`type === "calculated"`) for this module. */
  calculatedFields: readonly OpenViewDataSourceField[];
  /** Full module field catalog used to map `{f:<uuid>}` references to `{Name}`. */
  allFields: readonly OpenViewDataSourceField[];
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
): string {
  const stored =
    typeof field.config.expression === "string" ? field.config.expression : "";
  return stored ? calculatedEditorExpression(stored, allFields) : "";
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
 * Lists the module's calculated fields sorted by field position, with empty,
 * delayed-skeleton loading, and retryable error states.
 */
export function ModuleAutomations({
  moduleName,
  calculatedFields,
  allFields,
  loading,
  error,
  onRetry,
  onAdd,
  onEdit,
  onDelete,
}: ModuleAutomationsProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const sortedFields = [...calculatedFields].sort(
    (a, b) => a.position - b.position,
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section
        aria-labelledby={headingId}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 xl:min-h-8">
          <h2
            id={headingId}
            data-slot="section-title"
            className="text-base font-semibold"
          >
            Calculated fields
          </h2>
          <Button
            type="button"
            variant="outline"
            className="ml-auto min-h-11 shrink-0 xl:h-8 xl:min-h-8"
            aria-label="Add calculated field"
            onClick={onAdd}
          >
            <Plus aria-hidden="true" />
            Calculated field
          </Button>
        </div>

        <LoadingRegion
          loading={loading}
          label="Loading calculated fields…"
          skeleton={<CalculatedFieldsSkeleton />}
        >
          {error ? (
            <Alert
              role="alert"
              variant="destructive"
              reference={apiErrorReference(error)}
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <span>Calculated fields could not load.</span>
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
            <div className="bg-card/50 border-border flex min-h-14 items-center gap-2.5 rounded-[var(--radius)] border border-dashed px-4 py-5 text-sm">
              <Calculator
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="font-medium">No calculated fields yet</span>
            </div>
          ) : (
            <Card className="w-full min-w-0 self-auto overflow-hidden">
              <ul
                aria-label={`${moduleName} calculated fields`}
                className="divide-border flex min-w-0 flex-col divide-y"
              >
                {sortedFields.map((field) => {
                  const formula = editorFormulaFor(field, allFields);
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
                            className="text-muted-foreground truncate font-mono text-xs"
                          >
                            {formula}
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
    </div>
  );
}

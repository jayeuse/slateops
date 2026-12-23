"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { RecordPersonCard } from "./live-record-cards";
import { formatOpenViewFieldValue } from "./live-record-cards";
import {
  getRecordCalculated,
  type RecordCalculatedField,
  type RecordCalculatedLink,
  type RecordCalculatedResponse,
} from "../adapters/record-calculated-api";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  openViewEffectiveFieldType,
  openViewRecordFieldValue,
} from "../domain/record-display";
import type { WorkspaceRegion } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import { CalculatedDetailsSkeleton } from "./openview-skeletons";

function isCalculatedInRepair(
  field: Pick<OpenViewDataSourceField, "type" | "config">,
): boolean {
  return (
    field.type === "calculated" &&
    field.config.repair !== null &&
    field.config.repair !== undefined
  );
}

function linkSummaryWords(
  link: RecordCalculatedLink,
  resultType: OpenViewDataSourceField["type"],
  region: WorkspaceRegion | undefined,
): string {
  const targetLabel = link.linkedModuleName || link.linkName || "records";
  if (link.function === "COUNT") {
    return `${link.linkedCount} linked ${targetLabel}`;
  }
  if (link.function) {
    const countPart = `${link.linkedCount} linked ${targetLabel}`;
    if (link.aggregateValue === null || link.aggregateValue === undefined) {
      return countPart;
    }
    const aggText = formatOpenViewFieldValue(
      link.aggregateValue,
      resultType,
      region,
    );
    return `${link.function} of ${countPart} (${aggText})`;
  }
  return link.linkedCount > 0
    ? `${link.linkName || "Linked records"} (${link.linkedCount} linked)`
    : `${link.linkName || "Linked records"} (none linked)`;
}

/**
 * Formats the formula in words from the server explanation's operands and
 * links (e.g. "Budget 1000000 − SUM of 3 linked Paylist (45000)").
 */
export function formatCalculatedExplanationWords(
  detail: RecordCalculatedField,
  expression: string | null,
  region: WorkspaceRegion | undefined,
): string {
  const effectiveType =
    (detail.resultType as OpenViewDataSourceField["type"]) || "decimal";
  const { operands, links } = detail.explanation;
  if (operands.length === 0 && links.length === 0) return "";

  if (expression) {
    const operandById = new Map(
      operands.map((op) => [op.fieldId.toLowerCase(), op]),
    );
    const linkById = new Map(
      links.map((link) => [link.linkId.toLowerCase(), link]),
    );

    let formatted = expression.replace(
      /\b(SUM|COUNT|MIN|MAX)\(\{l:([0-9a-f-]+)(?::(?:in|out)(?::[0-9a-f-]+)?)?\}\)/gi,
      (whole, _fn, linkId: string) => {
        const link = linkById.get(linkId.toLowerCase());
        return link ? linkSummaryWords(link, effectiveType, region) : whole;
      },
    );
    formatted = formatted.replace(
      /\{l:([0-9a-f-]+):out:[0-9a-f-]+\}/gi,
      (whole, linkId: string) => {
        const link = linkById.get(linkId.toLowerCase());
        return link ? `From ${link.linkName}` : whole;
      },
    );
    formatted = formatted.replace(
      /\{f:([0-9a-f-]+)\}/gi,
      (whole, fid: string) => {
        const op = operandById.get(fid.toLowerCase());
        if (!op) return whole;
        const val = formatOpenViewFieldValue(op.value, "decimal", region);
        return `${op.label} ${val}`;
      },
    );
    if (formatted !== expression) {
      return formatted.replaceAll(" - ", " − ");
    }
  }

  const parts: string[] = [
    ...operands.map(
      (op) =>
        `${op.label} ${formatOpenViewFieldValue(op.value, "decimal", region)}`,
    ),
    ...links.map((link) => linkSummaryWords(link, effectiveType, region)),
  ];
  return parts.join(" · ");
}

export type RecordCalculatedSectionProps = {
  rowPrefix: string;
  headingId: string;
  calculatedFields: readonly OpenViewDataSourceField[];
  hasStoredFields: boolean;
  record: OpenViewRecord;
  region: WorkspaceRegion | undefined;
  details?: RecordCalculatedResponse | null;
  detailsError?: boolean;
  /** The details read is still on its way; its words keep their space. */
  detailsLoading?: boolean;
  onRetryDetails?: () => void;
};

/**
 * Pure presentation of the "Calculated" block on the record details sheet
 * (AC-7, D9). Hidden when the module has no calculated fields.
 */
export function RecordCalculatedSection({
  rowPrefix,
  headingId,
  calculatedFields,
  hasStoredFields,
  record,
  region,
  details = null,
  detailsError = false,
  detailsLoading = false,
  onRetryDetails,
}: RecordCalculatedSectionProps) {
  if (calculatedFields.length === 0) return null;

  const detailsByFieldId = new Map(
    (details?.fields ?? []).map((item) => [item.fieldId, item]),
  );

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 flex-col gap-1",
        hasStoredFields && "border-t pt-4",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          Calculated
        </h3>
        {detailsError && onRetryDetails ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground h-7 px-2 text-xs"
            onClick={onRetryDetails}
            aria-label="Try again: details"
          >
            <AlertCircle aria-hidden="true" className="mr-1 size-3.5" />
            Try again
          </Button>
        ) : null}
      </div>
      <dl className="divide-y">
        {calculatedFields.map((field) => {
          const labelId = `${rowPrefix}-${field.id}-label`;
          const detail = detailsByFieldId.get(field.id);
          const inRepair =
            detail?.state === "needs_repair" || isCalculatedInRepair(field);
          const effectiveValue =
            detail !== undefined
              ? detail.value
              : openViewRecordFieldValue(record, field);
          const effectiveType = openViewEffectiveFieldType(field);
          const storedExpr =
            typeof field.config.expression === "string"
              ? field.config.expression
              : null;
          const words =
            detail && !inRepair
              ? formatCalculatedExplanationWords(detail, storedExpr, region)
              : "";
          const linkedGroups =
            detail && !inRepair
              ? detail.explanation.links.filter(
                  (link) =>
                    link.canReadLinkedModule && link.linkedRecords.length > 0,
                )
              : [];

          return (
            <div
              key={field.id}
              className="grid min-w-0 gap-1 py-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-start sm:gap-4"
            >
              <dt id={labelId} className="text-muted-foreground text-sm">
                {field.name}
              </dt>
              <dd className="flex min-w-0 flex-col gap-1 text-sm wrap-anywhere">
                {inRepair ? (
                  <span className="text-warn-text font-medium">
                    Needs repair
                  </span>
                ) : (
                  <>
                    <div>
                      <RecordPersonCard row={record} field={field} inline>
                        {formatOpenViewFieldValue(
                          effectiveValue,
                          effectiveType,
                          region,
                        )}
                      </RecordPersonCard>
                    </div>
                    {words ? (
                      <p className="text-muted-foreground text-xs tabular-nums">
                        = {words}
                      </p>
                    ) : detailsLoading ? (
                      <CalculatedDetailsSkeleton />
                    ) : null}
                    {linkedGroups.map((link) => (
                      <div key={link.linkId} className="flex flex-col gap-1">
                        <ul
                          aria-label={`${link.linkName} linked records`}
                          className="text-muted-foreground flex flex-col gap-1 pl-3 text-xs"
                        >
                          {link.linkedRecords.map((item) => (
                            <li key={item.id} className="list-disc">
                              {item.title}
                            </li>
                          ))}
                        </ul>
                        {link.linkedCount > link.linkedRecords.length ? (
                          <p className="text-muted-foreground pl-3 text-xs">
                            and {link.linkedCount - link.linkedRecords.length}{" "}
                            more
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/**
 * Fetches `GET /api/records/{id}/calculated` only when the module has at least
 * one calculated field, keeping zero extra requests otherwise.
 */
export function LiveRecordCalculatedSection(
  props: Omit<
    RecordCalculatedSectionProps,
    "details" | "detailsError" | "onRetryDetails"
  >,
) {
  const [retryCount, setRetryCount] = useState(0);
  const query = useQuery({
    queryKey: [
      "openview",
      "record-calculated",
      props.record.id,
      props.record.updatedAt,
      retryCount,
    ],
    queryFn: ({ signal }) => getRecordCalculated(props.record.id, signal),
    enabled: props.calculatedFields.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  return (
    <RecordCalculatedSection
      {...props}
      details={query.data ?? null}
      detailsError={query.isError}
      detailsLoading={query.isPending && !query.data}
      onRetryDetails={() => setRetryCount((count) => count + 1)}
    />
  );
}

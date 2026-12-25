"use client";

import type { ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { PersonCardPopover } from "@/components/person-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  openViewEffectiveFieldType,
  openViewRecordFieldValue,
} from "../domain/record-display";
import {
  formatWorkspaceDate,
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time";
import { cn } from "@/lib/utils";

/**
 * The menu button of one record row or card (N17). On a computer it shows
 * when the pointer or keyboard is on the item; on a phone it always shows at
 * the shared 44px control size.
 */
export function RecordActionsButton({
  label,
  narrow,
  expanded,
  onClick,
}: {
  label: string;
  narrow: boolean;
  expanded: boolean;
  onClick: (opener: HTMLButtonElement) => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-record-actions=""
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        onClick(event.currentTarget);
      }}
      className={cn(
        "relative z-10 shrink-0",
        !narrow &&
          // eslint-disable-next-line slateops/control-height -- It sits inside a list row or card.
          "size-6 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
        narrow && "opacity-100",
        expanded && "opacity-100",
      )}
    >
      <MoreHorizontal aria-hidden="true" />
    </Button>
  );
}

/** The card grid of a size, shared with the loading skeleton. */
export function recordCardGridClass(
  cardSize: "comfortable" | "compact",
): string {
  const columnsClass =
    cardSize === "compact"
      ? "sm:grid-cols-2 xl:grid-cols-4"
      : "sm:grid-cols-2 xl:grid-cols-3";
  return `grid grid-cols-1 ${cardSize === "compact" ? "gap-2 p-2" : "gap-3 p-3"} ${columnsClass}`;
}

/** The card shell of a size, shared with the loading skeleton. */
export function recordCardShellClass(
  cardSize: "comfortable" | "compact",
): string {
  return [
    "bg-popover rounded-concentric flex h-full min-w-0 flex-col border shadow-xs [--r-border:1px] [--r-parent:var(--radius-container)]",
    cardSize === "compact"
      ? "min-h-28 gap-3 p-3 [--r-inset:8px]"
      : "min-h-36 gap-4 p-4 [--r-inset:12px]",
  ].join(" ");
}

type LiveRecordCardsProps = {
  region: WorkspaceRegion | undefined;
  rows: readonly OpenViewRecord[];
  fields: readonly OpenViewDataSourceField[];
  primaryFieldId: string | null;
  secondaryFieldId: string | null;
  cardSize: "comfortable" | "compact";
  wrap: boolean;
  /** The first cards' records when the page just created them (item 6). */
  newRecordIds?: ReadonlySet<string>;
  /** True below 768px, where the card's menu button always shows at 44px. */
  narrow?: boolean;
  /** Opens one card's record menu; absent in standalone previews. */
  onOpenActions?:
    | ((record: OpenViewRecord, index: number, opener: HTMLElement) => void)
    | null;
  /** The record whose menu is open, so its button stays shown. */
  menuRecordId?: string | null;
  onOpenRecord: (recordId: string) => void;
};

/**
 * One reading of a record field value for OpenView lists, cards and the
 * timeline: dates follow the workspace region, booleans read Yes or No, and an
 * empty value shows the caller's fallback.
 */
export function formatOpenViewFieldValue(
  value: unknown,
  type: OpenViewDataSourceField["type"],
  region: WorkspaceRegion | undefined,
  fallback = "—",
): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : fallback;
  if (typeof value !== "string" || !value.trim()) return fallback;
  if (region && type === "date") return formatWorkspaceDate(value, region);
  if (region && type === "datetime") {
    // Stored datetimes without an offset are UTC, as the calendar reads them.
    const instant = /(?:z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`;
    return formatWorkspaceDateTime(instant, region);
  }
  return value;
}

function recordValue(
  row: OpenViewRecord,
  field: OpenViewDataSourceField,
  region: WorkspaceRegion | undefined,
): string {
  return formatOpenViewFieldValue(
    openViewRecordFieldValue(row, field),
    // A calculated value formats as its result type (D6).
    openViewEffectiveFieldType(field),
    region,
  );
}

/** The display label belongs to the authorized row; only its stable USER id is a card target. */
export function RecordPersonCard({
  row,
  field,
  inline = false,
  children,
}: {
  row: OpenViewRecord;
  field: Pick<OpenViewDataSourceField, "id" | "type">;
  /** A table row's person: avatar and name in ink, on one line (OD6). */
  inline?: boolean;
  children: ReactNode;
}) {
  const id = row.data[field.id];
  const label = row.displayValues[field.id];
  return field.type === "user" &&
    typeof id === "string" &&
    typeof label === "string" &&
    label.trim() &&
    label !== "Unavailable user" ? (
    <PersonCardPopover
      personId={id}
      label={label}
      {...(inline
        ? {
            decoration: "none" as const,
            className:
              "text-foreground max-w-full xl:min-h-8 [&>span]:truncate",
          }
        : {})}
    />
  ) : (
    <>{children}</>
  );
}

function updatedDate(
  value: string,
  region: WorkspaceRegion | undefined,
): string {
  return region ? formatWorkspaceDate(value, region) : "Date unavailable";
}

export function LiveRecordCards({
  region,
  rows,
  fields,
  primaryFieldId,
  secondaryFieldId,
  cardSize,
  wrap,
  newRecordIds,
  narrow = false,
  onOpenActions = null,
  menuRecordId = null,
  onOpenRecord,
}: LiveRecordCardsProps) {
  const primaryField =
    fields.find((field) => field.id === primaryFieldId) ?? fields[0];
  const secondaryField = fields.find(
    (field) => field.id === secondaryFieldId && field.id !== primaryField?.id,
  );
  const detailFields = fields.filter(
    (field) => field.id !== primaryField?.id && field.id !== secondaryField?.id,
  );

  return (
    <ul aria-label="Grid records" className={recordCardGridClass(cardSize)}>
      {rows.map((row, index) => {
        const primaryValue = primaryField
          ? formatOpenViewFieldValue(
              openViewRecordFieldValue(row, primaryField),
              openViewEffectiveFieldType(primaryField),
              region,
              "Untitled record",
            )
          : "Untitled record";
        const title = (
          <h3
            id={`openview-card-title-${row.id}`}
            data-record-field={primaryField?.id}
            className="font-semibold"
          >
            <button
              type="button"
              aria-label={`Open record: ${primaryValue}`}
              className="text-primary focus-visible:ring-ring min-h-11 max-w-full min-w-11 text-left underline-offset-4 hover:underline focus-visible:ring-2"
              onClick={() => onOpenRecord(row.id)}
            >
              <span
                className={
                  wrap
                    ? "block break-words whitespace-normal"
                    : "block truncate"
                }
              >
                {primaryField?.type === "user" ? "Open record" : primaryValue}
              </span>
            </button>
          </h3>
        );
        const header = (
          <>
            {newRecordIds?.has(row.id) ? (
              // Item 6: only a new card puts its tag beside the title.
              <div className="flex min-w-0 items-center gap-2 [&>h3]:min-w-0">
                {title}
                <NewRecordTag />
              </div>
            ) : (
              title
            )}
            {primaryField?.type === "user" ? (
              <RecordPersonCard row={row} field={primaryField}>
                {primaryValue}
              </RecordPersonCard>
            ) : null}
            {secondaryField ? (
              <p
                data-record-field={secondaryField.id}
                className={`text-muted-foreground mt-1 text-sm ${wrap ? "break-words" : "truncate whitespace-nowrap"}`}
              >
                {secondaryField.name}:{" "}
                <RecordPersonCard row={row} field={secondaryField}>
                  {recordValue(row, secondaryField, region)}
                </RecordPersonCard>
              </p>
            ) : null}
          </>
        );
        return (
          <li key={row.id} data-record-id={row.id} className="min-w-0">
            <article
              aria-labelledby={`openview-card-title-${row.id}`}
              className={cn(recordCardShellClass(cardSize), "group")}
            >
              {onOpenActions ? (
                <header className="flex min-w-0 items-start gap-2">
                  <div className="min-w-0 flex-1">{header}</div>
                  <RecordActionsButton
                    label={`Record ${index + 1} actions`}
                    narrow={narrow}
                    expanded={menuRecordId === row.id}
                    onClick={(opener) => onOpenActions(row, index, opener)}
                  />
                </header>
              ) : (
                <header className="min-w-0">{header}</header>
              )}
              {detailFields.length > 0 ? (
                <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-3 text-sm">
                  {detailFields.map((field) => (
                    <div
                      key={field.id}
                      data-record-field={field.id}
                      className="min-w-0"
                    >
                      <dt
                        className={
                          wrap
                            ? "text-muted-foreground break-words"
                            : "text-muted-foreground truncate"
                        }
                      >
                        {field.name}
                      </dt>
                      <dd
                        className={
                          wrap ? "break-words" : "truncate whitespace-nowrap"
                        }
                      >
                        <RecordPersonCard row={row} field={field}>
                          {recordValue(row, field, region)}
                        </RecordPersonCard>
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <p className="text-muted-foreground mt-auto text-xs">
                Updated{" "}
                <time dateTime={row.updatedAt}>
                  {updatedDate(row.updatedAt, region)}
                </time>
              </p>
            </article>
          </li>
        );
      })}
    </ul>
  );
}

/** The tag after a just-created record's title (item 6). */
export function NewRecordTag() {
  return (
    <Badge variant="outline" className="shrink-0">
      New
    </Badge>
  );
}

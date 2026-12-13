"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { SampleRow } from "../domain/builder-sample";

/**
 * The record a builder works on, shown field by field. While `onPick` is set
 * every row is a button that says "this one" (pick by pointing); a static ring
 * and a dimmed rest mark that it is waiting. `invalidFieldIds` rows cannot be
 * chosen for the current step. The banner slot shows what a person would see
 * on a real record.
 */
export function SampleRecord({
  rows,
  live,
  banner,
  onPick,
  pickLabel,
  invalidFieldIds,
  selectedFieldIds = [],
}: {
  rows: readonly SampleRow[];
  /** True when the rows come from a real record rather than made-up values. */
  live: boolean;
  banner?: ReactNode;
  onPick?: (fieldId: string) => void;
  pickLabel?: string;
  invalidFieldIds?: ReadonlySet<string>;
  selectedFieldIds?: readonly string[];
}) {
  const picking = onPick !== undefined;
  return (
    <section
      aria-label="Sample record"
      className="bg-popover rounded-container flex flex-col gap-2 border p-3 shadow-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Sample record</h3>
        <span className="text-muted-foreground text-xs">
          {live ? "First record on this page" : "Example values"}
        </span>
      </div>
      {banner}
      {picking && pickLabel ? (
        <p className="text-action-text text-xs font-medium" role="status">
          {pickLabel}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {rows.map((row) => {
          const invalid = invalidFieldIds?.has(row.fieldId) ?? false;
          const selected = selectedFieldIds.includes(row.fieldId);
          const content = (
            <>
              <span className="text-muted-foreground min-w-0 truncate text-xs">
                {row.name}
              </span>
              <span className="min-w-0 truncate text-sm font-medium">
                {row.text}
              </span>
            </>
          );
          const base =
            "flex min-h-9 w-full items-center justify-between gap-3 rounded-sm px-2 py-1 text-left";
          return (
            <li key={row.fieldId}>
              {picking && !invalid ? (
                <button
                  type="button"
                  aria-label={`${row.name}, ${row.text}`}
                  className={cn(
                    base,
                    "ring-action-text/60 hover:bg-action-tint min-h-11 ring-1 xl:min-h-9",
                    selected && "bg-action-tint ring-2",
                  )}
                  onClick={() => onPick(row.fieldId)}
                >
                  {content}
                </button>
              ) : (
                <div
                  className={cn(
                    base,
                    selected && "bg-action-tint",
                    picking && invalid && "opacity-40",
                  )}
                >
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

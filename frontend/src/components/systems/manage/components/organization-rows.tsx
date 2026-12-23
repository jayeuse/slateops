"use client";

import { useId, type ReactNode } from "react";

import { rowGrid } from "@/components/ui/settings-row";
import { cn } from "@/lib/utils";

/**
 * The settings in two columns once their panel is 46rem wide (container
 * `org`): `left` and `right` keep their reading order, each column drops its
 * last rule, and a rule runs between them. A narrower panel stacks them.
 */
export function SettingsColumns({
  left,
  right,
  ruled,
}: {
  left: ReactNode;
  right: ReactNode;
  /** A rule under both columns, when a block follows them. */
  ruled: boolean;
}) {
  const column = "min-w-0 @min-[46rem]/org:[&>*:last-child]:border-b-0";
  return (
    <div
      className={cn(
        "border-border min-w-0 @min-[46rem]/org:grid @min-[46rem]/org:grid-cols-2 @min-[46rem]/org:[--row-label:7.5rem]",
        ruled && "@min-[46rem]/org:border-b",
      )}
    >
      <div className={cn(column, "@min-[46rem]/org:pr-6")}>{left}</div>
      <div
        className={cn(
          column,
          "border-border @min-[46rem]/org:border-l @min-[46rem]/org:pl-6",
        )}
      >
        {right}
      </div>
    </div>
  );
}

/** One named group of rows (Identity, Region, Look), divided by a rule. */
export function SettingsGroup({
  title,
  hint,
  children,
  className,
}: {
  title: string;
  /** One short line beside the title; the group's only helper text. */
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={cn("border-border min-w-0 border-b py-5", className)}
    >
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        {hint ? <p className="text-muted-foreground text-sm">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** The reader's rows: the same grid as text (The Read-Only Is Text Rule). */
export function ReaderRows({ children }: { children: ReactNode }) {
  return <dl className="grid min-w-0 gap-3 md:gap-1">{children}</dl>;
}

export function ReaderRow({
  label,
  children,
}: {
  label: string;
  /** Empty reads "Not set". */
  children?: ReactNode;
}) {
  const empty =
    children === undefined ||
    children === null ||
    (typeof children === "string" && !children.trim());
  return (
    <div className={cn(rowGrid, "gap-1 md:min-h-9 md:items-center")}>
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm break-words whitespace-pre-line",
          empty && "text-muted-foreground",
        )}
      >
        {empty ? "Not set" : children}
      </dd>
    </div>
  );
}

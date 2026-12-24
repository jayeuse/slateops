"use client";

import { useId, type ReactNode } from "react";

import { ErrorReference } from "@/components/ui/error-reference";
import { FieldErrorText } from "@/components/ui/field";
import { cn } from "@/lib/utils";

/**
 * Label-left rows shared by Account settings and Manage › Organization (MD4):
 * from 768px a muted label column (`--row-label`, 10rem by default; Manage
 * narrows it in its two-column panel) and the value on the right, level with
 * the first control line (44px below 1280px, 32px from it). Phones stack the
 * label above.
 */
export const rowGrid =
  "grid min-w-0 gap-2 md:grid-cols-[var(--row-label,10rem)_minmax(0,1fr)] md:gap-x-4";
const labelText =
  "text-sm md:text-muted-foreground md:flex md:min-h-11 md:items-center xl:min-h-8";

/**
 * A row. With `htmlFor` the label is a real `<label for>`; without it (a
 * fact with an action, a group of controls) the label is text that names the
 * row's group. A render-function child receives that label's id so a control
 * such as a slider can point `aria-labelledby` at it.
 */
export function SettingsRow({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode | ((labelId: string) => ReactNode);
  className?: string;
}) {
  const labelId = useId();
  return (
    <div
      className={cn(rowGrid, "py-1 md:items-start", className)}
      role={htmlFor ? undefined : "group"}
      aria-labelledby={htmlFor ? undefined : labelId}
    >
      {htmlFor ? (
        <label htmlFor={htmlFor} className={labelText}>
          {label}
        </label>
      ) : (
        <span id={labelId} className={labelText}>
          {label}
        </span>
      )}
      <div className="grid min-w-0 gap-2">
        {typeof children === "function" ? children(labelId) : children}
      </div>
    </div>
  );
}

export function RowNote({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="text-muted-foreground text-xs">
      {children}
    </p>
  );
}

export function RowError({
  id,
  children,
  reference,
}: {
  id: string;
  children?: string;
  /** A failed request's ID, under the line (D1.4); a field check has none. */
  reference?: string;
}) {
  if (!children) return null;
  return (
    <>
      <FieldErrorText id={id}>{children}</FieldErrorText>
      <ErrorReference id={reference} />
    </>
  );
}

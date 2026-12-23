"use client";
import { Field as FieldPrimitive } from "@base-ui/react/field";
import { AlertCircle } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
export function Field({
  className,
  ...props
}: Omit<ComponentProps<typeof FieldPrimitive.Root>, "className"> & {
  className?: string;
}) {
  return (
    <FieldPrimitive.Root
      className={cn("flex flex-col gap-2 data-disabled:opacity-50", className)}
      {...props}
    />
  );
}
export const FieldControl = FieldPrimitive.Control;
export function FieldLabel({
  className,
  ...props
}: Omit<ComponentProps<typeof FieldPrimitive.Label>, "className"> & {
  className?: string;
}) {
  return (
    <FieldPrimitive.Label
      data-slot="field-label"
      className={cn("text-sm font-medium", className)}
      {...props}
    />
  );
}
export function FieldDescription({
  className,
  ...props
}: Omit<ComponentProps<typeof FieldPrimitive.Description>, "className"> & {
  className?: string;
}) {
  return (
    <FieldPrimitive.Description
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}
// One look for an error under a control (DESIGN.md, Field errors).
const errorLook = "text-danger-text flex items-start gap-2 text-xs";

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <>
      <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{children}</span>
    </>
  );
}

/**
 * The error under a control that has no `Field` root. Give it an `id` and
 * point the control's `aria-describedby` at it.
 */
export function FieldErrorText({
  id,
  quiet = false,
  className,
  children,
}: {
  id?: string;
  /** Something else announces it, for example a summary of the form. */
  quiet?: boolean;
  /** Its place in a layout, never its look. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role={quiet ? undefined : "alert"}
      className={cn(errorLook, className)}
    >
      <ErrorLine>{children}</ErrorLine>
    </p>
  );
}

/** The error of a `Field` root, which connects it to a `FieldControl`. */
export function FieldError({
  className,
  children,
  errors,
  role = "alert",
  ...props
}: Omit<ComponentProps<typeof FieldPrimitive.Error>, "className"> & {
  className?: string;
  errors?: ({ message?: string } | undefined)[];
}) {
  const messages = [
    ...new Set(errors?.map((error) => error?.message).filter(Boolean)),
  ];
  const content = children ?? messages.join(" ");
  if (!content) return null;
  return (
    <FieldPrimitive.Error
      match
      role={role}
      className={cn(errorLook, className)}
      {...props}
    >
      <ErrorLine>{content}</ErrorLine>
    </FieldPrimitive.Error>
  );
}
export function FieldGroup({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-5", className)} {...props} />;
}
export function FieldSet({ className, ...props }: ComponentProps<"fieldset">) {
  return (
    <fieldset className={cn("flex flex-col gap-4", className)} {...props} />
  );
}
export function FieldLegend({ className, ...props }: ComponentProps<"legend">) {
  return (
    <legend className={cn("mb-2 text-sm font-medium", className)} {...props} />
  );
}

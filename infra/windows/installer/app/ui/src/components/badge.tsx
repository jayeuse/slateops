import type { ReactNode } from "react";

export type BadgeVariant = "default" | "secondary" | "success" | "warning" | "destructive" | "outline";

const VARIANTS: Record<BadgeVariant, string> = {
  default: "bg-accent font-semibold shadow-[inset_0_0_0_1px_var(--rule-strong)]",
  secondary: "bg-secondary",
  success: "bg-flow-tint text-flow-text font-semibold shadow-[inset_0_0_0_1px_var(--flow-rule)]",
  warning: "bg-warn-tint text-warn-text font-semibold shadow-[inset_0_0_0_1px_var(--warn-rule)]",
  destructive:
    "bg-danger-tint text-danger-text font-semibold shadow-[inset_0_0_0_1px_var(--danger-rule)]",
  outline: "border border-border text-muted-foreground",
};

/** Slate badge (R3): status is a word, never color alone. */
export function StatusBadge({
  variant = "default",
  children,
  className = "",
}: {
  variant?: BadgeVariant;
  children: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </span>
  );
}

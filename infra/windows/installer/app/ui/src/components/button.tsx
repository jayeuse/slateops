import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "default" | "sm";
  pending?: boolean;
  pendingLabel?: string;
  children: ReactNode;
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-primary text-primary-foreground shadow-xs hover:bg-[color-mix(in_srgb,var(--primary)_86%,var(--ink))]",
  secondary: "bg-secondary text-secondary-foreground hover:over-tint-hover",
  ghost: "hover:bg-tint-hover",
  danger:
    "bg-destructive text-destructive-foreground shadow-xs hover:bg-[color-mix(in_srgb,var(--destructive)_86%,var(--ink))]",
};

/**
 * Slate button (R3 section 3). 36px default, 32px small, 8px radius, 600
 * weight. A pending button keeps its width via an invisible label grid.
 */
export function Button({
  variant = "primary",
  size = "default",
  pending = false,
  pendingLabel,
  children,
  disabled,
  className = "",
  type = "button",
  ...rest
}: ButtonProps): ReactNode {
  const height = size === "sm" ? "h-8 px-3 text-xs" : "h-9 px-4 text-sm";
  return (
    <button
      type={type}
      disabled={disabled === true || pending}
      aria-busy={pending}
      data-variant={variant}
      className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 ${VARIANTS[variant]} ${height} ${className}`}
      {...rest}
    >
      {pending && pendingLabel !== undefined ? (
        <span className="grid">
          <span className="invisible col-start-1 row-start-1">{pendingLabel}</span>
          <span className="col-start-1 row-start-1">{pendingLabel}</span>
        </span>
      ) : (
        children
      )}
    </button>
  );
}

import type { InputHTMLAttributes, ReactNode } from "react";

/** Slate checkbox (R3): 16px box, 4px radius, primary fill when checked. */
export function Checkbox({
  label,
  className = "",
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }): ReactNode {
  return (
    <label className={`flex cursor-pointer items-start gap-2 text-sm ${className}`}>
      <input
        type="checkbox"
        className="mt-1 size-4 shrink-0 cursor-pointer rounded-[4px] border-input accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        {...rest}
      />
      <span>{label}</span>
    </label>
  );
}

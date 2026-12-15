import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { label as stripAccessKey, msg } from "../copy";

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
  /** Shows a Show/Hide toggle on the label line; for passwords only. */
  showToggle?: boolean;
}

/**
 * Slate field (R3): label + 40px input + optional hint + error under the
 * field. The secret stays in component state; the screen clears it after
 * secret.set (PROTOCOL.md section 4).
 */
export function Field({
  label: rawLabel,
  error,
  hint,
  showToggle = false,
  id,
  type,
  className = "",
  ...rest
}: FieldProps): ReactNode {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const errorId = `${fieldId}-error`;
  const text = stripAccessKey(rawLabel);
  const [shown, setShown] = useState(false);
  const inputType = showToggle ? (shown ? "text" : "password") : (type ?? "text");
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={fieldId} className="text-sm font-medium">
          {text}
        </label>
        {showToggle ? (
          <button
            type="button"
            onClick={() => {
              setShown((v) => !v);
            }}
            className="h-8 rounded-lg px-2 text-sm font-semibold text-action-text hover:bg-tint-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            aria-pressed={shown}
          >
            {shown ? "Hide" : msg("s08_show")}
          </button>
        ) : null}
      </div>
      <input
        id={fieldId}
        type={inputType}
        aria-invalid={error !== undefined && error !== ""}
        aria-describedby={error !== undefined && error !== "" ? errorId : undefined}
        className={`h-10 w-full rounded-lg border border-input bg-card px-3 text-base text-[color:var(--data-ink)] md:text-sm focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring aria-[invalid=true]:border-destructive disabled:transparent disabled:opacity-50 ${className}`}
        {...rest}
      />
      {error !== undefined && error !== "" ? (
        <p id={errorId} role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      ) : hint !== undefined && hint !== "" ? (
        <p className="text-sm text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

export interface RuleCheck {
  label: string;
  met: boolean;
}

/** Live password rule checklist under the password row. */
export function RuleChecklist({ rules }: { rules: RuleCheck[] }): ReactNode {
  return (
    <ul className="flex flex-col gap-1 xl:col-span-2" aria-label="Password rules">
      {rules.map((rule) => (
        <li
          key={rule.label}
          className={`flex items-center gap-2 text-sm ${rule.met ? "text-flow-text" : "text-muted-foreground"}`}
        >
          <span aria-hidden className="inline-flex size-4 items-center justify-center rounded-[4px] border border-input">
            {rule.met ? "✓" : ""}
          </span>
          {rule.label}
        </li>
      ))}
    </ul>
  );
}

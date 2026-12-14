import type { ReactNode } from "react";
import { msg } from "../copy";

export interface RadioOption {
  value: string;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  disabledReason?: string;
  recommended?: boolean;
}

/**
 * Slate radio card (R3): bordered card at least 44px tall, 6px radius, 12px
 * padding, title + one-line description, check at the right. Selected takes
 * the action edge + tint fill + action ink.
 */
export function RadioCard({ options, name, onChange }: { options: RadioOption[]; name: string; onChange: (value: string) => void }): ReactNode {
  return (
    <div role="radiogroup" aria-label={name} className="flex flex-col gap-2">
      {options.map((option) => {
        const selected = option.checked;
        return (
          <label
            key={option.value}
            className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border p-3 ${
              selected
                ? "border-primary bg-action-tint text-action-text"
                : "border-border bg-card hover:bg-muted"
            } ${option.disabled === true ? "cursor-not-allowed opacity-60" : ""}`}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={selected}
              disabled={option.disabled}
              onChange={() => {
                onChange(option.value);
              }}
              className="sr-only"
            />
            <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${selected ? "border-primary" : "border-input"}`}>
              {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-semibold">
                {option.title}
                {option.recommended === true ? (
                  <span className="ml-2 text-xs font-medium text-muted-foreground">({msg("s02_recommended")})</span>
                ) : null}
              </span>
              <span className={`text-sm ${selected ? "" : "text-muted-foreground"}`}>{option.description}</span>
              {option.disabled === true && option.disabledReason !== undefined ? (
                <span className="text-xs text-muted-foreground">{option.disabledReason}</span>
              ) : null}
            </span>
            <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center text-sm font-semibold ${selected ? "text-action-text" : "text-transparent"}`}>
              ✓
            </span>
          </label>
        );
      })}
    </div>
  );
}

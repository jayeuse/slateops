"use client";

import { FieldErrorText } from "@/components/ui/field";
import { useId, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import type {
  TemplateChipItem,
  TemplateValidationResult,
} from "../domain/rule-words";
import {} from "./condition-rows";

export type TemplateTextInputProps = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  ownChips: readonly TemplateChipItem[];
  linkedChips?: readonly TemplateChipItem[];
  maxLength: number;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  recordless?: boolean;
  validation?: TemplateValidationResult;
  error?: string | null;
  textareaRef?: (node: HTMLTextAreaElement | null) => void;
};

const CHIP_BUTTON_CLASS =
  "bg-accent hover:over-tint-hover focus-visible:outline-ring min-h-11 min-w-11 rounded-sm px-3 text-xs outline-offset-1 focus-visible:outline-2 xl:min-h-6 xl:min-w-0 xl:px-2";

const SHARED_TEXTAREA_CLASS =
  "col-start-1 row-start-1 w-full rounded-lg border px-3 py-2 text-base break-words whitespace-pre-wrap md:text-sm";

/** Highlights unknown or invalid `{...}` template tokens in the underlay. */
function markedTemplate(
  text: string,
  invalidTokens: readonly string[],
): ReactNode[] {
  if (invalidTokens.length === 0) return [text, "\n"];
  const wanted = new Set(
    invalidTokens.map((token) => token.trim().toLowerCase()),
  );
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    if (!wanted.has(match[1].trim().toLowerCase())) continue;
    const start = match.index ?? 0;
    parts.push(text.slice(last, start));
    parts.push(
      <mark
        key={start}
        className="bg-danger-tint text-danger-text rounded-[2px]"
      >
        {match[0]}
      </mark>,
    );
    last = start + match[0].length;
  }
  parts.push(text.slice(last), "\n");
  return parts;
}

/**
 * Plain-text template textarea with `{Field}` / `{Link → Field}` insert chips
 * and live token validation (spec 4.7, 7.2).
 */
export function TemplateTextInput({
  label,
  value,
  onChange,
  ownChips,
  linkedChips = [],
  maxLength,
  rows = 3,
  placeholder,
  disabled = false,
  recordless = false,
  validation,
  error,
  textareaRef,
}: TemplateTextInputProps) {
  const id = useId();
  const inputId = `${id}-template`;
  const errorId = `${id}-template-error`;
  const area = useRef<HTMLTextAreaElement | null>(null);

  const assignRef = (node: HTMLTextAreaElement | null) => {
    area.current = node;
    textareaRef?.(node);
  };

  const insert = (snippet: string) => {
    if (disabled) return;
    const field = area.current;
    const start = field?.selectionStart ?? value.length;
    const end = field?.selectionEnd ?? value.length;
    const next = (value.slice(0, start) + snippet + value.slice(end)).slice(
      0,
      maxLength,
    );
    onChange(next);
    const caret = Math.min(start + snippet.length, maxLength);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  };

  const liveError =
    validation && !validation.ok ? (validation.message ?? null) : null;
  const displayError = error ?? liveError;
  const hasInvalid = Boolean(displayError);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-medium">
          {label}
        </label>
        <span className="text-muted-foreground text-xs tabular-nums">
          {value.length}/{maxLength}
        </span>
      </div>
      <div className="grid">
        <div
          aria-hidden="true"
          className={cn(
            SHARED_TEXTAREA_CLASS,
            rows <= 2 ? "min-h-12" : "min-h-16",
            "border-transparent text-transparent",
          )}
        >
          {markedTemplate(value, validation?.invalidTokens ?? [])}
        </div>
        <textarea
          ref={assignRef}
          id={inputId}
          rows={rows}
          maxLength={maxLength}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={hasInvalid ? true : undefined}
          aria-describedby={displayError ? errorId : undefined}
          onChange={(event) => onChange(event.target.value)}
          className={cn(
            SHARED_TEXTAREA_CLASS,
            rows <= 2 ? "min-h-12" : "min-h-16",
            "border-input placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-ring aria-invalid:border-destructive relative resize-y bg-transparent text-[color:var(--data-ink)] focus-visible:outline-2 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50",
          )}
        />
      </div>
      {displayError ? (
        <FieldErrorText id={errorId}>{displayError}</FieldErrorText>
      ) : null}
      {!recordless && ownChips.length > 0 ? (
        <div
          role="group"
          aria-label="Insert a field"
          className="flex flex-wrap gap-1"
        >
          {ownChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              disabled={disabled}
              className={CHIP_BUTTON_CLASS}
              onClick={() => insert(chip.snippet)}
            >
              {chip.snippet}
            </button>
          ))}
        </div>
      ) : null}
      {!recordless && linkedChips.length > 0 ? (
        <div
          role="group"
          aria-label="Linked record fields"
          className="flex flex-wrap items-center gap-1"
        >
          <span className="text-muted-foreground w-full text-xs">
            Linked record fields
          </span>
          {linkedChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              disabled={disabled}
              className={CHIP_BUTTON_CLASS}
              onClick={() => insert(chip.snippet)}
            >
              {chip.snippet}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { AlertCircle } from "lucide-react";

import { cn } from "@/lib/utils";

export type ExpressionInsertable = {
  id?: string;
  label: string;
  snippet: string;
  replace?: boolean;
};

export type ExpressionEditorProps = {
  text: string;
  onChange: (next: string) => void;
  markedNames: readonly string[];
  insertables: readonly ExpressionInsertable[];
  linkedInsertables?: readonly ExpressionInsertable[];
  functions: readonly string[];
  result: ReactNode;
  refusal: string | null;
  invalid: boolean;
  label?: string;
  placeholder?: string;
  insertablesLabel?: string;
  linkedInsertablesLabel?: string;
  insertablesFallback?: ReactNode;
  warnings?: ReactNode;
  onTextareaMount?: (node: HTMLTextAreaElement | null) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
};

const CHIP_BUTTON_CLASS =
  "bg-muted hover:bg-accent focus-visible:outline-ring min-h-11 min-w-11 rounded-sm px-3 text-xs outline-offset-1 focus-visible:outline-2 xl:min-h-6 xl:min-w-0 xl:px-2";

const SHARED_TEXTAREA_CLASS =
  "font-mono col-start-1 row-start-1 w-full min-h-16 rounded-[var(--radius)] border px-3 py-2 text-base break-words whitespace-pre-wrap md:text-sm";

/** The typed text with the named tokens marked, for the layer under it. */
function marked(text: string, names: readonly string[]): ReactNode[] {
  if (names.length === 0) return [text, "\n"];
  const wanted = new Set(names.map((name) => name.trim().toLowerCase()));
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

const ZERO_ARG_FUNCTIONS: ReadonlySet<string> = new Set(["TODAY"]);

/**
 * Computes the next expression text and caret position when inserting a field,
 * link chip, or function chip (`TODAY` inserts `TODAY()` with the caret after
 * `)` so tapping it inside `DAYS()` never traps arguments inside `TODAY()`).
 */
export function insertExpressionChip(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  snippet: string,
  options: { call: boolean; replace?: boolean },
): { text: string; caret: number } {
  if (options.replace && !options.call) {
    return { text: snippet, caret: snippet.length };
  }
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  const chosen = text.slice(start, end);
  const zeroArg = options.call && ZERO_ARG_FUNCTIONS.has(snippet.toUpperCase());
  const piece = options.call
    ? zeroArg
      ? `${snippet}()`
      : `${snippet}(${chosen})`
    : snippet;
  const next = text.slice(0, start) + piece + text.slice(end);
  const caret =
    options.call && !zeroArg
      ? start + snippet.length + 1 + chosen.length
      : start + piece.length;
  return { text: next, caret };
}

/**
 * Shared expression textarea with synchronized mark highlights, live result/refusal
 * slots, and touch-sized insert chips for operands and functions.
 */
export function ExpressionEditor({
  text,
  onChange,
  markedNames,
  insertables,
  linkedInsertables = [],
  functions,
  result,
  refusal,
  invalid,
  label = "Expression",
  placeholder = "{Quiz 1} + {Quiz 2}",
  insertablesLabel = "Insert a field",
  linkedInsertablesLabel = "Linked records",
  insertablesFallback,
  warnings,
  onTextareaMount,
  onKeyDown,
}: ExpressionEditorProps) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement | null>(null);

  const assignTextareaRef = (node: HTMLTextAreaElement | null) => {
    area.current = node;
    onTextareaMount?.(node);
  };

  const insert = (snippet: string, call: boolean, replace = false) => {
    const field = area.current;
    const start = field?.selectionStart ?? text.length;
    const end = field?.selectionEnd ?? text.length;
    const { text: next, caret } = insertExpressionChip(
      text,
      start,
      end,
      snippet,
      { call, replace },
    );
    onChange(next);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  };

  const hasInvalid = invalid || Boolean(refusal);
  const describedBy = refusal ? `${id}-result ${id}-refusal` : `${id}-result`;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-expression`} className="text-xs font-medium">
        {label}
      </label>
      <div className="grid">
        <div
          aria-hidden="true"
          className={cn(
            SHARED_TEXTAREA_CLASS,
            "border-transparent text-transparent",
          )}
        >
          {marked(text, markedNames)}
        </div>
        <textarea
          ref={assignTextareaRef}
          id={`${id}-expression`}
          spellCheck={false}
          autoComplete="off"
          maxLength={1000}
          rows={3}
          value={text}
          placeholder={placeholder}
          aria-invalid={hasInvalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className={cn(
            SHARED_TEXTAREA_CLASS,
            "border-input placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-ring aria-invalid:border-destructive relative resize-none bg-transparent text-[color:var(--data-ink)] focus-visible:outline-2 focus-visible:outline-offset-1",
          )}
        />
      </div>
      <p id={`${id}-result`} aria-live="polite" className="text-xs">
        {result}
      </p>
      {warnings ?? null}
      {refusal ? (
        <p
          id={`${id}-refusal`}
          role="alert"
          className="text-danger-text flex items-start gap-1.5 text-xs"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span>{refusal}</span>
        </p>
      ) : null}
      {insertables.length > 0 ? (
        <div
          role="group"
          aria-label={insertablesLabel}
          className="flex flex-wrap gap-1"
        >
          {insertables.map((item) => (
            <button
              key={item.id ?? item.snippet}
              type="button"
              className={CHIP_BUTTON_CLASS}
              onClick={() => insert(item.snippet, false, item.replace)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : (
        (insertablesFallback ?? null)
      )}
      {linkedInsertables.length > 0 ? (
        <div
          role="group"
          aria-label={linkedInsertablesLabel}
          className="flex flex-wrap items-center gap-1"
        >
          <span className="text-muted-foreground w-full text-xs">
            {linkedInsertablesLabel}
          </span>
          {linkedInsertables.map((item) => (
            <button
              key={item.id ?? item.snippet}
              type="button"
              className={CHIP_BUTTON_CLASS}
              onClick={() => insert(item.snippet, false, item.replace)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
      <div
        role="group"
        aria-label="Insert a function"
        className="flex flex-wrap gap-1"
      >
        {functions.map((name) => (
          <button
            key={name}
            type="button"
            className={cn(CHIP_BUTTON_CLASS, "font-mono")}
            onClick={() => insert(name, true)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

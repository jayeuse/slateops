"use client";

import { AlertCircle, AlertTriangle } from "lucide-react";

import { cn } from "@/lib/utils";
import type { GuardSeverity } from "../adapters/guards-api";
import type { SentencePart } from "../domain/guard-words";

const PLACEHOLDER_MESSAGE = "Your message appears here";

/**
 * Renders a plain-language sentence with bolded names/values and dashed
 * underline on missing parts (matching Sandbox `TriggerSentence`).
 */
export function SentencePartsText({
  id,
  parts,
  className,
  as = "p",
}: {
  id?: string;
  parts: readonly SentencePart[];
  className?: string;
  as?: "p" | "span";
}) {
  const Tag = as;
  return (
    <Tag
      id={id}
      className={cn("text-muted-foreground text-sm leading-relaxed", className)}
    >
      {parts.map((part, index) => (
        <span
          key={index}
          className={
            part.kind === "name"
              ? "text-foreground font-semibold"
              : part.kind === "missing"
                ? "text-warn-text underline decoration-dashed underline-offset-4"
                : undefined
          }
        >
          {part.text}
        </span>
      ))}
    </Tag>
  );
}

/**
 * Static preview of how a guard's message appears on record save (`Alert`
 * destructive treatment for `refuse`; `RecordGuardWarnings` treatment for
 * `warn`), without live-region `role` attributes so it never steals announcements.
 */
export function GuardMessagePreview({
  severity,
  message,
}: {
  severity: GuardSeverity;
  message: string;
}) {
  const trimmed = message.trim();
  const isPlaceholder = trimmed.length === 0;
  const displayText = isPlaceholder ? PLACEHOLDER_MESSAGE : trimmed;
  const warn = severity === "warn";
  const Icon = warn ? AlertTriangle : AlertCircle;

  // Both outcomes share one shape (size, padding, icon, tone) so a stop and a
  // warning read as the same kind of message in two colours.
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-[var(--radius)] border px-3 py-2.5 text-sm",
        warn
          ? "bg-warn-tint text-warn-text border-[color:var(--warn-rule)]"
          : "bg-danger-tint text-danger-text border-[color:var(--danger-rule)]",
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {warn ? "Warning: " : null}
        <span className={isPlaceholder ? "opacity-75" : undefined}>
          {displayText}
        </span>
      </span>
    </p>
  );
}

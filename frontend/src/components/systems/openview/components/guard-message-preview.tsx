"use client";

import { AlertCircle, AlertTriangle } from "lucide-react";

import { Alert } from "@/components/ui/alert";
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

  if (severity === "warn") {
    return (
      <p className="bg-warn-tint text-warn-text flex items-start gap-2 rounded-[var(--radius)] border border-[color:var(--warn-rule)] px-3 py-2 text-xs">
        <AlertTriangle
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0"
        />
        <span className="min-w-0 wrap-anywhere">
          Warning:{" "}
          <span className={isPlaceholder ? "opacity-75" : undefined}>
            {displayText}
          </span>
        </span>
      </p>
    );
  }

  return (
    <Alert
      role={undefined}
      variant="destructive"
      className="flex items-start gap-2 px-3 py-2.5 text-sm wrap-anywhere"
    >
      <AlertCircle
        aria-hidden="true"
        className="text-danger-text mt-0.5 size-4 shrink-0"
      />
      <span className={cn("min-w-0", isPlaceholder ? "opacity-75" : undefined)}>
        {displayText}
      </span>
    </Alert>
  );
}

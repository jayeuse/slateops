"use client";

import { useId, type ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import { cn } from "@/lib/utils";

/**
 * A failed read: the message names what did not load, and "Try again" reads
 * it again. The error code of the failed request sits under the message
 * (D1.4, docs/specs/system-health.md). `slim-ui` gives the button one look
 * on every page.
 */
export function ReadError({
  message,
  onRetry,
  retrying = false,
  disabled = false,
  reference,
  className,
}: {
  message: ReactNode;
  onRetry: () => void;
  /** The new read runs: the button waits and keeps its place. */
  retrying?: boolean;
  /** Another change runs, and its own control says so. */
  disabled?: boolean;
  /** `apiErrorReference(error)`, or null for a refusal, which has no code. */
  reference: string | null | undefined;
  className?: string;
}) {
  const id = useId();
  return (
    <Alert
      variant="destructive"
      className={cn(
        "slim-ui flex flex-wrap items-center gap-x-4 gap-y-2",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <p id={id}>{message}</p>
        <ErrorReference id={reference} />
      </div>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 shrink-0 xl:h-8 xl:min-h-8"
        // Two failed reads on one page have the same button name.
        aria-describedby={id}
        disabled={disabled}
        pending={retrying}
        onClick={onRetry}
      >
        Try again
      </Button>
    </Alert>
  );
}

"use client";

import { useId, type ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A failed read: the message names what did not load, and "Try again" reads
 * it again. `reference` is the failed request's ID; it renders last (D1.4,
 * docs/specs/system-health.md).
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
  reference?: string | null;
  className?: string;
}) {
  const id = useId();
  return (
    <Alert
      variant="destructive"
      reference={reference}
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-2", className)}
    >
      <p id={id} className="min-w-0 flex-1">
        {message}
      </p>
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

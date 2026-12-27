"use client";

import { useCallback, useState } from "react";

import { errorTextFor, type ApiErrorText } from "@/lib/api-errors";

/**
 * One error state that keeps the message and its request's reference together
 * (D1.6, docs/specs/system-health.md). `setError("")` or `setError(null)`
 * clears it; an API failure passes the caught error as `cause`. Render
 * `failure?.message` and give `failure?.reference` to the alert's `reference`.
 */
export function useErrorText(): readonly [
  ApiErrorText | null,
  (message: string | null, cause?: unknown) => void,
] {
  const [failure, setFailure] = useState<ApiErrorText | null>(null);
  const setError = useCallback(
    (message: string | null, cause?: unknown) =>
      setFailure(errorTextFor(message ?? "", cause)),
    [],
  );
  return [failure, setError] as const;
}

/**
 * The same state for a caller that already has the words and the reference,
 * for example when a helper made both from the failure. `setError("")` clears
 * it.
 */
export function useReadyErrorText(): readonly [
  ApiErrorText | null,
  (message: string, reference?: string) => void,
] {
  const [failure, setFailure] = useState<ApiErrorText | null>(null);
  const setError = useCallback(
    (message: string, reference?: string) =>
      setFailure(message ? { message, reference } : null),
    [],
  );
  return [failure, setError] as const;
}

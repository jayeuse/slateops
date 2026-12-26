import { ApiContractError, ApiError } from "@/lib/api";
import { isAccessLossStatus } from "@/lib/infinite-list-state";

const EDITION_CODES = new Set([
  "edition_required",
  "edition_limit",
  "license_read_only",
]);

/**
 * A 403 for the edition (an Office feature, a full limit, or the read-only
 * state after a license ends; spec docs/specs/editions.md), not for the
 * person's access. Its message is written for people: show it as is.
 */
export function isEditionRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    EDITION_CODES.has(String(error.code))
  );
}

/** A 401, 403, or 404: what the person saw is no longer theirs to see. */
export function isApiAccessLoss(error: unknown): error is ApiError {
  return error instanceof ApiError && isAccessLossStatus(error.status);
}

/** The session needs a second step, or the network is not allowed. */
export function isAdmissionRefusalCode(code: unknown): boolean {
  return code === "mfa_required" || code === "ip_not_allowed";
}

/** The sign-in must be checked again: ask the shell for a session check. */
export function isAdmissionRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && isAdmissionRefusalCode(error.code);
}

/** Someone else saved first: read the latest version before the next save. */
export function isStaleRevision(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false;
  const { code, details } = error;
  return (
    code === "stale_revision" ||
    (typeof details === "object" &&
      details !== null &&
      "code" in details &&
      details.code === "stale_revision")
  );
}

/** The read may work again soon, so what is on screen can stay: no connection,
 * a server error, a timeout (408), or a rate limit (429). */
export function isTransientApiError(error: unknown): boolean {
  if (error instanceof ApiError)
    return error.status >= 500 || error.status === 408 || error.status === 429;
  return error instanceof TypeError;
}

/** Present authored action copy, never untrusted response messages or details. The
 * edition refusals carry fixed server copy (spec editions.md), shown as is. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (isEditionRefusal(error)) return (error as ApiError).message;
  if (error instanceof ApiContractError)
    return "The server returned an unexpected response. Refresh and try again.";
  if (error instanceof TypeError)
    return "Could not connect. Check your connection and try again.";
  if (error instanceof ApiError) {
    if (error.status === 503 && error.code === "relationship_busy")
      return "Relationships are temporarily unavailable. Refresh and try again.";
    switch (error.status) {
      case 401:
        return "Your session expired. Sign in again.";
      case 403:
        return "You do not have permission to perform this action.";
      case 404:
        return "This item is no longer available. Refresh and try again.";
      case 409:
        if (error.code === "version_limit")
          return "Version history is full. Delete old checkpoints in History.";
        return "This item changed. Refresh it and try again.";
      case 422:
        return "Check the entered values and try again.";
      case 429:
        return "Too many requests. Wait a moment and try again.";
      case 503:
        return "This service is temporarily unavailable. Try again.";
    }
  }
  return fallback;
}

/**
 * The full request ID of a failed request, shown as its error reference (R5,
 * D1.4, docs/specs/system-health.md). Failures that never reached the server
 * (a failed fetch, an abort, a browser check), refusals (403), and conflicts
 * (409, 412) have none.
 */
export function apiErrorReference(error: unknown): string | undefined {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 409 || error.status === 412)
      return undefined;
    return error.requestId;
  }
  if (error instanceof ApiContractError) return error.requestId;
  return undefined;
}

/** An API error's message and reference, kept together until they render. */
export type ApiErrorText = { message: string; reference: string | undefined };

export function apiErrorText(error: unknown, fallback: string): ApiErrorText {
  return {
    message: apiErrorMessage(error, fallback),
    reference: apiErrorReference(error),
  };
}

/**
 * A screen's error state: the words it shows and, when `cause` is a failed
 * request, that request's reference (D1.6). An empty message clears it.
 */
export function errorTextFor(
  message: string,
  cause?: unknown,
): ApiErrorText | null {
  return message ? { message, reference: apiErrorReference(cause) } : null;
}

import { ApiError } from "@/lib/api";

import type {
  OrganizationStatus,
  ServerOrganization,
} from "./adapters/server-organizations-api";
import { serverChangeError } from "./server-license-rules";

// Words and pure checks for the server Organizations page.

export const ORGANIZATION_STATUS_WORDS: Readonly<
  Record<OrganizationStatus, string>
> = {
  active: "Active",
  paused: "Paused",
};

/** The second line under a paused organization's name; null when active. */
export function pausedNote(
  organization: Pick<
    ServerOrganization,
    "status" | "paused_at" | "pause_reason"
  >,
  day: (value: string) => string,
): string | null {
  if (organization.status !== "paused") return null;
  const datePart = organization.paused_at
    ? `Paused ${day(organization.paused_at)}`
    : "Paused";
  const reason = organization.pause_reason?.trim();
  return reason ? `${datePart} · ${reason}` : datePart;
}

/** The guest line under the people count; null when there are no guests. */
export function guestCountText(guests: number): string | null {
  if (guests <= 0) return null;
  return guests === 1 ? "1 guest" : `${guests} guests`;
}

/** True when another request already paused or resumed the organization. */
export function isOrganizationStateConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "organization_state"
  );
}

/**
 * ServerChangeDialog maps 404 and 422 to account and license copy, so the
 * organization dialog renders those two statuses with organization words.
 */
export function isDialogErrorHandledByOrganizationRules(
  error: unknown,
): boolean {
  return (
    error instanceof ApiError && (error.status === 404 || error.status === 422)
  );
}

/** What a refused pause or resume says. Shared password codes come from serverChangeError. */
export function organizationChangeError(
  caught: unknown,
  action: "pause" | "resume",
  fallback: string,
): string {
  if (caught instanceof ApiError) {
    switch (caught.code) {
      case "organization_state":
        return action === "pause"
          ? "This organization is already paused. The list was updated."
          : "This organization is not paused. The list was updated.";
      case "owner_disabled":
        return "Turn on the owner's account first.";
      case "password_unavailable":
        return "Your password could not be checked right now. Try again in a minute.";
    }
    if (caught.status === 404)
      return "This organization does not exist any more.";
    if (caught.status === 422)
      return action === "pause"
        ? "Write a reason from 1 to 500 characters."
        : "Check the form and try again.";
  }
  return serverChangeError(caught, fallback, fallback);
}

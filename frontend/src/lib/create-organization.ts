import { ApiContractError, ApiError } from "./api";
import { isIanaTimezone } from "./date-time-display";
import { pausedSupportSentence } from "./last-organization";
import type { AuthMe, OrganizationMembership } from "./auth-api";

export const ORGANIZATION_NAME_MAX = 200;

const nameListFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

export type OrganizationDraftErrors = {
  name?: string;
  timezone?: string;
};

export type OrganizationGateCopy = {
  kind: "choose" | "empty" | "paused";
  title: string;
  description: string;
};

/** Returns the browser's current IANA time zone, or UTC when unavailable. */
export function browserTimezone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isIanaTimezone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

/** True only for a non-admin cloud account when the server allows creation. */
export function canOfferCreateOrganization(
  identity:
    | Pick<AuthMe, "canCreateOrganization" | "deploymentMode" | "operator">
    | null
    | undefined,
): boolean {
  return (
    identity?.deploymentMode === "cloud" &&
    identity.operator !== true &&
    identity.canCreateOrganization === true
  );
}

/** Headline and explanation for the organization gate's three states. */
export function organizationGateCopy(
  memberships: readonly Pick<OrganizationMembership, "name" | "paused">[],
  canCreate: boolean,
  supportEmail?: string | null,
): OrganizationGateCopy {
  if (memberships.length === 0) {
    return {
      kind: "empty",
      title: "No organization yet",
      description: canCreate
        ? "Create your own organization, or join one from an invitation."
        : "Your account is ready, but it is not part of an organization yet. Join one from an invitation, or ask an administrator to invite you.",
    };
  }
  if (memberships.every((organization) => organization.paused === true)) {
    const names = memberships.map((organization) => organization.name);
    const subject =
      names.length === 1 ? names[0]! : nameListFormat.format(names);
    return {
      kind: "paused",
      title:
        names.length === 1
          ? "This organization is paused"
          : "Your organizations are paused",
      description: `${subject} cannot be opened right now. Nothing was deleted. ${pausedSupportSentence(supportEmail)}`,
    };
  }
  return {
    kind: "choose",
    title: "Choose an organization",
    description:
      "Your account belongs to more than one organization. Choose the one to open in this tab.",
  };
}

/** Validates the create-organization draft before sending the request. */
export function validateOrganizationDraft(
  name: string,
  timezone: string,
): OrganizationDraftErrors {
  const errors: OrganizationDraftErrors = {};
  const trimmed = name.trim();
  if (trimmed.length === 0) errors.name = "Enter an organization name.";
  else if (trimmed.length > ORGANIZATION_NAME_MAX)
    errors.name = "Use at most 200 characters.";
  if (!isIanaTimezone(timezone)) errors.timezone = "Choose a valid time zone.";
  return errors;
}

/** True when the account already owns an organization (409 organization_owned). */
export function isOrganizationOwnedConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "organization_owned"
  );
}

/** Safe user-facing text for a failed organization creation request. */
export function createOrganizationErrorMessage(error: unknown): string {
  if (error instanceof ApiContractError)
    return "The server returned an unexpected response. Refresh and try again.";
  if (error instanceof TypeError)
    return "Could not connect. Check your connection and try again.";
  if (error instanceof ApiError) {
    if (error.status === 401) return "Your session expired. Sign in again.";
    if (error.status === 422)
      return "Check the name and time zone, then try again.";
    if (error.status === 503)
      return "Organizations cannot be created right now. Try again.";
  }
  return "We could not create the organization. Try again.";
}

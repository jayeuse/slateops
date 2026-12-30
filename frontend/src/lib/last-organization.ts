import { isUuidShaped } from "./value-checks";

/**
 * Which organization a sign-in opens without asking (docs/specs/
 * ux-friction-pass.md, DR-13.1 to DR-13.3). The server still checks the open
 * as a pick; this rule only decides whether to ask it.
 */
type Membership = { orgId: string; name: string };

/** Why the server refused the automatic open. */
export type OpenRefusalKind =
  "mfa" | "network" | "sign-in" | "paused" | "other";

/**
 * The organization this browser opened last, when it is one of this
 * account's memberships and the account has several; otherwise null, and the
 * chooser shows. `only` marks the single organization of a cloud account, which
 * opens without a chooser: an approved join request leaves the session without
 * an organization. A value another account stored in the same browser is not a
 * membership, so it never opens. The membership's own id is returned, never
 * the stored text.
 */
export function lastOrganizationToOpen(
  stored: string | null,
  memberships: readonly Membership[],
  only = false,
): string | null {
  if (only) return memberships[0]?.orgId ?? null;
  if (!stored || !isUuidShaped(stored) || memberships.length < 2) return null;
  const wanted = stored.toLowerCase();
  return (
    memberships.find((membership) => membership.orgId.toLowerCase() === wanted)
      ?.orgId ?? null
  );
}

/**
 * The refusal of an automatic open. `mfa_required` covers an account without
 * two-step and an enrolled account whose session has not passed it.
 */
export function openRefusalKind(
  status: number | null,
  code: string | null,
): OpenRefusalKind {
  if (status !== 403) return "other";
  if (code === "mfa_required") return "mfa";
  if (code === "ip_not_allowed") return "network";
  if (code === "organization_sign_in_required") return "sign-in";
  if (code === "organization_paused") return "paused";
  return "other";
}

const SUPPORT_EMAIL_PATTERN = /^[^\s@<>?#&]+@[^\s@<>?#&]+\.[^\s@<>?#&]+$/;

function cleanSupportEmail(value: string | null | undefined): string | null {
  const email = value?.trim();
  return email && SUPPORT_EMAIL_PATTERN.test(email) ? email : null;
}

/** Contact sentence for a paused organization, naming support_email when valid. */
export function pausedSupportSentence(supportEmail?: string | null): string {
  const email = cleanSupportEmail(supportEmail);
  return email
    ? `Contact Slate Operations support: ${email}.`
    : "Contact Slate Operations support.";
}

/** Safe mailto href for a valid support email address, or null. */
export function supportMailtoHref(supportEmail?: string | null): string | null {
  const email = cleanSupportEmail(supportEmail);
  return email ? `mailto:${email}` : null;
}

/** The chooser's alert after a refused automatic open (Words, item 13). */
export function openRefusalMessage(
  organization: string,
  kind: OpenRefusalKind,
  supportEmail?: string | null,
): string {
  if (kind === "mfa")
    return `${organization} asks for two-step verification. Choose it to continue.`;
  if (kind === "network")
    return `${organization} does not allow sign-in from this network.`;
  if (kind === "sign-in")
    return `Sign out, then sign in again to open ${organization}.`;
  if (kind === "paused")
    return `${organization} cannot be opened right now. Nothing was deleted. ${pausedSupportSentence(supportEmail)}`;
  return `${organization} could not be opened.`;
}

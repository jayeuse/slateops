import { limitRows } from "@/components/systems/manage/domain/license-rules";
import { personName } from "@/components/systems/access/helpers/people";
import type { AccessUser } from "@/components/systems/access/state/api-contracts";
import type {
  OwnerOffer,
  OwnerOfferLimit,
  OwnerOfferPlan,
} from "@/components/systems/platform/adapters/owner-api";
import type { SearchSelectOption } from "@/components/ui/search-select";
import { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-errors";
import { membershipRoleLabels, type AccountRole } from "@/lib/auth-api";

// Pure rules for "This organization" in Account settings
// (docs/specs/cloud-accounts.md, O3, O4, O5, P5, P6).

export function membershipRoleWord(role: AccountRole, owner: boolean): string {
  return owner ? "Owner" : membershipRoleLabels[role];
}

export function ownerOfferStatusSentence(
  offer: Pick<OwnerOffer, "person" | "expires_at">,
  day: (value: string) => string,
): string {
  return `Offered to ${offer.person.name} until ${day(offer.expires_at)}.`;
}

export function candidateOfferHeadline(
  offer: Pick<OwnerOffer, "person">,
): string {
  return `${offer.person.name} offers you this organization.`;
}

export function candidateOfferDeadline(
  expiresAt: string,
  plan: Pick<OwnerOfferPlan, "name">,
  day: (value: string) => string,
): string {
  return `Answer before ${day(expiresAt)}. Your plan, ${plan.name}, then counts for it.`;
}

function lowerFirst(value: string): string {
  return value ? value.charAt(0).toLowerCase() + value.slice(1) : value;
}

export function candidateOfferLimitsSentence(
  above: readonly OwnerOfferLimit[],
): string | null {
  if (above.length === 0) return null;
  const parts = limitRows({ limits: [...above] }).map(
    (row) => `${lowerFirst(row.label)} ${row.used} of ${row.allowed}`,
  );
  return `It goes above your plan: ${parts.join(", ")}. Members and guests can then only read until it fits or you get a higher plan.`;
}

export function eligibleOwnerOptions(
  users: readonly AccessUser[],
  ownerId: string,
): SearchSelectOption[] {
  return users
    .filter(
      (user) =>
        user.id !== ownerId &&
        user.role !== "guest" &&
        user.status === "active" &&
        !user.is_deleted,
    )
    .map((user) => ({
      value: user.id,
      label: personName(user),
      description: membershipRoleLabels[user.role],
    }));
}

export function isOfferEndedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function isPasswordInvalidError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === "password_invalid"
  );
}

export function membershipErrorMessage(
  error: unknown,
  fallback: string,
  context: "offer" | "send" | "leave" = "offer",
): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.code === "password_invalid")
      return "Your password is not correct.";
    if (error.status === 429 && error.code === "password_rate_limited")
      return "Too many tries. Wait a few minutes, then try again.";
    if (error.status === 503 && error.code === "password_unavailable")
      return "Your password cannot be checked right now. Try again.";
    if (error.status === 403 && error.code === "owner_required")
      return "Only the owner can give this organization to another person.";
    if (error.status === 409 && error.code === "owner_offer_person")
      return "This person cannot become the owner. They must be an active member and own no other organization.";
    if (error.status === 409 && error.code === "organization_owned")
      return "You already own an organization. Give that one away first.";
    if (error.status === 409 && error.code === "owner_cannot_leave")
      return "Give the organization to another person first.";
    if (error.status === 404 && context === "offer")
      return "This offer has ended.";
  }
  return apiErrorMessage(error, fallback);
}

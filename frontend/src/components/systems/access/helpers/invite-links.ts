import type { StatusTone } from "@/components/ui/status-word";
import { ApiError } from "@/lib/api";

import { codeEndDateIso } from "../../server/server-registration-rules";
import type { WorkspaceInvalidation } from "../../shared/adapters/invalidation-events";
import type {
  CreateInviteLinkRequest,
  InviteLinkRole,
  InviteLinkStatus,
  JoinRequestReason,
} from "../adapters/invite-links-api";

// Pure rules, validation, and words for Access -> Invite links.

const NUMBER = new Intl.NumberFormat("en-US");
const DAY_MS = 86_400_000;

export const INVITE_LINK_NOTE_MAX = 100;
export const INVITE_LINK_DAYS_DEFAULT = 7;
export const INVITE_LINK_DAYS_MIN = 1;
export const INVITE_LINK_DAYS_MAX = 30;
export const INVITE_LINK_MAX_USES_DEFAULT = 25;
export const INVITE_LINK_MAX_USES_MIN = 1;
export const INVITE_LINK_MAX_USES_MAX = 100;
export const GUEST_ACCESS_MAX_DAYS_AHEAD = 365;

export const INVITE_LINK_ACCESS_NOTICE =
  "New people see the Company Board and the list of members. They see no department until you add them to a group.";

export const INVITE_LINKS_FULL_MESSAGE =
  "Turn off a link first. An organization has at most 50 links that work.";

export const REQUEST_ENDED_MESSAGE = "This request is not waiting anymore.";

export const INVITE_LINK_STATUS_META: Readonly<
  Record<InviteLinkStatus, { label: string; tone: StatusTone }>
> = {
  active: { label: "Active", tone: "flow" },
  ended: { label: "Ended", tone: "warn" },
  full: { label: "Full", tone: "muted" },
  off: { label: "Off", tone: "muted" },
};

export const JOIN_REQUEST_REASON_LABELS: Readonly<
  Record<JoinRequestReason, string>
> = {
  approval: "Needs approval",
  guest: "Guest using a member link",
  removed: "Left or removed before",
  paused: "Membership is disabled",
};

export function inviteLinkStatusWord(status: InviteLinkStatus): string {
  return INVITE_LINK_STATUS_META[status].label;
}

export function inviteLinkUsesText(uses: number, maxUses: number): string {
  return `${NUMBER.format(uses)} of ${NUMBER.format(maxUses)}`;
}

export function joinRequestReasonText(reason: JoinRequestReason): string {
  return JOIN_REQUEST_REASON_LABELS[reason];
}

export type NewInviteLinkDraft = {
  note: string;
  role: InviteLinkRole;
  approval: boolean;
  days: string;
  maxUses: string;
  guestEndsOn: string;
};

export type NewInviteLinkErrors = Partial<
  Record<"note" | "days" | "maxUses" | "guestEndsOn", string>
>;

function parseWholeNumber(
  raw: string,
  min: number,
  max: number,
): number | null {
  const cleaned = raw.trim().replaceAll(",", "");
  if (!/^\d{1,5}$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return parsed >= min && parsed <= max ? parsed : null;
}

export function validateInviteLinkDraft(
  draft: NewInviteLinkDraft,
  now = new Date(),
): {
  errors: NewInviteLinkErrors;
  payload: CreateInviteLinkRequest | null;
} {
  const errors: NewInviteLinkErrors = {};
  const note = draft.note.trim();
  if (note.length > INVITE_LINK_NOTE_MAX) {
    errors.note = "Use at most 100 characters.";
  }

  const days = parseWholeNumber(
    draft.days,
    INVITE_LINK_DAYS_MIN,
    INVITE_LINK_DAYS_MAX,
  );
  if (days === null) {
    errors.days = "Use a whole number from 1 to 30.";
  }

  const maxUses = parseWholeNumber(
    draft.maxUses,
    INVITE_LINK_MAX_USES_MIN,
    INVITE_LINK_MAX_USES_MAX,
  );
  if (maxUses === null) {
    errors.maxUses = "Use a whole number from 1 to 100.";
  }

  let guestAccessEndsAt: string | null = null;
  if (draft.role === "guest") {
    const endsIso = codeEndDateIso(draft.guestEndsOn);
    if (!endsIso) {
      errors.guestEndsOn = "Choose a valid end date.";
    } else {
      const endsMs = Date.parse(endsIso);
      if (endsMs <= now.valueOf()) {
        errors.guestEndsOn = "Choose a date after today.";
      } else if (
        endsMs >
        now.valueOf() + GUEST_ACCESS_MAX_DAYS_AHEAD * DAY_MS
      ) {
        errors.guestEndsOn = "Choose a date within 365 days.";
      } else {
        guestAccessEndsAt = endsIso;
      }
    }
  }

  if (
    Object.keys(errors).length > 0 ||
    days === null ||
    maxUses === null ||
    (draft.role === "guest" && guestAccessEndsAt === null)
  ) {
    return { errors, payload: null };
  }

  return {
    errors,
    payload: {
      note,
      role: draft.role,
      approval: draft.approval,
      days,
      max_uses: maxUses,
      guest_access_ends_at: guestAccessEndsAt,
    },
  };
}

export function isInviteLinkRefused(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function inviteLinkErrorMessage(
  error: unknown,
  fallback: string,
  { preferServerConflict = false }: { preferServerConflict?: boolean } = {},
): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 409) {
    if (error.code === "invite_links_full") return INVITE_LINKS_FULL_MESSAGE;
    if (error.code === "request_ended") return REQUEST_ENDED_MESSAGE;
    if (preferServerConflict && error.message.trim()) return error.message;
  }
  if (error.status === 422) {
    return "Check the note, days, people, and end date.";
  }
  if (error.status === 404) {
    return "This item does not exist anymore.";
  }
  return fallback;
}

export function shouldRefreshInviteLinks(
  event: WorkspaceInvalidation,
): boolean {
  if (event.type === "resync") return true;
  return (
    event.entity === "organization_invite_links" ||
    event.entity === "organization_join_requests" ||
    event.entity === "users" ||
    event.entity === "memberships"
  );
}

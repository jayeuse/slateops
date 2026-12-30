import { ApiError } from "@/lib/api";
import {
  membershipRoleLabels,
  type AccountRole,
  type JoinOrganizationPreview,
} from "@/lib/auth-api";

// Pure parsing, storage, validation, and copy rules for /join and join requests.

export const JOIN_CODE_STORAGE_KEY = "slateops:pending-join-code";
export const INVALID_LINK_TITLE = "This link does not work";
export const INVALID_LINK_MESSAGE =
  "This link does not work. Ask for a new one.";
export const ORGANIZATION_FULL_MESSAGE = "This organization is full.";
export const JOIN_OFFLINE_MESSAGE =
  "We could not reach Slate Operations. Check your connection and try again.";
export const JOIN_UNAVAILABLE_MESSAGE =
  "Slate Operations could not finish this right now. Try again.";
export const JOIN_FALLBACK_MESSAGE =
  "We could not join this organization. Try again.";

const CODE_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

type JoinLocation = Pick<Location, "hash" | "pathname" | "search">;
type JoinHistory = Pick<History, "replaceState">;
export type JoinStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): JoinStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Extracts a join code from either a full `/join#<code>` address, a relative
 * `/join#<code>`, a `#<code>` fragment, or the code alone. Query strings and
 * paths other than `/join` are rejected so codes never travel in queries.
 */
export function parseJoinCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/u.test(trimmed)) return null;

  let candidate = trimmed;
  if (trimmed.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      (parsed.pathname !== "/join" && parsed.pathname !== "/join/") ||
      parsed.search.length > 0 ||
      !parsed.hash.startsWith("#")
    ) {
      return null;
    }
    candidate = parsed.hash.slice(1);
  } else if (trimmed.startsWith("/join#")) {
    candidate = trimmed.slice("/join#".length);
  } else if (trimmed.startsWith("/join/#")) {
    candidate = trimmed.slice("/join/#".length);
  } else if (trimmed.startsWith("#")) {
    candidate = trimmed.slice(1);
  } else if (/[/?#&=]/.test(trimmed)) {
    return null;
  }

  return CODE_PATTERN.test(candidate) ? candidate : null;
}

export function readPendingJoinCode(
  storage: JoinStorage | null = defaultStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(JOIN_CODE_STORAGE_KEY);
    if (!raw) return null;
    const valid = parseJoinCode(raw);
    if (!valid) {
      storage.removeItem(JOIN_CODE_STORAGE_KEY);
      return null;
    }
    return valid;
  } catch {
    return null;
  }
}

export function writePendingJoinCode(
  code: string,
  storage: JoinStorage | null = defaultStorage(),
): boolean {
  const valid = parseJoinCode(code);
  if (!valid || !storage) return false;
  try {
    storage.setItem(JOIN_CODE_STORAGE_KEY, valid);
    return true;
  } catch {
    return false;
  }
}

export function clearPendingJoinCode(
  storage: JoinStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(JOIN_CODE_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; nothing remains to read.
  }
}

export function hasPendingJoinCode(
  storage: JoinStorage | null = defaultStorage(),
): boolean {
  return readPendingJoinCode(storage) !== null;
}

/**
 * Strips any fragment or query string from `/join` immediately (matching
 * `consumeActionToken`), saves a valid fragment code in this tab only, and
 * otherwise falls back to the code already waiting in this tab.
 */
export function consumePendingJoinCode(
  location: JoinLocation,
  history: JoinHistory,
  storage: JoinStorage | null = defaultStorage(),
): string | null {
  const fragment = location.hash;
  if (fragment || location.search) {
    history.replaceState(null, "", location.pathname);
  }
  if (fragment.startsWith("#")) {
    const parsed = parseJoinCode(fragment);
    if (parsed) {
      writePendingJoinCode(parsed, storage);
      return parsed;
    }
    clearPendingJoinCode(storage);
    return null;
  }
  return readPendingJoinCode(storage);
}

/** True only for a same-origin path (not `//`) or an absolute `https://` URL. */
export function isSafeLogoUrl(url: string | null | undefined): boolean {
  if (!url || /\s/.test(url)) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  if (!url.startsWith("https://")) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function organizationInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]!.charAt(0)}${parts[1]!.charAt(0)}`.toUpperCase();
}

export function joinRoleLabel(role: AccountRole): string {
  return membershipRoleLabels[role];
}

export function joinWaitMinutes(retryAfter?: number | null): number | null {
  if (
    retryAfter === undefined ||
    retryAfter === null ||
    !Number.isFinite(retryAfter) ||
    retryAfter <= 0
  ) {
    return null;
  }
  return Math.max(1, Math.ceil(retryAfter / 60));
}

export function joinLimitedMessage(retryAfter?: number | null): string {
  const minutes = joinWaitMinutes(retryAfter);
  if (minutes === null) return "Too many tries. Wait, then try again.";
  if (minutes === 1) return "Too many tries. Wait 1 minute, then try again.";
  return `Too many tries. Wait ${minutes} minutes, then try again.`;
}

export type JoinDecisionCopy = {
  title: string;
  roleLine: string;
  privacyLine: string;
  approvalLine: string | null;
  buttonLabel: string;
};

export function joinDecisionCopy(
  preview: Pick<JoinOrganizationPreview, "organization" | "role" | "approval">,
): JoinDecisionCopy {
  const orgName = preview.organization.name;
  return {
    title: `Join ${orgName}`,
    roleLine: `Role: ${joinRoleLabel(preview.role)}`,
    privacyLine: `Administrators of ${orgName} will see your name and email.`,
    approvalLine: preview.approval
      ? "An administrator must approve you first."
      : null,
    buttonLabel: preview.approval ? "Ask to join" : "Join",
  };
}

export function joinWaitingMessage(organizationName: string): string {
  return `Your request waits for an administrator. You see nothing of ${organizationName} before that.`;
}

export function joinDeclinedMessage(organizationName: string): string {
  return `${organizationName} did not accept your request.`;
}

export type JoinFailureKind =
  | "not_found"
  | "invalid"
  | "full"
  | "limited"
  | "signed_out"
  | "offline"
  | "other";

export type JoinFailure = {
  kind: JoinFailureKind;
  message: string;
  clearCode: boolean;
};

export function classifyJoinFailure(error: unknown): JoinFailure {
  if (error instanceof ApiError) {
    if (error.status === 404) {
      if (error.code === "invite_link_invalid") {
        return {
          kind: "invalid",
          message: INVALID_LINK_MESSAGE,
          clearCode: true,
        };
      }
      return {
        kind: "not_found",
        message: INVALID_LINK_MESSAGE,
        clearCode: true,
      };
    }
    if (error.status === 409 && error.code === "organization_full") {
      return {
        kind: "full",
        message: ORGANIZATION_FULL_MESSAGE,
        clearCode: false,
      };
    }
    if (error.status === 429 || error.code === "join_limited") {
      return {
        kind: "limited",
        message: joinLimitedMessage(error.retryAfter),
        clearCode: false,
      };
    }
    if (error.status === 401) {
      return {
        kind: "signed_out",
        message: "Sign in to continue.",
        clearCode: false,
      };
    }
    if (error.status === 0) {
      return {
        kind: "offline",
        message: JOIN_OFFLINE_MESSAGE,
        clearCode: false,
      };
    }
    if (error.status >= 500) {
      return {
        kind: "offline",
        message: JOIN_UNAVAILABLE_MESSAGE,
        clearCode: false,
      };
    }
  } else if (error instanceof TypeError) {
    return {
      kind: "offline",
      message: JOIN_OFFLINE_MESSAGE,
      clearCode: false,
    };
  }
  return {
    kind: "other",
    message: JOIN_FALLBACK_MESSAGE,
    clearCode: false,
  };
}

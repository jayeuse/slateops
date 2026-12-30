import { ApiError } from "@/lib/api";
import {
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time-display";

// Pure rules, formatting, token parsing, and copy for cloud two-step recovery
// codes and lost-device waits.

/** Same 31-character alphabet used for registration codes. */
export const RECOVERY_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const RECOVERY_CODE_LENGTH = 10;
export const RECOVERY_CODES_TOTAL = 10;
export const RECOVERY_CODES_FILENAME = "slate-operations-recovery-codes.txt";

const RECOVERY_CODE_PATTERN = new RegExp(
  `^[${RECOVERY_CODE_ALPHABET}]{${RECOVERY_CODE_LENGTH}}$`,
);

/** Uppercases and removes spaces and hyphens while keeping other characters. */
export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}

/** Formats up to 10 characters as `XXXXX-XXXXX` while typing or displaying. */
export function formatRecoveryCode(raw: string): string {
  const cleaned = normalizeRecoveryCode(raw);
  if (cleaned.length <= 5) return cleaned;
  return `${cleaned.slice(0, 5)}-${cleaned.slice(5)}`;
}

/** True only when the normalized value is 10 characters from the clear alphabet. */
export function isValidRecoveryCode(raw: string): boolean {
  return RECOVERY_CODE_PATTERN.test(normalizeRecoveryCode(raw));
}

/** Builds the plain text file content saved from the recovery codes card. */
export function recoveryCodesFileText(codes: readonly string[]): string {
  return [
    "Slate Operations recovery codes",
    "Each code works one time. Use one when you lose your device.",
    "",
    ...codes,
    "",
  ].join("\n");
}

/** Formats the remaining code count and tone for Account settings. */
export function recoveryCodesLeftCopy(left: number): {
  text: string;
  tone: "default" | "warning";
} {
  return {
    text: `Recovery codes: ${left} of ${RECOVERY_CODES_TOTAL} left`,
    tone: left <= 2 ? "warning" : "default",
  };
}

/** Workspace-local when known; otherwise this device's zone with zone name. */
export function formatRecoveryDateTime(
  value: string,
  region?: WorkspaceRegion,
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (region)
    return formatWorkspaceDateTime(value, region, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

/** Gate message for each lost-device wait state. */
export function recoveryStateMessage(
  state: "sent" | "waiting" | "ready",
  readyAt: string | null,
  region?: WorkspaceRegion,
): string {
  if (state === "sent") return "Check your email.";
  if (state === "ready")
    return "The wait is over. Sign in again with your password to remove your device. To stop this, sign in with your device.";
  const end = readyAt
    ? `until ${formatRecoveryDateTime(readyAt, region)}`
    : "24 hours";
  return `Wait ${end}. Then sign in again with your password to remove your device. To stop this, sign in with your device.`;
}

/** Banner message shown in every open session during a confirmed wait. */
export function recoveryBannerMessage(
  readyAt: string,
  region?: WorkspaceRegion,
  now: Date = new Date(),
): string {
  if (new Date(readyAt) <= now)
    return "Someone asked to remove your two-step device. The next sign-in with your password removes it.";
  return `Someone asked to remove your two-step device. This can happen after ${formatRecoveryDateTime(readyAt, region)}.`;
}

/** Confirmation message shown on `/auth/device` after clicking Confirm. */
export function deviceConfirmMessage(
  readyAt: string,
  region?: WorkspaceRegion,
): string {
  return `Confirmed. Wait until ${formatRecoveryDateTime(readyAt, region)}. Then sign in with your password to remove your device.`;
}

/**
 * Removes the URL fragment and query at once and returns `token_hash`.
 * Accepts `#token_hash=...&type=magiclink` (provider email link) or `#token_hash=...`.
 */
export function consumeDeviceRecoveryToken(
  location: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState">,
): string | null {
  const fragment = location.hash;
  if (fragment || location.search) {
    history.replaceState(null, "", location.pathname);
  }
  if (!fragment.startsWith("#")) return null;
  const rawFields = fragment.slice(1).split("&");
  if (rawFields.length !== 1 && rawFields.length !== 2) return null;
  try {
    for (const field of rawFields) {
      if (!field.includes("=")) return null;
      decodeURIComponent(field.replaceAll("+", " "));
    }
  } catch {
    return null;
  }
  const parameters = new URLSearchParams(fragment.slice(1));
  if (parameters.getAll("token_hash").length !== 1) return null;
  if (rawFields.length === 2) {
    if (
      parameters.getAll("type").length !== 1 ||
      parameters.get("type") !== "magiclink"
    )
      return null;
  }
  const token = parameters.get("token_hash");
  if (!token || token !== token.trim() || /\s|[\x00-\x1f\x7f]/u.test(token))
    return null;
  return token;
}

/** Whole minutes to wait from a Retry-After header in seconds, rounded up. */
export function recoveryWaitMinutes(retryAfter?: number | null): number | null {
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

export function recoveryLimitedMessage(retryAfter?: number | null): string {
  const minutes = recoveryWaitMinutes(retryAfter);
  if (minutes === null) return "Too many tries. Wait, then try again.";
  if (minutes === 1) return "Too many tries. Wait 1 minute, then try again.";
  return `Too many tries. Wait ${minutes} minutes, then try again.`;
}

export function createCodesErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.code === "password_incorrect")
      return "The password is not correct.";
    if (error.status === 429) return recoveryLimitedMessage(error.retryAfter);
  }
  return "We could not make new codes. Try again.";
}

export function recoveryCodeErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 400 && error.code === "recovery_not_accepted")
      return "The password or the code is not correct.";
    if (error.status === 429) return recoveryLimitedMessage(error.retryAfter);
  }
  return "We could not check your code. Try again.";
}

export function lostDeviceErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 400 && error.code === "recovery_not_accepted")
      return "The password is not correct.";
    if (error.status === 409 && error.code === "recovery_command_only")
      return "This account needs a recovery code, or the recovery command on the server.";
    if (error.status === 409 && error.code === "password_recently_recovered")
      return "You recently reset your password by email. Use a recovery code or your sign-in device.";
    if (error.status === 503 && error.code === "email_not_configured")
      return "Email is not set up right now. Try again later.";
    if (error.status === 429) return recoveryLimitedMessage(error.retryAfter);
  }
  return "We could not start recovery. Try again.";
}

export function confirmDeviceErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 400 && error.code === "device_link_invalid")
      return "This link does not work. Ask for a new one.";
    if (error.status === 429) return recoveryLimitedMessage(error.retryAfter);
  }
  return "We could not confirm this link. Try again.";
}

export function stopDeviceErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return recoveryLimitedMessage(error.retryAfter);
  }
  return "We could not stop the request. Try again.";
}

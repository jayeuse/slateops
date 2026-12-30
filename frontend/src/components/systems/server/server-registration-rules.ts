import type { StatusTone } from "@/components/ui/status-word";
import { ApiError } from "@/lib/api";
import { isStaleRevision } from "@/lib/api-errors";

import type {
  RegistrationCodeStatus,
  RegistrationMode,
  ServerRegistration,
  UpdateServerRegistrationRequest,
} from "./adapters/server-registration-api";

// Words and validation rules for the server admin Registration page.

const NUMBER = new Intl.NumberFormat("en-US");
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export const CODE_NOTE_MAX = 100;
export const CODE_MAX_USES_MIN = 1;
export const CODE_MAX_USES_MAX = 1_000;
export const CODE_MAX_DAYS_AHEAD = 365;

export const REGISTRATION_MODE_CHOICES: readonly {
  value: RegistrationMode;
  label: string;
  description: string;
}[] = [
  {
    value: "closed",
    label: "Closed",
    description:
      "Nobody can create an account on their own. Only invitations work.",
  },
  {
    value: "code",
    label: "With a code",
    description:
      "A person needs a code from Slate Operations to create an account.",
  },
  {
    value: "open",
    label: "Open",
    description: "Anyone can create an account after accepting the terms.",
  },
];

export const CODE_STATUS_META: Readonly<
  Record<RegistrationCodeStatus, { label: string; tone: StatusTone }>
> = {
  active: { label: "Active", tone: "flow" },
  ended: { label: "Ended", tone: "muted" },
  expired: { label: "Expired", tone: "warn" },
  used_up: { label: "Used up", tone: "muted" },
};

export function codeUsesText(uses: number, maxUses: number): string {
  return `${NUMBER.format(uses)} of ${NUMBER.format(maxUses)}`;
}

export function codeStatusWord(status: RegistrationCodeStatus): string {
  return CODE_STATUS_META[status].label;
}

export type RegistrationSettingsDraft = {
  mode: RegistrationMode;
  supportEmail: string;
  termsUrl: string;
  termsVersion: string;
};

export type RegistrationSettingsErrors = Partial<
  Record<"mode" | "supportEmail" | "termsUrl" | "termsVersion", string>
>;

export function draftFromRegistration(
  data: Pick<
    ServerRegistration,
    "mode" | "support_email" | "terms_url" | "terms_version"
  >,
): RegistrationSettingsDraft {
  return {
    mode: data.mode,
    supportEmail: data.support_email ?? "",
    termsUrl: data.terms_url ?? "",
    termsVersion: data.terms_version ?? "",
  };
}

export function registrationSettingsDirty(
  saved: RegistrationSettingsDraft,
  draft: RegistrationSettingsDraft,
): boolean {
  return (
    saved.mode !== draft.mode ||
    saved.supportEmail.trim() !== draft.supportEmail.trim() ||
    saved.termsUrl.trim() !== draft.termsUrl.trim() ||
    saved.termsVersion.trim() !== draft.termsVersion.trim()
  );
}

function isValidHttpsUrl(value: string): boolean {
  if (/\s/.test(value) || !value.startsWith("https://")) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function validateRegistrationSettings(
  draft: RegistrationSettingsDraft,
  emailReady: boolean,
): RegistrationSettingsErrors {
  const errors: RegistrationSettingsErrors = {};
  const supportEmail = draft.supportEmail.trim();
  if (
    supportEmail &&
    (!EMAIL_PATTERN.test(supportEmail) || supportEmail.length > 320)
  ) {
    errors.supportEmail = "Enter a valid email address.";
  }

  const termsUrl = draft.termsUrl.trim();
  const termsVersion = draft.termsVersion.trim();
  if (termsUrl && !termsVersion)
    errors.termsVersion = "Enter the terms version too.";
  if (termsVersion && !termsUrl)
    errors.termsUrl = "Enter the terms address too.";
  if (termsUrl && !isValidHttpsUrl(termsUrl))
    errors.termsUrl = "Use an address that starts with https://.";
  if (termsVersion.length > 100)
    errors.termsVersion = "Use at most 100 characters.";

  if (draft.mode === "open" && (!termsUrl || !termsVersion)) {
    errors.mode = "Give the address and the version of the terms first.";
  } else if ((draft.mode === "code" || draft.mode === "open") && !emailReady) {
    errors.mode = "Set up email before opening registration.";
  }

  return errors;
}

export function registrationSettingsPayload(
  draft: RegistrationSettingsDraft,
  revision: number,
  password: string,
): UpdateServerRegistrationRequest {
  return {
    mode: draft.mode,
    support_email: draft.supportEmail.trim() || null,
    terms_url: draft.termsUrl.trim() || null,
    terms_version: draft.termsVersion.trim() || null,
    revision,
    password,
  };
}

export type NewCodeDraft = {
  note: string;
  endsOn: string;
  maxUses: string;
};

export type NewCodeErrors = Partial<
  Record<"note" | "endsOn" | "maxUses", string>
>;

/** UTC calendar date N days from `now`, as YYYY-MM-DD. */
export function utcDateOffset(days: number, now = new Date()): string {
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days),
  );
  return date.toISOString().slice(0, 10);
}

const UTC_DAY = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** The UTC day of a date or time: a code ends on the day that its maker chose. */
export function utcDayText(value: string): string {
  return UTC_DAY.format(new Date(value));
}

/** Converts a real YYYY-MM-DD calendar date into end-of-day UTC ISO text. */
export function codeEndDateIso(day: string): string | null {
  const match = DAY_PATTERN.exec(day.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date, 23, 59, 59));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== date
  ) {
    return null;
  }
  return parsed.toISOString().replace(".000Z", "Z");
}

export function validateNewCodeDraft(
  draft: NewCodeDraft,
  now = new Date(),
): {
  errors: NewCodeErrors;
  payload: { note: string; ends_at: string; max_uses: number } | null;
} {
  const errors: NewCodeErrors = {};
  const note = draft.note.trim();
  if (note.length > CODE_NOTE_MAX) errors.note = "Use at most 100 characters.";

  const endsIso = codeEndDateIso(draft.endsOn);
  if (!endsIso) {
    errors.endsOn = "Choose a valid end date.";
  } else {
    const endsMs = Date.parse(endsIso);
    if (endsMs <= now.valueOf()) {
      errors.endsOn = "Choose a date after today.";
    } else if (endsMs > now.valueOf() + CODE_MAX_DAYS_AHEAD * DAY_MS) {
      errors.endsOn = "Choose a date within 365 days.";
    }
  }

  const usesText = draft.maxUses.trim().replaceAll(",", "");
  const usesValue = /^\d{1,6}$/.test(usesText) ? Number(usesText) : null;
  if (
    usesValue === null ||
    usesValue < CODE_MAX_USES_MIN ||
    usesValue > CODE_MAX_USES_MAX
  ) {
    errors.maxUses = "Use a whole number from 1 to 1,000.";
  }

  if (Object.keys(errors).length > 0 || !endsIso || usesValue === null) {
    return { errors, payload: null };
  }
  return {
    errors,
    payload: { note, ends_at: endsIso, max_uses: usesValue },
  };
}

export function isRegistrationSettingsAlertError(caught: unknown): boolean {
  return (
    caught instanceof ApiError &&
    (caught.code === "email_not_configured" ||
      caught.code === "terms_required" ||
      caught.code === "password_unavailable")
  );
}

export const STALE_REGISTRATION_MESSAGE =
  "These settings changed in the meantime. Close this window to see the newest ones.";

export function registrationSettingsError(caught: unknown): string {
  if (isStaleRevision(caught)) return STALE_REGISTRATION_MESSAGE;
  if (!(caught instanceof ApiError))
    return "Registration settings could not be saved. Try again.";
  switch (caught.code) {
    case "email_not_configured":
      return "Set up email before opening registration.";
    case "terms_required":
      return "Give the address and the version of the terms first.";
    case "password_invalid":
      return "Your password is not correct.";
    case "password_rate_limited":
      return "Too many tries. Wait a few minutes, then try again.";
    case "password_unavailable":
      return "Your password could not be checked right now. Try again in a minute.";
  }
  if (caught.status === 422) return "Check the support address and terms.";
  return "Registration settings could not be saved. Try again.";
}

export function registrationCodeError(
  caught: unknown,
  fallback: string,
): string {
  if (!(caught instanceof ApiError)) return fallback;
  if (caught.status === 422)
    return "Check the note, end date, and maximum uses.";
  if (caught.status === 404) return "This code does not exist any more.";
  return fallback;
}

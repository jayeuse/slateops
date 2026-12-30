import { ApiError } from "@/lib/api";
import { isStaleRevision } from "@/lib/api-errors";

import type {
  AccountLevel,
  AccountStatus,
  LevelLimit,
  LevelPreview,
  LicenseLevel,
  OwnNumbers,
  ServerAccount,
} from "./adapters/server-accounts-api";

// The words and checks of the pages Accounts and Licenses.

export const LEVEL_NAMES: Readonly<Record<AccountLevel, string>> = {
  free: "Free",
  office: "Office",
  headquarters: "Headquarters",
};

export const ACCOUNT_STATUS_WORDS: Readonly<Record<AccountStatus, string>> = {
  active: "Active",
  pending: "Not accepted yet",
  disabled: "Disabled",
};

export const LIMIT_NAMES: Readonly<Record<LevelLimit, string>> = {
  seats: "People",
  guests: "Guests",
  departments: "Departments",
  modules: "Modules in a department",
  records: "Records in a module",
  sheets: "Sheets",
  sheet_rows: "Rows in a sheet",
  invitation_emails: "Invitation emails in a day",
};

const NUMBER = new Intl.NumberFormat("en-US");

export function limitText(value: number | null): string {
  return value === null ? "No limit" : NUMBER.format(value);
}

/** The second line of an account's level; null when there is nothing to add. */
export function licenseNote(
  license: ServerAccount["license"],
  day: (value: string) => string,
): string | null {
  if (!license) return null;
  const name = LEVEL_NAMES[license.level];
  switch (license.phase) {
    case "none":
      return `${name} from ${day(license.starts)}`;
    case "active":
      return `Until ${day(license.ends)}`;
    case "grace":
    case "warning":
      return `Ended ${day(license.ends)}, still works for a short time`;
    case "ended":
      return `${name} ended ${day(license.ends)}`;
  }
}

/** The same day some months later; a day that the month lacks becomes its last day. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  const target = new Date(
    Date.UTC(
      last.getUTCFullYear(),
      last.getUTCMonth(),
      Math.min(date, last.getUTCDate()),
    ),
  );
  return target.toISOString().slice(0, 10);
}

/** Today for the server, which counts license days in UTC. */
export function serverToday(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

const MAX_LICENSE_YEARS = 5;

/** Why these two days cannot be a license; null when they can. */
export function licenseDatesError(
  starts: string,
  ends: string,
  today: string,
): string | null {
  if (!starts || !ends) return "Choose the first day and the last day.";
  if (ends < starts) return "The last day must be on or after the first day.";
  if (ends > addMonths(today, MAX_LICENSE_YEARS * 12))
    return `The last day can be at most ${MAX_LICENSE_YEARS} years from today.`;
  return null;
}

export type NumberDraft = Partial<Record<LevelLimit, string>>;
export type NumberErrors = Partial<Record<LevelLimit, string>>;

/** Read typed numbers against the lowest and highest value of each limit. */
export function readNumbers(
  draft: NumberDraft,
  level: LicenseLevel,
): { numbers: OwnNumbers; errors: NumberErrors } {
  const numbers: OwnNumbers = {};
  const errors: NumberErrors = {};
  for (const item of level.limits) {
    const text = (draft[item.limit] ?? "").trim().replaceAll(",", "");
    if (!text) continue;
    const value = /^\d{1,12}$/.test(text) ? Number(text) : null;
    if (value === null || value < item.min_value || value > item.max_value)
      errors[item.limit] =
        `Use a number from ${limitText(item.min_value)} to ${limitText(item.max_value)}.`;
    else numbers[item.limit] = value;
  }
  return { numbers, errors };
}

/** The numbers of a level that differ from its starting numbers. */
export function changedNumbers(
  numbers: OwnNumbers,
  level: LicenseLevel,
): OwnNumbers {
  return Object.fromEntries(
    level.limits
      .filter(
        (item) =>
          numbers[item.limit] !== undefined &&
          numbers[item.limit] !== item.default_value,
      )
      .map((item) => [item.limit, numbers[item.limit]]),
  );
}

/** True when a new number is below the present one, so an organization can go above it. */
export function lowersLevel(next: OwnNumbers, level: LicenseLevel): boolean {
  return level.limits.some((item) => {
    const value = next[item.limit] ?? item.default_value;
    if (value === null) return false;
    return item.value === null || value < item.value;
  });
}

/** What a refused change says. The person's input stays. */
export function serverChangeError(
  caught: unknown,
  stale: string,
  fallback: string,
): string {
  if (isStaleRevision(caught)) return stale;
  if (!(caught instanceof ApiError)) return fallback;
  switch (caught.code) {
    case "password_invalid":
      return "Your password is not correct.";
    case "password_rate_limited":
      return "Too many tries. Wait a few minutes, then try again.";
    case "account_owns_organization":
      return "This account owns an open organization. Pause the organization first.";
    case "account_pending":
      return "This person did not accept their invitation yet.";
    case "license_end_too_far":
      return `The last day can be at most ${MAX_LICENSE_YEARS} years from today.`;
  }
  if (caught.status === 422) return "Check the dates and the numbers.";
  if (caught.status === 404) return "This account does not exist any more.";
  return fallback;
}

/** What the check before a save found; null when every organization fits. */
export function organizationsAboveText(preview: LevelPreview): string | null {
  const above = preview.organizations_above;
  if (above === 0 && !preview.more) return null;
  const found =
    above === 0
      ? `None of the first ${limitText(preview.checked)} organizations goes above these numbers, but there are more that were not checked.`
      : `${preview.more ? "At least " : ""}${limitText(above)} ${above === 1 ? "organization goes" : "organizations go"} above these numbers.`;
  return `${found} In an organization above its limits, members and guests can only read. Nothing is deleted.`;
}

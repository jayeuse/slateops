import { ApiError } from "@/lib/api";
import type { RegistrationConfig, RegistrationRequest } from "@/lib/auth-api";

// Pure words, validation, and refusal mapping for /register and the sign-in link.

export const REGISTRATION_CLOSED_TITLE = "Registration is closed.";
export const REGISTRATION_CLOSED_TEXT =
  "Ask an administrator of your organization for an invitation.";
export const REGISTRATION_CODE_HELP = "You get the code from Slate Operations.";
export const REGISTRATION_ACCEPTED_TITLE = "Check your email";
export const REGISTRATION_ACCEPTED_TEXT =
  "Open the link in the email to choose your password. The link works for 24 hours.";
export const REGISTRATION_EMAIL_UNAVAILABLE =
  "Email is not set up right now. Try again later.";
export const REGISTRATION_TERMS_CHANGED =
  "The terms changed. Read the terms again, accept them, and try again.";
export const REGISTRATION_CODE_INVALID = "This code does not work.";
export const REGISTRATION_GENERIC_ERROR =
  "We could not create your account. Try again.";

export const REGISTRATION_NAME_MAX = 200;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type RegistrationDraft = {
  email: string;
  name: string;
  code: string;
  acceptedTerms: boolean;
};

export type RegistrationDraftErrors = Partial<
  Record<"email" | "name" | "code" | "acceptedTerms", string>
>;

export type RegistrationFailureKind =
  | "limited"
  | "closed"
  | "email"
  | "terms_changed"
  | "code_invalid"
  | "invalid"
  | "other";

export type RegistrationFailure = {
  kind: RegistrationFailureKind;
  message: string;
  /** True when the page should read GET /api/auth/registration again. */
  reloadConfig: boolean;
  /** True when an error reference helps support diagnose the failure. */
  reportReference: boolean;
};

/** Whole minutes to wait from a Retry-After header in seconds, rounded up. */
export function registrationWaitMinutes(
  retryAfter?: number | null,
): number | null {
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

export function registrationLimitedMessage(retryAfter?: number | null): string {
  const minutes = registrationWaitMinutes(retryAfter);
  if (minutes === null) return "Too many tries. Wait, then try again.";
  if (minutes === 1) return "Too many tries. Wait 1 minute, then try again.";
  return `Too many tries. Wait ${minutes} minutes, then try again.`;
}

/** True only for an absolute https:// URL without whitespace. */
export function isSafeTermsUrl(url: string | null | undefined): boolean {
  if (!url || /\s/.test(url) || !url.startsWith("https://")) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function canShowRegistrationLink(
  config: Pick<RegistrationConfig, "mode"> | null | undefined,
): boolean {
  return config?.mode === "code" || config?.mode === "open";
}

export function validateRegistrationDraft(
  draft: RegistrationDraft,
  config: Pick<RegistrationConfig, "mode" | "terms">,
): RegistrationDraftErrors {
  const errors: RegistrationDraftErrors = {};
  const email = draft.email.trim();
  if (!email) errors.email = "Enter your email address.";
  else if (!EMAIL_PATTERN.test(email) || email.length > 320)
    errors.email = "Enter a valid email address.";

  const name = draft.name.trim();
  if (!name) errors.name = "Enter your name.";
  else if (name.length > REGISTRATION_NAME_MAX)
    errors.name = "Use at most 200 characters.";

  if (config.mode === "code" && !draft.code.trim())
    errors.code = "Enter your registration code.";

  if (config.terms !== null && !draft.acceptedTerms)
    errors.acceptedTerms = "Accept the terms first.";

  return errors;
}

export function registrationPayload(
  draft: RegistrationDraft,
  config: Pick<RegistrationConfig, "mode" | "terms">,
): RegistrationRequest {
  return {
    email: draft.email.trim(),
    name: draft.name.trim(),
    code: config.mode === "code" ? draft.code.trim() : null,
    terms_version: config.terms ? config.terms.version : null,
  };
}

export function isRegistrationUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function registrationFailure(error: unknown): RegistrationFailure {
  if (error instanceof ApiError) {
    if (error.status === 429 || error.code === "registration_limited") {
      return {
        kind: "limited",
        message: registrationLimitedMessage(error.retryAfter),
        reloadConfig: false,
        reportReference: false,
      };
    }
    if (error.status === 403 && error.code === "registration_closed") {
      return {
        kind: "closed",
        message: REGISTRATION_CLOSED_TITLE,
        reloadConfig: true,
        reportReference: false,
      };
    }
    if (error.status === 503 && error.code === "email_not_configured") {
      return {
        kind: "email",
        message: REGISTRATION_EMAIL_UNAVAILABLE,
        reloadConfig: false,
        reportReference: false,
      };
    }
    if (error.status === 409 && error.code === "terms_changed") {
      return {
        kind: "terms_changed",
        message: REGISTRATION_TERMS_CHANGED,
        reloadConfig: true,
        reportReference: false,
      };
    }
    if (error.status === 403 && error.code === "registration_code_invalid") {
      return {
        kind: "code_invalid",
        message: REGISTRATION_CODE_INVALID,
        reloadConfig: false,
        reportReference: false,
      };
    }
    if (error.status === 422) {
      return {
        kind: "invalid",
        message: "Check your details and try again.",
        reloadConfig: false,
        reportReference: true,
      };
    }
  }
  return {
    kind: "other",
    message: REGISTRATION_GENERIC_ERROR,
    reloadConfig: false,
    reportReference: true,
  };
}

import {
  securitySettingsFormErrors,
  type SecuritySettingsFormFields,
} from "../access/adapters/security-api";
import { auditFieldLabel, auditKind } from "../manage/domain/audit-rules";

export const SERVER_TIMEOUT_CHOICES = {
  "15 minutes": 15,
  "30 minutes": 30,
  "60 minutes": 60,
  "8 hours": 480,
} as const;

export type ServerTimeoutLabel = keyof typeof SERVER_TIMEOUT_CHOICES;
export type ServerTimeoutMinutes =
  (typeof SERVER_TIMEOUT_CHOICES)[ServerTimeoutLabel];

export type ServerRulesWire = {
  revision: number;
  session_timeout_minutes: ServerTimeoutMinutes;
  session_retention_days: number;
  security_event_retention_days: number;
  password_min_length: number;
  password_require_mixed_case: boolean;
  password_require_number: boolean;
  session_absolute_lifetime_minutes: number | null;
  session_concurrent_limit: number | null;
  login_failed_attempt_threshold: number;
  login_window_minutes: number;
  login_cooldown_minutes: number;
};

export type ServerRulesPatch = {
  revision: number;
  session_timeout_minutes?: ServerTimeoutMinutes;
  session_retention_days?: number;
  security_event_retention_days?: number;
  password_min_length?: number;
  password_require_mixed_case?: boolean;
  password_require_number?: boolean;
  session_absolute_lifetime_minutes?: number | null;
  session_concurrent_limit?: number | null;
  login_failed_attempt_threshold?: number;
  login_window_minutes?: number;
  login_cooldown_minutes?: number;
};

export type ServerRulesFormFields = {
  minimumLength: string;
  requireMixedCase: boolean;
  requireNumber: boolean;
  timeout: ServerTimeoutLabel;
  absoluteLifetime: string;
  concurrentLimit: string;
  sessionRetention: string;
  eventRetention: string;
  loginThreshold: string;
  loginWindow: string;
  loginCooldown: string;
};

export type ServerRulesFormDraft = Partial<ServerRulesFormFields>;
export type ServerRulesFormErrors = Partial<
  Record<keyof ServerRulesFormFields, string>
>;

export function serverRulesFormFields(
  rules: ServerRulesWire,
): ServerRulesFormFields {
  const timeout = (
    Object.keys(SERVER_TIMEOUT_CHOICES) as ServerTimeoutLabel[]
  ).find(
    (label) => SERVER_TIMEOUT_CHOICES[label] === rules.session_timeout_minutes,
  );
  if (!timeout) throw new Error("Server rules could not be read.");
  return {
    minimumLength: String(rules.password_min_length),
    requireMixedCase: rules.password_require_mixed_case,
    requireNumber: rules.password_require_number,
    timeout,
    absoluteLifetime:
      rules.session_absolute_lifetime_minutes === null
        ? "Off"
        : String(rules.session_absolute_lifetime_minutes),
    concurrentLimit:
      rules.session_concurrent_limit === null
        ? "Off"
        : String(rules.session_concurrent_limit),
    sessionRetention: String(rules.session_retention_days),
    eventRetention: String(rules.security_event_retention_days),
    loginThreshold: String(rules.login_failed_attempt_threshold),
    loginWindow: String(rules.login_window_minutes),
    loginCooldown: String(rules.login_cooldown_minutes),
  };
}

export function serverRulesErrors(
  fields: ServerRulesFormFields,
): ServerRulesFormErrors {
  const full: SecuritySettingsFormFields = {
    ...fields,
    requireMfaAdmin: false,
    requireMfaMember: false,
    requireMfaGuest: false,
    mfaGrace: "0",
    ips: [],
    ipEntry: "",
  };
  const all = securitySettingsFormErrors(full);
  const errors: ServerRulesFormErrors = {};
  for (const key of Object.keys(fields) as (keyof ServerRulesFormFields)[]) {
    if (all[key]) errors[key] = all[key];
  }
  return errors;
}

export function serverRulesPatch(
  rules: ServerRulesWire,
  draft: ServerRulesFormDraft,
): ServerRulesPatch | null {
  const saved = serverRulesFormFields(rules);
  const patch: ServerRulesPatch = { revision: rules.revision };
  if (
    draft.minimumLength !== undefined &&
    draft.minimumLength !== saved.minimumLength
  )
    patch.password_min_length = Number(draft.minimumLength);
  if (
    draft.requireMixedCase !== undefined &&
    draft.requireMixedCase !== saved.requireMixedCase
  )
    patch.password_require_mixed_case = draft.requireMixedCase;
  if (
    draft.requireNumber !== undefined &&
    draft.requireNumber !== saved.requireNumber
  )
    patch.password_require_number = draft.requireNumber;
  if (draft.timeout !== undefined && draft.timeout !== saved.timeout)
    patch.session_timeout_minutes = SERVER_TIMEOUT_CHOICES[draft.timeout];
  if (
    draft.absoluteLifetime !== undefined &&
    draft.absoluteLifetime !== saved.absoluteLifetime
  )
    patch.session_absolute_lifetime_minutes =
      draft.absoluteLifetime === "Off" ? null : Number(draft.absoluteLifetime);
  if (
    draft.concurrentLimit !== undefined &&
    draft.concurrentLimit !== saved.concurrentLimit
  )
    patch.session_concurrent_limit =
      draft.concurrentLimit === "Off" ? null : Number(draft.concurrentLimit);
  for (const [field, key] of [
    ["sessionRetention", "session_retention_days"],
    ["eventRetention", "security_event_retention_days"],
    ["loginThreshold", "login_failed_attempt_threshold"],
    ["loginWindow", "login_window_minutes"],
    ["loginCooldown", "login_cooldown_minutes"],
  ] as const) {
    const value = draft[field];
    if (value !== undefined && value !== saved[field])
      patch[key] = Number(value);
  }
  return Object.keys(patch).length > 1 ? patch : null;
}

const SERVER_RULE_LABELS: Readonly<
  Record<keyof ServerRulesFormFields, string>
> = {
  minimumLength: "Minimum password length",
  requireMixedCase: "Require uppercase and lowercase",
  requireNumber: "Require a number",
  timeout: "Session timeout",
  absoluteLifetime: "Longest session",
  concurrentLimit: "Sessions per person",
  sessionRetention: "Keep session history",
  eventRetention: "Keep security events",
  loginThreshold: "Failed attempts before lockout",
  loginWindow: "Within",
  loginCooldown: "Lock for",
};

function formatRuleValue(
  key: keyof ServerRulesFormFields,
  value: string | boolean,
): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (key === "sessionRetention" || key === "eventRetention")
    return `${value} ${value === "1" ? "day" : "days"}`;
  if (
    (key === "absoluteLifetime" ||
      key === "loginWindow" ||
      key === "loginCooldown") &&
    value !== "Off"
  )
    return `${value} ${value === "1" ? "minute" : "minutes"}`;
  if (key === "concurrentLimit" && value !== "Off") return `Up to ${value}`;
  return value;
}

/** Label and value rows for the latest rules shown after a stale-revision conflict. */
export function serverRulesChangedSummary(
  previous: ServerRulesWire | null,
  latest: ServerRulesWire,
): { label: string; value: string }[] {
  const latestFields = serverRulesFormFields(latest);
  const previousFields = previous ? serverRulesFormFields(previous) : null;
  const keys = Object.keys(
    SERVER_RULE_LABELS,
  ) as (keyof ServerRulesFormFields)[];
  const changed = previousFields
    ? keys.filter((key) => latestFields[key] !== previousFields[key])
    : keys;
  const shown = changed.length > 0 ? changed : keys;
  return shown.map((key) => ({
    label: SERVER_RULE_LABELS[key],
    value: formatRuleValue(key, latestFields[key]),
  }));
}

/** Server-admin labels overriding on-premise owner/license words. */
const SERVER_ENTITY_LABELS: Readonly<Record<string, string>> = {
  platform_settings: "Server rules",
  platform_operators: "Server admin",
  backup_policies: "Backup schedule",
  backup_runs: "Backup",
  backup_export_operations: "Backup export",
  update_statuses: "Update check",
  installation_licenses: "Edition",
  users: "Account",
  account_licenses: "License",
  license_levels: "License level",
};

export const SERVER_AUDIT_ENTITY_OPTIONS = [
  { id: "", label: "All kinds" },
  { id: "platform_settings", label: "Server rules" },
  { id: "platform_operators", label: "Server admin" },
  { id: "backup_policies", label: "Backup schedule" },
  { id: "backup_runs", label: "Backup" },
  { id: "backup_export_operations", label: "Backup export" },
  { id: "update_statuses", label: "Update check" },
  { id: "users", label: "Account" },
  { id: "account_licenses", label: "License" },
  { id: "license_levels", label: "License level" },
] as const;

export function serverAuditKindLabel(entityType: string): string {
  if (Object.hasOwn(SERVER_ENTITY_LABELS, entityType))
    return SERVER_ENTITY_LABELS[entityType]!;
  return auditKind(entityType).noun;
}

const SERVER_AUDIT_FIELD_LABELS: Readonly<Record<string, string>> = {
  session_timeout_minutes: "Session timeout",
  session_absolute_lifetime_minutes: "Longest session",
  session_concurrent_limit: "Sessions per person",
  session_retention_days: "Keep session history",
  security_event_retention_days: "Keep security events",
  password_min_length: "Minimum password length",
  password_require_mixed_case: "Require uppercase and lowercase",
  password_require_number: "Require a number",
  login_failed_attempt_threshold: "Failed attempts before lockout",
  login_window_minutes: "Within",
  login_cooldown_minutes: "Lock for",
};

export function serverAuditFieldLabel(field: string): string {
  if (Object.hasOwn(SERVER_AUDIT_FIELD_LABELS, field))
    return SERVER_AUDIT_FIELD_LABELS[field]!;
  return auditFieldLabel(field);
}

const SERVER_REASON_LABELS: Readonly<Record<string, string>> = {
  request_accepted: "Recovery request accepted",
  credentials_rejected: "Sign-in was not accepted",
  source_not_allowed: "Address is outside the allowed list",
  failed_attempt_limit: "Failed-attempt limit reached",
  mfa_required: "Two-step verification required",
  ip_not_allowed: "Address is outside the allowed list",
};

export function serverSecurityReasonLabel(
  reason: string | null,
): string | null {
  if (!reason) return null;
  return Object.hasOwn(SERVER_REASON_LABELS, reason)
    ? SERVER_REASON_LABELS[reason]!
    : null;
}

export const SERVER_AUDIT_ACTION_VERBS = {
  create: "Created",
  update: "Changed",
  delete: "Deleted",
} as const;

import type { SecuritySettingsFormFields } from "../adapters/security-api";
import { counted } from "@/lib/counted";
import { listCountText } from "@/lib/list-pagination";

/**
 * The installation defaults of the rare policy settings, as the form shows
 * them. They mirror the column defaults of the platform settings and the
 * organization (`backend/app/systems/manage/workspace/models.py`).
 */
const advancedDefaults = {
  minimumLength: "12",
  requireMixedCase: true,
  requireNumber: false,
  absoluteLifetime: "Off",
  concurrentLimit: "Off",
  sessionRetention: "365",
  eventRetention: "365",
  loginThreshold: "5",
  loginWindow: "15",
  loginCooldown: "15",
} as const satisfies Partial<SecuritySettingsFormFields>;

/** The one quiet line on the cloud Security rules form. */
export const CLOUD_POLICY_LINE =
  "Password and session rules are the same for everyone. You find them in Account settings.";

/**
 * The settings in the policy's Advanced block whose value differs from the
 * default (the Advanced Last Rule): the address list counts once. In the
 * cloud only the organization's own address list is shown.
 */
export function advancedPolicySetCount(
  fields: SecuritySettingsFormFields,
  cloud = false,
): number {
  const changed = cloud
    ? 0
    : (
        Object.keys(advancedDefaults) as (keyof typeof advancedDefaults)[]
      ).filter((key) => fields[key] !== advancedDefaults[key]).length;
  return changed + (fields.ips.length > 0 ? 1 : 0);
}

/** The one-line policy summary on the Security page, part by part. */
export function policySummaryParts(
  fields: SecuritySettingsFormFields,
  cloud = false,
): string[] {
  const roles = [
    fields.requireMfaAdmin ? "administrators" : null,
    fields.requireMfaMember ? "members" : null,
    fields.requireMfaGuest ? "guests" : null,
  ].filter((role): role is string => role !== null);
  const twoStep =
    roles.length === 0
      ? "Two-step optional"
      : roles.length === 3
        ? "Two-step for everyone"
        : `Two-step for ${roles.join(", ")}`;
  if (cloud) return [twoStep];
  const [amount, unit = ""] = fields.timeout.split(" ");
  return [
    `${fields.minimumLength}-character passwords`,
    twoStep,
    `${amount}-${unit.replace(/s$/, "")} timeout`,
    ...(fields.absoluteLifetime !== "Off" && fields.absoluteLifetime !== ""
      ? [`${fields.absoluteLifetime}-minute lifetime`]
      : []),
    ...(fields.concurrentLimit !== "Off" && fields.concurrentLimit !== ""
      ? [`Up to ${fields.concurrentLimit} sessions`]
      : []),
  ];
}

/**
 * The consequence line of End all remote sessions. `more` means the read
 * held only the first page, so the people are a lower bound.
 */
export function endAllSessionsSentence(
  count: {
    sessions: number;
    people: number;
    more: boolean;
    /** The session total is capped at 10,000 (U1 to U3). */
    sessionsCapped?: boolean;
  } | null,
): string {
  const stays = "Your current session stays.";
  if (count === null) return `Signs out every other session. ${stays}`;
  const people = counted(count.people, "person", "people");
  return `Signs out ${listCountText(count.sessions, count.sessionsCapped ?? false, "session", "sessions")} on ${
    count.more ? "at least " : ""
  }${people}. ${stays}`;
}

type SessionDevice = {
  device: string;
  browser: string;
  ip_address: string | null;
};

function knownParts(session: SessionDevice) {
  return [session.device, session.browser].filter((part) => part !== "Unknown");
}

/** The device in a sentence or a name ("Mobile Chrome", "unknown device"). */
export function sessionDeviceWords(session: SessionDevice): string {
  const parts = knownParts(session);
  return parts.length ? parts.join(" ") : "unknown device";
}

/** The device line of a session row: known parts only, then the address. */
export function sessionDetail(session: SessionDevice): string {
  const parts = knownParts(session);
  return [
    ...(parts.length ? parts : ["Unknown device"]),
    ...(session.ip_address ? [`Sign-in address: ${session.ip_address}`] : []),
  ].join(" · ");
}

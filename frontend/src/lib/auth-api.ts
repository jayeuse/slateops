import { z } from "zod";

import { ApiError, apiFetch, refreshBrowserSession } from "@/lib/api";
import { announceIdentityChange } from "@/lib/session-broadcast";
import {
  currentOrganizationId,
  setCurrentOrganizationId,
} from "@/lib/organization-context";

const authenticatedResponse = z.object({
  authenticated: z.literal(true),
  setup_required: z.boolean(),
});
const noContentResponse = z.null();
const emailRequestResponse = z
  .object({ confirmation_required: z.literal(true) })
  .strict();
const emailConfirmationResponse = z.discriminatedUnion("authenticated", [
  z
    .object({
      authenticated: z.literal(false),
      confirmation_required: z.literal(true),
    })
    .strict(),
  z
    .object({
      authenticated: z.literal(true),
      confirmation_required: z.literal(false),
      setup_required: z.boolean(),
    })
    .strict(),
]);
export const deploymentModeSchema = z.enum(["on_premise", "cloud"]);
export type DeploymentMode = z.output<typeof deploymentModeSchema>;
export const defaultOrganizationBlockedSchema = z
  .enum([
    "mfa_required",
    "ip_not_allowed",
    "organization_required",
    "organization_sign_in_required",
    "organization_paused",
  ])
  .nullable();
const sessionResponse = z.discriminatedUnion("authenticated", [
  z.object({
    authenticated: z.literal(true),
    user_id: z.string().uuid(),
    setup_required: z.boolean(),
    default_organization_blocked: defaultOrganizationBlockedSchema,
    // The organization a tab without its own choice opens; null when the
    // person must choose. Older servers omit it: the tab follows the session.
    organization_id: z.string().uuid().nullable().optional(),
  }),
  z.object({ authenticated: z.literal(false) }),
]);
const accessLevel = z.enum(["read", "write", "manage"]);
export const accountRoleSchema = z.enum(["admin", "member", "guest"]);
// Profile reads the same reply and refuses any field these do not name.
export const accessEntrySchema = z.object({
  department_id: z.string().uuid(),
  module_id: z.string().uuid().nullable(),
  level: accessLevel,
});
export const membershipSchema = z.object({
  org_id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string(),
  role: accountRoleSchema,
  paused: z.boolean().default(false),
});
const passwordRulesResponse = z.object({
  min_length: z.number().int(),
  max_length: z.number().int(),
  mixed_case: z.boolean(),
  number: z.boolean(),
});
const sessionRulesResponse = z.object({
  quiet_minutes: z.number().int(),
  longest_minutes: z.number().int().nullable(),
  most_sessions: z.number().int().nullable(),
});
const authMeResponse = z.object({
  id: z.string().uuid(),
  email: z.string().optional(),
  username: z.string(),
  display_name: z.string().nullable(),
  avatar_file_id: z.string().uuid().nullable(),
  role: accountRoleSchema.nullable(),
  default_organization_blocked: defaultOrganizationBlockedSchema,
  access: z.array(accessEntrySchema),
  memberships: z.array(membershipSchema),
  pending_invitations: z.array(
    membershipSchema.extend({
      id: z.string().uuid(),
      expires_at: z.string(),
    }),
  ),
  current_organization: membershipSchema
    .extend({
      access: z.array(accessEntrySchema),
      owner: z.boolean().default(false),
    })
    .nullable(),
  operator: z.boolean().default(false),
  deployment_mode: deploymentModeSchema.default("on_premise"),
  // DEC-0042: a temporary password is set; every other call answers 403.
  password_change_required: z.boolean().default(false),
  can_create_organization: z.boolean().default(false),
  device_recovery_at: z.iso.datetime({ offset: true }).nullable().default(null),
});

/** The server's new-password rules (R16). The routes answer 404 on premise. */
export type PasswordRules = {
  minLength: number;
  maxLength: number;
  mixedCase: boolean;
  number: boolean;
};
export type SessionRules = {
  quietMinutes: number;
  longestMinutes: number | null;
  mostSessions: number | null;
};
export type SessionStatus = z.output<typeof sessionResponse>;
export const sessionRecheckEvent = "slateops:session-recheck";
export function requestSessionRecheck() {
  window.dispatchEvent(new Event(sessionRecheckEvent));
}
export const organizationLeftEvent = "slateops:organization-left";
/** The person ended their own membership: nothing of that organization stays. */
export function announceOrganizationLeft() {
  window.dispatchEvent(new Event(organizationLeftEvent));
}
export const serverMfaRequiredEvent = "slateops:server-mfa-required";
export function requestServerMfaGate() {
  window.dispatchEvent(new Event(serverMfaRequiredEvent));
}
export type AccessLevel = z.output<typeof accessLevel>;
/** The access level as people read it. */
export const levelLabels: Record<AccessLevel, string> = {
  read: "Read",
  write: "Write",
  manage: "Manage",
};
/** Each level includes the ones with a lower rank. */
export const levelRank: Record<AccessLevel, number> = {
  read: 1,
  write: 2,
  manage: 3,
};
/** A module entry wins over its department entry. An admin has no entries. */
export type AccessEntry = {
  departmentId: string;
  moduleId: string | null;
  level: AccessLevel;
};
export type AccountRole = z.output<typeof accountRoleSchema>;
/** The membership role as people read it ("Administrator", "Member", "Guest"). */
export const membershipRoleLabels: Record<AccountRole, string> = {
  admin: "Administrator",
  member: "Member",
  guest: "Guest",
};
/** One organization the account belongs to, as `/auth/me` lists it. */
export type OrganizationMembership = {
  orgId: string;
  name: string;
  slug: string;
  role: AccountRole;
  paused?: boolean;
};
export type PendingInvitation = OrganizationMembership & {
  id: string;
  expiresAt: string;
};
export type AuthMe = {
  id: string;
  email?: string;
  username: string;
  displayName: string | null;
  avatarFileId: string | null;
  /** The role of the current organization's membership; null without one. */
  role: AccountRole | null;
  access: AccessEntry[];
  defaultOrganizationBlocked: z.output<typeof defaultOrganizationBlockedSchema>;
  memberships: OrganizationMembership[];
  pendingInvitations: PendingInvitation[];
  currentOrganization: OrganizationMembership | null;
  /** The account owns the current organization: it alone changes sensitive security. */
  organizationOwner: boolean;
  /** The account owns the installation: it changes installation-wide sign-in policy. */
  operator: boolean;
  /** Deployment mode reported by the backend; defaults to on_premise. */
  deploymentMode?: DeploymentMode;
  /** The account must choose a new password before anything else (DEC-0042). */
  passwordChangeRequired: boolean;
  /** True only in the cloud when the account may create its own organization. */
  canCreateOrganization?: boolean;
  /** Scheduled removal time of a confirmed lost-device wait, or null. */
  deviceRecoveryAt?: string | null;
};

/** The installation is the cloud service, not a server at a customer. */
export function isCloud(
  identity: Pick<AuthMe, "deploymentMode"> | null | undefined,
): boolean {
  return identity?.deploymentMode === "cloud";
}

/** True only for the cloud installation's server admin (no organization). */
export function isServerAdmin(
  identity: Pick<AuthMe, "operator" | "deploymentMode"> | null | undefined,
): boolean {
  return identity?.operator === true && isCloud(identity);
}

function membership(
  value: z.output<typeof membershipSchema>,
): OrganizationMembership {
  return {
    orgId: value.org_id,
    name: value.name,
    slug: value.slug,
    role: value.role,
    paused: value.paused,
  };
}

function authMe(current: z.output<typeof authMeResponse>): AuthMe {
  const organization = current.current_organization;
  return {
    id: current.id,
    email: current.email,
    username: current.username,
    displayName: current.display_name,
    avatarFileId: current.avatar_file_id,
    // Navigation and admission follow the current organization's membership.
    role: organization?.role ?? null,
    defaultOrganizationBlocked: current.default_organization_blocked,
    access: (organization?.access ?? []).map((entry) => ({
      departmentId: entry.department_id,
      moduleId: entry.module_id,
      level: entry.level,
    })),
    memberships: current.memberships.map(membership),
    pendingInvitations: current.pending_invitations.map((invitation) => ({
      ...membership(invitation),
      id: invitation.id,
      expiresAt: invitation.expires_at,
    })),
    currentOrganization: organization ? membership(organization) : null,
    organizationOwner: organization?.owner ?? false,
    operator: current.operator,
    deploymentMode: current.deployment_mode,
    passwordChangeRequired: current.password_change_required,
    canCreateOrganization: current.can_create_organization,
    deviceRecoveryAt: current.device_recovery_at,
  };
}

export async function getAuthMe(signal?: AbortSignal): Promise<AuthMe> {
  return authMe(
    await apiFetch("/auth/me", authMeResponse, {
      cache: "no-store",
      signal,
      refreshOnUnauthorized: false,
    }),
  );
}

/** Public new-password rules (R16); 404 on premise. */
export async function getPasswordRules(
  signal?: AbortSignal,
): Promise<PasswordRules> {
  const rules = await apiFetch("/auth/password-rules", passwordRulesResponse, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
  return {
    minLength: rules.min_length,
    maxLength: rules.max_length,
    mixedCase: rules.mixed_case,
    number: rules.number,
  };
}

/** Signed-in session rules (R16); 404 on premise. */
export async function getSessionRules(
  signal?: AbortSignal,
): Promise<SessionRules> {
  const rules = await apiFetch("/auth/session-rules", sessionRulesResponse, {
    cache: "no-store",
    signal,
  });
  return {
    quietMinutes: rules.quiet_minutes,
    longestMinutes: rules.longest_minutes,
    mostSessions: rules.most_sessions,
  };
}

/**
 * Saves `orgId` as the session's active organization, the default for tabs
 * and streams that name none. A gated organization refuses with 403.
 */
export async function selectOrganization(
  orgId: string,
  signal?: AbortSignal,
): Promise<AuthMe> {
  return authMe(
    await apiFetch("/auth/session/organization", authMeResponse, {
      method: "POST",
      body: JSON.stringify({ org_id: orgId }),
      headers: { "X-Org": orgId },
      signal,
      refreshOnUnauthorized: false,
    }),
  );
}

/** Creates the signed-in account's cloud organization and activates it. */
export async function createOrganization(
  name: string,
  timezone: string,
  signal?: AbortSignal,
): Promise<AuthMe> {
  return authMe(
    await apiFetch("/auth/organizations", authMeResponse, {
      method: "POST",
      body: JSON.stringify({ name, timezone }),
      signal,
      refreshOnUnauthorized: false,
    }),
  );
}

/** Joins the signed-in account to the organization of a pending invitation. */
export async function acceptOrganizationInvitation(
  invitationId: string,
  signal?: AbortSignal,
) {
  return apiFetch(
    `/auth/invitations/${encodeURIComponent(invitationId)}/accept`,
    noContentResponse,
    { method: "POST", signal, refreshOnUnauthorized: false },
  );
}

/** `login` is an email address or a username; the server's field stays `email`. */
export async function signIn(login: string, password: string) {
  const session = await apiFetch("/auth/login", authenticatedResponse, {
    method: "POST",
    body: JSON.stringify({ email: login, password }),
    refreshOnUnauthorized: false,
  });
  announceIdentityChange();
  return session;
}

export async function signOut() {
  const result = await apiFetch("/auth/logout", noContentResponse, {
    method: "POST",
    refreshOnUnauthorized: false,
  });
  announceIdentityChange();
  return result;
}

/** This landing-page probe never refreshes an occupied or expired browser context. */
export async function probeEmailConfirmationSession(
  signal?: AbortSignal,
): Promise<SessionStatus> {
  return apiFetch("/auth/session", sessionResponse, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

export async function requestEmailChange(
  email: string,
  currentPassword: string,
  signal?: AbortSignal,
) {
  return apiFetch("/auth/me/email", emailRequestResponse, {
    method: "POST",
    body: JSON.stringify({ email, current_password: currentPassword }),
    signal,
    refreshOnUnauthorized: false,
  });
}

export async function completeEmailChange(
  tokenHash: string,
  signal?: AbortSignal,
) {
  const confirmation = await apiFetch(
    "/auth/email/complete",
    emailConfirmationResponse,
    {
      method: "POST",
      body: JSON.stringify({ token_hash: tokenHash }),
      signal,
      refreshOnUnauthorized: false,
    },
  );
  // A confirmation that signs this browser in changes the signed-in account.
  if (confirmation.authenticated) announceIdentityChange();
  return confirmation;
}

function isStaleOrganization(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 ||
      (error.status === 403 &&
        (error.code === "organization_required" ||
          error.code === "organization_sign_in_required" ||
          error.code === "organization_paused")))
  );
}

/**
 * Reads the session in the tab's organization. A tab organization the
 * account can no longer enter (removed membership, deleted organization) is
 * forgotten, and the read repeats against the session's active organization.
 */
async function readSession(signal?: AbortSignal): Promise<SessionStatus> {
  const read = () =>
    apiFetch("/auth/session", sessionResponse, {
      cache: "no-store",
      signal,
      refreshOnUnauthorized: false,
    });
  try {
    return await read();
  } catch (error) {
    if (currentOrganizationId() === null || !isStaleOrganization(error))
      throw error;
    setCurrentOrganizationId(null);
    return read();
  }
}

export async function getSessionStatus(
  signal?: AbortSignal,
): Promise<SessionStatus> {
  const current = await readSession(signal);
  if (current.authenticated) return current;
  const refreshed = await refreshBrowserSession();
  if (refreshed === "rejected") return current;
  if (refreshed === "unavailable")
    throw new ApiError(503, "Authentication is temporarily unavailable");
  return readSession(signal);
}

export async function completeInvitation(tokenHash: string, password: string) {
  return apiFetch("/auth/invitations/complete", noContentResponse, {
    method: "POST",
    body: JSON.stringify({ token_hash: tokenHash, password }),
    refreshOnUnauthorized: false,
  });
}

export async function requestRecovery(email: string) {
  return apiFetch("/auth/recovery/request", noContentResponse, {
    method: "POST",
    body: JSON.stringify({ email }),
    refreshOnUnauthorized: false,
  });
}

export async function completeRecovery(tokenHash: string, password: string) {
  return apiFetch("/auth/recovery/complete", noContentResponse, {
    method: "POST",
    body: JSON.stringify({ token_hash: tokenHash, password }),
    refreshOnUnauthorized: false,
  });
}

export type RegistrationMode = "closed" | "code" | "open";
export type RegistrationTerms = { url: string; version: string };
export type RegistrationConfig = {
  mode: RegistrationMode;
  terms: RegistrationTerms | null;
  support_email: string | null;
};
export type RegistrationRequest = {
  email: string;
  name: string;
  code: string | null;
  terms_version: string | null;
};
export type RegistrationAccepted = { status: "accepted" };

/** Public registration settings (cloud only; 404 on premise). */
export async function getRegistration(
  signal?: AbortSignal,
): Promise<RegistrationConfig> {
  // Built inside the call so bundlers drop these schemas from routes that omit it.
  const schema = z.strictObject({
    mode: z.enum(["closed", "code", "open"]),
    terms: z
      .strictObject({
        url: z
          .string()
          .url()
          .refine((url) => url.startsWith("https://")),
        version: z.string().min(1),
      })
      .nullable(),
    support_email: z.string().min(1).nullable(),
  });
  return apiFetch("/auth/registration", schema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/** Submits a registration request; the server always answers 202 when accepted. */
export async function submitRegistration(
  request: RegistrationRequest,
  signal?: AbortSignal,
): Promise<RegistrationAccepted> {
  const schema = z.strictObject({ status: z.literal("accepted") });
  return apiFetch("/auth/registration", schema, {
    method: "POST",
    body: JSON.stringify(request),
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

export type JoinPreviewState = "open" | "member" | "waiting" | "invited";
export type JoinOrganizationPreview = {
  organization: { name: string; logo_url: string | null };
  role: AccountRole;
  approval: boolean;
  state: JoinPreviewState;
};
export type JoinResultKind = "joined" | "waiting" | "member" | "invited";
export type JoinResult = {
  result: JoinResultKind;
  organization_id: string | null;
};
export type MyJoinRequestStatus = "waiting" | "declined";
export type MyJoinRequest = {
  id: string;
  organization_name: string;
  status: MyJoinRequestStatus;
  created_at: string;
};
export type MyJoinRequestsResponse = {
  items: MyJoinRequest[];
};

/** Previews an invite link (cloud only; works signed out and signed in). */
export async function previewJoin(
  code: string,
  signal?: AbortSignal,
): Promise<JoinOrganizationPreview> {
  const schema = z.strictObject({
    organization: z.strictObject({
      name: z.string().min(1),
      logo_url: z.string().min(1).nullable(),
    }),
    role: accountRoleSchema,
    approval: z.boolean(),
    state: z.enum(["open", "member", "waiting", "invited"]),
  });
  return apiFetch("/auth/join/preview", schema, {
    method: "POST",
    body: JSON.stringify({ code }),
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/** Uses an invite link for the signed-in account (cloud only). */
export async function joinWithCode(
  code: string,
  signal?: AbortSignal,
): Promise<JoinResult> {
  const schema = z
    .strictObject({
      result: z.enum(["joined", "waiting", "member", "invited"]),
      organization_id: z.uuid().nullable(),
    })
    .refine((value) =>
      value.result === "joined" || value.result === "member"
        ? value.organization_id !== null
        : value.organization_id === null,
    );
  return apiFetch("/auth/join", schema, {
    method: "POST",
    body: JSON.stringify({ code }),
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/** Lists waiting and recent declined join requests of the signed-in person. */
export async function listMyJoinRequests(
  signal?: AbortSignal,
): Promise<MyJoinRequestsResponse> {
  const schema = z.strictObject({
    items: z.array(
      z.strictObject({
        id: z.uuid(),
        organization_name: z.string().min(1),
        status: z.enum(["waiting", "declined"]),
        created_at: z.iso.datetime({ offset: true }),
      }),
    ),
  });
  return apiFetch("/auth/my-join-requests", schema, {
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

/** Withdraws a waiting join request or hides a declined one. */
export async function removeMyJoinRequest(
  requestId: string,
  signal?: AbortSignal,
): Promise<void> {
  const id = z.uuid().parse(requestId);
  await apiFetch(`/auth/my-join-requests/${encodeURIComponent(id)}`, z.null(), {
    method: "DELETE",
    cache: "no-store",
    signal,
    refreshOnUnauthorized: false,
  });
}

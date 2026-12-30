"use client";

import { EditionBanner } from "@/components/systems/shared/components/edition-banner";
import type { ReactNode } from "react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { AppShell, ShellDeviceRecoveryBanner } from "@/components/app-shell";
import NotFound from "@/app/not-found";
import { useServerUnreachable } from "@/components/server-connection-banner";
import { SessionConnectionStatus } from "@/components/session-connection-status";
import { AppQueryProvider } from "@/components/query-provider";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import {
  clearAccessDraftsForAccountChange,
  clearVerifiedWorkspaceSessionSnapshot,
  keepAccessDraftsForVerifiedWorkspaceUser,
  VerifiedWorkspaceIdentityProvider,
  WorkspaceSignOutProvider,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  acceptOrganizationInvitation,
  getAuthMe,
  getSessionStatus,
  isCloud,
  isServerAdmin,
  requestSessionRecheck,
  selectOrganization,
  organizationLeftEvent,
  serverMfaRequiredEvent,
  sessionRecheckEvent,
  signOut,
  type AuthMe,
  type OrganizationMembership,
  type PendingInvitation,
} from "@/lib/auth-api";
import { canOfferCreateOrganization } from "@/lib/create-organization";
import {
  ApiError,
  refreshBrowserSession,
  resetBrowserSessionRefresh,
} from "@/lib/api";
import {
  currentOrganizationId,
  lastOrganizationId,
  setCurrentOrganizationId,
} from "@/lib/organization-context";
import {
  lastOrganizationToOpen,
  openRefusalKind,
  type OpenRefusalKind,
} from "@/lib/last-organization";
import { subscribeIdentityChanges } from "@/lib/session-broadcast";
import { toast } from "@/components/ui/toast";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  apiErrorReference,
  isAdmissionRefusal,
  type ApiErrorText,
} from "@/lib/api-errors";
import { referenceViewerFor, setReferenceViewer } from "@/lib/reference-viewer";
import { useErrorText } from "@/lib/use-error-text";
import {
  WorkspaceNavigationGuardProvider,
  GuardedWorkspaceLink,
} from "@/components/workspace-navigation-guard";
import { getMfaStatus, type MfaStatus } from "@/lib/mfa-api";
import {
  PASSWORD_CHANGE_ROUTE,
  subscribePasswordChangeRequired,
} from "@/lib/password-change-signal";
import {
  MfaFlowContext,
  MfaCleanupNotice,
  useMfaController,
} from "@/components/mfa-flow";

type AppPageProps = {
  children: ReactNode;
};

type SessionCheck =
  "valid" | "setup" | "invalid" | "unavailable" | "mfa" | "network";
type GateCheck =
  SessionCheck | "organization" | "not-found" | "redirect-server";

// Loaded only when the cloud server admin signs in, keeping /server out of
// the normal app's cold bundle.
const ServerShell = lazy(() =>
  import("@/components/systems/server/server-shell").then((module) => ({
    default: module.ServerShell,
  })),
);
// Most sessions open an organization directly, so the gate stays out of the
// cold JS budget.
const OrganizationGate = lazy(() =>
  import("@/components/organization-gate").then((module) => ({
    default: module.OrganizationGate,
  })),
);
// Loaded only when a sign-in needs the second step.
const MfaPresentation = lazy(() =>
  import("@/components/mfa-presentation").then((module) => ({
    default: module.MfaPresentation,
  })),
);
// Loaded only when a cloud account uses lost-device recovery at the MFA gate.
const MfaRecoveryGate = lazy(() =>
  import("@/components/mfa-recovery/mfa-recovery-gate").then((module) => ({
    default: module.MfaRecoveryGate,
  })),
);

/** The account's organizations when the session has none to open. */
type OrganizationChoice = {
  accountId: string;
  memberships: OrganizationMembership[];
  invitations: PendingInvitation[];
  canCreateOrganization: boolean;
  /** The automatic open of the last organization was refused (DR-13.3). */
  refusal?: { organization: string; kind: OpenRefusalKind; reference?: string };
};

// The shortest persisted workspace idle policy is fifteen minutes. Renewal
// is initiated by trusted input, never by a timer or background request.
const activityRenewalInterval = 5 * 60_000;

/** Account routes stay reachable without an organization: the profile, Account settings, and Preferences. */
function isAccountRoute(pathname: string) {
  return (
    pathname === "/profile" ||
    pathname === "/settings" ||
    pathname === "/settings/appearance" ||
    pathname === "/preferences"
  );
}

function isServerRoute(pathname: string) {
  return pathname === "/server" || pathname.startsWith("/server/");
}

/**
 * The account routes of the cloud server admin. No other person sees this
 * account, so it has no profile page.
 */
function isServerAdminAccountRoute(pathname: string) {
  return isAccountRoute(pathname) && pathname !== "/profile";
}

/**
 * The pages of the server admin need two-step verification with an
 * authenticator that still exists. `refused`: the server asked for it just
 * now. When nothing is missing after that, the finished setup would be a page
 * without a way out, so the notice with "Try again" shows instead.
 */
async function checkServerAdminMfa(
  refused: boolean,
  signal: AbortSignal,
): Promise<{
  result: "valid" | "mfa" | "unavailable";
  mfaStatus: MfaStatus | null;
}> {
  try {
    const mfaStatus = await getMfaStatus(signal);
    const verified =
      mfaStatus.assurance_level === "aal2" &&
      mfaStatus.factors.some(
        (factor) =>
          factor.factor_type === "totp" && factor.status === "verified",
      );
    if (!verified) return { result: "mfa", mfaStatus };
    return { result: refused ? "unavailable" : "valid", mfaStatus };
  } catch {
    return { result: "mfa", mfaStatus: null };
  }
}

type CheckQueue = {
  active: boolean;
  queued: { pathname: string; version: number } | null;
  nextVersion: number;
  requestId: number;
  controller: AbortController | null;
};

function supersedeSessionCheck(current: CheckQueue) {
  current.nextVersion += 1;
  current.requestId += 1;
  const controller = current.controller;
  current.controller = null;
  current.queued = null;
  current.active = false;
  controller?.abort();
}

function SessionVerificationMessage({
  draftCleanupFailed,
  unavailable,
  onRetry,
  onSignOut,
  signOutError,
}: {
  draftCleanupFailed: boolean;
  unavailable: boolean;
  onRetry: () => void;
  onSignOut?: () => void;
  /** A failed sign-out and its request's reference (D1.4). */
  signOutError?: ApiErrorText | null;
}) {
  return (
    <div className="mx-auto max-w-sm px-6">
      {draftCleanupFailed ? (
        <Alert variant="destructive">
          We could not clear saved Access drafts in this tab. Close this tab
          before another person signs in, or clear this site&apos;s session data
          and retry.
        </Alert>
      ) : unavailable ? (
        <Alert variant="destructive">
          We can’t verify your session right now. Your sign-in details are still
          available.
        </Alert>
      ) : null}
      {(unavailable || draftCleanupFailed) && (
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <Button onClick={onRetry} type="button">
            {unavailable ? "Try again" : "Check again"}
          </Button>
          {onSignOut && (
            <Button variant="outline" onClick={onSignOut} type="button">
              Sign out
            </Button>
          )}
        </div>
      )}
      {signOutError && (
        <Alert
          variant="destructive"
          className="mt-3"
          reference={signOutError.reference}
        >
          Sign-out could not finish. Try again.
        </Alert>
      )}
    </div>
  );
}

/**
 * A background check confirmed the same account: read who is signed in
 * again, without a cover, so a changed role reaches the open page.
 */
function RefreshIdentityAfterCheck({ version }: { version: number }) {
  const client = useQueryClient();
  useEffect(() => {
    if (version > 0)
      void client.invalidateQueries({ queryKey: authMeOptions().queryKey });
  }, [client, version]);
  return null;
}

/**
 * Gives every error reference its viewer (D6, docs/specs/system-health.md):
 * the bound organization's role from the identity this account already
 * reads. It never fetches on its own; until the identity arrives, and after
 * the account or organization changes, references keep the member words.
 */
function ReferenceViewerFromIdentity() {
  const identity = useQuery({ ...authMeOptions(), enabled: false });
  const viewer = referenceViewerFor(identity.data);
  const cloud = isCloud(identity.data);
  useEffect(() => {
    setReferenceViewer(viewer, { cloud });
  }, [viewer, cloud]);
  useEffect(() => () => setReferenceViewer("member", { cloud: false }), []);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function classifySessionResponse(
  response: Pick<Response, "ok" | "status">,
  body: unknown,
): SessionCheck {
  if (response.status !== 200 || !response.ok || !isRecord(body))
    return "unavailable";
  if (
    body.authenticated === true &&
    typeof body.user_id === "string" &&
    body.user_id.length > 0 &&
    typeof body.setup_required === "boolean"
  )
    return body.setup_required ? "setup" : "valid";
  if (body.authenticated === false) return "invalid";
  return "unavailable";
}

function sessionUserId(body: unknown): string | null {
  return isRecord(body) &&
    body.authenticated === true &&
    typeof body.user_id === "string" &&
    body.user_id.length > 0 &&
    body.setup_required === false
    ? body.user_id
    : null;
}

export function AppPage({ children }: AppPageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [checking, setChecking] = useState(true);
  const [forceFallback, setForceFallback] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const serverUnreachable = useServerUnreachable();
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaGateView, setMfaGateView] = useState<
    "default" | "recovery" | "code" | "code-ready"
  >("default");
  const [networkDenied, setNetworkDenied] = useState(false);
  const [accountProfileAvailable, setAccountProfileAvailable] = useState(false);
  // The failed sign-out keeps its request's reference (D1.6).
  const [signOutError, setSignOutError] = useErrorText();
  const [draftCleanupFailed, setDraftCleanupFailed] = useState(false);
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(null);
  const verifiedUserIdRef = useRef<string | null>(null);
  // The organization the mounted workspace belongs to. The workspace (its
  // query cache, preferences owner and event stream) is keyed by account and
  // organization, so a switch starts from an empty cache.
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [accountOnly, setAccountOnly] = useState(false);
  const [serverAdmin, setServerAdmin] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const forceServerMfa = useRef(false);
  const organizationIdRef = useRef<string | null>(null);
  const [organizationChoice, setOrganizationChoice] =
    useState<OrganizationChoice | null>(null);
  const signOutAccepted = useRef(false);
  // The account whose sign-in already tried the last organization: one try,
  // so a refusal or a later chooser never retries by itself.
  const lastOrganizationTried = useRef<string | null>(null);
  // Its refusal stays on the chooser through later checks until a pick.
  const lastOrganizationRefusal = useRef<{
    accountId: string;
    refusal: NonNullable<OrganizationChoice["refusal"]>;
  } | null>(null);
  const activityAttempt = useRef<{ userId: string; at: number } | null>(null);
  const stopActivityRenewal = useRef<(() => void) | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [identityCheck, setIdentityCheck] = useState(0);
  const mounted = useRef(false);
  const identityReload = useRef(false);
  const coverOrganizationSwitch = useRef<(() => void) | null>(null);
  // The person left the mounted organization; the next check clears it.
  const organizationLeft = useRef(false);
  const curtain = useRef<HTMLDialogElement | null>(null);
  const protectedWorkspace = useRef<HTMLDivElement | null>(null);
  const queue = useRef<CheckQueue>({
    active: false,
    queued: null,
    nextVersion: 0,
    requestId: 0,
    controller: null,
  });
  const mfa = useMfaController(requestSessionRecheck, finishFactorRemoval);
  const { bind: bindMfa, hide: hideMfa, clear: clearMfa, open: mfaOpen } = mfa;
  // The first device's recovery codes show once, so the gate stays until the
  // person says that they are saved. A window switch checks the session, which
  // is already verified then, and must not open the workspace over the codes.
  const gateCodesShown = mfaRequired && mfa.recoveryCodes !== null;
  const gateUserId = useRef<string | null>(null);
  const keepGateForCodes = useRef(false);
  useEffect(() => {
    keepGateForCodes.current = gateCodesShown;
  }, [gateCodesShown]);
  // DEC-0042: a call refused with 403 `password_change_required` anywhere,
  // also behind the organization or network gates, opens the one page that
  // works. The shell's identity check is in PasswordChangeRedirect.
  useEffect(
    () =>
      subscribePasswordChangeRequired(() =>
        router.replace(PASSWORD_CHANGE_ROUTE),
      ),
    [router],
  );

  useEffect(() => {
    mounted.current = true;
    // Registered at shell mount, before any feature's "Leave site?" guard,
    // so it runs first: the old account's unsaved work cannot stay after
    // another tab changed the account, and no prompt may keep it on screen.
    function skipGuardsOnIdentityReload(event: Event) {
      if (identityReload.current) event.stopImmediatePropagation();
    }
    window.addEventListener("beforeunload", skipGuardsOnIdentityReload);
    return () => {
      mounted.current = false;
      supersedeSessionCheck(queue.current);
      window.removeEventListener("beforeunload", skipGuardsOnIdentityReload);
    };
  }, []);

  useEffect(() => {
    if (checking || unavailable || verifiedUserId === null) return;
    if (activityAttempt.current?.userId !== verifiedUserId)
      activityAttempt.current = { userId: verifiedUserId, at: Date.now() };
    const controller = new AbortController();
    let renewing = false;
    function onActivity(event: Event) {
      if (
        !event.isTrusted ||
        document.visibilityState !== "visible" ||
        controller.signal.aborted ||
        signOutAccepted.current ||
        queue.current.active ||
        verifiedUserIdRef.current !== verifiedUserId ||
        renewing
      )
        return;
      const now = Date.now();
      if (
        !activityAttempt.current ||
        now - activityAttempt.current.at < activityRenewalInterval
      )
        return;
      activityAttempt.current.at = now;
      renewing = true;
      void refreshBrowserSession({
        userId: verifiedUserId!,
        signal: controller.signal,
      }).then((result) => {
        renewing = false;
        if (
          controller.signal.aborted ||
          !mounted.current ||
          signOutAccepted.current ||
          verifiedUserIdRef.current !== verifiedUserId
        )
          return;
        if (result === "rejected" || result === "unavailable")
          requestSessionRecheck();
      });
    }
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const event of events)
      document.addEventListener(event, onActivity, {
        capture: true,
        passive: true,
      });
    function cleanup() {
      controller.abort();
      for (const event of events)
        document.removeEventListener(event, onActivity, true);
      if (stopActivityRenewal.current === cleanup)
        stopActivityRenewal.current = null;
    }
    stopActivityRenewal.current = cleanup;
    return cleanup;
  }, [checking, unavailable, verifiedUserId]);

  useEffect(() => {
    function concealWorkspace() {
      if (!mounted.current || signOutAccepted.current) return;
      // A tab's cookie identity can change elsewhere. Invalidate an in-flight
      // result and cover even body-level portals before the next browser paint.
      supersedeSessionCheck(queue.current);
      hideMfa();
      try {
        if (curtain.current && !curtain.current.open)
          curtain.current.showModal();
        else if (!curtain.current && verifiedUserIdRef.current !== null)
          throw new Error("Session curtain is unavailable");
      } catch {
        // If the browser cannot open the top layer, unmount instead of
        // risking a visible prior identity.
        flushSync(() => setForceFallback(true));
      }
      flushSync(() => {
        setChecking(true);
        setUnavailable(false);
      });
    }

    // Returning to the window, or a feature's refused request: check the
    // session in the background, with no cover and no pause, so the page and
    // any file picker keep working. A check already running may answer for
    // old cookies or never settle, so start a fresh one; a hidden tab checks
    // when it returns.
    function recheckInBackground() {
      if (signOutAccepted.current) return;
      supersedeSessionCheck(queue.current);
      if (document.visibilityState === "visible")
        setRetryVersion((version) => version + 1);
    }

    // Another tab signed in or out: this tab's cookies already belong to the
    // next account, or to none. Reload at once instead of covering the page;
    // the reload opens the next account or the sign-in page.
    function reloadForIdentityChange() {
      if (signOutAccepted.current) return;
      supersedeSessionCheck(queue.current);
      identityReload.current = true;
      window.location.reload();
    }

    // MFA setup and verification show credential material, such as the
    // authenticator QR code; hide it while the window is away.
    function concealCredentials() {
      if (mfaRequired || mfaOpen) concealWorkspace();
    }

    // An organization switch is a navigation: cover the old organization's
    // page until the next one is checked, so it cannot act for the new one.
    coverOrganizationSwitch.current = () => {
      concealWorkspace();
      setRetryVersion((version) => version + 1);
    };

    function onOrganizationLeft() {
      if (signOutAccepted.current) return;
      organizationLeft.current = true;
      coverOrganizationSwitch.current?.();
    }

    function onServerMfaRequired() {
      if (signOutAccepted.current) return;
      forceServerMfa.current = true;
      recheckInBackground();
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") recheckInBackground();
      else concealCredentials();
    }

    window.addEventListener("blur", concealCredentials);
    window.addEventListener("focus", recheckInBackground);
    window.addEventListener(sessionRecheckEvent, recheckInBackground);
    window.addEventListener(organizationLeftEvent, onOrganizationLeft);
    window.addEventListener(serverMfaRequiredEvent, onServerMfaRequired);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const stopIdentityChanges = subscribeIdentityChanges(
      reloadForIdentityChange,
    );
    return () => {
      window.removeEventListener("blur", concealCredentials);
      window.removeEventListener("focus", recheckInBackground);
      window.removeEventListener(sessionRecheckEvent, recheckInBackground);
      window.removeEventListener(organizationLeftEvent, onOrganizationLeft);
      window.removeEventListener(serverMfaRequiredEvent, onServerMfaRequired);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopIdentityChanges();
      coverOrganizationSwitch.current = null;
    };
  }, [hideMfa, mfaOpen, mfaRequired]);

  useEffect(() => {
    // Commit a newly verified identity (and its keyed workspace) before the
    // old account's privacy curtain is dismissed.
    if (!checking && curtain.current?.open) curtain.current.close();
  }, [checking, verifiedUserId]);

  useEffect(() => {
    // Modal cleanup may remove attributes it added before revalidation.
    // Reassert the gate after child dialog effects release their modal scope.
    if (checking) {
      protectedWorkspace.current?.setAttribute("aria-hidden", "true");
      curtain.current?.removeAttribute("aria-hidden");
    }
  }, [checking, mfaRequired, mfa.mode]);

  useEffect(() => {
    if (signOutAccepted.current) return;
    const current = queue.current;
    current.queued = {
      pathname,
      version: ++current.nextVersion,
    };
    if (current.active) return;

    current.active = true;
    void (async () => {
      while (current.queued !== null) {
        const requested = current.queued;
        current.queued = null;
        const requestId = ++current.requestId;
        const controller = new AbortController();
        current.controller = controller;
        let result: GateCheck = "unavailable";
        let responseUserId: string | null = null;
        let mfaStatus: MfaStatus | null = null;
        let responseOrganizationId: string | null = null;
        let responseAccountOnly = false;
        let responseServerAdmin = false;
        let choice: OrganizationChoice | null = null;
        // The last organization opened: check the session again, as after a pick.
        let reopened = false;
        // The select found no live session (401): the session check decides,
        // with its refresh and sign-in page, not the chooser (DR-13.3).
        let sessionGone = false;
        try {
          const body = await getSessionStatus(controller.signal).catch(
            (error: unknown) => {
              if (
                !mounted.current ||
                current.requestId !== requestId ||
                current.nextVersion > requested.version ||
                !isAccountRoute(requested.pathname) ||
                currentOrganizationId() === null ||
                !(isAdmissionRefusal(error) && error.status === 403)
              )
                throw error;
              // A refused tab organization cannot strand account settings. Retry
              // the account's default; account-wide MFA still refuses this read.
              setCurrentOrganizationId(null);
              return getSessionStatus(controller.signal);
            },
          );
          if (
            !mounted.current ||
            current.requestId !== requestId ||
            current.controller !== controller
          )
            return;
          result = classifySessionResponse({ ok: true, status: 200 }, body);
          responseUserId = sessionUserId(body);
          // The session reports whether its default organization may be
          // entered; an explicit tab organization is refused with a 403.
          const blocked = body.authenticated
            ? body.default_organization_blocked
            : null;
          if (result === "valid" && isServerRoute(requested.pathname)) {
            const me = await getAuthMe(controller.signal);
            if (me.id !== responseUserId) result = "unavailable";
            else if (!isServerAdmin(me)) result = "not-found";
            else {
              responseServerAdmin = true;
              responseOrganizationId = null;
              const gate = await checkServerAdminMfa(
                forceServerMfa.current,
                controller.signal,
              );
              forceServerMfa.current = false;
              ({ result, mfaStatus } = gate);
            }
          } else if (
            result === "valid" &&
            isAccountRoute(requested.pathname) &&
            (blocked || (body.authenticated && body.organization_id === null))
          ) {
            const me = await getAuthMe(controller.signal);
            if (me.id !== responseUserId) result = "unavailable";
            else if (isServerAdmin(me)) {
              if (!isServerAdminAccountRoute(requested.pathname))
                result = "redirect-server";
              else {
                responseServerAdmin = true;
                responseOrganizationId = null;
                const gate = await checkServerAdminMfa(
                  forceServerMfa.current,
                  controller.signal,
                );
                forceServerMfa.current = false;
                ({ result, mfaStatus } = gate);
              }
            } else {
              responseOrganizationId = me.currentOrganization?.orgId ?? null;
              responseAccountOnly = me.currentOrganization === null;
            }
          } else if (result === "valid" && blocked === "mfa_required") {
            result = "mfa";
            try {
              mfaStatus = await getMfaStatus(controller.signal);
            } catch {
              mfaStatus = null;
            }
          } else if (result === "valid" && blocked === "ip_not_allowed")
            result = "network";
          else if (result === "valid") {
            responseOrganizationId = currentOrganizationId();
            const sessionOrganization = body.authenticated
              ? body.organization_id
              : undefined;
            // First check in this tab: open the session's organization, or
            // let the person choose (or see that there is none yet, or paused).
            if (
              blocked !== "organization_paused" &&
              responseOrganizationId === null &&
              sessionOrganization
            )
              responseOrganizationId = sessionOrganization;
            else if (
              blocked === "organization_paused" ||
              (responseOrganizationId === null &&
                (sessionOrganization === null ||
                  blocked === "organization_required" ||
                  blocked === "organization_sign_in_required"))
            ) {
              if (blocked === "organization_paused")
                setCurrentOrganizationId(null);
              const me = await getAuthMe(controller.signal);
              if (me.id !== responseUserId) result = "unavailable";
              else if (isServerAdmin(me)) result = "redirect-server";
              else if (
                me.currentOrganization &&
                !me.currentOrganization.paused &&
                blocked !== "organization_paused"
              )
                responseOrganizationId = me.currentOrganization.orgId;
              else {
                // The organization this browser opened last opens when it is
                // one of this account's open memberships (DR-13.1); the server
                // checks it exactly as a pick. A refusal never enters the
                // organization's two-step or network screen (DR-13.3).
                const last =
                  lastOrganizationTried.current === me.id ||
                  blocked === "organization_paused"
                    ? null
                    : lastOrganizationToOpen(
                        lastOrganizationId(),
                        me.memberships.filter(
                          (membership) => membership.paused !== true,
                        ),
                        isCloud(me) && me.memberships.length === 1,
                      );
                let refusal: OrganizationChoice["refusal"] =
                  lastOrganizationRefusal.current?.accountId === me.id
                    ? lastOrganizationRefusal.current.refusal
                    : undefined;
                if (last !== null) {
                  lastOrganizationTried.current = me.id;
                  try {
                    const opened = await selectOrganization(
                      last,
                      controller.signal,
                    );
                    if (opened.id !== me.id) result = "unavailable";
                    else reopened = true;
                  } catch (caught) {
                    // A newer check superseded this one: it tries again.
                    if (controller.signal.aborted) {
                      lastOrganizationTried.current = null;
                      throw caught;
                    }
                    if (caught instanceof ApiError && caught.status === 401) {
                      // The one try is spent; the recheck does not try again.
                      sessionGone = true;
                    } else {
                      refusal = {
                        organization:
                          me.memberships.find(
                            (membership) => membership.orgId === last,
                          )?.name ?? "",
                        kind:
                          caught instanceof ApiError
                            ? openRefusalKind(
                                caught.status,
                                caught.code ?? null,
                              )
                            : openRefusalKind(null, null),
                        reference: apiErrorReference(caught),
                      };
                      lastOrganizationRefusal.current = {
                        accountId: me.id,
                        refusal,
                      };
                    }
                  }
                }
                if (reopened) {
                  // Only while this check is current and the account is the
                  // same; a newer check or sign-out supersedes it.
                  if (
                    mounted.current &&
                    current.requestId === requestId &&
                    !signOutAccepted.current
                  )
                    setCurrentOrganizationId(last);
                } else if (!sessionGone && result !== "unavailable") {
                  result = "organization";
                  choice = {
                    accountId: me.id,
                    memberships: me.memberships,
                    invitations: me.pendingInvitations,
                    canCreateOrganization: canOfferCreateOrganization(me),
                    ...(refusal ? { refusal } : {}),
                  };
                }
              }
            }
          }
        } catch (caught) {
          if (
            !mounted.current ||
            current.requestId !== requestId ||
            current.controller !== controller
          )
            return;
          if (
            caught instanceof ApiError &&
            caught.status === 403 &&
            caught.code === "mfa_required"
          ) {
            try {
              mfaStatus = await getMfaStatus(controller.signal);
              result = "mfa";
            } catch {
              result = "mfa";
            }
          } else if (
            caught instanceof ApiError &&
            caught.status === 403 &&
            caught.code === "organization_paused"
          ) {
            setCurrentOrganizationId(null);
            try {
              const me = await getAuthMe(controller.signal);
              if (responseUserId !== null && me.id !== responseUserId)
                result = "unavailable";
              else if (isServerAdmin(me)) result = "redirect-server";
              else {
                result = "organization";
                choice = {
                  accountId: me.id,
                  memberships: me.memberships,
                  invitations: me.pendingInvitations,
                  canCreateOrganization: canOfferCreateOrganization(me),
                };
              }
            } catch {
              result = "unavailable";
            }
          } else
            result =
              caught instanceof ApiError &&
              caught.status === 403 &&
              caught.code === "ip_not_allowed"
                ? "network"
                : "unavailable";
        } finally {
          if (current.controller === controller) current.controller = null;
        }

        if (!mounted.current || current.requestId !== requestId) return;
        // Do not let a response for an older pathname or retry affect the UI;
        // the loop will immediately process the newest queued request.
        if (current.nextVersion > requested.version) continue;
        // The last organization opened: run the check again, as after a pick.
        // The page stays as it is meanwhile (DR-13.2).
        if (reopened || sessionGone) {
          current.queued ??= requested;
          continue;
        }
        // A refused tab organization may still permit account settings. This
        // offers navigation only; Profile must pass its own session recheck.
        // The cloud server admin gets no such link: every page of theirs opens
        // only after two-step verification.
        setAccountProfileAvailable(
          !responseServerAdmin &&
            (responseUserId !== null ||
              (currentOrganizationId() !== null &&
                (result === "mfa" || result === "network"))),
        );
        if (
          keepGateForCodes.current &&
          responseUserId !== null &&
          responseUserId === gateUserId.current &&
          result !== "mfa"
        ) {
          bindMfa(responseUserId, "gate");
          setUnavailable(false);
          setChecking(true);
          continue;
        }
        if (result === "not-found") {
          const previousUserId = verifiedUserIdRef.current;
          if (previousUserId !== null && previousUserId !== responseUserId) {
            // Nothing of the account before stays behind this page.
            toast.clearWorkspace();
            clearMfa();
            resetBrowserSessionRefresh();
            const draftsCleared = clearAccessDraftsForAccountChange();
            const cleanup =
              clearVerifiedWorkspaceSessionSnapshot(previousUserId);
            verifiedUserIdRef.current = null;
            setVerifiedUserId(null);
            setChecking(true);
            const cleared = await cleanup;
            if (!mounted.current || current.requestId !== requestId) return;
            if (current.nextVersion > requested.version) continue;
            if (!draftsCleared || !cleared) {
              current.queued = null;
              setDraftCleanupFailed(true);
              break;
            }
          }
          hideMfa();
          setOrganizationChoice(null);
          setMfaRequired(false);
          setNetworkDenied(false);
          setServerAdmin(false);
          setNotFound(true);
          setUnavailable(false);
          setDraftCleanupFailed(false);
          setChecking(false);
          continue;
        }
        setNotFound(false);
        if (result === "redirect-server") {
          setCurrentOrganizationId(null);
          organizationIdRef.current = null;
          setOrganizationChoice(null);
          setServerAdmin(false);
          setMfaRequired(false);
          setNetworkDenied(false);
          setUnavailable(false);
          setDraftCleanupFailed(false);
          hideMfa();
          setChecking(true);
          router.replace("/server");
          continue;
        }
        if (result === "invalid" || result === "setup") {
          setCurrentOrganizationId(null);
          organizationIdRef.current = null;
          setOrganizationChoice(null);
          resetBrowserSessionRefresh();
        }
        if (result === "invalid") {
          toast.clearWorkspace();
          clearMfa();
          if (!clearAccessDraftsForAccountChange()) {
            current.queued = null;
            setVerifiedUserId(null);
            setChecking(true);
            setDraftCleanupFailed(true);
            break;
          }
          current.queued = null;
          const cleanup = clearVerifiedWorkspaceSessionSnapshot(
            verifiedUserIdRef.current,
          );
          verifiedUserIdRef.current = null;
          setVerifiedUserId(null);
          setChecking(true);
          const cleared = await cleanup;
          if (!mounted.current || current.requestId !== requestId) return;
          if (current.nextVersion > requested.version) continue;
          if (!cleared) {
            setDraftCleanupFailed(true);
            break;
          }
          router.replace("/login");
          return;
        }
        if (result === "setup") {
          toast.clearWorkspace();
          clearMfa();
          if (!clearAccessDraftsForAccountChange()) {
            current.queued = null;
            setVerifiedUserId(null);
            setChecking(true);
            setDraftCleanupFailed(true);
            break;
          }
          current.queued = null;
          const cleanup = clearVerifiedWorkspaceSessionSnapshot(
            verifiedUserIdRef.current,
          );
          verifiedUserIdRef.current = null;
          setVerifiedUserId(null);
          setChecking(true);
          const cleared = await cleanup;
          if (!mounted.current || current.requestId !== requestId) return;
          if (current.nextVersion > requested.version) continue;
          if (!cleared) {
            setDraftCleanupFailed(true);
            break;
          }
          router.replace("/auth/setup");
          return;
        }
        if (result === "valid" || result === "organization") {
          if (responseUserId === null) {
            setUnavailable(true);
            continue;
          }
          const previousUserId = verifiedUserIdRef.current;
          const accountChanged =
            previousUserId !== null && previousUserId !== responseUserId;
          // Another organization's drafts and notices never carry over.
          const contextChanged =
            accountChanged ||
            (organizationLeft.current && previousUserId !== null) ||
            ((result === "valid" || isAccountRoute(requested.pathname)) &&
              previousUserId !== null &&
              organizationIdRef.current !== null &&
              organizationIdRef.current !== responseOrganizationId);
          if (contextChanged) {
            toast.clearWorkspace();
            resetBrowserSessionRefresh();
          }
          const draftsCleared = contextChanged
            ? clearAccessDraftsForAccountChange()
            : keepAccessDraftsForVerifiedWorkspaceUser(responseUserId);
          if (!draftsCleared) {
            current.queued = null;
            setVerifiedUserId(null);
            setChecking(true);
            setDraftCleanupFailed(true);
            break;
          }
          if (contextChanged) {
            const cleanup =
              clearVerifiedWorkspaceSessionSnapshot(previousUserId);
            // Before the wait: a newer check may take over, and the next
            // organization keeps its own drafts.
            organizationLeft.current = false;
            verifiedUserIdRef.current = null;
            setVerifiedUserId(null);
            setChecking(true);
            const cleared = await cleanup;
            if (!mounted.current || current.requestId !== requestId) return;
            if (current.nextVersion > requested.version) continue;
            if (!cleared) {
              setDraftCleanupFailed(true);
              break;
            }
          }
          if (result === "organization") {
            if (isAccountRoute(requested.pathname)) {
              // Verified account-only route, with a fresh cache and no shell reads.
              responseOrganizationId = null;
              responseAccountOnly = true;
            } else {
              // Keep a still-verified workspace concealed behind the choice.
              try {
                if (curtain.current && !curtain.current.open)
                  curtain.current.showModal();
              } catch {
                setForceFallback(true);
              }
              if (contextChanged) {
                organizationIdRef.current = null;
                setOrganizationId(null);
              }
              setCurrentOrganizationId(null);
              hideMfa();
              setMfaRequired(false);
              setNetworkDenied(false);
              setOrganizationChoice(choice);
              setDraftCleanupFailed(false);
              setUnavailable(false);
              setChecking(true);
              continue;
            }
          }
          setCurrentOrganizationId(responseOrganizationId);
          organizationIdRef.current = responseOrganizationId;
          setOrganizationId(responseOrganizationId);
          setAccountOnly(responseAccountOnly);
          setServerAdmin(responseServerAdmin);
          setOrganizationChoice(null);
          verifiedUserIdRef.current = responseUserId;
          bindMfa(responseUserId, "workspace");
          setMfaRequired(false);
          setNetworkDenied(false);
          setVerifiedUserId(responseUserId);
          setDraftCleanupFailed(false);
          setForceFallback(false);
          setUnavailable(false);
          setChecking(false);
          if (!contextChanged && previousUserId === responseUserId)
            setIdentityCheck((version) => version + 1);
        } else if (result === "mfa" && mfaStatus !== null) {
          try {
            if (curtain.current && !curtain.current.open)
              curtain.current.showModal();
          } catch {
            setForceFallback(true);
          }
          gateUserId.current = mfaStatus.user_id;
          bindMfa(mfaStatus.user_id, "gate", mfaStatus);
          setOrganizationChoice(null);
          setServerAdmin(responseServerAdmin);
          setMfaRequired(true);
          setNetworkDenied(false);
          setUnavailable(false);
          setChecking(true);
        } else if (result === "mfa") {
          try {
            if (curtain.current && !curtain.current.open)
              curtain.current.showModal();
          } catch {
            setForceFallback(true);
          }
          hideMfa();
          setOrganizationChoice(null);
          setServerAdmin(responseServerAdmin);
          setMfaRequired(true);
          setNetworkDenied(false);
          setUnavailable(true);
          setChecking(true);
        } else if (result === "network") {
          try {
            if (curtain.current && !curtain.current.open)
              curtain.current.showModal();
          } catch {
            setForceFallback(true);
          }
          hideMfa();
          setOrganizationChoice(null);
          setMfaRequired(false);
          setNetworkDenied(true);
          setUnavailable(false);
          setChecking(true);
        } else {
          hideMfa();
          setUnavailable(true);
        }
      }
      current.active = false;
    })();
  }, [pathname, retryVersion, router, bindMfa, clearMfa, hideMfa]);

  function retrySessionCheck() {
    forceServerMfa.current = false;
    setMfaGateView("default");
    hideMfa();
    supersedeSessionCheck(queue.current);
    setUnavailable(false);
    setDraftCleanupFailed(false);
    setRetryVersion((version) => version + 1);
  }

  function finishFactorRemoval() {
    toast.clearWorkspace();
    stopActivityRenewal.current?.();
    supersedeSessionCheck(queue.current);
    clearMfa();
    setMfaGateView("default");
    setMfaRequired(false);
    setNetworkDenied(false);
    if (!clearAccessDraftsForAccountChange()) {
      setVerifiedUserId(null);
      setChecking(true);
      setDraftCleanupFailed(true);
      return;
    }
    signOutAccepted.current = true;
    forgetOrganization();
    void clearVerifiedWorkspaceSessionSnapshot(verifiedUserIdRef.current);
    verifiedUserIdRef.current = null;
    setVerifiedUserId(null);
    setChecking(true);
    router.replace("/login");
  }

  function forgetOrganization() {
    setCurrentOrganizationId(null);
    organizationIdRef.current = null;
    setOrganizationChoice(null);
    resetBrowserSessionRefresh();
  }

  /** Opens `orgId` in this tab. A gated organization still opens its gate. */
  async function openOrganization(
    orgId: string,
    accountId = verifiedUserIdRef.current,
  ) {
    try {
      await selectOrganization(orgId);
    } catch (caught) {
      // A refused entry (MFA, network) still opens: the gate explains it.
      if (!(caught instanceof ApiError && caught.status === 403)) throw caught;
    }
    if (signOutAccepted.current || verifiedUserIdRef.current !== accountId)
      throw new Error("The account changed while opening the organization");
    setCurrentOrganizationId(orgId);
  }

  async function chooseOrganization(organization: OrganizationMembership) {
    lastOrganizationRefusal.current = null;
    await openOrganization(organization.orgId);
    retrySessionCheck();
  }

  async function joinOrganization(invitation: PendingInvitation) {
    await acceptOrganizationInvitation(invitation.id);
    lastOrganizationRefusal.current = null;
    try {
      await openOrganization(invitation.orgId);
    } catch {
      // Joined; the next check offers the organization to choose.
    }
    retrySessionCheck();
  }

  async function handleOrganizationCreated(
    created: AuthMe,
    expectedUserId: string,
  ): Promise<void> {
    if (signOutAccepted.current || created.id !== expectedUserId)
      throw new Error("The workspace account is no longer available");
    const nextOrgId = created.currentOrganization?.orgId;
    if (!nextOrgId) throw new Error("The new organization could not be opened");
    lastOrganizationRefusal.current = null;
    setCurrentOrganizationId(nextOrgId);
    router.push("/openview");
    if (
      verifiedUserIdRef.current !== null &&
      organizationIdRef.current !== null &&
      organizationIdRef.current !== nextOrgId
    )
      coverOrganizationSwitch.current?.();
    else retrySessionCheck();
  }

  /**
   * Switches this tab to another organization of the same account. The
   * caller has already passed the navigation guard for unsaved work.
   */
  async function switchOrganization(orgId: string): Promise<void> {
    if (
      signOutAccepted.current ||
      verifiedUserId === null ||
      verifiedUserIdRef.current !== verifiedUserId
    )
      throw new Error("The workspace account is no longer available");
    if (orgId === organizationIdRef.current) return;
    await openOrganization(orgId, verifiedUserId);
    coverOrganizationSwitch.current?.();
  }

  async function signOutFromGate() {
    setSignOutError(null);
    try {
      await signOut();
      finishFactorRemoval();
    } catch (error) {
      setSignOutError("Sign-out could not finish. Try again.", error);
    }
  }

  const gateCloud =
    serverAdmin ||
    (mfa.status !== null &&
      (mfa.status.recovery_codes_left !== null ||
        mfa.status.recovery !== null));
  const gateRecoveryWaiting =
    gateCloud &&
    (mfa.status?.recovery?.state === "waiting" ||
      mfa.status?.recovery?.state === "ready");
  const showRecoveryGate =
    gateCloud &&
    mfa.status !== null &&
    (mfaGateView === "recovery" ||
      (gateRecoveryWaiting &&
        (mfaGateView === "default" ||
          // A person who went back to the code sees when the wait is over.
          (mfaGateView === "code" && mfa.status.recovery?.state === "ready"))));

  const verification = organizationChoice ? (
    <Suspense fallback={null}>
      <OrganizationGate
        memberships={organizationChoice.memberships}
        invitations={organizationChoice.invitations}
        canCreateOrganization={organizationChoice.canCreateOrganization}
        onChoose={chooseOrganization}
        onJoin={joinOrganization}
        onCreated={(created) =>
          handleOrganizationCreated(created, organizationChoice.accountId)
        }
        onAlreadyOwned={retrySessionCheck}
        curtain={curtain}
        onCheckAgain={retrySessionCheck}
        onSignOut={() => void signOutFromGate()}
        signOutError={signOutError}
        refusal={organizationChoice.refusal}
      />
    </Suspense>
  ) : mfaRequired && mfa.mode === "gate" ? (
    <section
      className="w-full max-w-lg px-6 py-8"
      aria-label="Two-step verification"
    >
      <h2 className="text-xl font-semibold">Complete two-step verification</h2>
      <p className="text-muted-foreground mt-2 text-sm">
        Verify this account before continuing to your workspace.
      </p>
      {showRecoveryGate && mfa.status !== null ? (
        <Suspense fallback={null}>
          <MfaRecoveryGate
            status={mfa.status}
            onRecovered={() => {
              setMfaGateView("default");
              retrySessionCheck();
            }}
            onBack={() =>
              setMfaGateView(
                mfa.status?.recovery?.state === "ready" ? "code-ready" : "code",
              )
            }
            onSignOut={() => void signOutFromGate()}
          />
        </Suspense>
      ) : (
        <Suspense
          fallback={<p role="status">Loading two-step verification…</p>}
        >
          <MfaPresentation
            flow={mfa}
            gate
            cloud={gateCloud}
            onLostDevice={() => setMfaGateView("recovery")}
          />
        </Suspense>
      )}
      <div className="mt-2 flex flex-wrap gap-3">
        {accountProfileAvailable && (
          <Button asChild variant="outline">
            <Link href="/settings">Account settings</Link>
          </Button>
        )}
        <Button type="button" variant="outline" onClick={retrySessionCheck}>
          Check again
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void signOutFromGate()}
        >
          Sign out
        </Button>
      </div>
      {signOutError && (
        <Alert
          variant="destructive"
          className="mt-3"
          reference={signOutError.reference}
        >
          Sign-out could not finish. Try again.
        </Alert>
      )}
    </section>
  ) : networkDenied ? (
    <div className="mx-auto max-w-sm px-6">
      <Alert variant="destructive">
        Access from this address is not allowed. Use an allowed network, or
        contact your administrator.
      </Alert>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        {accountProfileAvailable && (
          <Button asChild variant="outline">
            <Link href="/settings">Account settings</Link>
          </Button>
        )}
        <Button type="button" variant="outline" onClick={retrySessionCheck}>
          Try again
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void signOutFromGate()}
        >
          Sign out
        </Button>
      </div>
      {signOutError && (
        <Alert
          variant="destructive"
          className="mt-3"
          reference={signOutError.reference}
        >
          Sign-out could not finish. Try again.
        </Alert>
      )}
    </div>
  ) : (
    <SessionVerificationMessage
      draftCleanupFailed={draftCleanupFailed}
      unavailable={unavailable}
      onRetry={retrySessionCheck}
      onSignOut={mfaRequired ? () => void signOutFromGate() : undefined}
      signOutError={signOutError}
    />
  );

  function acceptSignOut() {
    if (signOutAccepted.current) return;
    // The server has accepted sign-out. The shell owns cleanup/recovery now;
    // focus checks and responses started earlier must not replace that screen.
    signOutAccepted.current = true;
    forgetOrganization();
    stopActivityRenewal.current?.();
    supersedeSessionCheck(queue.current);
    curtain.current?.close();
    setChecking(false);
    setUnavailable(false);
  }

  if (notFound) return <NotFound />;

  if (verifiedUserId === null || forceFallback) {
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center">
        <div className="w-full max-w-xl space-y-5">
          {verification}
          <MfaCleanupNotice flow={mfa} />
        </div>
      </main>
    );
  }

  // The shell's server banner names the larger problem; while it shows, the
  // other connection messages stay hidden (D3.7). Account pages and Server have no AppShell banner.
  const serverBannerShown = serverUnreachable && !accountOnly && !serverAdmin;
  return (
    <MfaFlowContext.Provider value={mfa}>
      <div
        aria-hidden={checking}
        className="contents"
        inert={checking}
        ref={protectedWorkspace}
      >
        <VerifiedWorkspaceIdentityProvider
          key={`${verifiedUserId}:${organizationId}`}
          userId={verifiedUserId}
          organizationId={organizationId}
          suspended={checking}
        >
          <AppQueryProvider>
            <RefreshIdentityAfterCheck version={identityCheck} />
            <ReferenceViewerFromIdentity />
            {serverAdmin ? (
              <Suspense fallback={null}>
                <ServerShell
                  verifiedUserId={verifiedUserId}
                  onSignOutAccepted={acceptSignOut}
                >
                  <MfaCleanupNotice flow={mfa} />
                  {children}
                </ServerShell>
              </Suspense>
            ) : accountOnly ? (
              <WorkspaceNavigationGuardProvider
                onAcceptedNavigation={() => undefined}
              >
                <WorkspaceSignOutProvider
                  complete={async () => finishFactorRemoval()}
                >
                  <main className="bg-background text-foreground min-h-screen px-4 py-6 sm:px-8">
                    <div
                      // Account settings and Preferences keep two panes from 1280px.
                      className={cn(
                        "mx-auto max-w-5xl space-y-6",
                        (pathname === "/settings" ||
                          pathname === "/preferences") &&
                          "xl:max-w-[75rem]",
                      )}
                    >
                      <ShellDeviceRecoveryBanner
                        verifiedUserId={verifiedUserId}
                        subscribe={false}
                      />
                      <Button asChild variant="outline">
                        <GuardedWorkspaceLink href="/boards">
                          Your organizations
                        </GuardedWorkspaceLink>
                      </Button>
                      <MfaCleanupNotice flow={mfa} />
                      {isAccountRoute(pathname) ? children : null}
                    </div>
                  </main>
                </WorkspaceSignOutProvider>
              </WorkspaceNavigationGuardProvider>
            ) : (
              <AppShell
                verifiedUserId={verifiedUserId}
                organizationId={organizationId}
                onSwitchOrganization={switchOrganization}
                onCreatedOrganization={(created) =>
                  handleOrganizationCreated(created, verifiedUserId)
                }
                onSignOutAccepted={acceptSignOut}
              >
                <MfaCleanupNotice flow={mfa} />
                <EditionBanner />
                {children}
              </AppShell>
            )}
          </AppQueryProvider>
          <SessionConnectionStatus serverBannerShown={serverBannerShown} />
          {unavailable && !checking && !serverBannerShown && (
            <div
              className="bg-destructive text-destructive-foreground fixed right-4 bottom-4 z-[80] flex max-w-sm items-center gap-3 rounded-md px-4 py-3 text-sm shadow-lg"
              role="alert"
            >
              <span>Session verification is temporarily unavailable.</span>
              <button
                className="min-h-11 shrink-0 rounded-md border border-current px-3 font-medium"
                onClick={retrySessionCheck}
                type="button"
              >
                Try again
              </button>
            </div>
          )}
        </VerifiedWorkspaceIdentityProvider>
      </div>
      <dialog
        aria-label="Session verification"
        className="bg-background text-foreground backdrop:bg-background fixed inset-0 m-0 h-screen max-h-none w-screen max-w-none overflow-y-auto border-0 p-0"
        onCancel={(event) => event.preventDefault()}
        ref={curtain}
      >
        <div className="grid min-h-full place-items-center">
          <div className="w-full max-w-xl space-y-5">
            {/* The closed curtain keeps no "Checking your session…" status:
                once the session is verified, nothing stays announced. */}
            {checking ? verification : null}
            <MfaCleanupNotice flow={mfa} />
          </div>
        </div>
      </dialog>
    </MfaFlowContext.Provider>
  );
}

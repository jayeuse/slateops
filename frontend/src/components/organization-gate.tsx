"use client";

import { lazy, Suspense, useEffect, useState, type RefObject } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, ChevronRight, Link2, MailOpen } from "lucide-react";

import { joinDeclinedMessage } from "@/components/join/join-rules";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { ReadError } from "@/components/ui/read-error";
import { ApiError } from "@/lib/api";
import { apiErrorReference, type ApiErrorText } from "@/lib/api-errors";
import { organizationGateCopy } from "@/lib/create-organization";
import {
  openRefusalMessage,
  type OpenRefusalKind,
} from "@/lib/last-organization";
import {
  getAuthMe,
  getRegistration,
  isCloud,
  listMyJoinRequests,
  membershipRoleLabels,
  removeMyJoinRequest,
  sessionRecheckEvent,
  type AuthMe,
  type MyJoinRequest,
  type OrganizationMembership,
  type PendingInvitation,
} from "@/lib/auth-api";

// Loaded on first open so the gate and shell stay inside the cold JS budget.
const CreateOrganizationDialog = lazy(() =>
  import("@/components/create-organization-dialog").then((module) => ({
    default: module.CreateOrganizationDialog,
  })),
);
const JoinWithLinkDialog = lazy(() =>
  import("@/components/join/join-with-link-dialog").then((module) => ({
    default: module.JoinWithLinkDialog,
  })),
);
const DeviceRecoveryBannerView = lazy(() =>
  import("@/components/mfa-recovery/device-recovery-banner").then((module) => ({
    default: module.DeviceRecoveryBannerView,
  })),
);

/** Cloud mode and device-recovery wait check for the gate. */
function useGateCloudState(): {
  cloud: boolean;
  deviceRecoveryAt: string | null;
} {
  const [state, setState] = useState<{
    cloud: boolean;
    deviceRecoveryAt: string | null;
  }>({ cloud: false, deviceRecoveryAt: null });
  useEffect(() => {
    let active: AbortController | null = null;
    const refresh = () => {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      getAuthMe(controller.signal)
        .then((me) => {
          if (!controller.signal.aborted) {
            const cloud = isCloud(me);
            setState({
              cloud,
              deviceRecoveryAt: cloud ? (me.deviceRecoveryAt ?? null) : null,
            });
          }
        })
        .catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(sessionRecheckEvent, refresh);
    return () => {
      active?.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(sessionRecheckEvent, refresh);
    };
  }, []);
  return state;
}

type GateJoinRequestsState =
  | { status: "idle" }
  | { status: "ready"; items: MyJoinRequest[] }
  | { status: "error"; reference?: string };

function useGateJoinRequests(cloud: boolean) {
  const [state, setState] = useState<GateJoinRequestsState>({ status: "idle" });
  const [reloadCount, setReloadCount] = useState(0);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<{
    id: string;
    reference?: string;
  } | null>(null);

  useEffect(() => {
    if (!cloud) {
      setState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    listMyJoinRequests(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted)
          setState({ status: "ready", items: response.items });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          setState({ status: "ready", items: [] });
          return;
        }
        setState({ status: "error", reference: apiErrorReference(error) });
      });
    return () => controller.abort();
  }, [cloud, reloadCount]);

  async function remove(item: MyJoinRequest) {
    if (removingId) return;
    setRemovingId(item.id);
    setRemoveError(null);
    try {
      await removeMyJoinRequest(item.id);
      setState((current) =>
        current.status === "ready"
          ? {
              status: "ready",
              items: current.items.filter((entry) => entry.id !== item.id),
            }
          : current,
      );
    } catch (error) {
      setRemoveError({ id: item.id, reference: apiErrorReference(error) });
    } finally {
      setRemovingId(null);
    }
  }

  return {
    state,
    removingId,
    removeError,
    remove,
    retry: () => setReloadCount((count) => count + 1),
  };
}

/** The support address, read only while a text about a paused organization shows. */
function useSupportEmail(wanted: boolean): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    getRegistration(controller.signal)
      .then((config) => {
        if (!controller.signal.aborted) setEmail(config.support_email);
      })
      // The text stays complete without the address.
      .catch(() => {});
    return () => controller.abort();
  }, [wanted]);
  return email;
}

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});

function expiryLabel(expiresAt: string): string {
  const date = new Date(expiresAt);
  return Number.isNaN(date.getTime())
    ? "Expiry not available"
    : `Expires ${expiryFormat.format(date)}`;
}

type PendingInvitationListProps = {
  invitations: readonly PendingInvitation[];
  /** Resolves when the account joined; rejects to keep the row and show an error. */
  onJoin: (invitation: PendingInvitation) => Promise<void>;
  disabled?: boolean;
};

/** Pending invitations of the signed-in account, each with a Join action. */
export function PendingInvitationList({
  invitations,
  onJoin,
  disabled = false,
}: PendingInvitationListProps) {
  const [joining, setJoining] = useState<string | null>(null);
  // The invitation that failed to join, with its request's reference (D1.6).
  const [failed, setFailed] = useState<{
    id: string;
    reference: string | undefined;
  } | null>(null);

  async function join(invitation: PendingInvitation) {
    if (joining) return;
    setJoining(invitation.id);
    setFailed(null);
    try {
      await onJoin(invitation);
    } catch (error) {
      setFailed({ id: invitation.id, reference: apiErrorReference(error) });
    } finally {
      setJoining(null);
    }
  }

  return (
    <ul className="divide-border border-card-edge bg-card rounded-container shadow-card divide-y border">
      {invitations.map((invitation) => (
        <li key={invitation.id} className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium wrap-anywhere">{invitation.name}</p>
              <p className="text-muted-foreground mt-1 text-xs">
                {membershipRoleLabels[invitation.role]} ·{" "}
                {expiryLabel(invitation.expiresAt)}
              </p>
            </div>
            {/* Rule 6 (TASK-0061): a Join that waits for another action
                says why; its own join is busy (rule 4), not disabled. */}
            <DisabledReason
              stable
              reason={
                joining !== null && joining !== invitation.id
                  ? "Wait for the other join to finish."
                  : disabled && joining === null
                    ? "Wait for the organization to open."
                    : null
              }
            >
              <Button
                type="button"
                aria-label={`Join ${invitation.name}`}
                disabled={
                  (joining !== null && joining !== invitation.id) || disabled
                }
                pending={joining === invitation.id}
                pendingLabel="Joining…"
                onClick={() => void join(invitation)}
              >
                Join
              </Button>
            </DisabledReason>
          </div>
          {failed?.id === invitation.id ? (
            <Alert variant="destructive" reference={failed.reference}>
              We could not join {invitation.name}. The invitation may have
              expired. Try again, or ask for a new invitation.
            </Alert>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

type OrganizationGateProps = {
  memberships: readonly OrganizationMembership[];
  invitations: readonly PendingInvitation[];
  /** Cloud account that owns no organization and is not the server admin. */
  canCreateOrganization?: boolean;
  onChoose: (organization: OrganizationMembership) => Promise<void>;
  onJoin: (invitation: PendingInvitation) => Promise<void>;
  onCreated?: (created: AuthMe) => Promise<void>;
  onAlreadyOwned?: () => void;
  /** The session curtain, so the dialog opens in it and it stays modal. */
  curtain?: RefObject<HTMLElement | null>;
  onCheckAgain: () => void;
  onSignOut: () => void;
  /** A failed sign-out and its request's reference (D1.4). */
  signOutError: ApiErrorText | null;
  /** Why the last organization did not open by itself (DR-13.3). */
  refusal?: { organization: string; kind: OpenRefusalKind; reference?: string };
};

/**
 * Shown when the session has no organization to open: the account belongs to
 * several and none is chosen, all of them are paused, or it belongs to none
 * yet. It offers only the account's own organizations, its pending
 * invitations, optional organization creation in the cloud, and sign-out.
 */
export function OrganizationGate({
  memberships,
  invitations,
  canCreateOrganization = false,
  onChoose,
  onJoin,
  onCreated,
  onAlreadyOwned,
  curtain,
  onCheckAgain,
  onSignOut,
  signOutError,
  refusal,
}: OrganizationGateProps) {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState<{
    reference: string | undefined;
  } | null>(null);
  const [createUsed, setCreateUsed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinUsed, setJoinUsed] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const hasOrganizations = memberships.length > 0;
  const allowCreate = canCreateOrganization && onCreated !== undefined;
  const { cloud, deviceRecoveryAt } = useGateCloudState();
  const [recoveryStopped, setRecoveryStopped] = useState(false);
  const joinRequests = useGateJoinRequests(cloud);
  const supportEmail = useSupportEmail(
    refusal?.kind === "paused" ||
      (hasOrganizations && memberships.every(({ paused }) => paused)),
  );
  const copy = organizationGateCopy(memberships, allowCreate, supportEmail);

  async function choose(organization: OrganizationMembership) {
    if (opening || organization.paused) return;
    setOpening(organization.orgId);
    setOpenFailed(null);
    try {
      await onChoose(organization);
    } catch (error) {
      setOpenFailed({ reference: apiErrorReference(error) });
    } finally {
      setOpening(null);
    }
  }

  return (
    <section
      className="w-full max-w-lg px-6 py-8"
      aria-labelledby="organization-gate-title"
    >
      {cloud && (deviceRecoveryAt || recoveryStopped) ? (
        <div className="mb-4">
          <Suspense fallback={null}>
            <DeviceRecoveryBannerView
              deviceRecoveryAt={recoveryStopped ? null : deviceRecoveryAt}
              stopped={recoveryStopped}
              guardedLink={false}
              container={curtain}
              onStopped={() => setRecoveryStopped(true)}
            />
          </Suspense>
        </div>
      ) : null}
      <div className="bg-accent text-accent-foreground mb-5 grid size-11 place-items-center rounded-full">
        <Building2 aria-hidden="true" className="size-5" />
      </div>
      <h1
        id="organization-gate-title"
        data-slot="page-title"
        className="text-xl font-semibold"
      >
        {copy.title}
      </h1>
      <p className="text-muted-foreground mt-2 text-sm">{copy.description}</p>
      {refusal && hasOrganizations && copy.kind !== "paused" ? (
        // Two-step and network rules are a policy the person meets, not a
        // failure (DR-13.3); only "could not be opened" is, with its reference.
        <Alert
          variant={refusal.kind === "other" ? "destructive" : "warning"}
          className="mt-4"
          reference={refusal.kind === "other" ? refusal.reference : null}
        >
          {openRefusalMessage(refusal.organization, refusal.kind, supportEmail)}
        </Alert>
      ) : null}
      {allowCreate || cloud ? (
        <div className="mt-5 flex flex-wrap gap-3">
          {allowCreate ? (
            <Button
              type="button"
              onClick={() => {
                setCreateUsed(true);
                setCreateOpen(true);
              }}
            >
              Create an organization
            </Button>
          ) : null}
          {cloud ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setJoinUsed(true);
                setJoinOpen(true);
              }}
            >
              <Link2 aria-hidden="true" />
              Join with a link
            </Button>
          ) : null}
        </div>
      ) : null}

      {hasOrganizations ? (
        <div className="mt-6 space-y-3">
          <h2 data-slot="section-title" className="text-sm font-semibold">
            Your organizations
          </h2>
          <ul className="divide-border border-card-edge bg-card rounded-container shadow-card divide-y border">
            {memberships.map((organization) => (
              <li key={organization.orgId}>
                {organization.paused ? (
                  <div className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium wrap-anywhere">
                        {organization.name}
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        Paused
                      </span>
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={opening !== null}
                    onClick={() => void choose(organization)}
                    className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium wrap-anywhere">
                        {organization.name}
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {opening === organization.orgId
                          ? "Opening…"
                          : membershipRoleLabels[organization.role]}
                      </span>
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="text-muted-foreground size-4 shrink-0"
                    />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {openFailed ? (
            <Alert variant="destructive" reference={openFailed.reference}>
              We could not open that organization. Try again.
            </Alert>
          ) : null}
        </div>
      ) : null}

      {cloud && joinRequests.state.status === "error" ? (
        <div className="mt-6">
          <ReadError
            message="Join requests could not be loaded."
            reference={joinRequests.state.reference}
            onRetry={joinRequests.retry}
          />
        </div>
      ) : null}

      {cloud &&
      joinRequests.state.status === "ready" &&
      joinRequests.state.items.length > 0 ? (
        <div className="mt-6 space-y-3">
          <h2 data-slot="section-title" className="text-sm font-semibold">
            Join requests
          </h2>
          <ul className="divide-border border-card-edge bg-card rounded-container shadow-card divide-y border">
            {joinRequests.state.items.map((item) => {
              const declined = item.status === "declined";
              const busy = joinRequests.removingId === item.id;
              return (
                <li key={item.id} className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium wrap-anywhere">
                        {declined
                          ? joinDeclinedMessage(item.organization_name)
                          : item.organization_name}
                      </p>
                      {declined ? null : (
                        <p className="text-muted-foreground mt-1 text-xs">
                          Waiting
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={
                        declined
                          ? `Hide declined request from ${item.organization_name}`
                          : `Withdraw request to ${item.organization_name}`
                      }
                      disabled={joinRequests.removingId !== null && !busy}
                      pending={busy}
                      pendingLabel={declined ? "Hiding…" : "Withdrawing…"}
                      onClick={() => void joinRequests.remove(item)}
                    >
                      {declined ? "Hide" : "Withdraw"}
                    </Button>
                  </div>
                  {joinRequests.removeError?.id === item.id ? (
                    <Alert
                      variant="destructive"
                      reference={joinRequests.removeError.reference}
                    >
                      {declined
                        ? "We could not hide this request. Try again."
                        : "We could not withdraw this request. Try again."}
                    </Alert>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="mt-6 space-y-3">
        <h2 data-slot="section-title" className="text-sm font-semibold">
          Invitations
        </h2>
        {invitations.length > 0 ? (
          <PendingInvitationList
            invitations={invitations}
            onJoin={onJoin}
            disabled={opening !== null}
          />
        ) : (
          <div className="border-border text-muted-foreground rounded-container flex items-start gap-3 border border-dashed px-4 py-3 text-sm">
            <MailOpen
              aria-hidden="true"
              className="size-4 shrink-0 translate-y-0.5"
            />
            <p>
              No pending invitations. When an organization invites this account,
              the invitation appears here.
            </p>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <Link href="/settings">Account settings</Link>
        </Button>
        <Button type="button" variant="outline" onClick={onCheckAgain}>
          Check again
        </Button>
        <Button type="button" variant="outline" onClick={onSignOut}>
          Sign out
        </Button>
      </div>
      {signOutError ? (
        <Alert
          variant="destructive"
          className="mt-3"
          reference={signOutError.reference}
        >
          Sign-out could not finish. Try again.
        </Alert>
      ) : null}
      {createUsed && onCreated ? (
        <Suspense fallback={null}>
          <CreateOrganizationDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            container={curtain}
            onCreated={onCreated}
            onAlreadyOwned={() => onAlreadyOwned?.()}
          />
        </Suspense>
      ) : null}
      {joinUsed ? (
        <Suspense fallback={null}>
          <JoinWithLinkDialog
            open={joinOpen}
            onOpenChange={setJoinOpen}
            container={curtain}
            onSubmitCode={(keepCode) => {
              keepCode();
              setJoinOpen(false);
              router.push("/join" as Route);
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

"use client";

import { lazy, Suspense, useState, type ReactNode } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronsUpDown,
  House,
  Link2,
  LoaderCircle,
  MailOpen,
  Plus,
} from "lucide-react";

import {
  joinDeclinedMessage,
  writePendingJoinCode,
} from "@/components/join/join-rules";
import { ApiError } from "@/lib/api";

import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonText, skeletonWidth } from "@/components/ui/skeleton-parts";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  GuardedWorkspaceLink,
  useWorkspaceNavigationRequest,
} from "@/components/workspace-navigation-guard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { apiErrorReference } from "@/lib/api-errors";
import {
  isCloud,
  listMyJoinRequests,
  membershipRoleLabels,
  removeMyJoinRequest,
  type MyJoinRequest,
} from "@/lib/auth-api";
import { canOfferCreateOrganization } from "@/lib/create-organization";
import { cn } from "@/lib/utils";

// Loaded only when the person opens "Join with a link" in the cloud.
const JoinWithLinkDialog = lazy(() =>
  import("@/components/join/join-with-link-dialog").then((module) => ({
    default: module.JoinWithLinkDialog,
  })),
);

const WORKSPACE_HOME = "/openview" as Route;
const myJoinRequestsKey = ["auth", "my-join-requests"] as const;

type OrganizationMenuProps = {
  /** The organization name the shell shows. */
  name: string;
  /** While the brand is unknown the trigger shows a skeleton, never a guess. */
  namePending?: boolean;
  organizationId: string | null;
  onSwitchOrganization: (orgId: string) => Promise<void>;
  /** Opens the cloud create-organization dialog once the guard allows it. */
  onCreateOrganization?: () => void;
  /** Runs once the switch passed the unsaved-work guard (closes a drawer). */
  onAccepted?: () => void;
  /** The phone drawer header sets the name at body size. */
  compact?: boolean;
  /**
   * The collapsed rail: the organization mark is the whole trigger, and the
   * menu starts with the workspace home link that the rail no longer shows.
   */
  mark?: ReactNode;
};

/**
 * The organization list while the identity reads: the real label above rows
 * at the real row height (check slot, name line, role line). The selection
 * and the invitations stay hidden until they are known.
 */
function OrganizationMenuSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <>
      <span role="status" className="sr-only">
        Loading organizations…
      </span>
      <div aria-hidden="true">
        {Array.from({ length: rows }, (_, row) => (
          <div
            key={row}
            className="flex min-h-11 items-center gap-2 px-2 py-1 xl:min-h-8"
          >
            <Skeleton className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <SkeletonText
                size="label"
                seed={11 + row}
                width={skeletonWidth(11, row, 96, 168)}
              />
              <SkeletonText
                size="caption"
                seed={23 + row}
                width={skeletonWidth(23, row, 56, 96)}
              />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * The organization name as a menu: the account's organizations, with the
 * current one checked, and its pending invitations. Choosing another
 * organization reopens this tab in it at the workspace home.
 */
export function OrganizationMenu({
  name,
  namePending = false,
  organizationId,
  onSwitchOrganization,
  onCreateOrganization,
  onAccepted,
  compact = false,
  mark,
}: OrganizationMenuProps) {
  const iconOnly = mark !== undefined;
  const router = useRouter();
  const queryClient = useQueryClient();
  const requestNavigation = useWorkspaceNavigationRequest();
  const userId = useVerifiedWorkspaceUserId();
  const suspended = useWorkspaceInteractionSuspended();
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [joinUsed, setJoinUsed] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const current =
    !suspended && identity.data?.id === userId ? identity.data : undefined;
  const memberships = current?.memberships ?? [];
  const invitations = current?.pendingInvitations ?? [];
  const cloud = isCloud(current);
  const canCreate =
    canOfferCreateOrganization(current) && onCreateOrganization !== undefined;
  const requestsQuery = useQuery({
    queryKey: myJoinRequestsKey,
    queryFn: async ({ signal }) => {
      try {
        return await listMyJoinRequests(signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404)
          return { items: [] };
        throw error;
      }
    },
    enabled: open && cloud && !suspended,
  });
  const joinRequests = cloud ? (requestsQuery.data?.items ?? []) : [];

  function openJoinDialog() {
    setOpen(false);
    if (switching) return;
    setJoinUsed(true);
    setJoinOpen(true);
  }

  function submitJoinCode(code: string) {
    const resume = () => {
      writePendingJoinCode(code);
      setJoinOpen(false);
      onAccepted?.();
      router.push("/join" as Route);
    };
    if (requestNavigation("/join", resume)) resume();
  }

  async function removeRequest(item: MyJoinRequest) {
    if (removingId) return;
    setRemovingId(item.id);
    try {
      await removeMyJoinRequest(item.id);
      await queryClient.invalidateQueries({ queryKey: myJoinRequestsKey });
    } catch (error) {
      toast.add({
        title:
          item.status === "declined"
            ? "Could not hide request"
            : "Could not withdraw request",
        description: "Try again.",
        type: "error",
        reference: apiErrorReference(error),
      });
    } finally {
      setRemovingId(null);
    }
  }

  function choose(orgId: string, paused: boolean) {
    setOpen(false);
    if (paused || orgId === organizationId || switching) return;
    const resume = () => {
      onAccepted?.();
      setSwitching(true);
      void onSwitchOrganization(orgId)
        .then(() => router.push(WORKSPACE_HOME))
        .catch((error: unknown) =>
          toast.add({
            title: "Could not switch organization",
            description: `You are still in ${name}. Try again.`,
            type: "error",
            reference: apiErrorReference(error),
          }),
        )
        .finally(() => setSwitching(false));
    };
    if (requestNavigation(WORKSPACE_HOME, resume, "organization")) resume();
  }

  function startCreate() {
    setOpen(false);
    if (switching || !onCreateOrganization) return;
    const resume = () => {
      onAccepted?.();
      onCreateOrganization();
    };
    if (requestNavigation(WORKSPACE_HOME, resume, "organization")) resume();
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={
                namePending
                  ? "Organization"
                  : switching
                    ? `Switching from ${name}`
                    : `Organization: ${name}`
              }
              aria-busy={switching || undefined}
              disabled={suspended || switching}
              title={namePending ? undefined : name}
              className={cn(
                "hover:bg-sidebar-accent focus-visible:outline-ring flex min-h-11 items-center gap-1 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait",
                iconOnly
                  ? "min-w-11 shrink-0 justify-center xl:min-h-8 xl:min-w-8"
                  : "min-w-0 flex-1 px-1 xl:min-h-10",
              )}
            />
          }
        >
          {iconOnly ? (
            switching ? null : (
              mark
            )
          ) : namePending ? (
            <span aria-hidden="true" className="min-w-0 flex-1 py-1">
              <SkeletonText size="label" width={112} />
            </span>
          ) : (
            // The full name shows; it wraps to two lines before it truncates.
            <span
              className={cn(
                "line-clamp-2 min-w-0 flex-1 font-semibold wrap-anywhere",
                compact ? "text-base leading-5" : "text-sm leading-5",
              )}
            >
              {switching ? "Switching…" : name}
            </span>
          )}
          {iconOnly && !switching ? null : switching ? (
            <LoaderCircle
              aria-hidden="true"
              className="text-sidebar-muted size-4 shrink-0 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <ChevronsUpDown
              aria-hidden="true"
              className="text-sidebar-muted size-4 shrink-0"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="Organizations"
          className="w-72 max-w-[calc(100vw-2rem)]"
        >
          {iconOnly ? (
            <>
              <DropdownMenuItem
                render={
                  <GuardedWorkspaceLink
                    href={WORKSPACE_HOME}
                    onAcceptedNavigate={() => setOpen(false)}
                  />
                }
              >
                <House aria-hidden="true" />
                Workspace home
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-muted-foreground px-2 py-1 text-xs font-medium">
              Organizations
            </DropdownMenuLabel>
            {identity.isPending ? (
              <OrganizationMenuSkeleton />
            ) : memberships.length === 0 ? (
              <>
                <p
                  className="text-muted-foreground px-2 py-2 text-sm"
                  role="status"
                >
                  Organizations could not be loaded.
                </p>
                <DropdownMenuItem
                  closeOnClick={false}
                  onClick={() => void identity.refetch()}
                >
                  Try again
                </DropdownMenuItem>
              </>
            ) : null}
            {memberships.map((organization) => {
              const selected = organization.orgId === organizationId;
              const paused = organization.paused === true;
              return (
                <DropdownMenuItem
                  key={organization.orgId}
                  aria-current={selected ? "true" : undefined}
                  disabled={paused}
                  onClick={
                    paused
                      ? undefined
                      : () => choose(organization.orgId, paused)
                  }
                >
                  <Check
                    aria-hidden="true"
                    className={cn("shrink-0", selected ? "" : "invisible")}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{organization.name}</span>
                    <span className="text-muted-foreground block text-xs">
                      {paused
                        ? "Paused"
                        : membershipRoleLabels[organization.role]}
                      {selected ? (
                        <span className="sr-only"> (current)</span>
                      ) : null}
                    </span>
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
          {invitations.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                render={
                  <GuardedWorkspaceLink
                    href={"/auth/setup" as Route}
                    onAcceptedNavigate={() => {
                      setOpen(false);
                      onAccepted?.();
                    }}
                  />
                }
              >
                <MailOpen aria-hidden="true" />
                {invitations.length === 1
                  ? "1 invitation"
                  : `${invitations.length} invitations`}
              </DropdownMenuItem>
            </>
          ) : null}
          {cloud && (joinRequests.length > 0 || requestsQuery.isError) ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel className="text-muted-foreground px-2 py-1 text-xs font-medium">
                  Join requests
                </DropdownMenuLabel>
                {requestsQuery.isError ? (
                  <>
                    <p
                      className="text-muted-foreground px-2 py-2 text-sm"
                      role="status"
                    >
                      Requests could not be loaded.
                    </p>
                    <DropdownMenuItem
                      closeOnClick={false}
                      onClick={() => void requestsQuery.refetch()}
                    >
                      Try again
                    </DropdownMenuItem>
                  </>
                ) : (
                  joinRequests.map((item) => {
                    const declined = item.status === "declined";
                    const busy = removingId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex min-w-0 items-center gap-2 px-2 py-2"
                      >
                        <span className="min-w-0 flex-1 text-sm">
                          <span className="block wrap-anywhere">
                            {declined
                              ? joinDeclinedMessage(item.organization_name)
                              : item.organization_name}
                          </span>
                          {declined ? null : (
                            <span className="text-muted-foreground block text-xs">
                              Waiting
                            </span>
                          )}
                        </span>
                        <DropdownMenuItem
                          closeOnClick={false}
                          className="border-border shrink-0 border px-3"
                          aria-label={
                            declined
                              ? `Hide declined request from ${item.organization_name}`
                              : `Withdraw request to ${item.organization_name}`
                          }
                          aria-busy={busy || undefined}
                          disabled={removingId !== null}
                          onClick={() => void removeRequest(item)}
                        >
                          {declined
                            ? busy
                              ? "Hiding…"
                              : "Hide"
                            : busy
                              ? "Withdrawing…"
                              : "Withdraw"}
                        </DropdownMenuItem>
                      </div>
                    );
                  })
                )}
              </DropdownMenuGroup>
            </>
          ) : null}
          {cloud ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={openJoinDialog}>
                <Link2 aria-hidden="true" />
                Join with a link
              </DropdownMenuItem>
            </>
          ) : null}
          {canCreate ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={startCreate}>
                <Plus aria-hidden="true" />
                Create an organization
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {joinUsed ? (
        <Suspense fallback={null}>
          <JoinWithLinkDialog
            open={joinOpen}
            onOpenChange={setJoinOpen}
            onSubmitCode={submitJoinCode}
          />
        </Suspense>
      ) : null}
    </>
  );
}

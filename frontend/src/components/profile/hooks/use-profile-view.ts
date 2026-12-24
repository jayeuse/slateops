"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDate } from "@/lib/date-time-display";
import { departmentNavigationOptions } from "@/components/department-navigation";
import { workspaceCalendarQueryOptions } from "@/components/systems/manage/adapters/workspace-api";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { useDisplayRegion } from "@/components/use-display-region";
import {
  personProfileFromSelf,
  type PersonProfile,
} from "../adapters/profile-api";
import {
  personCardOptions,
  profileSelfOptions,
} from "../adapters/profile-queries";
import { personProfileOptions } from "../adapters/profile-view-queries";
import type { ProfileExtra } from "../domain/profile-rows";

export type ProfileView =
  | {
      status: "loading";
      own: boolean;
      showDetailsSkeleton: boolean;
      showOrgSkeleton: boolean;
    }
  | {
      status: "ready";
      own: boolean;
      profile: PersonProfile;
      extra: ProfileExtra;
      scope: { userId: string; orgId: string } | null;
    }
  /** Not in this organization, unknown, or hidden from a guest: one answer (PD20). */
  | { status: "unavailable" }
  | {
      status: "failed";
      own: boolean;
      retrying: boolean;
      retry: () => void;
      /** The failed read's request ID (D1.4). */
      reference: string | undefined;
    };

const personId = z.uuid();

function formatCreatedDate(
  iso: string | undefined,
  region: ReturnType<typeof useDisplayRegion>,
): string | null {
  if (!iso) return null;
  if (region) return formatWorkspaceDate(iso, region, { dateStyle: "medium" });
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}

/**
 * The profile that /profile shows: the person's own without `?person=`, or
 * with their own id (in any letter case); otherwise that person's. Without an
 * organization there are no other members: the own profile comes from the
 * account, and any other person is not available.
 */
export function useProfileView(): ProfileView {
  const requested = useSearchParams().get("person");
  const viewerId = useVerifiedWorkspaceUserId();
  const scope = useAdmittedWorkspaceScope();
  const suspended = useWorkspaceInteractionSuspended();
  const accountOnly = scope === null;
  const person = requested?.toLowerCase() || null;
  const own = !person || person === viewerId.toLowerCase();
  const valid = own || (!accountOnly && personId.safeParse(person).success);
  const targetId = own || !person ? viewerId : person;
  const organizationId = scope?.org_id ?? "";

  const read = useQuery({
    ...personProfileOptions(viewerId, organizationId, targetId),
    enabled: !accountOnly && valid && !suspended,
  });

  // Inside an organization, read your own account too for email, creation date,
  // and own department levels — never for a guest's public-only view.
  const self = useQuery({
    ...profileSelfOptions(viewerId),
    enabled:
      valid && !suspended && (accountOnly || (own && read.data?.full === true)),
  });

  // Shell identity provides viewer role and organization name without a new request.
  const identity = useQuery({ ...authMeOptions(), enabled: false });
  const viewerRole =
    identity.data?.role === "admin" || identity.data?.role === "member"
      ? identity.data.role
      : null;

  // Another person's email comes from the shared person card read; a 404 or
  // failure hides only the Email row and never breaks the page.
  const card = useQuery({
    ...personCardOptions(
      { id: viewerId, role: viewerRole ?? "member" },
      targetId,
    ),
    enabled:
      !accountOnly &&
      valid &&
      !own &&
      !suspended &&
      read.data?.full === true &&
      viewerRole !== null,
  });

  // Observe the sidebar's department list without issuing a separate request.
  const departmentQuery = useQuery({
    ...departmentNavigationOptions(),
    enabled: false,
  });
  const departmentMeta = useMemo(() => {
    const map = new Map<string, { name: string; index: number }>();
    const items = departmentQuery.data?.items;
    if (!items) return map;
    items.forEach((item, index) => {
      map.set(item.id, { name: item.name, index });
    });
    return map;
  }, [departmentQuery.data]);

  const workspace = useQuery({
    ...workspaceCalendarQueryOptions(),
    staleTime: 30_000,
    enabled: !accountOnly && valid && own && !suspended,
  });
  const region = useDisplayRegion(workspace.data);

  if (!valid) return { status: "unavailable" };

  const primary = accountOnly ? self : read;
  if (primary.error) {
    if (
      !accountOnly &&
      primary.error instanceof ApiError &&
      primary.error.status === 404
    )
      return { status: "unavailable" };
    return {
      status: "failed",
      own,
      retrying: primary.isFetching,
      reference: apiErrorReference(primary.error),
      retry: () => void primary.refetch(),
    };
  }

  const isKnownGuest = identity.data?.role === "guest";
  if (accountOnly) {
    if (!self.data)
      return {
        status: "loading",
        own,
        showDetailsSkeleton: true,
        showOrgSkeleton: false,
      };
    return {
      status: "ready",
      own,
      profile: personProfileFromSelf(self.data),
      extra: {
        email: self.data.email,
        organization: null,
        accountCreated: formatCreatedDate(self.data.created_at, region),
      },
      scope: null,
    };
  }

  if (!read.data)
    return {
      status: "loading",
      own,
      showDetailsSkeleton: !isKnownGuest,
      showOrgSkeleton: !isKnownGuest,
    };

  const cardData =
    !own &&
    !card.error &&
    card.data?.viewer.id === viewerId &&
    card.data.viewer.role === viewerRole &&
    card.data.targetId === targetId &&
    "email" in card.data.data
      ? card.data.data
      : null;

  const extra: ProfileExtra = own
    ? {
        email: self.error ? null : (self.data?.email ?? null),
        organization:
          self.data?.current_organization?.name ??
          identity.data?.currentOrganization?.name ??
          null,
        accountCreated: self.error
          ? null
          : formatCreatedDate(self.data?.created_at, region),
        departmentMeta,
        ownAccess: self.error ? undefined : self.data?.access,
      }
    : {
        email: cardData?.email ?? null,
        organization: identity.data?.currentOrganization?.name ?? null,
        departmentMeta,
      };

  return {
    status: "ready",
    own,
    profile: read.data,
    extra,
    scope: scope ? { userId: scope.user_id, orgId: scope.org_id } : null,
  };
}

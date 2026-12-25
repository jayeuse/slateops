"use client";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Plus, UserRoundPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { ApiError } from "@/lib/api";
import { formatWorkspaceDateTime } from "@/lib/date-time-display";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";

import {
  accessAdminSessionsOptions,
  accessKeys,
  accessSecurityEventsOptions,
  overviewGroupsOptions,
  overviewSessionsRequest,
  overviewSignInRequests,
  groupListOptions,
  setAccessSecurityDenied,
  statusCountOptions,
  userListOptions,
  userSummaryOptions,
} from "../adapters/access-queries";
import { listAccessSecurityEvents } from "../adapters/security-events-api";
import { accessCatalogOptions } from "../hooks/use-access-catalog";
import {
  attentionItems,
  departmentAccess,
  lastSignInSegments,
  noManagerItems,
  signedInNow,
  signInPage,
  signInWhen,
  type SignInCursor,
  type SignInRow,
} from "../helpers/overview-dashboard";
import { personName } from "../helpers/people";
import { catalogDepartments } from "../hooks/use-access-catalog";
import { listAccessUsers, type AccessDirectoryUser } from "../state/api";
import { AccessHeaderActions } from "./access-header-actions";
import { CreateGroupDialog, hasKeptNewGroup } from "./create-group-dialog";
import { hasKeptInvitation, InvitePersonDialog } from "./invite-person-dialog";
import {
  AccessByDepartment,
  NeedsAttention,
  RecentSignIns,
  WhoIsHere,
  type BlockState,
  type FeedRow,
} from "./overview-blocks";
import { apiErrorReference } from "@/lib/api-errors";
import { listCountText, listTotalText } from "@/lib/list-pagination";

/** From 1280px the page is still and the feed scrolls inside its panel. */
const stillQuery = "(min-width: 80rem)";
function subscribeStill(notify: () => void) {
  const query = window.matchMedia(stillQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

const getSignInId = (row: SignInRow) => row.id;

/** The people one names lookup covers: the feed page and the first chips. */
function lookupIds(
  rows: readonly SignInRow[],
  roster: readonly { id: string }[] | null,
) {
  return [
    ...new Set([
      ...rows.flatMap((row) => (row.personId ? [row.personId] : [])),
      ...(roster ?? []).slice(0, 3).map((person) => person.id),
    ]),
  ].sort();
}
const namesOptions = (ids: string[]) =>
  userListOptions("include", {
    ids,
    limit: Math.max(1, ids.length),
    offset: 0,
  });

/**
 * The department catalog, in name order, for Access by department and the
 * names of the departments without a manager: the largest page (100), so
 * each listed department has its name.
 */
const overviewDepartmentsOptions = () =>
  accessCatalogOptions("departments", {
    limit: 100,
    offset: 0,
    search: "",
    deleted: "exclude",
  });

/**
 * The Overview's line under the title: its group and department totals.
 * The reads are the Overview's own, so the line costs no request. A space
 * holds the line while they load, so nothing below it moves.
 */
export function useOverviewMeta(enabled: boolean): string {
  const suspended = useWorkspaceInteractionSuspended();
  const active = enabled && !suspended;
  const groups = useQuery({ ...overviewGroupsOptions(), enabled: active });
  const departments = useQuery({
    ...overviewDepartmentsOptions(),
    enabled: active,
  });
  if (!enabled) return "";
  if (!groups.data || !departments.data) return " ";
  return `${listCountText(
    groups.data.pagination.total,
    groups.data.pagination.total_is_capped,
    "group",
    "groups",
  )} · ${listCountText(
    departments.data.pagination.total,
    departments.data.pagination.total_is_capped,
    "department",
    "departments",
  )}`;
}

/** Retry only the reads of a block that failed. */
function retryFailed(queries: readonly UseQueryResult[]) {
  return () => {
    for (const query of queries) if (query.isError) void query.refetch();
  };
}

function blockState<Data>(
  queries: readonly UseQueryResult[],
  build: () => Data | null,
): BlockState<Data> {
  if (queries.some((query) => query.isError))
    return {
      status: "error",
      retry: retryFailed(queries),
      reference: apiErrorReference(
        queries.find((query) => query.isError)?.error,
      ),
    };
  const data = queries.every((query) => query.data !== undefined)
    ? build()
    : null;
  return data === null ? { status: "loading" } : { status: "ready", data };
}

/**
 * The administrator's dashboard: who is here, recent sign-ins, what needs
 * attention, and access by department. Every count comes from an existing
 * read; each block loads, fails and retries on its own.
 */
export function OverviewView() {
  const client = useQueryClient();
  const router = useRouter();
  const region = useWorkspaceDisplayRegion();
  const viewerId = useVerifiedWorkspaceUserId();
  const suspended = useWorkspaceInteractionSuspended();
  const [now] = useState(() => Date.now());
  // A kept invitation or new group opens again on return (Back, Forward),
  // as it does on People and Groups; the invitation goes first.
  const [inviteOpen, setInviteOpen] = useState(() =>
    hasKeptInvitation(viewerId),
  );
  const [createOpen, setCreateOpen] = useState(
    () => !hasKeptInvitation(viewerId) && hasKeptNewGroup(viewerId),
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const feedHeadingRef = useRef<HTMLHeadingElement>(null);
  const [feedBodyElement, setFeedBodyElement] = useState<HTMLElement | null>(
    null,
  );
  const [frameScrollElement, setFrameScrollElement] =
    useState<HTMLElement | null>(null);
  const [extraPeople, setExtraPeople] = useState<
    ReadonlyMap<string, AccessDirectoryUser>
  >(() => new Map());

  useLayoutEffect(() => {
    setFrameScrollElement(
      rootRef.current?.closest<HTMLElement>(".access-ui") ?? null,
    );
  }, []);

  const still = useSyncExternalStore(
    subscribeStill,
    () => window.matchMedia(stillQuery).matches,
    () => false,
  );
  const feedScrollElement = still ? feedBodyElement : frameScrollElement;

  // One-row totals, shared with the People status filters.
  const administrators = useQuery({
    ...userListOptions("exclude", {
      role: "admin",
      status: "active",
      limit: 1,
      offset: 0,
    }),
    enabled: !suspended,
  });
  const unassigned = useQuery({
    ...userListOptions("exclude", { group_id: "none", limit: 1, offset: 0 }),
    enabled: !suspended,
  });
  const noAccess = useQuery({
    ...groupListOptions("exclude", {
      without_access: true,
      limit: 1,
      offset: 0,
    }),
    enabled: !suspended,
  });
  const noMembers = useQuery({
    ...groupListOptions("exclude", {
      without_members: true,
      limit: 1,
      offset: 0,
    }),
    enabled: !suspended,
  });
  const ending = useQuery({
    ...statusCountOptions("ending"),
    enabled: !suspended,
  });
  const pending = useQuery({
    ...statusCountOptions("pending"),
    enabled: !suspended,
  });
  const active = useQuery({
    ...statusCountOptions("active"),
    enabled: !suspended,
  });
  // Who's here leaves disabled people out and says how many (People's
  // Disabled total, the same one-row read).
  const disabled = useQuery({
    ...statusCountOptions("disabled"),
    enabled: !suspended,
  });
  // The activity windows: active people inactive for more than 1, 7, 30 days.
  const day = useQuery({ ...userSummaryOptions(1), enabled: !suspended });
  const week = useQuery({ ...userSummaryOptions(7), enabled: !suspended });
  const month = useQuery({ ...userSummaryOptions(30), enabled: !suspended });
  const sessions = useQuery({
    ...accessAdminSessionsOptions(client, overviewSessionsRequest),
    enabled: !suspended,
  });
  // The sign-in feed appends older events via the `occurred_before` cursor.
  const [signInRequest, lockoutRequest] = useMemo(
    () => overviewSignInRequests(null),
    [],
  );
  const signIns = useQuery({
    ...accessSecurityEventsOptions(client, signInRequest),
    enabled: !suspended,
  });
  const lockouts = useQuery({
    ...accessSecurityEventsOptions(client, lockoutRequest),
    enabled: !suspended,
  });
  const groups = useQuery({ ...overviewGroupsOptions(), enabled: !suspended });
  const departments = useQuery({
    ...overviewDepartmentsOptions(),
    enabled: !suspended,
  });
  // Guests are capped at Read; group members carry no role, so one bounded
  // read of the guests applies the cap.
  const guests = useQuery({
    ...userListOptions("exclude", { role: "guest", limit: 100, offset: 0 }),
    enabled: !suspended,
  });

  // The viewer's own chip goes last, after the other people signed in.
  const signedIn = sessions.data ? signedInNow(sessions.data.items) : null;
  const roster = useMemo(
    () =>
      signedIn
        ? [
            ...signedIn.filter((person) => person.id !== viewerId),
            ...signedIn.filter((person) => person.id === viewerId),
          ]
        : null,
    [signedIn, viewerId],
  );
  const initialPage = useMemo(
    () =>
      signIns.data && lockouts.data
        ? signInPage(
            [signIns.data.items, lockouts.data.items],
            null,
            PANEL_PAGE_SIZE,
          )
        : null,
    [lockouts.data, signIns.data],
  );
  const firstFeedPage = useMemo<InfinitePage<SignInRow> | null>(() => {
    if (!initialPage) return null;
    const oldest = initialPage.rows.at(-1);
    const nextCursor =
      initialPage.hasOlder && oldest
        ? JSON.stringify({
            direction: "older",
            at: oldest.occurredAt,
            id: oldest.id,
          } satisfies SignInCursor)
        : null;
    return {
      items: initialPage.rows,
      hasMore: initialPage.hasOlder && nextCursor !== null,
      nextOffset: initialPage.rows.length,
      cursor: nextCursor,
    };
  }, [initialPage]);
  const feedReadAt =
    signIns.data && lockouts.data
      ? Math.max(readStamp(signIns), readStamp(lockouts))
      : 0;

  const loadOlderSignIns = useCallback(
    async ({
      cursor,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<SignInRow>> => {
      const parsed = cursor ? (JSON.parse(cursor) as SignInCursor) : null;
      const [events, locks] = await Promise.all(
        overviewSignInRequests(parsed).map((request) =>
          listAccessSecurityEvents(request, signal),
        ),
      );
      const next = signInPage(
        [events.items, locks.items],
        parsed,
        PANEL_PAGE_SIZE,
      );
      const named = lookupIds(next.rows, null);
      if (named.length > 0 && !signal.aborted) {
        try {
          const usersPage = await listAccessUsers({
            deleted: "include",
            sort_by: "username",
            ids: named,
            limit: Math.max(1, named.length),
            offset: 0,
            signal,
          });
          if (!signal.aborted) {
            setExtraPeople((current) => {
              const merged = new Map(current);
              for (const user of usersPage.items) merged.set(user.id, user);
              return merged;
            });
          }
        } catch (error) {
          if (
            error instanceof ApiError &&
            (error.status === 401 || error.status === 403)
          )
            throw error;
          // Names fall back to "Former member" without failing the event feed.
        }
      }
      const oldest = next.rows.at(-1);
      const nextCursor =
        next.hasOlder && oldest
          ? JSON.stringify({
              direction: "older",
              at: oldest.occurredAt,
              id: oldest.id,
            } satisfies SignInCursor)
          : null;
      return {
        items: next.rows,
        hasMore: next.hasOlder && nextCursor !== null,
        nextOffset: next.rows.length,
        cursor: nextCursor,
      };
    },
    [],
  );

  const refreshSignIns = useCallback(async () => {
    const [first, second] = await Promise.all([
      signIns.refetch(),
      lockouts.refetch(),
    ]);
    if (first.isError) throw first.error;
    if (second.isError) throw second.error;
  }, [lockouts, signIns]);

  const handleFeedAccessLost = useCallback(
    (error: ApiError) => {
      setExtraPeople(new Map());
      if (error.status === 401) {
        setAccessSecurityDenied(client, "policy", true);
        setAccessSecurityDenied(client, "sessions", true);
        setAccessSecurityDenied(client, "events", true);
        recordListDenial(
          client,
          [
            accessKeys.securityEvents(),
            accessKeys.security(),
            accessKeys.adminSessions(),
          ],
          error,
        );
      } else if (error.status === 403) {
        setAccessSecurityDenied(client, "events", true);
        recordListDenial(client, [accessKeys.securityEvents()], error);
      } else {
        recordListDenial(client, [accessKeys.securityEvents()], error);
      }
    },
    [client],
  );

  const handleFocusSignIn = useCallback(
    (id: string) => {
      feedBodyElement
        ?.querySelector<HTMLElement>(`[data-signin-id="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true });
    },
    [feedBodyElement],
  );

  const feedList = useInfiniteList({
    resetKey: viewerId,
    firstPage: firstFeedPage,
    firstPageError: signIns.error ?? lockouts.error,
    readAt: feedReadAt,
    getId: getSignInId,
    loadPage: loadOlderSignIns,
    overlap: 0,
    loadErrorMessage: "More sign-ins could not be loaded.",
    onRefresh: refreshSignIns,
    onAccessLost: handleFeedAccessLost,
    scrollElement: feedScrollElement,
    rootMargin: still ? "240px 0px" : "-999999px 0px",
    enabled: !suspended,
    onFocusItem: handleFocusSignIn,
    focusTopRef: feedHeadingRef,
  });

  // One lookup names the people the first feed page and the roster show.
  const ids = useMemo(
    () => lookupIds(initialPage?.rows ?? [], roster),
    [initialPage?.rows, roster],
  );
  const names = useQuery({
    ...namesOptions(ids),
    enabled:
      initialPage !== null &&
      !sessions.isPending &&
      ids.length > 0 &&
      !suspended,
  });
  const people = useMemo(() => {
    const map = new Map(extraPeople);
    for (const user of names.data?.items ?? []) map.set(user.id, user);
    return map;
  }, [extraPeople, names.data?.items]);

  const all = [
    administrators,
    unassigned,
    noAccess,
    noMembers,
    ending,
    pending,
    active,
    disabled,
    day,
    week,
    month,
    sessions,
    signIns,
    lockouts,
    groups,
    departments,
    guests,
  ];
  const denied =
    all.some(
      (query) =>
        query.error instanceof ApiError &&
        [401, 403].includes(query.error.status),
    ) ||
    Boolean(
      feedList.accessLost && [401, 403].includes(feedList.accessLost.status),
    );
  const feedDenied = Boolean(feedList.accessLost);

  const presence = blockState(
    [day, week, month, active, pending, disabled, sessions],
    () =>
      day.data &&
      week.data &&
      month.data &&
      active.data &&
      pending.data &&
      disabled.data &&
      roster
        ? {
            bar: lastSignInSegments({
              active: active.data.pagination.total,
              pending: pending.data.pagination.total,
              signedInNow: roster.length,
              inactive: {
                1: day.data.inactive_people,
                7: week.data.inactive_people,
                30: month.data.inactive_people,
              },
              neverSignedIn: month.data.no_recorded_sign_in,
            }),
            disabled: disabled.data.pagination.total,
            roster: roster.map((person) => ({
              id: person.id,
              label: person.id === viewerId ? "You" : person.name,
              name: person.name,
              avatarUrl: people.get(person.id)?.avatar_url ?? null,
            })),
            partial: sessions.data?.pagination.has_more ?? false,
          }
        : null,
  );

  const feedState = blockState<FeedRow[]>(
    [signIns, lockouts, ...(ids.length ? [names] : [])],
    () => {
      if (firstFeedPage === null || feedDenied) return null;
      const online = new Set((roster ?? []).map((person) => person.id));
      return feedList.items.map((row) => {
        const user = row.personId ? people.get(row.personId) : undefined;
        const name = user
          ? personName(user)
          : row.personId
            ? "Former member"
            : "Unknown account";
        return {
          id: row.id,
          ...signInWhen(row.occurredAt, now, region),
          dateTime: row.occurredAt,
          label: row.personId === viewerId ? "You" : name,
          name,
          person: row.personId
            ? {
                id: row.personId,
                avatarUrl: user?.avatar_url ?? null,
                online: online.has(row.personId),
              }
            : null,
          address: row.address,
          result: row.result,
        };
      });
    },
  );

  // Departments without a manager (R13): the rows wait for the summary and
  // the department names, never for the group read; without it "Add a
  // manager" opens the Groups list.
  const withoutManager = month.data?.departments_without_manager ?? [];
  const catalog = departments.data
    ? catalogDepartments(departments.data.items).map((department) => ({
        id: department.id,
        name: department.department_name,
      }))
    : [];
  const managerGroups = groups.data
    ? {
        items: groups.data.items,
        complete: groups.data.pagination.total <= groups.data.items.length,
      }
    : null;

  const counts = [
    administrators,
    month,
    pending,
    unassigned,
    noAccess,
    noMembers,
    ending,
    ...(withoutManager.length ? [departments] : []),
  ];
  const attention = blockState(counts, () =>
    administrators.data &&
    month.data &&
    pending.data &&
    unassigned.data &&
    noAccess.data &&
    noMembers.data &&
    ending.data
      ? attentionItems(
          {
            administrators: administrators.data.pagination.total,
            adminsWithoutTwoStep: month.data.admins_without_mfa,
            adminsTwoStepUnknown: month.data.admins_mfa_unknown,
            pendingInvitations: pending.data.pagination.total,
            withoutGroup: unassigned.data.pagination.total,
            groupsWithoutAccess: noAccess.data.pagination.total,
            groupsWithoutMembers: noMembers.data.pagination.total,
            guestsEndingSoon: ending.data.pagination.total,
          },
          // Two-step counts come from a summary read and are never capped.
          {
            administrators: administrators.data.pagination.total_is_capped,
            pendingInvitations: pending.data.pagination.total_is_capped,
            withoutGroup: unassigned.data.pagination.total_is_capped,
            groupsWithoutAccess: noAccess.data.pagination.total_is_capped,
            groupsWithoutMembers: noMembers.data.pagination.total_is_capped,
            guestsEndingSoon: ending.data.pagination.total_is_capped,
          },
          noManagerItems(withoutManager, catalog, managerGroups),
        )
      : null,
  );

  const byDepartment = blockState([groups, departments, guests], () => {
    if (!groups.data || !departments.data || !guests.data) return null;
    const rows = departmentAccess(
      catalog,
      groups.data.items,
      new Set(guests.data.items.map((guest) => guest.id)),
    ).map((row, index) => ({ ...row, index }));
    const groupTotal = groups.data.pagination.total;
    const departmentTotal = departments.data.pagination.total;
    return {
      rows,
      administrators: administrators.data?.pagination.total ?? null,
      partial:
        groupTotal > groups.data.items.length
          ? `Counts from the first ${groups.data.items.length} of ${listTotalText(groupTotal, groups.data.pagination.total_is_capped)} groups.`
          : departmentTotal > rows.length
            ? `Showing the first ${rows.length} of ${listTotalText(departmentTotal, departments.data.pagination.total_is_capped)} departments.`
            : guests.data.pagination.total > guests.data.items.length
              ? `Guests capped at Read from the first ${guests.data.items.length} guests.`
              : null,
    };
  });

  if (denied)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>Only administrators can see the overview</EmptyTitle>
          <EmptyDescription>
            Ask an administrator if you need to check who has access.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  return (
    <div ref={rootRef} className="access-overview flex min-w-0 flex-col gap-4">
      <AccessHeaderActions>
        <Button variant="outline" onClick={() => setCreateOpen(true)}>
          <Plus aria-hidden="true" />
          Create group
        </Button>
        <Button onClick={() => setInviteOpen(true)}>
          <UserRoundPlus aria-hidden="true" />
          Invite person
        </Button>
      </AccessHeaderActions>
      <WhoIsHere
        state={presence}
        asOf={
          month.data ? (
            <span className="text-muted-foreground text-sm tabular-nums">
              As of{" "}
              <time dateTime={month.data.as_of}>
                {region
                  ? formatWorkspaceDateTime(month.data.as_of, region, {
                      timeStyle: "short",
                    })
                  : new Intl.DateTimeFormat(undefined, {
                      timeStyle: "short",
                    }).format(new Date(month.data.as_of))}
              </time>
            </span>
          ) : null
        }
      />
      {/* Needs attention comes first on a phone; from 1280px the grid
          areas place it beside the feed. */}
      <NeedsAttention
        state={attention}
        onCreateGroup={() => setCreateOpen(true)}
      />
      <RecentSignIns
        state={feedState}
        bodyRef={setFeedBodyElement}
        headingRef={feedHeadingRef}
        rows={PANEL_PAGE_SIZE}
        feed={{
          hasMore: feedList.hasMore,
          loadingMore: feedList.loadingMore,
          error: feedList.error,
          loadedPages: feedList.loadedPages,
          stalled: feedList.stalled,
          showBackToTop: feedList.showBackToTop,
          denied: feedDenied,
          sentinelRef: feedList.sentinelRef,
          loadMoreButtonRef: feedList.loadMoreButtonRef,
          endContainerRef: feedList.endContainerRef,
          statusRef: feedList.statusRef,
          endRef: feedList.endRef,
          retryTargetRef: feedList.retryTargetRef,
          onLoadMore: () => void feedList.loadMore(),
          onRetry: () => void feedList.retry(),
          onRefresh: () => void feedList.refresh(),
          onBackToTop: feedList.backToTop,
        }}
      />
      <AccessByDepartment state={byDepartment} />
      <InvitePersonDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onFound={(userId) =>
          router.push(`/access?view=people&user=${userId}` as Route)
        }
      />
      <CreateGroupDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(group) =>
          router.push(`/access?view=groups&group=${group.id}` as Route)
        }
      />
    </div>
  );
}

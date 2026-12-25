"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { skeletonWidth } from "@/components/ui/skeleton-parts";
import { toast } from "@/components/ui/toast";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { ApiError } from "@/lib/api";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";

import {
  accessKeys,
  invalidateUserRows,
  userSessionsOptions,
} from "../adapters/access-queries";
import {
  formatDateTime,
  peopleErrorMessage,
  personName,
} from "../helpers/people";
import {
  listAccessUserSessions,
  revokeAccessUserSession,
  revokeAccessUserSessions,
  type AccessSession,
  type AccessUser,
} from "../state/api";
import { ReadError } from "@/components/ui/read-error";
import { apiErrorReference } from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";

type Revoke = { kind: "one"; session: AccessSession } | { kind: "all" };

const getSessionId = (session: AccessSession) => session.id;

function deviceLabel(session: AccessSession): string {
  return session.user_agent?.trim() || "Unknown device";
}

export function PersonSessions({
  person,
  self,
  onSessionsChanged,
}: {
  person: AccessUser;
  /** The signed-in administrator is looking at their own sessions. */
  self: boolean;
  onSessionsChanged?: (userId: string) => void;
}) {
  const client = useQueryClient();
  const region = useWorkspaceDisplayRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocusTargetRef = useRef<string | null>(null);
  const [sectionElement, setSectionElement] = useState<HTMLElement | null>(
    null,
  );
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const setSectionRef = useCallback((node: HTMLElement | null) => {
    setSectionElement(node);
    setScrollElement(node?.closest<HTMLElement>('[role="tabpanel"]') ?? null);
  }, []);

  const sessions = useQuery({
    ...userSessionsOptions(person.id, { limit: PANEL_PAGE_SIZE, offset: 0 }),
    enabled: !suspended,
  });
  const [revoke, setRevoke] = useState<Revoke | null>(null);
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";

  const firstPage = useMemo<InfinitePage<AccessSession> | null>(() => {
    if (!sessions.data) return null;
    return {
      items: sessions.data.items,
      hasMore: sessions.data.pagination.has_more,
      nextOffset:
        sessions.data.pagination.offset + sessions.data.pagination.count,
      total: sessions.data.pagination.total,
      totalIsCapped: sessions.data.pagination.total_is_capped,
    };
  }, [sessions.data]);
  const readAt = readStamp(sessions);

  const loadPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AccessSession>> => {
      const next = await listAccessUserSessions(person.id, {
        limit: PANEL_PAGE_SIZE,
        offset,
        signal,
      });
      return {
        items: next.items,
        hasMore: next.pagination.has_more,
        nextOffset: next.pagination.offset + next.pagination.count,
        total: next.pagination.total,
        totalIsCapped: next.pagination.total_is_capped,
      };
    },
    [person.id],
  );

  const refreshFirstPage = useCallback(async () => {
    const result = await sessions.refetch();
    if (result.isError) throw result.error;
  }, [sessions]);

  const handleAccessLost = useCallback(
    (caught: ApiError) => {
      setRevoke(null);
      if (caught.status === 404) {
        recordListDenial(client, [accessKeys.userSessions(person.id)], caught);
        return;
      }
      recordListDenial(client, [accessKeys.userSessionsAll], caught);
    },
    [client, person.id],
  );

  const handleFocusItem = useCallback(
    (id: string) => {
      const row = sectionElement?.querySelector<HTMLElement>(
        `[data-session-id="${CSS.escape(id)}"]`,
      );
      (row?.querySelector<HTMLElement>("button") ?? row)?.focus({
        preventScroll: true,
      });
    },
    [sectionElement],
  );

  const list = useInfiniteList({
    resetKey: person.id,
    firstPage,
    firstPageError: sessions.error,
    readAt,
    getId: getSessionId,
    loadPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More sessions could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: headingRef,
  });

  const denied = Boolean(list.accessLost);
  const items = denied ? [] : list.items;
  const total = denied ? 0 : (list.total ?? 0);

  async function confirm() {
    if (!revoke || pending) return;
    setPending(true);
    setError("");
    try {
      if (revoke.kind === "one") {
        const index = items.findIndex((item) => item.id === revoke.session.id);
        const nextId =
          index >= 0
            ? (items[index + 1]?.id ?? items[index - 1]?.id ?? null)
            : null;
        pendingFocusTargetRef.current = nextId ?? "__heading__";
        await revokeAccessUserSession(person.id, revoke.session.id);
        list.removeItem(revoke.session.id, person.id);
      } else {
        pendingFocusTargetRef.current = "__heading__";
        await revokeAccessUserSessions(person.id);
        await list.refresh({ own: true });
      }
      toast.add({
        title: revoke.kind === "one" ? "Session ended" : "Sessions ended",
        type: "success",
      });
      setRevoke(null);
      void client.invalidateQueries({
        queryKey: accessKeys.userSessions(person.id),
      });
      void invalidateUserRows(client, person.id);
      void client.invalidateQueries({ queryKey: accessKeys.directory() });
      onSessionsChanged?.(person.id);
    } catch (caught) {
      setError(
        peopleErrorMessage(
          caught,
          "The session could not be ended. Try again.",
        ),
        caught,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      ref={setSectionRef}
      aria-labelledby="person-sessions-title"
      className="space-y-3"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3
            ref={headingRef}
            tabIndex={-1}
            id="person-sessions-title"
            className="font-semibold outline-none"
          >
            Sessions
          </h3>
          {/* With no sessions the empty state below says it once. */}
          {denied || (firstPage !== null && total === 0) ? null : (
            <p className="text-muted-foreground text-sm tabular-nums">
              {firstPage !== null
                ? `${total} active ${total === 1 ? "session" : "sessions"}`
                : "Devices where this person is signed in."}
            </p>
          )}
        </div>
        {!denied &&
        (self
          ? total > (items.some((session) => session.current) ? 1 : 0)
          : total > 0) ? (
          <Button
            variant="outline"
            className="w-full sm:w-auto"
            onClick={() => {
              setError("");
              setRevoke({ kind: "all" });
            }}
          >
            <LogOut aria-hidden="true" />
            {self ? "Sign out other sessions" : "Sign out everywhere"}
          </Button>
        ) : null}
      </div>
      {denied ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          {list.accessLost?.status === 401
            ? "Sign in again to see sessions."
            : list.accessLost?.status === 404
              ? "Sessions are not available."
              : "You cannot see sessions."}
        </p>
      ) : sessions.isError && list.items.length === 0 ? (
        <ReadError
          message="Sessions could not be loaded."
          reference={apiErrorReference(sessions.error)}
          onRetry={() => void sessions.refetch()}
        />
      ) : (
        <LoadingRegion
          loading={firstPage === null && sessions.isPending}
          label="Loading sessions…"
          skeleton={
            <ul
              aria-hidden="true"
              className="divide-border rounded-concentric bg-popover divide-y border px-4 shadow-xs"
            >
              {Array.from({ length: 2 }, (_, row) => (
                <li
                  key={row}
                  className="flex min-w-0 flex-col justify-center gap-2 py-3"
                >
                  <Skeleton
                    className="h-4"
                    style={{ width: skeletonWidth(7, row, 120, 200) }}
                  />
                  <Skeleton
                    className="h-4"
                    style={{ width: skeletonWidth(8, row, 140, 240) }}
                  />
                  <Skeleton
                    className="h-4"
                    style={{ width: skeletonWidth(9, row, 160, 260) }}
                  />
                </li>
              ))}
            </ul>
          }
        >
          {items.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border p-4 text-sm">
              No active sessions.
            </p>
          ) : (
            <div className="space-y-2">
              {list.hasUpdates ? (
                <InfiniteListUpdates onRefresh={() => void list.refresh()} />
              ) : null}
              <ul
                aria-label="Sessions"
                className="divide-border rounded-concentric bg-popover divide-y border px-4 shadow-xs"
              >
                {items.map((session) => (
                  <li
                    key={session.id}
                    data-session-id={session.id}
                    tabIndex={-1}
                    className="flex min-w-0 flex-col gap-2 py-3 outline-none sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="min-w-0 break-words">
                          {deviceLabel(session)}
                        </span>
                        {session.current ? (
                          <Badge variant="secondary">This session</Badge>
                        ) : null}
                      </p>
                      <p className="text-muted-foreground text-sm break-all">
                        Sign-in address: {session.ip_address ?? "Unknown"}
                      </p>
                      <p className="text-muted-foreground text-sm">
                        Last active{" "}
                        {formatDateTime(session.refreshed_at, region)} · Signed
                        in {formatDateTime(session.created_at, region)}
                      </p>
                    </div>
                    {session.current ? null : (
                      <Button
                        variant="ghost"
                        className="w-full shrink-0 sm:w-auto"
                        aria-label={`Sign out ${deviceLabel(session)}, last active ${formatDateTime(session.refreshed_at, region)}`}
                        onClick={() => {
                          setError("");
                          setRevoke({ kind: "one", session });
                        }}
                      >
                        Sign out
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              <InfiniteListEnd
                hasMore={list.hasMore}
                loadingMore={list.loadingMore}
                error={list.error}
                loadedPages={list.loadedPages}
                itemCount={items.length}
                stalled={list.stalled}
                hasUpdates={list.hasUpdates}
                sentinelRef={list.sentinelRef}
                loadMoreButtonRef={list.loadMoreButtonRef}
                containerRef={list.endContainerRef}
                statusRef={list.statusRef}
                endRef={list.endRef}
                retryTargetRef={list.retryTargetRef}
                onLoadMore={() => void list.loadMore()}
                onRetry={() => void list.retry()}
                onRefresh={() => void list.refresh()}
                className="px-0"
              />
              {list.loadedPages > 1 || list.showBackToTop ? (
                <InfiniteListFooter
                  total={list.total}
                  totalIsCapped={list.totalIsCapped}
                  one="session"
                  many="sessions"
                  showBackToTop={list.showBackToTop}
                  onBackToTop={list.backToTop}
                  className="bg-transparent px-0"
                />
              ) : null}
            </div>
          )}
        </LoadingRegion>
      )}

      <ConfirmDialog
        open={revoke !== null}
        title={
          revoke?.kind === "one"
            ? "Sign out session?"
            : self
              ? "Sign out other sessions?"
              : "Sign out everywhere?"
        }
        description={
          revoke?.kind === "one"
            ? `${deviceLabel(revoke.session)} will need to sign in again.`
            : self
              ? "Your other devices will need to sign in again. This session stays signed in."
              : `Every device of ${personName(person)} will need to sign in again.`
        }
        confirmLabel={
          revoke?.kind === "one"
            ? "Sign out session"
            : self
              ? "Sign out other sessions"
              : "Sign out everywhere"
        }
        tone="destructive"
        pending={pending}
        pendingLabel="Signing out…"
        error={error}
        errorReference={errorFailure?.reference}
        onCancel={() => {
          pendingFocusTargetRef.current = null;
          setRevoke(null);
        }}
        onConfirm={() => void confirm()}
        finalFocus={() => {
          const target = pendingFocusTargetRef.current;
          pendingFocusTargetRef.current = null;
          if (!target) return undefined;
          if (target === "__heading__") return headingRef.current;
          const row = sectionElement?.querySelector<HTMLElement>(
            `[data-session-id="${CSS.escape(target)}"]`,
          );
          if (row) return row.querySelector<HTMLElement>("button") ?? row;
          return headingRef.current;
        }}
      />
    </section>
  );
}

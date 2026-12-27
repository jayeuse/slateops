"use client";
import { useDisplayRegion } from "@/components/use-display-region";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import { ApiError } from "@/lib/api";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { Alert } from "@/components/ui/alert";
import { reportDone, reportError } from "@/lib/feedback";
import { apiErrorReference, isApiAccessLoss } from "@/lib/api-errors";
import {
  formatWorkspaceDateTime,
  type WorkspaceRegion,
} from "@/lib/date-time-display";
import { manageWorkspaceOptions } from "../../manage/adapters/manage-queries";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import { Action } from "../../shared/components/ui";
import {
  markAllNotificationsRead,
  markNotificationRead,
  type Notification,
} from "../../shared/adapters/notifications-api";
import {
  beginNotificationCommand,
  endNotificationCommand,
  notificationCommandOptions,
  isNotificationAccountAvailable,
  notificationReadRefused,
  notificationTitleOptions,
  refreshNotificationReads,
  refuseNotificationReads,
  resetNotificationPages,
} from "../adapters/platform-queries";
import { notificationPresentation } from "../helpers/notification-kind";

export function useNotificationCommands() {
  const client = useQueryClient();
  const pending = useQuery(notificationCommandOptions()).data;
  const suspended = useWorkspaceInteractionSuspended();
  const active = useRef(false);
  const allowed = useRef(!suspended);
  useLayoutEffect(() => {
    allowed.current = !suspended;
  }, [suspended]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function run(id: string | null) {
    const command = id ?? "all";
    if (!allowed.current || !beginNotificationCommand(client, command)) return;
    try {
      if (id) await markNotificationRead(id);
      else await markAllNotificationsRead();
      // Reconcile this account even if its initiating inbox left. The shell
      // revokes admission synchronously when its privacy curtain activates.
      if (!isNotificationAccountAvailable(client)) return;
      await refreshNotificationReads(client);
      if (!active.current || !allowed.current) return;
      reportDone(
        id ? "Notification marked as read." : "Notifications marked as read.",
      );
    } catch (error) {
      if (!isNotificationAccountAvailable(client)) return;
      if (error instanceof ApiError && error.status === 404)
        await resetNotificationPages(client);
      else if (notificationReadRefused(error)) refuseNotificationReads(client);
      if (!active.current || !allowed.current) return;
      reportError(
        id
          ? "This notification could not be marked as read. Try again."
          : "Notifications could not be marked as read. Try again.",
        apiErrorReference(error),
      );
    } finally {
      endNotificationCommand(client);
    }
  }
  return {
    pending,
    markOne: (id: string) => run(id),
    markAll: () => run(null),
  };
}

export type NotificationDateFormat =
  { state: "ready"; region: WorkspaceRegion } | { state: "pending" | "error" };

export function NotificationTime({
  value,
  format,
}: {
  value: string;
  format: NotificationDateFormat;
}) {
  return (
    <time dateTime={value}>
      {format.state === "ready"
        ? formatWorkspaceDateTime(value, format.region, {
            dateStyle: "medium",
            timeStyle: "short",
          })
        : format.state === "error"
          ? "Date unavailable"
          : "…"}
    </time>
  );
}

/** One notification, as the bell and the inbox show it. `schedule` follows the delivery time. */
export function NotificationBody({
  item,
  commands,
  format,
  schedule,
  onNavigate,
}: {
  item: Notification;
  commands: { pending: string | null; markOne: (id: string) => void };
  format: NotificationDateFormat;
  schedule?: ReactNode;
  onNavigate?: () => void;
}) {
  const suspended = useWorkspaceInteractionSuspended();
  const userId = useVerifiedWorkspaceUserId();
  const source = useQuery({
    ...notificationTitleOptions(item, userId),
    enabled: !suspended,
  });
  const title =
    !source.isFetching && !source.isError ? source.data?.title : undefined;
  const refused = isApiAccessLoss(source.error);
  const { label, href, actionLabel } = notificationPresentation(item);
  const unread = item.status === "unread";
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <span
            aria-hidden="true"
            className={`mt-2 size-2 shrink-0 rounded-full ${unread ? "bg-primary" : "bg-transparent"}`}
          />
          <div className="min-w-0">
            {title ? (
              <p
                className={`break-words ${unread ? "font-semibold" : "font-medium"}`}
              >
                {title}
              </p>
            ) : refused ? (
              <p className="text-muted-foreground text-sm">
                You no longer have access to this item.
              </p>
            ) : source.isError ? (
              <Alert
                role="alert"
                variant="destructive"
                reference={apiErrorReference(source.error)}
              >
                The title couldn’t be loaded.
              </Alert>
            ) : (
              // As high as the title that takes its place, so the row stays still.
              <p>
                <span className="text-muted-foreground text-sm">
                  Checking title…
                </span>
              </p>
            )}
            {title !== label && (
              <p className="text-muted-foreground text-sm">{label}</p>
            )}
          </div>
        </div>
        <span
          className={`shrink-0 text-sm ${unread ? "text-foreground font-medium" : "text-muted-foreground"}`}
        >
          {unread ? "Unread" : "Read"}
        </span>
      </div>
      <p className="text-muted-foreground pl-4 text-xs">
        Delivered <NotificationTime value={item.createdAt} format={format} />
        {schedule}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-4">
        {title && href && (
          <GuardedWorkspaceLink
            href={href as Route}
            organizationId={
              item.subjectType === "comms_message" ? item.orgId : undefined
            }
            onAcceptedNavigate={onNavigate}
            className="text-primary focus-visible:outline-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 xl:min-h-8"
          >
            {actionLabel}
          </GuardedWorkspaceLink>
        )}
        {source.isError && !refused && (
          <Action
            type="button"
            size="sm"
            disabled={source.isFetching}
            onClick={() => void source.refetch()}
          >
            Try again
          </Action>
        )}
        {item.status === "unread" && (
          <Action
            type="button"
            size="sm"
            disabled={Boolean(commands.pending)}
            onClick={() => void commands.markOne(item.id)}
          >
            {commands.pending === item.id ? "Marking as read…" : "Mark as read"}
          </Action>
        )}
      </div>
    </>
  );
}

export function NotificationItems({
  items,
  onNavigate,
  commands,
}: {
  items: Notification[];
  onNavigate: () => void;
  commands: ReturnType<typeof useNotificationCommands>;
}) {
  const suspended = useWorkspaceInteractionSuspended();
  const workspace = useQuery({
    ...manageWorkspaceOptions(),
    enabled: !suspended,
  });
  const displayRegion = useDisplayRegion(workspace.data);
  const format: NotificationDateFormat = displayRegion
    ? { state: "ready", region: displayRegion }
    : { state: workspace.isError ? "error" : "pending" };
  return (
    <ul className="divide-y" aria-label="Notifications">
      {items.map((item) => (
        <li key={item.id} className="space-y-2 py-3">
          <NotificationBody
            item={item}
            onNavigate={onNavigate}
            commands={commands}
            format={format}
          />
        </li>
      ))}
    </ul>
  );
}

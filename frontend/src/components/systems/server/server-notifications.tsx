"use client";

import { Bell } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Route } from "next";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ReadError } from "@/components/ui/read-error";
import { Skeleton } from "@/components/ui/skeleton";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { useWorkspaceRegion } from "@/components/systems/manage/components/backup-time";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDateTime } from "@/lib/date-time";
import { toast } from "@/components/ui/toast";

import {
  markAllServerNotificationsRead,
  markServerNotificationRead,
  serverNotificationPresentation,
  type ServerNotification,
} from "./adapters/server-api";
import {
  SERVER_NOTIFICATIONS_PAGE_SIZE,
  serverKeys,
  serverNotificationCountOptions,
  serverNotificationsOptions,
} from "./adapters/server-queries";

function MessagesSkeleton() {
  return (
    <ul aria-hidden="true" className="divide-border divide-y">
      {[0, 1, 2].map((row) => (
        <li key={row} className="space-y-2 py-3">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-4 w-12" />
          </div>
          <Skeleton className="h-3 w-44" />
        </li>
      ))}
    </ul>
  );
}

/**
 * Server admin message bell: polls unread count every 60s while visible,
 * opens a popover listing server messages with read and read-all commands.
 * Makes no organization requests and opens no event stream.
 */
export function ServerNotificationBell({
  accountId,
}: {
  accountId: string | null;
}) {
  const client = useQueryClient();
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const [open, setOpen] = useState(false);

  const count = useQuery({
    ...serverNotificationCountOptions(),
    enabled: Boolean(accountId) && !suspended,
  });
  const list = useQuery({
    ...serverNotificationsOptions(SERVER_NOTIFICATIONS_PAGE_SIZE, 0),
    enabled: Boolean(accountId) && open && !suspended,
  });

  const refreshMessages = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: serverKeys.notificationCount() }),
      client.invalidateQueries({ queryKey: serverKeys.notifications() }),
    ]);

  const markOne = useMutation({
    mutationFn: (id: string) => markServerNotificationRead(id),
    onSuccess: async () => {
      await refreshMessages();
    },
    onError: (error) => {
      toast.add({
        title: "Could not mark message as read",
        description: "Try again.",
        type: "error",
        reference: apiErrorReference(error),
      });
    },
  });

  const markAll = useMutation({
    mutationFn: () => markAllServerNotificationsRead(),
    onSuccess: async () => {
      await refreshMessages();
    },
    onError: (error) => {
      toast.add({
        title: "Could not mark messages as read",
        description: "Try again.",
        type: "error",
        reference: apiErrorReference(error),
      });
    },
  });

  const unreadCount = count.data;
  const commandBusy = markOne.isPending || markAll.isPending;
  const hasError = count.isError || list.isError;
  const errorSource = list.isError ? list.error : count.error;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void refreshMessages();
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="relative"
            disabled={!accountId}
            aria-label={
              unreadCount === undefined
                ? "Server messages"
                : `Server messages, ${unreadCount} unread`
            }
            title="Server messages"
          />
        }
      >
        <Bell
          className={
            unreadCount && unreadCount > 0 ? "size-4 translate-y-0.5" : "size-4"
          }
          aria-hidden="true"
        />
        {unreadCount !== undefined && unreadCount > 0 ? (
          <span
            aria-hidden="true"
            className="bg-primary text-primary-foreground absolute top-0 right-0 min-w-4 rounded-full px-1 text-xs leading-4 tabular-nums xl:-top-1 xl:-right-1.5"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={16}
        className="w-[min(25rem,calc(100vw-2rem))] gap-3 p-4"
        aria-label="Server messages"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <PopoverTitle>Server messages</PopoverTitle>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={commandBusy || !unreadCount}
            onClick={() => markAll.mutate()}
          >
            {markAll.isPending ? "Marking all as read…" : "Mark all as read"}
          </Button>
        </div>

        {hasError ? (
          <ReadError
            message="Could not load server messages."
            reference={apiErrorReference(errorSource)}
            onRetry={() => {
              void count.refetch();
              void list.refetch();
            }}
          />
        ) : null}

        <div
          className="max-h-[min(32rem,60dvh)] overflow-y-auto"
          aria-busy={list.isFetching}
        >
          {list.isPending && !list.data ? <MessagesSkeleton /> : null}
          {list.data?.items.length === 0 && !list.isPending ? (
            <p className="text-muted-foreground py-4 text-sm">
              No server messages.
            </p>
          ) : null}
          {list.data && list.data.items.length > 0 ? (
            <ul className="divide-border divide-y" aria-label="Server messages">
              {list.data.items.map((item) => (
                <ServerMessageRow
                  key={item.id}
                  item={item}
                  region={region}
                  pending={commandBusy}
                  markingThis={
                    markOne.isPending && markOne.variables === item.id
                  }
                  onMarkRead={() => markOne.mutate(item.id)}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            </ul>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ServerMessageRow({
  item,
  region,
  pending,
  markingThis,
  onMarkRead,
  onNavigate,
}: {
  item: ServerNotification;
  region: ReturnType<typeof useWorkspaceRegion>;
  pending: boolean;
  markingThis: boolean;
  onMarkRead: () => void;
  onNavigate: () => void;
}) {
  const { title, href, actionLabel } = serverNotificationPresentation(
    item.kind,
  );
  const unread = item.status === "unread";
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <span
            aria-hidden="true"
            className={`mt-2 size-2 shrink-0 rounded-full ${unread ? "bg-primary" : "bg-transparent"}`}
          />
          <p
            className={`min-w-0 break-words ${unread ? "font-semibold" : "font-medium"}`}
          >
            {title}
          </p>
        </div>
        <span
          className={`shrink-0 text-xs ${unread ? "text-foreground font-medium" : "text-muted-foreground"}`}
        >
          {unread ? "Unread" : "Read"}
        </span>
      </div>
      <p className="text-muted-foreground pl-4 text-xs tabular-nums">
        <time dateTime={item.created_at}>
          {formatWorkspaceDateTime(item.created_at, region, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </time>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-4">
        <GuardedWorkspaceLink
          href={href as Route}
          onAcceptedNavigate={onNavigate}
          className="text-primary focus-visible:outline-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 xl:min-h-8"
        >
          {actionLabel}
        </GuardedWorkspaceLink>
        {unread ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onMarkRead}
          >
            {markingThis ? "Marking…" : "Mark as read"}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

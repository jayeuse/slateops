"use client";
import { CornerDownRight, Hash, MessageSquare, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { RowEditMenu } from "./floating";
import type { CommsDialogsState } from "./comms-dialogs";
import type { NavigationState } from "../state/use-comms-navigation";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsListActions } from "../state/use-comms-list-actions";
import {
  countLabel,
  muteDurations,
  muteActive,
  rowLabel,
  type SidebarActions,
  type SidebarRow,
} from "../state/use-comms-sidebar";
import type { Thread } from "../domain/view-model";

export function ConversationCounts({ row }: { row: SidebarRow }) {
  if (row.mention_count)
    return (
      <Badge
        variant="secondary"
        aria-label={`${countLabel(row.mention_count)} ${row.mention_count === 1 ? "mention" : "mentions"}`}
        className="bg-accent ml-auto group-data-[menu-open=true]:invisible pointer-fine:group-focus-within:invisible pointer-fine:group-hover:invisible"
      >
        {countLabel(row.mention_count)}
      </Badge>
    );
  if (row.muted || !row.unread_count) return null;
  return (
    <Badge
      variant="secondary"
      aria-label={`${countLabel(row.unread_count)} unread`}
      className="bg-accent ml-auto group-data-[menu-open=true]:invisible pointer-fine:group-focus-within:invisible pointer-fine:group-hover:invisible"
    >
      {countLabel(row.unread_count)}
    </Badge>
  );
}
export function ConversationRow({
  row,
  navigation,
  dialogs,
  actions,
  select,
  openThread,
}: {
  row: SidebarRow;
  navigation: NavigationState;
  dialogs: CommsDialogsState;
  actions: SidebarActions;
  select: (id: string) => void;
  openThread: (thread: Thread, conversation: string) => void;
}) {
  const { channels, categories, threads, messages, checks } =
    useCommsWorkspaceView();
  const { duplicateChannel, setChannelArchived, copyConversation } =
    useCommsListActions();
  const id = row.conversation.id;
  const channel = channels.find((item) => item.id === id);
  // The open conversation's check decides; others go by the bootstrap level.
  const manage =
    checks[id]?.capabilities.manageChannel.allowed ??
    row.conversation.level === "manage";
  const selected = navigation.selected === id && !navigation.view;
  const label = channel ? "channel" : "conversation";
  const branches = threads.filter(
    (thread) => thread.conversation === id && !thread.archived,
  );
  // The bootstrap carries each channel's effective thread-branches setting.
  const branchMode =
    row.conversation.kind === "channel"
      ? row.conversation.thread_branches
      : "none";
  const Icon =
    row.conversation.kind === "channel"
      ? Hash
      : row.conversation.kind === "group"
        ? Users
        : MessageSquare;
  return (
    <div>
      <RowEditMenu
        notification={{
          value: muteActive(row.preferences.mute)
            ? "mute"
            : row.preferences.notify,
          disabled: actions.isPending(`sidebar:${id}`),
          onChange: (notify) =>
            void actions.change(id, { notify, mute: { kind: "off" } }),
        }}
        label="Channel settings"
        actionsLabel={`${channel ? "Channel" : "Conversation"} actions: ${row.name}`}
        onEdit={
          channel && manage
            ? (opener) =>
                dialogs.setEditor({ kind: "channel", value: channel, opener })
            : undefined
        }
        actions={[
          {
            label: row.preferences.starred
              ? "Remove from favorites"
              : "Add to favorites",
            onSelect: () =>
              void actions.change(id, { starred: !row.preferences.starred }),
          },
          ...(row.preferences.mute.kind !== "off" ||
          row.preferences.notify === "mute"
            ? [
                {
                  label: `Unmute ${label}`,
                  onSelect: () =>
                    void actions.change(id, {
                      mute: { kind: "off" },
                      notify: "all",
                    }),
                },
              ]
            : []),
          {
            label: row.unread ? "Mark read" : "Mark unread",
            onSelect: () => void actions.mark(row),
          },
          {
            label: channel ? "Copy channel link" : "Copy conversation link",
            onSelect: () => copyConversation(id),
          },
          ...(channel && manage
            ? [
                {
                  label: "Move to another category…",
                  disabled: categories.length < 2,
                  opensDialog: true,
                  onSelect: (opener: HTMLElement) =>
                    dialogs.setEditor({
                      kind: "channel" as const,
                      value: channel,
                      opener,
                    }),
                },
                {
                  label: "Duplicate channel",
                  onSelect: () => void duplicateChannel(channel),
                },
              ]
            : []),
        ]}
        mute={{
          label: `Mute ${label}`,
          items: muteDurations.map((duration) => ({
            label: `${duration.charAt(0).toUpperCase()}${duration.slice(1)}`,
            onSelect: () => void actions.mute(id, duration, "conversation"),
          })),
        }}
        archive={
          channel && manage
            ? {
                label: channel.archived ? "Restore channel" : "Archive channel",
                opensDialog: !channel.archived,
                onSelect: (opener: HTMLElement) => {
                  if (channel.archived) void setChannelArchived(channel, false);
                  else
                    dialogs.setConfirm({
                      title: "Archive channel?",
                      description: `No one can post in #${channel.name} while it is archived. Its messages stay readable, and you can restore it at any time.`,
                      confirmLabel: "Archive channel",
                      opener,
                      onConfirm: () => void setChannelArchived(channel, true),
                    });
                },
              }
            : undefined
        }
      >
        <Button
          type="button"
          variant={selected ? "secondary" : "ghost"}
          aria-label={rowLabel(row)}
          aria-current={selected && !navigation.threadId ? "page" : undefined}
          disabled={actions.isPending(`sidebar:${id}`)}
          onClick={() => select(id)}
          className={cn(
            "w-full justify-start gap-2 py-0 pr-12 pl-3 text-left xl:pr-10",
            row.unread ? "font-semibold" : "text-muted-foreground font-medium",
          )}
        >
          <Icon className="text-muted-foreground size-4 shrink-0" />
          <span className="truncate">{row.name}</span>
          {row.muted && (
            <span className="text-muted-foreground text-xs group-data-[menu-open=true]:invisible pointer-fine:group-focus-within:invisible pointer-fine:group-hover:invisible">
              Muted
            </span>
          )}
          <ConversationCounts row={row} />
          {channel?.archived && (
            <span className="text-muted-foreground ml-auto text-xs group-data-[menu-open=true]:invisible pointer-fine:group-focus-within:invisible pointer-fine:group-hover:invisible">
              Archived
            </span>
          )}
        </Button>
      </RowEditMenu>
      {branchMode !== "none" && (
        <div
          role="group"
          aria-label={`Threads in ${row.name}`}
          className="mb-1 ml-4 flex min-w-0 flex-col"
        >
          {branches
            .filter((thread) => branchMode !== "followed" || thread.subscribed)
            .map((thread) => {
              const title =
                thread.name ||
                messages.find((message) => message.id === thread.messageId)
                  ?.text ||
                "Discussion";
              return (
                <Tooltip key={thread.id}>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant={
                          navigation.threadId === thread.id
                            ? "secondary"
                            : "ghost"
                        }
                        size="sm"
                        aria-label={`Thread: ${title}`}
                        aria-current={
                          navigation.threadId === thread.id ? "page" : undefined
                        }
                        onClick={() => openThread(thread, id)}
                        className="h-auto min-h-11 min-w-0 justify-start pr-2 pl-0 text-left sm:min-h-9"
                      />
                    }
                  >
                    <CornerDownRight
                      aria-hidden="true"
                      className="text-muted-foreground size-4 shrink-0"
                    />
                    <span className="truncate">{title}</span>
                    {thread.resolved && (
                      <Badge
                        variant="secondary"
                        className="bg-accent ml-auto shrink-0"
                      >
                        Resolved
                      </Badge>
                    )}
                  </TooltipTrigger>
                  <TooltipContent>{title}</TooltipContent>
                </Tooltip>
              );
            })}
        </div>
      )}
    </div>
  );
}

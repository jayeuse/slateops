"use client";
import { useState } from "react";
import {
  ArrowLeft,
  Hash,
  MessageSquare,
  Reply,
  User,
  Users,
} from "lucide-react";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useCommsRead } from "../state/runtime";
import { complete } from "../state/workspace-view";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsSidebar, rowLabel } from "../state/use-comms-sidebar";
import type { NavigationState } from "../state/use-comms-navigation";
import type { Channel, Thread } from "../domain/view-model";
import { ConversationCounts } from "./conversation-row";
import { ScopeLabel } from "./channel-scope";
import { CommsThreadList } from "./thread-list";
import { CommsThreadRowsSkeleton } from "./comms-skeletons";

// The Comms frame floors buttons at 24px; rows keep their own min-height.
const listRowClass =
  "hover:bg-tint-hover focus-visible:outline-ring flex min-h-11! w-full items-center gap-3 border-b px-2 text-left text-sm outline-offset-[-2px] focus-visible:outline-2 xl:min-h-10!";

function ActivityView({ navigation }: { navigation: NavigationState }) {
  const { rows } = useCommsSidebar();
  const activity = useCommsRead("activity", (client, signal) =>
    complete((offset) =>
      client.listActivity(
        { limit: 100, offset, sort_order: "desc" },
        { signal },
      ),
    ),
  );
  if (activity.error)
    return (
      <ReadError
        message={activity.error}
        reference={activity.reference}
        onRetry={activity.reload}
      />
    );
  if (!activity.data)
    return (
      <LoadingRegion
        loading
        label="Loading activity…"
        skeleton={<CommsThreadRowsSkeleton rows={5} seed={11} />}
      >
        <span />
      </LoadingRegion>
    );
  const visible = activity.data.filter((notice) =>
    rows.some((row) => row.conversation.id === notice.conversation_id),
  );
  return (
    <div className="flex flex-col">
      {visible.map((notice) => {
        const label =
          notice.kind === "comms-mention"
            ? "Mention"
            : notice.kind === "comms-direct"
              ? "Direct message"
              : notice.kind === "comms-thread-reply"
                ? "Thread reply"
                : "Keyword match";
        const Icon =
          notice.kind === "comms-mention"
            ? User
            : notice.kind === "comms-direct"
              ? MessageSquare
              : Reply;
        const name = rows.find(
          (row) => row.conversation.id === notice.conversation_id,
        )?.name;
        return (
          <button
            key={notice.id}
            type="button"
            className={listRowClass}
            onClick={() =>
              navigation.navigate(notice.conversation_id, {
                message: notice.message_id,
              })
            }
          >
            <Icon
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0"
            />
            <span className="font-medium">{label}</span>{" "}
            <span className="text-muted-foreground min-w-0 flex-1 truncate">
              in {name}
            </span>
          </button>
        );
      })}
      {!visible.length && (
        <p className="text-muted-foreground py-4 text-sm">No activity yet.</p>
      )}
    </div>
  );
}
function BrowseView({ select }: { select: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const { rows, change } = useCommsSidebar();
  const resource = useCommsRead("browse-channels", (client, signal) =>
    complete((offset) =>
      client.listConversations(
        { limit: 100, offset, sort_by: "name" },
        { signal },
      ),
    ),
  );
  const channels = resource.data?.filter(
    (room) =>
      room.kind === "channel" &&
      room.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <Input
        aria-label="Find a channel"
        placeholder="Find a channel…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        className="mb-4"
      />
      {resource.error ? (
        <ReadError
          message={resource.error}
          reference={resource.reference}
          onRetry={resource.reload}
        />
      ) : !channels ? (
        <LoadingRegion
          loading
          label="Loading channels…"
          skeleton={<CommsThreadRowsSkeleton rows={6} seed={21} />}
        >
          <span />
        </LoadingRegion>
      ) : (
        <div className="flex flex-col">
          {channels.map((room) => {
            if (room.kind !== "channel") return null;
            const channel: Channel = {
              id: room.id,
              name: room.name,
              description: room.topic,
              categoryId: room.category_id ?? "",
              archived: room.archived_at !== null,
              scope: room.scope,
              departmentId:
                room.scope === "department" ? room.department_id : "",
            };
            const hidden = rows.find((row) => row.conversation.id === room.id)
              ?.preferences.hidden;
            return (
              <div
                key={room.id}
                className="flex min-h-11 items-center gap-3 border-b px-2 xl:min-h-10"
              >
                <Hash
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
                <button
                  type="button"
                  aria-label={room.name}
                  aria-describedby={`browse-scope-${room.id} browse-topic-${room.id}`}
                  className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11! min-w-0 flex-1 items-center gap-3 rounded-[var(--radius)] text-left text-sm outline-offset-[-2px] focus-visible:outline-2 xl:min-h-10!"
                  onClick={() => select(room.id)}
                >
                  <span className="min-w-0 truncate font-medium">
                    {room.name}
                  </span>
                  <span
                    id={`browse-scope-${room.id}`}
                    className="text-muted-foreground flex min-w-0 items-center text-xs"
                  >
                    <ScopeLabel channel={channel} />
                  </span>
                  {room.topic && (
                    <span
                      id={`browse-topic-${room.id}`}
                      className="text-muted-foreground min-w-0 flex-1 truncate"
                    >
                      {room.topic}
                    </span>
                  )}
                </button>
                {hidden && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void change(room.id, { hidden: false })}
                  >
                    Show in sidebar
                  </Button>
                )}
              </div>
            );
          })}
          {!channels.length && (
            <p className="text-muted-foreground py-4 text-sm">
              No channels match.
            </p>
          )}
        </div>
      )}
    </>
  );
}
export function CommsDestinations({
  navigation,
  select,
  openThread,
}: {
  navigation: NavigationState;
  select: (id: string) => void;
  openThread: (thread: Thread, id: string) => void;
}) {
  const { rows } = useCommsSidebar();
  const { threads, messages, threadsLoading } = useCommsWorkspaceView();
  const [filter, setFilter] = useState<"active" | "inactive">("active");
  const title =
    navigation.view === "inbox"
      ? "Inbox"
      : navigation.view === "activity"
        ? "Activity"
        : navigation.view === "threads"
          ? "Threads"
          : "Browse channels";
  const unread = rows.filter((row) => row.unread);
  return (
    <section
      aria-label={title}
      className="bg-card shadow-card flex h-full min-h-0 flex-col"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2 sm:px-3">
        <Button
          data-comms-back=""
          variant="ghost"
          size="icon"
          aria-label="Back to conversation"
          onClick={() => navigation.navigate(navigation.selected)}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </Button>
        <h2 className="min-w-0 truncate font-semibold">{title}</h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {navigation.view === "activity" ? (
          <ActivityView navigation={navigation} />
        ) : navigation.view === "browse" ? (
          <BrowseView select={select} />
        ) : navigation.view === "threads" ? (
          <CommsThreadList
            items={threads.map((thread) => ({
              id: thread.id,
              title:
                thread.name ||
                messages.find((message) => message.id === thread.messageId)
                  ?.text ||
                "Discussion",
              inactive: thread.resolved,
              metadata: rows.find(
                (row) => row.conversation.id === thread.conversation,
              )?.name,
            }))}
            filter={filter}
            onFilterChange={setFilter}
            onSelect={(item) => {
              const thread = threads.find((thread) => thread.id === item.id);
              if (thread?.conversation) openThread(thread, thread.conversation);
            }}
            emptyDescription={`No ${filter} threads in your conversations.`}
            loading={threadsLoading}
            filterClassName="mb-4 w-fit"
          />
        ) : (
          <div className="flex flex-col">
            {unread.map((row) => {
              const Icon =
                row.conversation.kind === "channel"
                  ? Hash
                  : row.conversation.kind === "group"
                    ? Users
                    : MessageSquare;
              return (
                <button
                  key={row.conversation.id}
                  type="button"
                  aria-label={rowLabel(row)}
                  className={listRowClass}
                  onClick={() => select(row.conversation.id)}
                >
                  <Icon
                    aria-hidden="true"
                    className="text-muted-foreground size-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {row.name}
                  </span>
                  <ConversationCounts row={row} />
                </button>
              );
            })}
            {!unread.length && (
              <p className="text-muted-foreground py-4 text-sm">
                You’re caught up. No unread conversations.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

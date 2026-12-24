"use client";

import { Pin } from "lucide-react";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { CommsThreadList } from "./thread-list";
import {
  messageAuthorId,
  messageSummary,
  type Message,
  type Thread,
} from "../domain/view-model";

export function PinnedMessagesBody({
  pinned,
  people,
  jumpToMessage,
  close,
}: {
  pinned: Message[];
  people: { id: string; name: string }[];
  jumpToMessage: (id: string) => void;
  close: (returnFocus?: boolean) => void;
}) {
  return (
    <div className="flex flex-col">
      {pinned.map((message) => {
        const author =
          people.find((person) => person.id === messageAuthorId(message))
            ?.name ?? message.author;
        return (
          <button
            type="button"
            key={message.id}
            className="hover:bg-tint-hover focus-visible:outline-ring flex min-h-11! w-full items-center gap-3 border-b px-2 text-left text-sm outline-offset-[-2px] focus-visible:outline-2 xl:min-h-10!"
            onClick={() => {
              close(false);
              jumpToMessage(message.id);
            }}
          >
            <Pin
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">
              {messageSummary(message)}
            </span>
            <span className="text-muted-foreground max-w-[45%] shrink-0 truncate text-xs">
              {author}
            </span>
          </button>
        );
      })}
      {!pinned.length && (
        <Empty>
          <EmptyDescription>No pinned messages yet.</EmptyDescription>
        </Empty>
      )}
    </div>
  );
}

export function ThreadsPopoverBody({
  threads,
  allMessages,
  filter,
  onFilterChange,
  onSelect,
  close,
}: {
  threads: Thread[];
  allMessages: Message[];
  filter: "active" | "inactive";
  onFilterChange: (filter: "active" | "inactive") => void;
  onSelect: (threadId: string) => void;
  close: (returnFocus?: boolean) => void;
}) {
  return (
    <CommsThreadList
      items={threads.map((thread) => {
        const root = allMessages.find(
          (message) => message.id === thread.messageId,
        );
        const count = thread.replyCount ?? thread.replies.length;
        return {
          id: thread.id,
          title: (root && messageSummary(root)) || thread.name,
          inactive: thread.resolved,
          metadata: `${count} ${count === 1 ? "reply" : "replies"} · ${thread.resolved ? "Resolved" : "Active"}`,
        };
      })}
      filter={filter}
      onFilterChange={onFilterChange}
      onSelect={(item) => {
        close(false);
        onSelect(item.id);
      }}
      emptyDescription={`No ${filter} threads in this conversation.`}
      filterClassName="mb-3 w-fit"
    />
  );
}

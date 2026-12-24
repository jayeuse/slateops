"use client";
import { useEffect, useState, type RefObject } from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft,
  Hash,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Search,
  Settings2,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { Action } from "../../shared/components/ui";
import { CommsMenuSections } from "./comms-menu";
import { FloatingList } from "./floating";
import { CommsThreadList } from "./thread-list";
import { ScopeLabel } from "./channel-scope";
import {
  messageAuthorId,
  threadMessages,
  type Channel,
  type Message,
} from "../domain/view-model";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsClient } from "../state/client-context";
import type { NavigationState } from "../state/use-comms-navigation";
import type { CommsConversation } from "../state/use-comms-conversation";
import type { CommsDialogsState } from "./comms-dialogs";

const CommsSearch = dynamic(() => import("./comms-search"), { ssr: false });

const headerButton =
  "gap-2 px-2 font-medium max-[1099px]:w-11 max-[1099px]:px-0";

function SearchEntry({
  navigation,
  open,
  onOpenChange,
  returnFocus,
  buttonRef,
}: {
  navigation: NavigationState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => HTMLElement | false;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { client, scope, error } = useCommsClient();
  const [state, setState] = useState<{
    owner: typeof client;
    query: string;
  } | null>(null);
  const [openedFor, setOpenedFor] = useState<typeof client | null>(null);
  const owned = state?.owner === client ? state : null;
  const query = owned?.query ?? "";
  const available = !!client && !!scope && !scope.signal.aborted && !error;
  useEffect(() => {
    if (open && available && client) setOpenedFor(client);
  }, [open, available, client]);
  const mounted = available && (open || openedFor === client);
  const setQuery = (value: string) => {
    if (client) setState({ owner: client, query: value });
  };
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Search messages"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={!available}
        onClick={() => onOpenChange(true)}
      >
        <Search aria-hidden="true" className="size-4" />
      </Button>
      {mounted && (
        <CommsSearch
          open={open}
          onOpenChange={onOpenChange}
          query={query}
          onQueryChange={setQuery}
          returnFocus={returnFocus}
          navigation={navigation}
        />
      )}
    </>
  );
}

function AccessChip({
  channel,
  onOpen,
}: {
  channel: Channel;
  onOpen?: (opener: HTMLElement) => void;
}) {
  const body = (
    <span className="truncate">
      <ScopeLabel channel={channel} />
    </span>
  );
  const chip =
    "text-muted-foreground hidden max-w-64 min-w-0 shrink-0 items-center gap-1 sm:inline-flex";
  return onOpen ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={(event) => onOpen(event.currentTarget)}
      className={cn(chip, "px-2 text-xs font-normal")}
    >
      {body}
      <span className="sr-only">. Open channel settings.</span>
    </Button>
  ) : (
    <span className={cn(chip, "h-8 text-xs")}>{body}</span>
  );
}

function PinnedList({
  pinned,
  people,
  jumpToMessage,
  close,
}: {
  pinned: Message[];
  people: { id: string; name: string }[];
  jumpToMessage: (id: string) => void;
  close: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      {pinned.map((message) => (
        <Button
          type="button"
          variant="outline"
          key={message.id}
          className="h-auto flex-col items-stretch gap-0 px-2 py-1 text-left whitespace-normal"
          onClick={() => {
            close();
            jumpToMessage(message.id);
          }}
        >
          <span className="mb-1 block text-xs font-medium">
            {people.find((person) => person.id === messageAuthorId(message))
              ?.name ?? message.author}
          </span>
          <span className="text-muted-foreground line-clamp-3 text-sm">
            {message.text}
          </span>
        </Button>
      ))}
      {!pinned.length && (
        <Empty>
          <EmptyDescription>No pinned messages yet.</EmptyDescription>
        </Empty>
      )}
    </div>
  );
}

export function ConversationHeader({
  conversation,
  navigation,
  dialogs,
  wide,
  jumpToMessage,
  searchOpen,
  onSearchOpenChange,
  searchReturnFocus,
  searchButtonRef,
  conversationMenuRef,
}: {
  conversation: CommsConversation;
  navigation: NavigationState;
  dialogs: CommsDialogsState;
  wide: boolean;
  jumpToMessage: (id: string) => void;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  searchReturnFocus: () => HTMLElement | false;
  searchButtonRef: RefObject<HTMLButtonElement | null>;
  conversationMenuRef: RefObject<HTMLButtonElement | null>;
}) {
  const { people, messages, threads, members } = useCommsWorkspaceView();
  const { channel, direct, menuAccess, canView } = conversation;
  const { selected, threadId } = navigation;
  // An unavailable id gets a neutral header: it never hints that a private
  // conversation exists (D44).
  const title =
    channel?.name ??
    direct?.user ??
    (selected ? "Not available" : "Choose a conversation");
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState<"active" | "inactive">(
    "active",
  );
  const channelThreads = canView
    ? threads.filter(
        (thread) =>
          (thread.conversation ??
            messages.find((message) => message.id === thread.messageId)
              ?.conversation) === selected,
      )
    : [];
  const allMessages = [...messages, ...threads.flatMap(threadMessages)];
  const pinned = canView
    ? [
        ...messages.filter((message) => message.conversation === selected),
        ...channelThreads.flatMap(threadMessages),
      ].filter((message) => message.pinned)
    : [];
  const memberCount = members[selected]?.length;
  const openChannel = (opener: HTMLElement) => {
    if (channel) dialogs.setEditor({ kind: "channel", value: channel, opener });
  };
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b px-2 sm:h-12 sm:px-3">
        <Action
          className="md:hidden"
          size="icon"
          variant="ghost"
          aria-label="Conversations"
          onClick={() => navigation.setMobileConversation(false)}
        >
          <ArrowLeft className="size-4" />
        </Action>
        {channel ? (
          <Hash className="text-muted-foreground hidden size-5 shrink-0 sm:block" />
        ) : (
          <MessageSquare className="text-muted-foreground hidden size-5 shrink-0 sm:block" />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2
            data-slot="section-title"
            className="min-w-0 truncate text-sm font-semibold"
          >
            {title}
          </h2>
          {channel && (
            <AccessChip
              channel={channel}
              onOpen={menuAccess.canManageChannel ? openChannel : undefined}
            />
          )}
        </div>
        <SearchEntry
          navigation={navigation}
          open={searchOpen}
          onOpenChange={onSearchOpenChange}
          returnFocus={searchReturnFocus}
          buttonRef={searchButtonRef}
        />
        <span className="hidden sm:contents">
          <FloatingList
            label="Threads"
            text="Threads"
            icon={<MessageSquare className="size-4" />}
          >
            {(close) => (
              <CommsThreadList
                items={channelThreads.map((thread) => ({
                  id: thread.id,
                  title:
                    allMessages.find(
                      (message) => message.id === thread.messageId,
                    )?.text ?? "",
                  inactive: thread.resolved,
                  metadata: (
                    <>
                      {thread.replyCount ?? thread.replies.length} replies ·{" "}
                      {thread.resolved ? "Resolved" : "Active"}
                    </>
                  ),
                }))}
                filter={threadFilter}
                onFilterChange={setThreadFilter}
                onSelect={(item) => {
                  close();
                  navigation.setThreadId(item.id);
                }}
                emptyDescription={`No ${threadFilter} threads in this conversation.`}
                filterClassName="mb-3"
              />
            )}
          </FloatingList>
          <FloatingList
            label="Pinned messages"
            text="Pinned"
            icon={<Pin className="size-4" />}
          >
            {(close) => (
              <PinnedList
                pinned={pinned}
                people={people}
                jumpToMessage={jumpToMessage}
                close={close}
              />
            )}
          </FloatingList>
          <Button
            type="button"
            variant="ghost"
            aria-label="Members"
            aria-expanded={
              wide
                ? navigation.membersVisible && !threadId
                : navigation.memberOpen
            }
            className={headerButton}
            onClick={() =>
              navigation.setMemberOpen(
                wide
                  ? threadId
                    ? true
                    : !navigation.membersVisible
                  : !navigation.memberOpen,
              )
            }
          >
            <Users aria-hidden="true" />
            <span className="hidden min-[1100px]:inline">Members</span>
            {memberCount !== undefined && memberCount > 0 && (
              <span
                aria-hidden="true"
                className="text-muted-foreground hidden text-xs font-normal min-[1100px]:inline"
              >
                {memberCount}
              </span>
            )}
          </Button>
          {channel && menuAccess.canManageChannel && (
            <Action
              variant="ghost"
              size="icon"
              aria-label="Channel settings"
              className="hidden sm:inline-flex"
              onClick={(event) => openChannel(event.currentTarget)}
            >
              <Settings2 className="size-4" />
            </Action>
          )}
        </span>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            ref={conversationMenuRef}
            aria-label="Conversation menu"
            className="control-height hover:bg-tint-hover focus-visible:outline-ring inline-grid w-(--control-height) shrink-0 place-items-center rounded-[var(--radius)] outline-none focus-visible:outline-2 sm:hidden"
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            aria-label="Conversation menu"
            className="slim-ui w-56 p-1"
          >
            <DropdownMenuItem
              onClick={() => {
                setMenuOpen(false);
                navigation.showView("threads");
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span>Threads</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenuOpen(false);
                setPinnedOpen(true);
              }}
            >
              <Pin aria-hidden="true" />
              <span>Pinned messages</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenuOpen(false);
                navigation.setMemberOpen(true);
              }}
            >
              <Users aria-hidden="true" />
              <span>Members</span>
              {memberCount !== undefined && memberCount > 0 && (
                <span
                  aria-hidden="true"
                  className="text-muted-foreground ml-auto text-xs"
                >
                  {memberCount}
                </span>
              )}
            </DropdownMenuItem>
            {channel && menuAccess.canManageChannel && (
              <DropdownMenuItem
                onClick={() => {
                  const opener = conversationMenuRef.current;
                  setMenuOpen(false);
                  if (opener) openChannel(opener);
                }}
              >
                <Settings2 aria-hidden="true" />
                <span>Channel settings</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <span>OpenComms menu</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuContent
                side="right"
                sideOffset={4}
                className="slim-ui w-60 max-w-[calc(100vw-32px)] p-2 whitespace-nowrap"
              >
                <CommsMenuSections
                  hasChannel={!!channel}
                  {...menuAccess}
                  onSelect={dialogs.openSetting}
                  getOpener={() => conversationMenuRef.current}
                />
              </DropdownMenuContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <Dialog open={pinnedOpen} onOpenChange={setPinnedOpen}>
        <DialogContent
          finalFocus={() => conversationMenuRef.current ?? false}
          className="slim-ui rounded-overlay max-w-md p-4"
        >
          <DialogTitle className="text-sm font-semibold">
            Pinned messages
          </DialogTitle>
          <DialogDescription className="sr-only">
            Messages pinned in this conversation.
          </DialogDescription>
          <PinnedList
            pinned={pinned}
            people={people}
            jumpToMessage={jumpToMessage}
            close={() => setPinnedOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

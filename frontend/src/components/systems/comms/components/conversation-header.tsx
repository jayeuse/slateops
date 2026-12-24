"use client";
import { useEffect, useState, type RefObject } from "react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Action } from "../../shared/components/ui";
import { CommsMenuSections } from "./comms-menu";
import { FloatingList } from "./floating";
import { ScopeLabel } from "./channel-scope";
import {
  threadMessages,
  type Channel,
  type Message,
  type Thread,
} from "../domain/view-model";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsClient } from "../state/client-context";
import type { NavigationState } from "../state/use-comms-navigation";
import type { CommsConversation } from "../state/use-comms-conversation";
import type { CommsDialogsState } from "./comms-dialogs";

const headerButton =
  "gap-2 px-2 font-medium max-[1099px]:w-11 max-[1099px]:px-0";

function SearchEntry({
  open,
  onOpenChange,
  buttonRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { client, scope, error } = useCommsClient();
  const available = !!client && !!scope && !scope.signal.aborted && !error;
  return (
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
    "text-muted-foreground hidden max-w-64 min-w-0 shrink-0 items-center gap-1 md:inline-flex";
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

type HeaderPopoversModule = typeof import("./conversation-header-popovers");
let loadedHeaderPopovers: HeaderPopoversModule | null = null;

function HeaderPopoverLoading({ kind }: { kind: "threads" | "pinned" }) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col">
      <span className="sr-only">
        {kind === "threads" ? "Loading threads…" : "Loading pinned messages…"}
      </span>
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex min-h-11 items-center gap-3 border-b px-2 last:border-b-0 xl:min-h-10"
        >
          <Skeleton className="size-4 shrink-0" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-3 w-16 shrink-0" />
        </div>
      ))}
    </div>
  );
}

function HeaderPopoverBody(
  props:
    | {
        kind: "threads";
        threads: Thread[];
        allMessages: Message[];
        filter: "active" | "inactive";
        onFilterChange: (filter: "active" | "inactive") => void;
        onSelect: (threadId: string) => void;
        close: (returnFocus?: boolean) => void;
      }
    | {
        kind: "pinned";
        pinned: Message[];
        people: { id: string; name: string }[];
        jumpToMessage: (id: string) => void;
        close: (returnFocus?: boolean) => void;
      },
) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "error" }
    | { status: "ready"; mod: HeaderPopoversModule }
  >(() =>
    loadedHeaderPopovers
      ? { status: "ready", mod: loadedHeaderPopovers }
      : { status: "loading" },
  );
  useEffect(() => {
    if (loadedHeaderPopovers) return;
    let cancelled = false;
    import("./conversation-header-popovers")
      .then((mod) => {
        loadedHeaderPopovers = mod;
        if (!cancelled) setState({ status: "ready", mod });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  // The code can arrive for another popover before this one starts its own read.
  const mod = loadedHeaderPopovers ?? (state.status === "ready" && state.mod);
  if (!mod && state.status !== "error")
    return <HeaderPopoverLoading kind={props.kind} />;
  if (!mod)
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="text-destructive">
          {props.kind === "threads"
            ? "Could not load threads. Try again."
            : "Could not load pinned messages. Try again."}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setState({ status: "loading" });
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  const { ThreadsPopoverBody, PinnedMessagesBody } = mod;
  return props.kind === "threads" ? (
    <ThreadsPopoverBody
      threads={props.threads}
      allMessages={props.allMessages}
      filter={props.filter}
      onFilterChange={props.onFilterChange}
      onSelect={props.onSelect}
      close={props.close}
    />
  ) : (
    <PinnedMessagesBody
      pinned={props.pinned}
      people={props.people}
      jumpToMessage={props.jumpToMessage}
      close={props.close}
    />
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
  const description =
    channel?.description ?? (direct ? "Private conversation" : "");
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [dialogReturning, setDialogReturning] = useState(true);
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
  const closePinnedDialog = (returnFocus = true) => {
    setDialogReturning(returnFocus);
    setPinnedOpen(false);
  };
  const closeThreadsDialog = (returnFocus = true) => {
    setDialogReturning(returnFocus);
    setThreadsOpen(false);
  };
  const renderThreads = (close: (returnFocus?: boolean) => void) => (
    <HeaderPopoverBody
      kind="threads"
      threads={channelThreads}
      allMessages={allMessages}
      filter={threadFilter}
      onFilterChange={setThreadFilter}
      onSelect={(id) => navigation.setThreadId(id)}
      close={close}
    />
  );
  const renderPinned = (close: (returnFocus?: boolean) => void) => (
    <HeaderPopoverBody
      kind="pinned"
      pinned={pinned}
      people={people}
      jumpToMessage={jumpToMessage}
      close={close}
    />
  );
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
          {description && (
            <span className="text-muted-foreground hidden min-w-0 flex-1 truncate text-xs lg:block">
              {description}
            </span>
          )}
        </div>
        <SearchEntry
          open={searchOpen}
          onOpenChange={onSearchOpenChange}
          buttonRef={searchButtonRef}
        />
        <span className="hidden md:contents">
          <FloatingList
            label="Threads"
            text="Threads"
            icon={<MessageSquare className="size-4" />}
          >
            {(close) => renderThreads(close)}
          </FloatingList>
          <FloatingList
            label="Pinned messages"
            text="Pinned"
            icon={<Pin className="size-4" />}
          >
            {(close) => renderPinned(close)}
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
              className="hidden md:inline-flex"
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
            className="control-height hover:bg-tint-hover focus-visible:outline-ring inline-grid w-(--control-height) shrink-0 place-items-center rounded-[var(--radius)] outline-none focus-visible:outline-2 md:hidden"
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            aria-label="Conversation menu"
            className="slim-ui w-56 p-1"
          >
            {(channel || description) && (
              <div className="text-muted-foreground flex flex-col gap-1 px-2 pt-1 pb-2 text-xs">
                {channel && (
                  <span className="min-w-0 truncate">
                    <ScopeLabel channel={channel} />
                  </span>
                )}
                {description && (
                  <p className="break-words whitespace-normal">{description}</p>
                )}
              </div>
            )}
            <DropdownMenuItem
              onClick={() => {
                setDialogReturning(true);
                setMenuOpen(false);
                setThreadsOpen(true);
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span>Threads</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setDialogReturning(true);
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
      <Dialog
        open={pinnedOpen}
        onOpenChange={(next) => {
          if (next) setDialogReturning(true);
          setPinnedOpen(next);
        }}
      >
        <DialogContent
          finalFocus={() =>
            dialogReturning ? (conversationMenuRef.current ?? false) : false
          }
          className="slim-ui rounded-overlay max-w-md p-4"
        >
          <DialogTitle className="mb-3 text-sm font-semibold">
            Pinned messages
          </DialogTitle>
          <DialogDescription className="sr-only">
            Messages pinned in this conversation.
          </DialogDescription>
          {renderPinned(closePinnedDialog)}
        </DialogContent>
      </Dialog>
      <Dialog
        open={threadsOpen}
        onOpenChange={(next) => {
          if (next) setDialogReturning(true);
          setThreadsOpen(next);
        }}
      >
        <DialogContent
          finalFocus={() =>
            dialogReturning ? (conversationMenuRef.current ?? false) : false
          }
          className="slim-ui rounded-overlay max-w-md p-4"
        >
          <DialogTitle className="mb-3 text-sm font-semibold">
            Threads
          </DialogTitle>
          <DialogDescription className="sr-only">
            Threads in this conversation.
          </DialogDescription>
          {renderThreads(closeThreadsDialog)}
        </DialogContent>
      </Dialog>
    </>
  );
}

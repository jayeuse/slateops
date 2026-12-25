import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import {
  Check,
  Link as LinkIcon,
  MessagesSquare,
  MoreHorizontal,
  Settings2,
  X,
} from "lucide-react";
import type { SampleRecord } from "../../shared/data/sample-data";
import {
  messageSummary,
  type Message,
  type Thread,
} from "../domain/view-model";
import { ReadError } from "@/components/ui/read-error";
import { useLoadNearEnd } from "@/components/ui/use-load-near-end";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { z } from "zod";
import { useCommsDraftValue } from "../state/draft-values";
import { Action } from "../../shared/components/ui";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Avatar } from "./floating";
import { MessageTimeline } from "./message-timeline";
import { MessageComposer } from "./message-composer";
import { CommsTimelineSkeleton } from "./comms-skeletons";
import type {
  CommsAsyncResult,
  MessageDraft,
  ThreadChangeOptions,
  TimelineActions,
  TimelinePeople,
} from "./message-shared";
import { reportCommsDone, reportCommsError } from "../state/comms-feedback";
import { useCommsCommands } from "../state/runtime";
import { useCommsHistory } from "../state/use-comms-history";
import {
  createCommsMessageOperations,
  submitCommsDraft,
} from "../state/use-comms-message-operations";

const booleanDraft = z.boolean();
const replyDraft = z.string();

export function ThreadPanel({
  thread,
  message,
  allMessages,
  highlightedId,
  onJump,
  records,
  canPost,
  onClose,
  onChange,
  onThread,
  onDirect,
  threadName,
  archived = false,
  validateDraft,
  onSettings,
  onMessageTool,
  pending: parentPending = false,
  ...identity
}: {
  thread: Thread;
  threadName?: string;
  archived?: boolean;
  validateDraft?: (draft: MessageDraft) => string | null;
  onSettings?: (opener: HTMLElement) => void;
  onMessageTool?: TimelineActions["onMessageTool"];
  pending?: boolean;
  message?: Message;
  allMessages: Message[];
  highlightedId: string;
  onJump: (id: string) => void;
  records: SampleRecord[];
  canPost: boolean;
  onClose: () => void;
  onChange: (
    patch: Partial<Thread>,
    options?: ThreadChangeOptions,
  ) => CommsAsyncResult;
  onThread: (message: Message) => void;
  onDirect: (name: string) => void;
} & TimelinePeople) {
  const { run, isPending } = useCommsCommands();
  const pending = parentPending || isPending();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const alsoSendId = useId();
  const rootAuthor =
    (message?.author === "You"
      ? identity.people.find((person) => person.id === identity.viewerId)?.name
      : message?.author) ?? "";
  const rootPerson = message
    ? identity.people.find((person) => person.id === message.authorId)
    : undefined;
  const canManage = identity.capabilities?.manageThreads.allowed ?? false;
  const canResolve =
    canManage ||
    (identity.membershipRole !== undefined &&
      identity.membershipRole !== "guest" &&
      message?.authorId === identity.viewerId);
  const [alsoSend, setAlsoSend] = useCommsDraftValue(
    `comms-thread-also-send-${thread.id}`,
    booleanDraft,
    false,
  );
  useLayoutEffect(() => {
    const target = highlightedId
      ? sectionRef.current?.querySelector<HTMLElement>(
          `[id="${CSS.escape(highlightedId)}"]`,
        )
      : null;
    (target ?? headingRef.current)?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [thread.id, highlightedId]);
  const [replyingToId, setReplyingToId] = useCommsDraftValue(
    `comms-thread-reply-${thread.id}`,
    replyDraft,
    "",
  );
  const list = useRef<HTMLDivElement>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    setScrollRoot(list.current);
  }, [thread.id]);
  const [userScrolledKey, setUserScrolledKey] = useState<string | null>(null);
  const userScrolled = userScrolledKey === thread.id;
  const [editRequest, setEditRequest] = useState<{
    id: string;
    text: string;
  }>();
  const history = useCommsHistory(
    thread.conversation,
    highlightedId,
    true,
    list,
    thread.messageId,
  );
  const canAutoOlder =
    userScrolled &&
    Boolean(history.page?.pagination.has_older) &&
    !history.loading &&
    !history.error;
  const canAutoNewer =
    userScrolled &&
    Boolean(history.page?.pagination.has_newer) &&
    !history.loading &&
    !history.error;
  const { sentinelRef: olderSentinelRef, loadMoreButtonRef: olderButtonRef } =
    useLoadNearEnd({
      root: scrollRoot,
      enabled: canAutoOlder,
      onLoad: history.older,
    });
  const { sentinelRef: newerSentinelRef, loadMoreButtonRef: newerButtonRef } =
    useLoadNearEnd({
      root: scrollRoot,
      enabled: canAutoNewer,
      onLoad: history.newer,
    });
  const replies = history.messages;
  const loadedRecords = [
    ...new Map(
      [...records, ...history.records].map((record) => [record.id, record]),
    ).values(),
  ];
  const replyingTo =
    [...allMessages, ...replies].find(
      (message) => message.id === replyingToId && !message.deleted,
    ) ?? null;
  function setReplyingTo(action: SetStateAction<Message | null>) {
    const next = typeof action === "function" ? action(replyingTo) : action;
    setReplyingToId(next?.id ?? "");
  }
  // Failures show as a visible OpenComms notice (state/comms-feedback.ts).
  const setNotice = reportCommsError;
  function scrollToLatest() {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }
  function messageOperations() {
    return createCommsMessageOperations({
      run,
      selected: thread.conversation,
      viewerId: identity.viewerId,
      replyingTo,
      setReplyingTo,
      setNotice,
      announce: () => {},
      scrollToLatest,
      allMessages: [...allMessages, ...replies],
    });
  }
  async function send(draft: MessageDraft): Promise<string | null> {
    if (!canPost) return "This thread is read-only.";
    const error = validateDraft?.(draft);
    if (error) return error;
    await run(`reply:${thread.id}`, (client, signal) =>
      submitCommsDraft(
        client,
        thread.conversation,
        draft,
        replyingTo?.id ?? null,
        thread.messageId,
        signal,
      ),
    );
    setReplyingTo(null);
    setAlsoSend(false);
    if (!draft.scheduleAt)
      requestAnimationFrame(() =>
        list.current?.scrollTo({ top: list.current.scrollHeight }),
      );
    return null;
  }
  return (
    <section
      ref={sectionRef}
      role="region"
      aria-label="Thread conversation"
      className="flex h-full min-h-0 flex-col"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b px-2 sm:h-12 sm:px-3">
        <MessagesSquare
          aria-hidden="true"
          className="text-muted-foreground size-4 shrink-0"
        />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3
            ref={headingRef}
            tabIndex={-1}
            data-slot="section-title"
            className="min-w-0 truncate text-sm font-semibold"
          >
            {threadName || "Thread"}
          </h3>
          {thread.resolved && (
            <span className="text-muted-foreground shrink-0 text-xs font-normal">
              Resolved
            </span>
          )}
          {thread.locked && (
            <span className="text-muted-foreground shrink-0 text-xs font-normal">
              Locked
            </span>
          )}
          {archived && (
            <span className="text-muted-foreground shrink-0 text-xs font-normal">
              Archived
            </span>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={menuButtonRef}
            render={
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Thread actions"
              />
            }
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            aria-label="Thread actions"
            className="slim-ui w-48 p-1"
          >
            <DropdownMenuItem
              disabled={pending}
              onClick={() =>
                void Promise.resolve(
                  onChange({ subscribed: !thread.subscribed }),
                ).then((error) => {
                  if (error) setNotice(error);
                })
              }
            >
              <MessagesSquare aria-hidden="true" />
              {thread.subscribed ? "Unfollow thread" : "Follow thread"}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={pending || !canResolve}
              onClick={() => {
                void Promise.resolve(
                  onChange({ resolved: !thread.resolved }),
                ).then((error) => {
                  if (error) setNotice(error);
                });
              }}
            >
              <Check aria-hidden="true" />
              {thread.resolved ? "Reopen thread" : "Resolve thread"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    new URL(
                      `/comms?conversation=${encodeURIComponent(thread.conversation ?? message?.conversation ?? "")}&thread=${encodeURIComponent(thread.id)}`,
                      document.baseURI,
                    ).href,
                  );
                  reportCommsDone("Thread link copied.");
                } catch {
                  setNotice("The thread link could not be copied. Try again.");
                }
              }}
            >
              <LinkIcon aria-hidden="true" />
              Copy thread link
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={pending || !canManage}
              onClick={() => {
                const opener = menuButtonRef.current;
                if (opener) onSettings?.(opener);
              }}
            >
              <Settings2 aria-hidden="true" />
              Thread settings
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Action
          variant="ghost"
          size="icon"
          aria-label="Back to messages"
          onClick={onClose}
          disabled={pending}
        >
          <X className="size-4" />
        </Action>
      </header>
      <MessageScrollerProvider autoScroll={false} defaultScrollPosition="start">
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport
            ref={list}
            aria-label="Thread messages"
            onWheel={(event) => {
              if (event.deltaY !== 0) setUserScrolledKey(thread.id);
            }}
            onTouchMove={() => setUserScrolledKey(thread.id)}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget)
                setUserScrolledKey(thread.id);
            }}
            onKeyDown={(event) => {
              if (
                [
                  "ArrowUp",
                  "ArrowDown",
                  "PageUp",
                  "PageDown",
                  "Home",
                  "End",
                ].includes(event.key)
              )
                setUserScrolledKey(thread.id);
            }}
          >
            <MessageScrollerContent className="gap-0 pb-4">
              {message && (
                <div className="grid shrink-0 grid-cols-[32px_minmax(0,1fr)] items-start gap-x-3 border-b px-3 py-3 text-sm">
                  {identity.preferences?.avatars !== false && (
                    <div className="flex justify-center pt-1">
                      <Avatar
                        id={message.authorId}
                        name={rootAuthor}
                        avatarUrl={rootPerson?.avatarUrl}
                        size={32}
                      />
                    </div>
                  )}
                  <div
                    className={
                      identity.preferences?.avatars === false
                        ? "col-span-full min-w-0"
                        : "min-w-0"
                    }
                  >
                    <p className="truncate text-sm font-semibold">
                      <bdi>{rootAuthor}</bdi>
                    </p>
                    <p
                      dir="auto"
                      className="text-foreground mt-1 line-clamp-3 text-sm leading-6 break-words whitespace-pre-wrap"
                    >
                      {messageSummary(message)}
                    </p>
                  </div>
                </div>
              )}
              {history.error && (
                <ReadError
                  message={history.error}
                  reference={history.reference}
                  onRetry={history.retry}
                />
              )}
              {history.page?.pagination.has_older && (
                <>
                  <div
                    ref={olderSentinelRef}
                    aria-hidden="true"
                    className="h-px w-full shrink-0"
                  />
                  <Action ref={olderButtonRef} onClick={history.older}>
                    Load older replies
                  </Action>
                </>
              )}
              <LoadingRegion
                loading={history.loading && !replies.length && !history.error}
                label="Loading replies…"
                skeleton={
                  <CommsTimelineSkeleton rows={4} seed={41} className="px-2" />
                }
              >
                <MessageTimeline
                  editRequest={editRequest}
                  visibleMessages={replies}
                  allMessages={[...allMessages, ...replies, ...history.quotes]}
                  records={loadedRecords}
                  threads={[]}
                  highlightedId={highlightedId}
                  mutable={canPost && !pending}
                  {...identity}
                  onMessageTool={onMessageTool}
                  onChange={(id, patch) =>
                    messageOperations().changeMessage(id, patch)
                  }
                  onDelete={(id) => messageOperations().deleteMessage(id)}
                  onReply={(item) => {
                    setReplyingTo(item);
                    requestAnimationFrame(() =>
                      document.getElementById(`composer-${thread.id}`)?.focus(),
                    );
                  }}
                  onThread={onThread}
                  onJump={onJump}
                  onDirect={onDirect}
                />
              </LoadingRegion>
              {history.page?.pagination.has_newer && (
                <>
                  <Action ref={newerButtonRef} onClick={history.newer}>
                    Load newer replies
                  </Action>
                  <div
                    ref={newerSentinelRef}
                    aria-hidden="true"
                    className="h-px w-full shrink-0"
                  />
                </>
              )}
              {!history.loading && !history.error && !replies.length && (
                <Empty className="px-5 py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <MessagesSquare />
                    </EmptyMedia>
                    <EmptyTitle>Keep the details here</EmptyTitle>
                    <EmptyDescription>
                      Replies stay together in this thread.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
        </MessageScroller>
      </MessageScrollerProvider>
      <MessageComposer
        alsoSendToChannel={alsoSend}
        rootId={thread.messageId}
        onEditLast={(message) => {
          setEditRequest(message);
          onJump(message.id);
        }}
        key={thread.id}
        id={thread.id}
        conversationId={thread.conversation}
        preferences={identity.preferences}
        settings={identity.settings}
        label="Thread reply"
        sendLabel="Send reply"
        canPost={canPost}
        conversationName="this thread"
        unavailableReason={
          archived
            ? "This thread is archived. Restore it in thread settings to reply."
            : thread.locked
              ? "This thread is locked. Unlock it in thread settings to reply."
              : "Your role cannot post in this thread."
        }
        records={loadedRecords}
        replyingTo={replyingTo}
        people={identity.people}
        onCancelReply={() => setReplyingTo(null)}
        onSend={send}
        pending={pending}
      />
      <div className="shrink-0 px-3 pb-2">
        <label
          htmlFor={alsoSendId}
          className="text-muted-foreground flex min-h-11 w-fit cursor-pointer items-center gap-2 text-xs xl:min-h-7"
        >
          <Checkbox
            id={alsoSendId}
            checked={alsoSend}
            onCheckedChange={setAlsoSend}
            disabled={!canPost || pending}
          />
          <span>Also send to channel</span>
        </label>
      </div>
    </section>
  );
}

import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import Image from "next/image";
import {
  ExternalLink,
  MessagesSquare,
  Paperclip,
  Pin,
  Reply,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { SampleRecord } from "../../shared/data/sample-data";
import {
  messageAuthorId,
  messageSummary,
  presenceLabel,
  type Message,
  type Thread,
} from "../domain/view-model";
import { Avatar, MessageMenu } from "./floating";
import { PersonLink } from "./person-link";
import { PersonCardPopover } from "@/components/person-card";
import { Button } from "@/components/ui/button";
import { Toggle as ReactionToggle } from "@/components/ui/toggle";
import {
  DEFAULT_COMMS_PREFERENCES,
  DEFAULT_COMMS_SETTINGS,
  type CommsSettings,
} from "../domain/configuration";
import { Action } from "../../shared/components/ui";
import {
  formatFileSize,
  TextField,
  type TimelineActions,
  type TimelinePeople,
} from "./message-shared";
import { reportCommsError } from "../state/comms-feedback";
import {
  FILES_BUSY_MESSAGE,
  isFilesBusy,
} from "../../shared/adapters/files-api";
import { recordContext } from "../domain/records";
import { useCommsClient } from "../state/client-context";
import { localAttachmentUrl } from "../../shared/runtime/local-attachments";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { VirtualMessageList } from "./virtual-message-list";
import { apiErrorReference } from "@/lib/api-errors";
import { saveFile } from "@/lib/save-file";

function MessageText({
  text,
  settings,
}: {
  text: string;
  settings: CommsSettings;
}) {
  if (!settings.formatting) return text;
  return text
    .split(/(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s]+)/g)
    .map((part, index) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <strong key={index}>{part.slice(2, -2)}</strong>
      ) : part.startsWith("`") && part.endsWith("`") ? (
        <code key={index} className="bg-muted rounded px-1">
          {part.slice(1, -1)}
        </code>
      ) : /^https?:\/\//.test(part) ? (
        <a
          key={index}
          href={part}
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          {part}
        </a>
      ) : (
        part
      ),
    );
}

const replyLabel = (count: number) =>
  `${count} ${count === 1 ? "reply" : "replies"}`;

/** The table glyph of a module card on the Sandbox canvas. */
function TableGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-muted-foreground size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M2 6.5h12M6.5 6.5v7" />
    </svg>
  );
}

function FileLead({
  file,
  preview,
}: {
  file: { id: string; name: string };
  preview: boolean;
}) {
  const source = preview ? localAttachmentUrl(file.id) : undefined;
  if (source)
    return (
      <Image
        src={source}
        alt={`Preview of ${file.name}`}
        width={24}
        height={24}
        unoptimized
        className="size-6 shrink-0 rounded object-cover"
      />
    );
  return (
    <Paperclip
      aria-hidden="true"
      className="text-muted-foreground size-4 shrink-0"
    />
  );
}

type TimelineProps = {
  visibleMessages: Message[];
  allMessages: Message[];
  onOpenRecord?: (recordId: string) => void;
  records: SampleRecord[];
  threads: Thread[];
  highlightedId?: string;
  mutable: boolean;
  readBoundary?: number;
  firstUnread?: number | null;
  editRequest?: { id: string; text: string };
  hasOlder?: boolean;
  viewportRef?: RefObject<HTMLDivElement | null>;
  restoreAnchor?: (align: (id: string, top: number) => boolean) => void;
  restoreId?: string;
  targetId?: string;
  followLatest?: boolean;
  header?: ReactNode;
  footer?: ReactNode;
} & TimelinePeople &
  TimelineActions;

export function MessageTimeline(props: TimelineProps) {
  const region = useWorkspaceDisplayRegion();
  const timezone = region?.timezone ?? "UTC",
    locale = region?.locale ?? "en-US";
  const timeFormat = region?.timeFormat,
    dateFormat = region?.dateFormat;
  const formats = useMemo(() => {
    const clock: Intl.DateTimeFormatOptions = {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      ...(timeFormat === "24h"
        ? { hour12: false, hourCycle: "h23" }
        : timeFormat === "12h"
          ? { hour12: true }
          : {}),
    } as const;
    const dateLocale =
      dateFormat && dateFormat !== "organization"
        ? { dmy: "en-GB", mdy: "en-US", ymd: "sv-SE" }[dateFormat]
        : locale;
    return {
      key: new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
      day: new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        month: "long",
        day: "numeric",
      }),
      time: new Intl.DateTimeFormat(locale, clock),
      stamp: new Intl.DateTimeFormat(dateLocale, {
        ...clock,
        ...(props.preferences?.timestamps === "full"
          ? ({ year: "numeric", month: "short", day: "numeric" } as const)
          : {}),
      }),
    };
  }, [timezone, locale, timeFormat, dateFormat, props.preferences?.timestamps]);
  const {
    visibleMessages,
    allMessages,
    people,
    roles,
    records,
    threads,
    highlightedId,
    ...rest
  } = props;
  const [editing, setEditing] = useState("");
  const [editText, setEditText] = useState("");
  useEffect(() => {
    if (props.editRequest) {
      setEditing(props.editRequest.id);
      setEditText(props.editRequest.text);
    }
  }, [props.editRequest]);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const actions = useMemo(
    () => ({
      onChange: (...args: Parameters<TimelineActions["onChange"]>) =>
        latest.current.onChange(...args),
      onDelete: (...args: Parameters<TimelineActions["onDelete"]>) =>
        latest.current.onDelete(...args),
      onReply: (message: Message) => latest.current.onReply(message),
      onThread: (message: Message) => latest.current.onThread(message),
      onJump: (id: string) => latest.current.onJump(id),
      onDirect: (id: string) => latest.current.onDirect(id),
      onOpenRecord: (id: string) => latest.current.onOpenRecord?.(id),
      onMessageTool: (
        ...args: Parameters<NonNullable<TimelineActions["onMessageTool"]>>
      ) => latest.current.onMessageTool?.(...args),
    }),
    [],
  );
  const maps = useMemo(
    () => ({
      people: new Map(people.map((person) => [person.id, person])),
      roles: new Map(roles.map((role) => [role.id, role.name])),
      messages: new Map(allMessages.map((message) => [message.id, message])),
      threads: new Map(threads.map((thread) => [thread.messageId, thread])),
      records: new Map(records.map((record) => [record.id, record])),
    }),
    [people, roles, allMessages, threads, records],
  );
  const unreadIndex =
    props.firstUnread != null
      ? visibleMessages.findIndex(
          (message) => message.seq === props.firstUnread,
        )
      : -1;
  const renderRow = (index: number, tabIndex = -1) => {
    const message = visibleMessages[index];
    const person = maps.people.get(messageAuthorId(message));
    const quote = maps.messages.get(message.replyToId ?? "");
    const previous = visibleMessages[index - 1];
    const day =
      !previous ||
      formats.key.format(previous.created) !==
        formats.key.format(message.created)
        ? formats.day.format(message.created)
        : undefined;
    return (
      <TimelineRow
        key={message.id}
        {...rest}
        {...actions}
        message={message}
        tabIndex={tabIndex}
        position={props.viewportRef ? index + 1 : undefined}
        pageSize={props.viewportRef ? visibleMessages.length : undefined}
        previous={previous}
        dayLabel={day}
        timeLabel={formats.time.format(message.created)}
        timestamp={formats.stamp.format(message.created)}
        unread={index === unreadIndex}
        person={person}
        peopleById={maps.people}
        roleName={maps.roles.get(person?.role ?? "") ?? "Unassigned"}
        quote={quote}
        quoteAuthor={
          quote
            ? (maps.people.get(messageAuthorId(quote))?.name ?? quote.author)
            : ""
        }
        thread={maps.threads.get(message.id)}
        record={maps.records.get(message.recordId ?? "")}
        highlightedId={highlightedId === message.id ? highlightedId : undefined}
        editing={editing === message.id}
        editText={editing === message.id ? editText : ""}
        setEditing={setEditing}
        setEditText={setEditText}
      />
    );
  };
  return props.viewportRef ? (
    <VirtualMessageList
      messages={visibleMessages}
      viewportRef={props.viewportRef}
      restoreAnchor={props.restoreAnchor}
      restoreId={props.restoreId}
      targetId={props.targetId}
      followLatest={props.followLatest}
      retainedId={editing}
      header={props.header}
      footer={props.footer}
    >
      {renderRow}
    </VirtualMessageList>
  ) : (
    visibleMessages.map((_, index) => renderRow(index))
  );
}

const TimelineRow = memo(function TimelineRow({
  dayLabel,
  timeLabel,
  timestamp,
  unread,
  message,
  position,
  pageSize,
  tabIndex,
  previous,
  person,
  peopleById,
  roleName,
  quote,
  quoteAuthor,
  thread,
  record,
  editing,
  editText,
  setEditing,
  setEditText,
  onOpenRecord,
  highlightedId,
  viewerId,
  presence = {},
  elevated,
  capabilities,
  membershipRole,
  allowDownload = true,
  preferences = DEFAULT_COMMS_PREFERENCES,
  settings = DEFAULT_COMMS_SETTINGS,
  mutable,
  onChange,
  onDelete,
  onReply,
  onThread,
  onJump,
  onDirect,
  onMessageTool,
}: Omit<
  TimelineProps,
  "visibleMessages" | "allMessages" | "records" | "threads" | "people" | "roles"
> & {
  message: Message;
  position?: number;
  pageSize?: number;
  tabIndex?: number;
  dayLabel?: string;
  timeLabel: string;
  timestamp: string;
  unread: boolean;
  previous?: Message;
  person?: TimelinePeople["people"][number];
  peopleById: ReadonlyMap<string, TimelinePeople["people"][number]>;
  roleName: string;
  quote?: Message;
  quoteAuthor: string;
  thread?: Thread;
  record?: SampleRecord;
  editing: boolean;
  editText: string;
  setEditing: (id: string) => void;
  setEditText: (text: string) => void;
}) {
  const { client, scope } = useCommsClient();
  const domId =
    position !== undefined && message.parentId
      ? `channel-${message.id}`
      : message.id;
  const lifetime = useRef<AbortController | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  // The active download waits for file capacity on the server.
  const [downloadWaiting, setDownloadWaiting] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  // Failures show as a visible OpenComms notice (state/comms-feedback.ts).
  const setNotice = reportCommsError;
  const [now, setNow] = useState(() => Date.now());
  function finishEditing() {
    setEditing("");
    requestAnimationFrame(() => {
      if (!lifetime.current?.signal.aborted)
        [
          ...(document
            .getElementById(domId)
            ?.querySelectorAll<HTMLButtonElement>(
              'button[aria-haspopup="menu"]',
            ) ?? []),
        ]
          .find((button) => button.getClientRects().length)
          ?.focus({ preventScroll: true });
    });
  }
  const authorId = messageAuthorId(message);
  const authorName = person?.name ?? message.author;
  const own = authorId === viewerId;
  const grouped =
    preferences.groupMessages &&
    !dayLabel &&
    previous &&
    messageAuthorId(previous) === authorId &&
    Math.abs(message.created - previous.created) < 5 * 60 * 1000;
  return (
    <div
      key={message.id}
      data-message-id={message.id}
      data-comms-seq={message.seq}
    >
      {dayLabel && (
        <div className="text-muted-foreground my-5 flex items-center gap-3 px-3 text-xs font-medium">
          <span aria-hidden="true" className="bg-border h-px flex-1" />
          {dayLabel}
          <span aria-hidden="true" className="bg-border h-px flex-1" />
        </div>
      )}
      {unread && (
        <div
          role="separator"
          aria-label="New messages"
          className="text-action-text my-3 flex items-center gap-3 text-xs font-semibold"
        >
          <span aria-hidden="true" className="bg-border h-px flex-1" />
          <span>New messages</span>
          <span aria-hidden="true" className="bg-border h-px flex-1" />
        </div>
      )}
      <MessageMenu
        tabIndex={tabIndex}
        sequence={message.seq}
        position={position}
        pageSize={pageSize}
        onOpen={() => setNow(Date.now())}
        id={domId}
        highlighted={highlightedId === message.id}
        className={cn(
          "hover:bg-tint-hover px-3 max-sm:pr-14",
          preferences.density === "compact" ? "py-0" : "py-1",
          !grouped && "mt-3",
        )}
        label={`${authorName}, ${timeLabel}`}
        own={own}
        mutable={mutable && !message.deleted}
        canReact={capabilities?.react.allowed ?? false}
        canReply={capabilities?.reply.allowed ?? false}
        canCreateThread={
          !message.parentId && (capabilities?.createThread.allowed ?? false)
        }
        canReport={membershipRole !== undefined && membershipRole !== "guest"}
        canEdit={own && mutable && !message.deleted}
        editExpired={
          settings.editWindowMinutes > 0 &&
          now - message.created > settings.editWindowMinutes * 60 * 1000
        }
        allowedReactions={settings.allowedReactions}
        onTool={(view, opener) => onMessageTool?.(view, message.id, opener)}
        canElevate={elevated && mutable && !message.deleted}
        canDelete={
          mutable &&
          !message.deleted &&
          (own
            ? settings.deleteWindowMinutes === 0 ||
              now - message.created <= settings.deleteWindowMinutes * 60 * 1000
            : (capabilities?.deleteOthersMessages.allowed ?? false))
        }
        pinned={message.pinned}
        onReaction={(emoji) => {
          if (!mutable || !capabilities?.react.allowed) return;
          const current = message.reactions?.[emoji] ?? [];
          const next = current.includes(viewerId)
            ? current.filter((id) => id !== viewerId)
            : [...current, viewerId];
          void Promise.resolve(
            onChange(message.id, {
              reactions: { ...message.reactions, [emoji]: next },
            }),
          ).then((error) => {
            if (error) setNotice(error);
          });
        }}
        onEdit={() => {
          setEditing(message.id);
          setEditText(message.text);
        }}
        onReply={() => onReply(message)}
        onThread={() => onThread(message)}
        onPin={() => {
          if (elevated)
            void Promise.resolve(
              onChange(message.id, { pinned: !message.pinned }),
            ).then((error) => {
              if (error) setNotice(error);
            });
        }}
        onDelete={() => {
          if (own || capabilities?.deleteOthersMessages.allowed)
            void Promise.resolve(onDelete(message.id)).then((error) => {
              if (error) setNotice(error);
            });
        }}
      >
        <div
          data-slot="message"
          className="grid w-full min-w-0 grid-cols-[32px_minmax(0,1fr)] items-start gap-x-3 gap-y-0 text-sm"
        >
          <div
            className={cn(
              "col-start-1 row-start-1 flex min-w-0 justify-center",
              !grouped && "-mt-3 xl:-mt-1",
            )}
          >
            {!grouped ? (
              preferences.avatars &&
              (person ? (
                <PersonLink
                  avatarOnly
                  avatarSize={32}
                  person={person}
                  roleName={roleName}
                  presence={presenceLabel(presence, person.id)}
                  onMessage={onDirect}
                />
              ) : (
                !scope && (
                  <Avatar id={message.authorId} name={authorName} size={32} />
                )
              ))
            ) : preferences.timestamps !== "none" ? (
              <time
                aria-hidden="true"
                className="text-muted-foreground text-right text-xs leading-5 tabular-nums opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
              >
                {timeLabel.replace(/\s.*$/, "")}
              </time>
            ) : null}
          </div>
          <div className="col-start-2 row-start-1 flex min-w-0 flex-col">
            {!grouped && (
              <div className="text-foreground mb-1 flex max-w-full min-w-0 items-center gap-2 pr-8 text-xs font-medium">
                {person ? (
                  <strong className="min-w-0 truncate text-sm">
                    <bdi>{authorName}</bdi>
                  </strong>
                ) : scope ? (
                  <PersonCardPopover
                    variant="comms"
                    personId={message.authorId}
                    unavailableLabel="Unavailable person"
                    decoration="none"
                    className={cn(
                      "text-foreground text-sm font-semibold",
                      !preferences.avatars && "[&>span:first-child]:hidden",
                    )}
                  />
                ) : (
                  <strong className="min-w-0 truncate text-sm">
                    <bdi>{authorName}</bdi>
                  </strong>
                )}
                {preferences.timestamps !== "none" && (
                  <span className="text-muted-foreground shrink-0 text-xs">
                    {timestamp}
                  </span>
                )}
                {message.pinned && (
                  <Pin aria-label="Pinned" className="size-3 shrink-0" />
                )}
              </div>
            )}
            <div className="flex w-full min-w-0 flex-col gap-0 pr-4 wrap-break-word">
              {message.replyToId && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground mb-1 h-auto min-h-7 w-full justify-start px-0 text-left text-xs"
                  onClick={() => {
                    if (message.replyToId) onJump(message.replyToId);
                  }}
                >
                  <Reply className="size-3 shrink-0" />
                  <span className="truncate">
                    {quote
                      ? `${quoteAuthor}: ${messageSummary(quote)}`
                      : "Original message unavailable"}
                  </span>
                </Button>
              )}
              {editing && own && mutable ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (
                      !mutable ||
                      !own ||
                      (settings.editWindowMinutes > 0 &&
                        Date.now() - message.created >
                          settings.editWindowMinutes * 60 * 1000)
                    ) {
                      setNotice("The configured edit window has ended.");
                      finishEditing();
                      return;
                    }
                    if (!editText.trim()) return;
                    try {
                      const error = await onChange(message.id, {
                        text: editText.trim(),
                      });
                      if (error) {
                        setNotice(error);
                        return;
                      }
                    } catch {
                      setNotice("The message could not be saved. Try again.");
                      return;
                    }
                    finishEditing();
                  }}
                >
                  <TextField
                    label="Edit message"
                    value={editText}
                    onChange={(event) => setEditText(event.target.value)}
                    required
                    autoFocus
                  />
                  <div className="flex gap-2">
                    <Action type="submit" size="sm">
                      Save message
                    </Action>
                    <Action type="button" size="sm" onClick={finishEditing}>
                      Cancel edit
                    </Action>
                  </div>
                </form>
              ) : (
                <p
                  dir="auto"
                  className={cn(
                    "leading-6 break-words whitespace-pre-wrap",
                    preferences.textSize === "small"
                      ? "text-xs"
                      : preferences.textSize === "large"
                        ? "text-base"
                        : "text-sm",
                  )}
                >
                  <MessageText text={message.text} settings={settings} />
                </p>
              )}
              {message.edited && (
                <span className="text-muted-foreground text-xs">edited</span>
              )}
              {settings.linkPreviews &&
                preferences.previews &&
                message.linkPreviews?.map((preview) => (
                  <a
                    key={preview.url}
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer"
                    className="bg-popover hover:bg-tint-hover mt-1 flex min-h-11 max-w-md min-w-0 items-center gap-2 rounded-[var(--radius)] border px-2 text-xs shadow-xs xl:min-h-8"
                  >
                    <strong className="min-w-0 flex-1 truncate font-medium">
                      {preview.title}
                    </strong>
                    <span className="text-muted-foreground max-w-[45%] min-w-0 shrink truncate">
                      {preview.site_name}
                    </span>
                  </a>
                ))}
              {message.files?.map((file) => {
                const showPreview =
                  settings.filePreviews &&
                  preferences.previews &&
                  file.type.startsWith("image/");
                const policyDisabled =
                  !settings.fileDownloads || !allowDownload;
                if (policyDisabled)
                  return (
                    <div
                      key={file.id}
                      className="text-muted-foreground mt-1 flex min-h-11 max-w-full min-w-0 items-start gap-2 text-xs xl:min-h-8 xl:items-center"
                    >
                      <FileLead file={file} preview={showPreview} />
                      <div className="flex min-w-0 flex-1 flex-col xl:flex-row xl:items-center xl:gap-2">
                        <span className="min-w-0 wrap-anywhere">
                          {file.name}
                        </span>
                        <span className="min-w-0 xl:shrink-0">
                          Downloads disabled by channel policy.
                        </span>
                      </div>
                    </div>
                  );
                return (
                  <div
                    key={file.id}
                    className="mt-1 flex min-w-0 flex-wrap items-center gap-2"
                  >
                    <button
                      type="button"
                      aria-label={`Download ${file.name}`}
                      title={`Download ${file.name}`}
                      className="control-height bg-popover hover:bg-tint-hover inline-flex max-w-full min-w-0 items-center gap-2 rounded-[var(--radius)] border px-2 text-left text-sm font-medium shadow-xs transition-colors disabled:pointer-events-none disabled:opacity-50"
                      disabled={!client || downloading === file.id}
                      onClick={async () => {
                        const signal = lifetime.current?.signal;
                        if (!client || !signal || signal.aborted) return;
                        setDownloading(file.id);
                        try {
                          const download = await client.downloadAttachment(
                            message.conversation,
                            file.id,
                            {
                              signal,
                              on_waiting: (waiting) => {
                                if (!signal.aborted)
                                  setDownloadWaiting(waiting);
                              },
                            },
                          );
                          await client.bootstrap({ signal });
                          saveFile(download.bytes, download.filename);
                        } catch (failure) {
                          setNotice(
                            isFilesBusy(failure)
                              ? FILES_BUSY_MESSAGE
                              : "The attachment could not be downloaded. Local file bytes are unavailable after reload.",
                            apiErrorReference(failure),
                          );
                        } finally {
                          setDownloading(null);
                          setDownloadWaiting(false);
                        }
                      }}
                    >
                      <FileLead file={file} preview={showPreview} />
                      <span className="min-w-0 truncate">{file.name}</span>
                      <span className="text-muted-foreground shrink-0 text-xs font-normal">
                        {formatFileSize(file.size)}
                      </span>
                    </button>
                    {downloading === file.id && downloadWaiting && (
                      <span
                        role="status"
                        className="text-muted-foreground text-xs"
                      >
                        Waiting for the server…
                      </span>
                    )}
                  </div>
                );
              })}
              {message.recordId &&
                preferences.previews &&
                (() => {
                  const title = record?.title ?? "Linked record";
                  const { module } = recordContext(record);
                  return (
                    <div className="bg-popover mt-1 flex max-w-md min-w-0 items-center overflow-hidden rounded-[var(--radius)] border shadow-xs">
                      <button
                        type="button"
                        onClick={() => onOpenRecord?.(message.recordId!)}
                        className="control-height hover:bg-tint-hover focus-visible:outline-ring flex min-w-0 flex-1 items-center gap-2 px-2 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
                      >
                        <span className="sr-only">Open record: </span>
                        <TableGlyph />
                        <span className="text-muted-foreground shrink-0 text-xs">
                          {module}
                        </span>
                        {record && (
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">
                            {title}
                          </span>
                        )}
                      </button>
                      <Link
                        href={`/openview?record=${encodeURIComponent(message.recordId)}`}
                        aria-label={`Open in OpenView: ${title}`}
                        className="control-height text-action-text hover:bg-tint-hover inline-flex shrink-0 items-center justify-center gap-1 border-l px-2 text-xs font-semibold hover:underline max-sm:min-w-11"
                      >
                        <span className="hidden sm:inline">
                          Open in OpenView
                        </span>
                        <ExternalLink
                          aria-hidden="true"
                          className="size-4 sm:hidden"
                        />
                      </Link>
                    </div>
                  );
                })()}
              <div className="flex flex-wrap gap-1">
                {Object.entries(message.reactions ?? {})
                  .filter(([, users]) => users.length)
                  .map(([emoji, users]) => (
                    <ReactionToggle
                      type="button"
                      variant="outline"
                      key={emoji}
                      aria-label={`${emoji} ${users.length}: ${users.map((id) => peopleById.get(id)?.name ?? "Unavailable person").join(", ")}`}
                      title={users
                        .map(
                          (id) =>
                            peopleById.get(id)?.name ?? "Unavailable person",
                        )
                        .join(", ")}
                      pressed={users.includes(viewerId)}
                      disabled={
                        !mutable ||
                        !capabilities?.react.allowed ||
                        !settings.allowedReactions.includes(emoji)
                      }
                      onPressedChange={(pressed) =>
                        void Promise.resolve(
                          onChange(message.id, {
                            reactions: {
                              ...message.reactions,
                              [emoji]: pressed
                                ? [...users, viewerId]
                                : users.filter((id) => id !== viewerId),
                            },
                          }),
                        ).then((error) => {
                          if (error) setNotice(error);
                        })
                      }
                      className="mt-2 min-h-8 gap-2 rounded-full text-xs"
                    >
                      <span>{emoji}</span>
                      <span>{users.length}</span>
                    </ReactionToggle>
                  ))}
              </div>
              {thread && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground mt-1 h-auto min-h-8 justify-start px-0 text-xs"
                  onClick={() => onThread(message)}
                >
                  <MessagesSquare className="size-3" />
                  {replyLabel(thread.replyCount ?? thread.replies.length)}
                  {thread.resolved ? " · Resolved" : ""}
                </Button>
              )}
            </div>
          </div>
        </div>
      </MessageMenu>
    </div>
  );
});

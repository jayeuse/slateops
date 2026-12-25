"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { VIRTUALIZE_THRESHOLD } from "@/lib/infinite-list-state";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  Ellipsis,
  FileText,
  Image as ImageIcon,
  Pin,
  Search,
} from "lucide-react";
import { PersonAvatar } from "@/components/person-avatar";
import { PersonCardPopover } from "@/components/person-card";
import { DepartmentMark } from "@/components/systems/shared/components/department-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ReadError } from "@/components/ui/read-error";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { shouldUseNativeContextMenu } from "@/lib/context-menu-guard";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import { departmentTone } from "@/lib/sandbox/department-tone";
import { cn } from "@/lib/utils";
import type { BoardManagementBoard } from "../adapters/board-management-api";
import type { BoardPost, BoardPostPage } from "../adapters/board-posts-api";
import {
  groupPostsByDate,
  highlightMatches,
  POST_STATE_LABELS,
  postDisplayDate,
  postMenuActions,
  readsPostManageState,
  splitWallPosts,
  type PostListState,
  type PostMenuAction,
  type PostViewer,
} from "../domain/post-list";
import { PostsBoardSkeleton } from "./board-loading-skeletons";
import { HydratedBoardAttachments } from "./server-backed-board-attachments";
import { HydratedBoardRecordLinks } from "./hydrated-board-record-links";

const MENU_LABELS: Record<PostMenuAction, string> = {
  edit: "Edit",
  pin: "Pin to top",
  unpin: "Unpin",
  "copy-link": "Copy link",
  history: "Edit history",
  unpublish: "Unpublish",
  archive: "Archive",
  restore: "Restore",
  delete: "Delete draft",
};

const PRIMARY_ACTIONS = new Set<PostMenuAction>([
  "edit",
  "pin",
  "unpin",
  "copy-link",
  "history",
]);

function shortDate(timestamp: string, region: WorkspaceRegion): string {
  return formatWorkspaceDateTime(timestamp, region, {
    month: "short",
    day: "numeric",
  });
}

function fullDate(timestamp: string, region: WorkspaceRegion): string {
  return formatWorkspaceDateTime(timestamp, region, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function zonedDate(timestamp: string, region: WorkspaceRegion): string {
  return formatWorkspaceDateTime(timestamp, region, {
    dateStyle: "full",
    timeStyle: "long",
  });
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const parts = highlightMatches(text, query);
  return (
    <>
      {parts.map((part, index) =>
        part.matched ? (
          <mark key={index} className="bg-warn-tint text-foreground rounded-xs">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** Whether a clamped message is cut, so "Read all" shows only then; null until measured. */
function useClampedOverflow(
  ref: RefObject<HTMLParagraphElement | null>,
  text: string,
  expanded: boolean,
): boolean | null {
  const [overflowing, setOverflowing] = useState<boolean | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || expanded) return;
    const measure = () => {
      setOverflowing(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, ref, text]);
  return overflowing;
}

function ImportantBadge() {
  return (
    <Badge
      variant="warning"
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
    >
      <AlertTriangle aria-hidden="true" className="size-3" />
      Important
    </Badge>
  );
}

function PinnedMark() {
  return (
    <span className="text-foreground inline-flex shrink-0 items-center gap-1 text-xs font-semibold whitespace-nowrap">
      <Pin aria-hidden="true" className="size-3.5" />
      Pinned
    </span>
  );
}

function AttachmentMarks({ post }: { post: BoardPost }) {
  if (!post.hasFile && !post.hasImage) return null;
  return (
    <>
      {post.hasFile ? (
        <span className="text-muted-foreground inline-flex shrink-0 items-center">
          <FileText aria-hidden="true" className="size-4" />
          <span className="sr-only">Has file</span>
        </span>
      ) : null}
      {post.hasImage ? (
        <span className="text-muted-foreground inline-flex shrink-0 items-center">
          <ImageIcon aria-hidden="true" className="size-4" />
          <span className="sr-only">Has picture</span>
        </span>
      ) : null}
    </>
  );
}

function PostExpiry({
  post,
  region,
  now,
}: {
  post: BoardPost;
  region: WorkspaceRegion | undefined;
  now: number;
}) {
  if (!post.expiresAt || !region) return null;
  const expired = Date.parse(post.expiresAt) <= now;
  return (
    <time dateTime={post.expiresAt} className="text-xs whitespace-nowrap">
      {expired ? "Expired " : "Expires "}
      {fullDate(post.expiresAt, region)}
    </time>
  );
}

function PostEditedMark({
  post,
  canHistory,
  onHistory,
}: {
  post: BoardPost;
  canHistory: boolean;
  onHistory: () => void;
}) {
  if (!post.edited) return null;
  if (!canHistory)
    return <span className="text-xs whitespace-nowrap">Edited</span>;
  return (
    <button
      type="button"
      className="focus-visible:outline-ring -my-2 inline-flex min-h-11 items-center rounded-sm text-xs whitespace-nowrap hover:underline focus-visible:outline-2 xl:min-h-6"
      onClick={onHistory}
    >
      Edited
    </button>
  );
}

function PostLinksAndFiles({
  post,
  showBodyExtras = true,
}: {
  post: BoardPost;
  showBodyExtras?: boolean;
}) {
  const published = post.status === "published" && post.postRevision === null;
  return (
    <>
      {post.links.length > 0 ? (
        <section aria-label="Links" className="flex max-w-2xl flex-col gap-1">
          <h3 data-slot="section-title" className="text-sm font-medium">
            Links
          </h3>
          <ul className="flex min-w-0 flex-col">
            {post.links.map((link, index) => (
              <li key={`${link.url}:${link.label}:${index}`}>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  className="text-action-text focus-visible:outline-ring inline-flex min-h-11 max-w-full items-center gap-1 rounded-sm text-sm break-words underline underline-offset-4 focus-visible:outline-2 xl:min-h-8"
                >
                  {link.label}
                  <ArrowUpRight
                    aria-hidden="true"
                    className="size-4 shrink-0"
                  />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {published && showBodyExtras ? (
        <div className="flex max-w-2xl flex-col gap-4">
          <HydratedBoardAttachments
            key={`files:${post.id}:${post.publicationNumber}`}
            access="read"
            hideWhenEmpty
            target={{
              kind: "post",
              boardId: post.boardId,
              contentId: post.id,
              view: "published",
            }}
          />
          <HydratedBoardRecordLinks
            key={`records:${post.id}:${post.publicationNumber}`}
            access="read"
            hideWhenEmpty
            target={{
              kind: "post",
              boardId: post.boardId,
              contentId: post.id,
              view: "published",
            }}
          />
        </div>
      ) : null}
    </>
  );
}

type PostActionsProps = {
  viewer: PostViewer;
  canEditPosts: boolean;
  publishedBeforeFor: (postId: string) => boolean | null;
  /** The editor is opening or saving a post, so no other change may start. */
  editorBusy: boolean;
  busyPostId: string | null;
  onAction: (post: BoardPost, action: PostMenuAction) => void;
  onMenuOpen: (post: BoardPost) => void;
};

type PostWallMenuProps = PostActionsProps & {
  openPostId: string | null;
  onOpenMenu: (post: BoardPost, opener: HTMLElement) => void;
};

const POST_BUSY_REASON = "Wait for the post change to finish.";

function postItemsFor(post: BoardPost, actions: PostActionsProps) {
  return postMenuActions(
    post,
    actions.viewer,
    actions.publishedBeforeFor(post.id),
  ).filter((action) => action !== "edit" || actions.canEditPosts);
}

function PostActionButtons({
  post,
  actions,
}: {
  post: BoardPost;
  actions: PostWallMenuProps;
}) {
  const menu = postItemsFor(post, actions);
  const busy = actions.editorBusy || actions.busyPostId === post.id;
  if (menu.length === 0) return null;
  const open = actions.openPostId === post.id;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label="More post actions"
        aria-haspopup="menu"
        aria-expanded={open}
        data-post-menu-opener={post.id}
        data-menu-open={open ? "" : undefined}
        disabled={busy}
        onClick={(event) => actions.onOpenMenu(post, event.currentTarget)}
      >
        <Ellipsis aria-hidden="true" />
      </Button>
    </div>
  );
}

function LeadNotice({
  post,
  board,
  departmentIndex,
  authorLabel,
  region,
  now,
  expanded,
  onToggle,
  actions,
}: {
  post: BoardPost;
  board: BoardManagementBoard;
  departmentIndex: number | null;
  authorLabel: string;
  region: WorkspaceRegion | undefined;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  actions: PostWallMenuProps;
}) {
  const titleId = useId();
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const overflowing = useClampedOverflow(bodyRef, post.body, expanded);
  const isDepartment = board.scope === "department" && departmentIndex !== null;
  const tone = isDepartment ? departmentTone(departmentIndex) : null;
  const leadBg =
    tone !== null
      ? `color-mix(in oklab, var(--dept-${tone}) 20%, var(--surface))`
      : "color-mix(in oklab, var(--ink) 6%, var(--surface))";
  const when = postDisplayDate(post);
  const menu = postMenuActions(
    post,
    actions.viewer,
    actions.publishedBeforeFor(post.id),
  );
  return (
    <article
      data-post-id={post.id}
      aria-labelledby={titleId}
      style={{ backgroundColor: leadBg }}
      className="max-md:rounded-container flex min-w-0 flex-col p-4 md:p-6 lg:px-8 lg:py-7"
    >
      <h2
        id={titleId}
        className="font-heading max-w-[20ch] text-2xl leading-[30px] font-bold tracking-[-0.025em] text-balance break-words sm:text-[30px] sm:leading-[36px]"
      >
        {post.title}
      </h2>
      <div className="mt-2 mb-5 flex flex-col items-start gap-2 md:mt-3 md:mb-7">
        <p
          ref={bodyRef}
          className={cn(
            "max-w-[44ch] text-base leading-[25px] text-pretty break-words whitespace-pre-wrap sm:text-[18px] sm:leading-[28px]",
            !expanded && "line-clamp-4",
          )}
        >
          {post.body}
        </p>
        {overflowing || expanded ? (
          <button
            type="button"
            aria-expanded={expanded}
            className="text-action-text focus-visible:outline-ring inline-flex min-h-11 items-center rounded-sm text-sm font-medium hover:underline focus-visible:outline-2 xl:min-h-8"
            onClick={onToggle}
          >
            {expanded ? "Show less" : "Read all"}
          </button>
        ) : null}
      </div>
      <div className="mb-5 flex min-w-0 flex-col gap-4 empty:hidden">
        <PostLinksAndFiles post={post} />
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar
          id={post.authorId}
          name={authorLabel}
          avatarUrl={null}
          size={40}
        />
        <div className="min-w-0 flex-1">
          <div className="text-base leading-[22px] font-semibold">
            <PersonCardPopover
              personId={post.authorId}
              label={authorLabel}
              unavailableLabel="Author unavailable"
              decoration="none"
              className="text-foreground font-semibold [&>span:first-child]:hidden"
            />
          </div>
          <p className="text-foreground/85 text-sm leading-5">
            Posted to{" "}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              {isDepartment ? (
                <DepartmentMark
                  departmentIndex={departmentIndex}
                  className="size-2 rounded-full"
                />
              ) : null}
              <span>{board.name}</span>
            </span>{" "}
            on{" "}
            <span className="whitespace-nowrap">
              {region ? (
                <time dateTime={when} title={zonedDate(when, region)}>
                  {shortDate(when, region)}
                </time>
              ) : (
                "Date unavailable"
              )}
            </span>
          </p>
        </div>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-5">
        {post.pinned ? <PinnedMark /> : null}
        {post.important ? <ImportantBadge /> : null}
        <PostEditedMark
          post={post}
          canHistory={menu.includes("history")}
          onHistory={() => actions.onAction(post, "history")}
        />
        <PostExpiry post={post} region={region} now={now} />
        <PostActionButtons post={post} actions={actions} />
      </div>
    </article>
  );
}

function RecentStory({
  post,
  authorLabel,
  region,
  now,
  expanded,
  onToggle,
  actions,
}: {
  post: BoardPost;
  authorLabel: string;
  region: WorkspaceRegion | undefined;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  actions: PostWallMenuProps;
}) {
  const titleId = useId();
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const overflowing = useClampedOverflow(bodyRef, post.body, expanded);
  const when = postDisplayDate(post);
  const hasExtras = post.hasFile || post.hasImage || post.links.length > 0;
  // A short post has nothing to open, so its actions and linked records show at once.
  const open = expanded || (overflowing === false && !hasExtras);
  const menu = postMenuActions(
    post,
    actions.viewer,
    actions.publishedBeforeFor(post.id),
  );
  return (
    <article
      data-post-id={post.id}
      aria-labelledby={titleId}
      className="border-border flex min-w-0 flex-1 flex-col pt-4 pb-2 not-first:border-t"
    >
      <h2
        id={titleId}
        className="font-heading text-[18px] leading-6 font-bold tracking-[-0.025em] text-balance break-words"
      >
        {post.title}
      </h2>
      <div className="mt-1 mb-2 flex flex-col items-start gap-1">
        <p
          ref={bodyRef}
          className={cn(
            "text-foreground/85 max-w-[65ch] text-sm leading-[21px] text-pretty break-words whitespace-pre-wrap",
            !expanded && "line-clamp-3",
          )}
        >
          {post.body}
        </p>
        {overflowing || expanded || hasExtras ? (
          <button
            type="button"
            aria-expanded={expanded}
            className="text-action-text focus-visible:outline-ring inline-flex min-h-11 items-center rounded-sm text-sm font-medium hover:underline focus-visible:outline-2 xl:min-h-8"
            onClick={onToggle}
          >
            {expanded ? "Show less" : "Read all"}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="flex min-w-0 flex-col gap-4 empty:hidden">
          <PostLinksAndFiles post={post} />
        </div>
      ) : null}
      {expanded ? (
        <div className="my-3 flex min-w-0 flex-col gap-4">
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <PostEditedMark
              post={post}
              canHistory={menu.includes("history")}
              onHistory={() => actions.onAction(post, "history")}
            />
            <PostExpiry post={post} region={region} now={now} />
          </div>
        </div>
      ) : null}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <div className="text-muted-foreground flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5">
          <span>
            <PersonCardPopover
              personId={post.authorId}
              label={authorLabel}
              unavailableLabel="Author unavailable"
              decoration="none"
              className="text-foreground font-medium"
            />
            <span aria-hidden="true"> · </span>
            <span className="whitespace-nowrap">
              {region ? (
                <time dateTime={when} title={zonedDate(when, region)}>
                  {shortDate(when, region)}
                </time>
              ) : (
                "Date unavailable"
              )}
            </span>
          </span>
          {post.pinned ? <PinnedMark /> : null}
          {post.important ? <ImportantBadge /> : null}
          {!expanded ? (
            <>
              <PostEditedMark
                post={post}
                canHistory={menu.includes("history")}
                onHistory={() => actions.onAction(post, "history")}
              />
              <PostExpiry post={post} region={region} now={now} />
            </>
          ) : null}
          <AttachmentMarks post={post} />
        </div>
        <PostActionButtons post={post} actions={actions} />
      </div>
    </article>
  );
}

function HeadlineRow({
  post,
  authorLabel,
  region,
  now,
  query,
  expanded,
  onToggle,
  actions,
}: {
  post: BoardPost;
  authorLabel: string;
  region: WorkspaceRegion | undefined;
  now: number;
  query: string;
  expanded: boolean;
  onToggle: () => void;
  actions: PostWallMenuProps;
}) {
  const titleId = useId();
  const panelId = useId();
  const when = postDisplayDate(post);
  const menu = postMenuActions(
    post,
    actions.viewer,
    actions.publishedBeforeFor(post.id),
  );
  return (
    <article
      data-post-id={post.id}
      aria-labelledby={titleId}
      className="border-border border-t first:border-t-0"
    >
      <div className="flex items-start gap-1">
        <h3 className="m-0 min-w-0 flex-1 text-base font-normal">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={onToggle}
            className="focus-visible:outline-ring hover:bg-tint-hover -ml-3 grid min-h-11 w-[calc(100%+0.75rem)] grid-cols-[minmax(0,1fr)_auto] items-start gap-4 rounded-lg px-3 py-3 text-left outline-offset-[-2px] focus-visible:outline-2 max-md:pt-2 max-md:pb-3"
          >
            <span className="block min-w-0 lg:grid lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] lg:gap-6">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-[22px] font-semibold">
                <span id={titleId} className="break-words">
                  <HighlightedText text={post.title} query={query} />
                </span>
                {post.pinned ? <PinnedMark /> : null}
                {post.important ? <ImportantBadge /> : null}
                {!expanded &&
                post.expiresAt &&
                Date.parse(post.expiresAt) <= now ? (
                  <span className="text-muted-foreground text-xs font-medium">
                    Expired
                  </span>
                ) : null}
                {post.status === "draft" ? (
                  <span className="text-muted-foreground text-xs font-medium">
                    Draft
                  </span>
                ) : null}
                {post.status === "archived" ? (
                  <span className="text-muted-foreground text-xs font-medium">
                    Archived
                  </span>
                ) : null}
                {post.status === "scheduled" && post.publishAt && region ? (
                  <span className="text-muted-foreground text-xs font-medium whitespace-nowrap">
                    Publishes{" "}
                    {formatWorkspaceDateTime(post.publishAt, region, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </span>
                ) : null}
              </span>
              {!expanded ? (
                <span className="text-muted-foreground mt-px line-clamp-1 text-sm leading-[22px] lg:mt-0">
                  <HighlightedText text={post.body} query={query} />
                </span>
              ) : null}
            </span>
            <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-sm leading-[22px]">
              <AttachmentMarks post={post} />
              {!expanded ? (
                <span className="max-md:hidden lg:w-28 lg:truncate">
                  <HighlightedText text={authorLabel} query={query} />
                </span>
              ) : null}
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                  expanded && "rotate-180",
                )}
              />
            </span>
          </button>
        </h3>
        <div className="flex shrink-0 items-center pt-1 empty:hidden max-md:pt-0 xl:pt-2">
          <PostActionButtons post={post} actions={actions} />
        </div>
      </div>
      <div
        id={panelId}
        className={cn(
          "grid transition-[grid-template-rows,visibility] duration-200 motion-reduce:transition-none",
          expanded ? "visible grid-rows-[1fr]" : "invisible grid-rows-[0fr]",
        )}
      >
        <div className="overflow-hidden">
          {expanded ? (
            <div className="flex min-w-0 flex-col gap-4 pt-1 pr-4 pb-5">
              <p className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <PersonCardPopover
                  personId={post.authorId}
                  label={authorLabel}
                  unavailableLabel="Author unavailable"
                  decoration="none"
                  className="text-foreground font-medium"
                />
                <span aria-hidden="true">·</span>
                <span>
                  {region ? (
                    <time dateTime={when} title={zonedDate(when, region)}>
                      {post.status === "scheduled" ? "Publishes " : ""}
                      {fullDate(when, region)}
                    </time>
                  ) : (
                    "Date unavailable"
                  )}
                </span>
                {post.edited ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <PostEditedMark
                      post={post}
                      canHistory={menu.includes("history")}
                      onHistory={() => actions.onAction(post, "history")}
                    />
                  </>
                ) : null}
                {post.expiresAt && region ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <PostExpiry post={post} region={region} now={now} />
                  </>
                ) : null}
              </p>
              <p className="max-w-[65ch] text-base leading-[26px] text-pretty break-words whitespace-pre-wrap">
                <HighlightedText text={post.body} query={query} />
              </p>
              <PostLinksAndFiles post={post} />
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

const getPostId = (post: BoardPost) => post.id;

function VirtualizedHeadlines({
  posts,
  region,
  now,
  query,
  label,
  authorLabelFor,
  expandedIds,
  menuPostId,
  focusPostId,
  scrollElement,
  onToggle,
  onRenderedIdsChange,
  actions,
}: {
  posts: readonly BoardPost[];
  region: WorkspaceRegion | undefined;
  now: number;
  query: string;
  label: string;
  authorLabelFor: (authorId: string) => string;
  expandedIds: ReadonlySet<string>;
  menuPostId: string | null;
  focusPostId: string | null;
  scrollElement: HTMLElement | null;
  onToggle: (postId: string) => void;
  onRenderedIdsChange?: (ids: string[]) => void;
  actions: PostWallMenuProps;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLDivElement>(null);
  const retainedIds = [...expandedIds, menuPostId, focusPostId];
  const windowRows = useInfiniteRows({
    items: posts,
    getId: getPostId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "[data-index]",
    initialEstimate: 64,
    retainedIds,
    onRenderedIdsChange,
  });
  return (
    <section aria-label={label}>
      <div
        ref={listRef}
        className={cn("min-w-0", windowRows.virtualized && "relative")}
        style={
          windowRows.virtualized ? { height: windowRows.totalSize } : undefined
        }
        {...windowRows.focusProps}
      >
        {windowRows.virtualItems.map((item) => {
          const post = posts[item.index]!;
          return (
            <div
              key={item.key}
              ref={windowRows.measureElement}
              data-index={item.index}
              style={
                windowRows.virtualized
                  ? {
                      transform: `translateY(${item.start - windowRows.margin}px)`,
                    }
                  : undefined
              }
              className={cn(
                "w-full min-w-0",
                windowRows.virtualized && "absolute top-0 left-0",
              )}
            >
              <HeadlineRow
                post={post}
                authorLabel={authorLabelFor(post.authorId)}
                region={region}
                now={now}
                query={query}
                expanded={expandedIds.has(post.id)}
                onToggle={() => onToggle(post.id)}
                actions={actions}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function GroupedHeadlines({
  posts,
  region,
  now,
  query,
  label,
  prefixFirstMonth,
  authorLabelFor,
  expandedIds,
  onToggle,
  actions,
}: {
  posts: readonly BoardPost[];
  region: WorkspaceRegion | undefined;
  now: number;
  query: string;
  label: string;
  prefixFirstMonth: boolean;
  authorLabelFor: (authorId: string) => string;
  expandedIds: ReadonlySet<string>;
  onToggle: (postId: string) => void;
  actions: PostWallMenuProps;
}) {
  const groups = groupPostsByDate(posts, region, prefixFirstMonth);
  return (
    <section aria-label={label}>
      {groups.map((month) => (
        <div key={month.key}>
          <h2 className="bg-background font-heading sticky top-0 z-[2] pt-1 pb-2 text-xl leading-[26px] font-bold tracking-[-0.02em] not-first:pt-7 lg:pt-2">
            {month.label}
          </h2>
          {month.days.map((day) => (
            <div
              key={day.key}
              className="border-border grid border-t md:grid-cols-[72px_minmax(0,1fr)] lg:grid-cols-[104px_minmax(0,1fr)]"
            >
              {day.day ? (
                <div className="text-muted-foreground pt-2 text-sm leading-[22px] whitespace-nowrap md:pt-3">
                  <strong className="text-foreground mr-2 inline-block min-w-[22px] text-base font-semibold tabular-nums">
                    {day.day}
                  </strong>
                  {day.weekday}
                </div>
              ) : (
                <div aria-hidden="true" />
              )}
              <div className="min-w-0">
                {day.posts.map((post) => (
                  <HeadlineRow
                    key={post.id}
                    post={post}
                    authorLabel={authorLabelFor(post.authorId)}
                    region={region}
                    now={now}
                    query={query}
                    expanded={expandedIds.has(post.id)}
                    onToggle={() => onToggle(post.id)}
                    actions={actions}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

export type UnavailableDeepLink = { retry: (() => void) | null };

/**
 * The announcement wall (N2): a tinted signed notice for the lead post, up to
 * three stacked recent posts beside it (below on phones), and date-grouped
 * headline rows that expand in place. Search shows a plain result list with
 * highlighted text nodes; Scheduled, Drafts and Archived show headline rows.
 */
export function BoardPostWall({
  board,
  departmentIndex,
  states,
  state,
  onStateChange,
  query,
  appliedSearch,
  onQueryChange,
  onClearSearch,
  posts,
  page,
  loading,
  loadingMore,
  error,
  errorReference,
  onRetry,
  onLoadMore,
  region,
  now,
  authorLabelFor,
  expandedIds,
  onTogglePost,
  deepLinkedPost,
  unavailablePost,
  empty,
  emptyTitle,
  actions,
  updates,
  end,
  footer,
  scrollElement = null,
  focusPostId = null,
  onRenderedIdsChange,
  searchInputRef,
}: {
  board: BoardManagementBoard;
  departmentIndex: number | null;
  states: readonly PostListState[];
  state: PostListState;
  onStateChange: (state: PostListState) => void;
  query: string;
  appliedSearch: string;
  onQueryChange: (query: string) => void;
  onClearSearch: () => void;
  posts: readonly BoardPost[];
  page: BoardPostPage | null;
  loading: boolean;
  loadingMore?: boolean;
  error: string | null;
  errorReference?: string;
  onRetry: () => void;
  onLoadMore?: () => void;
  region: WorkspaceRegion | undefined;
  now: number;
  authorLabelFor: (authorId: string) => string;
  expandedIds: ReadonlySet<string>;
  onTogglePost: (postId: string) => void;
  /** An older `?post=` item not on the loaded pages, opened in place. */
  deepLinkedPost: BoardPost | null;
  unavailablePost: UnavailableDeepLink | null;
  empty: ReactNode;
  emptyTitle: string;
  actions: PostActionsProps;
  updates?: ReactNode;
  end?: ReactNode;
  footer?: ReactNode;
  scrollElement?: HTMLElement | null;
  focusPostId?: string | null;
  onRenderedIdsChange?: (ids: string[]) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}) {
  const unavailableTitleId = useId();
  const busyReasonId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{
    postId: string;
    anchor: HTMLElement | null;
  } | null>(null);
  const menuCandidate = useRef<{
    postId: string;
    opener: HTMLElement | null;
  } | null>(null);
  const menuOpener = useRef<HTMLElement | null>(null);
  const menuLeavesFocus = useRef(false);
  const menuNeighbors = useRef<{
    nextId: string | null;
    prevId: string | null;
  }>({
    nextId: null,
    prevId: null,
  });

  const isSearching = appliedSearch !== "";
  const virtualize = posts.length > VIRTUALIZE_THRESHOLD;
  const total = page?.pagination.total ?? posts.length;
  const statusText =
    !page && loading
      ? "Loading posts"
      : !page
        ? ""
        : posts.length === 0
          ? emptyTitle
          : `${total} ${total === 1 ? "post" : "posts"}`;
  const showFront = state === "published" && !isSearching && posts.length > 0;
  // One object per post list: the rendered-ID report below follows it.
  const wall = useMemo(
    () => (showFront ? splitWallPosts(posts) : null),
    [posts, showFront],
  );
  const handleHeadlinesRendered = useCallback(
    (ids: string[]) => {
      if (!onRenderedIdsChange) return;
      const fixed = wall
        ? [
            ...(wall.lead ? [wall.lead.id] : []),
            ...wall.recent.map((p) => p.id),
          ]
        : [];
      onRenderedIdsChange([...fixed, ...ids]);
    },
    [onRenderedIdsChange, wall],
  );
  const showOffPageDeepLink =
    deepLinkedPost !== null &&
    !posts.some((post) => post.id === deepLinkedPost.id);
  const allPosts =
    showOffPageDeepLink && deepLinkedPost ? [...posts, deepLinkedPost] : posts;
  const menuPost = menu
    ? (allPosts.find((post) => post.id === menu.postId) ?? null)
    : null;
  const menuItems = menuPost ? postItemsFor(menuPost, actions) : [];
  const menuPrimary = menuItems.filter((action) => PRIMARY_ACTIONS.has(action));
  const menuLifecycle = menuItems.filter(
    (action) => !PRIMARY_ACTIONS.has(action),
  );
  const menuBusy =
    menuPost !== null &&
    (actions.editorBusy || actions.busyPostId === menuPost.id);
  const menuOpen = menu !== null && menuPost !== null && menuItems.length > 0;

  const captureNeighbors = (postId: string) => {
    const scope = containerRef.current;
    if (!scope) return { nextId: null, prevId: null };
    const seen = [
      ...scope.querySelectorAll<HTMLElement>("article[data-post-id]"),
    ]
      .map((element) => element.dataset.postId)
      .filter((id): id is string => Boolean(id));
    const index = seen.indexOf(postId);
    if (index < 0) return { nextId: null, prevId: null };
    return {
      nextId: seen[index + 1] ?? null,
      prevId: seen[index - 1] ?? null,
    };
  };

  const focusForPost = (postId: string) => {
    const scope = containerRef.current;
    if (!scope) return null;
    const escaped = CSS.escape(postId);
    return (
      scope.querySelector<HTMLElement>(
        `[data-post-menu-opener="${escaped}"]`,
      ) ??
      scope.querySelector<HTMLElement>(
        `article[data-post-id="${escaped}"] button`,
      )
    );
  };

  // Live removal or permission loss closes the menu and keeps focus off body.
  useEffect(() => {
    if (menu === null || menuOpen) return;
    setMenu(null);
    menuCandidate.current = null;
    const active = document.activeElement;
    const inMenu =
      active instanceof Element && active.closest('[role="menu"]') !== null;
    if (active !== document.body && !inMenu) return;
    const opener = menuOpener.current;
    if (opener?.isConnected) {
      opener.focus();
      return;
    }
    const { nextId, prevId } = menuNeighbors.current;
    const target =
      (nextId ? focusForPost(nextId) : null) ??
      (prevId ? focusForPost(prevId) : null) ??
      containerRef.current?.querySelector<HTMLElement>(
        "[data-post-menu-opener], article[data-post-id] button",
      ) ??
      containerRef.current?.querySelector<HTMLElement>('input[type="search"]');
    target?.focus();
  });

  const openPostMenu = (
    post: BoardPost,
    opener: HTMLElement | null,
    anchor: HTMLElement | null,
  ) => {
    if (postItemsFor(post, actions).length === 0) return;
    menuCandidate.current = null;
    menuOpener.current = opener;
    menuLeavesFocus.current = false;
    menuNeighbors.current = captureNeighbors(post.id);
    if (readsPostManageState(post, actions.viewer)) actions.onMenuOpen(post);
    setMenu({ postId: post.id, anchor });
  };

  const onContextMenuCapture = (event: ReactMouseEvent<HTMLElement>) => {
    const native = event.nativeEvent;
    const touch = "pointerType" in native && native.pointerType === "touch";
    if (touch || shouldUseNativeContextMenu(event)) {
      event.stopPropagation();
      menuCandidate.current = null;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const article = target?.closest<HTMLElement>("article[data-post-id]");
    const postId = article?.dataset.postId ?? null;
    const post = postId
      ? (allPosts.find((item) => item.id === postId) ?? null)
      : null;
    if (!article || !post || postItemsFor(post, actions).length === 0) {
      menuCandidate.current = null;
      event.stopPropagation();
      return;
    }
    const opener =
      target?.closest<HTMLElement>("[data-post-menu-opener]") ??
      article.querySelector<HTMLElement>("[data-post-menu-opener]") ??
      article.querySelector<HTMLElement>("button");
    menuCandidate.current = { postId: post.id, opener };
    menuOpener.current = opener;
    menuLeavesFocus.current = false;
    menuNeighbors.current = captureNeighbors(post.id);
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return;
    const target = event.target instanceof Element ? event.target : null;
    const article = target?.closest<HTMLElement>("article[data-post-id]");
    const postId = article?.dataset.postId ?? null;
    const post = postId
      ? (allPosts.find((item) => item.id === postId) ?? null)
      : null;
    if (!article || !post || postItemsFor(post, actions).length === 0) return;
    event.preventDefault();
    const opener =
      target?.closest<HTMLElement>("[data-post-menu-opener]") ??
      (target instanceof HTMLElement ? target : null) ??
      article.querySelector<HTMLElement>("[data-post-menu-opener]") ??
      article.querySelector<HTMLElement>("button");
    openPostMenu(post, opener, opener);
  };

  const wallActions: PostWallMenuProps = {
    ...actions,
    openPostId: menuOpen && menu ? menu.postId : null,
    onOpenMenu: (post, opener) => openPostMenu(post, opener, opener),
  };

  return (
    <ContextMenu
      open={menuOpen}
      onOpenChange={(open) => {
        if (!open) {
          menuCandidate.current = null;
          setMenu(null);
          return;
        }
        const candidate = menuCandidate.current;
        menuCandidate.current = null;
        if (!candidate) return;
        const post =
          allPosts.find((item) => item.id === candidate.postId) ?? null;
        if (!post) return;
        menuLeavesFocus.current = false;
        if (readsPostManageState(post, actions.viewer))
          actions.onMenuOpen(post);
        setMenu({ postId: post.id, anchor: null });
      }}
    >
      <ContextMenuTrigger
        ref={containerRef}
        render={<section aria-label="Posts" aria-busy={loading} />}
        className="flex min-w-0 flex-col gap-3 pb-4 select-text"
        onPointerDownCapture={(event) => {
          if (event.ctrlKey) event.stopPropagation();
        }}
        onContextMenuCapture={onContextMenuCapture}
        onKeyDownCapture={onKeyDownCapture}
        onTouchStartCapture={(event) => event.stopPropagation()}
      >
        <span role="status" className="sr-only">
          {statusText}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <InputGroup className="min-w-0 flex-1 max-sm:basis-full sm:max-w-[340px]">
            <InputGroupAddon aria-hidden="true">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchInputRef}
              type="search"
              aria-label="Search posts"
              placeholder="Search posts"
              maxLength={100}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
            />
          </InputGroup>
          {states.length > 1 ? (
            <ToggleGroup
              aria-label="Post state"
              variant="segmented"
              multiple={false}
              value={[state]}
              className="w-full sm:w-fit"
              onValueChange={(selection) => {
                const next = states.find((item) => item === selection[0]);
                if (next) onStateChange(next);
              }}
            >
              {states.map((item) => (
                <ToggleGroupItem
                  key={item}
                  value={item}
                  className="text-sm max-sm:flex-1 max-sm:px-2"
                >
                  {POST_STATE_LABELS[item]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          ) : null}
        </div>

        {error ? (
          <ReadError
            message={error}
            reference={errorReference}
            onRetry={onRetry}
          />
        ) : null}

        {unavailablePost ? (
          <article
            aria-labelledby={unavailableTitleId}
            data-slot="card"
            className="border-card-edge bg-card text-card-foreground shadow-card rounded-container flex min-w-0 flex-col gap-3 border p-5"
          >
            <h2
              id={unavailableTitleId}
              tabIndex={-1}
              data-slot="card-title"
              className="text-lg font-semibold outline-none"
            >
              This post is not available.
            </h2>
            <p className="text-muted-foreground text-sm">
              It may have been removed, or you may not have access.
            </p>
            {unavailablePost.retry ? (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={unavailablePost.retry}
              >
                Try again
              </Button>
            ) : null}
          </article>
        ) : showOffPageDeepLink ? (
          <div
            data-slot="card"
            className="border-card-edge bg-card text-card-foreground shadow-card rounded-container min-w-0 border px-4 py-1"
          >
            <HeadlineRow
              post={deepLinkedPost}
              authorLabel={authorLabelFor(deepLinkedPost.authorId)}
              region={region}
              now={now}
              query={appliedSearch}
              expanded={expandedIds.has(deepLinkedPost.id)}
              onToggle={() => onTogglePost(deepLinkedPost.id)}
              actions={wallActions}
            />
          </div>
        ) : null}

        {!page && loading ? (
          <PostsBoardSkeleton includeToolbar={false} />
        ) : null}

        {page && posts.length === 0 ? (
          isSearching ? (
            <div className="flex flex-col items-start gap-2 py-5">
              <p role="status" className="text-muted-foreground text-sm">
                {`No posts match “${appliedSearch}”. Try a word from the title, the message or the author's name.`}
              </p>
              <Button type="button" variant="outline" onClick={onClearSearch}>
                Clear search
              </Button>
            </div>
          ) : (
            <div
              data-slot="card"
              className="border-card-edge bg-card text-card-foreground shadow-card rounded-container border"
            >
              {empty}
            </div>
          )
        ) : null}

        {updates}

        {isSearching && posts.length > 0 ? (
          <>
            <p role="status" className="text-muted-foreground py-1 text-sm">
              {total} {total === 1 ? "post matches" : "posts match"}
            </p>
            {virtualize ? (
              <VirtualizedHeadlines
                posts={posts}
                region={region}
                now={now}
                query={appliedSearch}
                label="Search results"
                authorLabelFor={authorLabelFor}
                expandedIds={expandedIds}
                menuPostId={menuOpen && menu ? menu.postId : null}
                focusPostId={focusPostId}
                scrollElement={scrollElement}
                onToggle={onTogglePost}
                onRenderedIdsChange={onRenderedIdsChange}
                actions={wallActions}
              />
            ) : (
              <GroupedHeadlines
                posts={posts}
                region={region}
                now={now}
                query={appliedSearch}
                label="Search results"
                prefixFirstMonth={false}
                authorLabelFor={authorLabelFor}
                expandedIds={expandedIds}
                onToggle={onTogglePost}
                actions={wallActions}
              />
            )}
          </>
        ) : null}

        {!isSearching && state !== "published" && posts.length > 0 ? (
          virtualize ? (
            <VirtualizedHeadlines
              posts={posts}
              region={region}
              now={now}
              query=""
              label={`${POST_STATE_LABELS[state]} posts`}
              authorLabelFor={authorLabelFor}
              expandedIds={expandedIds}
              menuPostId={menuOpen && menu ? menu.postId : null}
              focusPostId={focusPostId}
              scrollElement={scrollElement}
              onToggle={onTogglePost}
              onRenderedIdsChange={onRenderedIdsChange}
              actions={wallActions}
            />
          ) : (
            <GroupedHeadlines
              posts={posts}
              region={region}
              now={now}
              query=""
              label={`${POST_STATE_LABELS[state]} posts`}
              prefixFirstMonth={false}
              authorLabelFor={authorLabelFor}
              expandedIds={expandedIds}
              onToggle={onTogglePost}
              actions={wallActions}
            />
          )
        ) : null}

        {wall && wall.lead ? (
          <>
            <div
              className={cn(
                "mb-4 flex min-w-0 flex-col gap-1 md:grid md:gap-0 md:overflow-hidden",
                "md:border-card-edge md:bg-card md:shadow-card md:rounded-container md:border",
                wall.recent.length > 0 && "md:grid-cols-[1.2fr_1fr]",
              )}
            >
              <LeadNotice
                post={wall.lead}
                board={board}
                departmentIndex={departmentIndex}
                authorLabel={authorLabelFor(wall.lead.authorId)}
                region={region}
                now={now}
                expanded={expandedIds.has(wall.lead.id)}
                onToggle={() => onTogglePost(wall.lead!.id)}
                actions={wallActions}
              />
              {wall.recent.length > 0 ? (
                <div className="flex min-w-0 flex-col md:px-5 lg:px-6 lg:py-1">
                  {wall.recent.map((post) => (
                    <RecentStory
                      key={post.id}
                      post={post}
                      authorLabel={authorLabelFor(post.authorId)}
                      region={region}
                      now={now}
                      expanded={expandedIds.has(post.id)}
                      onToggle={() => onTogglePost(post.id)}
                      actions={wallActions}
                    />
                  ))}
                </div>
              ) : null}
            </div>
            {wall.headlines.length > 0 ? (
              virtualize ? (
                <VirtualizedHeadlines
                  posts={wall.headlines}
                  region={region}
                  now={now}
                  query=""
                  label="Earlier posts"
                  authorLabelFor={authorLabelFor}
                  expandedIds={expandedIds}
                  menuPostId={menuOpen && menu ? menu.postId : null}
                  focusPostId={focusPostId}
                  scrollElement={scrollElement}
                  onToggle={onTogglePost}
                  onRenderedIdsChange={handleHeadlinesRendered}
                  actions={wallActions}
                />
              ) : (
                <GroupedHeadlines
                  posts={wall.headlines}
                  region={region}
                  now={now}
                  query=""
                  label="Earlier posts"
                  prefixFirstMonth
                  authorLabelFor={authorLabelFor}
                  expandedIds={expandedIds}
                  onToggle={onTogglePost}
                  actions={wallActions}
                />
              )
            ) : null}
          </>
        ) : null}

        {end !== undefined ? (
          end
        ) : page?.pagination.hasMore && onLoadMore ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <span className="text-muted-foreground text-xs tabular-nums">
              {posts.length} of {page.pagination.total}
              {page.pagination.totalIsCapped ? "+" : ""} posts
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={loading || loadingMore}
              pending={loadingMore}
              pendingLabel="Loading…"
              onClick={onLoadMore}
            >
              Load more posts
            </Button>
          </div>
        ) : null}
        {footer}
      </ContextMenuTrigger>
      {menuOpen && menuPost ? (
        <ContextMenuContent
          anchor={menu?.anchor ?? undefined}
          aria-label="Post actions"
          className="slim-ui min-w-44"
          finalFocus={() => {
            if (menuLeavesFocus.current) return false;
            const opener = menuOpener.current;
            if (opener?.isConnected) return opener;
            return false;
          }}
        >
          {menuPrimary.map((action) => (
            <ContextMenuItem
              key={action}
              disabled={menuBusy}
              aria-label={menuBusy ? MENU_LABELS[action] : undefined}
              aria-describedby={menuBusy ? busyReasonId : undefined}
              className={menuBusy ? "data-disabled:opacity-100" : undefined}
              onClick={() => {
                if (action === "history") menuLeavesFocus.current = true;
                actions.onAction(menuPost, action);
              }}
            >
              {MENU_LABELS[action]}
            </ContextMenuItem>
          ))}
          {menuPrimary.length > 0 && menuLifecycle.length > 0 ? (
            <ContextMenuSeparator />
          ) : null}
          {menuLifecycle.map((action) => (
            <ContextMenuItem
              key={action}
              disabled={menuBusy}
              aria-label={menuBusy ? MENU_LABELS[action] : undefined}
              aria-describedby={menuBusy ? busyReasonId : undefined}
              className={cn(
                action === "delete" && "text-danger-text",
                menuBusy && "data-disabled:opacity-100",
              )}
              onClick={() => {
                actions.onAction(menuPost, action);
              }}
            >
              {MENU_LABELS[action]}
            </ContextMenuItem>
          ))}
          {menuBusy ? (
            <p
              id={busyReasonId}
              className="text-muted-foreground px-2 py-1 text-xs font-normal"
            >
              {POST_BUSY_REASON}
            </p>
          ) : null}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}

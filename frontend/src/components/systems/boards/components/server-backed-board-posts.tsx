"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { toast } from "@/components/ui/toast";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";
import type { WorkspaceRegion } from "@/lib/date-time";
import type { BoardManagementBoard } from "../adapters/board-management-api";
import {
  readBoardPost,
  type BoardPost,
  type BoardPostPage,
} from "../adapters/board-posts-api";
import { getBoardPostManageState } from "../adapters/board-post-manage-state-api";
import {
  parsePostShow,
  postAudienceLine,
  postListEmpty,
  postStatesFor,
  postViewForState,
  postingReason,
  type PostMenuAction,
  type PostViewer,
} from "../domain/post-list";
import { useServerBoardPostEditor } from "../hooks/use-server-board-post-editor";
import { useBoardPostActions } from "../hooks/use-server-board-post-lifecycle";
import {
  defaultPostFeedQuery,
  normalizePublishedPostSearch,
  postFeedFailure,
  useServerBoardPostAuthorLabels,
  useServerBoardPosts,
} from "../hooks/use-server-board-posts";
import { canonicalBoardUrl } from "../hooks/use-server-boards";
import { BoardPostWall } from "./board-post-wall";
import { BoardPostEditorDialog } from "./server-backed-board-post-editor";
import { ServerBoardPostHistory } from "./server-board-post-history";

const PAGE_SIZE = 25;
/** The most rows one list request may ask for. */
const MAX_PAGE_SIZE = 100;

export type PostParams = {
  post?: string | null;
  show?: string | null;
  history?: "push";
  /** Bypasses the navigation guard immediately after a confirmed publish clears the draft. */
  skipGuard?: boolean;
};

type PostsProps = {
  board: BoardManagementBoard;
  /** The department's position in Sandbox order, or null for company/project boards. */
  departmentIndex?: number | null;
  region: WorkspaceRegion | undefined;
  /** The regional settings read failed; the editor offers its Retry. */
  regionFailed: boolean;
  onRetryRegion: () => void;
  refreshKey: number;
  /** `?post=`: the post opened in place (including older posts off the first page). */
  selectedPostId: string | null;
  /** `?show=`: the list state. */
  show: string | null;
  /** Changes the post and state in the address. */
  onParams: (params: PostParams) => void;
  /** The header's slot for the tab's one primary action. */
  primarySlot: HTMLElement | null;
  guest: boolean;
  onChanged: () => void;
  onAccessDenied: (boardId: string) => void;
  onDraftStateChange: (
    boardId: string,
    dirty: boolean,
    pending: boolean,
  ) => void;
};

/**
 * The Posts tab announcement wall (N2): a lead signed notice, up to three
 * recent posts, and date-grouped headlines that expand in place.
 */
export function ServerBackedBoardPosts(props: PostsProps) {
  const actorId = useVerifiedWorkspaceUserId();
  return (
    <ScopedServerBackedBoardPosts
      key={`${actorId}:${props.board.id}`}
      {...props}
    />
  );
}

const MENU_CONFIRM = {
  unpublish: {
    title: "Unpublish post?",
    description: (title: string) =>
      `Readers no longer see “${title}”, and a scheduled replacement is canceled.`,
    action: "Unpublish post",
    pending: "Unpublishing…",
  },
  archive: {
    title: "Archive post?",
    description: (title: string) =>
      `Readers no longer see “${title}”. A board manager can restore it.`,
    action: "Archive post",
    pending: "Archiving…",
  },
  delete: {
    title: "Delete draft?",
    description: (title: string) =>
      `“${title}” was never published, so it goes with its files and record links.`,
    action: "Delete draft",
    pending: "Deleting…",
  },
} as const;

function ScopedServerBackedBoardPosts({
  board,
  departmentIndex = null,
  region,
  regionFailed,
  onRetryRegion,
  refreshKey,
  selectedPostId,
  show,
  onParams,
  primarySlot,
  guest,
  onChanged,
  onAccessDenied,
  onDraftStateChange,
}: PostsProps) {
  const boardId = board.id;
  const actorId = useVerifiedWorkspaceUserId();
  const states = postStatesFor(board.level);
  const state = parsePostShow(show, board.level);
  const active = board.status === "active";
  const viewer: PostViewer = {
    actorId,
    canWrite: board.level !== "read",
    canManage: board.level === "manage",
    boardActive: active,
  };
  const canPost = active && viewer.canWrite;

  const editor = useServerBoardPostEditor({
    boardId,
    boardRevision: board.revision,
    boardStatus: board.status,
    refreshKey,
    region,
    regionFailed,
    onRetryRegion,
    onPublished: onChanged,
  });
  const mayPost =
    canPost && (editor.view.canEdit || editor.view.status === "loading");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<"new" | "edit">("new");
  const editorChanged = editor.view.dirty || editor.view.scheduleDirty;
  useEffect(() => {
    onDraftStateChange(boardId, editorChanged, editor.view.pending);
  }, [boardId, editorChanged, editor.view.pending, onDraftStateChange]);
  useEffect(
    () => () => onDraftStateChange(boardId, false, false),
    [boardId, onDraftStateChange],
  );

  // Search applies as it is typed, after a short pause.
  const [query, setQuery] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  useEffect(() => {
    const next = normalizePublishedPostSearch(query);
    const timer = setTimeout(() => setAppliedSearch(next), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const listScope = `${state}:${appliedSearch}`;
  const [paging, setPaging] = useState({
    list: listScope,
    refresh: refreshKey,
    offset: 0,
  });
  const sameList = paging.list === listScope;
  const paged = sameList && paging.refresh === refreshKey;
  const offset = paged ? paging.offset : 0;
  // A live update reads again as many posts as the person has loaded.
  const limit =
    sameList && !paged
      ? Math.min(paging.offset + PAGE_SIZE, MAX_PAGE_SIZE)
      : PAGE_SIZE;
  const feed = useServerBoardPosts(
    boardId,
    offset,
    refreshKey,
    appliedSearch,
    null,
    true,
    { ...defaultPostFeedQuery, limit },
    state,
  );

  // "Load more posts" appends to the loaded posts. They stay on screen while a
  // page or a live update loads, and go at once when the server refuses the list.
  const [loaded, setLoaded] = useState<{
    list: string;
    items: BoardPost[];
    page: BoardPostPage;
  } | null>(null);
  const refused = feed.state.refused === true;
  useEffect(() => {
    if (refused) {
      setLoaded(null);
      return;
    }
    const page = feed.state.data;
    if (!page || feed.state.status !== "ready") return;
    setLoaded((current) => {
      if (offset === 0 || current?.list !== listScope)
        return { list: listScope, items: page.items, page };
      const byId = new Map(current.items.map((post) => [post.id, post]));
      for (const post of page.items) byId.set(post.id, post);
      return { list: listScope, items: [...byId.values()], page };
    });
  }, [feed.state.data, feed.state.status, listScope, offset, refused]);

  // Deep-linked post (`?post=<id>`), read in the current state's view so old
  // posts not on the first page still open.
  const view = postViewForState(state);
  const [detailRetry, setDetailRetry] = useState(0);
  const detailKey = `${boardId}:${view}:${selectedPostId}:${refreshKey}:${detailRetry}`;
  const [detail, setDetail] = useState<{
    key: string;
    post: BoardPost | null;
    transient: boolean;
  } | null>(null);
  useEffect(() => {
    if (!actorId || selectedPostId === null) return;
    let live = true;
    void readBoardPost(boardId, selectedPostId, view)
      .then((post) => {
        if (live) setDetail({ key: detailKey, post, transient: false });
      })
      .catch((error: unknown) => {
        if (live)
          setDetail({
            key: detailKey,
            post: null,
            transient: postFeedFailure(error).retain,
          });
      });
    return () => {
      live = false;
    };
  }, [actorId, boardId, detailKey, selectedPostId, view]);
  const openDetail = detail?.key === detailKey ? detail : null;
  const deepLinkedPost =
    selectedPostId !== null ? (openDetail?.post ?? null) : null;

  // Multiple headlines stay open together; a `?post=` link adds its post to
  // the open set once loaded or selected.
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(selectedPostId ? [selectedPostId] : []),
  );
  useEffect(() => {
    if (!selectedPostId) return;
    setExpandedIds((current) => {
      if (current.has(selectedPostId)) return current;
      const next = new Set(current);
      next.add(selectedPostId);
      return next;
    });
  }, [selectedPostId]);
  function togglePost(postId: string) {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(postId)) next.delete(postId);
      else next.add(postId);
      return next;
    });
  }

  const kept = !refused && loaded?.list === listScope ? loaded : null;
  const rawItems = kept?.items ?? feed.state.data?.items ?? [];
  const loadedPage = feed.state.data ?? kept?.page ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => setNow(Date.now()), [loadedPage]);

  const [historyPost, setHistoryPost] = useState<BoardPost | null>(null);
  const historyOpener = useRef<HTMLElement | null>(null);
  const knownAuthorIds = [
    ...rawItems.map((post) => post.authorId),
    ...(deepLinkedPost ? [deepLinkedPost.authorId] : []),
    ...(historyPost ? [historyPost.authorId] : []),
  ];
  const labels = useServerBoardPostAuthorLabels(
    boardId,
    refreshKey,
    knownAuthorIds,
    true,
  );
  const authorsDenied = labels.denied;
  const posts = authorsDenied ? [] : rawItems;
  const page = authorsDenied ? null : loadedPage;
  const knownLabels = new Map(
    (labels.state.data ?? []).map((choice) => [choice.id, choice.label]),
  );
  const authorLabel = (authorId: string) =>
    authorsDenied
      ? "Author unavailable"
      : (knownLabels.get(authorId) ??
        (labels.state.status === "loading"
          ? "Loading author…"
          : "Author unavailable"));

  const actions = useBoardPostActions({
    boardId,
    canManage: viewer.canManage,
    onChanged: (action) => {
      onChanged();
      if (action && action.postId === selectedPostId) onParams({ post: null });
    },
    onAccessDenied,
  });

  const [manageState, setManageState] = useState<{
    postId: string;
    publishedBefore: boolean;
  } | null>(null);
  const manageRead = useRef(0);
  function readManageState(post: BoardPost) {
    const request = ++manageRead.current;
    setManageState(null);
    void getBoardPostManageState(boardId, post.id)
      .then((result) => {
        if (request === manageRead.current)
          setManageState({
            postId: post.id,
            publishedBefore: result.publishedBefore,
          });
      })
      .catch(() => undefined);
  }

  function runMenu(post: BoardPost, action: PostMenuAction) {
    if (action === "edit") {
      void editor.edit(post.id).then((opened) => {
        if (!opened) return;
        setEditorMode("edit");
        setEditorOpen(true);
      });
      return;
    }
    if (action === "pin" || action === "unpin") {
      actions.beginPin(post, action === "pin");
      return;
    }
    if (action === "history") {
      historyOpener.current = document.querySelector<HTMLElement>(
        `[data-post-menu-opener="${CSS.escape(post.id)}"]`,
      );
      setHistoryPost(post);
      return;
    }
    if (action === "copy-link") {
      const href = `${window.location.origin}${canonicalBoardUrl(board, "posts", `post=${post.id}`)}`;
      void navigator.clipboard
        .writeText(href)
        .then(() => toast.add({ title: "Link copied", type: "success" }))
        .catch(() =>
          toast.add({ title: "The link could not be copied.", type: "error" }),
        );
      return;
    }
    actions.begin(post, action);
  }

  const unavailablePost =
    selectedPostId === null
      ? null
      : authorsDenied
        ? { retry: () => labels.retry() }
        : openDetail !== null && openDetail.post === null
          ? {
              retry: openDetail.transient
                ? () => setDetailRetry((value) => value + 1)
                : null,
            }
          : null;

  const emptyCopy = postListEmpty(
    state,
    appliedSearch !== "",
    mayPost ? null : postingReason(board, guest),
  );
  const openNew = () => {
    editor.newDraft();
    setEditorMode("new");
    setEditorOpen(true);
  };
  const newPost = mayPost ? (
    <DisabledReason
      stable
      reason={
        editor.view.pending
          ? "Wait for the post change to finish."
          : !editor.view.canStart
            ? "Wait for the board to finish loading."
            : null
      }
    >
      <Button type="button" disabled={!editor.view.canStart} onClick={openNew}>
        <Plus aria-hidden="true" />
        New post
      </Button>
    </DisabledReason>
  ) : null;

  return (
    <div className="slim-ui flex min-w-0 flex-col xl:min-h-0 xl:flex-1">
      {primarySlot && newPost ? createPortal(newPost, primarySlot) : null}
      <BoardPostWall
        board={board}
        departmentIndex={departmentIndex}
        states={states}
        state={state}
        onStateChange={(next) => {
          setExpandedIds(new Set());
          onParams({ show: next === "published" ? null : next, post: null });
        }}
        query={query}
        appliedSearch={appliedSearch}
        onQueryChange={(value) => setQuery(value.slice(0, 100))}
        onClearSearch={() => {
          setQuery("");
          setAppliedSearch("");
        }}
        posts={posts}
        page={page}
        loading={feed.state.status === "loading"}
        loadingMore={offset > 0 && feed.state.status === "loading"}
        error={feed.state.error ?? labels.state.error}
        errorReference={
          feed.state.error ? feed.state.reference : labels.state.reference
        }
        onRetry={() => {
          // After a refusal the first page is read again, not the refused one.
          if (refused && offset > 0)
            setPaging({ list: listScope, refresh: refreshKey, offset: 0 });
          else if (feed.state.error) feed.retry();
          if (labels.state.error) labels.retry();
        }}
        onLoadMore={() => {
          if (feed.state.error) feed.retry();
          else if (page?.pagination.hasMore)
            setPaging({
              list: listScope,
              refresh: refreshKey,
              offset: posts.length,
            });
        }}
        region={region}
        now={now}
        authorLabelFor={authorLabel}
        expandedIds={expandedIds}
        onTogglePost={togglePost}
        deepLinkedPost={authorsDenied ? null : deepLinkedPost}
        unavailablePost={unavailablePost}
        emptyTitle={emptyCopy.title}
        empty={
          <div className="flex flex-col items-start gap-2 p-5">
            <h3 data-slot="empty-title" className="font-medium">
              {emptyCopy.title}
            </h3>
            <p className="text-muted-foreground text-sm">
              {emptyCopy.description}
            </p>
            {mayPost && (state === "published" || state === "drafts") ? (
              <Button
                type="button"
                variant="outline"
                disabled={!editor.view.canStart}
                onClick={openNew}
              >
                <Plus aria-hidden="true" />
                New post
              </Button>
            ) : null}
          </div>
        }
        actions={{
          viewer,
          canEditPosts: editor.view.canEdit,
          publishedBeforeFor: (postId) =>
            manageState?.postId === postId ? manageState.publishedBefore : null,
          editorBusy: editor.view.pending,
          busyPostId: actions.pendingPostId,
          onAction: runMenu,
          onMenuOpen: readManageState,
        }}
      />
      <BoardPostEditorDialog
        boardId={boardId}
        editor={editor}
        open={editorOpen}
        mode={editorMode}
        audience={postAudienceLine(board)}
        onClose={() => setEditorOpen(false)}
        onPublished={(postId) => {
          setEditorOpen(false);
          toast.add({ title: "Post published", type: "success" });
          onParams({ post: postId, show: null, skipGuard: true });
        }}
      />
      {historyPost ? (
        <ServerBoardPostHistory
          region={region}
          boardId={boardId}
          postId={historyPost.id}
          title={historyPost.title}
          authorLabels={Object.fromEntries(knownLabels)}
          finalFocus={historyOpener}
          onClose={() => setHistoryPost(null)}
        />
      ) : null}
      <ConfirmDialog
        open={actions.confirmation !== null}
        title={
          actions.confirmation && actions.confirmation.kind !== "restore"
            ? MENU_CONFIRM[actions.confirmation.kind].title
            : ""
        }
        description={
          actions.confirmation && actions.confirmation.kind !== "restore"
            ? MENU_CONFIRM[actions.confirmation.kind].description(
                actions.confirmation.title,
              )
            : ""
        }
        tone="destructive"
        confirmLabel={
          actions.confirmation && actions.confirmation.kind !== "restore"
            ? MENU_CONFIRM[actions.confirmation.kind].action
            : ""
        }
        pending={actions.pendingPostId !== null}
        pendingLabel={
          actions.confirmation && actions.confirmation.kind !== "restore"
            ? MENU_CONFIRM[actions.confirmation.kind].pending
            : undefined
        }
        onCancel={actions.cancel}
        onConfirm={actions.confirm}
      />
      <ConfirmDialog
        open={actions.pinPrompt !== null}
        title="Replace the pinned post, or keep both?"
        description="If you keep both, the newer post is first."
        tone="neutral"
        confirmLabel="Replace pinned post"
        locked={actions.pendingPostId !== null}
        onCancel={actions.cancelPin}
        onConfirm={() => actions.confirmPin(true)}
        otherAnswer={{
          label: "Keep both",
          onSelect: () => actions.confirmPin(false),
        }}
      />
    </div>
  );
}

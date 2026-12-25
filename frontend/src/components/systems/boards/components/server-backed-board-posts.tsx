"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  VIRTUALIZE_THRESHOLD,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import type { WorkspaceRegion } from "@/lib/date-time";
import type { BoardManagementBoard } from "../adapters/board-management-api";
import {
  listBoardPosts,
  readBoardPost,
  type BoardPost,
  type BoardPostPage,
} from "../adapters/board-posts-api";
import { boardsKeys } from "../adapters/boards-queries";
import { getBoardPostManageState } from "../adapters/board-post-manage-state-api";
import {
  parsePostShow,
  postAudienceLine,
  postListEmpty,
  postMatchesState,
  postStatesFor,
  postViewForState,
  postingReason,
  type PostListState,
  type PostMenuAction,
  type PostViewer,
} from "../domain/post-list";
import { useServerBoardPostEditor } from "../hooks/use-server-board-post-editor";
import { useBoardPostActions } from "../hooks/use-server-board-post-lifecycle";
import {
  defaultPostFeedQuery,
  normalizePublishedPostSearch,
  pageOfCollection,
  postFeedFailure,
  useServerBoardPostAuthorLabels,
} from "../hooks/use-server-board-posts";
import { canonicalBoardUrl } from "../hooks/use-server-boards";
import { BoardPostWall } from "./board-post-wall";
import { BoardPostEditorDialog } from "./server-backed-board-post-editor";
import { ServerBoardPostHistory } from "./server-board-post-history";

const DRAFT_COLLECTION_LIMIT = 500;
const DRAFT_COLLECTION_PAGE = 100;
const desktopQuery = "(min-width: 80rem)";
function subscribeDesktop(notify: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

const getPostId = (post: BoardPost) => post.id;

async function fetchPostListPage(
  boardId: string,
  state: PostListState,
  offset: number,
  limit: number,
  appliedSearch: string,
  signal?: AbortSignal,
): Promise<BoardPostPage> {
  const search = normalizePublishedPostSearch(appliedSearch) || undefined;
  if (state === "published")
    return listBoardPosts(boardId, {
      view: "published",
      limit,
      offset,
      sortBy: defaultPostFeedQuery.sortBy,
      sortOrder: defaultPostFeedQuery.sortOrder,
      search,
      signal,
    });
  if (state === "archived")
    return listBoardPosts(boardId, {
      view: "archive",
      limit,
      offset,
      sortBy: defaultPostFeedQuery.sortBy,
      sortOrder: defaultPostFeedQuery.sortOrder,
      search,
      signal,
    });
  const items: BoardPost[] = [];
  let boardRevision = 0;
  for (let start = 0; start < DRAFT_COLLECTION_LIMIT;) {
    const page = await listBoardPosts(boardId, {
      view: "draft",
      limit: DRAFT_COLLECTION_PAGE,
      offset: start,
      sortBy: defaultPostFeedQuery.sortBy,
      sortOrder: defaultPostFeedQuery.sortOrder,
      search,
      signal,
    });
    items.push(...page.items);
    boardRevision = page.boardRevision;
    if (!page.pagination.hasMore || page.pagination.count === 0) break;
    start += page.pagination.count;
  }
  return pageOfCollection(
    items.filter((post) => postMatchesState(post, state)),
    boardRevision,
    offset,
    limit,
  );
}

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
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const desktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(desktopQuery).matches,
    () => true,
  );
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

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [desktopScroller, setDesktopScroller] = useState<HTMLElement | null>(
    null,
  );
  const [focusPostId, setFocusPostId] = useState<string | null>(null);
  const [renderedIds, setRenderedIds] = useState<string[]>([]);
  const handleRenderedIds = useCallback((ids: string[]) => {
    setRenderedIds((current) =>
      current.length === ids.length &&
      current.every((id, index) => id === ids[index])
        ? current
        : ids,
    );
  }, []);
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  const [historyPost, setHistoryPost] = useState<BoardPost | null>(null);

  useLayoutEffect(() => {
    let scroller = rootRef.current?.parentElement ?? null;
    while (scroller) {
      if (/(auto|scroll)/.test(window.getComputedStyle(scroller).overflowY))
        break;
      scroller = scroller.parentElement;
    }
    setDesktopScroller(scroller);
  }, []);
  const scrollElement = desktop ? desktopScroller : null;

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

  const resetKey = JSON.stringify([actorId, boardId, state, appliedSearch]);
  const queryKey = boardsKeys.postList(boardId, state, appliedSearch);
  const feedQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchPostListPage(
        boardId,
        state,
        0,
        FULL_PAGE_SIZE,
        appliedSearch,
        signal,
      ),
    enabled: !suspended && deniedError === null,
    staleTime: 0,
  });

  const firstPage = useMemo<InfinitePage<BoardPost> | null>(() => {
    if (!feedQuery.data) return null;
    const p = feedQuery.data.pagination;
    return {
      items: feedQuery.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [feedQuery.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardPost>> => {
      const next = await fetchPostListPage(
        boardId,
        state,
        offset,
        FULL_PAGE_SIZE,
        appliedSearch,
        signal,
      );
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [appliedSearch, boardId, state],
  );

  const handleRefresh = useCallback(async () => {
    const result = await feedQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [feedQuery]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDeniedError(error);
      setHistoryPost(null);
      recordListDenial(
        client,
        [
          error.status === 404
            ? boardsKeys.posts(boardId)
            : boardsKeys.postsAll,
        ],
        error,
      );
    },
    [boardId, client, setDeniedError, setHistoryPost],
  );

  const list = useInfiniteList<BoardPost>({
    resetKey,
    firstPage,
    firstPageError: feedQuery.error ?? deniedError,
    readAt: readStamp(feedQuery),
    getId: getPostId,
    loadPage: loadMorePage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "Could not refresh posts. Try again.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended && deniedError === null,
    onFocusItem: (id) => setFocusPostId(id),
    focusTopRef: searchInputRef,
  });

  const notifyRef = useRef(list.notifyUpdate);
  const lastRefreshKeyRef = useRef(refreshKey);
  useLayoutEffect(() => {
    notifyRef.current = list.notifyUpdate;
  });

  // `refreshKey` is already debounced for 300ms bursts by `useInvalidationRefresh`.
  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    void notifyRef.current({ ownable: true });
  }, [refreshKey]);

  useEffect(() => {
    if (!focusPostId) return;
    const escaped = CSS.escape(focusPostId);
    const target =
      rootRef.current?.querySelector<HTMLElement>(
        `article[data-post-id="${escaped}"] button`,
      ) ??
      rootRef.current?.querySelector<HTMLElement>(
        `[data-post-menu-opener="${escaped}"]`,
      );
    if (!target) return;
    target.focus();
    setFocusPostId(null);
  }, [focusPostId, list.items]);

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

  const activeError = deniedError ?? feedQuery.error;
  const refused =
    deniedError !== null ||
    list.accessLost !== null ||
    (activeError instanceof ApiError && isAccessLossStatus(activeError.status));
  const rawItems = refused ? [] : list.items;
  const loadedPage: BoardPostPage | null =
    !refused && firstPage
      ? {
          items: rawItems,
          boardRevision: feedQuery.data?.boardRevision ?? board.revision,
          pagination: {
            limit: FULL_PAGE_SIZE,
            offset: 0,
            count: rawItems.length,
            total: list.total ?? rawItems.length,
            hasMore: list.hasMore,
            totalIsCapped: list.totalIsCapped,
          },
        }
      : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => setNow(Date.now()), [feedQuery.dataUpdatedAt]);

  const historyOpener = useRef<HTMLElement | null>(null);
  const renderedSet = useMemo(() => new Set(renderedIds), [renderedIds]);
  const authorItems = useMemo(() => {
    if (rawItems.length <= VIRTUALIZE_THRESHOLD || renderedSet.size === 0)
      return rawItems;
    return rawItems.filter((post) => renderedSet.has(post.id));
  }, [rawItems, renderedSet]);
  const knownAuthorIds = [
    ...authorItems.map((post) => post.authorId),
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
      if (action && action.postId === selectedPostId) onParams({ post: null });
      // Each of these actions moves the post out of the shown state. Undo
      // brings back a post that the list no longer has, so that reads again.
      if (action && list.items.some((post) => post.id === action.postId)) {
        const endOwn = list.beginOwnChange();
        list.removeItem(action.postId);
        endOwn();
      } else void list.refresh({ own: true });
      onChanged();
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

  const initialError =
    refused || (!firstPage && feedQuery.isError)
      ? "Posts unavailable. Check your access or try again."
      : labels.state.error;
  const initialErrorRef =
    refused || (!firstPage && feedQuery.isError)
      ? apiErrorReference(list.accessLost ?? activeError)
      : labels.state.reference;

  const updates =
    !refused && !authorsDenied && list.hasUpdates ? (
      <InfiniteListUpdates onRefresh={() => void list.refresh()} />
    ) : null;

  const end =
    !refused && !authorsDenied && page ? (
      <InfiniteListEnd
        hasMore={list.hasMore}
        loadingMore={list.loadingMore}
        error={list.error}
        loadedPages={list.loadedPages}
        itemCount={posts.length}
        stalled={list.stalled}
        hasUpdates={list.hasUpdates}
        sentinelRef={list.sentinelRef}
        loadMoreButtonRef={list.loadMoreButtonRef}
        containerRef={list.endContainerRef}
        statusRef={list.statusRef}
        endRef={list.endRef}
        retryTargetRef={list.retryTargetRef}
        onLoadMore={() => void list.loadMore()}
        onRetry={() => void list.retry()}
        onRefresh={() => void list.refresh()}
        className="px-0"
      />
    ) : null;

  const footer =
    !refused && !authorsDenied && page && posts.length > 0 ? (
      <InfiniteListFooter
        total={list.total}
        totalIsCapped={list.totalIsCapped}
        one="post"
        many="posts"
        showBackToTop={list.showBackToTop}
        onBackToTop={list.backToTop}
        className="bg-background sticky bottom-0 z-10 px-0"
      />
    ) : null;

  return (
    <div
      ref={rootRef}
      className="slim-ui flex min-w-0 flex-col xl:min-h-0 xl:flex-1"
    >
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
        loading={!refused && !firstPage && feedQuery.isPending}
        error={initialError}
        errorReference={initialErrorRef}
        onRetry={() => {
          if (refused || (!firstPage && feedQuery.isError)) {
            setDeniedError(null);
            setDetailRetry((value) => value + 1);
            void feedQuery.refetch({ cancelRefetch: false });
          }
          if (labels.state.error) labels.retry();
        }}
        region={region}
        now={now}
        authorLabelFor={authorLabel}
        expandedIds={expandedIds}
        onTogglePost={togglePost}
        deepLinkedPost={refused || authorsDenied ? null : deepLinkedPost}
        unavailablePost={unavailablePost}
        emptyTitle={emptyCopy.title}
        updates={updates}
        end={end}
        footer={footer}
        scrollElement={scrollElement}
        focusPostId={focusPostId}
        onRenderedIdsChange={handleRenderedIds}
        searchInputRef={searchInputRef}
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
          void list.refresh({ own: true });
          onParams({ post: postId, show: null, skipGuard: true });
        }}
      />
      {historyPost && !refused && !authorsDenied ? (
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

"use client";

import { useEffect, useRef, useState } from "react";
import { apiContractError } from "@/lib/api";
import {
  apiErrorReference,
  isApiAccessLoss,
  isTransientApiError,
} from "@/lib/api-errors";
import { collectAllPages } from "@/lib/list-pagination";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";
import { listBoardPosts } from "../adapters/board-posts-api";
import type {
  BoardPost,
  BoardPostListOptions,
  BoardPostPage,
} from "../adapters/board-posts-api";
import { postMatchesState, type PostListState } from "../domain/post-list";
import {
  listBoardPostAuthors,
  type BoardPostAuthorChoice,
  type BoardPostAuthorPage,
} from "../adapters/board-post-author-api";

export type PostAuthorsState = {
  key: string | null;
  sequence: number;
  data: BoardPostAuthorChoice[] | null;
  pagination: BoardPostAuthorPage["pagination"] | null;
  status: "idle" | "loading" | "ready" | "error" | "denied";
  error: string | null;
  /** The failed read's request ID, shown under `error` (D1.6). */
  reference?: string;
};

export type PostAuthorsEvent =
  | { type: "begin"; key: string; sequence: number }
  | {
      type: "resolve";
      key: string;
      sequence: number;
      data: BoardPostAuthorChoice[];
      pagination?: BoardPostAuthorPage["pagination"];
      append?: boolean;
    }
  | {
      type: "reject";
      key: string;
      sequence: number;
      error: string;
      reference?: string;
      retain: boolean;
      denied: boolean;
    };

export const initialPostAuthorsState: PostAuthorsState = {
  key: null,
  sequence: 0,
  data: null,
  pagination: null,
  status: "idle",
  error: null,
};

export function transitionPostAuthors(
  state: PostAuthorsState,
  event: PostAuthorsEvent,
): PostAuthorsState {
  if (event.type === "begin")
    return {
      key: event.key,
      sequence: event.sequence,
      data: state.key === event.key ? state.data : null,
      pagination: state.key === event.key ? state.pagination : null,
      status: "loading",
      error: null,
      reference: undefined,
    };
  if (state.key !== event.key || state.sequence !== event.sequence)
    return state;
  if (event.type === "resolve")
    return {
      ...state,
      data: event.append
        ? [
            ...new Map(
              [...(state.data ?? []), ...event.data].map((choice) => [
                choice.id,
                choice,
              ]),
            ).values(),
          ]
        : event.data,
      pagination: event.pagination ?? null,
      status: "ready",
      error: null,
      reference: undefined,
    };
  const data = event.retain && !event.denied ? state.data : null;
  return {
    ...state,
    data,
    pagination: data ? state.pagination : null,
    status: event.denied ? "denied" : data ? "ready" : "error",
    error: event.error,
    reference: event.reference,
  };
}

export function postAuthorChoiceFailure(
  error: unknown,
  subject: "choices" | "labels" = "choices",
): {
  error: string;
  reference: string | undefined;
  retain: boolean;
  denied: boolean;
} {
  const reference = apiErrorReference(error);
  const denied = isApiAccessLoss(error);
  const transient = isTransientApiError(error);
  return denied
    ? {
        error: `Author ${subject} unavailable. Check your access or retry.`,
        reference,
        retain: false,
        denied: true,
      }
    : transient
      ? {
          error: `Could not refresh author ${subject}. Showing the last loaded ${subject === "choices" ? "options" : "labels"}.`,
          reference,
          retain: true,
          denied: false,
        }
      : {
          error: `Author ${subject} unavailable. Try again.`,
          reference,
          retain: false,
          denied: false,
        };
}

/** Current post labels are detail reads for the posts shown on the wall. */
export function useServerBoardPostAuthorLabels(
  boardId: string,
  refreshKey: number,
  authorIds: readonly string[],
  enabled: boolean,
) {
  const actorId = useVerifiedWorkspaceUserId();
  const key = JSON.stringify([boardId, actorId]);
  const idsKey = [...new Set(authorIds)].sort().join(",");
  const [state, setState] = useState<PostAuthorsState>(initialPostAuthorsState);
  const [retryKey, setRetryKey] = useState(0);
  const [refusedKey, setRefusedKey] = useState<string | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    const request = ++sequence.current;
    const controller = new AbortController();
    if (!enabled || !idsKey) {
      setState((current) =>
        current.key === key && current.status === "denied"
          ? current
          : initialPostAuthorsState,
      );
      return () => {
        controller.abort();
        sequence.current += 1;
      };
    }
    setState((current) =>
      transitionPostAuthors(current, { type: "begin", key, sequence: request }),
    );
    const read = async () => {
      const ids = idsKey.split(",");
      const choices: BoardPostAuthorChoice[] = [];
      for (let start = 0; start < ids.length; start += 100) {
        const page = await listBoardPostAuthors(boardId, {
          limit: 100,
          offset: 0,
          ids: ids.slice(start, start + 100),
          signal: controller.signal,
        });
        if (page.pagination.hasMore) throw apiContractError(page);
        choices.push(...page.items);
      }
      return choices;
    };
    void read()
      .then((data) => {
        if (request !== sequence.current || controller.signal.aborted) return;
        setRefusedKey(null);
        setState((current) =>
          transitionPostAuthors(current, {
            type: "resolve",
            key,
            sequence: request,
            data,
          }),
        );
      })
      .catch((error: unknown) => {
        if (request !== sequence.current || controller.signal.aborted) return;
        const failure = postAuthorChoiceFailure(error, "labels");
        if (failure.denied) setRefusedKey(key);
        setState((current) =>
          transitionPostAuthors(current, {
            type: "reject",
            key,
            sequence: request,
            ...failure,
          }),
        );
      });
    return () => {
      controller.abort();
      sequence.current += 1;
    };
  }, [boardId, enabled, idsKey, key, refreshKey, retryKey]);

  return {
    state: !enabled
      ? initialPostAuthorsState
      : state.key === key
        ? state
        : idsKey
          ? { ...initialPostAuthorsState, key, status: "loading" as const }
          : initialPostAuthorsState,
    denied: refusedKey === key,
    retry: () => setRetryKey((value) => value + 1),
  };
}

export type PostFeedQueryOptions = {
  limit: number;
  sortBy: NonNullable<BoardPostListOptions["sortBy"]>;
  sortOrder: NonNullable<BoardPostListOptions["sortOrder"]>;
};

export const defaultPostFeedQuery: PostFeedQueryOptions = {
  limit: 25,
  sortBy: "updated_at",
  sortOrder: "desc",
};

export function postFeedFailure(error: unknown): {
  error: string;
  reference: string | undefined;
  retain: boolean;
} {
  const reference = apiErrorReference(error);
  const transient = isTransientApiError(error);
  return transient
    ? { error: "Could not refresh posts. Try again.", reference, retain: true }
    : {
        error: "Posts unavailable. Check your access or try again.",
        reference,
        retain: false,
      };
}

export function normalizePublishedPostSearch(draft: string): string {
  return draft.slice(0, 100).trim();
}

export async function loadPublishedPostFeed(
  boardId: string,
  offset: number,
  appliedSearch = "",
  authorId: string | null = null,
  options: PostFeedQueryOptions = defaultPostFeedQuery,
  signal?: AbortSignal,
): Promise<BoardPostPage> {
  return listBoardPosts(boardId, {
    view: "published",
    limit: options.limit,
    offset,
    sortBy: options.sortBy,
    sortOrder: options.sortOrder,
    search: normalizePublishedPostSearch(appliedSearch) || undefined,
    authorId: authorId ?? undefined,
    signal,
  });
}

/** The most posts a board holds (`MAX_POSTS`), so a complete read ends. */
const DRAFT_COLLECTION_LIMIT = 500;
const DRAFT_COLLECTION_PAGE = 100;

/**
 * Scheduled and Drafts share the server's `draft` view, which has no status
 * filter. The complete collection is read (pages of 100, bounded by the
 * board's post limit) and split by status before paging, so each state's
 * totals and pages are its own.
 */
export async function loadDraftCollection(
  boardId: string,
  appliedSearch = "",
  authorId: string | null = null,
  options: Pick<
    PostFeedQueryOptions,
    "sortBy" | "sortOrder"
  > = defaultPostFeedQuery,
  signal?: AbortSignal,
): Promise<{ items: BoardPost[]; boardRevision: number }> {
  let boardRevision = 0;
  const items = await collectAllPages(
    async (offset) => {
      const page = await listBoardPosts(boardId, {
        view: "draft",
        limit: DRAFT_COLLECTION_PAGE,
        offset,
        sortBy: options.sortBy,
        sortOrder: options.sortOrder,
        search: normalizePublishedPostSearch(appliedSearch) || undefined,
        authorId: authorId ?? undefined,
        signal,
      });
      boardRevision = page.boardRevision;
      return page;
    },
    {
      maxPages: DRAFT_COLLECTION_LIMIT / DRAFT_COLLECTION_PAGE,
      onOverflow: "stop",
    },
  );
  return { items, boardRevision };
}

/** One page of a complete collection, with the collection's own totals. */
export function pageOfCollection(
  items: readonly BoardPost[],
  boardRevision: number,
  offset: number,
  limit: number,
): BoardPostPage {
  const visible = items.slice(offset, offset + limit);
  return {
    items: visible,
    boardRevision,
    pagination: {
      limit,
      offset,
      count: visible.length,
      total: items.length,
      hasMore: offset + visible.length < items.length,
      totalIsCapped: false,
    },
  };
}

/** The page a list state shows (BR10). */
export async function loadPostList(
  boardId: string,
  state: PostListState,
  offset: number,
  appliedSearch = "",
  authorId: string | null = null,
  options: PostFeedQueryOptions = defaultPostFeedQuery,
  signal?: AbortSignal,
): Promise<BoardPostPage> {
  if (state === "published")
    return loadPublishedPostFeed(
      boardId,
      offset,
      appliedSearch,
      authorId,
      options,
      signal,
    );
  if (state === "archived")
    return listBoardPosts(boardId, {
      view: "archive",
      limit: options.limit,
      offset,
      sortBy: options.sortBy,
      sortOrder: options.sortOrder,
      search: normalizePublishedPostSearch(appliedSearch) || undefined,
      authorId: authorId ?? undefined,
      signal,
    });
  const collection = await loadDraftCollection(
    boardId,
    appliedSearch,
    authorId,
    options,
    signal,
  );
  return pageOfCollection(
    collection.items.filter((post) => postMatchesState(post, state)),
    collection.boardRevision,
    offset,
    options.limit,
  );
}

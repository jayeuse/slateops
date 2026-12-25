"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  DEFAULT_OVERLAP,
  SEARCH_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  readStamp,
  recordListDenial,
} from "@/components/systems/openview/adapters/openview-queries";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { boardsKeys } from "../adapters/boards-queries";
import {
  getBoardAccessPreview,
  listBoardPreviewUsers,
  type BoardAccessPreview,
  type BoardPreviewUser,
} from "../adapters/board-tools-api";

export const CHECK_PERSON_UNAVAILABLE = "Check a person is unavailable.";
const getPreviewUserId = (user: BoardPreviewUser) => user.id;

export type AccessPreviewState = {
  key: string | null;
  sequence: number;
  data: BoardAccessPreview | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  /** The failed read's request ID, shown under `error` (D1.6). */
  reference?: string;
};

export type AccessPreviewEvent =
  | { type: "begin"; key: string; sequence: number }
  | { type: "resolve"; key: string; sequence: number; data: BoardAccessPreview }
  | {
      type: "reject";
      key: string;
      sequence: number;
      error: string;
      reference?: string;
    };

const emptyPreview: AccessPreviewState = {
  key: null,
  sequence: 0,
  data: null,
  status: "idle",
  error: null,
};

function isAccessDenied(error: unknown): error is ApiError {
  return error instanceof ApiError && isAccessLossStatus(error.status);
}

/** A person's level, one read at a time: a newer pick wins, older answers drop. */
export function transitionAccessPreview(
  state: AccessPreviewState,
  event: AccessPreviewEvent,
): AccessPreviewState {
  if (event.type === "begin")
    return {
      key: event.key,
      sequence: event.sequence,
      data: null,
      status: "loading",
      error: null,
    };
  if (state.key !== event.key || state.sequence !== event.sequence)
    return state;
  if (event.type === "resolve")
    return {
      ...state,
      data: event.data,
      status: "ready",
      error: null,
      reference: undefined,
    };
  return {
    ...state,
    data: null,
    status: "error",
    error: event.error,
    reference: event.reference,
  };
}

/**
 * Check a person (BR28): one people search over the board's preview list,
 * then the picked person's level on this board. The board's managers alone
 * may read either, so a refusal turns the whole check off.
 */
export function useBoardCheckPerson(boardId: string, refreshKey: number) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [previewRetry, setPreviewRetry] = useState(0);
  const [denied, setDenied] = useState(false);
  const [selected, setSelected] = useState<{
    user: BoardPreviewUser;
    sequence: number;
  } | null>(null);
  const [preview, setPreview] = useState(emptyPreview);
  const previewSequence = useRef(0);
  const selectionSequence = useRef(0);

  useEffect(() => {
    const trimmed = search.trim();
    const timer = setTimeout(() => setApplied(trimmed), trimmed ? 200 : 0);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useQuery({
    queryKey: boardsKeys.previewUsers(boardId, applied),
    queryFn: ({ signal }) =>
      listBoardPreviewUsers(boardId, {
        limit: SEARCH_PAGE_SIZE,
        offset: 0,
        sortBy: "display_name",
        sortOrder: "asc",
        signal,
        ...(applied ? { search: applied } : {}),
      }),
    enabled: !suspended && !denied,
    staleTime: 0,
  });

  const firstPage = useMemo<InfinitePage<BoardPreviewUser> | null>(() => {
    if (!query.data) return null;
    const p = query.data.pagination;
    return {
      items: query.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [query.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardPreviewUser>> => {
      const page = await listBoardPreviewUsers(boardId, {
        limit: SEARCH_PAGE_SIZE,
        offset,
        sortBy: "display_name",
        sortOrder: "asc",
        signal,
        ...(applied ? { search: applied } : {}),
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [applied, boardId],
  );

  const handleRefresh = useCallback(async () => {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [query]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDenied(true);
      setSelected(null);
      setPreview(emptyPreview);
      recordListDenial(
        client,
        [
          error.status === 404
            ? boardsKeys.previewUsersBoard(boardId)
            : boardsKeys.previewUsersAll,
        ],
        error,
      );
    },
    [boardId, client],
  );

  const list = useInfiniteList<BoardPreviewUser>({
    resetKey: JSON.stringify([boardId, applied]),
    firstPage,
    firstPageError: query.error,
    readAt: readStamp(query),
    getId: getPreviewUserId,
    loadPage: loadMorePage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "People could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    enabled: !suspended && !denied,
  });

  // The search popup has no Refresh button, so a live update reads page 1 in
  // place and never holds the rows behind a notice.
  const refreshRef = useRef(handleRefresh);
  useLayoutEffect(() => {
    refreshRef.current = handleRefresh;
  });
  const lastRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    if (suspended || denied) return;
    void refreshRef.current().catch(() => undefined);
  }, [denied, refreshKey, suspended]);

  const previewKey = selected
    ? JSON.stringify([boardId, selected.user.id, selected.sequence, refreshKey])
    : null;
  useEffect(() => {
    if (!selected || !previewKey || denied) return;
    let active = true;
    const sequence = ++previewSequence.current;
    setPreview((state) =>
      transitionAccessPreview(state, {
        type: "begin",
        key: previewKey,
        sequence,
      }),
    );
    void getBoardAccessPreview(boardId, selected.user.id)
      .then((data) => {
        if (!active) return;
        setPreview((state) =>
          transitionAccessPreview(state, {
            type: "resolve",
            key: previewKey,
            sequence,
            data,
          }),
        );
      })
      .catch((failure: unknown) => {
        if (!active) return;
        const refused = isAccessDenied(failure);
        if (refused) {
          setDenied(true);
          recordListDenial(
            client,
            [
              failure.status === 404
                ? boardsKeys.previewUsersBoard(boardId)
                : boardsKeys.previewUsersAll,
            ],
            failure,
          );
        }
        setPreview((state) =>
          transitionAccessPreview(state, {
            type: "reject",
            key: previewKey,
            sequence,
            error: refused
              ? CHECK_PERSON_UNAVAILABLE
              : "This person's access could not be checked.",
            reference: apiErrorReference(failure),
          }),
        );
      });
    return () => {
      active = false;
    };
  }, [boardId, client, denied, previewKey, previewRetry, selected]);

  const listError = denied
    ? null
    : !firstPage && query.isError
      ? "People could not be loaded."
      : (list.error?.message ?? null);

  return {
    denied: denied || list.accessLost !== null,
    search,
    setSearch: (value: string) => setSearch(value.slice(0, 100)),
    options: denied || list.accessLost ? [] : list.items,
    loading: !denied && !firstPage && query.isPending,
    loadingMore: list.loadingMore,
    error: listError,
    reference:
      !firstPage && query.isError
        ? apiErrorReference(query.error)
        : (list.error?.reference ?? undefined),
    hasMore: denied || list.accessLost ? false : list.hasMore,
    loadMore: () => void list.loadMore(),
    retryList: () => {
      if (!firstPage && query.isError)
        void query.refetch({ cancelRefetch: false });
      else void list.retry();
    },
    selected: selected?.user ?? null,
    choose: (userId: string) => {
      const user =
        list.items.find((item) => item.id === userId) ??
        (selected?.user.id === userId ? selected.user : null);
      setPreview(emptyPreview);
      setSelected(
        user ? { user, sequence: ++selectionSequence.current } : null,
      );
    },
    preview: preview.key === previewKey ? preview : emptyPreview,
    retryPreview: () => setPreviewRetry((value) => value + 1),
  };
}

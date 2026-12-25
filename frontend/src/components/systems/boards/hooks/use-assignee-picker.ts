"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  DEFAULT_OVERLAP,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  readStamp,
  recordListDenial,
} from "@/components/systems/openview/adapters/openview-queries";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import {
  boardPeopleOptions,
  kanbanKeys,
} from "../adapters/board-kanban-queries";
import {
  listBoardPeople,
  type BoardPerson,
} from "../adapters/board-people-api";

const SEARCH_DELAY_MS = 250;
const UNAVAILABLE = "People could not be loaded. Try again.";
const getPersonId = (person: BoardPerson) => person.id;

/**
 * Whom a writer can pick as a card's assignee: the people who can read the
 * board (`GET /boards/{id}/people`), narrowed by search and read in pages of
 * 100. Mounted only while a writer's card sheet is open.
 */
export function useAssigneePicker(boardId: string) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setApplied(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const first = useQuery({
    ...boardPeopleOptions(boardId, applied),
    enabled: !suspended && deniedError === null,
  });

  const firstPage = useMemo<InfinitePage<BoardPerson> | null>(() => {
    if (!first.data) return null;
    const p = first.data.pagination;
    return {
      items: first.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [first.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardPerson>> => {
      const page = await listBoardPeople(boardId, {
        offset,
        search: applied,
        signal,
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
    const result = await first.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [first]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDeniedError(error);
      recordListDenial(
        client,
        [
          error.status === 404
            ? kanbanKeys.peopleBoard(boardId)
            : kanbanKeys.peopleAll,
        ],
        error,
      );
    },
    [boardId, client],
  );

  const list = useInfiniteList<BoardPerson>({
    resetKey: JSON.stringify([boardId, applied]),
    firstPage,
    firstPageError: first.error ?? deniedError,
    readAt: readStamp(first),
    getId: getPersonId,
    loadPage: loadMorePage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: UNAVAILABLE,
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    enabled: !suspended && deniedError === null,
  });

  const activeError = deniedError ?? list.accessLost ?? first.error;
  const denied =
    deniedError !== null ||
    list.accessLost !== null ||
    (activeError instanceof ApiError && isAccessLossStatus(activeError.status));

  return {
    people: denied ? [] : list.items,
    search,
    setSearch: (value: string) => setSearch(value.slice(0, 100)),
    loading: !denied && !firstPage && first.isPending,
    error:
      denied || (!firstPage && first.isError) || list.error
        ? UNAVAILABLE
        : undefined,
    reference:
      denied || (!firstPage && first.isError)
        ? apiErrorReference(activeError)
        : (list.error?.reference ?? undefined),
    retry: () => {
      if (denied || (!firstPage && first.isError)) {
        setDeniedError(null);
        void first.refetch({ cancelRefetch: false });
      } else {
        void list.retry();
      }
    },
    hasMore: denied ? false : list.hasMore,
    loadMore: () => void list.loadMore(),
    loadingMore: list.loadingMore,
  };
}

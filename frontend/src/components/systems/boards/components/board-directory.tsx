"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Route } from "next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, FolderKanban, Plus } from "lucide-react";
import { departmentNavigationOptions } from "@/components/department-navigation";
import { isRefusal } from "@/components/department-navigation-model";
import { boardsNavigationKey } from "@/components/boards-navigation-model";
import { PageHeader } from "@/components/page-header";
import { DepartmentMark } from "@/components/systems/shared/components/department-mark";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import {
  registerWorkspaceSessionClear,
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  clearsFiltersProps,
} from "../../shared/components/filter-bar";
import {
  listBoards,
  type BoardManagementBoard,
  type BoardScope,
} from "../adapters/board-management-api";
import {
  boardDirectoryOptions,
  boardsKeys,
  boardsNavigationOptions,
} from "../adapters/boards-queries";
import {
  announcementsHref,
  companyBoardHref,
  projectBoardHref,
} from "@/components/boards-navigation-model";
import { tintRowClassName } from "@/components/systems/shared/components/row-open-button";
import { cn } from "@/lib/utils";
import { BoardLevelChip } from "./board-page-header";
import { DirectoryRowsSkeleton } from "./board-loading-skeletons";
import { BoardEmpty } from "./ui";

const KIND_WORDS: Record<BoardScope, string> = {
  company: "Company",
  department: "Department",
  project: "Project",
};

const STATUS_OPTIONS = [
  { id: "active", label: "Active" },
  { id: "archived", label: "Archived" },
] as const;

const SEARCH_DELAY_MS = 250;
const desktopQuery = "(min-width: 80rem)";
function subscribeDesktop(notify: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

type SavedDirectoryState = {
  userId: string;
  organizationId: string | null;
  scope: string;
  scrollTop: number;
};

const savedDirectoryStates = new Map<string, SavedDirectoryState>();
const registeredClearUsers = new Set<string>();

function savedDirectoryKey(userId: string, organizationId: string | null) {
  return `${encodeURIComponent(userId)}.${encodeURIComponent(organizationId ?? "")}`;
}

function ensureDirectoryClear(userId: string) {
  if (!userId || registeredClearUsers.has(userId)) return;
  registeredClearUsers.add(userId);
  const unregister = registerWorkspaceSessionClear(userId, () => {
    for (const [key, entry] of savedDirectoryStates) {
      if (entry.userId === userId) savedDirectoryStates.delete(key);
    }
    registeredClearUsers.delete(userId);
    unregister();
  });
}

const getBoardId = (board: BoardManagementBoard) => board.id;

/** The empty list's words for each reason it is empty (BR15). */
export function boardDirectoryEmptyCopy(
  status: "active" | "archived",
  search: string,
): { title: string; description: string } {
  if (search)
    return {
      title: "No boards match",
      description: "Change the search to see more boards.",
    };
  return status === "archived"
    ? {
        title: "No archived boards",
        description: "Admins archive a board when its work ends.",
      }
    : {
        title: "No boards yet",
        description: "Ask an administrator for access to a board.",
      };
}

function DirectoryListRows({
  boards,
  departmentIndex,
  scrollElement,
  focusBoardId,
  onSaveScroll,
}: {
  boards: readonly BoardManagementBoard[];
  departmentIndex: ReadonlyMap<string, number>;
  scrollElement: HTMLElement | null;
  focusBoardId: string | null;
  onSaveScroll: () => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: boards,
    getId: getBoardId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 44,
    retainedIds: [focusBoardId],
  });

  useEffect(() => {
    if (!focusBoardId) return;
    listRef.current
      ?.querySelector<HTMLElement>(
        `[data-board-row-id="${CSS.escape(focusBoardId)}"] a`,
      )
      ?.focus();
  }, [focusBoardId, boards]);

  return (
    <ul
      ref={listRef}
      aria-label="All boards"
      className={cn(
        "min-w-0",
        windowRows.virtualized ? "relative" : "divide-y",
      )}
      style={
        windowRows.virtualized ? { height: windowRows.totalSize } : undefined
      }
      {...windowRows.focusProps}
    >
      {windowRows.virtualItems.map((item) => {
        const board = boards[item.index]!;
        const index = board.departmentId
          ? departmentIndex.get(board.departmentId)
          : undefined;
        return (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-board-row-id={board.id}
            style={
              windowRows.virtualized
                ? {
                    transform: `translateY(${item.start - windowRows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              "w-full min-w-0",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 border-b",
            )}
          >
            <GuardedWorkspaceLink
              href={
                (board.scope === "company"
                  ? companyBoardHref
                  : board.scope === "department" && board.departmentId
                    ? announcementsHref(board.departmentId)
                    : projectBoardHref(board.id)) as Route
              }
              onClick={onSaveScroll}
              className={cn(
                tintRowClassName,
                "focus-visible:outline-ring flex min-h-11 items-center gap-3 px-3 text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 xl:min-h-10",
              )}
            >
              <span className="text-muted-foreground grid size-4 shrink-0 place-items-center">
                {board.scope === "department" ? (
                  index === undefined ? null : (
                    <DepartmentMark departmentIndex={index} />
                  )
                ) : board.scope === "company" ? (
                  <Building2 aria-hidden="true" className="size-4" />
                ) : (
                  <FolderKanban aria-hidden="true" className="size-4" />
                )}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {board.scope === "company" ? "Company" : board.name}
              </span>
              <span className="text-muted-foreground shrink-0">
                {KIND_WORDS[board.scope]}
              </span>
              <BoardLevelChip level={board.level} />
            </GuardedWorkspaceLink>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * All boards (BR3): every board the person reads, Active or Archived, with
 * a search. Rows are one line: the department's mark or the kind's glyph,
 * the name, the kind, and the person's level.
 */
export function BoardDirectory({
  isAdmin,
  onCreate,
}: {
  isAdmin: boolean;
  onCreate: () => void;
}) {
  const searchId = useId();
  const client = useQueryClient();
  const userId = useVerifiedWorkspaceUserId();
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const suspended = useWorkspaceInteractionSuspended();
  const desktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(desktopQuery).matches,
    () => true,
  );
  const [status, setStatus] = useState<"active" | "archived">("active");
  const [statusOpen, setStatusOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  const [focusBoardId, setFocusBoardId] = useState<string | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLElement | null>(null);
  const restoredScopeRef = useRef<string | null>(null);

  useEffect(() => {
    ensureDirectoryClear(userId);
  }, [userId]);

  useLayoutEffect(() => {
    searchRef.current = document.getElementById(searchId);
  }, [searchId]);

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(draft.trim().slice(0, 100)),
      SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [draft]);

  // Active boards without a search are the list the sidebar already holds.
  const firstPageNav = status === "active" && !search;
  const resetKey = JSON.stringify([userId, organizationId, status, search]);
  const scrollElement = desktop ? container : null;

  const navigation = useQuery({
    ...boardsNavigationOptions(),
    enabled: firstPageNav && !suspended && deniedError === null,
  });
  const filtered = useQuery({
    ...boardDirectoryOptions(status, search),
    enabled: !firstPageNav && !suspended && deniedError === null,
  });
  const read = firstPageNav ? navigation : filtered;
  const readKey = useMemo(
    () =>
      firstPageNav
        ? boardsNavigationKey()
        : boardsKeys.directory(status, search),
    [firstPageNav, search, status],
  );

  const firstPage = useMemo<InfinitePage<BoardManagementBoard> | null>(() => {
    if (!read.data) return null;
    const p = read.data.pagination;
    return {
      items: read.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [read.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardManagementBoard>> => {
      const next = await listBoards({
        status,
        limit: FULL_PAGE_SIZE,
        offset,
        signal,
        ...(search ? { search } : {}),
      });
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [search, status],
  );

  const handleRefresh = useCallback(async () => {
    const result = await read.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [read]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      setDeniedError(error);
      savedDirectoryStates.delete(savedDirectoryKey(userId, organizationId));
      recordListDenial(
        client,
        error.status === 404
          ? [readKey]
          : [boardsKeys.directoryAll, boardsNavigationKey()],
        error,
      );
    },
    [client, organizationId, readKey, userId],
  );

  const list = useInfiniteList<BoardManagementBoard>({
    resetKey,
    firstPage,
    firstPageError: read.error ?? deniedError,
    readAt: readStamp(read),
    getId: getBoardId,
    loadPage: loadMorePage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More boards could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: (id) => setFocusBoardId(id),
    focusTopRef: searchRef,
  });

  // Restore scroll position saved in memory when coming Back from a board.
  useEffect(() => {
    if (!firstPage || restoredScopeRef.current === resetKey) return;
    restoredScopeRef.current = resetKey;
    const saved = savedDirectoryStates.get(
      savedDirectoryKey(userId, organizationId),
    );
    if (!saved || saved.scope !== resetKey) return;
    savedDirectoryStates.delete(savedDirectoryKey(userId, organizationId));
    if (scrollElement)
      scrollElement.scrollTo({ top: saved.scrollTop, behavior: "instant" });
    else window.scrollTo({ top: saved.scrollTop, behavior: "instant" });
  }, [firstPage, organizationId, resetKey, scrollElement, userId]);

  const saveScroll = useCallback(() => {
    if (!userId || !registeredClearUsers.has(userId)) return;
    const scrollTop = scrollElement ? scrollElement.scrollTop : window.scrollY;
    savedDirectoryStates.set(savedDirectoryKey(userId, organizationId), {
      userId,
      organizationId,
      scope: resetKey,
      scrollTop,
    });
  }, [organizationId, resetKey, scrollElement, userId]);

  const notifyRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" && event.entity === "boards")
        ) {
          void notifyRef.current({ ownable: event.type === "invalidate" });
        }
      },
      () => {
        if (!subscribing) void notifyRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);

  const departments = useQuery({
    ...departmentNavigationOptions(),
    enabled: false,
  });
  const departmentIndex = new Map(
    (isRefusal(departments.error) ? [] : (departments.data?.items ?? [])).map(
      (entry, index) => [entry.id, index],
    ),
  );
  const activeError = deniedError ?? read.error;
  const denied =
    deniedError !== null ||
    list.accessLost !== null ||
    (activeError instanceof ApiError && isAccessLossStatus(activeError.status));
  const boards: readonly BoardManagementBoard[] = denied ? [] : list.items;
  const empty = boardDirectoryEmptyCopy(status, search);
  const handleRetryInitial = () => {
    setDeniedError(null);
    void read.refetch({ cancelRefetch: false });
  };

  return (
    <div className="slim-ui flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
      <PageHeader
        className="mb-3 shrink-0"
        title="All boards"
        description={
          <span className="max-sm:hidden">Every board you can read.</span>
        }
        actions={
          isAdmin ? (
            <Button onClick={onCreate}>
              <Plus aria-hidden="true" />
              New project board
            </Button>
          ) : null
        }
      />
      <FilterBar
        label="Search boards controls"
        search={{
          id: searchId,
          label: "Search boards",
          placeholder: "Search boards",
          maxLength: 100,
          value: draft,
          onChange: setDraft,
        }}
        addFilter={null}
        onClearAll={
          status === "archived" && draft.trim() !== ""
            ? () => {
                setStatusOpen(false);
                setStatus("active");
                setDraft("");
                setSearch("");
              }
            : null
        }
      >
        <FilterChip
          label="Status"
          summary={status === "archived" ? "Archived" : "Active"}
          active={status === "archived"}
          open={statusOpen}
          onOpenChange={setStatusOpen}
          onRemove={
            status === "archived"
              ? () => {
                  setStatusOpen(false);
                  setStatus("active");
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix="board-directory-status"
            mode="single"
            availableHeight
            ariaLabel="Status"
            selectedIds={[status]}
            options={STATUS_OPTIONS}
            onSelect={(optionId) => {
              if (optionId === "active" || optionId === "archived")
                setStatus(optionId);
            }}
          />
        </FilterChip>
      </FilterBar>
      <LoadingRegion
        loading={!denied && !firstPage && read.isPending}
        label="Loading boards…"
        className="flex min-w-0 flex-col *:flex *:min-w-0 *:flex-col *:gap-3 xl:min-h-0 xl:flex-1 xl:*:min-h-0 xl:*:flex-1"
        skeleton={<DirectoryRowsSkeleton />}
      >
        {denied || (!firstPage && read.isError) ? (
          <ReadError
            message="Boards could not be loaded."
            reference={apiErrorReference(list.accessLost ?? activeError)}
            onRetry={handleRetryInitial}
          />
        ) : boards.length === 0 ? (
          <BoardEmpty
            title={empty.title}
            description={empty.description}
            icon={<FolderKanban aria-hidden="true" />}
          >
            {search ? (
              <Button
                variant="outline"
                {...clearsFiltersProps}
                onClick={() => {
                  setStatusOpen(false);
                  setDraft("");
                  setSearch("");
                  document.getElementById(searchId)?.focus();
                }}
              >
                Clear search
              </Button>
            ) : null}
          </BoardEmpty>
        ) : (
          <div
            ref={setContainer}
            className="border-card-edge bg-card text-card-foreground shadow-card rounded-container relative min-w-0 overflow-y-auto overscroll-auto border xl:min-h-0 xl:flex-initial"
          >
            {list.hasUpdates ? (
              <InfiniteListUpdates onRefresh={() => void list.refresh()} />
            ) : null}
            <DirectoryListRows
              boards={boards}
              departmentIndex={departmentIndex}
              scrollElement={scrollElement}
              focusBoardId={focusBoardId}
              onSaveScroll={saveScroll}
            />
            <InfiniteListEnd
              hasMore={list.hasMore}
              loadingMore={list.loadingMore}
              error={list.error}
              loadedPages={list.loadedPages}
              itemCount={boards.length}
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
            />
            <InfiniteListFooter
              total={list.total}
              totalIsCapped={list.totalIsCapped}
              one="board"
              many="boards"
              showBackToTop={list.showBackToTop}
              onBackToTop={list.backToTop}
              className="sticky bottom-0 z-10"
            />
          </div>
        )}
      </LoadingRegion>
    </div>
  );
}

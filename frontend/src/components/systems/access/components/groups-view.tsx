"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  DataTableCard,
  DataTableHeader,
  type DataTableColumn,
} from "@/components/ui/data-table";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";

import { accessKeys, groupListOptions } from "../adapters/access-queries";
import {
  getAccessGroup,
  listAccessGroups,
  type AccessGroup,
} from "../state/api";
import {
  defaultGroupFilters,
  groupFiltersFromParams,
  groupRows,
  strongestLevel,
  summaryLabel,
  type GroupFilters,
  type GroupGapFilter,
  type GroupRow,
  type GroupSort,
} from "../helpers/groups";
import { AccessHeaderActions } from "./access-header-actions";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
} from "../../shared/components/filter-bar";
import { GroupsTableSkeleton } from "./table-skeleton";
import { CreateGroupDialog, hasKeptNewGroup } from "./create-group-dialog";
import { DepartmentMark } from "@/components/systems/shared/components/department-mark";
import { AccessLevelBadge } from "./access-level-badge";
import type { GroupEditorTab } from "./group-editor";
import { GroupPanel } from "./group-panel";
import { ReadError } from "@/components/ui/read-error";
import { orderedDepartments, useDepartmentOrder } from "./people-row-parts";
import {
  openRowClassName,
  RowOpenButton,
  tintRowClassName,
} from "../../shared/components/row-open-button";
import { apiErrorReference } from "@/lib/api-errors";

const sortOptions: readonly { value: GroupSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "members", label: "Most members" },
  { value: "newest", label: "Newest first" },
];

const gapOptions: readonly { value: GroupGapFilter; label: string }[] = [
  { value: "all", label: "Any group" },
  { value: "no-access", label: "Without access" },
  { value: "no-members", label: "Without members" },
];

/** A reach cell shows at most this many department marks, like People. */
const MARKS_SHOWN = 4;

const editorTabs: readonly GroupEditorTab[] = ["details", "members", "access"];

function editorTabFrom(value: string | null): GroupEditorTab | null {
  return editorTabs.find((tab) => tab === value) ?? null;
}

const mdQuery = "(min-width: 48rem)";
const fullQuery = "(min-width: 80rem)";
function subscribeQuery(media: string) {
  return (notify: () => void) => {
    const query = window.matchMedia(media);
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  };
}
const subscribeMd = subscribeQuery(mdQuery);
const subscribeFull = subscribeQuery(fullQuery);

const getGroupId = (group: AccessGroup) => group.id;
const getGroupRowId = (row: GroupRow) => row.group.id;

function matchesGroupFilter(group: AccessGroup, filter: GroupGapFilter) {
  if (filter === "no-access") return group.access.length === 0;
  if (filter === "no-members") return group.member_ids.length === 0;
  return true;
}

/**
 * Replace the `group` and `tab` parameters without a navigation or a history
 * entry. A link may name the tab a group opens on (`tab=members`).
 */
function replaceGroupParam(groupId: string | null) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", "groups");
  url.searchParams.delete("tab");
  if (groupId) url.searchParams.set("group", groupId);
  else url.searchParams.delete("group");
  // Next syncs useSearchParams only for calls without its own history state.
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

/**
 * Keep the gap filter in the URL, so a removed chip stays removed after a
 * reload and an Overview link's filter can be cleared.
 */
function replaceGapParam(filter: GroupGapFilter) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", "groups");
  if (filter === "all") url.searchParams.delete("filter");
  else url.searchParams.set("filter", filter);
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

function memberCount(count: number) {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

/**
 * Departments a group reaches, in the Access row grammar People uses: at
 * most four marks, a count, and the strongest level as one chip, on one
 * line. Screen readers hear every department with its level; the sheet's
 * Access tab keeps the full list.
 */
function Reach({
  row,
  position,
}: {
  row: GroupRow;
  position: (id: string) => number | null;
}) {
  if (!row.reach.length)
    return <span className="text-muted-foreground">No access</span>;
  const strongest = strongestLevel(row.reach);
  const count = `${row.reach.length} ${row.reach.length === 1 ? "department" : "departments"}`;
  const names = row.reach.map(summaryLabel).join(", ");
  const marks = orderedDepartments(
    row.reach.map((item) => ({ id: item.departmentId, name: item.name })),
    position,
  ).slice(0, MARKS_SHOWN);
  return (
    <span className="flex min-w-0 items-center overflow-hidden" title={names}>
      <span
        aria-hidden="true"
        className="flex min-w-0 items-center gap-2 whitespace-nowrap"
      >
        <span className="inline-flex shrink-0 items-center gap-1">
          {marks.map((department) =>
            department.index === null ? null : (
              <DepartmentMark
                key={department.id}
                departmentIndex={department.index}
              />
            ),
          )}
        </span>
        <span className="text-muted-foreground min-w-0 truncate tabular-nums">
          {count}
        </span>
        {strongest ? <AccessLevelBadge level={strongest} /> : null}
      </span>
      <span className="sr-only">
        {count}: {names}
      </span>
    </span>
  );
}

function GroupsDesktopTable({
  columns,
  rows,
  total,
  totalIsCapped,
  selectedId,
  pendingFocusId,
  scrollElement,
  scrollToIndexRef,
}: {
  columns: readonly DataTableColumn<GroupRow>[];
  rows: readonly GroupRow[];
  total: number | null;
  totalIsCapped: boolean;
  selectedId: string | null;
  pendingFocusId: string | null;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getGroupRowId,
    scrollElement,
    containerRef: bodyRef,
    rowSelector: "tr[data-index]",
    initialEstimate: 40,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
  });

  return (
    <table
      data-slot="table"
      aria-label="Groups"
      aria-rowcount={
        windowRows.virtualized
          ? totalIsCapped
            ? -1
            : (total ?? rows.length) + 1
          : undefined
      }
      className="w-full table-fixed caption-bottom text-sm"
      {...windowRows.focusProps}
    >
      <DataTableHeader columns={columns} />
      <TableBody ref={bodyRef}>
        {windowRows.virtualItems.map((item, position) => {
          const gap = windowRows.gapBefore(position);
          const row = rows[item.index]!;
          return (
            <Fragment key={item.key}>
              {gap > 0 ? (
                <tr
                  aria-hidden="true"
                  role="presentation"
                  data-spacer="true"
                  className="border-0"
                >
                  <td
                    colSpan={columns.length}
                    className="p-0"
                    style={{ height: gap }}
                  />
                </tr>
              ) : null}
              <TableRow
                ref={windowRows.measureElement}
                data-index={item.index}
                aria-rowindex={
                  windowRows.virtualized ? item.index + 2 : undefined
                }
                data-state={
                  row.group.id === selectedId ? "selected" : undefined
                }
                className={cn(
                  openRowClassName,
                  tintRowClassName,
                  "h-10 scroll-mb-16 xl:scroll-mb-0",
                )}
              >
                {columns.map((column) => (
                  <TableCell
                    key={column.id}
                    className="h-10 overflow-hidden px-3 py-0 align-middle whitespace-nowrap"
                  >
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            </Fragment>
          );
        })}
        {windowRows.trailing > 0 ? (
          <tr
            aria-hidden="true"
            role="presentation"
            data-spacer="true"
            className="border-0"
          >
            <td
              colSpan={columns.length}
              className="p-0"
              style={{ height: windowRows.trailing }}
            />
          </tr>
        ) : null}
      </TableBody>
    </table>
  );
}

function GroupsMobileList({
  rows,
  selectedId,
  pendingFocusId,
  position,
  scrollElement,
  scrollToIndexRef,
  onOpen,
}: {
  rows: readonly GroupRow[];
  selectedId: string | null;
  pendingFocusId: string | null;
  position: (id: string) => number | null;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onOpen: (groupId: string) => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getGroupRowId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 56,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
  });

  return (
    <ul
      ref={listRef}
      aria-label="Groups"
      className={cn(
        "min-w-0",
        windowRows.virtualized ? "relative" : "divide-border divide-y",
      )}
      style={
        windowRows.virtualized ? { height: windowRows.totalSize } : undefined
      }
      {...windowRows.focusProps}
    >
      {windowRows.virtualItems.map((item) => {
        const row = rows[item.index]!;
        return (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-state={row.group.id === selectedId ? "selected" : undefined}
            style={
              windowRows.virtualized
                ? {
                    transform: `translateY(${item.start - windowRows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              openRowClassName,
              tintRowClassName,
              "flex min-h-14 w-full min-w-0 scroll-mb-16 items-center justify-between gap-3 px-3 py-2 xl:scroll-mb-0",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 border-b",
            )}
          >
            <span data-group-id={row.group.id} className="contents">
              <RowOpenButton
                title={row.group.name}
                label={`Manage ${row.group.name}`}
                subtitle={<Reach row={row} position={position} />}
                onOpen={() => onOpen(row.group.id)}
              />
            </span>
            <span className="text-muted-foreground shrink-0 text-sm tabular-nums">
              {memberCount(row.group.member_ids.length)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The Groups tab. Administrators see and change every group; a department
 * manager sees only the groups whose access stays inside departments they
 * manage, and changes their members only (D13, D14).
 */
export function GroupsView({ mode }: { mode: "admin" | "manager" }) {
  const admin = mode === "admin";
  const searchId = useId();
  const searchParams = useSearchParams();
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  // Marks follow the whole department catalog, which administrators read.
  const position = useDepartmentOrder(admin);
  const [filters, setFilters] = useState<GroupFilters>(() =>
    groupFiltersFromParams(searchParams),
  );
  const [showOpen, setShowOpen] = useState(false);
  const signedInId = useVerifiedWorkspaceUserId();
  // A new group's unsaved form in the journal opens again on return, unless
  // the link opens a group.
  const [createOpen, setCreateOpen] = useState(
    () => admin && !searchParams.get("group") && hasKeptNewGroup(signedInId),
  );
  const [openTab, setOpenTab] = useState<GroupEditorTab | null>(null);
  const [appliedSearch, setAppliedSearch] = useState(filters.query.trim());
  const md = useSyncExternalStore(
    subscribeMd,
    () => window.matchMedia(mdQuery).matches,
    () => true,
  );
  const full = useSyncExternalStore(
    subscribeFull,
    () => window.matchMedia(fullQuery).matches,
    () => false,
  );
  useEffect(() => {
    const timer = setTimeout(() => setAppliedSearch(filters.query.trim()), 300);
    return () => clearTimeout(timer);
  }, [filters.query]);
  const request = useMemo(
    () => ({
      limit: FULL_PAGE_SIZE,
      offset: 0,
      search: appliedSearch,
      sort_by:
        filters.sort === "members"
          ? ("member_count" as const)
          : filters.sort === "newest"
            ? ("created_at" as const)
            : ("name" as const),
      sort_order:
        filters.sort === "name" ? ("asc" as const) : ("desc" as const),
      ...(filters.filter === "no-access" ? { without_access: true } : {}),
      ...(filters.filter === "no-members" ? { without_members: true } : {}),
    }),
    [appliedSearch, filters.filter, filters.sort],
  );
  const resetKey = useMemo(
    () => JSON.stringify({ ...request, limit: undefined, offset: undefined }),
    [request],
  );
  const groups = useQuery({
    ...groupListOptions("exclude", request),
    enabled: !suspended,
  });

  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const deletedNextIdRef = useRef<string | null>(null);
  const closingIdRef = useRef<string | null>(null);
  const resetKeyRef = useRef(resetKey);
  const selectedId = searchParams.get("group");
  const selectedIdRef = useRef(selectedId);
  useLayoutEffect(() => {
    resetKeyRef.current = resetKey;
    selectedIdRef.current = selectedId;
  });
  const [desktopContainer, setDesktopContainer] = useState<HTMLElement | null>(
    null,
  );
  const [frameScrollElement, setFrameScrollElement] =
    useState<HTMLElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  useLayoutEffect(() => {
    searchInputRef.current = document.getElementById(searchId);
    const frame = rootRef.current?.closest<HTMLElement>(".access-ui") ?? null;
    setFrameScrollElement(frame);
  }, [searchId]);
  const scrollElement = full ? desktopContainer : frameScrollElement;

  const firstPage = useMemo<InfinitePage<AccessGroup> | null>(() => {
    if (!groups.data) return null;
    return {
      items: groups.data.items,
      hasMore: groups.data.pagination.has_more,
      nextOffset: groups.data.pagination.offset + groups.data.pagination.count,
      total: groups.data.pagination.total,
      totalIsCapped: groups.data.pagination.total_is_capped,
    };
  }, [groups.data]);
  const readAt = readStamp(groups);

  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AccessGroup>> => {
      const next = await listAccessGroups({
        ...request,
        deleted: "exclude",
        offset,
        signal,
      });
      return {
        items: next.items,
        hasMore: next.pagination.has_more,
        nextOffset: next.pagination.offset + next.pagination.count,
        total: next.pagination.total,
        totalIsCapped: next.pagination.total_is_capped,
      };
    },
    [request],
  );

  const refreshFirstPage = useCallback(async () => {
    const result = await groups.refetch();
    if (result.isError) throw result.error;
  }, [groups]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(client, [accessKeys.groups], error);
    },
    [client],
  );

  const handleFocusItem = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);

  const list = useInfiniteList({
    resetKey,
    firstPage,
    firstPageError: groups.error,
    readAt,
    getId: getGroupId,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More groups could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: searchInputRef,
  });

  // Subscribe to live group, membership, access, and department updates.
  const notifyUpdateRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyUpdateRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" &&
            (event.entity === "groups" ||
              event.entity === "group_members" ||
              event.entity === "group_access" ||
              event.entity === "departments"))
        ) {
          void notifyUpdateRef.current({
            ownable: event.type === "invalidate",
          });
        }
      },
      () => {
        if (!subscribing) void notifyUpdateRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);

  const rows = useMemo(
    () => (firstPage !== null ? groupRows(list.items) : null),
    [firstPage, list.items],
  );
  const linkedTab = editorTabFrom(searchParams.get("tab"));
  const selectedRead = useQuery({
    queryKey: ["access", "groups", "detail", selectedId],
    queryFn: ({ signal }) => getAccessGroup(selectedId ?? "", { signal }),
    enabled:
      Boolean(selectedId) &&
      !suspended &&
      !list.accessLost &&
      !rows?.some((row) => row.group.id === selectedId),
  });
  const selectedDenial =
    selectedRead.error instanceof ApiError &&
    [401, 403].includes(selectedRead.error.status)
      ? selectedRead.error
      : null;
  useEffect(() => {
    if (selectedDenial)
      recordListDenial(client, [accessKeys.groups], selectedDenial);
  }, [client, selectedDenial]);

  const accessLossError = list.accessLost ?? selectedDenial;
  const denied = Boolean(accessLossError);
  const listNarrowed = filters.filter !== "all" || appliedSearch !== "";
  const allGroups = useQuery({
    ...groupListOptions("exclude", { limit: 1, offset: 0, search: "" }),
    enabled: listNarrowed && !suspended && !denied,
  });
  const groupTotal = denied
    ? undefined
    : listNarrowed
      ? allGroups.data?.pagination.total
      : (list.total ?? groups.data?.pagination.total);
  const selected = denied
    ? null
    : (rows?.find((row) => row.group.id === selectedId) ??
      (selectedRead.data
        ? (groupRows([selectedRead.data.data])[0] ?? null)
        : null));
  const failed = !denied && groups.isError && list.items.length === 0;
  const loading = !denied && !failed && rows === null;
  useEffect(() => {
    if (
      selectedRead.error instanceof ApiError &&
      selectedRead.error.status === 404 &&
      !isAccessLossStatus(
        groups.error instanceof ApiError ? groups.error.status : 0,
      )
    )
      replaceGroupParam(null);
  }, [groups.error, selectedRead.error]);

  // Move focus only after React renders the target row.
  useEffect(() => {
    if (!pendingFocusId || !rows || selectedId !== null) return;
    const button = rootRef.current?.querySelector<HTMLElement>(
      `[data-group-id="${CSS.escape(pendingFocusId)}"] button`,
    );
    if (!button) return;
    button.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, rows, selectedId]);

  function changeFilters(patch: Partial<GroupFilters>) {
    setFilters((current) => ({ ...current, ...patch }));
    if (patch.filter) replaceGapParam(patch.filter);
  }

  const openGroup = useCallback(
    (groupId: string, tab: GroupEditorTab | null = null) => {
      setOpenTab(tab);
      replaceGroupParam(groupId);
    },
    [],
  );

  const handleGroupChanged = useCallback(
    (updated: AccessGroup) => {
      const key = resetKeyRef.current;
      if (matchesGroupFilter(updated, filters.filter)) {
        list.patchItem(updated.id, () => updated, key);
      } else {
        list.removeItem(updated.id, key);
      }
    },
    [filters.filter, list],
  );

  const handleGroupDeleted = useCallback(
    (groupId: string) => {
      const index = list.items.findIndex((item) => item.id === groupId);
      const nextId =
        index >= 0
          ? (list.items[index + 1]?.id ?? list.items[index - 1]?.id ?? null)
          : null;
      deletedNextIdRef.current = nextId;
      if (nextId) setPendingFocusId(nextId);
      list.removeItem(groupId, resetKeyRef.current);
    },
    [list],
  );

  const handleClose = useCallback(() => {
    closingIdRef.current = selectedIdRef.current;
    setOpenTab(null);
    replaceGroupParam(null);
  }, []);

  const getCloseFocusTarget = useCallback(
    (wasDeleted: boolean): HTMLElement | true => {
      const targetId = wasDeleted
        ? deletedNextIdRef.current
        : closingIdRef.current;
      deletedNextIdRef.current = null;
      closingIdRef.current = null;
      if (targetId) {
        const button = rootRef.current?.querySelector<HTMLElement>(
          `[data-group-id="${CSS.escape(targetId)}"] button`,
        );
        if (button) return button;
      }
      return document.getElementById(searchId) ?? true;
    },
    [searchId],
  );

  const visibleRows = denied ? [] : (rows ?? []);
  const narrowed = filters.filter !== "all" || filters.query.trim() !== "";
  const showActive = filters.filter !== "all";
  const showSummary = showActive
    ? (gapOptions.find((item) => item.value === filters.filter)?.label ?? "Any")
    : "Any";
  const clearableCount = (showActive ? 1 : 0) + (filters.query.trim() ? 1 : 0);

  // Description shows only when a loaded group has one.
  const described = visibleRows.some((row) => row.group.description.trim());
  const columns: DataTableColumn<GroupRow>[] = [
    {
      id: "name",
      header: "Name",
      // Without Description, Name keeps a fixed share and Departments
      // reached takes the rest.
      width: described ? undefined : "w-[28%]",
      cell: (row) => (
        <span data-group-id={row.group.id} className="contents">
          <RowOpenButton
            title={row.group.name}
            label={`Manage ${row.group.name}`}
            inline
            onOpen={() => openGroup(row.group.id)}
          />
        </span>
      ),
    },
    ...(described
      ? [
          {
            id: "description",
            header: "Description",
            width: "w-[30%]",
            cell: (row: GroupRow) =>
              row.group.description ? (
                <span
                  className="text-muted-foreground block truncate"
                  title={row.group.description}
                >
                  {row.group.description}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">No description</span>
                </span>
              ),
          },
        ]
      : []),
    {
      id: "members",
      header: "Members",
      width: "w-28",
      cell: (row) => (
        <span className="tabular-nums">{row.group.member_ids.length}</span>
      ),
    },
    {
      id: "departments",
      header: "Departments reached",
      width: described ? "w-72" : undefined,
      cell: (row) => <Reach row={row} position={position} />,
    },
  ];

  if (denied)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>You cannot see groups</EmptyTitle>
          <EmptyDescription>
            Administrators and department managers can see groups. Ask an
            administrator if you need to change one.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  if (failed)
    return (
      <ReadError
        className="max-w-lg"
        message="Groups could not be loaded."
        reference={apiErrorReference(groups.error)}
        onRetry={() => {
          if (groups.isError) void groups.refetch();
        }}
      />
    );

  const listEnd = (
    <InfiniteListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      itemCount={visibleRows.length}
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
  );

  return (
    <div ref={rootRef} className="access-fill flex min-w-0 flex-col gap-3">
      <h2 className="sr-only">Group list</h2>
      <AccessHeaderActions>
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {groupTotal === undefined
            ? " "
            : `${groupTotal} ${groupTotal === 1 ? "group" : "groups"}`}
        </p>
        {admin && rows !== null ? (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden="true" />
            Create group
          </Button>
        ) : null}
      </AccessHeaderActions>
      <FilterBar
        label="Search groups controls"
        search={{
          id: searchId,
          label: "Search groups",
          placeholder: "Name or department",
          value: filters.query,
          onChange: (query) => changeFilters({ query }),
        }}
        onClearAll={
          clearableCount > 1
            ? () => {
                setShowOpen(false);
                changeFilters({ query: "", filter: "all" });
              }
            : null
        }
        sort={{
          value: filters.sort,
          options: sortOptions,
          onChange: (sort) => changeFilters({ sort }),
        }}
      >
        <FilterChip
          label="Show"
          summary={showSummary}
          active={showActive}
          open={showOpen}
          onOpenChange={setShowOpen}
          onRemove={
            showActive
              ? () => {
                  setShowOpen(false);
                  changeFilters({ filter: "all" });
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix="groups-gap"
            mode="single"
            availableHeight
            ariaLabel="Show"
            selectedIds={[filters.filter]}
            options={gapOptions.map((option) => ({
              id: option.value,
              label: option.label,
            }))}
            onSelect={(optionId) => {
              const next = gapOptions.find(
                (option) => option.value === optionId,
              );
              if (next) changeFilters({ filter: next.value });
            }}
          />
        </FilterChip>
      </FilterBar>

      <LoadingRegion
        loading={loading}
        label="Loading groups…"
        skeleton={<GroupsTableSkeleton columns={columns} />}
        className="access-fill"
      >
        {visibleRows.length === 0 ? (
          <Empty className="min-h-64 border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                {narrowed ? <Search /> : <UsersRound />}
              </EmptyMedia>
              <EmptyTitle>
                {narrowed
                  ? "No groups match"
                  : admin
                    ? "No groups yet"
                    : "No groups to manage"}
              </EmptyTitle>
              <EmptyDescription>
                {narrowed
                  ? "Change the search or filters to see more groups."
                  : admin
                    ? "Create a group, choose its access, and add people to it."
                    : "You can change the members of a group when all of its access is in departments you manage."}
              </EmptyDescription>
            </EmptyHeader>
            {narrowed || admin ? (
              <EmptyContent>
                {narrowed ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setFilters(defaultGroupFilters);
                      replaceGapParam("all");
                    }}
                  >
                    Clear search and filters
                  </Button>
                ) : (
                  <Button onClick={() => setCreateOpen(true)}>
                    <Plus aria-hidden="true" />
                    Create group
                  </Button>
                )}
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <DataTableCard className="access-fill overflow-clip">
            {list.hasUpdates ? (
              <InfiniteListUpdates onRefresh={() => void list.refresh()} />
            ) : null}
            {md ? (
              <div className="access-fill access-scroll-table">
                <div
                  ref={setDesktopContainer}
                  data-slot="table-container"
                  className="relative w-full overflow-x-auto"
                >
                  <GroupsDesktopTable
                    columns={columns}
                    rows={visibleRows}
                    total={list.total}
                    totalIsCapped={list.totalIsCapped}
                    selectedId={selectedId}
                    pendingFocusId={pendingFocusId}
                    scrollElement={scrollElement}
                    scrollToIndexRef={scrollToIndexRef}
                  />
                  {listEnd}
                </div>
              </div>
            ) : (
              <>
                <GroupsMobileList
                  rows={visibleRows}
                  selectedId={selectedId}
                  pendingFocusId={pendingFocusId}
                  position={position}
                  scrollElement={scrollElement}
                  scrollToIndexRef={scrollToIndexRef}
                  onOpen={openGroup}
                />
                {listEnd}
              </>
            )}
            <InfiniteListFooter
              total={list.total}
              totalIsCapped={list.totalIsCapped}
              one="group"
              many="groups"
              showBackToTop={list.showBackToTop}
              onBackToTop={list.backToTop}
            />
          </DataTableCard>
        )}
      </LoadingRegion>

      <GroupPanel
        row={selected}
        mode={mode}
        listFresh={!groups.isFetching && !groups.isError}
        initialTab={openTab ?? linkedTab}
        searchId={searchId}
        onOwnActionStart={list.beginOwnChange}
        onChanged={handleGroupChanged}
        onDeleted={handleGroupDeleted}
        getCloseFocusTarget={getCloseFocusTarget}
        onClose={handleClose}
      />
      {admin ? (
        <CreateGroupDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={(group) => {
            void list.refresh({ own: true });
            openGroup(group.id, "access");
          }}
        />
      ) : null}
    </div>
  );
}

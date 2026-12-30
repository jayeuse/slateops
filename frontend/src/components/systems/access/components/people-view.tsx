"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Settings2, UserRoundPlus, UsersRound } from "lucide-react";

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
  type DataTableColumn,
} from "@/components/ui/data-table";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { usePendingFocus } from "@/components/ui/use-pending-focus";
import { InfiniteTable } from "@/components/ui/infinite-table";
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
import { useInfiniteListLiveUpdates } from "../../shared/adapters/use-infinite-list-live-updates";

import {
  accessKeys,
  directoryPageOptions,
  statusCountOptions,
  userListOptions,
} from "../adapters/access-queries";
import {
  clearedDirectoryFilters,
  defaultDirectoryFilters,
  directoryFilterChips,
  directoryFilterKeys,
  directoryFiltersFromParams,
  directoryParams,
  directoryRows,
  directoryRequest,
  directoryStatusLabel,
  visibleDirectoryColumns,
  type DirectoryColumnId,
  type DirectoryFilterKey,
  type DirectoryFilters,
  type DirectorySort,
} from "../helpers/people";
import {
  listAccessUsers,
  type AccessDirectoryUser,
  type AccessUser,
} from "../state/api";
import { AccessHeaderActions } from "./access-header-actions";
import {
  FilterBar,
  FilterChip,
  partitionPinnedFilterKeys,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import { PeopleTableSkeleton } from "./table-skeleton";
import { hasKeptInvitation, InvitePersonDialog } from "./invite-person-dialog";
import {
  hasKeptInvitationSettings,
  InvitationSettingsDialog,
} from "./invitation-settings";
import {
  ActivityFilterBody,
  DepartmentFilterBody,
  GroupFilterBody,
  RoleFilterBody,
  StatusFilterBody,
  TwoStepFilterBody,
} from "./people-filters";
import { usePeopleSearch } from "../hooks/use-people-search";
import { usePeopleMemberships } from "../hooks/use-people-memberships";
import {
  useAccessCatalog,
  catalogDepartments,
  catalogGroups,
} from "../hooks/use-access-catalog";
import { PersonPanel } from "./person-panel";
import { ReadError } from "@/components/ui/read-error";
import {
  DepartmentMarks,
  GroupChips,
  LastActive,
  RoleWord,
  StatusWord,
  TwoStepWord,
  useDepartmentOrder,
  type PeopleRow,
} from "./people-row-parts";
import {
  openRowClassName,
  RowOpenButton,
  tintRowClassName,
} from "../../shared/components/row-open-button";
import { PersonAvatar } from "@/components/person-avatar";
import { apiErrorReference } from "@/lib/api-errors";
import { listTotalText } from "@/lib/list-pagination";
import { useMediaQuery } from "@/lib/use-media-query";
import { replaceAddress } from "@/lib/query-string";

const sortOptions: readonly { value: DirectorySort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "email", label: "Email" },
  { value: "newest", label: "Newest first" },
  { value: "expiry", label: "Access ends soonest" },
];

type FilterKey = DirectoryFilterKey;

/** Replace the `user` parameter without a navigation or a history entry. */
function replaceUserParam(userId: string | null) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", "people");
  if (userId) url.searchParams.set("user", userId);
  else url.searchParams.delete("user");
  replaceAddress(url);
}

/** Keep the directory filters in the URL, so a reload or a link keeps them. */
function replaceDirectoryParams(filters: DirectoryFilters, cloud: boolean) {
  const url = new URL(window.location.href);
  for (const key of [
    "role",
    "status",
    "group",
    "department",
    "sort",
    "mfa",
    "history",
    "inactive_days",
  ])
    url.searchParams.delete(key);
  url.searchParams.set("view", "people");
  for (const [key, value] of directoryParams(filters, cloud))
    url.searchParams.set(key, value);
  replaceAddress(url);
}

function matchesDirectoryRoleStatus(
  user: AccessUser,
  filters: DirectoryFilters,
): boolean {
  if (filters.role !== "all" && user.role !== filters.role) return false;
  if (filters.status === "deleted") return user.is_deleted;
  if (filters.status === "all") return true;
  if (user.is_deleted) return false;
  if (
    filters.status === "active" ||
    filters.status === "disabled" ||
    filters.status === "pending"
  ) {
    return user.status === filters.status;
  }
  return true;
}

const mdQuery = "(min-width: 48rem)";
const fullQuery = "(min-width: 80rem)";
const wideQuery = "(min-width: 90rem)";

type Column = DataTableColumn<PeopleRow>;

const getUserId = (user: AccessDirectoryUser) => user.id;

function OpenPerson({
  row,
  inline,
  onOpen,
}: {
  row: PeopleRow;
  inline: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <span data-person-id={row.user.id} className="contents">
      <RowOpenButton
        title={row.name}
        subtitle={row.user.email}
        label={`Manage ${row.name}`}
        inline={inline}
        leading={
          <PersonAvatar
            id={row.user.id}
            name={row.name}
            avatarUrl={row.user.avatar_url}
            size={inline ? 24 : 32}
          />
        }
        onOpen={() => onOpen(row.user.id)}
      />
    </span>
  );
}

const getRowId = (row: PeopleRow) => row.user.id;

function PeopleMobileList({
  rows,
  selectedId,
  pendingFocusId,
  now,
  scrollElement,
  scrollToIndexRef,
  onOpen,
  onRenderedIdsChange,
}: {
  rows: readonly PeopleRow[];
  selectedId: string | null;
  pendingFocusId: string | null;
  now: number;
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onOpen: (id: string) => void;
  onRenderedIdsChange: (ids: string[]) => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: getRowId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 56,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
    onRenderedIdsChange,
  });

  return (
    <ul
      ref={listRef}
      aria-label="People"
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
            data-state={row.user.id === selectedId ? "selected" : undefined}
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
            <OpenPerson row={row} inline={false} onOpen={onOpen} />
            <span className="shrink-0 text-sm">
              <StatusWord row={row} now={now} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function PeopleView({ cloud }: { cloud: boolean }) {
  const searchId = useId();
  const searchParams = useSearchParams();
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [filters, setFilters] = useState<DirectoryFilters>(() =>
    directoryFiltersFromParams(searchParams, cloud),
  );
  const [openFilter, setOpenFilter] = useState<FilterKey | null>(null);
  const filterWide = useFilterBarWideScreen();
  const signedInId = useVerifiedWorkspaceUserId();
  const [inviteOpen, setInviteOpen] = useState(
    () => !searchParams.get("user") && hasKeptInvitation(signedInId),
  );
  const [settingsOpen, setSettingsOpen] = useState(
    () =>
      !searchParams.get("user") &&
      !hasKeptInvitation(signedInId) &&
      hasKeptInvitationSettings(signedInId),
  );
  const [now] = useState(() => Date.now());
  const md = useMediaQuery(mdQuery, true);
  const full = useMediaQuery(fullQuery, false);
  const wide = useMediaQuery(wideQuery, false);
  const position = useDepartmentOrder();
  const selectedId = searchParams.get("user");
  const request = useMemo(
    () => directoryRequest(filters, FULL_PAGE_SIZE, 0, cloud),
    [filters, cloud],
  );
  const resetKey = useMemo(
    () => JSON.stringify({ ...request, limit: undefined, offset: undefined }),
    [request],
  );
  const users = useQuery({
    ...directoryPageOptions(request),
    enabled: !suspended,
  });

  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const deletedNextIdRef = useRef<string | null>(null);
  const closingIdRef = useRef<string | null>(null);
  const resetKeyRef = useRef(resetKey);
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
  const [renderedIds, setRenderedIds] = useState<string[]>([]);
  const strippedHiddenParams = useRef(false);
  useEffect(() => {
    if (!cloud || strippedHiddenParams.current) return;
    strippedHiddenParams.current = true;
    if (
      ["mfa", "history", "inactive_days"].some((key) => searchParams.has(key))
    )
      replaceDirectoryParams(filters, cloud);
  }, [cloud, filters, searchParams]);

  useLayoutEffect(() => {
    searchInputRef.current = document.getElementById(searchId);
    const frame = rootRef.current?.closest<HTMLElement>(".access-ui") ?? null;
    setFrameScrollElement(frame);
  }, [searchId]);

  const scrollElement = full ? desktopContainer : frameScrollElement;

  const firstPage = useMemo<InfinitePage<AccessDirectoryUser> | null>(() => {
    if (!users.data) return null;
    return {
      items: users.data.items,
      hasMore: users.data.pagination.has_more,
      nextOffset: users.data.pagination.offset + users.data.pagination.count,
      total: users.data.pagination.total,
      totalIsCapped: users.data.pagination.total_is_capped,
    };
  }, [users.data]);
  const readAt = readStamp(users);

  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<AccessDirectoryUser>> => {
      const next = await listAccessUsers({ ...request, offset, signal });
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
    const result = await users.refetch();
    if (result.isError) throw result.error;
  }, [users]);

  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(client, [accessKeys.users], error);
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
    firstPageError: users.error,
    readAt,
    getId: getUserId,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More people could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
    focusTopRef: searchInputRef,
  });

  // Subscribe to live `users` and `memberships` updates, plus reconnects.
  useInfiniteListLiveUpdates(
    list.notifyUpdate,
    (event) => event.entity === "users" || event.entity === "memberships",
  );

  // The status quick filters show totals that do not follow the search.
  const counts = {
    current: useQuery(statusCountOptions(undefined)),
    active: useQuery(statusCountOptions("active")),
    pending: useQuery(statusCountOptions("pending")),
    ending: useQuery(statusCountOptions("ending")),
    disabled: useQuery(statusCountOptions("disabled")),
  };
  const catalogRequested = Boolean(selectedId);
  const catalog = useQuery({
    ...userListOptions("include", {
      ids: selectedId ? [selectedId] : [],
      limit: 1,
      offset: 0,
    }),
    enabled: Boolean(selectedId),
  });

  const catalogDenial =
    catalogRequested &&
    catalog.error instanceof ApiError &&
    isAccessLossStatus(catalog.error.status)
      ? catalog.error
      : null;
  useEffect(() => {
    if (catalogDenial)
      recordListDenial(client, [accessKeys.users], catalogDenial);
  }, [catalogDenial, client]);

  const accessLossError = list.accessLost ?? catalogDenial;
  const denied = Boolean(accessLossError);
  const deniedStatus = accessLossError?.status ?? null;

  // Request group memberships only for rendered rows and the open person.
  const renderedSet = useMemo(() => new Set(renderedIds), [renderedIds]);
  const membershipPeople = useMemo(() => {
    if (denied) return [];
    const active = list.items.filter((item) => renderedSet.has(item.id));
    return [...active, ...(catalog.data?.items ?? [])];
  }, [catalog.data?.items, denied, list.items, renderedSet]);

  const memberships = usePeopleMemberships(membershipPeople);
  const prepareRows = (items: readonly AccessDirectoryUser[]): PeopleRow[] =>
    directoryRows(items, [], [], now).map((row) => {
      const membership = memberships.get(row.user.id);
      return {
        ...row,
        groups: membership?.groups ?? [],
        departments: membership?.departments ?? [],
        membership,
      };
    });
  const rows = !denied && firstPage !== null ? prepareRows(list.items) : null;
  const catalogRows =
    !denied && catalog.data ? prepareRows(catalog.data.items) : null;
  const selected =
    catalogRows?.find((row) => row.user.id === selectedId) ?? null;

  // Recorded activity uses whichever read completed most recently.
  const page1User = users.data?.items.find((item) => item.id === selectedId);
  const catalogUser = catalog.data?.items.find(
    (item) => item.id === selectedId,
  );
  const recorded =
    page1User && catalogUser
      ? users.dataUpdatedAt >= catalog.dataUpdatedAt
        ? page1User
        : catalogUser
      : (catalogUser ?? page1User);

  usePendingFocus(
    pendingFocusId,
    setPendingFocusId,
    selectedId === null ? rows : null,
    (id) =>
      rootRef.current?.querySelector<HTMLElement>(
        `[data-person-id="${CSS.escape(id)}"] button`,
      ),
  );

  const sponsorNames = usePeopleSearch({
    selectedIds: selected?.user.sponsor_user_id
      ? [selected.user.sponsor_user_id]
      : [],
    enabled: Boolean(selected),
  });
  const groupFilter = useAccessCatalog({
    kind: "groups",
    selectedIds: !["all", "none"].includes(filters.groupId)
      ? [filters.groupId]
      : [],
  });
  const departmentFilter = useAccessCatalog({
    kind: "departments",
    selectedIds: filters.departmentId === "all" ? [] : [filters.departmentId],
  });
  const people = [
    ...(catalog.data?.items ?? []),
    ...sponsorNames.selectedItems.filter(
      (item): item is AccessDirectoryUser => "is_deleted" in item,
    ),
  ];

  const failed =
    !denied &&
    ((users.isError && list.items.length === 0) ||
      (catalogRequested && catalog.isError));
  const loading = !denied && !failed && rows === null;

  function applyFilters(next: DirectoryFilters) {
    setFilters(next);
    replaceDirectoryParams(next, cloud);
  }
  function changeFilters(patch: Partial<DirectoryFilters>) {
    applyFilters({ ...filters, ...patch });
  }

  const handleUserChanged = useCallback(
    (updated: AccessUser) => {
      const key = resetKeyRef.current;
      if (matchesDirectoryRoleStatus(updated, filters)) {
        list.patchItem(
          updated.id,
          (current) => ({ ...current, ...updated }),
          key,
        );
      } else {
        list.removeItem(updated.id, key);
      }
    },
    [filters, list],
  );

  const handleFactsChanged = useCallback(
    (userId: string) => {
      const startedKey = resetKeyRef.current;
      void client
        .fetchQuery({
          ...userListOptions("include", {
            ids: [userId],
            limit: 1,
            offset: 0,
          }),
          staleTime: 0,
        })
        .then((page) => {
          const fresh = page.items.find((item) => item.id === userId);
          if (fresh) {
            list.patchItem(userId, () => fresh, startedKey);
          }
        })
        .catch((error) => {
          if (error instanceof ApiError && isAccessLossStatus(error.status)) {
            recordListDenial(client, [accessKeys.users], error);
          }
        });
    },
    [client, list],
  );

  const handleUserDeleted = useCallback(
    (userId: string) => {
      const index = list.items.findIndex((item) => item.id === userId);
      const nextId =
        index >= 0
          ? (list.items[index + 1]?.id ?? list.items[index - 1]?.id ?? null)
          : null;
      deletedNextIdRef.current = nextId;
      if (nextId) setPendingFocusId(nextId);
      list.removeItem(userId, resetKeyRef.current);
    },
    [list],
  );

  const handleClose = useCallback(() => {
    closingIdRef.current = selectedIdRef.current;
    replaceUserParam(null);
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
          `[data-person-id="${CSS.escape(targetId)}"] button`,
        );
        if (button) return button;
      }
      return document.getElementById(searchId) ?? true;
    },
    [searchId],
  );

  const visibleRows = rows ?? [];
  const chips = directoryFilterChips(
    filters,
    {
      group: catalogGroups(groupFilter.combined).find(
        (group) => group.id === filters.groupId,
      )?.name,
      department: catalogDepartments(departmentFilter.combined).find(
        (department) => department.id === filters.departmentId,
      )?.department_name,
    },
    cloud,
  );
  const filterLabels: Record<FilterKey, string> = {
    status: "Status",
    role: "Role",
    group: "Group",
    department: "Department",
    mfa: "Two-step",
    history: "Activity",
  };
  const chipFor = (key: FilterKey) => chips.find((chip) => chip.key === key);
  const filterSummary = (key: FilterKey) =>
    chipFor(key)?.value ??
    (key === "status" ? directoryStatusLabel(filters.status) : "Any");
  const statusTotals = {
    current: stripTotal(counts.current.data?.pagination),
    active: stripTotal(counts.active.data?.pagination),
    pending: stripTotal(counts.pending.data?.pagination),
    ending: stripTotal(counts.ending.data?.pagination),
    disabled: stripTotal(counts.disabled.data?.pagination),
  };
  const filterBody = (key: FilterKey) => {
    switch (key) {
      case "status":
        return (
          <StatusFilterBody
            status={filters.status}
            totals={statusTotals}
            onChange={changeFilters}
          />
        );
      case "role":
        return <RoleFilterBody role={filters.role} onChange={changeFilters} />;
      case "group":
        return (
          <GroupFilterBody
            groupId={filters.groupId}
            groups={groupFilter}
            onChange={changeFilters}
          />
        );
      case "department":
        return (
          <DepartmentFilterBody
            departmentId={filters.departmentId}
            departments={departmentFilter}
            onChange={changeFilters}
          />
        );
      case "mfa":
        return (
          <TwoStepFilterBody
            mfa={filters.mfa ?? "all"}
            onChange={changeFilters}
          />
        );
      case "history":
        return (
          <ActivityFilterBody filters={filters} onChange={changeFilters} />
        );
    }
  };
  const removeFilter = (key: FilterKey) => {
    const chip = chipFor(key);
    if (!chip) return;
    setOpenFilter(null);
    if (key === "group") groupFilter.onSearchChange("");
    if (key === "department") departmentFilter.onSearchChange("");
    changeFilters(chip.clear);
  };
  const isActive = (key: FilterKey) => Boolean(chipFor(key));
  const { pinned: pinnedKeys, extra: extraKeys } = directoryFilterKeys(cloud);
  const { visible: visiblePinnedKeys, overflow: overflowPinnedKeys } =
    partitionPinnedFilterKeys(pinnedKeys, {
      wide: filterWide,
      isActive,
      openFilter,
    });
  const visibleExtraKeys = extraKeys.filter(
    (key) => isActive(key) || openFilter === key,
  );
  const addItems: FilterBarAddItem[] = [
    ...overflowPinnedKeys.map((key) => ({
      key: `overflow-${key}`,
      label: filterLabels[key],
      onSelect: () => setOpenFilter(key),
    })),
    ...extraKeys
      .filter((key) => !isActive(key))
      .map((key) => ({
        key,
        label: filterLabels[key],
        onSelect: () => setOpenFilter(key),
      })),
  ];
  const clearableCount = chips.length + (filters.query.trim() ? 1 : 0);
  const renderChip = (key: FilterKey) => {
    const active = isActive(key);
    return (
      <FilterChip
        key={key}
        label={filterLabels[key]}
        summary={filterSummary(key)}
        active={active}
        open={openFilter === key}
        onOpenChange={(open) => {
          setOpenFilter(open ? key : null);
          if (!open) {
            if (key === "group") groupFilter.onSearchChange("");
            if (key === "department") departmentFilter.onSearchChange("");
          }
        }}
        onRemove={active ? () => removeFilter(key) : undefined}
      >
        {filterBody(key)}
      </FilterChip>
    );
  };
  const narrowed = chips.length > 0 || filters.query.trim() !== "";

  const columnHeaders: Record<DirectoryColumnId, string> = {
    person: "Person",
    role: "Role",
    status: "Status",
    groups: "Groups",
    departments: "Departments",
    mfa: "Two-step",
    "last-active": "Last active",
  };
  const columnCells: Record<DirectoryColumnId, Column["cell"]> = {
    person: (row) => <OpenPerson row={row} inline onOpen={replaceUserParam} />,
    role: (row) => <RoleWord role={row.user.role} />,
    status: (row) => <StatusWord row={row} now={now} />,
    groups: (row) => <GroupChips row={row} />,
    departments: (row) => <DepartmentMarks row={row} position={position} />,
    mfa: (row) => <TwoStepWord person={row.user} />,
    "last-active": (row) => <LastActive person={row.user} now={now} />,
  };
  const columns: Column[] = visibleDirectoryColumns(cloud, full, wide).map(
    ({ id, width }) => ({
      id,
      header: columnHeaders[id],
      width,
      cell: columnCells[id],
    }),
  );

  if (denied)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>
            {deniedStatus === 401
              ? "Sign in again to see people"
              : deniedStatus === 404
                ? "People are not available"
                : "Only administrators can see people"}
          </EmptyTitle>
          <EmptyDescription>
            {deniedStatus === 401
              ? "Your session ended. Sign in again to continue."
              : deniedStatus === 404
                ? "Ask an administrator if you need access to this directory."
                : "Ask an administrator if you need to invite or change someone."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  if (failed)
    return (
      <ReadError
        className="max-w-lg"
        message="People could not be loaded."
        reference={apiErrorReference(
          users.isError ? users.error : catalog.error,
        )}
        onRetry={() => {
          if (users.isError) void users.refetch();
          if (catalogRequested && catalog.isError) void catalog.refetch();
        }}
      />
    );

  const listEnd = (
    <InfiniteListEnd list={list} itemCount={visibleRows.length} />
  );

  return (
    <div ref={rootRef} className="access-fill flex min-w-0 flex-col gap-3">
      <h2 id="people-directory" className="sr-only">
        People directory
      </h2>
      <AccessHeaderActions>
        {rows === null ? null : (
          <>
            <Button variant="outline" onClick={() => setSettingsOpen(true)}>
              <Settings2 aria-hidden="true" />
              Invitation settings
            </Button>
            <Button onClick={() => setInviteOpen(true)}>
              <UserRoundPlus aria-hidden="true" />
              Invite person
            </Button>
          </>
        )}
      </AccessHeaderActions>
      <FilterBar
        label="Search people controls"
        search={{
          id: searchId,
          label: "Search people",
          placeholder: "Name, email, or job title",
          value: filters.query,
          onChange: (query) => {
            setFilters((current) => ({ ...current, query }));
          },
        }}
        addFilter={addItems.length > 0 ? { items: addItems } : null}
        onClearAll={
          clearableCount > 1
            ? () => {
                setOpenFilter(null);
                groupFilter.onSearchChange("");
                departmentFilter.onSearchChange("");
                applyFilters(clearedDirectoryFilters(filters));
              }
            : null
        }
        sort={{
          value: filters.sort,
          options: sortOptions,
          onChange: (sort) => changeFilters({ sort }),
        }}
      >
        {visiblePinnedKeys.map(renderChip)}
        {visibleExtraKeys.map(renderChip)}
      </FilterBar>

      <LoadingRegion
        loading={loading}
        label="Loading people…"
        skeleton={<PeopleTableSkeleton columns={columns} />}
        className="access-fill"
      >
        {visibleRows.length === 0 ? (
          <Empty className="min-h-64 border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                {narrowed ? <Search /> : <UsersRound />}
              </EmptyMedia>
              <EmptyTitle>
                {narrowed ? "No one matches" : "No people yet"}
              </EmptyTitle>
              <EmptyDescription>
                {narrowed
                  ? "Change the search or filters to see more people."
                  : "Invite the first person to your workspace."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {narrowed ? (
                <Button
                  variant="outline"
                  onClick={() => applyFilters(defaultDirectoryFilters)}
                >
                  Clear search and filters
                </Button>
              ) : (
                <Button onClick={() => setInviteOpen(true)}>
                  <UserRoundPlus aria-hidden="true" />
                  Invite person
                </Button>
              )}
            </EmptyContent>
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
                  <InfiniteTable
                    label="People"
                    columns={columns}
                    rows={visibleRows}
                    total={list.total}
                    totalIsCapped={list.totalIsCapped}
                    getId={getRowId}
                    rowProps={(row) => ({
                      "data-state":
                        row.user.id === selectedId ? "selected" : undefined,
                      className: cn(openRowClassName, tintRowClassName),
                    })}
                    retainedIds={[selectedId, pendingFocusId]}
                    scrollElement={scrollElement}
                    scrollToIndexRef={scrollToIndexRef}
                    onRenderedIdsChange={setRenderedIds}
                  />
                  {listEnd}
                </div>
              </div>
            ) : (
              <>
                <PeopleMobileList
                  rows={visibleRows}
                  selectedId={selectedId}
                  pendingFocusId={pendingFocusId}
                  now={now}
                  scrollElement={scrollElement}
                  scrollToIndexRef={scrollToIndexRef}
                  onOpen={replaceUserParam}
                  onRenderedIdsChange={setRenderedIds}
                />
                {listEnd}
              </>
            )}
            <InfiniteListFooter
              total={list.total}
              totalIsCapped={list.totalIsCapped}
              one="person"
              many="people"
              showBackToTop={list.showBackToTop}
              onBackToTop={list.backToTop}
            />
          </DataTableCard>
        )}
      </LoadingRegion>

      {selectedId && !selected ? (
        <p role="status" className="text-muted-foreground text-sm">
          {catalog.isPending || catalog.isFetching
            ? "Loading selected person…"
            : "This person is not available in the directory."}
        </p>
      ) : null}

      <PersonPanel
        row={selected}
        membership={selected?.membership}
        recorded={recorded}
        people={people}
        cloud={cloud}
        listFresh={
          !catalog.isFetching && !catalog.isError && !catalog.isPending
        }
        searchId={searchId}
        onOwnActionStart={list.beginOwnChange}
        onChanged={handleUserChanged}
        onFactsChanged={handleFactsChanged}
        onRestored={() => void list.refresh({ own: true })}
        onDeleted={handleUserDeleted}
        getCloseFocusTarget={getCloseFocusTarget}
        onClose={handleClose}
      />
      <InvitePersonDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        cloud={cloud}
        onFound={replaceUserParam}
        onOwnActionStart={list.beginOwnChange}
        onInvited={() => void list.refresh({ own: true })}
      />
      <InvitationSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
      />
    </div>
  );
}

/** A status total as strip text; undefined while it loads. */
function stripTotal(
  pagination: { total: number; total_is_capped: boolean } | undefined,
): string | undefined {
  return pagination
    ? listTotalText(pagination.total, pagination.total_is_capped)
    : undefined;
}

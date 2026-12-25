"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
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
  DataTable,
  DataTableCard,
  type DataTableColumn,
} from "@/components/ui/data-table";
import {
  DEFAULT_TABLE_PAGE_SIZE,
  TablePagination,
} from "@/components/ui/table-pagination";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";

import {
  directoryPageOptions,
  statusCountOptions,
  userListOptions,
} from "../adapters/access-queries";
import {
  clearedDirectoryFilters,
  defaultDirectoryFilters,
  directoryFilterChips,
  directoryFiltersFromParams,
  directoryParams,
  directoryRows,
  directoryRequest,
  directoryStatusLabel,
  type DirectoryFilters,
  type DirectorySort,
} from "../helpers/people";
import type { AccessDirectoryUser } from "../state/api";
import { AccessHeaderActions } from "./access-header-actions";
import {
  FilterBar,
  FilterChip,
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

const sortOptions: readonly { value: DirectorySort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "email", label: "Email" },
  { value: "newest", label: "Newest first" },
  { value: "expiry", label: "Access ends soonest" },
];

type FilterKey = "status" | "role" | "group" | "department" | "mfa" | "history";

/** Replace the `user` parameter without a navigation or a history entry. */
function replaceUserParam(userId: string | null) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", "people");
  if (userId) url.searchParams.set("user", userId);
  else url.searchParams.delete("user");
  // Next syncs useSearchParams only for calls without its own history state.
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

/** Keep the directory filters in the URL, so a reload or a link keeps them. */
function replaceDirectoryParams(filters: DirectoryFilters) {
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
  for (const [key, value] of directoryParams(filters))
    url.searchParams.set(key, value);
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

// From 1440px the table shows every column; from 1280px it leaves out
// Departments so names keep their room; from 768px it keeps Person, Role,
// Status and Last active. The person sheet holds the rest.
const fullQuery = "(min-width: 80rem)";
const wideQuery = "(min-width: 90rem)";
function subscribeQuery(media: string) {
  return (notify: () => void) => {
    const query = window.matchMedia(media);
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  };
}
const subscribeFull = subscribeQuery(fullQuery);
const subscribeWide = subscribeQuery(wideQuery);

type Column = DataTableColumn<PeopleRow> & {
  full?: boolean;
  /** Shown only from 1440px. */
  wide?: boolean;
};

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
  );
}

export function PeopleView() {
  const searchId = useId();
  const searchParams = useSearchParams();
  // An Overview link, a reload or a shared link opens the directory filtered.
  const [filters, setFilters] = useState<DirectoryFilters>(() =>
    directoryFiltersFromParams(searchParams),
  );
  const [openFilter, setOpenFilter] = useState<FilterKey | null>(null);
  const filterWide = useFilterBarWideScreen();
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_TABLE_PAGE_SIZE);
  const signedInId = useVerifiedWorkspaceUserId();
  // An unsent invitation in the journal opens again on return, unless the
  // link opens a person.
  const [inviteOpen, setInviteOpen] = useState(
    () => !searchParams.get("user") && hasKeptInvitation(signedInId),
  );
  // Unsaved invitation settings open again on return too, unless the link
  // opens a person or an invitation is waiting first.
  const [settingsOpen, setSettingsOpen] = useState(
    () =>
      !searchParams.get("user") &&
      !hasKeptInvitation(signedInId) &&
      hasKeptInvitationSettings(signedInId),
  );
  const [now] = useState(() => Date.now());
  const full = useSyncExternalStore(
    subscribeFull,
    () => window.matchMedia(fullQuery).matches,
    () => false,
  );
  const wide = useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(wideQuery).matches,
    () => false,
  );
  const position = useDepartmentOrder();
  const selectedId = searchParams.get("user");
  const request = directoryRequest(filters, pageSize, pageIndex * pageSize);
  const users = useQuery(directoryPageOptions(request));
  // The status quick filters show totals that do not follow the search.
  const counts = {
    current: useQuery(statusCountOptions(undefined)),
    active: useQuery(statusCountOptions("active")),
    pending: useQuery(statusCountOptions("pending")),
    ending: useQuery(statusCountOptions("ending")),
    disabled: useQuery(statusCountOptions("disabled")),
  };
  // Existing person/invitation editors need the complete sponsor catalog.
  // The closed directory never loads this collection to mask server paging.
  const catalogRequested = Boolean(selectedId);
  const catalog = useQuery({
    ...userListOptions("include", {
      ids: selectedId ? [selectedId] : [],
      limit: 1,
      offset: 0,
    }),
    enabled: Boolean(selectedId),
  });

  useEffect(() => {
    const pagination = users.data?.pagination;
    if (!pagination) return;
    // A confirmed edit can shrink the matching population. Keep a valid page;
    // move only an out-of-range page, without changing the selected person.
    // A capped total is a lower bound and moves no page (U8).
    if (pagination.total_is_capped) return;
    const lastPage = Math.max(0, Math.ceil(pagination.total / pageSize) - 1);
    setPageIndex((current) => Math.min(current, lastPage));
  }, [pageSize, users.data?.pagination]);

  const memberships = usePeopleMemberships([
    ...(users.data?.items ?? []),
    ...(catalog.data?.items ?? []),
  ]);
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
  const rows = users.data ? prepareRows(users.data.items) : null;
  const catalogRows = catalog.data ? prepareRows(catalog.data.items) : null;
  // The include-deleted catalog also preserves offpage Restore: singular
  // detail GET intentionally returns 404 for deleted users. Loading never removes the URL.
  const selected =
    catalogRows?.find((row) => row.user.id === selectedId) ?? null;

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

  const denied = [users.error, catalogRequested ? catalog.error : null].some(
    (error) => error instanceof ApiError && error.status === 403,
  );
  const failed = users.isError || (catalogRequested && catalog.isError);
  const loading = !failed && rows === null;

  function applyFilters(next: DirectoryFilters) {
    setFilters(next);
    setPageIndex(0);
    replaceDirectoryParams(next);
  }
  function changeFilters(patch: Partial<DirectoryFilters>) {
    applyFilters({ ...filters, ...patch });
  }

  const page = {
    items: rows ?? [],
    total: users.data?.pagination.total ?? 0,
    offset: users.data?.pagination.offset ?? request.offset ?? 0,
  };
  const chips = directoryFilterChips(filters, {
    group: catalogGroups(groupFilter.combined).find(
      (group) => group.id === filters.groupId,
    )?.name,
    department: catalogDepartments(departmentFilter.combined).find(
      (department) => department.id === filters.departmentId,
    )?.department_name,
  });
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
  const pinnedKeys: readonly FilterKey[] = ["status", "role", "group"];
  const extraKeys: readonly FilterKey[] = ["department", "mfa", "history"];
  const firstInactivePinned = pinnedKeys.find((key) => !isActive(key)) ?? null;
  const visiblePinnedKeys = filterWide
    ? pinnedKeys
    : pinnedKeys.filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowPinnedKeys = filterWide
    ? []
    : pinnedKeys.filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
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

  const allColumns: Column[] = [
    {
      id: "person",
      header: "Person",
      cell: (row) => <OpenPerson row={row} inline onOpen={replaceUserParam} />,
    },
    {
      id: "role",
      header: "Role",
      width: "w-36",
      cell: (row) => <RoleWord role={row.user.role} />,
    },
    {
      id: "status",
      header: "Status",
      width: "w-36",
      cell: (row) => <StatusWord row={row} now={now} />,
    },
    {
      id: "groups",
      header: "Groups",
      width: "w-48",
      full: true,
      cell: (row) => <GroupChips row={row} />,
    },
    {
      id: "departments",
      header: "Departments",
      width: "w-32",
      full: true,
      wide: true,
      cell: (row) => <DepartmentMarks row={row} position={position} />,
    },
    {
      id: "mfa",
      header: "Two-step",
      width: "w-24",
      full: true,
      cell: (row) => <TwoStepWord person={row.user} />,
    },
    {
      id: "last-active",
      header: "Last active",
      width: "w-32",
      cell: (row) => <LastActive person={row.user} now={now} />,
    },
  ];
  const columns = allColumns.filter(
    (column) => (full || !column.full) && (wide || !column.wide),
  );

  if (denied)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>Only administrators can see people</EmptyTitle>
          <EmptyDescription>
            Ask an administrator if you need to invite or change someone.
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

  return (
    <div className="access-fill flex min-w-0 flex-col gap-3">
      <h2 id="people-directory" className="sr-only">
        People directory
      </h2>
      <AccessHeaderActions>
        {/* Actions appear with the people: a loading header holds data bars only. */}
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
            setPageIndex(0);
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
        {page.items.length === 0 ? (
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
          <DataTableCard className="access-fill">
            <div className="access-fill access-scroll-table hidden md:block">
              <DataTable
                label="People"
                columns={columns}
                rows={page.items}
                rowKey={(row) => row.user.id}
                rowProps={(row) => ({
                  "data-state":
                    row.user.id === selectedId ? "selected" : undefined,
                  className: cn(openRowClassName, tintRowClassName),
                })}
              />
            </div>
            <ul
              aria-label="People"
              className="divide-border min-w-0 divide-y md:hidden"
            >
              {page.items.map((row) => (
                <li
                  key={row.user.id}
                  data-state={
                    row.user.id === selectedId ? "selected" : undefined
                  }
                  className={cn(
                    openRowClassName,
                    tintRowClassName,
                    "flex min-h-14 min-w-0 items-center justify-between gap-3 px-3 py-2",
                  )}
                >
                  <OpenPerson
                    row={row}
                    inline={false}
                    onOpen={replaceUserParam}
                  />
                  <span className="shrink-0 text-sm">
                    <StatusWord row={row} now={now} />
                  </span>
                </li>
              ))}
            </ul>
            <TablePagination
              ariaLabel="People pages"
              className="shrink-0 px-3 py-2 lg:py-2"
              total={page.total}
              totalIsCapped={users.data?.pagination.total_is_capped}
              hasMore={users.data?.pagination.has_more}
              offset={page.offset}
              rowCount={page.items.length}
              pageSize={pageSize}
              onPageIndexChange={setPageIndex}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPageIndex(0);
              }}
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
        recorded={rows?.find((row) => row.user.id === selectedId)?.user}
        people={people}
        listFresh={
          !catalog.isFetching && !catalog.isError && !catalog.isPending
        }
        searchId={searchId}
        onClose={() => replaceUserParam(null)}
      />
      <InvitePersonDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onFound={replaceUserParam}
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

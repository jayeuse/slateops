"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DataTableCard,
  dataTableHeadClassName,
} from "@/components/ui/data-table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { SkeletonRows } from "@/components/ui/skeleton-parts";
import { StatusWord, type StatusTone } from "@/components/ui/status-word";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import { listTotalText } from "@/lib/list-pagination";

import { useWorkspaceRegion } from "../manage/components/backup-time";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
} from "../shared/components/filter-bar";
import { useWorkspaceInteractionSuspended } from "../shared/runtime/workspace-identity";
import {
  accountLevelSchema,
  type AccountLevel,
} from "./adapters/server-accounts-api";
import {
  organizationStatusSchema,
  serverOrganizationsOptions,
  type OrganizationStatus,
  type ServerOrganization,
  type ServerOrganizationsRequest,
} from "./adapters/server-organizations-api";
import { LEVEL_NAMES } from "./server-license-rules";
import {
  ServerOrganizationDialog,
  type OrganizationDialogKind,
} from "./server-organization-dialogs";
import {
  ORGANIZATION_STATUS_WORDS,
  guestCountText,
  pausedNote,
} from "./server-organization-rules";
import { ServerPage } from "./server-page";

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;

const STATUS_TONES: Readonly<Record<OrganizationStatus, StatusTone>> = {
  active: "flow",
  paused: "danger",
};

const SORTS = {
  newest: { label: "Newest first", by: "created_at", order: "desc" },
  name: { label: "Name A to Z", by: "name", order: "asc" },
} as const;
type OrganizationSort = keyof typeof SORTS;
const SORT_OPTIONS = (Object.keys(SORTS) as OrganizationSort[]).map(
  (value) => ({
    value,
    label: SORTS[value].label,
  }),
);

const LEVEL_OPTIONS = [
  { id: "all", label: "All levels" },
  ...accountLevelSchema.options.map((id) => ({ id, label: LEVEL_NAMES[id] })),
];
const STATUS_OPTIONS = [
  { id: "all", label: "All" },
  ...organizationStatusSchema.options.map((id) => ({
    id,
    label: ORGANIZATION_STATUS_WORDS[id],
  })),
];

const HEADS = [
  { label: "Organization", width: undefined },
  { label: "Owner", width: "w-56" },
  { label: "Level", width: "w-32" },
  { label: "People", width: "w-24" },
  { label: "Last activity", width: "w-32" },
  { label: "Status", width: "w-24" },
] as const;

type OpenDialog = {
  key: number;
  kind: OrganizationDialogKind;
  organization: ServerOrganization;
  opener: HTMLElement | null;
};

/** Every organization on the server. No record, message, file name, or department name is shown. */
export function ServerOrganizations() {
  const id = useId();
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<AccountLevel | null>(null);
  const [status, setStatus] = useState<OrganizationStatus | null>(null);
  const [sort, setSort] = useState<OrganizationSort>("newest");
  const [offset, setOffset] = useState(0);
  const [openChip, setOpenChip] = useState<"level" | "status" | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogCount = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = typed.trim();
      if (next === search) return;
      setSearch(next);
      setOffset(0);
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [typed, search]);

  const request: ServerOrganizationsRequest = {
    limit: PAGE_SIZE,
    offset,
    search,
    level: level ?? undefined,
    status: status ?? undefined,
    sort_by: SORTS[sort].by,
    sort_order: SORTS[sort].order,
  };
  const query = useQuery({
    ...serverOrganizationsOptions(request),
    enabled: !suspended,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const filters = [search, level, status].filter(Boolean).length;

  function clearAll() {
    setTyped("");
    setSearch("");
    setLevel(null);
    setStatus(null);
    setOffset(0);
    setOpenChip(null);
  }

  function openDialog(
    kind: OrganizationDialogKind,
    organization: ServerOrganization,
    opener: HTMLElement | null,
  ) {
    dialogCount.current += 1;
    setDialog({ key: dialogCount.current, kind, organization, opener });
    setDialogOpen(true);
  }

  return (
    <ServerPage title="Organizations" fill>
      <FilterBar
        label="Search and filter organizations"
        search={{
          id: `${id}-search`,
          label: "Search organizations",
          placeholder: "Organization or owner email",
          maxLength: 100,
          value: typed,
          onChange: setTyped,
        }}
        onClearAll={filters > 1 ? clearAll : null}
        sort={{
          value: sort,
          label: "Sort",
          ariaLabel: "Sort organizations",
          options: SORT_OPTIONS,
          onChange: (next) => {
            setSort(next);
            setOffset(0);
          },
        }}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Refresh organizations"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              aria-hidden="true"
              className={
                query.isFetching && data
                  ? "motion-safe:animate-spin"
                  : undefined
              }
            />
          </Button>
        }
      >
        <FilterChip
          label="Level"
          summary={level ? LEVEL_NAMES[level] : "All"}
          active={level !== null}
          open={openChip === "level"}
          onOpenChange={(open) => setOpenChip(open ? "level" : null)}
          onRemove={
            level
              ? () => {
                  setOpenChip(null);
                  setLevel(null);
                  setOffset(0);
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix={`${id}-level`}
            mode="single"
            availableHeight
            ariaLabel="Level"
            selectedIds={[level ?? "all"]}
            options={LEVEL_OPTIONS}
            onSelect={(optionId) => {
              setLevel(accountLevelSchema.safeParse(optionId).data ?? null);
              setOffset(0);
            }}
          />
        </FilterChip>
        <FilterChip
          label="Status"
          summary={status ? ORGANIZATION_STATUS_WORDS[status] : "All"}
          active={status !== null}
          open={openChip === "status"}
          onOpenChange={(open) => setOpenChip(open ? "status" : null)}
          onRemove={
            status
              ? () => {
                  setOpenChip(null);
                  setStatus(null);
                  setOffset(0);
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix={`${id}-status`}
            mode="single"
            availableHeight
            ariaLabel="Status"
            selectedIds={[status ?? "all"]}
            options={STATUS_OPTIONS}
            onSelect={(optionId) => {
              setStatus(
                organizationStatusSchema.safeParse(optionId).data ?? null,
              );
              setOffset(0);
            }}
          />
        </FilterChip>
      </FilterBar>

      {query.isError ? (
        <ReadError
          message={
            data
              ? "Organizations could not be refreshed. The last list is still shown."
              : "Organizations could not be loaded."
          }
          reference={apiErrorReference(query.error)}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <LoadingRegion
        loading={query.isPending}
        label="Loading organizations…"
        skeleton={
          <DataTableCard>
            <SkeletonRows
              cells={[
                { kind: "text" },
                { kind: "text", width: 144 },
                { kind: "text", width: 72 },
                { kind: "text", width: 48 },
                { kind: "text", width: 80 },
                { kind: "status", width: 64 },
                { kind: "text", width: 64 },
              ]}
              grid="minmax(0,1fr) 14rem 8rem 6rem 8rem 6rem 7rem"
              rows={8}
              seed={53}
            />
          </DataTableCard>
        }
        className="flex min-w-0 flex-1 flex-col xl:min-h-0"
      >
        {data && items.length === 0 && offset === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>
                {filters > 0
                  ? "No organizations match these filters"
                  : "No organizations yet"}
              </EmptyTitle>
              <EmptyDescription>
                {filters > 0
                  ? "Change or clear the filters to see other organizations."
                  : "Organizations created on this server appear here."}
              </EmptyDescription>
            </EmptyHeader>
            {filters > 0 ? (
              <Button type="button" variant="outline" onClick={clearAll}>
                Clear filters
              </Button>
            ) : null}
          </Empty>
        ) : data && pagination ? (
          <DataTableCard className="min-w-0 xl:min-h-0 xl:flex-1">
            <div className="min-w-0 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
              <div className="hidden min-w-0 xl:block">
                <Table aria-label="Organizations" className="table-fixed">
                  <colgroup>
                    {HEADS.map((head) => (
                      <col key={head.label} className={head.width} />
                    ))}
                    <col className="w-28" />
                  </colgroup>
                  <TableHeader className="bg-card sticky top-0 z-10">
                    <TableRow className="hover:bg-transparent">
                      {HEADS.map((head) => (
                        <TableHead
                          key={head.label}
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          {head.label}
                        </TableHead>
                      ))}
                      <TableHead scope="col" className={dataTableHeadClassName}>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((organization) => (
                      <TableRow key={organization.id} className="h-12">
                        <TableCell className="px-3 py-1">
                          <OrganizationName
                            organization={organization}
                            region={region}
                          />
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <OwnerCell organization={organization} />
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          {LEVEL_NAMES[organization.level]}
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <PeopleCell organization={organization} />
                        </TableCell>
                        <TableCell className="text-muted-foreground px-3 py-1 tabular-nums">
                          {lastActivity(organization, region)}
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <StatusWord
                            word={
                              ORGANIZATION_STATUS_WORDS[organization.status]
                            }
                            tone={STATUS_TONES[organization.status]}
                          />
                        </TableCell>
                        <TableCell className="px-3 py-1 text-right">
                          <OrganizationAction
                            organization={organization}
                            onOpen={openDialog}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul
                aria-label="Organizations"
                className="divide-border divide-y xl:hidden"
              >
                {items.map((organization) => (
                  <li
                    key={organization.id}
                    className="flex min-w-0 flex-col gap-3 px-4 py-3 text-sm"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <OrganizationName
                        organization={organization}
                        region={region}
                      />
                      <StatusWord
                        word={ORGANIZATION_STATUS_WORDS[organization.status]}
                        tone={STATUS_TONES[organization.status]}
                        className="shrink-0"
                      />
                    </div>
                    <dl className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1">
                      <dt className="text-muted-foreground">Owner</dt>
                      <dd className="min-w-0">
                        <OwnerCell organization={organization} />
                      </dd>
                      <dt className="text-muted-foreground">Level</dt>
                      <dd className="min-w-0">
                        {LEVEL_NAMES[organization.level]}
                      </dd>
                      <dt className="text-muted-foreground">People</dt>
                      <dd className="min-w-0">
                        <PeopleCell organization={organization} />
                      </dd>
                      <dt className="text-muted-foreground">Last activity</dt>
                      <dd className="min-w-0 tabular-nums">
                        {lastActivity(organization, region)}
                      </dd>
                    </dl>
                    <div>
                      <OrganizationAction
                        organization={organization}
                        onOpen={openDialog}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <nav
              aria-label="Organizations pagination"
              className="bg-card border-border flex min-h-15 shrink-0 flex-wrap items-center justify-between gap-3 border-t px-3 py-2 xl:min-h-12"
            >
              <p
                className="text-muted-foreground text-sm tabular-nums"
                aria-live="polite"
              >
                {pagination.count === 0
                  ? "No organizations on this page"
                  : `${pagination.offset + 1}–${pagination.offset + pagination.count} of ${listTotalText(pagination.total, pagination.totalIsCapped)}`}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0 || query.isFetching}
                  onClick={() =>
                    setOffset((current) => Math.max(0, current - PAGE_SIZE))
                  }
                >
                  <ChevronLeft aria-hidden="true" />
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!pagination.hasMore || query.isFetching}
                  onClick={() => setOffset((current) => current + PAGE_SIZE)}
                >
                  Next
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </nav>
          </DataTableCard>
        ) : null}
      </LoadingRegion>

      {dialog ? (
        <ServerOrganizationDialog
          key={dialog.key}
          kind={dialog.kind}
          organization={dialog.organization}
          open={dialogOpen && !suspended}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}
    </ServerPage>
  );
}

function lastActivity(
  organization: ServerOrganization,
  region: WorkspaceRegion | undefined,
): string {
  return organization.last_activity_at
    ? formatWorkspaceDate(organization.last_activity_at, region)
    : "None yet";
}

function OrganizationName({
  organization,
  region,
}: {
  organization: ServerOrganization;
  region: WorkspaceRegion | undefined;
}) {
  const note = pausedNote(organization, (value) =>
    formatWorkspaceDate(value, region),
  );
  return (
    <div className="min-w-0">
      <p
        className="truncate font-medium max-xl:break-words max-xl:whitespace-normal"
        title={organization.name}
      >
        {organization.name}
      </p>
      {note ? (
        <p className="text-muted-foreground truncate text-xs" title={note}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

function OwnerCell({ organization }: { organization: ServerOrganization }) {
  const owner = organization.owner;
  if (!owner) return <span className="text-muted-foreground">None</span>;
  return (
    <div className="min-w-0">
      <p
        className="truncate max-xl:break-all max-xl:whitespace-normal"
        title={owner.email}
      >
        {owner.email}
      </p>
      {owner.display_name ? (
        <p
          className="text-muted-foreground truncate text-xs"
          title={owner.display_name}
        >
          {owner.display_name}
        </p>
      ) : null}
    </div>
  );
}

function PeopleCell({ organization }: { organization: ServerOrganization }) {
  const guests = guestCountText(organization.guests);
  return (
    <div className="min-w-0">
      <p className="tabular-nums">{organization.people}</p>
      {guests ? (
        <p className="text-muted-foreground text-xs tabular-nums">{guests}</p>
      ) : null}
    </div>
  );
}

function OrganizationAction({
  organization,
  onOpen,
}: {
  organization: ServerOrganization;
  onOpen: (
    kind: OrganizationDialogKind,
    organization: ServerOrganization,
    opener: HTMLElement | null,
  ) => void;
}) {
  const isPaused = organization.status === "paused";
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`${isPaused ? "Resume" : "Pause"} ${organization.name}`}
      onClick={(event) =>
        onOpen(isPaused ? "resume" : "pause", organization, event.currentTarget)
      }
    >
      {isPaused ? "Resume" : "Pause"}
    </Button>
  );
}

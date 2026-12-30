"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DataTableCard,
  dataTableHeadClassName,
} from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  accountStatusSchema,
  serverAccountsOptions,
  type AccountLevel,
  type AccountStatus,
  type ServerAccount,
  type ServerAccountsRequest,
} from "./adapters/server-accounts-api";
import {
  ServerAccountDialog,
  type AccountDialogKind,
} from "./server-account-dialogs";
import {
  ACCOUNT_STATUS_WORDS,
  LEVEL_NAMES,
  licenseNote,
} from "./server-license-rules";
import { ServerPage } from "./server-page";

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;

const STATUS_TONES: Readonly<Record<AccountStatus, StatusTone>> = {
  active: "flow",
  pending: "muted",
  disabled: "danger",
};

const SORTS = {
  newest: { label: "Newest first", by: "created_at", order: "desc" },
  email: { label: "Email A to Z", by: "email", order: "asc" },
  seen: { label: "Last sign-in", by: "last_sign_in_at", order: "desc" },
} as const;
type AccountSort = keyof typeof SORTS;
const SORT_OPTIONS = (Object.keys(SORTS) as AccountSort[]).map((value) => ({
  value,
  label: SORTS[value].label,
}));

const LEVEL_OPTIONS = [
  { id: "all", label: "All levels" },
  ...accountLevelSchema.options.map((id) => ({ id, label: LEVEL_NAMES[id] })),
];
const STATUS_OPTIONS = [
  { id: "all", label: "All" },
  ...accountStatusSchema.options.map((id) => ({
    id,
    label: ACCOUNT_STATUS_WORDS[id],
  })),
];

const HEADS = [
  { label: "Account", width: undefined },
  { label: "Level", width: "w-48" },
  { label: "Own organization", width: "w-44" },
  { label: "Last sign-in", width: "w-28" },
  { label: "Status", width: "w-28" },
] as const;

type OpenDialog = {
  key: number;
  kind: AccountDialogKind;
  account: ServerAccount;
  opener: HTMLElement | null;
};

/** Every account on the server. No part of an organization's work is shown. */
export function ServerAccounts() {
  const id = useId();
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<AccountLevel | null>(null);
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [sort, setSort] = useState<AccountSort>("newest");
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

  const request: ServerAccountsRequest = {
    limit: PAGE_SIZE,
    offset,
    search,
    level: level ?? undefined,
    status: status ?? undefined,
    sort_by: SORTS[sort].by,
    sort_order: SORTS[sort].order,
  };
  const query = useQuery({
    ...serverAccountsOptions(request),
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
    kind: AccountDialogKind,
    account: ServerAccount,
    opener: HTMLElement | null,
  ) {
    dialogCount.current += 1;
    setDialog({ key: dialogCount.current, kind, account, opener });
    setDialogOpen(true);
  }

  return (
    <ServerPage title="Accounts" fill>
      <FilterBar
        label="Search and filter accounts"
        search={{
          id: `${id}-search`,
          label: "Search accounts",
          placeholder: "Email or name",
          maxLength: 100,
          value: typed,
          onChange: setTyped,
        }}
        onClearAll={filters > 1 ? clearAll : null}
        sort={{
          value: sort,
          label: "Sort",
          ariaLabel: "Sort accounts",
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
            aria-label="Refresh accounts"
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
          summary={status ? ACCOUNT_STATUS_WORDS[status] : "All"}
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
              setStatus(accountStatusSchema.safeParse(optionId).data ?? null);
              setOffset(0);
            }}
          />
        </FilterChip>
      </FilterBar>

      {query.isError ? (
        <ReadError
          message={
            data
              ? "Accounts could not be refreshed. The last list is still shown."
              : "Accounts could not be loaded."
          }
          reference={apiErrorReference(query.error)}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <LoadingRegion
        loading={query.isPending}
        label="Loading accounts…"
        skeleton={
          <DataTableCard>
            <SkeletonRows
              cells={[
                { kind: "text" },
                { kind: "text", width: 96 },
                { kind: "text", width: 120 },
                { kind: "text", width: 80 },
                { kind: "status", width: 64 },
              ]}
              grid="minmax(0,1fr) 13rem 13rem 8rem 10rem"
              rows={8}
              seed={47}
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
                  ? "No accounts match these filters"
                  : "No accounts yet"}
              </EmptyTitle>
              <EmptyDescription>
                {filters > 0
                  ? "Change or clear the filters to see other accounts."
                  : "People who get an account on this server appear here."}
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
                <Table aria-label="Accounts" className="table-fixed">
                  <colgroup>
                    {HEADS.map((head) => (
                      <col key={head.label} className={head.width} />
                    ))}
                    <col className="w-48" />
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
                    {items.map((account) => (
                      <TableRow key={account.id} className="h-12">
                        <TableCell className="px-3 py-1">
                          <AccountName account={account} />
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <AccountLevelText account={account} region={region} />
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <OwnOrganization account={account} />
                        </TableCell>
                        <TableCell className="text-muted-foreground px-3 py-1 tabular-nums">
                          {lastSignIn(account, region)}
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <StatusWord
                            word={ACCOUNT_STATUS_WORDS[account.status]}
                            tone={STATUS_TONES[account.status]}
                          />
                        </TableCell>
                        <TableCell className="px-3 py-1">
                          <AccountActions
                            account={account}
                            onOpen={openDialog}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul
                aria-label="Accounts"
                className="divide-border divide-y xl:hidden"
              >
                {items.map((account) => (
                  <li
                    key={account.id}
                    className="flex min-w-0 flex-col gap-3 px-4 py-3 text-sm"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <AccountName account={account} />
                      <StatusWord
                        word={ACCOUNT_STATUS_WORDS[account.status]}
                        tone={STATUS_TONES[account.status]}
                        className="shrink-0"
                      />
                    </div>
                    <dl className="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
                      <dt className="text-muted-foreground">Level</dt>
                      <dd className="min-w-0">
                        <AccountLevelText account={account} region={region} />
                      </dd>
                      <dt className="text-muted-foreground">
                        Own organization
                      </dt>
                      <dd className="min-w-0">
                        <OwnOrganization account={account} />
                      </dd>
                      <dt className="text-muted-foreground">Last sign-in</dt>
                      <dd className="min-w-0 tabular-nums">
                        {lastSignIn(account, region)}
                      </dd>
                    </dl>
                    <AccountActions account={account} onOpen={openDialog} />
                  </li>
                ))}
              </ul>
            </div>
            <nav
              aria-label="Accounts pagination"
              className="bg-card border-border flex min-h-15 shrink-0 flex-wrap items-center justify-between gap-3 border-t px-3 py-2 xl:min-h-12"
            >
              <p
                className="text-muted-foreground text-sm tabular-nums"
                aria-live="polite"
              >
                {pagination.count === 0
                  ? "No accounts on this page"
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
        <ServerAccountDialog
          key={dialog.key}
          kind={dialog.kind}
          account={dialog.account}
          open={dialogOpen && !suspended}
          opener={dialog.opener}
          onClose={() => setDialogOpen(false)}
          onClosed={() => setDialog(null)}
        />
      ) : null}
    </ServerPage>
  );
}

function lastSignIn(
  account: ServerAccount,
  region: WorkspaceRegion | undefined,
): string {
  return account.last_sign_in_at
    ? formatWorkspaceDate(account.last_sign_in_at, region)
    : "Never";
}

function AccountName({ account }: { account: ServerAccount }) {
  return (
    <div className="min-w-0">
      <p
        className="truncate font-medium max-xl:break-all max-xl:whitespace-normal"
        title={account.email}
      >
        {account.email}
      </p>
      {account.display_name ? (
        <p
          className="text-muted-foreground truncate text-xs"
          title={account.display_name}
        >
          {account.display_name}
        </p>
      ) : null}
    </div>
  );
}

function AccountLevelText({
  account,
  region,
}: {
  account: ServerAccount;
  region: WorkspaceRegion | undefined;
}) {
  const note = licenseNote(account.license, (day) =>
    formatWorkspaceDate(day, region),
  );
  const own = Object.keys(account.license?.own_limits ?? {}).length > 0;
  return (
    <div className="min-w-0">
      <p>
        {LEVEL_NAMES[account.level]}
        {own ? (
          <span className="text-muted-foreground"> · own numbers</span>
        ) : null}
      </p>
      {note ? (
        <p className="text-muted-foreground text-xs whitespace-normal">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function OwnOrganization({ account }: { account: ServerAccount }) {
  const organization = account.own_organization;
  if (!organization) return <span className="text-muted-foreground">None</span>;
  return (
    <div className="min-w-0">
      <p className="truncate" title={organization.name}>
        {organization.name}
      </p>
      <p className="text-muted-foreground text-xs">
        {organization.people} {organization.people === 1 ? "person" : "people"}
      </p>
    </div>
  );
}

function AccountActions({
  account,
  onOpen,
}: {
  account: ServerAccount;
  onOpen: (
    kind: AccountDialogKind,
    account: ServerAccount,
    opener: HTMLElement | null,
  ) => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const open = (kind: AccountDialogKind) => onOpen(kind, account, more.current);
  return (
    <div className="flex items-center gap-1 xl:justify-end">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`${account.license ? "Change" : "Give"} license for ${account.email}`}
        onClick={(event) => onOpen("license", account, event.currentTarget)}
      >
        {account.license ? "Change license" : "Give license"}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={more}
              variant="ghost"
              size="icon"
              aria-label={`More for ${account.email}`}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label={`Actions for ${account.email}`}
        >
          {account.license ? (
            <DropdownMenuItem onClick={() => open("end-license")}>
              End license…
            </DropdownMenuItem>
          ) : null}
          {account.status === "active" ? (
            <DropdownMenuItem onClick={() => open("end-sessions")}>
              End sign-ins…
            </DropdownMenuItem>
          ) : null}
          {account.status === "disabled" ? (
            <DropdownMenuItem onClick={() => open("enable")}>
              Enable account…
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              variant="destructive"
              onClick={() => open("disable")}
            >
              Disable account…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

"use client";

import { useId, useState, type Ref } from "react";

import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { TablePagination } from "@/components/ui/table-pagination";
import { cn } from "@/lib/utils";

import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import {
  backupStateLabels,
  type ManageBackupRun,
  type ManageBackupsRequest,
} from "../adapters/backup-api";
import { backupRunStatus } from "../domain/backup-rules";
import { tintRowClassName } from "../../shared/components/row-open-button";
import { StatusWord } from "@/components/ui/status-word";
import { formatBackupTime, useWorkspaceRegion } from "./backup-time";
import { useBackupPause } from "./backup-pause-note";
import { BackupHistorySkeleton } from "./manage-loading-skeletons";

// The list pane of Backup history (MD8, N20), after Sandbox History: the total
// in the head, the shared FilterBar (search, Status, Source and Installation
// chips, Clear all from two items, and Sort), then 40px rows of a status dot
// and word, the name and the requested time. Paging stays server-side.

const SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name", label: "Name" },
] as const;
type BackupOrder = (typeof SORT_OPTIONS)[number]["value"];

const STATUS_FILTERS: readonly {
  id: ManageBackupsRequest["state"];
  label: string;
}[] = [
  { id: "all", label: "All" },
  ...(Object.keys(backupStateLabels) as ManageBackupRun["state"][]).map(
    (state) => ({ id: state, label: backupStateLabels[state] }),
  ),
];

const SOURCE_OPTIONS = [
  { id: "all", label: "Any source" },
  { id: "manual", label: "Manual" },
  { id: "scheduled", label: "Automatic" },
] as const;
const INSTALLATION_OPTIONS = [
  { id: "all", label: "Any installation" },
  { id: "current", label: "Current" },
  { id: "previous", label: "Previous" },
] as const;

type BackupFilterKey = "status" | "source" | "installation";

const filterLabels: Record<BackupFilterKey, string> = {
  status: "Status",
  source: "Source",
  installation: "Installation",
};

export type BackupListBody = "none" | "rows" | "empty" | "no-match" | "no-page";

export function BackupHistoryList({
  listRef,
  headingRef,
  hidden,
  phone,
  runs,
  total,
  totalIsCapped,
  hasMore,
  body,
  loading,
  failure,
  failureReference,
  onRetry,
  selectedId,
  request,
  onRequestChange,
  paged,
  onOpen,
}: {
  listRef: Ref<HTMLOListElement>;
  headingRef: Ref<HTMLHeadingElement>;
  /** On phones the list hides while a backup's detail shows. */
  hidden: boolean;
  phone: boolean;
  runs: readonly ManageBackupRun[];
  total: number;
  /** The server capped `total` at 10,000 (U1 to U5). */
  totalIsCapped?: boolean;
  /** Whether the server has backups after this page (U6). */
  hasMore?: boolean;
  body: BackupListBody;
  loading: boolean;
  failure: "denied" | "unavailable" | null;
  /** The failed history read's request ID, shown as its error reference. */
  failureReference?: string;
  onRetry: () => void;
  selectedId: string | undefined;
  request: ManageBackupsRequest;
  onRequestChange: (next: Partial<ManageBackupsRequest>) => void;
  /** The page footer shows once a page has been read. */
  paged: boolean;
  onOpen: (id: string) => void;
}) {
  const pause = useBackupPause();
  const id = useId();
  const region = useWorkspaceRegion();
  const wide = useFilterBarWideScreen();
  const [openFilter, setOpenFilter] = useState<BackupFilterKey | null>(null);
  const order: BackupOrder =
    request.sort_by === "name"
      ? "name"
      : request.sort_order === "asc"
        ? "oldest"
        : "newest";
  const pinnedKeys: readonly BackupFilterKey[] = [
    "status",
    "source",
    "installation",
  ];
  const isActive = (key: BackupFilterKey) => {
    switch (key) {
      case "status":
        return request.state !== "all";
      case "source":
        return request.provenance !== "all";
      case "installation":
        return request.installation !== "all";
    }
  };
  const summaryFor = (key: BackupFilterKey) => {
    switch (key) {
      case "status":
        return request.state === "all"
          ? "All"
          : (STATUS_FILTERS.find((option) => option.id === request.state)
              ?.label ?? request.state);
      case "source":
        return request.provenance === "all"
          ? "Any"
          : (SOURCE_OPTIONS.find((option) => option.id === request.provenance)
              ?.label ?? request.provenance);
      case "installation":
        return request.installation === "all"
          ? "Any"
          : (INSTALLATION_OPTIONS.find(
              (option) => option.id === request.installation,
            )?.label ?? request.installation);
    }
  };
  const firstInactivePinned = pinnedKeys.find((key) => !isActive(key)) ?? null;
  const visibleKeys = wide
    ? pinnedKeys
    : pinnedKeys.filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowKeys = wide
    ? []
    : pinnedKeys.filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
  const addItems: FilterBarAddItem[] = overflowKeys.map((key) => ({
    key,
    label: filterLabels[key],
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount =
    (request.search.trim() ? 1 : 0) +
    (request.state !== "all" ? 1 : 0) +
    (request.provenance !== "all" ? 1 : 0) +
    (request.installation !== "all" ? 1 : 0);
  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-clip border xl:min-h-0",
        hidden && "hidden",
      )}
    >
      <div className="border-border flex min-h-12 items-center gap-2 border-b px-4 py-2">
        <h2
          ref={headingRef}
          id={`${id}-title`}
          tabIndex={-1}
          data-slot="section-title"
          className="focus-visible:outline-ring font-semibold focus-visible:outline-2"
        >
          History
        </h2>
        {paged ? (
          <span className="text-muted-foreground text-sm tabular-nums">
            {total}
            <span className="sr-only"> backup{total === 1 ? "" : "s"}</span>
          </span>
        ) : null}
      </div>
      <div className="border-border min-w-0 border-b p-3">
        <FilterBar
          label="Search backups controls"
          search={{
            id: `${id}-search`,
            label: "Search backups",
            placeholder: "Search backup history...",
            value: request.search,
            onChange: (search) => onRequestChange({ search }),
          }}
          addFilter={
            addItems.length > 0
              ? { items: addItems, ariaLabel: "Add filter" }
              : null
          }
          onClearAll={
            clearableCount > 1
              ? () => {
                  setOpenFilter(null);
                  onRequestChange({
                    search: "",
                    state: "all",
                    provenance: "all",
                    installation: "all",
                  });
                }
              : null
          }
          sort={{
            value: order,
            label: "Sort",
            ariaLabel: "Sort backups",
            options: SORT_OPTIONS,
            onChange: (value) =>
              onRequestChange({
                sort_by: value === "name" ? "name" : "requested_at",
                sort_order:
                  value === "oldest" || value === "name" ? "asc" : "desc",
              }),
          }}
        >
          {visibleKeys.map((key) => {
            const active = isActive(key);
            return (
              <FilterChip
                key={key}
                label={filterLabels[key]}
                summary={summaryFor(key)}
                active={active}
                open={openFilter === key}
                onOpenChange={(open) => setOpenFilter(open ? key : null)}
                onRemove={
                  active
                    ? () => {
                        setOpenFilter(null);
                        onRequestChange(
                          key === "status"
                            ? { state: "all" }
                            : key === "source"
                              ? { provenance: "all" }
                              : { installation: "all" },
                        );
                      }
                    : undefined
                }
              >
                {key === "status" ? (
                  <ChoiceFilterList
                    idPrefix="backups-status"
                    mode="single"
                    availableHeight
                    ariaLabel="Status"
                    selectedIds={[request.state]}
                    options={STATUS_FILTERS}
                    onSelect={(optionId) => {
                      const next = STATUS_FILTERS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ state: next.id });
                    }}
                  />
                ) : key === "source" ? (
                  <ChoiceFilterList
                    idPrefix="backups-source"
                    mode="single"
                    availableHeight
                    ariaLabel="Source"
                    selectedIds={[request.provenance]}
                    options={SOURCE_OPTIONS}
                    onSelect={(optionId) => {
                      const next = SOURCE_OPTIONS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ provenance: next.id });
                    }}
                  />
                ) : (
                  <ChoiceFilterList
                    idPrefix="backups-installation"
                    mode="single"
                    availableHeight
                    ariaLabel="Installation"
                    selectedIds={[request.installation]}
                    options={INSTALLATION_OPTIONS}
                    onSelect={(optionId) => {
                      const next = INSTALLATION_OPTIONS.find(
                        (option) => option.id === optionId,
                      );
                      if (next) onRequestChange({ installation: next.id });
                    }}
                  />
                )}
              </FilterChip>
            );
          })}
        </FilterBar>
      </div>

      <div className="relative min-h-0 min-w-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain">
        {loading ? (
          <>
            <span role="status" className="sr-only">
              Loading backup history…
            </span>
            <BackupHistorySkeleton />
          </>
        ) : null}
        {failure && failure !== "denied" && pause ? (
          <p className="text-muted-foreground px-4 py-3 text-sm">
            The backup history comes back when the backup finishes.
          </p>
        ) : failure ? (
          <ReadError
            message={
              failure === "denied"
                ? "Only the installation owner can review backups."
                : "Backup history could not be loaded."
            }
            reference={failure === "denied" ? null : failureReference}
            onRetry={onRetry}
            className="m-3"
          />
        ) : null}
        {body === "rows" ? (
          <ol ref={listRef} aria-label="Backup history">
            {runs.map((run) => (
              <li key={run.id}>
                <BackupRow
                  run={run}
                  time={formatBackupTime(run.requested_at, region)}
                  selected={run.id === selectedId}
                  phone={phone}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ol>
        ) : body === "none" ? null : (
          <Empty className="border-0 py-10">
            <EmptyHeader>
              <EmptyTitle>
                {body === "no-match"
                  ? "No backups match these filters"
                  : body === "no-page"
                    ? "No backups on this page"
                    : "No backups yet"}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </div>
      {paged ? (
        <TablePagination
          ariaLabel="Backup pages"
          total={total}
          totalIsCapped={totalIsCapped}
          hasMore={hasMore}
          offset={request.offset}
          rowCount={runs.length}
          pageSize={request.limit}
          onPageIndexChange={(index) =>
            onRequestChange({ offset: index * request.limit })
          }
          onPageSizeChange={(limit) => onRequestChange({ limit })}
          className="shrink-0 px-3 py-2"
        />
      ) : null}
    </section>
  );
}

function BackupRow({
  run,
  time,
  selected,
  phone,
  onOpen,
}: {
  run: ManageBackupRun;
  time: string;
  selected: boolean;
  phone: boolean;
  onOpen: (id: string) => void;
}) {
  const metaId = useId();
  const { word } = backupRunStatus(run);
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={`Inspect ${run.name}`}
      aria-describedby={metaId}
      // The open backup is current, as in Sandbox History.
      aria-current={selected ? "true" : undefined}
      data-state={selected ? "selected" : undefined}
      className={cn(
        // One line per row, 40px from 1280px (DESIGN "Access rows"); two
        // lines on a phone. The open row is the tint only.
        "border-border grid h-auto w-full min-w-0 items-center justify-normal gap-x-3 rounded-none border-b px-3 text-left font-normal whitespace-nowrap",
        tintRowClassName,
        phone
          ? "min-h-14 grid-cols-[minmax(0,1fr)_auto] py-2"
          : "min-h-11 grid-cols-[7rem_minmax(0,1fr)_auto] py-0 xl:h-10 xl:min-h-10",
      )}
      onClick={() => onOpen(run.id)}
    >
      {phone ? (
        <>
          <span title={run.name} className="truncate font-medium">
            {run.name}
          </span>
          <StatusWord
            {...backupRunStatus(run)}
            className="text-sm font-normal"
          />
          <time
            dateTime={run.requested_at}
            className="text-muted-foreground col-span-2 truncate text-xs font-normal tabular-nums"
          >
            {time}
          </time>
        </>
      ) : (
        <>
          <StatusWord
            {...backupRunStatus(run)}
            className="text-sm font-normal"
          />
          <span title={run.name} className="truncate font-medium">
            {run.name}
          </span>
          <time
            dateTime={run.requested_at}
            className="text-muted-foreground text-sm font-normal tabular-nums"
          >
            {time}
          </time>
        </>
      )}
      <span id={metaId} className="sr-only">
        {`${word} · ${time}`}
      </span>
    </Button>
  );
}

"use client";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { formatDateTime } from "../helpers/people";

import { LogOut, Monitor, Smartphone, UsersRound } from "lucide-react";
import { useId, useState, type MouseEvent } from "react";
import { ReadError } from "@/components/ui/read-error";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../../shared/components/filter-bar";
import { SessionsTableSkeleton } from "./table-skeleton";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Card, CardContent } from "@/components/ui/card";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { TablePagination } from "@/components/ui/table-pagination";
import { tintRowClassName } from "../../shared/components/row-open-button";
import { sessionDetail, sessionDeviceWords } from "../helpers/security-policy";
import type { PageResult } from "../../shared/helpers/page-collections";
import {
  defaultAccessSessionsRequest,
  sessionDeviceSchema,
  type AccessAdminSession,
  type AccessAdminSessions,
  type AccessSessionsRequest,
} from "../adapters/security-api";

type SessionSort = "activity" | "person-asc" | "person-desc";

const SESSION_SORT_OPTIONS: readonly {
  value: SessionSort;
  label: string;
}[] = [
  { value: "activity", label: "Last refreshed (newest)" },
  { value: "person-asc", label: "Person (A–Z)" },
  { value: "person-desc", label: "Person (Z–A)" },
];

const SESSION_STATUS_OPTIONS: readonly {
  value: AccessSessionsRequest["status"];
  label: string;
}[] = [
  { value: "all", label: "Any status" },
  { value: "current", label: "Current session" },
  { value: "remote", label: "Other device" },
];

type SecurityPanelProps = {
  sessions:
    | { status: "loading" }
    | {
        status: "error";
        message: string;
        /** The failed read's request ID; a refusal has none (D1.4). */
        reference?: string;
        page?: AccessAdminSessions;
      }
    | { status: "ready"; page: AccessAdminSessions };
  request: AccessSessionsRequest;
  onRequestChange: (request: AccessSessionsRequest) => void;
  onRetry: () => void;
  actions: {
    endAllRemoteSessions: (event: MouseEvent<HTMLElement>) => void;
    endSession: (
      session: AccessAdminSession,
      event: MouseEvent<HTMLElement>,
    ) => void;
  };
};

/** Unique per row: "End session for Eli, Mobile Chrome". */
function endSessionName(session: AccessAdminSession) {
  return `End session for ${session.person_name}, ${sessionDeviceWords(session)}`;
}

type SessionFilterKey = "status" | "device";

export function SecurityPanel({
  sessions,
  request,
  onRequestChange,
  onRetry,
  actions,
}: SecurityPanelProps) {
  const region = useWorkspaceDisplayRegion();
  const searchId = useId();
  const [openFilter, setOpenFilter] = useState<SessionFilterKey | null>(null);
  const wide = useFilterBarWideScreen();
  const response = sessions.status === "loading" ? undefined : sessions.page;
  // A row's End waits for a current list (the Four Moments Rule).
  const endReason =
    sessions.status === "ready"
      ? null
      : sessions.status === "loading"
        ? "Loading sessions…"
        : "Load the sessions again first.";
  const page: PageResult<AccessAdminSession> | undefined = response
    ? {
        kind: "page",
        queryKey: JSON.stringify(request),
        items: response.items,
        ...response.pagination,
      }
    : undefined;
  const sort: SessionSort =
    request.sort_by === "refreshed_at"
      ? "activity"
      : request.sort_order === "asc"
        ? "person-asc"
        : "person-desc";
  const filtered =
    request.search.trim() !== "" ||
    request.status !== "all" ||
    request.device !== "all";
  const hasRemoteSessions =
    sessions.status === "ready" &&
    Boolean(
      page &&
      (filtered ||
        page.total > page.items.filter((session) => session.current).length),
    );
  function changeRequest(change: Partial<AccessSessionsRequest>) {
    onRequestChange({ ...request, ...change, offset: 0 });
  }
  function clearFilters() {
    onRequestChange({ ...defaultAccessSessionsRequest, limit: request.limit });
  }
  const statusActive = request.status !== "all";
  const deviceActive = request.device !== "all";
  const statusSummary = statusActive
    ? (SESSION_STATUS_OPTIONS.find((option) => option.value === request.status)
        ?.label ?? request.status)
    : "Any";
  const deviceSummary = deviceActive ? request.device : "Any";
  const isActive = (key: SessionFilterKey) =>
    key === "status" ? statusActive : deviceActive;
  const firstInactivePinned =
    (["status", "device"] as const).find((key) => !isActive(key)) ?? null;
  const visibleFilters = wide
    ? (["status", "device"] as const)
    : (["status", "device"] as const).filter(
        (key) =>
          isActive(key) || key === firstInactivePinned || openFilter === key,
      );
  const overflowFilters = wide
    ? []
    : (["status", "device"] as const).filter(
        (key) =>
          !isActive(key) && key !== firstInactivePinned && openFilter !== key,
      );
  const addItems: FilterBarAddItem[] = overflowFilters.map((key) => ({
    key,
    label: key === "status" ? "Status" : "Device",
    onSelect: () => setOpenFilter(key),
  }));
  const clearableCount =
    (statusActive ? 1 : 0) +
    (deviceActive ? 1 : 0) +
    (request.search.trim() ? 1 : 0);
  const renderFilter = (key: SessionFilterKey) => {
    const active = isActive(key);
    return (
      <FilterChip
        key={key}
        label={key === "status" ? "Status" : "Device"}
        summary={key === "status" ? statusSummary : deviceSummary}
        active={active}
        open={openFilter === key}
        onOpenChange={(open) => setOpenFilter(open ? key : null)}
        onRemove={
          active
            ? () => {
                setOpenFilter(null);
                changeRequest(
                  key === "status" ? { status: "all" } : { device: "all" },
                );
              }
            : undefined
        }
      >
        {key === "status" ? (
          <ChoiceFilterList
            idPrefix="session-status"
            mode="single"
            availableHeight
            ariaLabel="Status"
            selectedIds={[request.status]}
            options={SESSION_STATUS_OPTIONS.map((option) => ({
              id: option.value,
              label: option.label,
            }))}
            onSelect={(optionId) => {
              const next = SESSION_STATUS_OPTIONS.find(
                (option) => option.value === optionId,
              );
              if (next) changeRequest({ status: next.value });
            }}
          />
        ) : (
          <ChoiceFilterList
            idPrefix="session-device"
            mode="single"
            availableHeight
            ariaLabel="Device"
            selectedIds={[request.device]}
            options={[
              { id: "all", label: "Any device" },
              ...sessionDeviceSchema.options.map((device) => ({
                id: device,
                label: device,
              })),
            ]}
            onSelect={(optionId) => {
              const device = sessionDeviceSchema.options.find(
                (option) => option === optionId,
              );
              if (optionId === "all") changeRequest({ device: "all" });
              else if (device) changeRequest({ device });
            }}
          />
        )}
      </FilterChip>
    );
  };
  function refreshedAt(value: string) {
    return formatDateTime(value, region);
  }

  // The session row grammar: one 40px line from 1280px, with the person,
  // device and sign-in address together, a dot and a word for status, and a
  // ghost verb for the row action.
  const columns: DataTableColumn<AccessAdminSession>[] = [
    {
      id: "person-device",
      header: "Person & device",
      cell: (session) => {
        const DeviceIcon = session.device === "Mobile" ? Smartphone : Monitor;
        const detail = sessionDetail(session);
        return (
          <span className="flex min-w-0 items-center gap-2">
            <DeviceIcon
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0"
            />
            <span className="max-w-[45%] shrink-0 truncate font-medium">
              {session.person_name}
            </span>
            <span className="text-muted-foreground truncate" title={detail}>
              {detail}
            </span>
          </span>
        );
      },
    },
    {
      id: "last-refreshed",
      header: "Last refreshed",
      width: "w-52",
      cell: (session) => (
        <time
          dateTime={session.refreshed_at}
          className="text-muted-foreground tabular-nums"
        >
          {refreshedAt(session.refreshed_at)}
        </time>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "w-40",
      cell: (session) => (
        <span className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className={
              session.current
                ? "bg-flow size-2 shrink-0 rounded-full"
                : "size-2 shrink-0 rounded-full bg-[var(--rule-strong)]"
            }
          />
          {session.current ? "Current session" : "Other device"}
        </span>
      ),
    },
    {
      id: "action",
      header: "Action",
      width: "w-24",
      cell: (session) =>
        session.current ? (
          <span className="text-muted-foreground">
            <span aria-hidden="true">—</span>
            <span className="sr-only">Current session is protected</span>
          </span>
        ) : (
          <DisabledReason reason={endReason}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="relative z-10 px-2"
              aria-label={endSessionName(session)}
              onClick={(event) => actions.endSession(session, event)}
            >
              End
            </Button>
          </DisabledReason>
        ),
    },
  ];

  return (
    <section
      className="access-fill flex min-w-0 flex-col gap-4"
      aria-labelledby="manage-sessions-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            data-slot="section-title"
            id="manage-sessions-heading"
            className="text-xl font-semibold tracking-tight"
          >
            Sessions
          </h2>
          <p className="text-muted-foreground mt-1 text-sm">
            Review signed-in devices across your organization.
          </p>
        </div>
        <DisabledReason
          reason={
            hasRemoteSessions
              ? null
              : (endReason ?? "No remote sessions to end.")
          }
        >
          {/* Incident response: a quiet button in danger ink, whose
              confirmation states the count. */}
          <Button
            type="button"
            variant="outline"
            className="text-danger-text border-danger-rule"
            onClick={actions.endAllRemoteSessions}
          >
            <LogOut data-icon="inline-start" /> End all remote sessions
          </Button>
        </DisabledReason>
      </div>

      <FilterBar
        label="Search sessions controls"
        search={{
          id: searchId,
          label: "Search sessions",
          placeholder: "Person, device or browser",
          value: request.search,
          onChange: (value) => changeRequest({ search: value }),
        }}
        addFilter={addItems.length > 0 ? { items: addItems } : null}
        onClearAll={
          clearableCount > 1
            ? () => {
                setOpenFilter(null);
                changeRequest({ search: "", status: "all", device: "all" });
              }
            : null
        }
        sort={{
          value: sort,
          ariaLabel: "Sort sessions",
          options: SESSION_SORT_OPTIONS,
          onChange: (value) => {
            changeRequest({
              sort_by: value === "activity" ? "refreshed_at" : "person_name",
              sort_order: value === "person-asc" ? "asc" : "desc",
            });
          },
        }}
      >
        {visibleFilters.map(renderFilter)}
      </FilterBar>

      {sessions.status === "error" ? (
        <ReadError
          message={sessions.message}
          reference={sessions.reference}
          onRetry={onRetry}
        />
      ) : null}
      <LoadingRegion
        loading={sessions.status === "loading"}
        label="Loading sessions…"
        skeleton={<SessionsTableSkeleton />}
        className="access-fill"
      >
        {page ? (
          <Card
            aria-label="Active sessions"
            className="access-fill rounded-container w-full min-w-0 overflow-hidden"
          >
            <CardContent className="access-fill min-w-0 p-0">
              {page.total === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UsersRound aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>No sessions match these filters</EmptyTitle>
                    <EmptyDescription>
                      Try another name, device, or status.
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                </Empty>
              ) : (
                <>
                  <ul
                    aria-label="Sessions"
                    className="divide-border min-w-0 divide-y md:hidden"
                  >
                    {page.items.map((session) => {
                      const DeviceIcon =
                        session.device === "Mobile" ? Smartphone : Monitor;
                      return (
                        <li
                          key={session.id}
                          title={`Last refreshed ${refreshedAt(session.refreshed_at)}`}
                          className="flex min-h-14 min-w-0 items-center gap-3 py-2 pr-1 pl-3"
                        >
                          <DeviceIcon
                            aria-hidden="true"
                            className="text-muted-foreground size-6 shrink-0"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {session.person_name}
                            </span>
                            {/* The device line wraps rather than cut the
                                sign-in address. */}
                            <span className="text-muted-foreground block text-xs wrap-anywhere">
                              {sessionDetail(session)}
                            </span>
                            <span className="sr-only">
                              Last refreshed{" "}
                              <time dateTime={session.refreshed_at}>
                                {refreshedAt(session.refreshed_at)}
                              </time>
                            </span>
                          </span>
                          {/* Phones name only the current session; every
                              other row is another device. */}
                          {session.current ? (
                            <span className="inline-flex shrink-0 items-center gap-2 text-sm">
                              <span
                                aria-hidden="true"
                                className="bg-flow size-2 shrink-0 rounded-full"
                              />
                              Current session
                            </span>
                          ) : null}
                          {session.current ? (
                            <span
                              aria-hidden="true"
                              className="inline-block size-11 shrink-0"
                            />
                          ) : (
                            <DisabledReason reason={endReason}>
                              <Button
                                type="button"
                                variant="ghost"
                                className="min-w-11 shrink-0 px-2"
                                aria-label={endSessionName(session)}
                                onClick={(event) =>
                                  actions.endSession(session, event)
                                }
                              >
                                End
                              </Button>
                            </DisabledReason>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <div className="access-fill access-scroll-table hidden min-w-0 md:block">
                    <DataTable
                      label="Sessions"
                      columns={columns}
                      rows={page.items}
                      rowKey={(session) => session.id}
                      rowProps={() => ({ className: tintRowClassName })}
                    />
                  </div>
                </>
              )}
            </CardContent>
            <TablePagination
              ariaLabel="Session pages"
              className="shrink-0 px-3 py-2 lg:py-2"
              total={page.total}
              totalIsCapped={response?.pagination.total_is_capped}
              hasMore={response?.pagination.has_more}
              offset={page.offset}
              rowCount={page.items.length}
              pageSize={request.limit}
              onPageIndexChange={(index) =>
                onRequestChange({
                  ...request,
                  offset: index * request.limit,
                })
              }
              onPageSizeChange={(size) => changeRequest({ limit: size })}
            />
          </Card>
        ) : null}
      </LoadingRegion>
    </section>
  );
}

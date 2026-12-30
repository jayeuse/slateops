"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTableCard } from "@/components/ui/data-table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { StatusDot, type StatusTone } from "@/components/ui/status-word";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { FULL_PAGE_SIZE } from "@/lib/infinite-list-state";

import {
  formatBackupTime,
  useWorkspaceRegion,
} from "../manage/components/backup-time";
import { AuditActivitySkeleton } from "../manage/components/manage-loading-skeletons";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
  partitionPinnedFilterKeys,
  useFilterBarWideScreen,
  type FilterBarAddItem,
} from "../shared/components/filter-bar";
import {
  listServerAuditLogs,
  serverAuditLogsOptions,
  type ServerAuditAction,
  type ServerAuditLog,
} from "./adapters/server-maintenance-api";
import {
  SERVER_AUDIT_ACTION_VERBS,
  SERVER_AUDIT_ENTITY_OPTIONS,
  serverAuditFieldLabel,
  serverAuditKindLabel,
} from "./server-security-helpers";

type ChangeFilterKey = "action" | "kind";
type ChangeSort = "newest" | "oldest";

const ACTION_DOT_TONE: Record<ServerAuditAction, StatusTone> = {
  create: "flow",
  update: "action",
  delete: "danger",
};

const ACTION_OPTIONS = [
  { id: "all", label: "All actions" },
  { id: "create", label: "Created" },
  { id: "update", label: "Changed" },
  { id: "delete", label: "Deleted" },
] as const;

const SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
] as const;

const FILTER_LABELS: Record<ChangeFilterKey, string> = {
  action: "Action",
  kind: "Kind",
};

export function ServerSecurityChanges({ active }: { active: boolean }) {
  const id = useId();
  const region = useWorkspaceRegion();
  const wide = useFilterBarWideScreen();
  const [action, setAction] = useState<ServerAuditAction | "">("");
  const [entityType, setEntityType] = useState("");
  const [sort, setSort] = useState<ChangeSort>("newest");
  const [openFilter, setOpenFilter] = useState<ChangeFilterKey | null>(null);
  const [extra, setExtra] = useState<{
    key: string;
    readAt: number;
    items: ServerAuditLog[];
    nextCursor: string | null;
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<{
    message: string;
    reference?: string;
  } | null>(null);
  const moreController = useRef<AbortController | null>(null);

  const request = useMemo(
    () => ({
      limit: FULL_PAGE_SIZE,
      offset: 0,
      sort_by: "created_at" as const,
      sort_order: sort === "oldest" ? ("asc" as const) : ("desc" as const),
      action: action || undefined,
      entity_type: entityType || undefined,
    }),
    [action, entityType, sort],
  );
  const resetKey = JSON.stringify(request);

  const query = useQuery({
    ...serverAuditLogsOptions(request),
    enabled: active,
  });

  const activeExtra =
    extra && extra.key === resetKey && extra.readAt === query.dataUpdatedAt
      ? extra
      : null;

  const items = useMemo(() => {
    const first = query.data?.items ?? [];
    if (!activeExtra) return first;
    const seen = new Set(first.map((row) => row.id));
    return [
      ...first,
      ...activeExtra.items.filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      }),
    ];
  }, [activeExtra, query.data]);

  const pagination = query.data?.pagination;
  const nextCursor = activeExtra
    ? activeExtra.nextCursor
    : (pagination?.next_cursor ?? null);
  const hasMore = activeExtra
    ? activeExtra.hasMore
    : (pagination?.has_more ?? false);
  const narrowed = Boolean(action || entityType);
  const clearableCount = (action ? 1 : 0) + (entityType ? 1 : 0);

  function resetPaging() {
    moreController.current?.abort();
    moreController.current = null;
    setLoadingMore(false);
    setLoadMoreError(null);
    setExtra(null);
  }

  function clearAll() {
    setOpenFilter(null);
    setAction("");
    setEntityType("");
    resetPaging();
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || !query.data) return;
    const controller = new AbortController();
    moreController.current?.abort();
    moreController.current = controller;
    const keySnapshot = resetKey;
    const readAtSnapshot = query.dataUpdatedAt;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await listServerAuditLogs(
        { ...request, cursor: nextCursor },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setExtra((current) => {
        const previous =
          current &&
          current.key === keySnapshot &&
          current.readAt === readAtSnapshot
            ? current.items
            : [];
        return {
          key: keySnapshot,
          readAt: readAtSnapshot,
          items: [...previous, ...page.items],
          nextCursor: page.pagination.next_cursor,
          hasMore: page.pagination.has_more,
        };
      });
    } catch (caught) {
      if (controller.signal.aborted) return;
      setLoadMoreError({
        message: "More changes could not be loaded.",
        reference: apiErrorReference(caught),
      });
    } finally {
      if (moreController.current === controller) {
        moreController.current = null;
        setLoadingMore(false);
      }
    }
  }

  const pinnedKeys: readonly ChangeFilterKey[] = ["action", "kind"];
  const isActive = (key: ChangeFilterKey) =>
    key === "action" ? Boolean(action) : Boolean(entityType);
  const { visible, overflow } = partitionPinnedFilterKeys(pinnedKeys, {
    wide,
    isActive,
    openFilter,
  });
  const addItems: FilterBarAddItem[] = overflow.map((key) => ({
    key,
    label: FILTER_LABELS[key],
    onSelect: () => setOpenFilter(key),
  }));

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex min-w-0 flex-1 flex-col gap-3 xl:min-h-0"
    >
      <h2 id={`${id}-heading`} className="sr-only">
        Changes
      </h2>
      <FilterBar
        label="Filter server changes"
        addFilter={
          addItems.length > 0
            ? { items: addItems, ariaLabel: "Add filter" }
            : null
        }
        onClearAll={clearableCount > 1 ? clearAll : null}
        sort={{
          value: sort,
          label: "Sort",
          ariaLabel: "Sort changes",
          options: SORT_OPTIONS,
          onChange: (next) => {
            resetPaging();
            setSort(next);
          },
        }}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Refresh changes"
            disabled={query.isFetching}
            onClick={() => {
              resetPaging();
              void query.refetch();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={
                query.isFetching && !query.isPending
                  ? "motion-safe:animate-spin"
                  : undefined
              }
            />
          </Button>
        }
      >
        {visible.map((key) => {
          const activeChip = isActive(key);
          const summary =
            key === "action"
              ? action
                ? SERVER_AUDIT_ACTION_VERBS[action]
                : "All"
              : entityType
                ? serverAuditKindLabel(entityType)
                : "All";
          return (
            <FilterChip
              key={key}
              label={FILTER_LABELS[key]}
              summary={summary}
              active={activeChip}
              open={openFilter === key}
              onOpenChange={(open) => setOpenFilter(open ? key : null)}
              onRemove={
                activeChip
                  ? () => {
                      setOpenFilter(null);
                      resetPaging();
                      if (key === "action") setAction("");
                      else setEntityType("");
                    }
                  : undefined
              }
            >
              {key === "action" ? (
                <ChoiceFilterList
                  idPrefix={`${id}-action`}
                  mode="single"
                  availableHeight
                  ariaLabel="Action"
                  selectedIds={[action || "all"]}
                  options={ACTION_OPTIONS}
                  onSelect={(optionId) => {
                    resetPaging();
                    setAction(
                      optionId === "all" ? "" : (optionId as ServerAuditAction),
                    );
                  }}
                />
              ) : (
                <ChoiceFilterList
                  idPrefix={`${id}-kind`}
                  mode="single"
                  availableHeight
                  ariaLabel="Kind"
                  selectedIds={[entityType]}
                  options={SERVER_AUDIT_ENTITY_OPTIONS}
                  onSelect={(optionId) => {
                    resetPaging();
                    setEntityType(optionId);
                  }}
                />
              )}
            </FilterChip>
          );
        })}
      </FilterBar>

      {query.isError ? (
        <ReadError
          message={
            query.error instanceof ApiError &&
            (query.error.status === 403 || query.error.status === 404)
              ? "Only the server admin can review server changes."
              : query.data
                ? "Changes could not be refreshed. The previous results are still shown."
                : "Changes could not be loaded."
          }
          reference={
            query.error instanceof ApiError && query.error.status === 403
              ? null
              : apiErrorReference(query.error)
          }
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <LoadingRegion
        loading={query.isPending}
        label="Loading changes…"
        skeleton={<AuditActivitySkeleton rows={6} />}
        className="flex min-w-0 flex-1 flex-col xl:min-h-0"
      >
        {query.data && items.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>
                {narrowed
                  ? "No changes match these filters"
                  : "No changes recorded"}
              </EmptyTitle>
              <EmptyDescription>
                {narrowed
                  ? "Change or clear the filters to see other changes."
                  : "Actions by the server admin appear here."}
              </EmptyDescription>
            </EmptyHeader>
            {narrowed ? (
              <Button type="button" variant="outline" onClick={clearAll}>
                Clear filters
              </Button>
            ) : null}
          </Empty>
        ) : query.data ? (
          <DataTableCard className="flex min-w-0 flex-1 flex-col overflow-clip xl:min-h-0">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div
                aria-hidden="true"
                className="bg-card text-muted-foreground sticky top-0 z-10 hidden h-9 grid-cols-[11rem_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 border-b px-3 text-xs font-medium md:grid"
              >
                <span>When</span>
                <span>Change</span>
                <span>Changed fields</span>
              </div>
              <ul
                aria-label="Server changes"
                className="divide-border min-w-0 divide-y"
              >
                {items.map((row) => {
                  const fieldsText =
                    row.changed_fields.length > 0
                      ? row.changed_fields.map(serverAuditFieldLabel).join(", ")
                      : "—";
                  return (
                    <li
                      key={row.id}
                      className="grid min-h-14 w-full min-w-0 grid-cols-1 gap-x-3 gap-y-1 px-3 py-2 text-sm md:min-h-11 md:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1fr)] md:items-center xl:min-h-10 xl:py-1"
                    >
                      <time
                        dateTime={row.created_at}
                        className="text-muted-foreground order-3 truncate text-xs tabular-nums md:order-none md:text-sm"
                      >
                        {formatBackupTime(row.created_at, region)}
                      </time>
                      <span className="flex min-w-0 items-center gap-2">
                        <StatusDot tone={ACTION_DOT_TONE[row.action]} />
                        <span className="min-w-0 break-words">
                          <span className="font-medium">
                            {SERVER_AUDIT_ACTION_VERBS[row.action]}
                          </span>
                          <span className="text-muted-foreground"> · </span>
                          <span>{serverAuditKindLabel(row.entity_type)}</span>
                        </span>
                      </span>
                      <span className="text-muted-foreground min-w-0 break-words">
                        {fieldsText}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
            {loadMoreError ? (
              <div className="border-border border-t p-3">
                <ReadError
                  message={loadMoreError.message}
                  reference={loadMoreError.reference}
                  retrying={loadingMore}
                  onRetry={() => void loadMore()}
                />
              </div>
            ) : null}
            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-sm">
              <span className="text-muted-foreground tabular-nums">
                {items.length}
                {pagination
                  ? ` of ${pagination.total}${pagination.total_is_capped ? "+" : ""}`
                  : ""}{" "}
                {(pagination?.total ?? items.length) === 1
                  ? "change"
                  : "changes"}
              </span>
              {hasMore && nextCursor ? (
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  pending={loadingMore}
                  pendingLabel="Loading…"
                  onClick={() => void loadMore()}
                >
                  Load more
                </Button>
              ) : null}
            </div>
          </DataTableCard>
        ) : null}
      </LoadingRegion>
    </section>
  );
}

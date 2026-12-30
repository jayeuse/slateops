"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DataTableCard,
  dataTableHeadClassName,
} from "@/components/ui/data-table";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import {
  SkeletonRows,
  SkeletonText,
  skeletonWidth,
} from "@/components/ui/skeleton-parts";
import { StatusWord } from "@/components/ui/status-word";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useWorkspaceRegion } from "@/components/systems/manage/components/backup-time";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { apiErrorReference } from "@/lib/api-errors";
import { copyText } from "@/lib/copy-text";
import { formatWorkspaceDateTime } from "@/lib/date-time";
import { listTotalText } from "@/lib/list-pagination";

import {
  serverErrorReference,
  type ServerErrorItem,
} from "./adapters/server-api";
import {
  SERVER_ERRORS_PAGE_SIZE,
  serverErrorsOptions,
} from "./adapters/server-queries";

const COPIED_MS = 4_000;

function ErrorsSkeleton() {
  return (
    <div aria-hidden="true" className="min-w-0">
      <div className="hidden min-w-0 md:block">
        <Table aria-label="Server errors" className="table-fixed">
          <colgroup>
            <col className="w-44" />
            <col className="w-32" />
            <col className="w-28" />
            <col className="w-24" />
            <col />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["Time", "Code", "Status", "Method", "Route"].map((head) => (
                <TableHead key={head} className={dataTableHeadClassName}>
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        </Table>
        <SkeletonRows
          cells={[
            { kind: "text", width: 120 },
            { kind: "text", width: 72 },
            { kind: "status", width: 64 },
            { kind: "text", width: 48 },
            { kind: "text" },
          ]}
          grid="11rem 8rem 7rem 6rem minmax(0,1fr)"
          rows={8}
          seed={41}
          rowClassName="gap-0 md:gap-0"
        />
      </div>
      <ul className="divide-border divide-y md:hidden">
        {Array.from({ length: 5 }, (_, index) => (
          <li key={index} className="space-y-2 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <SkeletonText
                size="label"
                width={skeletonWidth(43, index, 45, 75)}
              />
              <SkeletonText size="caption" width={56} />
            </div>
            <SkeletonText size="caption" width={160} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Paged server errors list, newest first. Keeps no customer content. */
export function ServerErrors() {
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const [offset, setOffset] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const query = useQuery({
    ...serverErrorsOptions(SERVER_ERRORS_PAGE_SIZE, offset),
    enabled: !suspended,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const data = query.data;
  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const hasPrevious = offset > 0;
  const hasNext = pagination?.hasMore ?? false;
  const rangeLabel = pagination
    ? pagination.count === 0
      ? listTotalText(pagination.total, pagination.totalIsCapped) === "0"
        ? "0 errors"
        : `0 of ${listTotalText(pagination.total, pagination.totalIsCapped)}`
      : `${pagination.offset + 1}–${pagination.offset + pagination.count} of ${listTotalText(pagination.total, pagination.totalIsCapped)}`
    : "";

  const copyId = (requestId: string) => {
    void copyText(requestId).then((ok) => {
      if (ok) setCopiedId(requestId);
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 xl:h-full xl:min-h-0">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Errors
        </h1>
        <Button
          type="button"
          variant="ghost"
          aria-disabled={query.isFetching || undefined}
          aria-busy={query.isFetching || undefined}
          onClick={() => {
            if (!query.isFetching) void query.refetch();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              query.isFetching ? "motion-safe:animate-spin" : undefined
            }
          />
          Refresh
        </Button>
      </header>

      {query.isError && data ? (
        <div className="shrink-0">
          <ReadError
            message="Errors could not be refreshed. Showing the last loaded page."
            reference={apiErrorReference(query.error)}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : null}

      <DataTableCard className="min-w-0 xl:min-h-0 xl:flex-1">
        <div className="min-w-0 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
          <LoadingRegion
            loading={query.isPending && !data}
            label="Loading server errors…"
            skeleton={<ErrorsSkeleton />}
          >
            {query.isError && !data ? (
              <div className="p-4">
                <ReadError
                  message="Server errors could not be loaded."
                  reference={apiErrorReference(query.error)}
                  onRetry={() => void query.refetch()}
                />
              </div>
            ) : items.length === 0 ? (
              <p className="text-muted-foreground px-4 py-10 text-center text-sm">
                No server errors.
              </p>
            ) : (
              <>
                <div className="hidden min-w-0 md:block">
                  <Table aria-label="Server errors" className="table-fixed">
                    <colgroup>
                      <col className="w-48" />
                      <col className="w-36" />
                      <col className="w-28" />
                      <col className="w-24" />
                      <col />
                    </colgroup>
                    <TableHeader className="bg-card sticky top-0 z-10">
                      <TableRow className="hover:bg-transparent">
                        {["Time", "Code", "Status", "Method", "Route"].map(
                          (head) => (
                            <TableHead
                              key={head}
                              scope="col"
                              className={dataTableHeadClassName}
                            >
                              {head}
                            </TableHead>
                          ),
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((item) => (
                        <ErrorTableRow
                          key={item.request_id}
                          item={item}
                          time={formatWorkspaceDateTime(
                            item.occurred_at,
                            region,
                          )}
                          copied={copiedId === item.request_id}
                          onCopy={() => copyId(item.request_id)}
                        />
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <ul
                  aria-label="Server errors"
                  className="divide-border divide-y md:hidden"
                >
                  {items.map((item) => (
                    <ErrorMobileRow
                      key={item.request_id}
                      item={item}
                      time={formatWorkspaceDateTime(item.occurred_at, region)}
                      copied={copiedId === item.request_id}
                      onCopy={() => copyId(item.request_id)}
                    />
                  ))}
                </ul>
              </>
            )}
          </LoadingRegion>
        </div>

        {pagination ? (
          <nav
            aria-label="Errors pagination"
            className="bg-card border-border flex min-h-15 shrink-0 flex-wrap items-center justify-between gap-3 border-t px-3 py-2 xl:min-h-12"
          >
            <p
              className="text-muted-foreground text-sm tabular-nums"
              aria-live="polite"
            >
              {rangeLabel}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasPrevious || query.isFetching}
                onClick={() =>
                  setOffset((current) =>
                    Math.max(0, current - SERVER_ERRORS_PAGE_SIZE),
                  )
                }
              >
                <ChevronLeft aria-hidden="true" />
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasNext || query.isFetching}
                onClick={() =>
                  setOffset((current) => current + SERVER_ERRORS_PAGE_SIZE)
                }
              >
                Next
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </nav>
        ) : null}
      </DataTableCard>
    </div>
  );
}

function ErrorCodeCell({
  requestId,
  copied,
  onCopy,
}: {
  requestId: string;
  copied: boolean;
  onCopy: () => void;
}) {
  const shortCode = serverErrorReference(requestId);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <code title={requestId} className="font-mono text-xs tabular-nums">
        {shortCode}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Copy error code ${shortCode}`}
        onClick={onCopy}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
      {copied ? (
        <span role="status" className="sr-only">
          Error code copied
        </span>
      ) : null}
    </span>
  );
}

function ErrorTableRow({
  item,
  time,
  copied,
  onCopy,
}: {
  item: ServerErrorItem;
  time: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <TableRow className="h-11">
      <TableCell className="text-muted-foreground px-3 py-1 tabular-nums">
        <time dateTime={item.occurred_at}>{time}</time>
      </TableCell>
      <TableCell className="px-3 py-1">
        <ErrorCodeCell
          requestId={item.request_id}
          copied={copied}
          onCopy={onCopy}
        />
      </TableCell>
      <TableCell className="px-3 py-1 tabular-nums">
        <StatusWord word={String(item.status)} tone="danger" />
      </TableCell>
      <TableCell className="px-3 py-1 font-mono text-xs">
        {item.method}
      </TableCell>
      <TableCell className="min-w-0 truncate px-3 py-1" title={item.route}>
        {item.route}
      </TableCell>
    </TableRow>
  );
}

function ErrorMobileRow({
  item,
  time,
  copied,
  onCopy,
}: {
  item: ServerErrorItem;
  time: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <li className="space-y-1 px-4 py-3 text-sm">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 font-mono text-xs break-all">
          {item.method} {item.route}
        </span>
        <StatusWord
          word={String(item.status)}
          tone="danger"
          className="shrink-0 tabular-nums"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <time
          dateTime={item.occurred_at}
          className="text-muted-foreground text-xs tabular-nums"
        >
          {time}
        </time>
        <ErrorCodeCell
          requestId={item.request_id}
          copied={copied}
          onCopy={onCopy}
        />
      </div>
    </li>
  );
}

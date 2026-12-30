"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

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
import {
  jobKindLabel,
  jobStatus,
} from "@/components/systems/manage/domain/job-rules";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceNumber } from "@/lib/date-time";

import { isJobsUnavailable, summarizeServerJobs } from "./adapters/server-api";
import { serverJobsOptions } from "./adapters/server-queries";

function JobsSkeleton() {
  return (
    <div aria-hidden="true" className="min-w-0">
      <div className="hidden min-w-0 md:block">
        <Table aria-label="Job counts" className="table-fixed">
          <colgroup>
            <col />
            <col className="w-40" />
            <col className="w-28" />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["Kind", "State", "Count"].map((head) => (
                <TableHead
                  key={head}
                  className={
                    head === "Count"
                      ? `${dataTableHeadClassName} text-right`
                      : dataTableHeadClassName
                  }
                >
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        </Table>
        <SkeletonRows
          cells={[
            { kind: "text", width: 160 },
            { kind: "status", width: 72 },
            { kind: "number", width: 32 },
          ]}
          grid="minmax(0,1fr) 10rem 7rem"
          rows={6}
          seed={53}
          rowClassName="gap-0 md:gap-0"
        />
      </div>
      <ul className="divide-border divide-y md:hidden">
        {Array.from({ length: 4 }, (_, index) => (
          <li
            key={index}
            className="flex items-center justify-between gap-3 px-4 py-3"
          >
            <SkeletonText
              size="label"
              width={skeletonWidth(57, index, 40, 70)}
            />
            <SkeletonText size="caption" width={56} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Read-only job counts per kind and state across all organizations. */
export function ServerJobs() {
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const query = useQuery({
    ...serverJobsOptions(),
    enabled: !suspended,
  });

  const data = query.data;
  const counts = data?.counts ?? [];
  const summary = data ? summarizeServerJobs(counts) : null;
  const errorMessage = isJobsUnavailable(query.error)
    ? "Job counts are unavailable right now."
    : "Job counts could not be loaded.";

  return (
    <div className="flex min-w-0 flex-col gap-4 xl:h-full xl:min-h-0">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Jobs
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

      {summary?.noWaitingOrFailed ? (
        <p role="status" className="text-muted-foreground shrink-0 text-sm">
          No jobs are waiting or failed.
        </p>
      ) : null}

      {query.isError && data ? (
        <div className="shrink-0">
          <ReadError
            message={
              isJobsUnavailable(query.error)
                ? "Job counts are unavailable right now. Showing the last loaded counts."
                : "Job counts could not be refreshed. Showing the last loaded counts."
            }
            reference={apiErrorReference(query.error)}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : null}

      <DataTableCard className="min-w-0 xl:min-h-0 xl:flex-1">
        <div className="min-w-0 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
          <LoadingRegion
            loading={query.isPending && !data}
            label="Loading job counts…"
            skeleton={<JobsSkeleton />}
          >
            {query.isError && !data ? (
              <div className="p-4">
                <ReadError
                  message={errorMessage}
                  reference={apiErrorReference(query.error)}
                  onRetry={() => void query.refetch()}
                />
              </div>
            ) : counts.length === 0 ? (
              <p className="text-muted-foreground px-4 py-10 text-center text-sm">
                No jobs recorded.
              </p>
            ) : (
              <>
                <div className="hidden min-w-0 md:block">
                  <Table aria-label="Job counts" className="table-fixed">
                    <colgroup>
                      <col />
                      <col className="w-40" />
                      <col className="w-28" />
                    </colgroup>
                    <TableHeader className="bg-card sticky top-0 z-10">
                      <TableRow className="hover:bg-transparent">
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          Kind
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={dataTableHeadClassName}
                        >
                          State
                        </TableHead>
                        <TableHead
                          scope="col"
                          className={`${dataTableHeadClassName} text-right`}
                        >
                          Count
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {counts.map((row) => {
                        const status = jobStatus(row.state);
                        return (
                          <TableRow
                            key={`${row.kind}:${row.state}`}
                            className="h-10"
                          >
                            <TableCell className="truncate px-3 py-1 font-medium">
                              {jobKindLabel(row.kind)}
                            </TableCell>
                            <TableCell className="px-3 py-1">
                              <StatusWord
                                word={status.word}
                                tone={status.tone}
                              />
                            </TableCell>
                            <TableCell className="px-3 py-1 text-right tabular-nums">
                              {formatWorkspaceNumber(row.count, region)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                <ul
                  aria-label="Job counts"
                  className="divide-border divide-y md:hidden"
                >
                  {counts.map((row) => {
                    const status = jobStatus(row.state);
                    return (
                      <li
                        key={`${row.kind}:${row.state}`}
                        className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-sm"
                      >
                        <div className="min-w-0 space-y-1">
                          <p className="truncate font-medium">
                            {jobKindLabel(row.kind)}
                          </p>
                          <StatusWord word={status.word} tone={status.tone} />
                        </div>
                        <span className="shrink-0 font-semibold tabular-nums">
                          {formatWorkspaceNumber(row.count, region)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </LoadingRegion>
        </div>
      </DataTableCard>
    </div>
  );
}

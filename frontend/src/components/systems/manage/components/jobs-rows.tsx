"use client";

import type { FocusEvent, RefObject } from "react";
import {
  Fragment,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Route } from "next";
import { MoreHorizontal, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { dataTableHeadClassName } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { cn } from "@/lib/utils";

import { manageJobIdentity, type ManageJob } from "../adapters/jobs-api";
import {
  JOB_EMPTY,
  jobActions,
  jobAttempts,
  jobKindLabel,
  jobOtherTime,
  jobProblem,
  jobStatus,
  jobSubject,
  jobTime,
} from "../domain/job-rules";
import { StatusWord } from "@/components/ui/status-word";

/** A job state as a dot and a word. */
function JobStatusWord({ state }: { state: string }) {
  return <StatusWord {...jobStatus(state)} />;
}

/**
 * The subject in ink. A subject with a record keeps its link, underlined on
 * hover and focus; its name stays the subject. In list rows the subject
 * wraps, because Jobs has no detail that shows it in full (MD19).
 */
function Subject({ job, list }: { job: ManageJob; list: boolean }) {
  const name = jobSubject(job);
  const fit = list ? "break-words" : "truncate";
  return job.subjectLink ? (
    <GuardedWorkspaceLink
      href={job.subjectLink as Route}
      title={name}
      className={cn(
        "text-foreground focus-visible:outline-ring min-w-0 font-medium underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2",
        fit,
        list && "inline-flex min-h-11 items-center",
      )}
    >
      {name}
    </GuardedWorkspaceLink>
  ) : (
    <span title={name} className={cn("min-w-0 font-medium", fit)}>
      {name}
    </span>
  );
}

/**
 * The one time of a row; a next run says so, a last attempt is the default.
 * The other time, when it adds a fact, is in the title and for screen readers.
 */
function When({
  job,
  formatTime,
}: {
  job: ManageJob;
  formatTime: (value: string) => string;
}) {
  const { label, at } = jobTime(job);
  const other = jobOtherTime(job);
  const otherText = other ? `${other.label} ${formatTime(other.at)}` : null;
  return (
    <span className="tabular-nums" title={otherText ?? undefined}>
      {label === "Next run" ? (
        <span className="text-muted-foreground">Next </span>
      ) : (
        <span className="sr-only">Last attempt </span>
      )}
      {at ? <time dateTime={at}>{formatTime(at)}</time> : JOB_EMPTY}
      {otherText ? <span className="sr-only">. {otherText}</span> : null}
    </span>
  );
}

/** Retry in a row menu, only on a row the server lets you retry. */
function RowMenu({
  job,
  blocked,
  onRetry,
}: {
  job: ManageJob;
  blocked: boolean;
  onRetry: (job: ManageJob) => void;
}) {
  const actions = jobActions(job);
  if (!actions.length) return null;
  const name = jobSubject(job);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="shrink-0"
            aria-label={`Actions for ${name}`}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="slim-ui min-w-36">
        <DropdownMenuItem
          aria-label={`Retry ${name}`}
          disabled={blocked}
          onClick={() => onRetry(job)}
        >
          <RotateCcw aria-hidden="true" />
          Retry
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const cellClassName = "h-10 px-3 py-0";

type JobListRowProps = {
  rows: readonly ManageJob[];
  formatTime: (value: string) => string;
  blocked: boolean;
  onRetry: (job: ManageJob) => void;
  scrollElement: HTMLElement | null;
  pendingFocusId: string | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
};

function JobsList({
  rows,
  formatTime,
  blocked,
  onRetry,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  empty,
}: JobListRowProps & { empty: string }) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId: manageJobIdentity,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 56,
    retainedIds: [pendingFocusId],
    scrollToIndexRef,
  });
  if (!rows.length) {
    return (
      <p className="text-muted-foreground py-8 text-center text-sm">{empty}</p>
    );
  }
  return (
    <ul
      ref={listRef}
      aria-label="Jobs"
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
        const job = rows[item.index]!;
        const problem = jobProblem(job);
        const attempts = jobAttempts(job.attempts);
        return (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-job-id={manageJobIdentity(job)}
            tabIndex={-1}
            style={
              windowRows.virtualized
                ? {
                    transform: `translateY(${item.start - windowRows.margin}px)`,
                  }
                : undefined
            }
            className={cn(
              "flex min-w-0 scroll-mb-16 items-start gap-1 pt-2 pr-1 pb-2 pl-3 outline-none xl:scroll-mb-0",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 w-full border-b",
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-h-11 min-w-0 items-center justify-between gap-3">
                <Subject job={job} list />
                <span className="shrink-0 text-sm">
                  <JobStatusWord state={job.state} />
                </span>
              </div>
              <p className="text-muted-foreground truncate text-xs">
                {jobKindLabel(job.kind)} ·{" "}
                <When job={job} formatTime={formatTime} />
                {attempts ? ` · ${attempts}` : null}
              </p>
              {problem ? (
                <p className="text-muted-foreground mt-1 text-xs break-words">
                  {problem}
                </p>
              ) : null}
            </div>
            {/* The menu column keeps its width, so state words line up. */}
            {jobActions(job).length ? (
              <RowMenu job={job} blocked={blocked} onRetry={onRetry} />
            ) : (
              <span aria-hidden="true" className="size-11 shrink-0" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

type JobTableEntry =
  | { kind: "job"; job: ManageJob; jobIndex: number }
  | { kind: "problem"; job: ManageJob; jobIndex: number; problem: string };

const getJobTableEntryId = (entry: JobTableEntry) =>
  entry.kind === "job"
    ? manageJobIdentity(entry.job)
    : `${manageJobIdentity(entry.job)}:problem`;

function JobTableJobRow({
  job,
  formatTime,
  blocked,
  onRetry,
  measureRef,
  dataIndex,
  ariaRowIndex,
  describedBy,
}: {
  job: ManageJob;
  formatTime: (value: string) => string;
  blocked: boolean;
  onRetry: (job: ManageJob) => void;
  measureRef?: (element: HTMLTableRowElement | null) => void;
  dataIndex: number;
  ariaRowIndex: number | undefined;
  describedBy: string | undefined;
}) {
  return (
    <TableRow
      ref={measureRef}
      data-index={dataIndex}
      data-job-id={manageJobIdentity(job)}
      aria-rowindex={ariaRowIndex}
      aria-describedby={describedBy}
      tabIndex={-1}
      className={cn(
        "h-10 scroll-mb-16 outline-none xl:scroll-mb-0",
        describedBy && "border-b-0",
      )}
    >
      <TableCell className={cn(cellClassName, "text-sm")}>
        <JobStatusWord state={job.state} />
      </TableCell>
      <TableCell className={cn(cellClassName, "truncate")}>
        {jobKindLabel(job.kind)}
      </TableCell>
      <TableCell className={cellClassName}>
        <span className="flex min-w-0">
          <Subject job={job} list={false} />
        </span>
      </TableCell>
      <TableCell className={cn(cellClassName, "truncate")}>
        <When job={job} formatTime={formatTime} />
      </TableCell>
      <TableCell className={cn(cellClassName, "pr-1 tabular-nums")}>
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span>{job.attempts > 0 ? job.attempts : JOB_EMPTY}</span>
          <RowMenu job={job} blocked={blocked} onRetry={onRetry} />
        </span>
      </TableCell>
    </TableRow>
  );
}

function JobsTable({
  rows,
  formatTime,
  blocked,
  onRetry,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  total,
  totalIsCapped,
  empty,
}: JobListRowProps & {
  total: number | null;
  totalIsCapped: boolean;
  empty: string;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const rawScrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const baseId = useId();
  const [focusedJobId, setFocusedJobId] = useState<string | null>(null);
  const displayRows = useMemo<JobTableEntry[]>(() => {
    const list: JobTableEntry[] = [];
    rows.forEach((job, jobIndex) => {
      list.push({ kind: "job", job, jobIndex });
      const problem = jobProblem(job);
      if (problem) list.push({ kind: "problem", job, jobIndex, problem });
    });
    return list;
  }, [rows]);
  const flatIndexByJobIndex = useMemo(() => {
    const map: number[] = Array.from({ length: rows.length });
    displayRows.forEach((entry, flatIndex) => {
      if (entry.kind === "job") map[entry.jobIndex] = flatIndex;
    });
    return map;
  }, [displayRows, rows.length]);
  useLayoutEffect(() => {
    scrollToIndexRef.current = (jobIndex) => {
      const flatIndex = flatIndexByJobIndex[jobIndex];
      if (flatIndex !== undefined) rawScrollToIndexRef.current?.(flatIndex);
    };
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [flatIndexByJobIndex, scrollToIndexRef]);
  const windowRows = useInfiniteRows({
    items: displayRows,
    getId: getJobTableEntryId,
    scrollElement,
    containerRef: bodyRef,
    rowSelector: "tr[data-index]",
    initialEstimate: 40,
    retainedIds: [
      pendingFocusId,
      pendingFocusId ? `${pendingFocusId}:problem` : null,
      focusedJobId ? `${focusedJobId}:problem` : null,
    ],
    scrollToIndexRef: rawScrollToIndexRef,
  });
  return (
    <table
      data-slot="table"
      aria-label="Jobs"
      aria-rowcount={
        windowRows.virtualized
          ? totalIsCapped
            ? -1
            : (total ?? rows.length) + 1
          : undefined
      }
      className="w-full table-fixed caption-bottom text-sm"
      onFocusCapture={(event: FocusEvent<HTMLElement>) => {
        windowRows.focusProps.onFocusCapture(event);
        const jobId = (event.target as HTMLElement).closest<HTMLElement>(
          "tr[data-job-id]",
        )?.dataset.jobId;
        if (jobId) setFocusedJobId(jobId);
      }}
      onBlurCapture={(event: FocusEvent<HTMLElement>) => {
        windowRows.focusProps.onBlurCapture(event);
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusedJobId(null);
      }}
    >
      <colgroup>
        <col className="w-32" />
        <col className="w-36" />
        <col />
        <col className="w-52" />
        <col className="w-28" />
      </colgroup>
      <TableHeader className="bg-card sticky top-0 z-10">
        <TableRow className="hover:bg-transparent">
          {["State", "Job", "Subject", "When", "Attempts"].map((head) => (
            <TableHead key={head} className={dataTableHeadClassName}>
              {head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody ref={bodyRef}>
        {displayRows.length ? (
          windowRows.virtualItems.map((item, position) => {
            const entry = displayRows[item.index]!;
            const gap = windowRows.gapBefore(position);
            const problemId =
              entry.kind === "job" && jobProblem(entry.job)
                ? `${baseId}-problem-${entry.jobIndex}`
                : undefined;
            return (
              <Fragment key={item.key}>
                {gap > 0 ? (
                  <tr
                    aria-hidden="true"
                    role="presentation"
                    data-spacer="true"
                    className="border-0"
                  >
                    <td colSpan={5} className="p-0" style={{ height: gap }} />
                  </tr>
                ) : null}
                {entry.kind === "job" ? (
                  <JobTableJobRow
                    job={entry.job}
                    formatTime={formatTime}
                    blocked={blocked}
                    onRetry={onRetry}
                    measureRef={windowRows.measureElement}
                    dataIndex={item.index}
                    ariaRowIndex={
                      windowRows.virtualized ? entry.jobIndex + 2 : undefined
                    }
                    describedBy={problemId}
                  />
                ) : (
                  <TableRow
                    ref={windowRows.measureElement}
                    data-index={item.index}
                    role="presentation"
                    className="hover:bg-transparent"
                  >
                    <TableCell className="p-0" />
                    <TableCell
                      id={`${baseId}-problem-${entry.jobIndex}`}
                      colSpan={4}
                      className="text-muted-foreground px-3 pt-0 pb-3 text-sm [overflow-wrap:anywhere] whitespace-normal"
                    >
                      {entry.problem}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })
        ) : (
          <TableRow className="hover:bg-transparent">
            <TableCell colSpan={5} className="py-8 text-center text-sm">
              {empty}
            </TableCell>
          </TableRow>
        )}
        {windowRows.trailing > 0 ? (
          <tr
            aria-hidden="true"
            role="presentation"
            data-spacer="true"
            className="border-0"
          >
            <td
              colSpan={5}
              className="p-0"
              style={{ height: windowRows.trailing }}
            />
          </tr>
        ) : null}
      </TableBody>
    </table>
  );
}

/**
 * Jobs rows (MD9): from 1280px a virtualized table of 40px one-line rows
 * (state, kind, subject, when, attempts), with a recorded problem on a second
 * line; below 1280px a virtualized list whose rows add the full problem on
 * their own line, because the table cut the subject at 1024 (MD19). Retry
 * sits in a row menu.
 */
export function JobsRows({
  rows,
  list,
  formatTime,
  blocked,
  onRetry,
  empty,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  total,
  totalIsCapped,
}: {
  rows: readonly ManageJob[];
  /** List rows below 1280px; the table from there. */
  list: boolean;
  formatTime: (value: string) => string;
  /** True while commands wait for a read, a command, or a recovery. */
  blocked: boolean;
  onRetry: (job: ManageJob) => void;
  empty: string;
  scrollElement: HTMLElement | null;
  pendingFocusId: string | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  total: number | null;
  totalIsCapped: boolean;
}) {
  const shared: JobListRowProps = {
    rows,
    formatTime,
    blocked,
    onRetry,
    scrollElement,
    pendingFocusId,
    scrollToIndexRef,
  };
  return list ? (
    <JobsList {...shared} empty={empty} />
  ) : (
    <JobsTable
      {...shared}
      total={total}
      totalIsCapped={totalIsCapped}
      empty={empty}
    />
  );
}

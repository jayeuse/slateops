"use client";

import { useEffect, useId, useState, type ReactNode, type Ref } from "react";
import { ChevronLeft, Copy, Download, RotateCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { copyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";

import { failureLabel, type ManageBackupRun } from "../adapters/backup-api";
import {
  backupExportReason,
  backupRestartWords,
  backupRunStatus,
  backupScheduleAtRequest,
  shortSnapshotId,
} from "../domain/backup-rules";
import { StatusWord } from "@/components/ui/status-word";
import { useBackupEnvironment } from "./backup-environment";
import { formatBackupTime, useWorkspaceRegion } from "./backup-time";
import { BackupDetailSkeleton } from "./manage-loading-skeletons";

// One backup's detail (MD8), after Sandbox History: the name, status and
// installation in the head; the facts as label-left rows; then the export
// action with its reason when it cannot run. Restoring stays a server-side
// procedure: the detail links to it and offers no browser restore.

function at(
  value: string | null,
  region: ReturnType<typeof useWorkspaceRegion>,
) {
  return value === null ? "—" : formatBackupTime(value, region);
}

export function BackupDetail({
  run,
  loading = false,
  hidden,
  phone,
  headingRef,
  exportButtonRef,
  onPrepareExport,
  exportPending,
  onRetry,
  retryPending = false,
  onBack,
  children,
}: {
  run: ManageBackupRun | undefined;
  /** The history read is running and no run is selected yet. */
  loading?: boolean;
  /** On phones the detail hides while the list shows. */
  hidden: boolean;
  phone: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  exportButtonRef: Ref<HTMLButtonElement>;
  /** Opens Prepare encrypted backup; absent for an account that may not export. */
  onPrepareExport: ((run: ManageBackupRun) => void) | null;
  exportPending: boolean;
  /** Queues a retry of a failed run from the current installation. */
  onRetry?: ((run: ManageBackupRun) => void) | null;
  retryPending?: boolean;
  onBack: () => void;
  /** The routed encrypted backup, under the facts. */
  children?: ReactNode;
}) {
  const env = useBackupEnvironment();
  const region = useWorkspaceRegion();
  const exportReasonId = useId();
  if (!run)
    return (
      <div
        className={cn(
          "bg-card border-card-edge shadow-card rounded-container @container/detail flex min-w-0 flex-col gap-4 border xl:min-h-0 xl:overflow-y-auto",
          hidden && "hidden",
        )}
      >
        {phone ? <BackButton onBack={onBack} /> : null}
        {children ? (
          <div className="p-4">{children}</div>
        ) : loading ? (
          <>
            <span role="status" className="sr-only">
              Loading backup details…
            </span>
            <BackupDetailSkeleton />
          </>
        ) : (
          <Empty className="border-0 py-10">
            <EmptyHeader>
              <EmptyTitle>Select a backup to see its details.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    );
  const exportReason = backupExportReason(run);
  const facts: [string, ReactNode][] = [
    ["Requested", at(run.requested_at, region)],
    ["Source", run.provenance === "manual" ? "Manual" : "Automatic"],
    ["Schedule then", backupScheduleAtRequest(run)],
    ["Started", at(run.started_at, region)],
    ["Finished", at(run.finished_at, region)],
    ["Snapshot", run.snapshot_id ? <Snapshot id={run.snapshot_id} /> : "—"],
    [
      "Verification",
      run.verified_at
        ? `Verified · ${formatBackupTime(run.verified_at, region)}`
        : "Not verified",
    ],
    [
      "Server restart",
      backupRestartWords(run, (value) => formatBackupTime(value, region)),
    ],
  ];
  if (run.failure_code) facts.push(["Failure", failureLabel(run.failure_code)]);
  if (run.expired_at)
    facts.push(["Confirmed expiry", formatBackupTime(run.expired_at, region)]);
  facts.push([
    "Restore",
    <span key="restore" className="block">
      {env.restoreText}
    </span>,
  ]);
  const canRetry =
    Boolean(onRetry) &&
    run.state === "failed" &&
    run.installation === "current";
  return (
    <section
      aria-label="Selected backup"
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container @container/detail flex min-w-0 flex-col border xl:min-h-0 xl:overflow-clip",
        hidden && "hidden",
      )}
    >
      {phone ? <BackButton onBack={onBack} /> : null}
      <div className="border-border flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          data-slot="section-title"
          title={run.name}
          className={cn(
            "min-w-0 text-lg font-semibold outline-none",
            phone ? "basis-full [overflow-wrap:anywhere]" : "truncate",
          )}
        >
          {run.name}
        </h2>
        <StatusWord {...backupRunStatus(run)} className="text-sm" />
        <span className="text-muted-foreground text-sm">
          {run.installation === "previous"
            ? "Previous installation · Read-only history"
            : "Current installation"}
        </span>
      </div>
      <div className="min-h-0 min-w-0 flex-1 space-y-4 p-4 xl:overflow-y-auto xl:overscroll-contain">
        <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm @min-[26rem]/detail:grid-cols-[10rem_minmax(0,1fr)]">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {canRetry && onRetry ? (
          <div>
            <Button
              type="button"
              variant="outline"
              className="gap-2"
              disabled={retryPending || exportPending}
              pending={retryPending}
              pendingLabel="Queueing…"
              onClick={() => onRetry(run)}
            >
              <RotateCw data-icon="inline-start" aria-hidden="true" />
              Retry backup
            </Button>
          </div>
        ) : null}
        {onPrepareExport ? (
          <div>
            <DisabledReason reason={exportReason} reasonId={exportReasonId}>
              <Button
                ref={exportButtonRef}
                type="button"
                variant="outline"
                className="gap-2"
                disabled={exportPending}
                onClick={() => onPrepareExport(run)}
              >
                <Download data-icon="inline-start" />
                Prepare encrypted backup
              </Button>
            </DisabledReason>
            {exportReason ? (
              <p
                id={exportReasonId}
                className="text-muted-foreground mt-2 text-sm"
              >
                {exportReason}
              </p>
            ) : null}
          </div>
        ) : null}
        {children}
      </div>
    </section>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <div className="border-border border-b px-2 py-1">
      <Button variant="ghost" className="px-2" onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
        <span className="sr-only">Back to </span>
        History
      </Button>
    </div>
  );
}

/** The short id with the full value in its title, and a copy button. */
function Snapshot({ id }: { id: string }) {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 4000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0">
      <code title={id} className="font-mono text-xs">
        {shortSnapshotId(id)}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label="Copy snapshot ID"
        onClick={() => {
          void copyText(id).then((ok) => setCopied(ok ? "copied" : "failed"));
        }}
      >
        <Copy aria-hidden="true" />
      </Button>
      <span role="status" className="text-muted-foreground text-xs">
        {copied === "copied"
          ? "Snapshot ID copied"
          : copied === "failed"
            ? "Copy failed. Select the ID instead."
            : ""}
      </span>
    </span>
  );
}

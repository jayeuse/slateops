"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Check,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  Copy,
  RefreshCw,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReadError } from "@/components/ui/read-error";
import { apiErrorReference } from "@/lib/api-errors";
import { useCopyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";

import {
  formatBackupTime,
  useWorkspaceRegion,
} from "../manage/components/backup-time";
import { ManageHeadlineSkeleton } from "../manage/components/manage-loading-skeletons";
import { CardHeader, cardClassName } from "../manage/components/panel-ui";
import { useWorkspaceInteractionSuspended } from "../shared/runtime/workspace-identity";
import { serverEmailStatusOptions } from "./adapters/server-maintenance-api";
import {
  SERVER_EMAIL_COMMAND,
  SERVER_EMAIL_SCOPE_NOTE,
  SERVER_EMAIL_SSH_NOTE,
  serverEmailSummary,
  type ServerEmailSummary,
} from "./server-email-rules";
import { ServerPage } from "./server-page";

const TONE_ICONS: Readonly<
  Record<ServerEmailSummary["tone"], { icon: LucideIcon; className: string }>
> = {
  working: { icon: CircleCheck, className: "text-flow-text" },
  set_up: { icon: CircleDashed, className: "text-muted-foreground" },
  not_set_up: { icon: CircleMinus, className: "text-warn-text" },
  not_working: { icon: CircleX, className: "text-danger-text" },
};

export function ServerEmail() {
  const region = useWorkspaceRegion();
  const [copyState, copy] = useCopyText();
  const suspended = useWorkspaceInteractionSuspended();
  const status = useQuery({
    ...serverEmailStatusOptions(),
    enabled: !suspended,
    refetchOnMount: "always",
  });
  const data = status.data;
  const summary = data ? serverEmailSummary(data.status) : null;
  const toneIcon = summary ? TONE_ICONS[summary.tone] : null;
  const failed = status.isError && !data;
  const refreshing = status.isFetching && !status.isPending;

  return (
    <ServerPage title="Email">
      <section
        aria-labelledby="server-email-status-heading"
        className={cn(cardClassName, "overflow-clip")}
      >
        <div className="border-border flex min-h-14 flex-wrap items-center gap-2 border-b px-4 py-2">
          <h2
            id="server-email-status-heading"
            data-slot="section-title"
            className="mr-auto font-semibold"
          >
            Email sending
          </h2>
          <Button
            type="button"
            variant="ghost"
            className="gap-2"
            aria-busy={refreshing}
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            <RefreshCw
              data-icon="inline-start"
              aria-hidden="true"
              className={refreshing ? "motion-safe:animate-spin" : undefined}
            />
            Refresh
          </Button>
        </div>

        <div className="space-y-4 p-4">
          <LoadingRegion
            loading={status.isPending}
            label="Loading email status"
            skeleton={<ManageHeadlineSkeleton lineWidth="45%" />}
          >
            {data && summary && toneIcon ? (
              <div className="space-y-4">
                <div className="flex items-start gap-2">
                  <toneIcon.icon
                    aria-hidden="true"
                    className={cn("mt-1 size-5 shrink-0", toneIcon.className)}
                  />
                  <div className="min-w-0">
                    <p className="text-lg font-semibold">{summary.label}</p>
                    <p className="text-muted-foreground mt-1 text-sm">
                      {SERVER_EMAIL_SCOPE_NOTE}
                    </p>
                  </div>
                </div>
                <dl className="grid min-w-0 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                  <div className="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-baseline gap-3">
                    <dt className="text-muted-foreground">Last email sent</dt>
                    <dd className="min-w-0 tabular-nums">
                      {formatBackupTime(data.last_accepted_at, region)}
                    </dd>
                  </div>
                  <div className="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-baseline gap-3">
                    <dt className="text-muted-foreground">Last failure</dt>
                    <dd className="min-w-0 tabular-nums">
                      {formatBackupTime(data.last_failed_at, region)}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : failed ? (
              <ReadError
                message="Email status could not be loaded."
                reference={apiErrorReference(status.error)}
                retrying={status.isFetching}
                onRetry={() => void status.refetch()}
              />
            ) : null}
          </LoadingRegion>
          {status.isError && data ? (
            <ReadError
              message="Email status could not be refreshed. The last result is still shown."
              reference={apiErrorReference(status.error)}
              retrying={status.isFetching}
              onRetry={() => void status.refetch()}
            />
          ) : null}
        </div>
      </section>

      <section
        aria-labelledby="server-email-command-heading"
        className={cardClassName}
      >
        <CardHeader id="server-email-command-heading">
          Change email setup
        </CardHeader>
        <div className="space-y-3 p-4 text-sm">
          <div className="bg-muted shadow-well rounded-concentric flex min-w-0 flex-wrap items-center justify-between gap-2 border px-3 py-2">
            <code className="min-w-0 font-mono text-sm break-all">
              {SERVER_EMAIL_COMMAND}
            </code>
            <Button
              type="button"
              variant="outline"
              className="shrink-0 gap-2"
              aria-label="Copy email setup command"
              onClick={() => copy(SERVER_EMAIL_COMMAND)}
            >
              {copyState === "copied" ? (
                <Check data-icon="inline-start" aria-hidden="true" />
              ) : (
                <Copy data-icon="inline-start" aria-hidden="true" />
              )}
              {copyState === "copied"
                ? "Copied"
                : copyState === "failed"
                  ? "Copy failed"
                  : "Copy"}
            </Button>
          </div>
          <p className="text-muted-foreground">{SERVER_EMAIL_SSH_NOTE}</p>
          <span role="status" className="sr-only">
            {copyState === "copied"
              ? "Command copied"
              : copyState === "failed"
                ? "Copy failed. Select the command instead."
                : ""}
          </span>
        </div>
      </section>
    </ServerPage>
  );
}

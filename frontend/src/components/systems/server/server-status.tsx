"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import { useEffect, useRef, useState } from "react";

import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { useWorkspaceRegion } from "@/components/systems/manage/components/backup-time";
import {
  SystemHealthView,
  statusFailure,
  type InstallationBlock,
  type SystemHealthState,
} from "@/components/systems/manage/components/system-health";
import { SupportFile } from "@/components/systems/manage/components/system-health-support-file";
import { SystemHealthTimeline } from "@/components/systems/manage/components/system-health-timeline";
import type { SystemStatus } from "@/components/systems/manage/adapters/system-status-api";
import {
  checkAnnouncement,
  checkTime,
  checkTimeText,
  createAnnouncer,
  installationRows,
  nextCheckSuffix,
  type CheckSource,
  type CheckSuffix,
} from "@/components/systems/manage/domain/health-rules";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";

import {
  downloadServerDiagnostics,
  getServerStatus,
} from "./adapters/server-api";
import {
  serverHealthPeriodsSource,
  serverStatusOptions,
} from "./adapters/server-queries";

const SERVER_SUPPORT_FILE_TEXT =
  "A support file helps diagnose a problem. It lists the versions, the database size, the background workers, 30 days of checks, and recent server errors with their references. It holds no records and no personal data.";

const linkClassName =
  "text-action-text inline-flex min-h-11 items-center gap-1 text-sm underline-offset-4 hover:underline xl:min-h-0";

/** Server admin Status view: reuses SystemHealthView against /api/server/*. */
export function ServerStatus() {
  const client = useQueryClient();
  const region = useWorkspaceRegion();
  const suspended = useWorkspaceInteractionSuspended();
  const status = useQuery({
    ...serverStatusOptions(),
    enabled: !suspended,
  });
  const [personCheck, setPersonCheck] = useState(false);
  const [shown, setShown] = useState<{
    check: SystemStatus | null;
    at: number;
    suffix: CheckSuffix;
    announcement: string;
  }>({ check: null, at: 0, suffix: null, announcement: "" });
  const [source, setSource] = useState<CheckSource>("background");
  const [spoken, setSpoken] = useState("");
  const announcer = useRef<ReturnType<typeof createAnnouncer> | null>(null);

  useEffect(() => {
    const current = createAnnouncer(setSpoken, {
      set: (run, delay) => window.setTimeout(run, delay),
      clear: (id) => window.clearTimeout(id),
    });
    announcer.current = current;
    return () => {
      current.stop();
      announcer.current = null;
    };
  }, []);

  useEffect(() => {
    if (shown.announcement) announcer.current?.say(shown.announcement);
  }, [shown.at, shown.announcement]);

  useEffect(() => {
    const next = status.data;
    if (!next || status.dataUpdatedAt === shown.at) return;
    setShown((current) => ({
      check: next,
      at: status.dataUpdatedAt,
      suffix: nextCheckSuffix({
        previous: current.check,
        next,
        source,
        suffix: current.suffix,
      }),
      announcement: checkAnnouncement({
        previous: current.check,
        next,
        source,
        time: checkTime(next.checked_at, region),
      }),
    }));
    setSource("background");
  }, [status.data, status.dataUpdatedAt, shown.at, source, region]);

  useEffect(() => {
    const refresh = () => {
      if (!suspended && document.visibilityState === "visible")
        void status.refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [status.refetch, suspended]);

  const checkAgain = async () => {
    if (personCheck || suspended) return;
    setPersonCheck(true);
    setSource("person");
    try {
      await client.fetchQuery({
        ...serverStatusOptions(),
        queryFn: ({ signal }) => getServerStatus("person", signal),
        staleTime: 0,
      });
    } catch {
      setSource("background");
    } finally {
      setPersonCheck(false);
    }
  };

  const data = status.data;
  const failure = status.isError
    ? statusFailure(status.error, data !== undefined)
    : null;
  let state: SystemHealthState;
  if (data) {
    const line = checkTimeText(
      data.checked_at,
      new Date(status.dataUpdatedAt),
      region,
    );
    const suffix =
      shown.check === data
        ? shown.suffix === "latest"
          ? " · This is the latest check"
          : shown.suffix === "no-change"
            ? " · No change"
            : ""
        : "";
    state = { kind: "result", status: data, checkLine: line + suffix, failure };
  } else if (failure) state = { kind: "unavailable", failure };
  else state = { kind: "loading" };

  const installationPart = data?.installation;
  const installation: InstallationBlock | null = installationPart
    ? installationRows(installationPart, new Date(status.dataUpdatedAt), region)
    : !data
      ? "pending"
      : null;

  return (
    <div className="flex min-w-0 flex-col gap-4 xl:h-full xl:min-h-0">
      <header className="shrink-0">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          Status
        </h1>
      </header>
      <div className="min-w-0 xl:min-h-0 xl:flex-1">
        <SystemHealthView
          state={state}
          busy={personCheck || (status.isPending && status.isFetching)}
          onCheckAgain={() => void checkAgain()}
          announcement={spoken}
          releaseLink={
            <GuardedWorkspaceLink
              href={"/server?view=updates" as Route}
              className={linkClassName}
            >
              Updates
            </GuardedWorkspaceLink>
          }
          viewer="owner"
          organization={null}
          installation={installation}
          timeline={<SystemHealthTimeline source={serverHealthPeriodsSource} />}
          supportFile={
            <SupportFile
              viewer="owner"
              download={downloadServerDiagnostics}
              description={SERVER_SUPPORT_FILE_TEXT}
            />
          }
          linkTo={(href, label) => (
            <GuardedWorkspaceLink href={href} className={linkClassName}>
              {label}
            </GuardedWorkspaceLink>
          )}
        />
      </div>
    </div>
  );
}

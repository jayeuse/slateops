import { useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "./banner";
import { Button } from "./button";
import { ProgressBar } from "./progress-bar";
import { label as stripAccessKey, hasCopy, msg } from "../copy";
import { useFlowRun, startReportSave } from "../ipc/use-flow";
import { MILESTONE_TITLES, stepCopyKey, type MilestoneId } from "../progress/milestones";
import { useNow } from "../use-now";
import { secondsText } from "../progress";
import { Reading } from "./reading";

function lineTextFor(line: { job: string; key: string } | null | undefined): string | null {
  if (line === null || line === undefined) return null;
  const key = stepCopyKey(line.job, line.key);
  return hasCopy(key) ? msg(key) : `${line.job} ${line.key}`;
}

/**
 * Six-milestone progress driven only by host flow.step/flow.line events
 * (PROTOCOL.md section 10). The active milestone never moves back; sub-step
 * lines come from milestones.ts, never from a mock stage.
 */
export function MilestoneFlowProgress({ flow, flowId }: { flow: string; flowId: string | null }): ReactNode {
  const run = useFlowRun(flow, flowId);
  const active = run.steps.reduce<number>((seen, step) => Math.max(seen, step.milestone), 0) as MilestoneId;
  const elapsed = useNow(true, 0);
  const finished = run.done !== null && run.done.outcome === "ok";
  const current = finished ? 5 : active;
  const line = lineTextFor(run.lines.length > 0 ? run.lines[run.lines.length - 1] : null);
  if (run.steps.length === 0 && run.done === null) return <Reading />;
  return (
    <div className="flex flex-col gap-2" aria-label="Progress">
      <ol className="flex flex-col gap-1">
        {MILESTONE_TITLES.map((title, index) => {
          const id = index as MilestoneId;
          const state = finished || id < current ? "done" : id === current ? "now" : "next";
          return (
            <li key={title} className="flex flex-col gap-1 rounded-lg border border-border p-3">
              <div className="flex items-center gap-2 text-sm">
                <span aria-hidden className="flex size-4 items-center justify-center text-xs font-semibold">
                  {state === "done" ? <span className="text-flow-text">✓</span> : state === "now" ? "●" : "○"}
                </span>
                <span className={state === "now" ? "font-semibold" : state === "next" ? "text-muted-foreground" : ""}>
                  {state === "done" ? msg("s12_done_word") : state === "now" ? msg("s12_now_word") : msg("wait_next_word")}: {title}
                </span>
              </div>
              {state === "now" && !finished ? (
                <div className="flex flex-col gap-1 pl-6">
                  {line !== null ? <span className="text-sm">{msg("wait_now", line)}</span> : null}
                  <span className="text-sm text-muted-foreground">{msg("wait_so_far", secondsText(elapsed))}</span>
                  {run.slow ? <Banner tone="warning">{msg("s12_slow")}</Banner> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <ProgressBar value={finished ? 1000 : Math.min(999, current * 160)} label="" />
    </div>
  );
}

/**
 * Stage progress for flows with copy stage lists (uninstall, repair, restore):
 * the titles are Copy.iss; only the position comes from flow.step n/total.
 */
export function StageFlowProgress({
  flow,
  flowId,
  titles,
}: {
  flow: string;
  flowId: string | null;
  titles: string[];
}): ReactNode {
  const run = useFlowRun(flow, flowId);
  const elapsed = useNow(true, 0);
  const last = run.steps.length > 0 ? run.steps[run.steps.length - 1] : null;
  const stage = last === null || last === undefined ? 1 : Math.min(Math.max(last.n, 1), titles.length);
  const finished = run.done !== null && run.done.outcome === "ok";
  const line = lineTextFor(run.lines.length > 0 ? run.lines[run.lines.length - 1] : null);
  if (run.steps.length === 0 && run.done === null) return <Reading />;
  return (
    <div className="flex flex-col gap-2" aria-label="Progress">
      <ol className="flex flex-col gap-1">
        {titles.map((name, index) => {
          const number = index + 1;
          const state = number < stage || finished ? "done" : number === stage ? "now" : "next";
          return (
            <li key={name} className="flex items-center gap-2 text-sm">
              <span aria-hidden className="flex size-4 items-center justify-center text-xs font-semibold">
                {state === "done" ? <span className="text-flow-text">✓</span> : state === "now" ? "●" : "○"}
              </span>
              <span className={state === "now" ? "font-semibold" : state === "next" ? "text-muted-foreground" : ""}>
                {state === "done" ? msg("s12_done_word") : state === "now" ? msg("s12_now_word") : msg("wait_next_word")}: {name}
              </span>
            </li>
          );
        })}
      </ol>
      <ProgressBar value={finished ? 1000 : Math.min(999, Math.floor((stage * 1000) / Math.max(titles.length, 1)))} label="" />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {line !== null ? <span>{msg("wait_now", line)}</span> : null}
        <span className="text-muted-foreground">{msg("wait_so_far", secondsText(elapsed))}</span>
      </div>
      {run.slow ? <Banner tone="warning">{msg("s12_slow")}</Banner> : null}
    </div>
  );
}

export function ReportSaveButton({ withLinux, label }: { withLinux: boolean; label?: string }): ReactNode {
  const { client } = useApp();
  const [saving, setSaving] = useState(false);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          pending={saving}
          onClick={() => {
            setSaving(true);
            setFailed(false);
            setSavedTo(null);
            void startReportSave(client, withLinux).then(
              (fileName) => {
                setSaving(false);
                setSavedTo(fileName);
              },
              () => {
                setSaving(false);
                setFailed(true);
              },
            );
          }}
        >
          {stripAccessKey(label ?? msg("btn_save_report"))}
        </Button>
        {savedTo !== null && savedTo !== "" ? (
          <Button
            variant="ghost"
            onClick={() => {
              void client.showInFolder();
            }}
          >
            {stripAccessKey(msg("btn_show_in_folder"))}
          </Button>
        ) : null}
      </div>
      {savedTo !== null ? <Banner tone="success">{msg("report_saved", savedTo)}</Banner> : null}
      {failed ? <Banner tone="danger">{msg("report_failed")}</Banner> : null}
    </div>
  );
}

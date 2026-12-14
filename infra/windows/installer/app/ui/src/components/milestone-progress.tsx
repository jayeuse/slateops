import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "./banner";
import { Disclosure } from "./disclosure";
import { ProgressBar } from "./progress-bar";
import { label as stripAccessKey, msg } from "../copy";
import { barPosition, barTimeText } from "../progress";
import { MILESTONE_TITLES, type MilestoneId } from "../progress/milestones";
import { useNow } from "../use-now";
import type { ProgressSnapshot } from "../progress-view";

export interface MilestoneEvent {
  /** 1-based bar stage for the monotonic bar. */
  stage: number;
  /** Milestone the event belongs to, or null to keep the current one. */
  milestone: MilestoneId | null;
  /** Exact Copy.iss sub-step line for the active expansion. */
  line: string;
}

/**
 * Six-milestone install progress (owner's brief order). Only the active
 * milestone expands, showing the current Copy.iss sub-step line plus elapsed
 * and time left. A collapsed Disclosure lists sanitized
 * `<job> <key> <start|done>` lines only. The bar stays monotonic 0..1000.
 */
export function MilestoneProgress({
  snapshot,
  jobId,
  stageMilestones,
  onProgress,
}: {
  snapshot: ProgressSnapshot;
  jobId?: string;
  stageMilestones: MilestoneId[];
  onProgress?: (job: string, key: string, n: number, total: number, state: "start" | "done") => MilestoneEvent | null;
}): ReactNode {
  const { client } = useApp();
  const [keyDone, setKeyDone] = useState(snapshot.keyDone);
  const [keyTotal, setKeyTotal] = useState(snapshot.keyTotal);
  const [slow, setSlow] = useState(snapshot.slow);
  const [stage, setStage] = useState(snapshot.stage);
  const [subStep, setSubStep] = useState(snapshot.action);
  const [log, setLog] = useState<string[]>([]);
  const [active, setActive] = useState<MilestoneId>(() => stageMilestones[snapshot.stage - 1] ?? 0);
  const [high, setHigh] = useState(0);
  const [leftCap, setLeftCap] = useState(0);
  const elapsed = useNow(true, snapshot.elapsed);
  const stageSeconds = snapshot.stageSeconds + Math.max(0, elapsed - snapshot.elapsed);

  useEffect(() => {
    if (jobId === undefined) return;
    return client.on("exec.progress", (data) => {
      if (data.jobId !== jobId) return;
      setKeyDone(data.n);
      setKeyTotal(data.total);
      setLog((prev) => [...prev.slice(-49), `${data.job} ${data.key} ${data.state}`]);
      if (onProgress !== undefined) {
        const mapped = onProgress(data.job, data.key, data.n, data.total, data.state);
        if (mapped !== null) {
          setStage(mapped.stage);
          if (mapped.milestone !== null) {
            const next = mapped.milestone;
            setActive((prev) => (next > prev ? next : prev));
          }
          setSubStep(mapped.line);
        }
      }
    });
  }, [client, jobId, onProgress]);

  useEffect(() => {
    if (jobId === undefined) return;
    return client.on("exec.slow", (data) => {
      if (data.jobId === jobId) setSlow(true);
    });
  }, [client, jobId]);

  const position = barPosition(snapshot.weights, stage, stageSeconds, keyDone, keyTotal, 0, 0);
  if (position > high) setHigh(position);
  const timed = barTimeText({
    kind: snapshot.kind,
    weights: snapshot.weights,
    seconds: elapsed,
    stage,
    stageSeconds,
    mbDone: 0,
    mbTotal: 0,
    prevLeftShown: leftCap,
  });
  if (timed.leftShown !== leftCap) setLeftCap(timed.leftShown);

  const done = stage > snapshot.stages.length;
  const shown = done ? 1000 : high;
  const current = done ? 5 : active;
  return (
    <div className="flex flex-col gap-2" aria-label="Progress">
      <ol className="flex flex-col gap-1">
        {MILESTONE_TITLES.map((title, index) => {
          const id = index as MilestoneId;
          const state = done || id < current ? "done" : id === current ? "now" : "next";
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
              {state === "now" && !done ? (
                <div className="flex flex-col gap-1 pl-6">
                  {subStep !== "" ? <span className="text-sm">{msg("wait_now", subStep)}</span> : null}
                  <span className="text-sm text-muted-foreground">{timed.text}</span>
                  {slow ? <Banner tone="warning">{msg("s12_slow")}</Banner> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <ProgressBar value={shown} label={`${String(shown / 10)}%`} />
      <Disclosure title={stripAccessKey(msg("s13_details"))}>
        {log.length === 0 ? "—" : log.join("\n")}
      </Disclosure>
    </div>
  );
}

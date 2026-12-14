import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "./app-context";
import { Banner } from "./components/banner";
import { ProgressBar } from "./components/progress-bar";
import { msg } from "./copy";
import { barPosition, barTimeText } from "./progress";
import { useNow } from "./use-now";

export interface ProgressSnapshot {
  kind: string;
  weights: string;
  stages: string[];
  stage: number;
  stageSeconds: number;
  elapsed: number;
  keyDone: number;
  keyTotal: number;
  action: string;
  slow: boolean;
}

/**
 * Progress block (spec 6.1/7.6): stages + current action + time. The bar is
 * 0..1000, never moves back (BarHigh), and never shows a marquee.
 */
export function ProgressView({
  snapshot,
  jobId,
  mapStage,
}: {
  snapshot: ProgressSnapshot;
  jobId?: string;
  mapStage?: (job: string, key: string, n: number, total: number) => { stage: number; action: string };
}): ReactNode {
  const { client } = useApp();
  const [keyDone, setKeyDone] = useState(snapshot.keyDone);
  const [keyTotal, setKeyTotal] = useState(snapshot.keyTotal);
  const [slow, setSlow] = useState(snapshot.slow);
  const [stage, setStage] = useState(snapshot.stage);
  const [action, setAction] = useState(snapshot.action);
  // BarHigh and BarLeftShown: minutes and the bar never go back in a wait.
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
      if (mapStage !== undefined) {
        const mapped = mapStage(data.job, data.key, data.n, data.total);
        setStage(mapped.stage);
        setAction(mapped.action);
      }
    });
  }, [client, jobId, mapStage]);

  useEffect(() => {
    if (jobId === undefined) return;
    return client.on("exec.slow", (data) => {
      if (data.jobId === jobId) setSlow(true);
    });
  }, [client, jobId]);

  const position = barPosition(snapshot.weights, stage, stageSeconds, keyDone, keyTotal, 0, 0);
  // Render-phase adjustment (React docs "storing information from previous
  // renders"): BarHigh and BarLeftShown never go back within a wait.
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
  return (
    <div className="flex flex-col gap-2" aria-label="Progress">
      <ol className="flex flex-col gap-1">
        {snapshot.stages.map((name, index) => {
          const number = index + 1;
          const state = number < stage || done ? "done" : number === stage ? "now" : "next";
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
      <ProgressBar value={shown} label={`${String(shown / 10)}%`} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {action !== "" ? <span>{msg("wait_now", action)}</span> : null}
        <span className="text-muted-foreground">{timed.text}</span>
      </div>
      {slow ? <Banner tone="warning">{msg("s12_slow")}</Banner> : null}
    </div>
  );
}

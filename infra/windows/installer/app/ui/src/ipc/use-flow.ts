import { useEffect, useRef, useState } from "react";
import { useApp } from "../app-context";
import { HostCallError } from "./client";
import type {
  FlowDoneEvent,
  FlowLineEvent,
  FlowRemovalEvent,
  FlowStepEvent,
  HostClient,
} from "./client";

export interface FlowRun {
  steps: FlowStepEvent[];
  lines: FlowLineEvent[];
  slow: boolean;
  done: FlowDoneEvent | null;
  removals: FlowRemovalEvent[];
}

/**
 * Subscribes to one flow's events. When flowId is set (the screen started the
 * flow), events from other flows are ignored. When null (a result screen
 * mounted over fixture auto-emits), any event for the flow is accepted.
 * onDone runs in the event callback for every matching flow.done.
 */
export function useFlowRun(flow: string, flowId: string | null, onDone?: (data: FlowDoneEvent) => void): FlowRun {
  const { client } = useApp();
  const [steps, setSteps] = useState<FlowStepEvent[]>([]);
  const [lines, setLines] = useState<FlowLineEvent[]>([]);
  const [slow, setSlow] = useState(false);
  const [done, setDone] = useState<FlowDoneEvent | null>(null);
  const [removals, setRemovals] = useState<FlowRemovalEvent[]>([]);
  const savedOnDone = useRef(onDone);
  useEffect(() => {
    savedOnDone.current = onDone;
  }, [onDone]);

  const doneHandledFor = useRef<string | null>(null);
  useEffect(() => {
    const accept = (id: string): boolean => flowId === null || id === flowId;
    // Events that came in before this screen subscribed (see HostClient.flowEvents):
    // a one-time sync from the client's flow log into this run's state.
    /* eslint-disable react-hooks/set-state-in-effect */
    if (flowId !== null) {
      const early = client.flowEvents(flowId);
      setSteps(early.filter((e) => e.name === "flow.step" && (e.data as FlowStepEvent).flow === flow).map((e) => e.data as FlowStepEvent));
      setLines(early.filter((e) => e.name === "flow.line").map((e) => e.data as FlowLineEvent));
      setRemovals(early.filter((e) => e.name === "flow.removal").map((e) => e.data as FlowRemovalEvent));
      if (early.some((e) => e.name === "flow.slow")) setSlow(true);
      const earlyDone = early.find((e) => e.name === "flow.done" && (e.data as FlowDoneEvent).flow === flow);
      if (earlyDone !== undefined) {
        const data = earlyDone.data as FlowDoneEvent;
        setDone(data);
        if (doneHandledFor.current !== flowId) {
          doneHandledFor.current = flowId;
          savedOnDone.current?.(data);
        }
      }
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    const offStep = client.on("flow.step", (data) => {
      if (data.flow !== flow || !accept(data.flowId)) return;
      setSteps((prev) => [...prev, data]);
    });
    const offLine = client.on("flow.line", (data) => {
      if (!accept(data.flowId)) return;
      setLines((prev) => [...prev, data]);
    });
    const offSlow = client.on("flow.slow", (data) => {
      if (!accept(data.flowId)) return;
      setSlow(true);
    });
    const offDone = client.on("flow.done", (data) => {
      if (data.flow !== flow || !accept(data.flowId)) return;
      setDone(data);
      if (flowId !== null) doneHandledFor.current = flowId;
      savedOnDone.current?.(data);
    });
    const offRemoval = client.on("flow.removal", (data) => {
      if (!accept(data.flowId)) return;
      setRemovals((prev) => [...prev, data]);
    });
    return () => {
      offStep();
      offLine();
      offSlow();
      offDone();
      offRemoval();
    };
  }, [client, flow, flowId]);

  return { steps, lines, slow, done, removals };
}

/** Highest milestone seen so far; the bar never moves back within a wait. */
export function maxMilestone(seen: number, next: number): number {
  return next > seen ? next : seen;
}

/**
 * Report.save flow (all modes): runs the host flow and resolves with the zip
 * file name. withLinux is false before anything is installed and for
 * uninstall leftovers, true once engine logs may exist.
 */
export function startReportSave(client: HostClient, withLinux: boolean): Promise<string> {
  return client.flowStart("report.save", { withLinux }).then(
    (started) =>
      new Promise<string>((resolve, reject) => {
        const off = client.on("flow.done", (data) => {
          if (data.flowId !== started.flowId) return;
          off();
          if (data.outcome === "ok") {
            const values = data.values ?? {};
            resolve(typeof values["fileName"] === "string" ? values["fileName"] : "");
          } else {
            reject(new HostCallError(data.code, "The report could not be saved."));
          }
        });
      }),
  );
}

/** Resolves with the flow.done of one flow, also when it came in before this call. */
export function waitFlowDone(client: HostClient, flowId: string): Promise<FlowDoneEvent> {
  const early = client.flowEvents(flowId).find((e) => e.name === "flow.done");
  if (early !== undefined) return Promise.resolve(early.data as FlowDoneEvent);
  return new Promise<FlowDoneEvent>((resolve) => {
    const off = client.on("flow.done", (data) => {
      if (data.flowId !== flowId) return;
      off();
      resolve(data);
    });
  });
}

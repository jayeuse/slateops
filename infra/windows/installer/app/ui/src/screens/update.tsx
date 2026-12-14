import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { Banner } from "../components/banner";
import { Card, CardBody } from "../components/card";
import { Disclosure } from "../components/disclosure";
import { hasCopy, msg } from "../copy";
import { MilestoneFlowProgress, ReportSaveButton } from "../components/flow-progress";
import { Reading } from "../components/reading";
import { useFlowRun } from "../ipc/use-flow";
import { Shell } from "../shell";

type Phase = "idle" | "running" | "done" | "failed";

/** Update mode (M05): idle, running, updated, rolled back, needs support. */
export function UpdateScreens(): ReactNode {
  const { init, client } = useApp();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [failureValues, setFailureValues] = useState<Record<string, unknown>>({});
  const [failureDetail, setFailureDetail] = useState<string | null>(null);
  const run = useFlowRun("update.run", flowId, (done) => {
    void client.setBusy(false).catch(() => undefined);
    if (done.outcome === "ok") {
      setPhase("done");
      return;
    }
    setPhase("failed");
    setFailureCode(done.code);
    setFailureValues(done.values ?? {});
    setFailureDetail(done.detail ?? null);
  });
  const started = useRef(false);
  const installed = init.installedVersion;
  const next = init.version;
  const running = phase === "running";

  const start = (): void => {
    if (started.current) return;
    started.current = true;
    void client.setBusy(true).catch(() => undefined);
    void client.flowStart("update.run", { version: init.version }).then(
      (startedFlow) => {
        setFlowId(startedFlow.flowId);
        setPhase("running");
        setFailureCode(null);
      },
      (error: unknown) => {
        started.current = false;
        void client.setBusy(false).catch(() => undefined);
        setPhase("failed");
        setFailureCode(typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed");
      },
    );
  };

  // A result screen mounted over fixture auto-emits adopts the host flow:
  // the first step or done for update.run takes over the idle screen.
  useEffect(() => {
    if (flowId !== null || phase !== "idle") return;
    return client.on("flow.step", (data) => {
      if (data.flow !== "update.run") return;
      setFlowId(data.flowId);
      setPhase("running");
    });
  }, [client, flowId, phase]);

  const cancel = (): void => {
    if (flowId !== null) {
      void client.flowCancel(flowId).catch(() => undefined);
      started.current = false;
      setFlowId(null);
    }
    void client.setBusy(false).catch(() => undefined);
    setPhase("idle");
  };

  const steps = [
    { name: "Prepare", state: "done" as const },
    { name: "Update", state: running ? ("active" as const) : phase === "idle" ? ("upcoming" as const) : ("done" as const) },
    { name: "Done", state: phase === "done" ? ("active" as const) : phase === "failed" ? ("done" as const) : ("upcoming" as const) },
  ];

  const failureBanner = (): ReactNode => {
    if (phase !== "failed" || failureCode === null) return null;
    if (failureCode === "rolled_back") return <Banner tone="warning">{msg("m05_rolled_back", installed ?? next)}</Banner>;
    if (failureCode === "needs_support") return <Banner tone="danger">{msg("m05_support")}</Banner>;
    if (failureCode === "insufficient_space") {
      const needs = typeof failureValues["needs_gb"] === "number" ? String(failureValues["needs_gb"]) : "?";
      return <Banner tone="danger">{msg("m05_space", needs)}</Banner>;
    }
    return <Banner tone="danger">{msg("m05_not_changed", installed ?? next)}</Banner>;
  };

  return (
    <Shell
      steps={steps}
      title={msg("m05_title")}
      subtitle={installed === null ? undefined : msg("m05_subtitle", installed, next)}
      version={init.version}
      busy={running}
      onCancel={phase === "idle" || phase === "failed" || run.slow ? cancel : undefined}
      primary={
        running
          ? {
              label: "Updating…",
              disabled: true,
              disabledReason: msg("m05_people"),
              onClick: () => undefined,
            }
          : phase === "idle" || phase === "failed"
            ? {
                label: phase === "failed" ? msg("btn_try_again") : msg("m05_next"),
                onClick: start,
              }
            : {
                label: msg("btn_done"),
                onClick: () => {
                  void client.close(0).catch(() => undefined);
                },
              }
      }
    >
      <Card>
        <CardBody>
          <div className="flex flex-col gap-4">
            {installed === null ? <Reading /> : null}
            {phase === "idle" ? (
              <>
                <p className="text-sm">{msg("m05_backup", installed ?? next)}</p>
                <p className="text-sm">{msg("m05_people")}</p>
              </>
            ) : null}
            {phase === "running" || (phase === "failed" && flowId !== null) || phase === "done" ? (
              <MilestoneFlowProgress flow="update.run" flowId={flowId} />
            ) : null}
            {phase === "done" ? <Banner tone="success">{msg("m05_done", next)}</Banner> : null}
            {failureBanner()}
            {failureDetail !== null && phase === "failed" && hasCopy(failureDetail) ? (
              <Disclosure title={msg("s13_details")}>
                {failureDetail}
                {"\n"}
                {failureCode !== null ? msg("m05_detail_code", failureCode) : ""}
              </Disclosure>
            ) : null}
            {phase === "failed" ? (
              <div className="flex flex-wrap gap-2">
                <ReportSaveButton withLinux />
              </div>
            ) : null}
          </div>
        </CardBody>
      </Card>
    </Shell>
  );
}
